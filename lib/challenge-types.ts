import { SUBJECTS } from "./question-types"
import { AVAILABLE_SSS_OBJECTIVE_SUBJECTS, getSSSSubjectByKey, type SSSSubjectKey } from "./sss-config"
import { ADMIN_EMAIL } from "./constants"

export const FREE_DAILY_CHALLENGE_LIMIT = 2
export const ASYNC_TURN_DURATION_SECONDS = 24 * 60 * 60 // 24 hours per async turn
export const WAITING_LOBBY_TTL_SECONDS = 24 * 60 * 60 // 24 hours for async friend/open invite
export const QUESTION_TIME_LIMIT_SECONDS = 45
export const QUESTION_GRACE_SECONDS = 5
export const MAX_OPEN_LOBBIES_PER_USER = 3
export const CROWNS_TO_WIN = 3
export const STREAK_FOR_CROWN = 3
export const MAX_QUESTIONS_PER_TURN = 6
export const MAX_QUESTIONS_PER_MATCH = 30

export type ChallengeMode = "async"
export type ChallengeCategory = "JSS" | "SSS"
export type ChallengeVisibility = "open" | "direct"
export type ChallengeStatus = "waiting" | "active" | "finished" | "forfeited" | "expired"

export interface ChallengeWheelSubject {
  key: string
  label: string
  shortLabel: string
  accentHex: string
}

export interface ChallengePlayer {
  displayName: string
  photoURL: string | null
  schoolName: string | null
  score: number
  crowns: string[]
  streakInMatch: number
  answeredCount: number
  forfeited?: boolean
}

export interface ChallengeActiveQuestion {
  questionId: string
  subjectKey: string
  subjectLabel: string
  topic: string
  question: string
  options: string[]
  usesLatex: boolean
  isCrownQuestion: boolean
  targetCrownSubjectKey: string | null
  startedAtMs: number
  timeLimitSeconds: number
  submissionKey: string
  answeredByUid: string | null
  answeredOption: number | null
  wasCorrect: boolean | null
  correctOption: number | null
  explanation: string | null
}

export interface ChallengeLastTurnEvent {
  uid: string
  displayName: string
  subjectLabel: string
  wasCorrect: boolean
  earnedCrown: boolean
  timedOut: boolean
  atMs: number
}

export interface ChallengeLobby {
  id: string
  inviteCode: string
  category: ChallengeCategory
  examType?: "neco"
  mode: ChallengeMode
  visibility: ChallengeVisibility
  invitedUid?: string | null
  status: ChallengeStatus
  wheelSubjects: ChallengeWheelSubject[]

  playerIds: string[]
  players: Record<string, ChallengePlayer>

  currentTurnUid: string
  roundNumber: number
  questionsInCurrentTurn: number
  turnStartedAtMs: number
  turnDurationSeconds: number

  activeQuestion: ChallengeActiveQuestion | null
  lastTurnEvent: ChallengeLastTurnEvent | null
  usedQuestionIds: string[]
  winnerUid: string | null
  statsSettled: boolean
  createdAtMs: number
  updatedAtMs: number
  expiresAtMs: number
}

const JSS_WHEEL_ACCENTS: Record<string, { shortLabel: string; accentHex: string }> = {
  mathematics: { shortLabel: "Maths", accentHex: "#38bdf8" },
  english: { shortLabel: "English", accentHex: "#fbbf24" },
  bst: { shortLabel: "BST", accentHex: "#34d399" },
  nve: { shortLabel: "NVE", accentHex: "#a78bfa" },
  business: { shortLabel: "Business", accentHex: "#22d3ee" },
  history: { shortLabel: "History", accentHex: "#94a3b8" },
  pvs: { shortLabel: "PVS", accentHex: "#fb7185" },
  cca: { shortLabel: "CCA", accentHex: "#818cf8" },
  french: { shortLabel: "French", accentHex: "#fb923c" },
  crs: { shortLabel: "CRS", accentHex: "#2dd4bf" },
  igbo: { shortLabel: "Igbo", accentHex: "#facc15" },
  yoruba: { shortLabel: "Yoruba", accentHex: "#a3e635" },
}

