import { NextRequest, NextResponse } from "next/server"
import { FieldValue } from "firebase-admin/firestore"
import { getAdminFirestore } from "@/lib/firebase-admin"
import {
  hashAltEmailOtp,
  timingSafeEqualHex,
  tsToMillis,
  verifySquadCaller,
} from "@/lib/squad-server"

export const runtime = "nodejs"

const MAX_ATTEMPTS = 5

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
    const body = (await req.json().catch(() => ({}))) as { code?: string }
    const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "").trim() : ""

    if (!/^\d{6}$/.test(code)) {
      return NextResponse.json(
        { error: "Enter the 6-digit code sent to your email." },
        { status: 400 }
      )
    }

    const verifyRef = firestore.collection("squadEmailVerifications").doc(caller.uid)
    const usageRef = firestore.collection("squadUsage").doc(caller.uid)
    const nowMs = Date.now()
    const submittedHash = hashAltEmailOtp(caller.uid, code)

    const txRes = await firestore.runTransaction(async (tx) => {
      const verifySnap = await tx.get(verifyRef)
      if (!verifySnap.exists) {
        return {
          status: 400 as const,
          error: "No pending verification code found. Request a new code.",
        }
      }

      const vData = verifySnap.data() || {}
      if (vData.verified === true) {
        return {
          status: 200 as const,
          verifiedEmail: String(vData.email || ""),
        }
      }

      const expiresAtMs = tsToMillis(vData.expiresAt)
      if (!expiresAtMs || nowMs > expiresAtMs) {
        return {
          status: 400 as const,
          error: "Verification code expired. Please request a new code.",
        }
      }

      const attempts = Number(vData.attempts) || 0
      if (attempts >= MAX_ATTEMPTS) {
        return {
          status: 429 as const,
          error: "Too many wrong attempts. Request a new verification code.",
        }
      }

      const expectedHash = String(vData.codeHash || "")
      if (!timingSafeEqualHex(submittedHash, expectedHash)) {
        tx.update(verifyRef, {
          attempts: attempts + 1,
          updatedAt: FieldValue.serverTimestamp(),
        })
        const remaining = Math.max(0, MAX_ATTEMPTS - (attempts + 1))
        return {
          status: 400 as const,
          error:
            remaining > 0
              ? `Incorrect code. ${remaining} ${remaining === 1 ? "attempt" : "attempts"} left.`
              : "Too many wrong attempts. Request a new verification code.",
        }
      }

      const emailHash = String(vData.emailHash || "")
      const email = String(vData.email || "")
      const normalizedEmail = String(vData.normalizedEmail || email)

      if (!emailHash || !email) {
        return { status: 400 as const, error: "Invalid verification state. Request a new code." }
      }

      const claimRef = firestore.collection("squadAltEmails").doc(emailHash)
      const claimSnap = await tx.get(claimRef)
      if (claimSnap.exists && claimSnap.data()?.uid && claimSnap.data()?.uid !== caller.uid) {
        return {
          status: 409 as const,
          error: "This email is already verified on another StudyOS account.",
        }
      }

      // Atomically claim email and mark account verified for Squad Study (append-only)
      tx.set(
        claimRef,
        {
          uid: caller.uid,
          claimedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )

      tx.set(
        usageRef,
        {
          altEmailVerified: true,
          verifiedContactEmail: normalizedEmail,
          altEmailVerifiedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )

      tx.update(verifyRef, {
        verified: true,
        verifiedAt: FieldValue.serverTimestamp(),
      })

      return {
        status: 200 as const,
        verifiedEmail: email,
      }
    })

    if (txRes.status !== 200) {
      return NextResponse.json({ error: txRes.error }, { status: txRes.status })
    }

    return NextResponse.json({
      success: true,
      verifiedEmail: txRes.verifiedEmail,
    })
  } catch (err) {
    console.error("[Squad Alt Email Confirm API]", err)
    return NextResponse.json(
      { error: "Could not verify code. Please try again." },
      { status: 500 }
    )
  }
}
