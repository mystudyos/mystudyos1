import { NextRequest, NextResponse } from "next/server"
import { getAdminFirestore } from "@/lib/firebase-admin"
import { ADMIN_EMAIL } from "@/lib/constants"
import {
  checkFirestoreRateLimit,
  checkMemoryRateLimit,
  extractHashedDeviceId,
  extractHashedIpSubnet,
  isShortCodeFormatValid,
  serializeParticipant,
  serializeSessionPublic,
  tryVerifyOptionalCaller,
  verifyAppCheckIfConfigured,
} from "@/lib/squad-server"
import type { SquadParticipantPublic } from "@/lib/squad-types"

export const runtime = "nodejs"

export async function GET(req: NextRequest) {
  try {
    const appCheck = await verifyAppCheckIfConfigured(req)
    if (!appCheck.ok) {
      return NextResponse.json(
        { error: appCheck.error || "App verification failed." },
        { status: 401 }
      )
    }

    const firestore = getAdminFirestore()
    if (!firestore) {
      return NextResponse.json({ error: "Database unavailable." }, { status: 503 })
    }

    const url = new URL(req.url)
    const rawCode = (url.searchParams.get("code") || "").trim().toUpperCase()
    const rawId = (url.searchParams.get("id") || "").trim()

    const actorKey =
      extractHashedIpSubnet(req) || extractHashedDeviceId(req) || "anon"

    // Lightweight in-memory lookup rate limit (0 Firestore reads/writes on normal polling)
    const memRate = checkMemoryRateLimit(`session_lookup:${actorKey}`, 90, 60_000)
    if (!memRate.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Wait a moment." },
        { status: 429 }
      )
    }

    let sessionId = rawId
    if (!sessionId) {
      if (!rawCode || !isShortCodeFormatValid(rawCode)) {
        // Throttle invalid code guesses with Firestore counter to stop brute-force
        const badRate = await checkFirestoreRateLimit(
          firestore,
          `bad_code:${actorKey}`,
          10,
          10 * 60
        )
        if (!badRate.allowed) {
          return NextResponse.json(
            { error: "Too many invalid codes. Try again later." },
            { status: 429 }
          )
        }
        return NextResponse.json({ error: "Squad link not found." }, { status: 404 })
      }

      const linkSnap = await firestore.collection("squadLinks").doc(rawCode).get()
      if (!linkSnap.exists) {
        const badRate = await checkFirestoreRateLimit(
          firestore,
          `bad_code:${actorKey}`,
          10,
          10 * 60
        )
        if (!badRate.allowed) {
          return NextResponse.json(
            { error: "Too many invalid codes. Try again later." },
            { status: 429 }
          )
        }
        return NextResponse.json({ error: "Squad link not found." }, { status: 404 })
      }
      sessionId = String(linkSnap.data()?.sessionId || "")
    }

    if (!sessionId) {
      return NextResponse.json({ error: "Squad session not found." }, { status: 404 })
    }

    const sessionRef = firestore.collection("squadSessions").doc(sessionId)
    const sessionSnap = await sessionRef.get()
    if (!sessionSnap.exists) {
      return NextResponse.json({ error: "Squad session not found." }, { status: 404 })
    }

    const data = sessionSnap.data() || {}
    const caller = await tryVerifyOptionalCaller(req)
    const nowMs = Date.now()

    let myParticipant: SquadParticipantPublic | null = null
    let participants: SquadParticipantPublic[] | undefined

    if (caller) {
      const mySnap = await sessionRef.collection("participants").doc(caller.uid).get()
      if (mySnap.exists) {
        myParticipant = serializeParticipant(
          caller.uid,
          mySnap.data() || {},
          String(data.hostUid || "")
        )
      }

      const canSeeParticipants =
        caller.uid === data.hostUid ||
        caller.email === ADMIN_EMAIL ||
        (myParticipant !== null && myParticipant.status !== "removed")

      if (canSeeParticipants) {
        // Capped to max 12 docs to protect Spark Firestore quota
        const pSnap = await sessionRef.collection("participants").limit(12).get()
        participants = pSnap.docs
          .map((d) => serializeParticipant(d.id, d.data(), String(data.hostUid || "")))
          .filter((p) => p.status !== "removed")
          .sort((a, b) => {
            if (a.isHost !== b.isHost) return a.isHost ? -1 : 1
            return a.joinedAt.localeCompare(b.joinedAt)
          })
      }
    }

    const sessionPublic = serializeSessionPublic(sessionId, data, nowMs, {
      callerUid: caller?.uid || null,
      myParticipant,
      participants,
    })

    return NextResponse.json({ session: sessionPublic })
  } catch (err) {
    console.error("[Squad Session API]", err)
    return NextResponse.json({ error: "Failed to load session." }, { status: 500 })
  }
}
