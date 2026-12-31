import { NextRequest, NextResponse } from "next/server"
import { FieldValue, Timestamp } from "firebase-admin/firestore"
import { getAdminFirestore } from "@/lib/firebase-admin"
import {
  checkFirestoreRateLimit,
  evaluateFreeHostCycle,
  generateShortCode,
  getTodayUtcDateString,
  getTrialLedgerKeys,
  isUserProForSquad,
  logRiskSignal,
  sanitizeHostVisibleName,
  serializeParticipant,
  serializeSessionPublic,
  verifySquadCaller,
} from "@/lib/squad-server"
import {
  pickServerSquadQuestions,
  validateSquadSelection,
} from "@/lib/squad-question-bank"
import {
  DEFAULT_HOST_TIMEZONE,
  isValidIanaTimezone,
  zonedDateTimeToUtc,
} from "@/lib/squad-timezones"
import {
  SQUAD_FREE_COOLDOWN_MS,
  SQUAD_FREE_HOST_LIMIT,
  SQUAD_JOIN_GRACE_MIN,
  SQUAD_MAX_ACTIVE_SESSIONS,
  SQUAD_MAX_SIZE,
  SQUAD_MAX_START_LEAD_DAYS,
  SQUAD_MIN_SIZE,
  SQUAD_MIN_START_LEAD_MIN,
  SQUAD_PRO_DAILY_HOST_CAP,
  SQUAD_STUDY_ENABLED,
  type SquadCreatePayload,
} from "@/lib/squad-types"

export const runtime = "nodejs"

