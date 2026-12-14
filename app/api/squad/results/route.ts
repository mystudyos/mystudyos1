import { NextRequest, NextResponse } from "next/server"
import { getAdminFirestore } from "@/lib/firebase-admin"
import { ADMIN_EMAIL } from "@/lib/constants"
import {
  serializeParticipant,
  serializeSessionPublic,
  sortSquadLeaderboard,
  verifySquadCaller,
} from "@/lib/squad-server"
import type { SquadReviewQuestion, SquadResultsResponse } from "@/lib/squad-types"

export const runtime = "nodejs"

export async function GET(req: NextRequest) {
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

    const url = new URL(req.url)
    const sessionId = (url.searchParams.get("sessionId") || "").trim()
    const includeQuestions = url.searchParams.get("includeQuestions") === "1"
    if (!sessionId) {
      return NextResponse.json({ error: "sessionId is required." }, { status: 400 })
    }

    const { caller } = authRes
    const sessionRef = firestore.collection("squadSessions").doc(sessionId)
    const [sessionSnap, mySnap] = await Promise.all([
      sessionRef.get(),
      sessionRef.collection("participants").doc(caller.uid).get(),
    ])

    if (!sessionSnap.exists) {
      return NextResponse.json({ error: "Session not found." }, { status: 404 })
    }

    const sData = sessionSnap.data() || {}
    const isAdmin = caller.email === ADMIN_EMAIL
    const isParticipant = mySnap.exists && mySnap.data()?.status !== "removed"

    // Section 7: Participants only (or admin)
    if (!isParticipant && !isAdmin) {
      return NextResponse.json(
        { error: "Only squad participants can view results." },
        { status: 403 }
      )
    }

    // Section 9 Cost Guard: At most 10 students per session -> 1 read of <=10 docs
    const pSnap = await sessionRef.collection("participants").limit(12).get()
    const hostUid = String(sData.hostUid || "")
    const serialized = pSnap.docs
      .map((d) => serializeParticipant(d.id, d.data(), hostUid))
      .filter((p) => p.status !== "removed")

    const leaderboard = sortSquadLeaderboard(serialized)
    const allSubmitted =
      leaderboard.length > 0 && leaderboard.every((p) => p.status === "submitted")

    const nowMs = Date.now()
    const myParticipant = mySnap.exists
      ? serializeParticipant(caller.uid, mySnap.data() || {}, hostUid)
      : null

    const sessionPublic = serializeSessionPublic(sessionId, sData, nowMs, {
      callerUid: caller.uid,
      myParticipant,
      participants: leaderboard,
    })

    let reviewQuestions: SquadReviewQuestion[] | undefined
    if (includeQuestions && mySnap.exists && mySnap.data()?.status === "submitted") {
      const qSnap = await sessionRef.collection("private").doc("questions").get()
      const rawQuestions = qSnap.exists ? (qSnap.data()?.questions as any[]) : null
      if (Array.isArray(rawQuestions) && rawQuestions.length > 0) {
        reviewQuestions = rawQuestions.map((q) => ({
          id: String(q.id || ""),
          subject: String(q.subject || ""),
          topic: String(q.topic || "General"),
          question: String(q.question || ""),
          options: Array.isArray(q.options) ? q.options : [],
          usesLatex: Boolean(q.usesLatex),
          correctIndex: Number(q.correctIndex) || 0,
          explanation: typeof q.explanation === "string" ? q.explanation : undefined,
        }))
      }
    }

    const response: SquadResultsResponse & { reviewQuestions?: SquadReviewQuestion[] } = {
      session: sessionPublic,
      leaderboard,
      allSubmitted,
      serverNow: new Date(nowMs).toISOString(),
      ...(reviewQuestions ? { reviewQuestions } : {}),
    }

    return NextResponse.json(response)
  } catch (err) {
    console.error("[Squad Results API]", err)
    return NextResponse.json({ error: "Failed to load results." }, { status: 500 })
  }
}
