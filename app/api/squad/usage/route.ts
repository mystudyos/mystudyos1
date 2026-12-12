import { NextRequest, NextResponse } from "next/server"
import { getAdminFirestore } from "@/lib/firebase-admin"
import {
  computeFreeHostsRemaining,
  getTodayUtcDateString,
  getTrialLedgerKeys,
  isUserProForSquad,
  verifySquadCaller,
} from "@/lib/squad-server"
import {
  SQUAD_FREE_HOST_LIMIT,
  SQUAD_MAX_ACTIVE_SESSIONS,
  SQUAD_PRO_DAILY_HOST_CAP,
  type SquadUsageSummary,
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

    const firestore = getAdminFirestore()
    if (!firestore) {
      return NextResponse.json({ error: "Database unavailable." }, { status: 503 })
    }

    const { caller } = authRes
    const userRef = firestore.collection("users").doc(caller.uid)
    const usageRef = firestore.collection("squadUsage").doc(caller.uid)
    const ledgerKeys = getTrialLedgerKeys(caller.email, caller.deviceIdHash)
    const ledgerRefs = ledgerKeys.map((k) => firestore.collection("trialLedger").doc(k))

    const [userSnap, usageSnap, activeSnap, ...ledgerSnaps] = await Promise.all([
      userRef.get(),
      usageRef.get(),
      firestore
        .collection("squadSessions")
        .where("hostUid", "==", caller.uid)
        .where("status", "in", ["scheduled", "live"])
        .limit(SQUAD_MAX_ACTIVE_SESSIONS + 1)
        .get(),
      ...ledgerRefs.map((ref) => ref.get()),
    ])

    const isPro = await isUserProForSquad(caller.uid, userSnap.data(), caller.email)
    const usageData = usageSnap.exists ? usageSnap.data() || {} : {}
    const uidHostedCount = Number(usageData.hostedCount) || 0

    let maxLedgerCount = uidHostedCount
    for (const snap of ledgerSnaps) {
      if (snap.exists) {
        const c = Number(snap.data()?.hostedCount) || 0
        if (c > maxLedgerCount) maxLedgerCount = c
      }
    }

    const todayStr = getTodayUtcDateString()
    const dailyHostedCount =
      usageData.dailyDate === todayStr ? Number(usageData.dailyHostedCount) || 0 : 0

    // Count truly active sessions (ignoring ones whose hard window has already elapsed)
    const nowMs = Date.now()
    const activeSessions = activeSnap.docs.filter((d) => {
      const data = d.data()
      const startMs =
        typeof data.startAt?.toMillis === "function" ? data.startAt.toMillis() : 0
      const dur = Number(data.durationMin) || 20
      return nowMs < startMs + (10 + dur + 5) * 60_000
    }).length

    const freeHostsRemaining = isPro
      ? SQUAD_FREE_HOST_LIMIT
      : computeFreeHostsRemaining(maxLedgerCount)

    let blockReason: SquadUsageSummary["blockReason"] = null
    if (!caller.emailVerified) {
      blockReason = "email_unverified"
    } else if (!isPro && freeHostsRemaining <= 0) {
      blockReason = "free_limit"
    } else if (isPro && dailyHostedCount >= SQUAD_PRO_DAILY_HOST_CAP) {
      blockReason = "daily_limit"
    } else if (activeSessions >= SQUAD_MAX_ACTIVE_SESSIONS) {
      blockReason = "active_limit"
    }

    const summary: SquadUsageSummary = {
      isPro,
      emailVerified: caller.emailVerified,
      hostedCount: maxLedgerCount,
      freeHostsRemaining,
      dailyHostedCount,
      dailyLimit: isPro ? SQUAD_PRO_DAILY_HOST_CAP : null,
      activeSessions,
      canHost: blockReason === null,
      blockReason,
    }

    return NextResponse.json(summary)
  } catch (err) {
    console.error("[Squad Usage API]", err)
    return NextResponse.json({ error: "Could not load Squad usage." }, { status: 500 })
  }
}
