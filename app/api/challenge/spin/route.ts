import { NextRequest, NextResponse } from "next/server"
import {
  QUESTION_GRACE_SECONDS,
  QUESTION_TIME_LIMIT_SECONDS,
  STREAK_FOR_CROWN,
  type ChallengeActiveQuestion,
  type ChallengeLobby,
} from "@/lib/challenge-types"
import { drawServerQuestion } from "@/lib/challenge-server-questions"
import { isSSSPaperAvailable, type SSSSubjectKey } from "@/lib/sss-config"
import {
  applyGradedAnswerTx,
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
    const lobbyId = typeof body.lobbyId === "string" ? body.lobbyId.trim() : ""
    const chosenCrownSubjectKey =
      typeof body.chosenCrownSubjectKey === "string"
        ? body.chosenCrownSubjectKey.trim()
        : null

    if (!lobbyId) {
      return NextResponse.json({ error: "Missing lobbyId" }, { status: 400 })
    }

    const nowMs = Date.now()
    const lobbyRef = adminDb.collection("gameLobbies").doc(lobbyId)
    const serverStateRef = lobbyRef.collection("serverState").doc("current")
    const userRef = adminDb.collection("users").doc(uid)

    const result = await adminDb.runTransaction(async (tx) => {
      const [lobbySnap, serverStateSnap, userSnap] = await Promise.all([
        tx.get(lobbyRef),
        tx.get(serverStateRef),
        tx.get(userRef),
      ])

      if (!lobbySnap.exists) {
        return { status: 404, payload: { error: "Challenge lobby not found." } }
      }

      const lobby = lobbySnap.data() as ChallengeLobby
      if (!lobby.playerIds.includes(uid)) {
        return { status: 403, payload: { error: "You are not a participant in this match." } }
      }

      const userCategory = resolveUserCategory(userSnap.exists ? userSnap.data() : undefined)
      if (userCategory !== lobby.category) {
        return {
          status: 403,
          payload: {
            error: `This is a ${lobby.category} challenge. Your account is registered under ${userCategory}.`,
            code: "CATEGORY_MISMATCH",
          },
        }
      }

      if (lobby.status !== "active") {
        return { status: 409, payload: { error: "Match is no longer active." } }
      }

      if (lobby.currentTurnUid !== uid) {
        return { status: 409, payload: { error: "It is not your turn right now." } }
      }

      if (nowMs - lobby.turnStartedAtMs > lobby.turnDurationSeconds * 1000) {
        return { status: 409, payload: { error: "Your 24-hour turn window has expired." } }
      }

      // Check existing unanswered activeQuestion: reuse if valid, or settle as timed-out (anti-skip!)
      if (lobby.activeQuestion && lobby.activeQuestion.answeredOption === null) {
        const elapsedSec = (nowMs - lobby.activeQuestion.startedAtMs) / 1000
        if (elapsedSec <= lobby.activeQuestion.timeLimitSeconds + QUESTION_GRACE_SECONDS) {
          return {
            status: 200,
            payload: { activeQuestion: lobby.activeQuestion, reused: true },
          }
        }

        const serverData = serverStateSnap.exists ? serverStateSnap.data() || {} : {}
        const graded = applyGradedAnswerTx({
          tx,
          adminDb,
          lobby,
          lobbyRef,
          uid,
          selectedOption: null,
          correctOption: Number(serverData.correctOption ?? 0),
          explanation: String(serverData.explanation || "Time expired on this question."),
          timedOut: true,
          nowMs,
        })

        return {
          status: 409,
          payload: {
            error: "Your previous question timed out and passed the turn.",
            code: "QUESTION_TIMED_OUT",
            lobby: graded.updatedLobby,
          },
          notifyOpponentUid: graded.notifyOpponentUid,
          notificationTitle: graded.notificationTitle,
          notificationBody: graded.notificationBody,
          category: lobby.category,
        }
      }

      const player = lobby.players[uid]
      if (!player) {
        return { status: 500, payload: { error: "Player record missing." } }
      }

      const unownedSubjects = lobby.wheelSubjects.filter(
        (s) => !player.crowns.includes(s.key)
      )
      const earnedStreakCrown =
        player.streakInMatch >= STREAK_FOR_CROWN && unownedSubjects.length > 0
      const surpriseCrownRoll =
        !earnedStreakCrown && unownedSubjects.length > 0 && Math.random() < 1 / 7

      const isCrownQuestion = earnedStreakCrown || surpriseCrownRoll

      let targetSubject =
        lobby.wheelSubjects[Math.floor(Math.random() * lobby.wheelSubjects.length)]
      if (isCrownQuestion) {
        const picked =
          (chosenCrownSubjectKey &&
            unownedSubjects.find((s) => s.key === chosenCrownSubjectKey)) ||
          unownedSubjects[Math.floor(Math.random() * unownedSubjects.length)]
        if (picked) targetSubject = picked
      }

      if (lobby.category === "SSS") {
        const examType = lobby.examType || "neco"
        if (!isSSSPaperAvailable(targetSubject.key as SSSSubjectKey, examType, "objective")) {
          return {
            status: 400,
            payload: {
              error: `Subject ${targetSubject.label} is not available for ${examType.toUpperCase()} Challenge.`,
              code: "EXAM_TYPE_UNAVAILABLE",
            },
          }
        }
      }

      const drawn = drawServerQuestion(
        lobby.category,
        targetSubject.key,
        lobby.usedQuestionIds || []
      )
      if (!drawn) {
        return {
          status: 500,
          payload: { error: `No questions available for ${targetSubject.label}.` },
        }
      }

      const nextQuestionNumber = (lobby.usedQuestionIds?.length || 0) + 1
      const submissionKey = `${lobby.roundNumber}:${nextQuestionNumber}:${drawn.questionId}`

      const activeQuestion: ChallengeActiveQuestion = {
        questionId: drawn.questionId,
        subjectKey: drawn.subjectKey,
        subjectLabel: drawn.subjectLabel,
        topic: drawn.topic,
        question: drawn.question,
        options: drawn.options,
        usesLatex: drawn.usesLatex,
        isCrownQuestion,
        targetCrownSubjectKey: isCrownQuestion ? targetSubject.key : null,
        startedAtMs: nowMs,
        timeLimitSeconds: QUESTION_TIME_LIMIT_SECONDS,
        submissionKey,
        answeredByUid: null,
        answeredOption: null,
        wasCorrect: null,
        correctOption: null,
        explanation: null,
      }

      tx.set(serverStateRef, {
        submissionKey,
        correctOption: drawn.correctOption,
        explanation: drawn.explanation,
        createdAtMs: nowMs,
      })

      tx.update(lobbyRef, {
        activeQuestion,
        usedQuestionIds: [...(lobby.usedQuestionIds || []), drawn.questionId],
        updatedAtMs: nowMs,
      })

      return {
        status: 200,
        payload: {
          activeQuestion,
          wheelTargetKey: targetSubject.key,
        },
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
    console.error("[Challenge Spin Error]:", err)
    return NextResponse.json(
      { error: "Failed to spin challenge wheel", details: err?.message },
      { status: 500 }
    )
  }
}
