import { NextRequest, NextResponse } from "next/server"
import nodemailer from "nodemailer"
import { getAdminAuth } from "@/lib/firebase-admin"
import { ADMIN_EMAIL, SUPPORT_HOST_EMAIL } from "@/lib/constants"

export const runtime = "nodejs"

const MAX_EMAIL_LENGTH = 254
const MAX_SUBJECT_LENGTH = 200
const MAX_TEXT_LENGTH = 20_000

interface SendEmailPayload {
  to?: string
  subject?: string
  text?: string
}

const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function isValidRecipientEmail(value: string): boolean {
  if (!value || value.length > MAX_EMAIL_LENGTH) return false
  if (!BASIC_EMAIL_REGEX.test(value)) return false

  const atIndex = value.indexOf("@")
  if (atIndex <= 0 || atIndex !== value.lastIndexOf("@")) return false

  const localPart = value.slice(0, atIndex)
  const domainPart = value.slice(atIndex + 1)

  if (localPart.length > 64 || domainPart.length < 3 || !domainPart.includes(".")) {
    return false
  }

  return true
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function buildHtmlEmail(text: string): string {
  const paragraphs = text
    .trim()
    .split(/\n{2,}/)
    .map(
      (block) =>
        `<p style="margin:0 0 14px 0;line-height:1.6;">${escapeHtml(block).replace(/\n/g, "<br />")}</p>`
    )
    .join("")

  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;color:#0f172a;max-width:600px;margin:0 auto;padding:16px 8px;">${paragraphs}</div>`
}

export async function POST(req: NextRequest) {
  try {
    const adminAuth = getAdminAuth()
    if (!adminAuth) {
      return NextResponse.json(
        { error: "Firebase Admin is not configured on this server." },
        { status: 503 }
      )
    }

    const authHeader = req.headers.get("authorization") || ""
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
    if (!idToken) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    let authenticatedEmail: string | undefined
    try {
      const decoded = await adminAuth.verifyIdToken(idToken)
      authenticatedEmail = decoded.email
    } catch {
      return NextResponse.json({ error: "Invalid authentication token" }, { status: 401 })
    }

    if (authenticatedEmail !== ADMIN_EMAIL) {
      return NextResponse.json(
        { error: "Forbidden: Only the platform admin can send student emails." },
        { status: 403 }
      )
    }

    const body = (await req.json()) as SendEmailPayload
    const to = typeof body.to === "string" ? body.to.replace(/[\r\n]/g, "").trim() : ""
    const subject =
      typeof body.subject === "string"
        ? body.subject.replace(/[\r\n]+/g, " ").trim()
        : ""
    const text = typeof body.text === "string" ? body.text.trim() : ""

    if (!isValidRecipientEmail(to)) {
      return NextResponse.json(
        { error: "Valid recipient email is required." },
        { status: 400 }
      )
    }
    if (!subject || !text) {
      return NextResponse.json(
        { error: "Subject and message body are required." },
        { status: 400 }
      )
    }
    if (subject.length > MAX_SUBJECT_LENGTH || text.length > MAX_TEXT_LENGTH) {
      return NextResponse.json(
        { error: "Subject or message body exceeds maximum allowed length." },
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
        {
          error: `Host mail password is missing. Configure MAIL_APP_PASSWORD for ${hostUser}.`,
        },
        { status: 503 }
      )
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: hostUser,
        pass: appPassword,
      },
    })

    const info = await transporter.sendMail({
      from: `"StudyOS Support" <${hostUser}>`,
      replyTo: hostUser,
      to,
      subject,
      text,
      html: buildHtmlEmail(text),
    })

    return NextResponse.json({
      success: true,
      from: hostUser,
      messageId: info.messageId,
    })
  } catch (err) {
    console.error("[Send Email API] Failed to send email:", err)
    return NextResponse.json(
      { error: "Failed to send email via host mail server." },
      { status: 500 }
    )
  }
}
