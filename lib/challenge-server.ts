import { timingSafeEqual } from "crypto"
import { NextRequest, NextResponse } from "next/server"
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore"
import { ADMIN_EMAIL } from "./constants"
import {
  getAdminAuth,
  getAdminFirestore,
  getAdminMessaging,
  hasAdminCredentials,
} from "./firebase-admin"
import {
  CROWNS_TO_WIN,
  FREE_DAILY_CHALLENGE_LIMIT,
  MAX_QUESTIONS_PER_MATCH,
  MAX_QUESTIONS_PER_TURN,
  computeChallengeWinner,
  getChallengeQuotaUsedToday,
  isUserProActive,
  todayChallengeDateUTC,
  type ChallengeActiveQuestion,
  type ChallengeCategory,
  type ChallengeLastTurnEvent,
  type ChallengeLobby,
  type ChallengePlayer,
} from "./challenge-types"

export interface AuthenticatedChallengeContext {
  uid: string
  email: string
  adminDb: Firestore
}

export async function requireChallengeAuth(
  req: NextRequest
): Promise<{ ctx: AuthenticatedChallengeContext } | { error: NextResponse }> {
  if (!hasAdminCredentials()) {
    return {
      error: NextResponse.json(
        {
          error: "Server challenge service requires Firebase Admin credentials.",
          code: "ADMIN_UNCONFIGURED",
        },
        { status: 503 }
      ),
    }
  }

  const authHeader = req.headers.get("authorization") || ""
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
  if (!token) {
    return {
      error: NextResponse.json({ error: "Missing authentication token" }, { status: 401 }),
    }
  }

  const adminAuth = getAdminAuth()
  const adminDb = getAdminFirestore()
  if (!adminAuth || !adminDb) {
    return {
      error: NextResponse.json(
        { error: "Firebase Admin is unavailable", code: "ADMIN_UNAVAILABLE" },
        { status: 503 }
      ),
    }
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token)
    return {
      ctx: {
        uid: decoded.uid,
        email: decoded.email || "",
        adminDb,
      },
    }
  } catch (err) {
    console.warn("[Challenge Auth] Invalid ID token:", err)
    return {
      error: NextResponse.json({ error: "Invalid or expired session token" }, { status: 401 }),
    }
  }
}

export function generateInviteCode(length = 6): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
  let code = ""
  for (let i = 0; i < length; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return code
}

export function resolveUserCategory(userData: Record<string, any> | undefined): ChallengeCategory {
  return userData?.category === "SSS" ? "SSS" : "JSS"
}

export function buildChallengePlayer(
  userData: Record<string, any> | undefined,
  fallbackName = "Student"
): ChallengePlayer {
  return {
    displayName: userData?.displayName || fallbackName,
    photoURL: userData?.photoURL || null,
    schoolName: userData?.schoolName || userData?.school || null,
    score: 0,
    crowns: [],
    streakInMatch: 0,
    answeredCount: 0,
  }
}

