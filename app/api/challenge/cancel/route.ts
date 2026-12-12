import { NextRequest, NextResponse } from "next/server"
import type { ChallengeLobby } from "@/lib/challenge-types"
import { refundDailySlotTx, requireChallengeAuth } from "@/lib/challenge-server"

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

    const now = new Date()
    const nowMs = now.getTime()
    const lobbyRef = adminDb.collection("gameLobbies").doc(lobbyId)
    const userRef = adminDb.collection("users").doc(uid)

    const result = await adminDb.runTransaction(async (tx) => {
      const [lobbySnap, userSnap] = await Promise.all([tx.get(lobbyRef), tx.get(userRef)])
      if (!lobbySnap.exists) {
        return { status: 404, payload: { error: "Challenge lobby not found" } }
      }

      const lobby = lobbySnap.data() as ChallengeLobby
      if (lobby.playerIds[0] !== uid) {
        return { status: 403, payload: { error: "Only the host can cancel a waiting lobby." } }
      }

      if (lobby.status !== "waiting") {
        return {
          status: 409,
          payload: { error: "Only waiting lobbies can be cancelled for a slot refund." },
        }
      }

      tx.update(lobbyRef, {
        status: "expired",
        updatedAtMs: nowMs,
      })

      const userData = userSnap.exists ? userSnap.data() : undefined
      refundDailySlotTx(tx, userRef, userData, now)

      return {
        status: 200,
        payload: { success: true, refunded: true },
      }
    })

    return NextResponse.json(result.payload, { status: result.status })
  } catch (err: any) {
    console.error("[Challenge Cancel Error]:", err)
    return NextResponse.json(
      { error: "Failed to cancel challenge lobby", details: err?.message },
      { status: 500 }
    )
  }
}
