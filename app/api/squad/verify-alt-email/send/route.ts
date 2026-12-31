import crypto from "crypto"
import { NextRequest, NextResponse } from "next/server"
import nodemailer from "nodemailer"
import { FieldValue, Timestamp } from "firebase-admin/firestore"
import { getAdminFirestore } from "@/lib/firebase-admin"
import { SUPPORT_HOST_EMAIL } from "@/lib/constants"
import {
  checkFirestoreRateLimit,
  hashAltEmailKey,
  hashAltEmailOtp,
  isValidRealEmail,
  normalizeEmailForLedger,
  verifySquadCaller,
} from "@/lib/squad-server"

export const runtime = "nodejs"

const OTP_EXPIRY_MS = 15 * 60 * 1000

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

    const body = (await req.json().catch(() => ({}))) as { email?: string }
    const rawEmail = typeof body.email === "string" ? body.email.replace(/[\r\n]/g, "").trim() : ""
    if (!isValidRealEmail(rawEmail)) {
      return NextResponse.json(
        { error: "Enter a valid real email address." },
        { status: 400 }
      )
    }

    // Per-user rate limit: max 3 OTP sends per 15 minutes
    const rate = await checkFirestoreRateLimit(
      firestore,
      `alt_otp_send:${caller.uid}`,
      3,
      15 * 60
    )
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Too many verification requests. Try again in ${rate.retryAfterSec}s.` },
        { status: 429 }
      )
    }

    const normalizedEmail = normalizeEmailForLedger(rawEmail)
    const emailHash = hashAltEmailKey(rawEmail)

    // Ensure this real email has not already been claimed by a different account
    const claimSnap = await firestore.collection("squadAltEmails").doc(emailHash).get()
    if (claimSnap.exists && claimSnap.data()?.uid && claimSnap.data()?.uid !== caller.uid) {
      return NextResponse.json(
        { error: "This email is already verified on another StudyOS account." },
        { status: 409 }
      )
    }

    const hostUser = (
      process.env.MAIL_HOST_USER ||
      process.env.SMTP_USER ||
      SUPPORT_HOST_EMAIL
    ).trim()
    const rawPassword =
      process.env.MAIL_APP_PASSWORD ||
      process.env.GMAIL_APP_PASSWORD ||
      process.env.SMTP_PASS ||
      ""
    const appPassword = rawPassword.replace(/\s+/g, "").trim()

    if (!appPassword) {
      return NextResponse.json(
        { error: "Email verification service is temporarily unavailable." },
        { status: 503 }
      )
    }

    const code = String(crypto.randomInt(100000, 1000000))
    const codeHash = hashAltEmailOtp(caller.uid, code)
    const nowMs = Date.now()

    await firestore.collection("squadEmailVerifications").doc(caller.uid).set({
      uid: caller.uid,
      email: rawEmail.toLowerCase(),
      normalizedEmail,
      emailHash,
      codeHash,
      attempts: 0,
      expiresAt: Timestamp.fromMillis(nowMs + OTP_EXPIRY_MS),
      createdAt: FieldValue.serverTimestamp(),
    })

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: hostUser,
        pass: appPassword,
      },
    })

    const studentName = caller.displayName || "Student"
    const text = [
      `Hi ${studentName},`,
      ``,
      `Your StudyOS Squad Study verification code is: ${code}`,
      ``,
      `Enter this 6-digit code in StudyOS to verify your email and unlock Squad Study hosting.`,
      `This code expires in 15 minutes. If you didn't request this, you can safely ignore this email.`,
      ``,
      `— StudyOS Team`,
    ].join("\n")

    const html = `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;color:#0f172a;max-width:520px;margin:0 auto;padding:20px 12px;">
        <p style="margin:0 0 14px 0;">Hi <strong>${studentName.replace(/[<>&"]/g, "")}</strong>,</p>
        <p style="margin:0 0 16px 0;line-height:1.6;">Use this 6-digit code to verify your email for <strong>StudyOS Squad Study</strong>:</p>
        <div style="background:#f1f5f9;border:1px solid #cbd5e1;border-radius:14px;padding:18px;text-align:center;font-size:30px;font-weight:800;letter-spacing:8px;font-family:monospace;color:#0f172a;margin:0 0 16px 0;">
          ${code}
        </div>
        <p style="margin:0;font-size:13px;color:#475569;line-height:1.5;">This code expires in 15 minutes. If you did not request this, you can safely ignore this email.</p>
      </div>
    `

    await transporter.sendMail({
      from: `"StudyOS Support" <${hostUser}>`,
      replyTo: hostUser,
      to: rawEmail.toLowerCase(),
      subject: `${code} is your StudyOS verification code`,
      text,
      html,
    })

    return NextResponse.json({
      success: true,
      sentTo: rawEmail.toLowerCase(),
      expiresInMinutes: 15,
    })
  } catch (err) {
    console.error("[Squad Alt Email Send API]", err)
    return NextResponse.json(
      { error: "Could not send verification code. Please try again." },
      { status: 500 }
    )
  }
}
