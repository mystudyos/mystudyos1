import { NextRequest, NextResponse } from "next/server"
import crypto from "crypto"
import { getAdminFirestore } from "@/lib/firebase-admin"
import { FieldValue } from "firebase-admin/firestore"
import { PLANS, categoryFromAmount, isProCategory, type ProCategory } from "@/lib/pro-plans"
import { writeEntitlement, syncLegacyProFields } from "@/lib/entitlements"

/** Normalize the category the client put in metadata, falling back to amount. */
function resolveCategory(
  metadata: Record<string, any>,
  amountNgn: number
): ProCategory | null {
  const raw =
    metadata.category ||
    metadata.custom_fields?.find((f: any) => f.variable_name === "category")?.value
  const normalized = typeof raw === "string" ? raw.trim().toUpperCase() : raw
  if (isProCategory(normalized)) return normalized
  return categoryFromAmount(amountNgn)
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text()
    const signature = req.headers.get("x-paystack-signature")
    const secret =
      process.env.PAYSTACK_SECRET_KEY ||
      process.env.PAYSTACK_SECRET ||
      process.env.NEXT_PUBLIC_PAYSTACK_SECRET_KEY

    // 1. Validate Secret & Signature
    if (!signature || !secret) {
      console.warn("[Paystack Webhook] Missing signature")
      return NextResponse.json({ message: "Missing signature" }, { status: 400 })
    }

    // 2. Verify HMAC SHA512 signature against raw request body
    const hash = crypto.createHmac("sha512", secret.trim()).update(rawBody).digest("hex")
    if (hash !== signature) {
      console.error("[Paystack Webhook] Invalid signature verification failed")
      return NextResponse.json({ message: "Invalid signature" }, { status: 401 })
    }

    const event = JSON.parse(rawBody)

    // 3. Process charge.success event
    if (event.event === "charge.success") {
      const data = event.data
      const metadata = data.metadata || {}

      // Look up user UID from metadata fields
      let userUid =
        metadata.user_id ||
        metadata.userId ||
        metadata.uid ||
        metadata.custom_fields?.find(
          (f: any) =>
            f.variable_name === "user_id" ||
            f.variable_name === "userId" ||
            f.variable_name === "uid"
        )?.value

      const customerEmail = data.customer?.email?.toLowerCase().trim()
      const reference = data.reference
      const amountPaid = data.amount ? data.amount / 100 : 500

      const adminDb = getAdminFirestore()
      if (!adminDb) {
        console.error("[Paystack Webhook] Firebase Admin Firestore not initialized")
        return NextResponse.json(
          { message: "Firebase Admin Firestore not initialized" },
          { status: 500 }
        )
      }

      if (!reference) {
        console.warn("[Paystack Webhook] charge.success without a reference — ignored")
        return NextResponse.json({ status: "success" }, { status: 200 })
      }

      // 3a. Idempotency — never double-process a reference (Paystack retries)
      const paymentRef = adminDb.collection("payments").doc(reference)
      const existingPayment = await paymentRef.get()
      if (existingPayment.exists) {
        const prevStatus = existingPayment.data()?.status
        if (prevStatus === "success" || prevStatus === "amount_mismatch") {
          console.log(`[Paystack Webhook] Reference ${reference} already processed (${prevStatus}) — skipped`)
          return NextResponse.json({ status: "success" }, { status: 200 })
        }
      }

      // If userUid wasn't in metadata, try finding by email in users collection
      if (!userUid && customerEmail) {
        try {
          const userSnap = await adminDb
            .collection("users")
            .where("email", "==", customerEmail)
            .limit(1)
            .get()
          if (!userSnap.empty) userUid = userSnap.docs[0].id
        } catch (searchErr) {
          console.warn("[Paystack Webhook] Email lookup fallback failed:", searchErr)
        }
      }

      const category = resolveCategory(metadata, amountPaid)

      if (userUid && category) {
        const expectedAmount = PLANS[category].amount

        // 3b. Amount must match the plan price for the category in metadata
        if (amountPaid !== expectedAmount) {
          console.error(
            `[Paystack Webhook] Amount mismatch for ${reference}: paid ₦${amountPaid}, expected ₦${expectedAmount} for ${category}`
          )
          await paymentRef.set(
            {
              userId: userUid,
              customerEmail: customerEmail || "",
              amount: amountPaid,
              expectedAmount,
              category,
              currency: data.currency || "NGN",
              reference,
              channel: data.channel || "card",
              paidAt: data.paid_at || new Date().toISOString(),
              status: "amount_mismatch",
              flaggedReason: `Paid ₦${amountPaid} but ${category} Pro costs ₦${expectedAmount}`,
              createdAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          )
          return NextResponse.json({ status: "success" }, { status: 200 })
        }

        // 3c. Write the entitlement for THIS category only
        const startedAt = new Date()
        await writeEntitlement({
          uid: userUid,
          category,
          amountPaid,
          paystackReference: reference,
          startedAt,
        })

        // 3d. Keep legacy compatibility fields + record payment history
        await syncLegacyProFields(userUid)
        await adminDb.collection("users").doc(userUid).set(
          {
            proActivatedAt: startedAt.toISOString(),
            lastPaymentReference: reference,
            lastPaymentAmount: amountPaid,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        )
        await paymentRef.set(
          {
            userId: userUid,
            customerEmail: customerEmail || "",
            amount: amountPaid,
            category,
            currency: data.currency || "NGN",
            reference,
            channel: data.channel || "card",
            paidAt: data.paid_at || new Date().toISOString(),
            status: "success",
            createdAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        )

        console.log(
          `[Paystack Webhook] Granted ${category} Pro to ${userUid} (${customerEmail}). Ref: ${reference}`
        )
      } else {
        console.warn(
          `[Paystack Webhook] Payment succeeded (${reference}) but ${
            !userUid ? "no user ID could be identified" : "the paid category was undeterminable"
          }.`
        )
      }
    }

    // Always respond with 200 OK to acknowledge receipt
    return NextResponse.json({ status: "success" }, { status: 200 })
  } catch (error: any) {
    console.error("[Paystack Webhook Error]:", error)
    return NextResponse.json(
      { message: "Server error", error: error.message },
      { status: 500 }
    )
  }
}