export async function POST(req: NextRequest) {
  if (!SQUAD_STUDY_ENABLED) {
    return NextResponse.json({ error: "Squad Study is currently disabled." }, { status: 403 })
  }

  try {
    const authRes = await verifySquadCaller(req)
    if (!authRes.caller) {
      return NextResponse.json(
        { error: authRes.error || "Unauthorized" },
        { status: authRes.status || 401 }
      )
    }

    const firestore = getAdminFirestore()
    if (!firestore) {
      return NextResponse.json({ error: "Database unavailable." }, { status: 503 })
    }

    const { caller } = authRes

    // Pre-read squadUsage to check alt-email verification & verified contact email
    const usageRef = firestore.collection("squadUsage").doc(caller.uid)
    const preUsageSnap = await usageRef.get()
    const preUsageData = preUsageSnap.exists ? preUsageSnap.data() || {} : {}
    const verifiedContactEmail =
      typeof preUsageData.verifiedContactEmail === "string" && preUsageData.verifiedContactEmail
        ? preUsageData.verifiedContactEmail
        : null
    const effectiveEmailVerified =
      caller.emailVerified || Boolean(preUsageData.altEmailVerified)

    // Section 8.3: Require verified email (Firebase, Google/Admin, or verified alternative real email)
    if (!effectiveEmailVerified) {
      return NextResponse.json(
        {
          code: "EMAIL_UNVERIFIED",
          error: "Verify your email before hosting a Squad Study session.",
        },
        { status: 403 }
      )
    }

    // Section 8.4: Per-user rate limit on create
    const rate = await checkFirestoreRateLimit(
      firestore,
      `create:${caller.uid}`,
      6,
      10 * 60
    )
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Too many requests. Try again in ${rate.retryAfterSec}s.` },
        { status: 429 }
      )
    }

    const body = (await req.json()) as SquadCreatePayload
    const level = body.level === "JSS" ? "JSS" : body.level === "SSS" ? "SSS" : null
    if (!level) {
      return NextResponse.json({ error: "Choose JSS or SSS." }, { status: 400 })
    }

    const selection = validateSquadSelection(
      level,
      body.examType,
      Array.isArray(body.subjects) ? body.subjects : []
    )
    if (!selection.valid) {
      return NextResponse.json({ error: selection.error || "Invalid subjects." }, { status: 400 })
    }

    const squadSize = Math.floor(Number(body.squadSize))
    if (!Number.isFinite(squadSize) || squadSize < SQUAD_MIN_SIZE || squadSize > SQUAD_MAX_SIZE) {
      return NextResponse.json(
        { error: `Squad size must be between ${SQUAD_MIN_SIZE} and ${SQUAD_MAX_SIZE}.` },
        { status: 400 }
      )
    }

    const durationMin = Math.floor(Number(body.durationMin))
    if (!Number.isFinite(durationMin) || durationMin < 1 || durationMin > 130) {
      return NextResponse.json({ error: "Duration must be 1 to 130 mins." }, { status: 400 })
    }

    const maxQ = level === "JSS" ? 100 : 60
    let questionCount = Math.floor(Number(body.questionCount))
    if (!Number.isFinite(questionCount) || questionCount < 8 || questionCount > maxQ) {
      questionCount = level === "JSS" ? 25 : 20
    }
    if (body.examType === "utme" && questionCount % 4 !== 0) {
      questionCount = Math.max(8, Math.round(questionCount / 4) * 4)
    }

    const hostTimezone = isValidIanaTimezone(body.hostTimezone)
      ? body.hostTimezone
      : DEFAULT_HOST_TIMEZONE

    const nowMs = Date.now()
    let startAtDate: Date
    if (body.startInOneMinute) {
      startAtDate = new Date(nowMs + 60_000)
    } else {
      const parsed = zonedDateTimeToUtc(
        String(body.startDate || ""),
        String(body.startTime || ""),
        hostTimezone
      )
      if (!parsed) {
        return NextResponse.json({ error: "Enter a valid start date and time." }, { status: 400 })
      }
      startAtDate = parsed
    }

    // Section 5: startAt must be at least 1 minute (45s tolerance for request latency) and at most 7 days
    const minStartMs = nowMs + (SQUAD_MIN_START_LEAD_MIN * 60_000 - 15_000)
    const maxStartMs = nowMs + SQUAD_MAX_START_LEAD_DAYS * 24 * 60 * 60 * 1000
    if (startAtDate.getTime() < minStartMs) {
      return NextResponse.json(
        { error: "Start time must be at least 1 minute from now." },
        { status: 400 }
      )
    }
    if (startAtDate.getTime() > maxStartMs) {
      return NextResponse.json(
        { error: "Start time cannot be more than 7 days away." },
        { status: 400 }
      )
    }

    // Pick questions on server BEFORE entering transaction (no network/FS I/O inside Firestore tx)
    const pickedQuestions = await pickServerSquadQuestions(
      body.examType,
      selection.normalizedSubjects,
      questionCount
    )
    if (pickedQuestions.length === 0) {
      return NextResponse.json(
        { error: "No questions available for the selected subject." },
        { status: 400 }
      )
    }

    // Pre-fetch active host sessions outside tx (Firestore tx requires direct doc refs)
    const activeSnap = await firestore
      .collection("squadSessions")
      .where("hostUid", "==", caller.uid)
      .where("status", "in", ["scheduled", "live"])
      .limit(SQUAD_MAX_ACTIVE_SESSIONS + 2)
      .get()

    const trulyActiveCount = activeSnap.docs.filter((d) => {
      const data = d.data()
      const sMs = typeof data.startAt?.toMillis === "function" ? data.startAt.toMillis() : 0
      const dur = Number(data.durationMin) || 20
      return nowMs < sMs + (SQUAD_JOIN_GRACE_MIN + dur + 5) * 60_000
    }).length

    if (trulyActiveCount >= SQUAD_MAX_ACTIVE_SESSIONS) {
      return NextResponse.json(
        {
          code: "ACTIVE_LIMIT",
          error: `You already have ${SQUAD_MAX_ACTIVE_SESSIONS} active squads. Cancel or finish one first.`,
        },
        { status: 429 }
      )
    }

    // Generate collision-free short code candidates
    let chosenCode = generateShortCode()
    for (let attempt = 0; attempt < 5; attempt++) {
      const codeSnap = await firestore.collection("squadLinks").doc(chosenCode).get()
      if (!codeSnap.exists) break
      chosenCode = generateShortCode()
    }

    const userRef = firestore.collection("users").doc(caller.uid)
    const ledgerKeys = getTrialLedgerKeys(caller.email, [verifiedContactEmail])
    const ledgerRefs = ledgerKeys.map((k) => firestore.collection("trialLedger").doc(k))
    const linkRef = firestore.collection("squadLinks").doc(chosenCode)
    const sessionRef = firestore.collection("squadSessions").doc()
    const privateConfigRef = sessionRef.collection("private").doc("config")
    const hostParticipantRef = sessionRef.collection("participants").doc(caller.uid)

    const startTs = Timestamp.fromDate(startAtDate)
    const joinUntilDate = new Date(startAtDate.getTime() + SQUAD_JOIN_GRACE_MIN * 60_000)
    const joinUntilTs = Timestamp.fromDate(joinUntilDate)
    const todayStr = getTodayUtcDateString(nowMs)

    const txResult = await firestore.runTransaction(async (tx) => {
      const [userSnap, usageSnap, linkSnap, ...ledgerSnaps] = await Promise.all([
        tx.get(userRef),
        tx.get(usageRef),
        tx.get(linkRef),
        ...ledgerRefs.map((ref) => tx.get(ref)),
      ])

      if (linkSnap.exists) {
        return { error: "Please tap Create again.", status: 409 as const }
      }

      const userData = userSnap.exists ? userSnap.data() || {} : {}
      const isPro = await isUserProForSquad(caller.uid, userData, caller.email)
      const usageData = usageSnap.exists ? usageSnap.data() || {} : {}
      const uidHostedCount = Number(usageData.hostedCount) || 0

      const cycle = evaluateFreeHostCycle(
        [usageData, ...ledgerSnaps.map((s) => (s.exists ? s.data() : undefined))],
        nowMs
      )

      if (!isPro && cycle.freeHostsRemaining <= 0) {
        return {
          code: "FREE_LIMIT_REACHED",
          error: "You've used your 3 free Squad Study hosts. Wait for the 24h reset or Go Pro.",
          resetAt: cycle.resetAtMs ? new Date(cycle.resetAtMs).toISOString() : null,
          serverNow: new Date(nowMs).toISOString(),
          status: 403 as const,
        }
      }

      const dailyHostedCount =
        usageData.dailyDate === todayStr ? Number(usageData.dailyHostedCount) || 0 : 0
      if (isPro && dailyHostedCount >= SQUAD_PRO_DAILY_HOST_CAP) {
        return {
          code: "DAILY_LIMIT_REACHED",
          error: "Daily hosting limit reached (20/day). Try again tomorrow.",
          status: 429 as const,
        }
      }

      const hostName = sanitizeHostVisibleName(
        userData.displayName || caller.displayName,
        "Host"
      )
      const hostAvatar =
        typeof userData.photoURL === "string"
          ? userData.photoURL
          : caller.avatar
      const hostSchool =
        typeof userData.schoolName === "string"
          ? userData.schoolName
          : typeof userData.school === "string"
            ? userData.school
            : null

      const nextHostedCount = uidHostedCount + 1
      const nextFreeCycleUsed = isPro ? cycle.cycleUsed : cycle.cycleUsed + 1
      const nextFreeCycleResetAt =
        !isPro && nextFreeCycleUsed >= SQUAD_FREE_HOST_LIMIT
          ? Timestamp.fromMillis(nowMs + SQUAD_FREE_COOLDOWN_MS)
          : !isPro
            ? null
            : usageData.freeCycleResetAt ?? null

      const sessionDocData = {
        hostUid: caller.uid,
        hostName,
        hostAvatar: hostAvatar || null,
        hostIsPro: isPro,
        level,
        examType: body.examType,
        subjects: selection.normalizedSubjects,
        subjectLabels: selection.subjectLabels,
        questionCount: pickedQuestions.length,
        durationMin,
        startAt: startTs,
        joinUntil: joinUntilTs,
        hostTimezone,
        status: "scheduled" as const,
        shortCode: chosenCode,
        participantCount: 1,
        squadSize,
        maxParticipants: squadSize,
        createdAt: FieldValue.serverTimestamp(),
      }

      tx.set(sessionRef, sessionDocData)

      tx.set(privateConfigRef, {
        questionIds: pickedQuestions.map((q) => q.id),
        questions: pickedQuestions,
        createdAt: FieldValue.serverTimestamp(),
      })

      const hostParticipantData = {
        displayName: hostName,
        avatar: hostAvatar || null,
        school: hostSchool,
        isPro,
        status: "joined" as const,
        joinedAt: FieldValue.serverTimestamp(),
        startedAt: null,
        submittedAt: null,
        score: null,
        correct: null,
        total: pickedQuestions.length,
        accuracy: null,
        timeTakenSec: null,
      }
      tx.set(hostParticipantRef, hostParticipantData)

      tx.set(linkRef, {
        sessionId: sessionRef.id,
        hostUid: caller.uid,
        createdAt: FieldValue.serverTimestamp(),
      })

      const usageUpdate: Record<string, any> = {
        hostedCount: FieldValue.increment(1),
        dailyDate: todayStr,
        dailyHostedCount: dailyHostedCount + 1,
        lastHostedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }
      if (!isPro) {
        usageUpdate.freeCycleUsed = nextFreeCycleUsed
        usageUpdate.freeCycleResetAt = nextFreeCycleResetAt
      }
      tx.set(usageRef, usageUpdate, { merge: true })

      // Only write normalized email trial ledger for non-Pro hosts (never taint with Pro/Admin hosts)
      if (!isPro) {
        for (const ref of ledgerRefs) {
          tx.set(
            ref,
            {
              hostedCount: FieldValue.increment(1),
              freeCycleUsed: nextFreeCycleUsed,
              freeCycleResetAt: nextFreeCycleResetAt,
              lastUid: caller.uid,
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          )
        }
      }

      return {
        status: 200 as const,
        isPro,
        nextHostedCount,
        hostName,
        hostAvatar: hostAvatar || null,
        hostSchool,
      }
    })

    if (txResult.status !== 200) {
      // Soft signal when a duplicate account tries to bypass free trial
      if (txResult.code === "FREE_LIMIT_REACHED") {
        void logRiskSignal(firestore, {
          type: "trial_limit_hit",
          uid: caller.uid,
          deviceIdHash: caller.deviceIdHash,
          ipSubnetHash: caller.ipSubnetHash,
          detail: "Free 3-host 24h cycle exhausted.",
        })
      }
      return NextResponse.json(
        {
          error: txResult.error,
          code: txResult.code,
          ...("resetAt" in txResult ? { resetAt: txResult.resetAt, serverNow: txResult.serverNow } : {}),
        },
        { status: txResult.status }
      )
    }

    // Soft IP subnet signal (never blocks — flags repeated cross-account subnet creation for admin review)
    if (caller.ipSubnetHash) {
      const subnetRef = firestore
        .collection("trialLedger")
        .doc(`ip_${caller.ipSubnetHash}`)
      void firestore
        .runTransaction(async (tx) => {
          const snap = await tx.get(subnetRef)
          const data = snap.exists ? snap.data() || {} : {}
          const uids: string[] = Array.isArray(data.uids) ? data.uids : []
          const mergedUids = uids.includes(caller.uid)
            ? uids
            : [...uids.slice(-15), caller.uid]
          tx.set(
            subnetRef,
            {
              hostedCount: FieldValue.increment(1),
              uids: mergedUids,
              expiresAt: Timestamp.fromMillis(nowMs + 30 * 24 * 60 * 60 * 1000),
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          )
          return mergedUids.length
        })
        .then((distinctAccounts) => {
          if (distinctAccounts >= 4) {
            return logRiskSignal(firestore, {
              type: "shared_subnet_activity",
              uid: caller.uid,
              sessionId: sessionRef.id,
              ipSubnetHash: caller.ipSubnetHash,
              detail: `${distinctAccounts} accounts created squads from the same hashed IP subnet (soft signal).`,
            })
          }
        })
        .catch(() => {})
    }

    const nowIso = new Date(nowMs).toISOString()
    const hostParticipant = serializeParticipant(
      caller.uid,
      {
        displayName: txResult.hostName,
        avatar: txResult.hostAvatar,
        school: txResult.hostSchool,
        isPro: txResult.isPro,
        status: "joined",
        joinedAt: nowIso,
        total: pickedQuestions.length,
      },
      caller.uid
    )

    const sessionPublic = serializeSessionPublic(
      sessionRef.id,
      {
        hostUid: caller.uid,
        hostName: txResult.hostName,
        hostAvatar: txResult.hostAvatar,
        hostIsPro: txResult.isPro,
        level,
        examType: body.examType,
        subjects: selection.normalizedSubjects,
        subjectLabels: selection.subjectLabels,
        questionCount: pickedQuestions.length,
        durationMin,
        startAt: startTs,
        joinUntil: joinUntilTs,
        hostTimezone,
        status: "scheduled",
        shortCode: chosenCode,
        participantCount: 1,
        squadSize,
        maxParticipants: squadSize,
        createdAt: nowIso,
      },
      nowMs,
      {
        callerUid: caller.uid,
        myParticipant: hostParticipant,
        participants: [hostParticipant],
      }
    )

    return NextResponse.json({
      session: sessionPublic,
      shortCode: chosenCode,
      freeHostsRemaining: txResult.isPro
        ? SQUAD_FREE_HOST_LIMIT
        : Math.max(0, SQUAD_FREE_HOST_LIMIT - txResult.nextHostedCount),
    })
  } catch (err) {
    console.error("[Squad Create API]", err)
    return NextResponse.json(
      { error: "Could not create Squad session. Try again." },
      { status: 500 }
    )
  }
}
