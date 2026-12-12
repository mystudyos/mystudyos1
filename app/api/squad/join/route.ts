import { NextRequest, NextResponse } from "next/server"
import { FieldValue } from "firebase-admin/firestore"
import { getAdminFirestore } from "@/lib/firebase-admin"
import {
  checkFirestoreRateLimit,
  computeEffectiveStatus,
  isShortCodeFormatValid,
  isUserProForSquad,
  sanitizeHostVisibleName,
  serializeParticipant,
  serializeSessionPublic,
  tsToMillis,
  verifySquadCaller,
} from "@/lib/squad-server"
import { SQUAD_STUDY_ENABLED, type SquadStatus } from "@/lib/squad-types"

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
    const rate = await checkFirestoreRateLimit(firestore, `join:${caller.uid}`, 15, 5 * 60)
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Too many join attempts. Wait ${rate.retryAfterSec}s.` },
        { status: 429 }
      )
    }

    const body = (await req.json()) as { code?: string; sessionId?: string }
    let sessionId = (body.sessionId || "").trim()
    const rawCode = (body.code || "").trim().toUpperCase()

    if (!sessionId) {
      if (!rawCode || !isShortCodeFormatValid(rawCode)) {
        return NextResponse.json({ error: "Invalid squad link." }, { status: 400 })
      }
      const linkSnap = await firestore.collection("squadLinks").doc(rawCode).get()
      if (!linkSnap.exists) {
        return NextResponse.json({ error: "Squad link not found." }, { status: 404 })
      }
      sessionId = String(linkSnap.data()?.sessionId || "")
    }

    if (!sessionId) {
      return NextResponse.json({ error: "Squad session not found." }, { status: 404 })
    }

    const sessionRef = firestore.collection("squadSessions").doc(sessionId)
    const participantRef = sessionRef.collection("participants").doc(caller.uid)
    const userRef = firestore.collection("users").doc(caller.uid)

    const nowMs = Date.now()

    const result = await firestore.runTransaction(async (tx) => {
      const [sessionSnap, participantSnap, userSnap] = await Promise.all([
        tx.get(sessionRef),
        tx.get(participantRef),
        tx.get(userRef),
      ])

      if (!sessionSnap.exists) {
        return { error: "Squad session not found.", code: "NOT_FOUND", status: 404 as const }
      }

      const data = sessionSnap.data() || {}
      const startAtMs = tsToMillis(data.startAt)
      const joinUntilMs = tsToMillis(data.joinUntil)
      const durationMin = Number(data.durationMin) || 20
      const effectiveStatus = computeEffectiveStatus(
        (data.status as SquadStatus) || "scheduled",
        startAtMs,
        durationMin,
        nowMs
      )

      if (effectiveStatus === "cancelled") {
        return { error: "Session cancelled.", code: "CANCELLED", status: 410 as const }
      }
      if (effectiveStatus === "ended") {
        return { error: "This session has ended.", code: "EXPIRED", status: 410 as const }
      }

      // Idempotent if already joined
      if (participantSnap.exists) {
        const pData = participantSnap.data() || {}
        if (pData.status === "removed") {
          return {
            error: "You were removed from this squad by the host.",
            code: "REMOVED",
            status: 403 as const,
          }
        }
        return {
          status: 200 as const,
          alreadyJoined: true,
          sessionData: data,
          participantData: pData,
        }
      }

      // Link dies after joinUntil = startAt + 10 min
      if (joinUntilMs > 0 && nowMs > joinUntilMs) {
        return { error: "This session has ended.", code: "EXPIRED", status: 410 as const }
      }

      const maxParticipants = Math.min(
        10,
        Number(data.maxParticipants || data.squadSize) || 2
      )
      const currentCount = Number(data.participantCount) || 0

      if (currentCount >= maxParticipants) {
        return { error: "Squad full.", code: "FULL", status: 409 as const }
      }

      const userData = userSnap.exists ? userSnap.data() || {} : {}
      const displayName = sanitizeHostVisibleName(
        userData.displayName || caller.displayName,
        "Student"
      )
      const avatar =
        typeof userData.photoURL === "string"
          ? userData.photoURL
          : caller.avatar
      const school =
        typeof userData.schoolName === "string"
          ? userData.schoolName
          : typeof userData.school === "string"
            ? userData.school
            : null
      const isPro = await isUserProForSquad(caller.uid, userData, caller.email)

      const newParticipantData = {
        displayName,
        avatar: avatar || null,
        school,
        isPro,
        status: "joined" as const,
        joinedAt: FieldValue.serverTimestamp(),
        startedAt: null,
        submittedAt: null,
        score: null,
        correct: null,
        total: Number(data.questionCount) || 20,
        accuracy: null,
        timeTakenSec: null,
      }

      const nextCount = currentCount + 1
      tx.set(participantRef, newParticipantData)
      tx.update(sessionRef, {
        participantCount: FieldValue.increment(1),
        ...(nextCount >= maxParticipants ? { isFull: true } : {}),
      })

      return {
        status: 200 as const,
        alreadyJoined: false,
        sessionData: {
          ...data,
          participantCount: nextCount,
          isFull: nextCount >= maxParticipants,
        },
        participantData: {
          ...newParticipantData,
          joinedAt: new Date(nowMs).toISOString(),
        },
      }
    })

    if (result.status !== 200) {
      return NextResponse.json(
        { error: result.error, code: result.code },
        { status: result.status }
      )
    }

    // Fetch current active participant list (at most 10 docs)
    const pSnap = await sessionRef.collection("participants").limit(12).get()
    const hostUid = String(result.sessionData.hostUid || "")
    const participants = pSnap.docs
      .map((d) => serializeParticipant(d.id, d.data(), hostUid))
      .filter((p) => p.status !== "removed")
      .sort((a, b) => {
        if (a.isHost !== b.isHost) return a.isHost ? -1 : 1
        return a.joinedAt.localeCompare(b.joinedAt)
      })

    const myParticipant = serializeParticipant(
      caller.uid,
      result.participantData,
      hostUid
    )

    const sessionPublic = serializeSessionPublic(
      sessionId,
      result.sessionData,
      nowMs,
      {
        callerUid: caller.uid,
        myParticipant,
        participants,
      }
    )

    return NextResponse.json({
      joined: true,
      alreadyJoined: result.alreadyJoined,
      session: sessionPublic,
    })
  } catch (err) {
    console.error("[Squad Join API]", err)
    return NextResponse.json({ error: "Could not join squad." }, { status: 500 })
  }
}
