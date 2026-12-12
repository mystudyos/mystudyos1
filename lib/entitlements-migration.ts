/**
 * SERVER-ONLY, ADDITIVE migration: back-fill per-category entitlements from the
 * payment ledger and legacy user docs. Never deletes, never overwrites an
 * existing entitlement, never revokes access. Undeterminable cases are flagged
 * for manual review instead of guessed.
 */
import { getAdminFirestore } from "./firebase-admin"
import { PLANS, categoryFromAmount, type ProCategory } from "./pro-plans"
import { ENTITLEMENTS_COLLECTION, writeEntitlement } from "./entitlements"

export interface MigrationDetail {
  uid: string
  email?: string
  category?: ProCategory | null
  amountPaid?: number
  reason: string
}

export interface MigrationReport {
  dryRun: boolean
  scannedPayments: number
  scannedProUsers: number
  entitlementsCreated: number
  usersFlagged: number
  details: MigrationDetail[]
}

const DAY_MS = 24 * 60 * 60 * 1000

function toDate(value: any): Date | null {
  if (!value) return null
  if (value instanceof Date) return value
  if (typeof value?.toDate === "function") return value.toDate()
  if (typeof value?.seconds === "number") return new Date(value.seconds * 1000)
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : new Date(ms)
}

/**
 * Runs the additive migration. `dryRun: true` reports what WOULD be written
 * without touching Firestore.
 */
export async function migrateEntitlements(
  opts: { dryRun?: boolean } = {}
): Promise<MigrationReport> {
  const db = getAdminFirestore()
  if (!db) throw new Error("Firebase Admin Firestore not initialized")

  const dryRun = Boolean(opts.dryRun)
  const report: MigrationReport = {
    dryRun,
    scannedPayments: 0,
    scannedProUsers: 0,
    entitlementsCreated: 0,
    usersFlagged: 0,
    details: [],
  }

  const hasEntitlement = async (uid: string, category: ProCategory): Promise<boolean> => {
    const snap = await db
      .collection("users")
      .doc(uid)
      .collection(ENTITLEMENTS_COLLECTION)
      .doc(category)
      .get()
    return snap.exists
  }

  // ── 1. Authoritative source: the payment ledger ──
  const payments = await db.collection("payments").get()
  report.scannedPayments = payments.size

  for (const doc of payments.docs) {
    const d = doc.data() || {}
    if (d.status && d.status !== "success") continue
    const uid = d.userId
    if (!uid) continue
    const amountPaid = Number(d.amount) || 0
    const category = categoryFromAmount(amountPaid)

    if (!category) {
      report.usersFlagged++
      report.details.push({
        uid,
        category: null,
        amountPaid,
        reason: `Unrecognized payment amount ₦${amountPaid} (ref ${doc.id}) — manual review`,
      })
      continue
    }

    if (await hasEntitlement(uid, category)) continue

    const startedAt = toDate(d.paidAt) || toDate(d.createdAt) || new Date()
    const expiresAt = new Date(startedAt.getTime() + PLANS[category].durationDays * DAY_MS)
    if (!dryRun) {
      await writeEntitlement({
        uid,
        category,
        amountPaid,
        paystackReference: doc.id,
        startedAt,
        expiresAt,
      })
    }
    report.entitlementsCreated++
  }

  // ── 2. Legacy Pro users with no payment record — infer from lastPaymentAmount ──
  const proUsers = await db.collection("users").where("isPro", "==", true).get()
  for (const doc of proUsers.docs) {
    report.scannedProUsers++
    const uid = doc.id
    const d = doc.data() || {}

    const existing = await db
      .collection("users")
      .doc(uid)
      .collection(ENTITLEMENTS_COLLECTION)
      .get()
    if (existing.size > 0) continue

    const category = categoryFromAmount(Number(d.lastPaymentAmount))
    if (!category) {
      report.usersFlagged++
      report.details.push({
        uid,
        email: d.email,
        amountPaid: Number(d.lastPaymentAmount) || undefined,
        reason:
          "Pro user without a determinable paid category (no payment record / lastPaymentAmount) — manual review",
      })
      continue
    }

    const startedAt = toDate(d.proActivatedAt) || new Date()
    const expiresAt =
      toDate(d.proExpiresAt) || new Date(startedAt.getTime() + PLANS[category].durationDays * DAY_MS)
    if (!dryRun) {
      await writeEntitlement({
        uid,
        category,
        amountPaid: Number(d.lastPaymentAmount) || PLANS[category].amount,
        paystackReference: d.lastPaymentReference || `migration-${uid}`,
        startedAt,
        expiresAt,
      })
    }
    report.entitlementsCreated++
  }

  return report
}

export interface CategoryMismatchRow {
  uid: string
  name?: string
  email?: string
  currentCategory: ProCategory | null
  paidCategory: ProCategory
  amountPaid: number
  paidAt?: string
}

/**
 * READ-ONLY report: users whose currently selected category differs from the
 * category their paid plan belongs to.
 */
export async function getCategoryMismatchReport(): Promise<CategoryMismatchRow[]> {
  const db = getAdminFirestore()
  if (!db) throw new Error("Firebase Admin Firestore not initialized")

  const rows: CategoryMismatchRow[] = []
  const users = await db.collection("users").get()

  for (const doc of users.docs) {
    const d = doc.data() || {}
    const entSnap = await db
      .collection("users")
      .doc(doc.id)
      .collection(ENTITLEMENTS_COLLECTION)
      .get()
    if (entSnap.empty) continue

    const current = (d.category === "SSS" ? "SSS" : d.category === "JSS" ? "JSS" : null) as
      | ProCategory
      | null

    entSnap.forEach((entDoc: any) => {
      const ent = entDoc.data() || {}
      const paidCategory = ent.category as ProCategory
      if (paidCategory && paidCategory !== current) {
        rows.push({
          uid: doc.id,
          name: d.displayName,
          email: d.email,
          currentCategory: current,
          paidCategory,
          amountPaid: Number(ent.amountPaid) || 0,
          paidAt: ent.startedAt,
        })
      }
    })
  }

  return rows
}
