import crypto from "crypto"
import { NextRequest } from "next/server"
import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore"
import { getAdminAuth, getAdminAppCheck, getAdminFirestore } from "./firebase-admin"
import { ADMIN_EMAIL } from "./constants"
import { hasPro } from "./entitlements"
import { type ProCategory } from "./pro-plans"
import {
  SQUAD_FREE_HOST_LIMIT,
  SQUAD_JOIN_GRACE_MIN,
  SQUAD_SHORT_CODE_LENGTH,
  type SquadParticipantPublic,
  type SquadSessionPublic,
  type SquadStatus,
} from "./squad-types"
import type { StoredSquadQuestion } from "./squad-question-bank"

const SHORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // No 0, O, 1, I, l
const URL_IN_NAME_REGEX =
  /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|ng|online|io|co|me|gg|xyz|tv|link)(?:\/\S*)?/gi

export interface VerifiedCaller {
  uid: string
  email: string
  emailVerified: boolean
  isGoogleOrAdmin: boolean
  displayName: string
  avatar: string | null
  deviceIdHash: string | null
  ipSubnetHash: string | null
}

function getHmacSecret(): string {
  return (
    process.env.SQUAD_HMAC_SECRET ||
    process.env.FIREBASE_CLIENT_EMAIL ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    "studyos-squad-hmac-v1"
  )
}

export function hmacHash(namespace: string, value: string): string {
  return crypto
    .createHmac("sha256", getHmacSecret())
    .update(`${namespace}:${value}`)
    .digest("hex")
}

export function normalizeEmailForLedger(rawEmail: string): string {
  const lower = rawEmail.trim().toLowerCase()
  const atIndex = lower.indexOf("@")
  if (atIndex <= 0) return lower

  let local = lower.slice(0, atIndex)
  let domain = lower.slice(atIndex + 1)

  if (domain === "googlemail.com") {
    domain = "gmail.com"
  }

  if (domain === "gmail.com") {
    const plusIdx = local.indexOf("+")
    if (plusIdx >= 0) {
      local = local.slice(0, plusIdx)
    }
    local = local.replace(/\./g, "")
  }

  return `${local}@${domain}`
}