export function checkAndConsumeDailySlotTx(
  tx: Transaction,
  userRef: FirebaseFirestore.DocumentReference,
  userData: Record<string, any>,
  now: Date = new Date()
): { allowed: boolean; isPro: boolean; remainingAfter: number | "unlimited" } {
  if (isUserProActive(userData, now.getTime())) {
    return { allowed: true, isPro: true, remainingAfter: "unlimited" }
  }

  const today = todayChallengeDateUTC(now)
  const usedToday = getChallengeQuotaUsedToday(userData, now)
  if (usedToday >= FREE_DAILY_CHALLENGE_LIMIT) {
    return { allowed: false, isPro: false, remainingAfter: 0 }
  }

  const nextCount = usedToday + 1
  tx.set(
    userRef,
    {
      challengeQuota: {
        date: today,
        count: nextCount,
      },
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  )

  return {
    allowed: true,
    isPro: false,
    remainingAfter: Math.max(0, FREE_DAILY_CHALLENGE_LIMIT - nextCount),
  }
}

export function refundDailySlotTx(
  tx: Transaction,
  userRef: FirebaseFirestore.DocumentReference,
  userData: Record<string, any> | undefined,
  now: Date = new Date()
): boolean {
  if (!userData || isUserProActive(userData, now.getTime())) return false
  const today = todayChallengeDateUTC(now)
  const quota = userData.challengeQuota
  if (!quota || quota.date !== today || (quota.count || 0) <= 0) return false

  tx.set(
    userRef,
    {
      challengeQuota: {
        date: today,
        count: Math.max(0, (quota.count || 0) - 1),
      },
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  )
  return true
}

/**
 * Atomically records Win/Loss/Draw counters in `users/{uid}.challengeStats`.
 * Explicitly NEVER modifies `currentStreak`, `longestStreak`, or Exam Practice stats.
 */
export function settleChallengeStatsTx(
  tx: Transaction,
  adminDb: Firestore,
  lobby: Pick<ChallengeLobby, "playerIds" | "players" | "statsSettled">
): string | null {
  if (lobby.statsSettled || lobby.playerIds.length < 2) {
    return null
  }

  const { winnerUid, isDraw } = computeChallengeWinner(lobby)
  for (const pid of lobby.playerIds) {
    const userRef = adminDb.collection("users").doc(pid)
    const outcomeField = isDraw ? "draws" : winnerUid === pid ? "wins" : "losses"
    tx.set(
      userRef,
      {
        challengeStats: {
          matchesPlayed: FieldValue.increment(1),
          [outcomeField]: FieldValue.increment(1),
        },
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )
  }

  return winnerUid
}

export async function sendChallengePush(params: {
  adminDb: Firestore
  recipientUid: string
  category: ChallengeCategory
  lobbyId: string
  title: string
  body: string
}): Promise<void> {
  try {
    const messaging = getAdminMessaging()
    if (!messaging) return

    const recipientSnap = await params.adminDb
      .collection("users")
      .doc(params.recipientUid)
      .get()
    if (!recipientSnap.exists) return

    const data = recipientSnap.data()
    const tokenSet = new Set<string>()
    if (typeof data?.fcmToken === "string" && data.fcmToken) {
      tokenSet.add(data.fcmToken)
    }
    if (Array.isArray(data?.fcmTokens)) {
      for (const t of data.fcmTokens) {
        if (typeof t === "string" && t) tokenSet.add(t)
      }
    }

    const tokens = Array.from(tokenSet)
    if (tokens.length === 0) return

    const baseRoute = params.category === "SSS" ? "/sss" : "/"
    const targetUrl = `${baseRoute}?tab=challenge&lobbyId=${encodeURIComponent(params.lobbyId)}`

    await messaging.sendEachForMulticast({
      tokens,
      notification: {
        title: params.title,
        body: params.body,
      },
      data: {
        url: targetUrl,
        lobbyId: params.lobbyId,
        type: "challenge",
      },
      webpush: {
        headers: { Urgency: "high" },
        notification: {
          icon: "/icon-192-removebg-preview.png",
          badge: "/icon-192-removebg-preview.png",
          tag: `challenge-${params.lobbyId}`,
          renotify: true,
        },
        fcmOptions: {
          link: targetUrl,
        },
      },
    })
  } catch (err) {
    console.warn("[Challenge Push] Non-fatal FCM error:", err)
  }
}

export interface GradeAnswerTxResult {
  updatedLobby: ChallengeLobby
  notifyOpponentUid: string | null
  notificationTitle: string | null
  notificationBody: string | null
}

/**
 * Shared atomic turn/match resolver used by `/api/challenge/answer` and
 * timeout recovery paths so rules, crowns, and stat settlement never diverge.
 */
export function applyGradedAnswerTx(params: {
  tx: Transaction
  adminDb: Firestore
  lobby: ChallengeLobby
  lobbyRef: FirebaseFirestore.DocumentReference
  uid: string
  selectedOption: number | null
  correctOption: number
  explanation: string
  timedOut: boolean
  nowMs: number
}): GradeAnswerTxResult {
  const {
    tx,
    adminDb,
    lobby,
    lobbyRef,
    uid,
    selectedOption,
    correctOption,
    explanation,
    timedOut,
    nowMs,
  } = params
  const aq = lobby.activeQuestion!
  const player = lobby.players[uid]
  const opponentUid = lobby.playerIds.find((id) => id !== uid) || null

  const isCorrect = !timedOut && selectedOption !== null && selectedOption === correctOption

  let nextCrowns = [...(player.crowns || [])]
  let nextStreakInMatch = player.streakInMatch || 0
  let earnedCrown = false

  if (isCorrect) {
    if (aq.isCrownQuestion && aq.targetCrownSubjectKey) {
      if (!nextCrowns.includes(aq.targetCrownSubjectKey)) {
        nextCrowns.push(aq.targetCrownSubjectKey)
        earnedCrown = true
      }
      nextStreakInMatch = 0
    } else {
      nextStreakInMatch += 1
    }
  } else {
    nextStreakInMatch = 0
  }

  const updatedPlayer: ChallengePlayer = {
    ...player,
    score: (player.score || 0) + (isCorrect ? 10 : 0),
    crowns: nextCrowns,
    streakInMatch: nextStreakInMatch,
    answeredCount: (player.answeredCount || 0) + 1,
  }

  const updatedPlayers: Record<string, ChallengePlayer> = {
    ...lobby.players,
    [uid]: updatedPlayer,
  }

  const updatedActiveQuestion: ChallengeActiveQuestion = {
    ...aq,
    answeredByUid: uid,
    answeredOption: selectedOption === null ? -1 : selectedOption,
    wasCorrect: isCorrect,
    correctOption,
    explanation,
  }

  const lastTurnEvent: ChallengeLastTurnEvent = {
    uid,
    displayName: player.displayName,
    subjectLabel: aq.subjectLabel,
    wasCorrect: isCorrect,
    earnedCrown,
    timedOut,
    atMs: nowMs,
  }

  const nextQuestionsInTurn = (lobby.questionsInCurrentTurn || 0) + 1
  const wonByCrowns = nextCrowns.length >= CROWNS_TO_WIN
  const reachedMaxQuestions = (lobby.usedQuestionIds?.length || 0) >= MAX_QUESTIONS_PER_MATCH

  let updates: Partial<ChallengeLobby>
  let notifyOpponentUid: string | null = null
  let notificationTitle: string | null = null
  let notificationBody: string | null = null

  if (wonByCrowns || reachedMaxQuestions) {
    const candidateLobby: ChallengeLobby = {
      ...lobby,
      players: updatedPlayers,
      activeQuestion: updatedActiveQuestion,
      lastTurnEvent,
      status: "finished",
    }
    const winnerUid = settleChallengeStatsTx(tx, adminDb, candidateLobby)
    updates = {
      players: updatedPlayers,
      activeQuestion: updatedActiveQuestion,
      lastTurnEvent,
      status: "finished",
      winnerUid,
      statsSettled: true,
      updatedAtMs: nowMs,
    }
    if (opponentUid) {
      notifyOpponentUid = opponentUid
      notificationTitle = "Challenge Finished!"
      notificationBody =
        winnerUid === uid
          ? `${player.displayName} won the Study Challenge (${nextCrowns.length} crowns). Tap to view results!`
          : winnerUid === opponentUid
            ? `You won your Study Challenge against ${player.displayName}!`
            : `Your Study Challenge with ${player.displayName} ended in a draw!`
    }
  } else if (isCorrect && nextQuestionsInTurn < MAX_QUESTIONS_PER_TURN) {
    updates = {
      players: updatedPlayers,
      activeQuestion: updatedActiveQuestion,
      lastTurnEvent,
      questionsInCurrentTurn: nextQuestionsInTurn,
      turnStartedAtMs: nowMs,
      updatedAtMs: nowMs,
    }
  } else {
    const nextTurnUid = opponentUid || uid
    updates = {
      players: updatedPlayers,
      activeQuestion: updatedActiveQuestion,
      lastTurnEvent,
      currentTurnUid: nextTurnUid,
      roundNumber: (lobby.roundNumber || 1) + 1,
      questionsInCurrentTurn: 0,
      turnStartedAtMs: nowMs,
      updatedAtMs: nowMs,
    }
    if (opponentUid) {
      notifyOpponentUid = opponentUid
      notificationTitle = "Your Turn in Study Challenge!"
      notificationBody = isCorrect
        ? `${player.displayName} finished their streak. It's your turn to spin!`
        : `${player.displayName} missed ${aq.subjectLabel}. Spin now to take the lead!`
    }
  }

  tx.update(lobbyRef, updates)

  return {
    updatedLobby: { ...lobby, ...updates },
    notifyOpponentUid,
    notificationTitle,
    notificationBody,
  }
}

export const TERMINAL_LOBBY_RETENTION_DAYS = 14
export const CLEANUP_BATCH_LIMIT = 200

function secretsEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

export async function requireChallengeCleanupAuth(
  req: NextRequest
): Promise<{ ctx: { adminDb: Firestore; actor: "cron" | "admin" } } | { error: NextResponse }> {
  const cronSecret = process.env.CRON_SECRET?.trim() || ""
  const authHeader = req.headers.get("authorization") || ""
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
  const headerSecret = req.headers.get("x-cron-secret")?.trim() || ""
  const suppliedSecret = bearer || headerSecret

  if (cronSecret && suppliedSecret && secretsEqual(suppliedSecret, cronSecret)) {
    if (!hasAdminCredentials()) {
      return {
        error: NextResponse.json(
          { error: "Server challenge service requires Firebase Admin credentials.", code: "ADMIN_UNCONFIGURED" },
          { status: 503 }
        ),
      }
    }
    const adminDb = getAdminFirestore()
    if (!adminDb) {
      return {
        error: NextResponse.json(
          { error: "Firebase Admin is unavailable", code: "ADMIN_UNAVAILABLE" },
          { status: 503 }
        ),
      }
    }
    return { ctx: { adminDb, actor: "cron" } }
  }

  const authResult = await requireChallengeAuth(req)
  if ("error" in authResult) return authResult
  if (authResult.ctx.email !== ADMIN_EMAIL) {
    return {
      error: NextResponse.json(
        { error: "Admin privileges required for challenge cleanup." },
        { status: 403 }
      ),
    }
  }
  return { ctx: { adminDb: authResult.ctx.adminDb, actor: "admin" } }
}

export interface ChallengeCleanupResult {
  expiredCount: number
  refundedCount: number
  prunedCount: number
  cutoffMs: number
}

/**
 * Expires stale waiting lobbies (refunding same-day free hosts) and prunes
 * terminal lobbies older than 14 days in bounded batches to protect Spark quotas.
 */
export async function runChallengeCleanup(
  adminDb: Firestore,
  now: Date = new Date()
): Promise<ChallengeCleanupResult> {
  const nowMs = now.getTime()
  const cutoffMs = nowMs - TERMINAL_LOBBY_RETENTION_DAYS * 24 * 60 * 60 * 1000

  let expiredCount = 0
  let refundedCount = 0

  const staleWaitingSnap = await adminDb
    .collection("gameLobbies")
    .where("status", "==", "waiting")
    .where("expiresAtMs", "<=", nowMs)
    .limit(CLEANUP_BATCH_LIMIT)
    .get()

  for (const docSnap of staleWaitingSnap.docs) {
    const lobbyRef = docSnap.ref
    const outcome = await adminDb.runTransaction(async (tx) => {
      const freshSnap = await tx.get(lobbyRef)
      if (!freshSnap.exists) return { expired: false, refunded: false }
      const lobby = freshSnap.data() as ChallengeLobby
      if (lobby.status !== "waiting" || !lobby.expiresAtMs || lobby.expiresAtMs > nowMs) {
        return { expired: false, refunded: false }
      }

      const hostUid = lobby.playerIds?.[0]
      const hostRef = hostUid ? adminDb.collection("users").doc(hostUid) : null
      const hostSnap = hostRef ? await tx.get(hostRef) : null

      tx.update(lobbyRef, {
        status: "expired",
        updatedAtMs: nowMs,
      })

      const refunded =
        hostRef && hostSnap?.exists
          ? refundDailySlotTx(tx, hostRef, hostSnap.data(), now)
          : false

      return { expired: true, refunded }
    })

    if (outcome.expired) expiredCount += 1
    if (outcome.refunded) refundedCount += 1
  }

  let prunedCount = 0
  const terminalStatuses = ["finished", "forfeited", "expired"] as const
  const docsToDelete: FirebaseFirestore.DocumentReference[] = []

  for (const status of terminalStatuses) {
    const remainingBudget = CLEANUP_BATCH_LIMIT - docsToDelete.length
    if (remainingBudget <= 0) break

    const snap = await adminDb
      .collection("gameLobbies")
      .where("status", "==", status)
      .where("updatedAtMs", "<=", cutoffMs)
      .limit(remainingBudget)
      .get()

    for (const docSnap of snap.docs) {
      docsToDelete.push(docSnap.ref)
    }
  }

  if (docsToDelete.length > 0) {
    const batch = adminDb.batch()
    for (const lobbyRef of docsToDelete) {
      batch.delete(lobbyRef.collection("serverState").doc("current"))
      batch.delete(lobbyRef)
    }
    await batch.commit()
    prunedCount = docsToDelete.length
  }

  return {
    expiredCount,
    refundedCount,
    prunedCount,
    cutoffMs,
  }
}
