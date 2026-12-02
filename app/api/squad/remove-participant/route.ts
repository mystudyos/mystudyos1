import { NextRequest, NextResponse } from "next/server"
import { FieldValue } from "firebase-admin/firestore"
import { getAdminFirestore } from "@/lib/firebase-admin"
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
    const body = (await req.json()) as { sessionId?: string; targetUid?: string }
    const sessionId = (body.sessionId || "").trim()
    const targetUid = (body.targetUid || "").trim()

    if (!sessionId || !targetUid) {
      return NextResponse.json(
        { error: "sessionId and targetUid are required." },
        { status: 400 }
      )
    }
    if (targetUid === caller.uid) {
      return NextResponse.json(
        { error: "Host cannot remove themselves. Cancel the session instead." },
        { status: 400 }
      )
    }

    const sessionRef = firestore.collection("squadSessions").doc(sessionId)
    const targetRef = sessionRef.collection("participants").doc(targetUid)

    const res = await firestore.runTransaction(async (tx) => {
      const [sessionSnap, targetSnap] = await Promise.all([
        tx.get(sessionRef),
        tx.get(targetRef),
      ])

      if (!sessionSnap.exists) {
        return { error: "Session not found.", status: 404 as const }
      }
      const sData = sessionSnap.data() || {}
      if (sData.hostUid !== caller.uid) {
        return { error: "Host only.", status: 403 as const }
      }
      if (sData.status !== "scheduled") {
        return { error: "Participants can only be removed before start.", status: 400 as const }
      }
      if (!targetSnap.exists) {
        return { error: "Participant not found.", status: 404 as const }
      }

      const tData = targetSnap.data() || {}
      if (tData.status === "removed") {
        return { status: 200 as const }
      }

      // Append-only state change (never delete documents)
      const currentCount = Number(sData.participantCount) || 1
      tx.update(targetRef, {
        status: "removed",
        removedAt: FieldValue.serverTimestamp(),
      })
      tx.update(sessionRef, {
        participantCount: Math.max(1, currentCount - 1),
        isFull: false,
      })
      return { status: 200 as const }
    })

    if ("error" in res && res.error) {
      return NextResponse.json({ error: res.error }, { status: res.status })
    }

    return NextResponse.json({ success: true })
  } catch (err) {
    console.error("[Squad Remove Participant API]", err)
    return NextResponse.json({ error: "Could not remove participant." }, { status: 500 })
  }
}
