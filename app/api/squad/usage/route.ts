import { NextRequest, NextResponse } from "next/server"
import { getAdminFirestore } from "@/lib/firebase-admin"
import {
  evaluateFreeHostCycle,
  getTodayUtcDateString,
  getTrialLedgerKeys,
  isUserProForSquad,
  verifySquadCaller,
} from "@/lib/squad-server"
import {
  SQUAD_FREE_HOST_LIMIT,
  SQUAD_MAX_ACTIVE_SESSIONS,
  SQUAD_PRO_DAILY_HOST_CAP,
  type SquadUsageSummary,
} from "@/lib/squad-types"

export const runtime = "nodejs"

export async function GET(req: NextRequest) {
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
    const userRef = firestore.collection("users").doc(caller.uid)
    const usageRef = firestore.collection("squadUsage").doc(caller.uid)

    const [userSnap, usageSnap, activeSnap] = await Promise.all([
      userRef.get(),
      usageRef.get(),
      firestore
        .collection("squadSessions")
        .where("hostUid", "==", caller.uid)
        .where("status", "in", ["scheduled", "live"])
        .limit(SQUAD_MAX_ACTIVE_SESSIONS + 1)
        .get(),
    ])

    const usageData = usageSnap.exists ? usageSnap.data() || {} : {}
    const verifiedContactEmail =
      typeof usageData.verifiedContactEmail === "string" && usageData.verifiedContactEmail
        ? usageData.verifiedContactEmail
        : null
    const effectiveEmailVerified =
      caller.emailVerified || Boolean(usageData.altEmailVerified)

    // Scope free-host ledger per account + normalized email(s) ONLY (never shared browser device IDs)
    const ledgerKeys = getTrialLedgerKeys(caller.email, [verifiedContactEmail])
    const ledgerSnaps =
      ledgerKeys.length > 0
        ? await Promise.all(
            ledgerKeys.map((k) => firestore.collection("trialLedger").doc(k).get())
          )
        : []

    const isPro = await isUserProForSquad(caller.uid, userSnap.data(), caller.email)
    const uidHostedCount = Number(usageData.hostedCount) || 0

    const nowMs = Date.now()
    const cycle = evaluateFreeHostCycle(
      [usageData, ...ledgerSnaps.map((s) => (s.exists ? s.data() : undefined))],
      nowMs
    )

    const todayStr = getTodayUtcDateString(nowMs)
    const dailyHostedCount =
      usageData.dailyDate === todayStr ? Number(usageData.dailyHostedCount) || 0 : 0

    // Count truly active sessions (ignoring ones whose hard window has already elapsed)
    const activeSessions = activeSnap.docs.filter((d) => {
      const data = d.data()
      const startMs =
        typeof data.startAt?.toMillis === "function" ? data.startAt.toMillis() : 0
      const dur = Number(data.durationMin) || 20
      return nowMs < startMs + (10 + dur + 5) * 60_000
    }).length

    const freeHostsRemaining = isPro ? SQUAD_FREE_HOST_LIMIT : cycle.freeHostsRemaining
    const freeCycleResetAt =
      !isPro && cycle.resetAtMs ? new Date(cycle.resetAtMs).toISOString() : null

    let blockReason: SquadUsageSummary["blockReason"] = null
    if (!effectiveEmailVerified) {
      blockReason = "email_unverified"
    } else if (!isPro && freeHostsRemaining <= 0) {
      blockReason = "free_limit"
    } else if (isPro && dailyHostedCount >= SQUAD_PRO_DAILY_HOST_CAP) {
      blockReason = "daily_limit"
    } else if (activeSessions >= SQUAD_MAX_ACTIVE_SESSIONS) {
      blockReason = "active_limit"
    }

    const summary: SquadUsageSummary = {
      isPro,
      emailVerified: effectiveEmailVerified,
      hostedCount: uidHostedCount,
      freeHostLimit: SQUAD_FREE_HOST_LIMIT,
      freeHostsRemaining,
      freeCycleResetAt,
      serverNow: new Date(nowMs).toISOString(),
      verifiedContactEmail,
      dailyHostedCount,
      dailyLimit: isPro ? SQUAD_PRO_DAILY_HOST_CAP : null,
      activeSessions,
      canHost: blockReason === null,
      blockReason,
    }

    return NextResponse.json(summary)
  } catch (err) {
    console.error("[Squad Usage API]", err)
    return NextResponse.json({ error: "Could not load Squad usage." }, { status: 500 })
  }
}
