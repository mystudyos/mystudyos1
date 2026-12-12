import { NextRequest, NextResponse } from "next/server"
import type { ChallengeLobby } from "@/lib/challenge-types"
import {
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

    const result = await adminDb.runTransaction(async (tx) => {
      const lobbySnap = await tx.get(lobbyRef)
      if (!lobbySnap.exists) {
        return { status: 404, payload: { error: "Challenge lobby not found." } }
      }

      const lobby = lobbySnap.data() as ChallengeLobby
      if (!lobby.playerIds.includes(uid)) {
        return { status: 403, payload: { error: "You are not a participant in this match." } }
      }

      if (lobby.status !== "active") {
        return { status: 409, payload: { error: "Only active matches can be forfeited." } }
      }

      const updatedPlayers = {
        ...lobby.players,
        [uid]: {
          ...lobby.players[uid],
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

      const opponentUid = lobby.playerIds.find((id) => id !== uid) || null
      return {
        status: 200,
        payload: { lobby: { ...lobby, ...updates } },
        opponentUid,
        forfeiterName: lobby.players[uid]?.displayName || "Your opponent",
        category: lobby.category,
      }
    })

    if (result.status === 200 && result.opponentUid) {
      await sendChallengePush({
        adminDb,
        recipientUid: result.opponentUid,
        category: result.category!,
        lobbyId,
        title: "You Won by Forfeit! 🏆",
        body: `${result.forfeiterName} forfeited your Study Challenge.`,
      })
    }

    return NextResponse.json(result.payload, { status: result.status })
  } catch (err: any) {
    console.error("[Challenge Forfeit Error]:", err)
    return NextResponse.json(
      { error: "Failed to forfeit match", details: err?.message },
      { status: 500 }
    )
  }
}
