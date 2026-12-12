import { NextRequest, NextResponse } from "next/server"
import { QUESTION_GRACE_SECONDS, type ChallengeLobby } from "@/lib/challenge-types"
import {
  applyGradedAnswerTx,
  requireChallengeAuth,
  sendChallengePush,
} from "@/lib/challenge-server"

export async function POST(req: NextRequest) {
  const authResult = await requireChallengeAuth(req)
  if ("error" in authResult) return authResult.error
  const { uid, adminDb } = authResult.ctx

  try {
    const body = await req.json().catch(() => ({}))
    const lobbyId = typeof body.lobbyId === "string" ? body.lobbyId.trim() : ""
    const submissionKey =
      typeof body.submissionKey === "string" ? body.submissionKey.trim() : ""
    const rawOption = body.selectedOption
    const selectedOption: number | null =
      typeof rawOption === "number" && Number.isInteger(rawOption) && rawOption >= 0 && rawOption <= 3
        ? rawOption
        : null

    if (!lobbyId || !submissionKey) {
      return NextResponse.json(
        { error: "Missing lobbyId or submissionKey" },
        { status: 400 }
      )
    }

    const nowMs = Date.now()
    const lobbyRef = adminDb.collection("gameLobbies").doc(lobbyId)
    const serverStateRef = lobbyRef.collection("serverState").doc("current")

    const result = await adminDb.runTransaction(async (tx) => {
      const [lobbySnap, serverStateSnap] = await Promise.all([
        tx.get(lobbyRef),
        tx.get(serverStateRef),
      ])

      if (!lobbySnap.exists) {
        return { status: 404, payload: { error: "Challenge lobby not found." } }
      }

      const lobby = lobbySnap.data() as ChallengeLobby
      if (!lobby.playerIds.includes(uid)) {
        return { status: 403, payload: { error: "You are not a participant in this match." } }
      }

      if (lobby.status !== "active") {
        return { status: 409, payload: { error: "Match is no longer active." } }
      }

      if (lobby.currentTurnUid !== uid) {
        return { status: 409, payload: { error: "It is not your turn." } }
      }

      const aq = lobby.activeQuestion
      if (!aq || aq.submissionKey !== submissionKey) {
        return {
          status: 409,
          payload: { error: "Question mismatch or expired submission key." },
        }
      }

      // Idempotent return if this exact question was already graded
      if (aq.answeredOption !== null) {
        return { status: 200, payload: { lobby, idempotent: true } }
      }

      const serverData = serverStateSnap.exists ? serverStateSnap.data() : null
      if (!serverData || serverData.submissionKey !== submissionKey) {
        return { status: 500, payload: { error: "Server answer key missing for this round." } }
      }

      const elapsedSec = (nowMs - aq.startedAtMs) / 1000
      const timedOut =
        selectedOption === null || elapsedSec > aq.timeLimitSeconds + QUESTION_GRACE_SECONDS

      const graded = applyGradedAnswerTx({
        tx,
        adminDb,
        lobby,
        lobbyRef,
        uid,
        selectedOption: timedOut ? null : selectedOption,
        correctOption: Number(serverData.correctOption ?? 0),
        explanation: String(serverData.explanation || ""),
        timedOut,
        nowMs,
      })

      return {
        status: 200,
        payload: { lobby: graded.updatedLobby },
        notifyOpponentUid: graded.notifyOpponentUid,
        notificationTitle: graded.notificationTitle,
        notificationBody: graded.notificationBody,
        category: lobby.category,
      }
    })

    if (result.notifyOpponentUid && result.notificationTitle && result.notificationBody) {
      await sendChallengePush({
        adminDb,
        recipientUid: result.notifyOpponentUid,
        category: result.category!,
        lobbyId,
        title: result.notificationTitle,
        body: result.notificationBody,
      })
    }

    return NextResponse.json(result.payload, { status: result.status })
  } catch (err: any) {
    console.error("[Challenge Answer Error]:", err)
    return NextResponse.json(
      { error: "Failed to grade answer", details: err?.message },
      { status: 500 }
    )
  }
}
