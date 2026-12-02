import { NextRequest, NextResponse } from "next/server"
import { Timestamp } from "firebase-admin/firestore"
import { getAdminFirestore } from "@/lib/firebase-admin"
import {
  computeEffectiveStatus,
  tsToMillis,
  verifySquadCaller,
} from "@/lib/squad-server"
import type { StoredSquadQuestion } from "@/lib/squad-question-bank"
import {
  SQUAD_STUDY_ENABLED,
  type SquadQuestionClient,
  type SquadStartResponse,
  type SquadStatus,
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
    const body = (await req.json()) as { sessionId?: string }
    const sessionId = (body.sessionId || "").trim()
    if (!sessionId) {
      return NextResponse.json({ error: "sessionId is required." }, { status: 400 })
    }

    const sessionRef = firestore.collection("squadSessions").doc(sessionId)
    const participantRef = sessionRef.collection("participants").doc(caller.uid)
    const privateConfigRef = sessionRef.collection("private").doc("config")

    const nowMs = Date.now()

    const txRes = await firestore.runTransaction(async (tx) => {
      const [sessionSnap, participantSnap] = await Promise.all([
        tx.get(sessionRef),
        tx.get(participantRef),
      ])

      if (!sessionSnap.exists) {
        return { error: "Session not found.", code: "NOT_FOUND", status: 404 as const }
      }
      if (!participantSnap.exists) {
        return { error: "Join the squad before starting.", code: "NOT_JOINED", status: 403 as const }
      }

      const sData = sessionSnap.data() || {}
      const pData = participantSnap.data() || {}

      if (pData.status === "removed") {
        return { error: "You were removed from this squad.", code: "REMOVED", status: 403 as const }
      }
      if (pData.status === "submitted") {
        return {
          error: "You already submitted this squad exam.",
          code: "ALREADY_SUBMITTED",
          status: 409 as const,
        }
      }

      const startAtMs = tsToMillis(sData.startAt)
      const durationMin = Number(sData.durationMin) || 20
      const effectiveStatus = computeEffectiveStatus(
        (sData.status as SquadStatus) || "scheduled",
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

      // Section 5: Questions are released only after startAt (2s network tolerance)
      if (nowMs + 2000 < startAtMs) {
        return {
          error: "Session has not started yet.",
          code: "TOO_EARLY",
          startsInMs: Math.max(0, startAtMs - nowMs),
          status: 403 as const,
        }
      }

      // Authoritative per-participant start time:
      // - Joined before startAt -> starts at startAt (everyone begins together)
      // - Joined late (inside 10-min grace) -> starts immediately when they begin
      const existingStartedMs = tsToMillis(pData.startedAt)
      let startedAtMs = existingStartedMs
      if (!startedAtMs) {
        const joinedAtMs = tsToMillis(pData.joinedAt)
        startedAtMs = joinedAtMs > startAtMs ? nowMs : Math.max(startAtMs, nowMs)
        tx.update(participantRef, {
          status: "started",
          startedAt: Timestamp.fromMillis(startedAtMs),
        })
      }

      if (sData.status === "scheduled") {
        tx.update(sessionRef, { status: "live" })
      }

      return {
        status: 200 as const,
        startedAtMs,
        durationMin,
      }
    })

    if (txRes.status !== 200) {
      return NextResponse.json(
        {
          error: txRes.error,
          code: txRes.code,
          ...("startsInMs" in txRes ? { startsInMs: txRes.startsInMs } : {}),
        },
        { status: txRes.status }
      )
    }

    // Fetch server-only private question config and strip answers completely
    const configSnap = await privateConfigRef.get()
    if (!configSnap.exists) {
      return NextResponse.json({ error: "Question set unavailable." }, { status: 500 })
    }

    const storedQuestions: StoredSquadQuestion[] = Array.isArray(configSnap.data()?.questions)
      ? configSnap.data()?.questions
      : []

    const clientQuestions: SquadQuestionClient[] = storedQuestions.map((q) => ({
      id: q.id,
      subject: q.subject,
      topic: q.topic,
      question: q.question,
      options: q.options,
      usesLatex: Boolean(q.usesLatex),
    }))

    const expiresAtMs = txRes.startedAtMs + txRes.durationMin * 60_000

    const payload: SquadStartResponse = {
      sessionId,
      questions: clientQuestions,
      startedAt: new Date(txRes.startedAtMs).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      durationMin: txRes.durationMin,
      serverNow: new Date(nowMs).toISOString(),
    }

    return NextResponse.json(payload)
  } catch (err) {
    console.error("[Squad Start API]", err)
    return NextResponse.json({ error: "Could not start squad exam." }, { status: 500 })
  }
}