const SSS_WHEEL_ACCENTS: Partial<Record<SSSSubjectKey, string>> = {
  english: "#fbbf24",
  biology: "#34d399",
  chemistry: "#22d3ee",
  economics: "#a78bfa",
  government: "#fb7185",
  agriculture: "#4ade80",
  crk: "#2dd4bf",
}

const DEFAULT_JSS_WHEEL_KEYS = ["mathematics", "english", "bst", "nve", "business", "history"] as const
const DEFAULT_SSS_NECO_WHEEL_KEYS: SSSSubjectKey[] = [
  "english",
  "biology",
  "chemistry",
  "economics",
  "government",
  "agriculture",
]

export function getMatchWheelSubjects(category: ChallengeCategory): ChallengeWheelSubject[] {
  if (category === "SSS") {
    const allowed = new Set(AVAILABLE_SSS_OBJECTIVE_SUBJECTS.neco)
    const keys = DEFAULT_SSS_NECO_WHEEL_KEYS.filter((k) => allowed.has(k))
    return keys.slice(0, 6).map((key) => {
      const info = getSSSSubjectByKey(key)
      return {
        key,
        label: info.name,
        shortLabel: info.shortName,
        accentHex: SSS_WHEEL_ACCENTS[key] || "#38bdf8",
      }
    })
  }

  return DEFAULT_JSS_WHEEL_KEYS.map((key) => {
    const subj = SUBJECTS.find((s) => s.key === key) || SUBJECTS[0]
    const meta = JSS_WHEEL_ACCENTS[key]
    return {
      key: subj.key,
      label: subj.name,
      shortLabel: meta?.shortLabel || subj.name,
      accentHex: meta?.accentHex || "#38bdf8",
    }
  })
}

export function todayChallengeDateUTC(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export function isUserProActive(
  user?: {
    isPro?: boolean
    proExpiresAt?: string | null
    email?: string | null
  } | null,
  nowMs: number = Date.now()
): boolean {
  if (!user) return false
  if (user.email === ADMIN_EMAIL) return true
  if (!user.isPro) return false
  if (!user.proExpiresAt) return true
  const expiresMs = Date.parse(user.proExpiresAt)
  if (Number.isNaN(expiresMs)) return true
  return expiresMs > nowMs
}

export function getChallengeQuotaUsedToday(
  user?: { challengeQuota?: { date: string; count: number } } | null,
  now: Date = new Date()
): number {
  const quota = user?.challengeQuota
  if (!quota) return 0
  if (quota.date !== todayChallengeDateUTC(now)) return 0
  return Math.max(0, quota.count || 0)
}

export function getRemainingDailyChallenges(
  user?: {
    isPro?: boolean
    proExpiresAt?: string | null
    email?: string | null
    challengeQuota?: { date: string; count: number }
  } | null,
  now: Date = new Date()
): number | "unlimited" {
  if (isUserProActive(user, now.getTime())) return "unlimited"
  const used = getChallengeQuotaUsedToday(user, now)
  return Math.max(0, FREE_DAILY_CHALLENGE_LIMIT - used)
}

export function computeChallengeWinner(
  lobby: Pick<ChallengeLobby, "playerIds" | "players">
): { winnerUid: string | null; isDraw: boolean } {
  if (lobby.playerIds.length < 2) {
    return { winnerUid: lobby.playerIds[0] || null, isDraw: false }
  }

  const [uidA, uidB] = lobby.playerIds
  const pA = lobby.players[uidA]
  const pB = lobby.players[uidB]
  if (!pA || !pB) return { winnerUid: null, isDraw: true }

  if (pA.forfeited && !pB.forfeited) return { winnerUid: uidB, isDraw: false }
  if (pB.forfeited && !pA.forfeited) return { winnerUid: uidA, isDraw: false }

  const crownsA = pA.crowns?.length || 0
  const crownsB = pB.crowns?.length || 0
  if (crownsA !== crownsB) {
    return { winnerUid: crownsA > crownsB ? uidA : uidB, isDraw: false }
  }

  if (pA.score !== pB.score) {
    return { winnerUid: pA.score > pB.score ? uidA : uidB, isDraw: false }
  }

  return { winnerUid: null, isDraw: true }
}
