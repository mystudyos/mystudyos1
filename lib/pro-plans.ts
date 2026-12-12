/**
 * Isomorphic (client + server) Pro plan & entitlement primitives.
 *
 * Pure functions only — no Firebase imports — so this module is safe to bundle
 * into the client. The SERVER-AUTHORITATIVE access decision lives in
 * `lib/entitlements.ts` (`hasPro`). `isProForCategory` here is a client DISPLAY
 * mirror that must never grant access a server gate would deny.
 */
import { ADMIN_EMAIL } from "./constants"

export type ProCategory = "JSS" | "SSS"

export interface PlanConfig {
  category: ProCategory
  plan: string
  /** Price in Nigerian Naira (NGN). */
  amount: number
  durationDays: number
}

/**
 * The two Pro products are separate. A payment for one must never unlock the other.
 * JSS Pro: ₦500 / 60 days. SSS Pro: ₦1,000 / 90 days.
 */
export const PLANS: Record<ProCategory, PlanConfig> = {
  JSS: { category: "JSS", plan: "JSS Pro", amount: 500, durationDays: 60 },
  SSS: { category: "SSS", plan: "SSS Pro", amount: 1000, durationDays: 90 },
}

export const PRO_CATEGORIES: ProCategory[] = ["JSS", "SSS"]

export type EntitlementStatus = "active" | "expired" | "flagged"

export interface Entitlement {
  category: ProCategory
  plan: string
  amountPaid: number
  paystackReference: string
  startedAt: string
  expiresAt: string
  status: EntitlementStatus
}

export function isProCategory(value: unknown): value is ProCategory {
  return value === "JSS" || value === "SSS"
}

/** Map a Naira amount to the product it pays for. ₦500 → JSS, ₦1,000 → SSS. */
export function categoryFromAmount(amountNgn: number): ProCategory | null {
  if (!Number.isFinite(amountNgn)) return null
  if (amountNgn >= PLANS.SSS.amount) return "SSS"
  if (amountNgn >= PLANS.JSS.amount) return "JSS"
  return null
}

export function isEntitlementActive(
  ent: Partial<Entitlement> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!ent) return false
  if (ent.status && ent.status !== "active") return false
  if (!ent.expiresAt) return false
  const ms = Date.parse(ent.expiresAt)
  if (Number.isNaN(ms)) return false
  return ms > nowMs
}

/** Legacy (pre-entitlement) Pro decision from the flat users/{uid} fields. */
export function isLegacyProActive(
  user: { isPro?: boolean; proExpiresAt?: string | null } | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!user || !user.isPro) return false
  if (!user.proExpiresAt) return true
  const ms = Date.parse(user.proExpiresAt)
  if (Number.isNaN(ms)) return true
  return ms > nowMs
}

/**
 * Legacy Pro category inferred from the recorded payment amount.
 * Used as a fallback until the additive migration has written entitlements.
 */
export function legacyProCategory(
  user: { lastPaymentAmount?: number | null } | null | undefined
): ProCategory | null {
  return categoryFromAmount(Number(user?.lastPaymentAmount))
}

export interface ProSubject {
  email?: string | null
  category?: ProCategory | null
  isPro?: boolean
  proExpiresAt?: string | null
  lastPaymentAmount?: number | null
  entitlements?: Partial<Record<ProCategory, Entitlement>> | null
}

/**
 * HOTFIX mirror of the server rule: a legacy user whose only paid plan was the
 * ₦500 JSS plan is NOT Pro for SSS. Never revokes JSS.
 */
function legacyGrants(subject: ProSubject, category: ProCategory): boolean {
  if (!isLegacyProActive(subject)) return false
  // Legacy Pro only counts when the recorded payment maps to this category.
  // A bare `isPro` flag with no payment evidence is treated as untrusted.
  return legacyProCategory(subject) === category
}

/**
 * Category-aware Pro decision for client display only.
 * Prefer the server's `hasPro(uid, category)` for any real access gate.
 */
export function isProForCategory(
  subject: ProSubject | null | undefined,
  category: ProCategory,
  nowMs: number = Date.now()
): boolean {
  if (!subject) return false
  if (subject.email === ADMIN_EMAIL) return true
  if (isEntitlementActive(subject.entitlements?.[category], nowMs)) return true
  return legacyGrants(subject, category)
}

/** True if the subject has active Pro for ANY category (e.g. leaderboard badge). */
export function hasAnyPro(
  subject: ProSubject | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!subject) return false
  if (subject.email === ADMIN_EMAIL) return true
  return (
    isProForCategory(subject, "JSS", nowMs) || isProForCategory(subject, "SSS", nowMs)
  )
}
