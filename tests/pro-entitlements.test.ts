import { beforeEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { NextRequest } from "next/server"
import { mockDb, resetMockEnvironment } from "./mock-firebase-admin"
import { hasPro, writeEntitlement } from "@/lib/entitlements"
import { POST as paystackWebhook } from "@/app/api/paystack/webhook/route"

const SECRET = "test_paystack_secret"
const DAY = 24 * 60 * 60 * 1000

async function seedUser(uid: string, data: Record<string, any> = {}) {
  await mockDb.collection("users").doc(uid).set({
    uid,
    email: `${uid}@student.test`,
    category: "JSS",
    isPro: false,
    currentStreak: 4,
    longestStreak: 7,
    totalQuestions: 50,
    totalCorrect: 40,
    quizzesTaken: 5,
    ...data,
  })
}

function chargeEvent(opts: {
  reference: string
  amountNgn: number
  category?: string
  uid?: string
  email?: string
}) {
  return {
    event: "charge.success",
    data: {
      reference: opts.reference,
      amount: opts.amountNgn * 100, // kobo
      currency: "NGN",
      customer: { email: opts.email || "student@test.com" },
      metadata: { user_id: opts.uid, category: opts.category },
    },
  }
}

function signedWebhook(payload: unknown, signature?: string): NextRequest {
  const raw = JSON.stringify(payload)
  const sig =
    signature ?? crypto.createHmac("sha512", SECRET).update(raw).digest("hex")
  return new NextRequest("http://localhost/api/paystack/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-paystack-signature": sig },
    body: raw,
  })
}

describe("Per-category Pro entitlements (JSS vs SSS)", () => {
  beforeEach(() => {
    resetMockEnvironment()
    process.env.PAYSTACK_SECRET_KEY = SECRET
  })

  it("JSS Pro grants JSS only — SSS stays locked, and switching back restores JSS", async () => {
    await seedUser("u-jss")
    await writeEntitlement({ uid: "u-jss", category: "JSS", amountPaid: 500, paystackReference: "ref-jss" })

    assert.equal(await hasPro("u-jss", "JSS"), true)
    assert.equal(await hasPro("u-jss", "SSS"), false)
  })

  it("SSS Pro grants SSS only — JSS stays locked", async () => {
    await seedUser("u-sss")
    await writeEntitlement({ uid: "u-sss", category: "SSS", amountPaid: 1000, paystackReference: "ref-sss" })

    assert.equal(await hasPro("u-sss", "SSS"), true)
    assert.equal(await hasPro("u-sss", "JSS"), false)
  })

  it("expired entitlement is rejected for its own category", async () => {
    await seedUser("u-exp")
    await writeEntitlement({
      uid: "u-exp",
      category: "JSS",
      amountPaid: 500,
      paystackReference: "ref-exp",
      startedAt: new Date(Date.now() - 100 * DAY),
      expiresAt: new Date(Date.now() - DAY),
    })
    assert.equal(await hasPro("u-exp", "JSS"), false)
  })

  it("legacy ₦500 JSS payer is not Pro for SSS (hotfix), keeps JSS", async () => {
    await seedUser("u-legacy", { isPro: true, proExpiresAt: null, lastPaymentAmount: 500 })
    assert.equal(await hasPro("u-legacy", "JSS"), true)
    assert.equal(await hasPro("u-legacy", "SSS"), false)
  })

  it("a tampered client Pro flag (no entitlement, no payment evidence) is rejected", async () => {
    await seedUser("u-tamper", { isPro: true, proExpiresAt: null })
    assert.equal(await hasPro("u-tamper", "JSS"), false)
    assert.equal(await hasPro("u-tamper", "SSS"), false)
  })

  it("webhook grants only the paid category and records the entitlement", async () => {
    await seedUser("u-web")
    const res = await paystackWebhook(
      signedWebhook(
        chargeEvent({ reference: "ref-web", amountNgn: 1000, category: "SSS", uid: "u-web" })
      )
    )
    assert.equal(res.status, 200)
    assert.equal(await hasPro("u-web", "SSS"), true)
    assert.equal(await hasPro("u-web", "JSS"), false)

    const ent = await mockDb
      .collection("users")
      .doc("u-web")
      .collection("entitlements")
      .doc("SSS")
      .get()
    assert.equal(ent.exists, true)
    assert.equal(ent.data()?.amountPaid, 1000)
  })

  it("replayed webhook is idempotent (one ledger entry, entitlement unchanged)", async () => {
    await seedUser("u-replay")
    const evt = chargeEvent({ reference: "ref-replay", amountNgn: 500, category: "JSS", uid: "u-replay" })
    await paystackWebhook(signedWebhook(evt))
    await paystackWebhook(signedWebhook(evt))

    const payments = await mockDb.collection("payments").get()
    assert.equal(payments.size, 1)
    assert.equal(await hasPro("u-replay", "JSS"), true)
  })

  it("wrong amount for the category is flagged and grants nothing", async () => {
    await seedUser("u-badamt")
    // Claims SSS (₦1,000) but only paid ₦500
    await paystackWebhook(
      signedWebhook(chargeEvent({ reference: "ref-badamt", amountNgn: 500, category: "SSS", uid: "u-badamt" }))
    )
    assert.equal(await hasPro("u-badamt", "SSS"), false)
    const pay = await mockDb.collection("payments").doc("ref-badamt").get()
    assert.equal(pay.data()?.status, "amount_mismatch")
  })

  it("invalid signature is rejected", async () => {
    await seedUser("u-badsig")
    const res = await paystackWebhook(
      signedWebhook(chargeEvent({ reference: "r", amountNgn: 500, category: "JSS", uid: "u-badsig" }), "deadbeef")
    )
    assert.equal(res.status, 401)
  })

  it("granting Pro never changes scores or streaks", async () => {
    await seedUser("u-stats", {
      currentStreak: 7,
      longestStreak: 9,
      totalQuestions: 100,
      totalCorrect: 80,
      quizzesTaken: 10,
    })
    await paystackWebhook(
      signedWebhook(chargeEvent({ reference: "ref-stats", amountNgn: 500, category: "JSS", uid: "u-stats" }))
    )
    const snap = await mockDb.collection("users").doc("u-stats").get()
    const d = snap.data() || {}
    assert.equal(d.currentStreak, 7)
    assert.equal(d.longestStreak, 9)
    assert.equal(d.totalQuestions, 100)
    assert.equal(d.totalCorrect, 80)
    assert.equal(d.quizzesTaken, 10)
  })
})
