import { NextRequest, NextResponse } from "next/server"
import { Timestamp } from "firebase-admin/firestore"
import { getAdminFirestore } from "@/lib/firebase-admin"
import { ADMIN_EMAIL } from "@/lib/constants"
import {
  computeEffectiveStatus,
  sanitizeHostVisibleName,
  tsToIso,
  tsToMillis,
  verifySquadCaller,
} from "@/lib/squad-server"
import type {
  SquadAdminOverview,
  SquadAdminSessionRow,
  SquadRiskSignalRow,
  SquadStatus,
} from "@/lib/squad-types"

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

    if (authRes.caller.email !== ADMIN_EMAIL) {
      return NextResponse.json({ error: "Admin access required." }, { status: 403 })
    }

    const firestore = getAdminFirestore()
    if (!firestore) {
      return NextResponse.json({ error: "Database unavailable." }, { status: 503 })
    }

    const nowMs = Date.now()
    const startOfTodayUtc = new Date(nowMs)
    startOfTodayUtc.setUTCHours(0, 0, 0, 0)
    const todayTs = Timestamp.fromDate(startOfTodayUtc)

    // Bounded reads to protect Spark Firestore quota
    const [todayCountSnap, recentSessionsSnap, usageSnap, riskSnap] = await Promise.all([
      firestore
        .collection("squadSessions")
        .where("createdAt", ">=", todayTs)
        .limit(100)
        .get(),
      firestore
        .collection("squadSessions")
        .where("status", "in", ["scheduled", "live"])
        .limit(30)
        .get(),
      firestore.collection("squadUsage").limit(100).get(),
      firestore
        .collection("riskSignals")
        .orderBy("createdAt", "desc")
        .limit(25)
        .get(),
    ])

    const activeSessions: SquadAdminSessionRow[] = recentSessionsSnap.docs
      .map((doc) => {
        const d = doc.data()
        const startAtMs = tsToMillis(d.startAt)
        const durationMin = Number(d.durationMin) || 20
        const status = computeEffectiveStatus(
          (d.status as SquadStatus) || "scheduled",
          startAtMs,
          durationMin,
          nowMs
        )
        return {
          id: doc.id,
          shortCode: String(d.shortCode || ""),
          hostUid: String(d.hostUid || ""),
          hostName: sanitizeHostVisibleName(d.hostName, "Host"),
          level: (d.level === "JSS" ? "JSS" : "SSS") as "JSS" | "SSS",
          examType: d.examType || "wassce",
          subjectLabels: Array.isArray(d.subjectLabels) ? d.subjectLabels : [],
          participantCount: Number(d.participantCount) || 0,
          maxParticipants: Number(d.maxParticipants || d.squadSize) || 2,
          status,
          startAt: tsToIso(d.startAt),
          createdAt: tsToIso(d.createdAt),
        }
      })
      .filter((s) => s.status === "scheduled" || s.status === "live")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

    const freeHostsUsedTotal = usageSnap.docs.reduce((sum, d) => {
      const c = Number(d.data()?.hostedCount) || 0
      return sum + Math.min(2, c)
    }, 0)

    const riskSignals: SquadRiskSignalRow[] = riskSnap.docs.map((d) => {
      const data = d.data()
      return {
        id: d.id,
        type: String(data.type || "signal"),
        sessionId: typeof data.sessionId === "string" ? data.sessionId : null,
        uid: typeof data.uid === "string" ? data.uid : null,
        detail: String(data.detail || ""),
        createdAt: tsToIso(data.createdAt),
      }
    })

    const overview: SquadAdminOverview = {
      sessionsToday: todayCountSnap.size,
      activeCount: activeSessions.length,
      freeHostsUsedTotal,
      riskSignalCount: riskSignals.length,
      activeSessions,
      riskSignals,
    }

    return NextResponse.json(overview)
  } catch (err) {
    console.error("[Squad Admin API]", err)
    return NextResponse.json({ error: "Failed to load Squad admin overview." }, { status: 500 })
  }
}
