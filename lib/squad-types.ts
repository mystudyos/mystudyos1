import type { SubjectKey } from "./question-types"
import type { SSSExamType, SSSSubjectKey } from "./sss-config"

export const SQUAD_STUDY_ENABLED =
  process.env.NEXT_PUBLIC_SQUAD_STUDY_ENABLED !== "false"

export const SQUAD_FREE_HOST_LIMIT = 3
export const SQUAD_FREE_COOLDOWN_HOURS = 24
export const SQUAD_FREE_COOLDOWN_MS = SQUAD_FREE_COOLDOWN_HOURS * 60 * 60 * 1000
export const SQUAD_PRO_DAILY_HOST_CAP = 20
export const SQUAD_MIN_SIZE = 2
export const SQUAD_MAX_SIZE = 10
export const SQUAD_MAX_ACTIVE_SESSIONS = 3
export const SQUAD_JOIN_GRACE_MIN = 10
export const SQUAD_SUBMIT_GRACE_SEC = 45
export const SQUAD_MIN_START_LEAD_MIN = 1
export const SQUAD_MAX_START_LEAD_DAYS = 7
export const SQUAD_SHORT_CODE_LENGTH = 10

export type SquadLevel = "JSS" | "SSS"
export type SquadExamType = "bece" | SSSExamType
export type SquadSubjectKey = SubjectKey | SSSSubjectKey
export type SquadStatus = "scheduled" | "live" | "ended" | "cancelled"
export type SquadParticipantStatus = "joined" | "started" | "submitted" | "removed"

export interface SquadParticipantPublic {
  uid: string
  displayName: string
  avatar: string | null
  school: string | null
  isHost: boolean
  isPro: boolean
  status: SquadParticipantStatus
  joinedAt: string
  startedAt: string | null
  submittedAt: string | null
  score: number | null
  correct: number | null
  total: number | null
  accuracy: number | null
  timeTakenSec: number | null
}

export interface SquadSessionPublic {
  id: string
  shortCode: string
  hostUid: string
  hostName: string
  hostAvatar: string | null
  hostIsPro: boolean
  level: SquadLevel
  examType: SquadExamType
  subjects: string[]
  subjectLabels: string[]
  questionCount: number
  durationMin: number
  squadSize: number
  maxParticipants: number
  participantCount: number
  startAt: string
  joinUntil: string
  hostTimezone: string
  status: SquadStatus
  createdAt: string
  serverNow: string
  isFull: boolean
  isExpired: boolean
  canJoin: boolean
  isJoined?: boolean
  isHost?: boolean
  myParticipant?: SquadParticipantPublic | null
  participants?: SquadParticipantPublic[]
}

export interface SquadQuestionClient {
  id: string
  subject: string
  topic: string
  question: string
  options: string[]
  usesLatex: boolean
}

export interface SquadReviewQuestion extends SquadQuestionClient {
  correctIndex: number
  explanation: string
}

export interface SquadUsageSummary {
  isPro: boolean
  emailVerified: boolean
  hostedCount: number
  freeHostLimit: number
  freeHostsRemaining: number
  freeCycleResetAt: string | null
  serverNow: string
  verifiedContactEmail?: string | null
  dailyHostedCount: number
  dailyLimit: number | null
  activeSessions: number
  canHost: boolean
  blockReason?: "email_unverified" | "free_limit" | "daily_limit" | "active_limit" | null
}

export interface SquadCreatePayload {
  level: SquadLevel
  examType: SquadExamType
  subjects: string[]
  squadSize: number
  questionCount: number
  durationMin: number
  hostTimezone: string
  startInOneMinute?: boolean
  startDate?: string // YYYY-MM-DD in hostTimezone
  startTime?: string // HH:mm in hostTimezone
}

export interface SquadStartResponse {
  sessionId: string
  questions: SquadQuestionClient[]
  startedAt: string
  expiresAt: string
  durationMin: number
  serverNow: string
}

export interface SquadSubmitResponse {
  sessionId: string
  score: number
  correct: number
  total: number
  accuracy: number
  timeTakenSec: number
  submittedAt: string
  reviewQuestions: SquadReviewQuestion[]
  answers: (number | null)[]
  achievementUnlocked: { title: string; streak: number } | null
}

export interface SquadResultsResponse {
  session: SquadSessionPublic
  leaderboard: SquadParticipantPublic[]
  allSubmitted: boolean
  serverNow: string
}

export interface SquadAdminSessionRow {
  id: string
  shortCode: string
  hostUid: string
  hostName: string
  level: SquadLevel
  examType: SquadExamType
  subjectLabels: string[]
  participantCount: number
  maxParticipants: number
  status: SquadStatus
  startAt: string
  createdAt: string
}

export interface SquadRiskSignalRow {
  id: string
  type: string
  sessionId: string | null
  uid: string | null
  detail: string
  createdAt: string
}

export interface SquadAdminOverview {
  sessionsToday: number
  activeCount: number
  freeHostsUsedTotal: number
  riskSignalCount: number
  activeSessions: SquadAdminSessionRow[]
  riskSignals: SquadRiskSignalRow[]
}

export function getSquadExamDisplayLabel(examType: SquadExamType): string {
  switch (examType) {
    case "bece":
      return "BECE"
    case "wassce":
      return "WAEC"
    case "neco":
      return "NECO"
    case "utme":
      return "JAMB"
  }
}

export function getSquadBaseUrl(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin
  }
  return "https://studyos1.online"
}

export function buildSquadShareUrl(shortCode: string): string {
  return `${getSquadBaseUrl()}/s/${shortCode}`
}
