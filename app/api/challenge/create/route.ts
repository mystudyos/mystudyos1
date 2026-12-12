import { NextRequest, NextResponse } from "next/server"
import {
  ASYNC_TURN_DURATION_SECONDS,
  MAX_OPEN_LOBBIES_PER_USER,
  WAITING_LOBBY_TTL_SECONDS,
  getMatchWheelSubjects,
  type ChallengeLobby,
  type ChallengeVisibility,
} from "@/lib/challenge-types"
import { AVAILABLE_SSS_OBJECTIVE_SUBJECTS } from "@/lib/sss-config"
import {
  buildChallengePlayer,
  checkAndConsumeDailySlotTx,
  generateInviteCode,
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
    const requestedVisibility: ChallengeVisibility =
      body.visibility === "direct" ? "direct" : "open"
    const targetOpponentUid =
      typeof body.targetOpponentUid === "string" && body.targetOpponentUid.trim()
        ? body.targetOpponentUid.trim()
        : null

    if (targetOpponentUid && targetOpponentUid === uid) {
      return NextResponse.json(
        { error: "You cannot challenge yourself." },
        { status: 400 }
      )
    }

    const now = new Date()
    const nowMs = now.getTime()
    const lobbyRef = adminDb.collection("gameLobbies").doc()
    const userRef = adminDb.collection("users").doc(uid)

    // Pre-check open/active lobby count outside transaction? No, run query inside tx!
    const existingLobbiesQuery = adminDb
      .collection("gameLobbies")
      .where("playerIds", "array-contains", uid)
      .limit(20)

    const result = await adminDb.runTransaction(async (tx) => {
      const [userSnap, myLobbiesSnap, opponentSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(existingLobbiesQuery),
        targetOpponentUid
          ? tx.get(adminDb.collection("users").doc(targetOpponentUid))
          : Promise.resolve(null),
      ])

      const userData = userSnap.exists ? userSnap.data() || {} : {}
      if (userData.isBanned) {
        return { status: 403, payload: { error: "Account is restricted from challenges." } }
      }

      if (targetOpponentUid && (!opponentSnap || !opponentSnap.exists)) {
        return { status: 404, payload: { error: "Target student not found." } }
      }
      if (targetOpponentUid && opponentSnap?.data()?.isBanned) {
        return { status: 400, payload: { error: "Target student cannot accept challenges." } }
      }

      const category = resolveUserCategory(userData)
      if (
        (body.category === "SSS" || body.category === "JSS") &&
        body.category !== category
      ) {
        return {
          status: 403,
          payload: {
            error: `This is a ${body.category} challenge. Your account is registered under ${category}.`,
            code: "CATEGORY_MISMATCH",
          },
        }
      }

      if (category === "SSS") {
        const requestedExam =
          typeof body.examType === "string" ? body.examType.trim().toLowerCase() : "neco"
        if (
          requestedExam !== "neco" ||
          AVAILABLE_SSS_OBJECTIVE_SUBJECTS.neco.length === 0
        ) {
          return {
            status: 400,
            payload: {
              error: `${requestedExam.toUpperCase()} challenge questions are not available yet. Only NECO is active for SSS.`,
              code: "EXAM_TYPE_UNAVAILABLE",
            },
          }
        }
      }

      if (targetOpponentUid) {
        const opponentCategory = resolveUserCategory(opponentSnap?.data())
        if (opponentCategory !== category) {
          return {
            status: 403,
            payload: {
              error: `You can only challenge other ${category} students (${category === "JSS" ? "BECE" : "WAEC/NECO/JAMB"}).`,
              code: "CATEGORY_MISMATCH",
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
            error: `You already have ${MAX_OPEN_LOBBIES_PER_USER} active or waiting challenges. Finish or cancel one first.`,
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

      const wheelSubjects = getMatchWheelSubjects(category)
      const inviteCode = generateInviteCode(6)

      const lobby: ChallengeLobby = {
        id: lobbyRef.id,
        inviteCode,
        category,
        ...(category === "SSS" ? { examType: "neco" as const } : {}),
        mode: "async",
        visibility: targetOpponentUid ? "direct" : requestedVisibility,
        invitedUid: targetOpponentUid,
        status: "waiting",
        wheelSubjects,
        playerIds: [uid],
        players: {
          [uid]: buildChallengePlayer(userData),
        },
        currentTurnUid: uid,
        roundNumber: 1,
        questionsInCurrentTurn: 0,
        turnStartedAtMs: nowMs,
        turnDurationSeconds: ASYNC_TURN_DURATION_SECONDS,
        activeQuestion: null,
        lastTurnEvent: null,
        usedQuestionIds: [],
        winnerUid: null,
        statsSettled: false,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        expiresAtMs: nowMs + WAITING_LOBBY_TTL_SECONDS * 1000,
      }

      tx.set(lobbyRef, lobby)

      return {
        status: 201,
        payload: {
          lobby,
          remainingDaily: slotResult.remainingAfter,
        },
        hostName: userData.displayName || "A classmate",
        category,
      }
    })

    if (result.status === 201 && targetOpponentUid) {
      await sendChallengePush({
        adminDb,
        recipientUid: targetOpponentUid,
        category: result.category!,
        lobbyId: lobbyRef.id,
        title: "New Study Challenge!",
        body: `${result.hostName} challenged you to an Async Trivia Duel. Tap to play!`,
      })
    }

    return NextResponse.json(result.payload, { status: result.status })
  } catch (err: any) {
    console.error("[Challenge Create Error]:", err)
    return NextResponse.json(
      { error: "Failed to create challenge lobby", details: err?.message },
      { status: 500 }
    )
  }
}
