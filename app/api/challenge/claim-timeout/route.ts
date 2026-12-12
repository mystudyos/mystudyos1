import { NextRequest, NextResponse } from "next/server"
import { QUESTION_GRACE_SECONDS, type ChallengeLobby } from "@/lib/challenge-types"
import {
  applyGradedAnswerTx,
  requireChallengeAuth,
  sendChallengePush,
  settleChallengeStatsTx,
} from "@/lib/challenge-server"

export async function POST(req: NextRequest) {
  const authResult = await requireChallengeAuth(req)
  if ("error" in authResult) return authResult.error
  const { uid, adminDb } = authResult.ctx

  try {
    const body = await req.json().catch(() => ({}))
    const lobbyId = typeof body.lobbyId === "string" ? body.lobbyId.trim() : ""
    if (!lobbyId) {
      return NextResponse.json({ error: "Missing lobbyId" }, { status: 400 })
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
        return { status: 200, payload: { lobby } }
      }

      const timedOutUid = lobby.currentTurnUid
      if (timedOutUid === uid) {
        return {
          status: 400,
          payload: { error: "You cannot claim a timeout on your own turn." },
        }
      }

      // Case 1: Full 24-hour async turn expired -> forfeit win for claimant
      const turnElapsedMs = nowMs - lobby.turnStartedAtMs
      if (turnElapsedMs > lobby.turnDurationSeconds * 1000) {
        const updatedPlayers = {
          ...lobby.players,
          [timedOutUid]: {
            ...lobby.players[timedOutUid],
            forfeited: true,
          },
        }
        const candidateLobby: ChallengeLobby = {
          ...lobby,
          players: updatedPlayers,
          status: "forfeited",
        }
        const winnerUid = settleChallengeStatsTx(tx, adminDb, candidateLobby)
        const updates: Partial<ChallengeLobby> = {
          players: updatedPlayers,
          status: "forfeited",
          winnerUid,
          statsSettled: true,
          updatedAtMs: nowMs,
        }
        tx.update(lobbyRef, updates)
        return {
          status: 200,
          payload: { lobby: { ...lobby, ...updates }, resolution: "turn_forfeited" },
        }
      }

      // Case 2: Opponent spun a question > 45s+grace ago and never submitted an answer -> pass turn
      const aq = lobby.activeQuestion
      if (
        aq &&
        aq.answeredOption === null &&
        (nowMs - aq.startedAtMs) / 1000 > aq.timeLimitSeconds + QUESTION_GRACE_SECONDS
      ) {
        const serverData = serverStateSnap.exists ? serverStateSnap.data() || {} : {}
        const graded = applyGradedAnswerTx({
          tx,
          adminDb,
          lobby,
          lobbyRef,
          uid: timedOutUid,
          selectedOption: null,
          correctOption: Number(serverData.correctOption ?? 0),
          explanation: String(serverData.explanation || "Question time expired."),
          timedOut: true,
          nowMs,
        })
        return {
          status: 200,
          payload: { lobby: graded.updatedLobby, resolution: "question_timed_out" },
          notifyOpponentUid: timedOutUid,
          notificationTitle: "Question Timed Out",
          notificationBody: `Your question timed out and the turn passed to ${lobby.players[uid]?.displayName || "your opponent"}.`,
          category: lobby.category,
        }
      }

      return {
        status: 409,
        payload: { error: "Turn window has not expired yet." },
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
    console.error("[Challenge Claim Timeout Error]:", err)
    return NextResponse.json(
      { error: "Failed to claim timeout", details: err?.message },
      { status: 500 }
    )
  }
}
