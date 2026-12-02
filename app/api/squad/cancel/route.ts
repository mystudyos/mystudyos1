import { NextRequest, NextResponse } from "next/server"
import { FieldValue } from "firebase-admin/firestore"
import { getAdminFirestore } from "@/lib/firebase-admin"
import { ADMIN_EMAIL } from "@/lib/constants"
import { verifySquadCaller } from "@/lib/squad-server"

export const runtime = "nodejs"

export async function POST(req: NextRequest) {
  try {
    const authRes = await verifySquadCaller(req)
    if (!authRes.caller) {
      return NextResponse.json(
        { error: authRes.error || "Unauthorized" },
        { status: authRes.status || 401 }
      )
    }

    const firestore = getAdminFirestore()
    if (!firestore) {
      return NextResponse.json({ error: "Database unavailable." }, { status: 503 })
    }

    const { caller } = authRes
    const body = (await req.json()) as { sessionId?: string }
    const sessionId = (body.sessionId || "").trim()
    if (!sessionId) {
      return NextResponse.json({ error: "sessionId is required." }, { status: 400 })
    }

    const sessionRef = firestore.collection("squadSessions").doc(sessionId)
    const snap = await sessionRef.get()
    if (!snap.exists) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 })
    }

    const data = snap.data() || {}
    const isHost = data.hostUid === caller.uid
    const isAdmin = caller.email === ADMIN_EMAIL
    if (!isHost && !isAdmin) {
      return NextResponse.json(
        { error: "Only the host or admin can cancel this session." },
        { status: 403 }
      )
    }

    if (data.status === "cancelled") {
      return NextResponse.json({ success: true, status: "cancelled" })
    }

    await sessionRef.update({
      status: "cancelled",
      cancelledAt: FieldValue.serverTimestamp(),
      cancelledBy: caller.uid,
    })

    return NextResponse.json({ success: true, status: "cancelled" })
  } catch (err) {
    console.error("[Squad Cancel API]", err)
    return NextResponse.json({ error: "Could not cancel session." }, { status: 500 })
  }
}
