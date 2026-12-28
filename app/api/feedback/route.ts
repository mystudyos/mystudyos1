import { NextRequest, NextResponse } from "next/server"
import nodemailer from "nodemailer"
import { getAdminAuth } from "@/lib/firebase-admin"
import { SUPPORT_HOST_EMAIL } from "@/lib/constants"

export const runtime = "nodejs"

const MIN_MESSAGE_LENGTH = 5
const MAX_MESSAGE_LENGTH = 3000
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000
const RATE_LIMIT_MAX_SUBMISSIONS = 5

const TOPIC_LABELS = {
  bug: "Bug Report",
  fix: "Fix Request",
  add: "Feature to Add",
  remove: "Something to Remove",
  suggestion: "General Suggestion",
} as const

type FeedbackTopic = keyof typeof TOPIC_LABELS

interface FeedbackPayload {
  topic?: string
  message?: string
  category?: string
}

const uidSubmissionBuckets = new Map<string, number[]>()

function isRateLimited(uid: string, nowMs: number): boolean {
  const recent = (uidSubmissionBuckets.get(uid) || []).filter(
    (ts) => nowMs - ts < RATE_LIMIT_WINDOW_MS
  )
  if (recent.length >= RATE_LIMIT_MAX_SUBMISSIONS) {
    uidSubmissionBuckets.set(uid, recent)
    return true
  }
  recent.push(nowMs)
  uidSubmissionBuckets.set(uid, recent)
  return false
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function buildFeedbackHtml(params: {
  topicLabel: string
  studentName: string
  studentEmail: string
  uid: string
  categoryLabel: string
  message: string
}): string {
  const safeMessage = escapeHtml(params.message).replace(/\n/g, "<br />")
  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;color:#0f172a;max-width:600px;margin:0 auto;padding:16px 8px;">
      <h2 style="margin:0 0 12px 0;font-size:18px;color:#0f172a;">New StudyOS Student Feedback</h2>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;margin-bottom:16px;font-size:13px;line-height:1.6;">
        <div><strong>Topic:</strong> ${escapeHtml(params.topicLabel)}</div>
        <div><strong>Student:</strong> ${escapeHtml(params.studentName)}</div>
        <div><strong>Email:</strong> ${escapeHtml(params.studentEmail)}</div>
        <div><strong>Category:</strong> ${escapeHtml(params.categoryLabel)}</div>
        <div><strong>User ID:</strong> ${escapeHtml(params.uid)}</div>
      </div>
      <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;line-height:1.65;">
        ${safeMessage}
      </div>
    </div>
  `
}

export async function POST(req: NextRequest) {
  try {
    const adminAuth = getAdminAuth()
    if (!adminAuth) {
      return NextResponse.json(
        { error: "Authentication service is unavailable on this server." },
        { status: 503 }
      )
    }

    const authHeader = req.headers.get("authorization") || ""
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
    if (!idToken) {
      return NextResponse.json({ error: "Please sign in to send feedback." }, { status: 401 })
    }

    let decoded
    try {
      decoded = await adminAuth.verifyIdToken(idToken)
    } catch {
      return NextResponse.json({ error: "Invalid authentication token." }, { status: 401 })
    }

    if (isRateLimited(decoded.uid, Date.now())) {
      return NextResponse.json(
        { error: "You've sent several feedback messages recently. Please try again shortly." },
        { status: 429 }
      )
    }

    const body = (await req.json()) as FeedbackPayload
    const rawTopic = typeof body.topic === "string" ? body.topic.trim().toLowerCase() : "suggestion"
    const topic: FeedbackTopic =
      rawTopic in TOPIC_LABELS ? (rawTopic as FeedbackTopic) : "suggestion"
    const message = typeof body.message === "string" ? body.message.trim() : ""
    const rawCategory = typeof body.category === "string" ? body.category.trim().toUpperCase() : ""
    const categoryLabel = rawCategory === "JSS" || rawCategory === "SSS" ? rawCategory : "Not set"

    if (message.length < MIN_MESSAGE_LENGTH) {
      return NextResponse.json(
        { error: "Please enter at least 5 characters of feedback." },
        { status: 400 }
      )
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json(
        { error: `Feedback must be under ${MAX_MESSAGE_LENGTH} characters.` },
        { status: 400 }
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
        { error: "Feedback mail service is not configured right now." },
        { status: 503 }
      )
    }

    const studentName = (decoded.name || decoded.email?.split("@")[0] || "Student")
      .replace(/[\r\n]+/g, " ")
      .trim()
    const studentEmail = (decoded.email || "No email").replace(/[\r\n]+/g, "").trim()
    const topicLabel = TOPIC_LABELS[topic]
    const subject = `[StudyOS Feedback · ${topicLabel}] from ${studentName}`

    const text = [
      `New StudyOS Student Feedback`,
      `----------------------------`,
      `Topic: ${topicLabel}`,
      `Student: ${studentName}`,
      `Email: ${studentEmail}`,
      `Category: ${categoryLabel}`,
      `User ID: ${decoded.uid}`,
      ``,
      `Message:`,
      message,
    ].join("\n")

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: hostUser,
        pass: appPassword,
      },
    })

    const info = await transporter.sendMail({
      from: `"StudyOS Feedback" <${hostUser}>`,
      to: SUPPORT_HOST_EMAIL,
      ...(decoded.email ? { replyTo: studentEmail } : {}),
      subject,
      text,
      html: buildFeedbackHtml({
        topicLabel,
        studentName,
        studentEmail,
        uid: decoded.uid,
        categoryLabel,
        message,
      }),
    })

    return NextResponse.json({
      success: true,
      messageId: info.messageId,
    })
  } catch (err) {
    console.error("[Feedback API] Failed to send feedback:", err)
    return NextResponse.json(
      { error: "Could not send feedback right now. Please try again." },
      { status: 500 }
    )
  }
}
