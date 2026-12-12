/**
 * One-off CLI: back-fill per-category Pro entitlements from the payment ledger.
 *
 * ADDITIVE ONLY — never deletes, never overwrites, never revokes access.
 * Undeterminable cases are flagged for manual review.
 *
 * Run (defaults to a DRY RUN — nothing is written):
 *   npm run migrate:entitlements
 *   npm run migrate:entitlements -- --apply      # actually writes
 *
 * Requires Firebase Admin credentials (GOOGLE_APPLICATION_CREDENTIALS,
 * FIREBASE_SERVICE_ACCOUNT_KEY, or a local Json/firebase-adminsdk*.json).
 */
import { migrateEntitlements } from "../lib/entitlements-migration"

async function main() {
  // Safe by default: only write when --apply is passed explicitly.
  const dryRun = !process.argv.includes("--apply")
  console.log(`[migrate:entitlements] Starting (dryRun=${dryRun})...`)
  const report = await migrateEntitlements({ dryRun })
  console.log(JSON.stringify(report, null, 2))
  console.log(
    `[migrate:entitlements] Done. created=${report.entitlementsCreated} flagged=${report.usersFlagged}`
  )
}

main().catch((err) => {
  console.error("[migrate:entitlements] Failed:", err)
  process.exit(1)
})
