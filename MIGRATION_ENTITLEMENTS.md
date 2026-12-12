# Per-category Pro entitlement migration

Handoff note for the engineer with Firebase access.

## Context / why

Pro used to be a single flat `isPro` flag on `users/{uid}`, so a ₦500 JSS payment also
unlocked SSS. Access is now decided server-side, per category, by `hasPro(uid, category)`
reading `users/{uid}/entitlements/{JSS|SSS}`. This migration back-fills entitlement docs
for everyone who already paid, so the new gate has data to read.

Until it runs, existing payers fall back to a legacy check (which already blocks the
JSS→SSS cross-over, so nobody loses the category they actually paid for).

## What it does

- Reads the whole `payments` collection. For each successful row it maps the amount to a
  product (₦500 → JSS, ₦1,000 → SSS) and, if that user's entitlement for that category is
  missing, writes it:
  `users/{uid}/entitlements/{category}` =
  `{ category, plan, amountPaid, paystackReference, startedAt, expiresAt, status: "active" }`
  (`expiresAt` = `startedAt` + 60d for JSS, +90d for SSS).
- Then reads `users` where `isPro == true`. For anyone with no entitlement yet, it infers
  the category from `lastPaymentAmount` and writes the entitlement from their existing
  `proActivatedAt` / `proExpiresAt`.
- Anything it cannot attribute (payment amount not ₦500/₦1,000, or a Pro user with no
  payment evidence) is added to a "flagged for manual review" list — never guessed.
- Returns a report: payments/Pro-users scanned, entitlements created, users flagged, with
  per-user details.

## What it will NOT do

- No deletes. No overwrites (skips any entitlement that already exists; writes are
  merge-only).
- Does not touch `isPro`, `proExpiresAt`, scores, streaks, accuracy, or quiz history.
- Does not revoke anyone. Free users (`isPro:false`, no payment) are never touched.

## Prerequisites

Firebase Admin credentials in the environment — any ONE of:

- `FIREBASE_SERVICE_ACCOUNT_KEY` (full service-account JSON as a string)
- `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` + `FIREBASE_PROJECT_ID`
- `GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json`
- a local `Json/firebase-adminsdk*.json` in the repo

## How to run

Option A — CLI (recommended, safe by default):

```
npm run migrate:entitlements             # DRY RUN — writes nothing, prints the report
npm run migrate:entitlements -- --apply  # actually writes
```

Option B — Admin Center (no shell/creds; uses the admin login):
Admin Center → "Pro Category Mismatches" panel → "Dry run" / "Run migration".

Option C — endpoint:

```
GET  /api/admin/pro-entitlements                       # mismatch report (read-only)
POST /api/admin/pro-entitlements  body { "dryRun": false }   # run migration (Bearer <admin ID token>)
```

## Suggested sequence

1. Run the dry run. Check `entitlementsCreated` looks sane and read `details[]` — every
   entry there is a "flagged for manual review" case.
2. If it looks right, run with `--apply`.
3. Re-open the Admin Center panel — the "category mismatch" list now shows anyone whose
   selected category differs from their paid category.

## One thing to decide before applying

A user who is `isPro:true` but has NO payment evidence (no `lastPaymentAmount`, no
`payments` row) ends up with no entitlement and gets flagged → under the new gate they read
as not-Pro until fixed. In practice this should be ~nobody (the old webhook always wrote
`lastPaymentAmount`). If you would rather they not lose access, the migration can give
those flagged legacy users a provisional entitlement for the category their data implies.

## Risk / rollback

Additive and idempotent — safe to re-run (already-written entitlements are skipped).
Nothing is deleted or downgraded, so there is no data to roll back; worst case, ignore or
remove the created entitlement docs.

## Cost

Reads the full `payments` collection + all `isPro` users + one existence check per user.
Trivial at current volume; run off-peak on a large database.