export function extractIpSubnet(req: NextRequest): string | null {
  const forwarded = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || ""
  const firstIp = forwarded.split(",")[0]?.trim()
  if (!firstIp) return null

  const clean = firstIp.startsWith("::ffff:") ? firstIp.slice(7) : firstIp
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) {
    const parts = clean.split(".")
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`
  }
  if (clean.includes(":")) {
    const groups = clean.split(":").slice(0, 4).map((g) => g || "0")
    return `${groups.join(":")}::/64`
  }
  return null
}

export function extractHashedDeviceId(req: NextRequest): string | null {
  const raw = (req.headers.get("x-squad-device-id") || "").trim()
  if (!raw || raw.length < 8 || raw.length > 128) return null
  return hmacHash("device", raw)
}

export function extractHashedIpSubnet(req: NextRequest): string | null {
  const subnet = extractIpSubnet(req)
  if (!subnet) return null
  return hmacHash("ip_subnet", subnet)
}

export function sanitizeHostVisibleName(raw: string | null | undefined, fallback = "Student"): string {
  if (!raw) return fallback
  let withoutUrls = raw
  while (true) {
    const next = withoutUrls.replace(URL_IN_NAME_REGEX, "")
    if (next === withoutUrls) break
    withoutUrls = next
  }
  const cleaned = withoutUrls
    .replace(/[<>{}[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
  return cleaned || fallback
}

export function generateShortCode(): string {
  let out = ""
  for (let i = 0; i < SQUAD_SHORT_CODE_LENGTH; i++) {
    out += SHORT_CODE_ALPHABET[crypto.randomInt(SHORT_CODE_ALPHABET.length)]
  }
  return out
}

export function isShortCodeFormatValid(code: string): boolean {
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6,14}$/.test(code)
}

export async function verifyAppCheckIfConfigured(req: NextRequest): Promise<{ ok: boolean; error?: string }> {
  const enforce =
    process.env.SQUAD_ENFORCE_APP_CHECK === "true" ||
    Boolean(process.env.NEXT_PUBLIC_FIREBASE_APP_CHECK_SITE_KEY)
  const token = (req.headers.get("x-firebase-appcheck") || "").trim()

  if (!token) {
    if (enforce) {
      return { ok: false, error: "App verification failed. Please reload and try again." }
    }
    return { ok: true }
  }

  const adminAppCheck = getAdminAppCheck()
  if (!adminAppCheck) {
    return enforce
      ? { ok: false, error: "App Check verifier unavailable." }
      : { ok: true }
  }

  try {
    await adminAppCheck.verifyToken(token)
    return { ok: true }
  } catch {
    return { ok: false, error: "Invalid App Check token. Please reload." }
  }
}

export async function verifySquadCaller(
  req: NextRequest
): Promise<{ caller?: VerifiedCaller; error?: string; status?: number }> {
  const appCheck = await verifyAppCheckIfConfigured(req)
  if (!appCheck.ok) {
    return { error: appCheck.error || "App Check failed", status: 401 }
  }

  const adminAuth = getAdminAuth()
  if (!adminAuth) {
    return { error: "Server auth is not configured.", status: 503 }
  }

  const authHeader = req.headers.get("authorization") || ""
  const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
  if (!idToken) {
    return { error: "Sign in required.", status: 401 }
  }

  try {
    const decoded = await adminAuth.verifyIdToken(idToken)
    const email = (decoded.email || "").trim().toLowerCase()
    const signInProvider = decoded.firebase?.sign_in_provider || ""
    const isGoogleOrAdmin = signInProvider === "google.com" || email === ADMIN_EMAIL
    return {
      caller: {
        uid: decoded.uid,
        email,
        emailVerified: Boolean(decoded.email_verified) || isGoogleOrAdmin,
        isGoogleOrAdmin,
        displayName: sanitizeHostVisibleName(
          decoded.name || (email ? email.split("@")[0] : "Student")
        ),
        avatar: typeof decoded.picture === "string" ? decoded.picture : null,
        deviceIdHash: extractHashedDeviceId(req),
        ipSubnetHash: extractHashedIpSubnet(req),
      },
    }
  } catch {
    return { error: "Session expired. Please sign in again.", status: 401 }
  }
}

export async function tryVerifyOptionalCaller(req: NextRequest): Promise<VerifiedCaller | null> {
  const authHeader = req.headers.get("authorization") || ""
  if (!authHeader.startsWith("Bearer ")) return null
  const result = await verifySquadCaller(req)
  return result.caller || null
}

/**
 * Server-authoritative Pro check directly from users/{uid}.
 * Never trusts client-side Pro flags.
 */
/**
 * @deprecated Category-blind legacy check. Kept only for reference — do NOT use
 * for access decisions. Use `isUserProForSquad` (category-aware) instead.
 */
export function isUserDocPro(data: Record<string, any> | undefined, email?: string): boolean {
  if (email && email.toLowerCase() === ADMIN_EMAIL) return true
  if (!data) return false
  if (typeof data.email === "string" && data.email.toLowerCase() === ADMIN_EMAIL) return true
  if (!data.isPro) return false
  if (data.proExpiresAt) {
    const expMs = new Date(data.proExpiresAt).getTime()
    if (Number.isFinite(expMs) && expMs < Date.now()) {
      return false
    }
  }
  return true
}

/**
 * SERVER-AUTHORITATIVE, category-aware Pro check for Squad Study hosting.
 * Squad is cross-category, so we gate on the host's own profile category via
 * the per-category entitlement (hasPro). Never trusts a client-side Pro flag.
 */
export async function isUserProForSquad(
  uid: string,
  data: Record<string, any> | undefined,
  email?: string
): Promise<boolean> {
  if (email && email.toLowerCase() === ADMIN_EMAIL) return true
  if (data && typeof data.email === "string" && data.email.toLowerCase() === ADMIN_EMAIL) return true
  const category: ProCategory = data?.category === "SSS" ? "SSS" : "JSS"
  return hasPro(uid, category, data || {})
}

export function tsToIso(value: any): string {
  if (!value) return new Date(0).toISOString()
  if (value instanceof Timestamp) return value.toDate().toISOString()
  if (typeof value.toDate === "function") return value.toDate().toISOString()
  if (typeof value === "string") return value
  if (typeof value === "number") return new Date(value).toISOString()
  if (typeof value.seconds === "number") return new Date(value.seconds * 1000).toISOString()
  return new Date(0).toISOString()
}

export function tsToMillis(value: any): number {
  if (!value) return 0
  if (value instanceof Timestamp) return value.toMillis()
  if (typeof value.toMillis === "function") return value.toMillis()
  if (typeof value === "number") return value
  if (typeof value === "string") {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? 0 : ms
  }
  if (typeof value.seconds === "number") return value.seconds * 1000
  return 0
}

export function computeEffectiveStatus(
  storedStatus: SquadStatus,
  startAtMs: number,
  durationMin: number,
  nowMs: number
): SquadStatus {
  if (storedStatus === "cancelled" || storedStatus === "ended") return storedStatus
  const sessionHardEndMs =
    startAtMs + (SQUAD_JOIN_GRACE_MIN + durationMin + 5) * 60_000
  if (nowMs >= sessionHardEndMs) return "ended"
  if (nowMs >= startAtMs) return "live"
  return "scheduled"
}

export function serializeParticipant(
  uid: string,
  data: Record<string, any>,
  hostUid: string
): SquadParticipantPublic {
  return {
    uid,
    displayName: sanitizeHostVisibleName(data.displayName, "Student"),
    avatar: typeof data.avatar === "string" ? data.avatar : null,
    school: typeof data.school === "string" ? data.school : null,
    isHost: uid === hostUid,
    isPro: Boolean(data.isPro),
    status: (data.status as SquadParticipantPublic["status"]) || "joined",
    joinedAt: tsToIso(data.joinedAt),
    startedAt: data.startedAt ? tsToIso(data.startedAt) : null,
    submittedAt: data.submittedAt ? tsToIso(data.submittedAt) : null,
    score: typeof data.score === "number" ? data.score : null,
    correct: typeof data.correct === "number" ? data.correct : null,
    total: typeof data.total === "number" ? data.total : null,
    accuracy: typeof data.accuracy === "number" ? data.accuracy : null,
    timeTakenSec: typeof data.timeTakenSec === "number" ? data.timeTakenSec : null,
  }
}

export function serializeSessionPublic(
  id: string,
  data: Record<string, any>,
  nowMs: number,
  opts: {
    callerUid?: string | null
    participants?: SquadParticipantPublic[]
    myParticipant?: SquadParticipantPublic | null
  } = {}
): SquadSessionPublic {
  const startAtMs = tsToMillis(data.startAt)
  const joinUntilMs = tsToMillis(data.joinUntil)
  const durationMin = Number(data.durationMin) || 20
  const status = computeEffectiveStatus(
    (data.status as SquadStatus) || "scheduled",
    startAtMs,
    durationMin,
    nowMs
  )
  const participantCount = Number(data.participantCount) || 0
  const maxParticipants = Number(data.maxParticipants || data.squadSize) || 2
  const isFull = participantCount >= maxParticipants
  const isExpired =
    status === "ended" ||
    status === "cancelled" ||
    (joinUntilMs > 0 && nowMs > joinUntilMs)

  const isHost = Boolean(opts.callerUid && opts.callerUid === data.hostUid)
  const isJoined = Boolean(
    opts.myParticipant && opts.myParticipant.status !== "removed"
  )

  return {
    id,
    shortCode: String(data.shortCode || ""),
    hostUid: String(data.hostUid || ""),
    hostName: sanitizeHostVisibleName(data.hostName, "Host"),
    hostAvatar: typeof data.hostAvatar === "string" ? data.hostAvatar : null,
    hostIsPro: Boolean(data.hostIsPro),
    level: data.level === "JSS" ? "JSS" : "SSS",
    examType: data.examType || "wassce",
    subjects: Array.isArray(data.subjects) ? data.subjects : [],
    subjectLabels: Array.isArray(data.subjectLabels) ? data.subjectLabels : [],
    questionCount: Number(data.questionCount) || 20,
    durationMin,
    squadSize: Number(data.squadSize || maxParticipants),
    maxParticipants,
    participantCount,
    startAt: tsToIso(data.startAt),
    joinUntil: tsToIso(data.joinUntil),
    hostTimezone: String(data.hostTimezone || "Africa/Lagos"),
    status,
    createdAt: tsToIso(data.createdAt),
    serverNow: new Date(nowMs).toISOString(),
    isFull,
    isExpired,
    canJoin: !isExpired && !isFull,
    isJoined,
    isHost,
    myParticipant: opts.myParticipant ?? null,
    participants: opts.participants,
  }
}

export function sortSquadLeaderboard(
  participants: SquadParticipantPublic[]
): SquadParticipantPublic[] {
  return [...participants]
    .filter((p) => p.status !== "removed")
    .sort((a, b) => {
      const aDone = a.status === "submitted" && a.score !== null
      const bDone = b.status === "submitted" && b.score !== null
      if (aDone !== bDone) return aDone ? -1 : 1
      if (!aDone && !bDone) return a.joinedAt.localeCompare(b.joinedAt)
      // Ranking: highest score first, then fastest time
      if ((b.score ?? 0) !== (a.score ?? 0)) {
        return (b.score ?? 0) - (a.score ?? 0)
      }
      const aTime = a.timeTakenSec ?? Number.MAX_SAFE_INTEGER
      const bTime = b.timeTakenSec ?? Number.MAX_SAFE_INTEGER
      if (aTime !== bTime) return aTime - bTime
      return (a.submittedAt || "").localeCompare(b.submittedAt || "")
    })
}

// Fast in-memory sliding window (0 Firestore reads/writes) + optional Firestore counter for abuse
const memoryRateWindows = new Map<string, { count: number; resetAt: number }>()

export function checkMemoryRateLimit(
  key: string,
  maxHits: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now()
  const existing = memoryRateWindows.get(key)
  if (!existing || existing.resetAt <= now) {
    memoryRateWindows.set(key, { count: 1, resetAt: now + windowMs })
    if (memoryRateWindows.size > 5000) {
      for (const [k, v] of memoryRateWindows.entries()) {
        if (v.resetAt <= now) memoryRateWindows.delete(k)
      }
    }
    return { allowed: true, retryAfterSec: 0 }
  }

  if (existing.count >= maxHits) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    }
  }

  existing.count += 1
  return { allowed: true, retryAfterSec: 0 }
}

/**
 * Firestore-backed rate limit for critical write endpoints (create/join/submit)
 * and repeated bad short codes so limits hold across serverless instances.
 */
export async function checkFirestoreRateLimit(
  firestore: Firestore,
  key: string,
  maxHits: number,
  windowSec: number
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const nowMs = Date.now()
  const bucket = Math.floor(nowMs / (windowSec * 1000))
  const docId = hmacHash("ratelimit", `${key}:${bucket}`)
  const ref = firestore.collection("squadRateLimits").doc(docId)

  return firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const count = snap.exists ? Number(snap.data()?.count) || 0 : 0
    if (count >= maxHits) {
      const nextBucketMs = (bucket + 1) * windowSec * 1000
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((nextBucketMs - nowMs) / 1000)),
      }
    }
    tx.set(
      ref,
      {
        count: FieldValue.increment(1),
        expiresAt: Timestamp.fromMillis((bucket + 2) * windowSec * 1000),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )
    return { allowed: true, retryAfterSec: 0 }
  })
}

export async function logRiskSignal(
  firestore: Firestore,
  payload: {
    type: string
    uid?: string | null
    sessionId?: string | null
    ipSubnetHash?: string | null
    deviceIdHash?: string | null
    detail: string
  }
): Promise<void> {
  try {
    const thirtyDaysLater = Timestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000)
    await firestore.collection("riskSignals").add({
      type: payload.type,
      uid: payload.uid || null,
      sessionId: payload.sessionId || null,
      ipSubnetHash: payload.ipSubnetHash || null,
      deviceIdHash: payload.deviceIdHash || null,
      detail: payload.detail.slice(0, 240),
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: thirtyDaysLater,
    })
  } catch (err) {
    console.warn("[Squad] Failed to write risk signal:", err)
  }
}

export function getTodayUtcDateString(nowMs = Date.now()): string {
  const d = new Date(nowMs)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, "0")
  const day = String(d.getUTCDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

export function getTrialLedgerKeys(
  email: string,
  extraEmails: Array<string | null | undefined> = []
): string[] {
  const seen = new Set<string>()
  const keys: string[] = []
  for (const raw of [email, ...extraEmails]) {
    if (!raw || typeof raw !== "string") continue
    const normalized = normalizeEmailForLedger(raw)
    if (!normalized || !normalized.includes("@") || seen.has(normalized)) continue
    seen.add(normalized)
    keys.push(`email_${hmacHash("trial_email", normalized)}`)
  }
  return keys
}

export function computeFreeHostsRemaining(effectiveHostedCount: number): number {
  return Math.max(0, SQUAD_FREE_HOST_LIMIT - Math.max(0, effectiveHostedCount))
}

export interface FreeHostCycleState {
  cycleUsed: number
  freeHostsRemaining: number
  resetAtMs: number | null
}

/**
 * Evaluates a free user's active 3-host / 24-hour reset cycle across
 * squadUsage/{uid} and normalized email trial ledger records.
 * - Expired 24h cycles (nowMs >= resetAtMs) automatically reset to 0 used (3 remaining).
 * - Never reads shared device ledgers so Pro/Admin/sibling hosts on the same browser
 *   never contaminate a fresh free account.
 */
export function evaluateFreeHostCycle(
  records: Array<Record<string, any> | undefined | null>,
  nowMs: number = Date.now()
): FreeHostCycleState {
  let maxUsed = 0
  let latestActiveResetMs = 0

  for (const rec of records) {
    if (!rec) continue
    const rawResetMs = tsToMillis(rec.freeCycleResetAt)
    // If this record's 24h cooldown already elapsed, treat its cycle as reset
    if (rawResetMs > 0 && nowMs >= rawResetMs) {
      continue
    }
    const used = Math.max(0, Math.floor(Number(rec.freeCycleUsed) || 0))
    if (used > maxUsed) {
      maxUsed = used
    }
    if (rawResetMs > nowMs && rawResetMs > latestActiveResetMs) {
      latestActiveResetMs = rawResetMs
    }
  }

  const clampedUsed = Math.min(SQUAD_FREE_HOST_LIMIT, maxUsed)
  const freeHostsRemaining = Math.max(0, SQUAD_FREE_HOST_LIMIT - clampedUsed)
  const resetAtMs =
    freeHostsRemaining === 0 && latestActiveResetMs > nowMs
      ? latestActiveResetMs
      : null

  return {
    cycleUsed: clampedUsed,
    freeHostsRemaining,
    resetAtMs,
  }
}

const BASIC_REAL_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function isValidRealEmail(rawEmail: string): boolean {
  const email = rawEmail.trim().toLowerCase()
  if (!email || email.length > 254) return false
  if (!BASIC_REAL_EMAIL_REGEX.test(email)) return false
  const atIndex = email.indexOf("@")
  if (atIndex <= 0 || atIndex !== email.lastIndexOf("@")) return false
  const localPart = email.slice(0, atIndex)
  const domainPart = email.slice(atIndex + 1)
  return localPart.length <= 64 && domainPart.length >= 4 && domainPart.includes(".")
}

export function hashAltEmailOtp(uid: string, code: string): string {
  return hmacHash("alt_email_otp", `${uid}:${code.trim()}`)
}

export function hashAltEmailKey(rawEmail: string): string {
  return hmacHash("alt_email_claim", normalizeEmailForLedger(rawEmail))
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))
  } catch {
    return false
  }
}

function computeTopSubjectFromBreakdown(
  breakdown: Record<string, { answered?: number; correct?: number }>
): string | null {
  let top: string | null = null
  let best = -1
  for (const [subj, stats] of Object.entries(breakdown)) {
    const answered = Number(stats?.answered) || 0
    if (answered > best) {
      best = answered
      top = subj
    }
  }
  return top
}

/**
 * Section 0 Rule #2:
 * Feed Squad Study results through the exact same scoring & stats pipeline as Exam Practice:
 * - Append-only quizResults entry under users/{uid}/quizResults
 * - FieldValue.increment() for totalQuestions, totalCorrect, quizzesTaken
 * - Dot-notation FieldValue.increment() for subjectBreakdown.<subj>.answered / .correct
 *   (NEVER rebuilds or overwrites the whole subjectBreakdown map)
 * - Same monotonic streak (+1 per new calendar day, never resets on missed days) & achievements
 */
export async function recordSquadResultToUserStats(
  firestore: Firestore,
  params: {
    uid: string
    sessionId: string
    questions: StoredSquadQuestion[]
    selectedOptions: (number | null)[]
    timeTakenSec: number
  }
): Promise<{ title: string; streak: number } | null> {
  const { uid, sessionId, questions, selectedOptions, timeTakenSec } = params
  const total = questions.length
  const details = questions.map((q, i) => {
    const selectedOption =
      typeof selectedOptions[i] === "number" ? selectedOptions[i] : null
    return {
      questionId: q.id,
      subject: q.subject,
      correct: selectedOption === q.correctIndex,
      selectedOption,
      correctOption: q.correctIndex,
    }
  })

  const score = details.filter((d) => d.correct).length
  const accuracy = total > 0 ? Math.round((score / total) * 100) : 0
  const subjects = [...new Set(questions.map((q) => q.subject))]

  const subjectDelta: Record<string, { answered: number; correct: number }> = {}
  for (const d of details) {
    if (!subjectDelta[d.subject]) {
      subjectDelta[d.subject] = { answered: 0, correct: 0 }
    }
    subjectDelta[d.subject].answered += 1
    if (d.correct) subjectDelta[d.subject].correct += 1
  }

  // 1. Append quiz result document (strictly append-only, deterministic docId prevents duplicate writes)
  const resultDocRef = firestore
    .collection("users")
    .doc(uid)
    .collection("quizResults")
    .doc(`squad_${sessionId}`)

  const userRef = firestore.collection("users").doc(uid)

  return firestore.runTransaction(async (tx) => {
    const [existingResultSnap, userSnap] = await Promise.all([
      tx.get(resultDocRef),
      tx.get(userRef),
    ])

    // Idempotent guard: never double-count stats for the same squad session
    if (existingResultSnap.exists) {
      return null
    }

    const reviewQuestions = questions.map((q) => ({
      id: q.id,
      subject: q.subject,
      topic: q.topic || "General",
      question: q.question,
      options: q.options,
      correctIndex: q.correctIndex,
      usesLatex: Boolean(q.usesLatex),
    }))

    tx.set(resultDocRef, {
      score,
      total,
      accuracy,
      subjects,
      answeredAt: FieldValue.serverTimestamp(),
      timeTakenSeconds: Math.max(1, Math.round(timeTakenSec)),
      details,
      reviewQuestions,
      mode: "exam",
      source: "squad",
      squadSessionId: sessionId,
    })

    const existing = (userSnap.exists ? userSnap.data() : {}) as Record<string, any>
    const prevTotalQuestions = Number(existing.totalQuestions) || 0
    const prevTotalCorrect = Number(existing.totalCorrect) || 0
    const totalQuestionsNew = prevTotalQuestions + total
    const totalCorrectNew = prevTotalCorrect + score
    const newAccuracy =
      totalQuestionsNew > 0
        ? Math.round((totalCorrectNew / totalQuestionsNew) * 100)
        : Number(existing.accuracy) || 0

    // Compute topSubject in-memory from existing + delta WITHOUT overwriting subjectBreakdown map
    const simulatedBreakdown: Record<string, { answered: number; correct: number }> = {
      ...(existing.subjectBreakdown || {}),
    }
    for (const [subj, delta] of Object.entries(subjectDelta)) {
      const prev = simulatedBreakdown[subj] || { answered: 0, correct: 0 }
      simulatedBreakdown[subj] = {
        answered: (Number(prev.answered) || 0) + delta.answered,
        correct: (Number(prev.correct) || 0) + delta.correct,
      }
    }
    const topSubject = computeTopSubjectFromBreakdown(simulatedBreakdown)

    // Same streak logic as Exam Practice (never deducts on missed days)
    const today = getTodayUtcDateString()
    const prevStreak = Number(existing.currentStreak) || 0
    const prevLastQuizDate = typeof existing.lastQuizDate === "string" ? existing.lastQuizDate : null
    const newStreak =
      prevLastQuizDate === today
        ? Math.max(prevStreak, 1)
        : prevStreak + 1
    const longestStreak = Math.max(Number(existing.longestStreak) || 0, newStreak)

    const existingAchievements: string[] = Array.isArray(existing.achievements)
      ? existing.achievements
      : []
    const unlocked: string[] = []
    let achievementUnlocked: { title: string; streak: number } | null = null

    if (newStreak === 7 && !existingAchievements.includes("7 Day Warrior 🛡️")) {
      unlocked.push("7 Day Warrior 🛡️")
      achievementUnlocked = { title: "7 Day Warrior 🛡️", streak: newStreak }
    }
    if (newStreak === 30 && !existingAchievements.includes("Monthly Master 🎓")) {
      unlocked.push("Monthly Master 🎓")
      achievementUnlocked = { title: "Monthly Master 🎓", streak: newStreak }
    }
    if (newStreak === 100 && !existingAchievements.includes("Study Legend 👑")) {
      unlocked.push("Study Legend 👑")
      achievementUnlocked = { title: "Study Legend 👑", streak: newStreak }
    }

    if (userSnap.exists) {
      const updates: Record<string, any> = {
        totalQuestions: FieldValue.increment(total),
        totalCorrect: FieldValue.increment(score),
        quizzesTaken: FieldValue.increment(1),
        accuracy: newAccuracy,
        currentStreak: newStreak,
        longestStreak,
        lastQuizDate: today,
        topSubject,
        updatedAt: FieldValue.serverTimestamp(),
      }
      if (unlocked.length > 0) {
        updates.achievements = FieldValue.arrayUnion(...unlocked)
      }
      // Dot-notation increments preserve all other keys in subjectBreakdown atomically
      for (const [subj, delta] of Object.entries(subjectDelta)) {
        const safeSubj = subj.replace(/\./g, "_")
        updates[`subjectBreakdown.${safeSubj}.answered`] = FieldValue.increment(delta.answered)
        updates[`subjectBreakdown.${safeSubj}.correct`] = FieldValue.increment(delta.correct)
      }
      tx.update(userRef, updates)
    } else {
      tx.set(
        userRef,
        {
          totalQuestions: totalQuestionsNew,
          totalCorrect: totalCorrectNew,
          quizzesTaken: 1,
          accuracy: newAccuracy,
          currentStreak: newStreak,
          longestStreak,
          lastQuizDate: today,
          topSubject,
          subjectBreakdown: subjectDelta,
          achievements: unlocked,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )
    }

    return achievementUnlocked
  })
}
