import { NextRequest, NextResponse } from "next/server"
import {
  ASYNC_TURN_DURATION_SECONDS,
  MAX_OPEN_LOBBIES_PER_USER,
  type ChallengeLobby,
} from "@/lib/challenge-types"
import { AVAILABLE_SSS_OBJECTIVE_SUBJECTS } from "@/lib/sss-config"
import {
  buildChallengePlayer,
  checkAndConsumeDailySlotTx,
  refundDailySlotTx,
  requireChallengeAuth,
  resolveUserCategory,
  sendChallengePush,
} from "@/lib/challenge-server"

export async function POST(req: NextRequest) {
  const authResult = await requireChallengeAuth(req)
  if ("error" in authResult) return authResult.error
  const { uid, adminDb } = authResult.ctx

  try {
    const body = await req.json().catch(() => ({}))
    const lobbyIdInput = typeof body.lobbyId === "string" ? body.lobbyId.trim() : ""
    const inviteCodeInput =
      typeof body.inviteCode === "string" ? body.inviteCode.trim().toUpperCase() : ""

    if (!lobbyIdInput && !inviteCodeInput) {
      return NextResponse.json(
        { error: "Provide a lobbyId or inviteCode to join." },
        { status: 400 }
      )
    }

    let targetLobbyRef: FirebaseFirestore.DocumentReference | null = null
    if (lobbyIdInput) {
      targetLobbyRef = adminDb.collection("gameLobbies").doc(lobbyIdInput)
    } else {
      const codeSnap = await adminDb
        .collection("gameLobbies")
        .where("inviteCode", "==", inviteCodeInput)
        .limit(5)
        .get()
      const waitingDoc = codeSnap.docs.find((d) => d.data().status === "waiting") || codeSnap.docs[0]
      if (!waitingDoc) {
        return NextResponse.json(
          { error: "No challenge lobby found with that invite code." },
          { status: 404 }
        )
      }
      targetLobbyRef = waitingDoc.ref
    }

    const now = new Date()
    const nowMs = now.getTime()
    const userRef = adminDb.collection("users").doc(uid)
    const myLobbiesQuery = adminDb
      .collection("gameLobbies")
      .where("playerIds", "array-contains", uid)
      .limit(20)

    const result = await adminDb.runTransaction(async (tx) => {
      const [lobbySnap, userSnap, myLobbiesSnap] = await Promise.all([
        tx.get(targetLobbyRef!),
        tx.get(userRef),
        tx.get(myLobbiesQuery),
      ])

      if (!lobbySnap.exists) {
        return { status: 404, payload: { error: "Challenge lobby does not exist." } }
      }

      const lobby = lobbySnap.data() as ChallengeLobby
      const userData = userSnap.exists ? userSnap.data() || {} : {}

      if (userData.isBanned) {
        return { status: 403, payload: { error: "Account is restricted from challenges." } }
      }

      if (lobby.playerIds.includes(uid)) {
        return { status: 200, payload: { lobby } }
      }

      if (lobby.status !== "waiting" || lobby.playerIds.length >= 2) {
        return {
          status: 409,
          payload: { error: "This challenge has already started or closed.", code: "LOBBY_UNAVAILABLE" },
        }
      }

      if (lobby.expiresAtMs && nowMs > lobby.expiresAtMs) {
        const hostUid = lobby.playerIds[0]
        const hostRef = hostUid ? adminDb.collection("users").doc(hostUid) : null
        const hostSnap = hostRef ? await tx.get(hostRef) : null
        tx.update(targetLobbyRef!, { status: "expired", updatedAtMs: nowMs })
        if (hostRef && hostSnap?.exists) {
          refundDailySlotTx(tx, hostRef, hostSnap.data(), now)
        }
        return { status: 410, payload: { error: "This challenge invite has expired." } }
      }

      if (lobby.invitedUid && lobby.invitedUid !== uid) {
        return {
          status: 403,
          payload: { error: "This private invite is reserved for another student." },
        }
      }

      const guestCategory = resolveUserCategory(userData)
      if (
        (body.category === "SSS" || body.category === "JSS") &&
        body.category !== guestCategory
      ) {
        return {
          status: 403,
          payload: {
            error: `This is a ${body.category} challenge. Your account is registered under ${guestCategory}.`,
            code: "CATEGORY_MISMATCH",
          },
        }
      }

      if (lobby.category !== guestCategory) {
        return {
          status: 403,
          payload: {
            error: `This is a ${lobby.category} challenge (${lobby.category === "JSS" ? "BECE" : "WAEC/NECO/JAMB"}). Only ${lobby.category} students can join.`,
            code: "CATEGORY_MISMATCH",
          },
        }
      }

      if (lobby.category === "SSS") {
        const examType = lobby.examType || "neco"
        if (examType !== "neco" || AVAILABLE_SSS_OBJECTIVE_SUBJECTS.neco.length === 0) {
          return {
            status: 400,
            payload: {
              error: "This SSS exam pool is not available yet.",
              code: "EXAM_TYPE_UNAVAILABLE",
            },
          }
        }
      }

      const activeOrWaitingCount = myLobbiesSnap.docs.filter((d) => {
        const dStatus = d.data().status
        const exp = Number(d.data().expiresAtMs || 0)
        return dStatus === "active" || (dStatus === "waiting" && exp > nowMs)
      }).length

      if (activeOrWaitingCount >= MAX_OPEN_LOBBIES_PER_USER) {
        return {
          status: 429,
          payload: {
            error: `You already have ${MAX_OPEN_LOBBIES_PER_USER} active or waiting challenges.`,
            code: "TOO_MANY_ACTIVE_LOBBIES",
          },
        }
      }

      const slotResult = checkAndConsumeDailySlotTx(tx, userRef, userData, now)
      if (!slotResult.allowed) {
        return {
          status: 403,
          payload: {
            error: "Daily free limit reached (2 challenges/day). Upgrade to StudyOS Pro for unlimited challenges.",
            code: "DAILY_CHALLENGE_LIMIT_REACHED",
            remaining: 0,
          },
        }
      }

      const guestPlayer = buildChallengePlayer(userData)
      const updatedPlayers = {
        ...lobby.players,
        [uid]: guestPlayer,
      }
      const updatedPlayerIds = [...lobby.playerIds, uid]

      // Joiner takes Turn 1 immediately so async matches begin with zero waiting
      const updates: Partial<ChallengeLobby> = {
        playerIds: updatedPlayerIds,
        players: updatedPlayers,
        status: "active",
        currentTurnUid: uid,
        roundNumber: 1,
        questionsInCurrentTurn: 0,
        turnStartedAtMs: nowMs,
        turnDurationSeconds: ASYNC_TURN_DURATION_SECONDS,
        updatedAtMs: nowMs,
      }

      tx.update(targetLobbyRef!, updates)

      return {
        status: 200,
        payload: {
          lobby: { ...lobby, ...updates },
          remainingDaily: slotResult.remainingAfter,
        },
        hostUid: lobby.playerIds[0],
        guestName: guestPlayer.displayName,
        category: lobby.category,
        lobbyId: lobby.id,
      }
    })

    if (result.status === 200 && result.hostUid) {
      await sendChallengePush({
        adminDb,
        recipientUid: result.hostUid,
        category: result.category!,
        lobbyId: result.lobbyId!,
        title: "Challenge Accepted!",
        body: `${result.guestName} joined your Study Challenge and is taking Turn 1.`,
      })
    }

    return NextResponse.json(result.payload, { status: result.status })
  } catch (err: any) {
    console.error("[Challenge Join Error]:", err)
    return NextResponse.json(
      { error: "Failed to join challenge", details: err?.message },
      { status: 500 }
    )
  }
}
