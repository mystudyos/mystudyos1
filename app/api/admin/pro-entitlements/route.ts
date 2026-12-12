import { NextRequest, NextResponse } from "next/server"
import { getAdminAuth } from "@/lib/firebase-admin"
import { ADMIN_EMAIL } from "@/lib/constants"
import { migrateEntitlements, getCategoryMismatchReport } from "@/lib/entitlements-migration"

async function requireAdmin(req: NextRequest): Promise<boolean> {
  const auth = getAdminAuth()
  if (!auth) return false
  const authHeader = req.headers.get("authorization") || ""
  const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
  if (!idToken) return false
  try {
    const decoded = await auth.verifyIdToken(idToken)
    return decoded.email === ADMIN_EMAIL
  } catch {
    return false
  }
}

/** GET → read-only "category mismatch" report. */
export async function GET(req: NextRequest) {
  if (!(await requireAdmin(req))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }
  try {
    const rows = await getCategoryMismatchReport()
    return NextResponse.json({ count: rows.length, rows })
  } catch (err: any) {
    console.error("[Pro Entitlements Report] Error:", err)
    return NextResponse.json({ error: "Report failed", details: err?.message }, { status: 500 })
  }
}

/**
 * POST → run the ADDITIVE migration.
 * Body: { dryRun?: boolean } (default dryRun = true for safety).
 */
export async function POST(req: NextRequest) {
  if (!(await requireAdmin(req))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }
  try {
    let dryRun = true
    try {
      const body = await req.json()
      if (typeof body?.dryRun === "boolean") dryRun = body.dryRun
    } catch {
      /* empty body → dry run */
    }
    const report = await migrateEntitlements({ dryRun })
    return NextResponse.json({ ok: true, ...report })
  } catch (err: any) {
    console.error("[Pro Entitlements Migration] Error:", err)
    return NextResponse.json({ error: "Migration failed", details: err?.message }, { status: 500 })
  }
}
