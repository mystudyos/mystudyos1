import crypto from "crypto"
import { NextRequest, NextResponse } from "next/server"
import { FieldValue } from "firebase-admin/firestore"
import { getAdminFirestore } from "@/lib/firebase-admin"
import {
  checkFirestoreRateLimit,
  logRiskSignal,
  recordSquadResultToUserStats,
  tsToMillis,
  verifySquadCaller,
} from "@/lib/squad-server"
import type { StoredSquadQuestion } from "@/lib/squad-question-bank"
import {
  SQUAD_STUDY_ENABLED,
  SQUAD_SUBMIT_GRACE_SEC,
  type SquadReviewQuestion,
  type SquadSubmitResponse,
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
    const rate = await checkFirestoreRateLimit(firestore, `submit:${caller.uid}`, 12, 5 * 60)
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Too many submit attempts. Wait ${rate.retryAfterSec}s.` },
        { status: 429 }
      )
    }

    const rawBody = (await req.json()) as Record<string, unknown>

    // Section 8.2: Never accept client-supplied scores
    if (
      rawBody.score !== undefined ||
      rawBody.correct !== undefined ||
      rawBody.accuracy !== undefined
    ) {
      void logRiskSignal(firestore, {
        type: "tampered_score_payload",
        uid: caller.uid,
        sessionId: typeof rawBody.sessionId === "string" ? rawBody.sessionId : null,
        deviceIdHash: caller.deviceIdHash,
        ipSubnetHash: caller.ipSubnetHash,
        detail: "Client attempted to submit score/correct/accuracy fields.",
      })
      return NextResponse.json(
        { code: "TAMPERED_PAYLOAD", error: "Scores are calculated on the server only." },
        { status: 400 }
      )
    }

    const sessionId = typeof rawBody.sessionId === "string" ? rawBody.sessionId.trim() : ""
    const rawAnswers = Array.isArray(rawBody.answers) ? rawBody.answers : null
    if (!sessionId || !rawAnswers) {
      return NextResponse.json(
        { error: "sessionId and answers array are required." },
        { status: 400 }
      )
    }

    const sessionRef = firestore.collection("squadSessions").doc(sessionId)
    const participantRef = sessionRef.collection("participants").doc(caller.uid)
    const privateConfigRef = sessionRef.collection("private").doc("config")

    const configSnap = await privateConfigRef.get()
    if (!configSnap.exists) {
      return NextResponse.json({ error: "Session question set not found." }, { status: 404 })
    }

    const storedQuestions: StoredSquadQuestion[] = Array.isArray(configSnap.data()?.questions)
      ? configSnap.data()?.questions
      : []
    if (storedQuestions.length === 0) {
      return NextResponse.json({ error: "Empty question set." }, { status: 500 })
    }

    // Normalize submitted answers strictly to null or valid option index (0..options.length-1)
    const normalizedAnswers: (number | null)[] = storedQuestions.map((q, i) => {
      const val = rawAnswers[i]
      if (typeof val === "number" && Number.isInteger(val) && val >= 0 && val < q.options.length) {
        return val
      }
      return null
    })

    const total = storedQuestions.length
    const correct = storedQuestions.reduce(
      (acc, q, i) => acc + (normalizedAnswers[i] === q.correctIndex ? 1 : 0),
      0
    )
    const accuracy = total > 0 ? Math.round((correct / total) * 100) : 0
    const answerPatternHash = crypto
      .createHash("sha256")
      .update(normalizedAnswers.map((a) => (a === null ? "_" : String(a))).join(","))
      .digest("hex")
      .slice(0, 20)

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
        return { error: "You are not in this squad.", code: "NOT_JOINED", status: 403 as const }
      }

      const sData = sessionSnap.data() || {}
      const pData = participantSnap.data() || {}

      if (sData.status === "cancelled") {
        return { error: "Session cancelled.", code: "CANCELLED", status: 410 as const }
      }
      if (pData.status === "removed") {
        return { error: "You were removed from this squad.", code: "REMOVED", status: 403 as const }
      }
      if (pData.status === "submitted" || pData.submittedAt) {
        return {
          error: "You have already submitted this session.",
          code: "ALREADY_SUBMITTED",
          status: 409 as const,
        }
      }

      const startedAtMs = tsToMillis(pData.startedAt)
      if (!startedAtMs) {
        return {
          error: "Start the exam before submitting.",
          code: "NOT_STARTED",
          status: 400 as const,
        }
      }

      const durationMin = Number(sData.durationMin) || 20
      const deadlineMs = startedAtMs + durationMin * 60_000 + SQUAD_SUBMIT_GRACE_SEC * 1000
      if (nowMs > deadlineMs) {
        return {
          error: "Time limit exceeded. Late submissions cannot be accepted.",
          code: "LATE_SUBMISSION",
          status: 403 as const,
        }
      }

      const timeTakenSec = Math.max(
        1,
        Math.min(durationMin * 60, Math.round((nowMs - startedAtMs) / 1000))
      )

      // Section 9: Write participant score ONCE, at submission
      tx.update(participantRef, {
        status: "submitted",
        score: correct,
        correct,
        total,
        accuracy,
        timeTakenSec,
        answerPatternHash,
        submittedAt: FieldValue.serverTimestamp(),
      })

      return {
        status: 200 as const,
        timeTakenSec,
      }
    })

    if (txRes.status !== 200) {
      return NextResponse.json(
        { error: txRes.error, code: txRes.code },
        { status: txRes.status }
      )
    }

    // Section 0 Rule #2: Record through the exact existing Exam Practice stats pipeline
    let achievementUnlocked: { title: string; streak: number } | null = null
    try {
      achievementUnlocked = await recordSquadResultToUserStats(firestore, {
        uid: caller.uid,
        sessionId,
        questions: storedQuestions,
        selectedOptions: normalizedAnswers,
        timeTakenSec: txRes.timeTakenSec,
      })
    } catch (statsErr) {
      console.error("[Squad Submit] Failed to update user stats:", statsErr)
    }

    // Section 8.2: Soft detection for admin review only (never penalizes student automatically)
    if (total >= 10 && txRes.timeTakenSec < Math.round(total * 1.5) && accuracy >= 70) {
      void logRiskSignal(firestore, {
        type: "fast_completion",
        uid: caller.uid,
        sessionId,
        deviceIdHash: caller.deviceIdHash,
        ipSubnetHash: caller.ipSubnetHash,
        detail: `Completed ${total} questions in ${txRes.timeTakenSec}s with ${accuracy}% accuracy.`,
      })
    } else if (total >= 10 && accuracy >= 70) {
      // Check if another participant in this squad (max 10 docs) submitted the exact same pattern
      void sessionRef
        .collection("participants")
        .where("answerPatternHash", "==", answerPatternHash)
        .limit(3)
        .get()
        .then((snap) => {
          const others = snap.docs.filter((d) => d.id !== caller.uid)
          if (others.length > 0) {
            return logRiskSignal(firestore, {
              type: "matching_answer_pattern",
              uid: caller.uid,
              sessionId,
              detail: `Identical ${total}-question answer pattern matched ${others.length} other participant(s) at ${accuracy}%.`,
            })
          }
        })
        .catch(() => {})
    }

    const reviewQuestions: SquadReviewQuestion[] = storedQuestions.map((q) => ({
      id: q.id,
      subject: q.subject,
      topic: q.topic,
      question: q.question,
      options: q.options,
      usesLatex: Boolean(q.usesLatex),
      correctIndex: q.correctIndex,
      explanation: q.explanation,
    }))

    const response: SquadSubmitResponse = {
      sessionId,
      score: correct,
      correct,
      total,
      accuracy,
      timeTakenSec: txRes.timeTakenSec,
      submittedAt: new Date(nowMs).toISOString(),
      reviewQuestions,
      answers: normalizedAnswers,
      achievementUnlocked,
    }

    return NextResponse.json(response)
  } catch (err) {
    console.error("[Squad Submit API]", err)
    return NextResponse.json({ error: "Could not submit answers." }, { status: 500 })
  }
}
