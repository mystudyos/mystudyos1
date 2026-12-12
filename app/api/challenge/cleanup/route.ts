import { NextRequest, NextResponse } from "next/server"
import { requireChallengeCleanupAuth, runChallengeCleanup } from "@/lib/challenge-server"

async function handleCleanup(req: NextRequest) {
  const authResult = await requireChallengeCleanupAuth(req)
  if ("error" in authResult) return authResult.error

  try {
    const result = await runChallengeCleanup(authResult.ctx.adminDb, new Date())
    return NextResponse.json({
      success: true,
      actor: authResult.ctx.actor,
      ...result,
    })
  } catch (err: any) {
    console.error("[Challenge Cleanup Error]:", err)
    return NextResponse.json(
      { error: "Failed to run challenge cleanup", details: err?.message },
      { status: 500 }
    )
  }
}

export async function POST(req: NextRequest) {
  return handleCleanup(req)
}

export async function GET(req: NextRequest) {
  return handleCleanup(req)
}
