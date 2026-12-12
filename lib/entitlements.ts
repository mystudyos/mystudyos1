/**
 * SERVER-ONLY per-category Pro entitlements.
 *
 * Access is decided here — never from a client flag or the currently selected
 * category. Entitlements live at `users/{uid}/entitlements/{category}` and are
 * written exclusively by the Paystack webhook / migration via the admin SDK.
 */
import { getAdminFirestore } from "./firebase-admin"
import { FieldValue } from "firebase-admin/firestore"
import { ADMIN_EMAIL } from "./constants"
import {
  PLANS,
  isEntitlementActive,
  isLegacyProActive,
  legacyProCategory,
  type Entitlement,
  type ProCategory,
} from "./pro-plans"

export const ENTITLEMENTS_COLLECTION = "entitlements"

/**
 * SERVER-AUTHORITATIVE Pro check for a single category.
 *
 * 1. Admin (owner) email → always true.
 * 2. Active, unexpired entitlement for THIS category → true.
 * 3. Legacy fallback (pre-migration / hotfix window): only grants the category
 *    the recorded payment actually belongs to. A ₦500 JSS payment never
 *    unlocks SSS; a legacy Pro with no recorded amount never loses JSS.
 */
export async function hasPro(
  uid: string,
  category: ProCategory,
  preloadedUserData?: Record<string, any> | null
): Promise<boolean> {
  const db = getAdminFirestore()
  if (!db) return false

  const userData =
    preloadedUserData ??
    (await db.collection("users").doc(uid).get()).data() ??
    {}

  if (userData.email === ADMIN_EMAIL) return true

  const entSnap = await db
    .collection("users")
    .doc(uid)
    .collection(ENTITLEMENTS_COLLECTION)
    .doc(category)
    .get()

  if (entSnap.exists && isEntitlementActive(entSnap.data() as Partial<Entitlement>)) {
    return true
  }

  // Legacy fallback (hotfix): only when the recorded payment maps to THIS
  // category. A bare `isPro` flag with no payment evidence is not trusted.
  if (isLegacyProActive(userData) && legacyProCategory(userData) === category) {
    return true
  }

  return false
}

export interface WriteEntitlementInput {
  uid: string
  category: ProCategory
  amountPaid: number
  paystackReference: string
  startedAt?: Date
  expiresAt?: Date
  status?: Entitlement["status"]
}

/**
 * Admin-only write of a category entitlement. Merge-only — never deletes, never
 * touches the other category. Returns the persisted entitlement.
 */
export async function writeEntitlement(input: WriteEntitlementInput): Promise<Entitlement> {
  const db = getAdminFirestore()
  if (!db) throw new Error("Firebase Admin Firestore not initialized")

  const plan = PLANS[input.category]
  const startedAt = input.startedAt ?? new Date()
  const expiresAt =
    input.expiresAt ??
    new Date(startedAt.getTime() + plan.durationDays * 24 * 60 * 60 * 1000)

  const entitlement: Entitlement = {
    category: input.category,
    plan: plan.plan,
    amountPaid: input.amountPaid,
    paystackReference: input.paystackReference,
    startedAt: startedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    status: input.status ?? "active",
  }

  await db
    .collection("users")
    .doc(input.uid)
    .collection(ENTITLEMENTS_COLLECTION)
    .doc(input.category)
    .set({ ...entitlement, updatedAt: FieldValue.serverTimestamp() }, { merge: true })

  return entitlement
}

/**
 * Recompute the legacy compatibility fields (`isPro`, `proExpiresAt`) from the
 * union of active entitlements and any still-valid legacy Pro. Display/compat
 * only — access decisions never read these. Monotonic: never revokes an active
 * legacy Pro that has no entitlement yet.
 */
export async function syncLegacyProFields(uid: string): Promise<void> {
  const db = getAdminFirestore()
  if (!db) return

  const [userSnap, entSnap] = await Promise.all([
    db.collection("users").doc(uid).get(),
    db.collection("users").doc(uid).collection(ENTITLEMENTS_COLLECTION).get(),
  ])
  const userData = userSnap.data() || {}

  let anyActive = isLegacyProActive(userData)
  let maxExpiryMs = anyActive && userData.proExpiresAt ? Date.parse(userData.proExpiresAt) || 0 : 0

  entSnap.forEach((doc: any) => {
    const ent = doc.data() as Partial<Entitlement>
    if (isEntitlementActive(ent)) {
      anyActive = true
      const ms = ent.expiresAt ? Date.parse(ent.expiresAt) : 0
      if (Number.isFinite(ms) && ms > maxExpiryMs) maxExpiryMs = ms
    }
  })

  await db.collection("users").doc(uid).set(
    {
      isPro: anyActive,
      proExpiresAt: anyActive && maxExpiryMs ? new Date(maxExpiryMs).toISOString() : null,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  )
}
