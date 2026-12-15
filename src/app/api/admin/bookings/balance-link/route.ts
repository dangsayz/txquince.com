/**
 * POST /api/admin/bookings/balance-link — 1-click "Send balance payment link"
 * from /admin/bookings for ANY paid booking (signed-agreement OR inquiry-deposit).
 *
 * Uses the exact same `booking_payments` ledger + one-live-checkout guard as
 * `/api/booking/balance` so:
 *   - A family can never be double-charged by two live links
 *   - Changing the amount expires the old Stripe session FIRST
 *   - Paying marks the row `paid` via `/api/stripe/webhook` → `fulfillBalanceSession`,
 *     updates the booking balance bar, and emails both owner & client.
 */
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAdminEmail } from "@/lib/require-admin";
import { unauthorizedAdminResponse } from "@/lib/admin-auth";
import { getDb } from "@/lib/db";
import {
  createStripeCheckoutSession,
  expireStripeCheckoutSession,
  isStripeConfigured,
} from "@/lib/stripe";
import { LIVE_STATUSES, paidCents, type BalancePaymentRow } from "@/lib/balance";
import { balanceOf } from "@/lib/offline-payment";
import { isSignedAgreement } from "@/lib/agreement";
import { sendBalanceLinkEmail } from "@/lib/resend";
import { formatEventDate, type BookingRecord } from "@/lib/booking";
import { TIER_NAME_EN, type TierId } from "@/lib/commission";
import { getSiteUrl } from "@/lib/site-url";
import { balancePayUrl } from "@/lib/pay-link";
import { site } from "@/content/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Schema = z
  .object({
    bookingId: z.string().uuid(),
    amountUsd: z.number().finite().min(1, "Amount must be at least $1.").max(100_000),
    lang: z.enum(["en", "es"]).default("en"),
    sendEmail: z.boolean().default(true),
  })
  .strict();

const SESSION_MS = 23 * 3600 * 1000; // Stripe Checkout max is 24h
const STALE_OPENING_MS = 2 * 60 * 1000;
const REUSE_MIN_LEFT_MS = 15 * 60 * 1000;

export async function POST(request: Request) {
  if (!(await getAdminEmail())) return unauthorizedAdminResponse();

  const parsed = Schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    const firstErr = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
    return NextResponse.json({ error: firstErr || "Check the payment amount." }, { status: 400 });
  }
  if (!isStripeConfigured()) {
    return NextResponse.json({ error: "Stripe is not configured." }, { status: 503 });
  }

  const { bookingId, amountUsd, lang, sendEmail } = parsed.data;
  const amountCents = Math.round(amountUsd * 100);

  const db = getDb();
  const { data: booking, error: bErr } = await db
    .from("bookings")
    .select("id, name, email, phone, event_date, package, collection, notes, status, deposit_amount_cents, currency, metadata")
    .eq("id", bookingId)
    .maybeSingle();
  if (bErr) return NextResponse.json({ error: "Could not load this booking." }, { status: 503 });
  if (!booking) return NextResponse.json({ error: "Booking not found." }, { status: 404 });

  const b = booking as BookingRecord;
  if (b.status !== "paid") {
    return NextResponse.json({ error: "The deposit must be paid before sending a balance link." }, { status: 409 });
  }

  const { data: rowsData, error: rowsErr } = await db
    .from("booking_payments")
    .select("id, amount_cents, currency, status, checkout_url, checkout_expires_at, stripe_checkout_session_id, created_at")
    .eq("booking_id", b.id)
    .eq("kind", "balance");
  if (rowsErr) {
    console.error("[admin/balance-link] ledger read:", rowsErr.message);
    return NextResponse.json({ error: "Could not read existing payments for this booking." }, { status: 503 });
  }
  const rows = (rowsData ?? []) as BalancePaymentRow[];
  const totalBalance = balanceOf(b);
  const alreadyPaid = paidCents(rows);
  const remaining = totalBalance !== null ? Math.max(0, totalBalance - alreadyPaid) : null;

  if (remaining !== null) {
    if (remaining <= 0) {
      return NextResponse.json({ error: "This booking is already paid in full." }, { status: 409 });
    }
    if (amountCents > remaining) {
      return NextResponse.json(
        { error: `That's more than what's left ($${(remaining / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}).` },
        { status: 400 },
      );
    }
  }

  // Handle an already-live balance checkout for this booking.
  const live = rows.find((r) => (LIVE_STATUSES as readonly string[]).includes(r.status));
  if (live) {
    if (live.status === "processing") {
      return NextResponse.json(
        { error: "Their last balance payment is still processing. Wait for it to clear first." },
        { status: 409 },
      );
    }
    if (live.status === "opening") {
      if (Date.now() - new Date(live.created_at).getTime() < STALE_OPENING_MS) {
        return NextResponse.json({ error: "A payment link is already opening. Try again in a moment." }, { status: 409 });
      }
      await db.from("booking_payments").update({ status: "failed" }).eq("id", live.id).eq("status", "opening");
    } else {
      const leftMs = live.checkout_expires_at ? new Date(live.checkout_expires_at).getTime() - Date.now() : 0;
      if (live.amount_cents === amountCents && live.checkout_url && leftMs > REUSE_MIN_LEFT_MS) {
        const shortUrl = balancePayUrl(getSiteUrl(), live.id);
        let emailed = false;
        let emailError: string | undefined;
        if (sendEmail) {
          const mail = await sendBalanceLinkEmail(b, shortUrl, amountCents, {
            lang,
            remainingAfterCents: remaining !== null ? Math.max(0, remaining - amountCents) : null,
          });
          emailed = mail.ok;
          if (!mail.ok) emailError = mail.error;
        }
        return NextResponse.json({
          ok: true,
          url: shortUrl,
          amountCents,
          expiresAt: live.checkout_expires_at,
          emailed,
          ...(emailError ? { emailError } : {}),
        });
      }
      // Different amount or nearly expired: expire old session FIRST so only one can ever be paid.
      if (live.stripe_checkout_session_id) {
        let state: "expired" | "complete" | "open";
        try {
          state = await expireStripeCheckoutSession(live.stripe_checkout_session_id);
        } catch (err) {
          console.error("[admin/balance-link] expire:", err);
          return NextResponse.json({ error: "Could not replace the previous payment link. Try again." }, { status: 502 });
        }
        if (state === "complete") {
          await db.from("booking_payments").update({ status: "processing" }).eq("id", live.id).eq("status", "open");
          return NextResponse.json(
            { error: "The client already completed their previous payment link — refresh in a moment." },
            { status: 409 },
          );
        }
        if (state === "open") {
          return NextResponse.json({ error: "Could not close the previous payment link. Try again." }, { status: 502 });
        }
      }
      await db.from("booking_payments").update({ status: "expired" }).eq("id", live.id).eq("status", "open");
    }
  }

  const currency = (b.currency || "usd").toLowerCase();
  const { data: row, error: insertError } = await db
    .from("booking_payments")
    .insert({ booking_id: b.id, kind: "balance", amount_cents: amountCents, currency, status: "opening" })
    .select("id")
    .single();
  if (insertError || !row) {
    if (insertError?.code === "23505") {
      return NextResponse.json({ error: "A payment link is already opening. Try again in a moment." }, { status: 409 });
    }
    console.error("[admin/balance-link] reserve:", insertError?.message);
    return NextResponse.json({ error: "Could not create the balance payment link." }, { status: 503 });
  }

  const meta = (b.metadata ?? {}) as Record<string, unknown>;
  const agreement = isSignedAgreement(meta.agreement) ? meta.agreement : null;
  const siteUrl = getSiteUrl();
  const backUrl = agreement?.payToken
    ? `${siteUrl}/booking/${b.id}?t=${encodeURIComponent(agreement.payToken)}`
    : `${siteUrl}/`;
  const successUrl = agreement?.payToken
    ? `${backUrl}&balance=1`
    : `${siteUrl}/reserve/success?session_id={CHECKOUT_SESSION_ID}`;

  const tier =
    typeof meta.package_name === "string" && meta.package_name.trim()
      ? meta.package_name.trim()
      : typeof meta.tier === "string" && meta.tier in TIER_NAME_EN
        ? TIER_NAME_EN[meta.tier as TierId]
        : null;
  const prettyDate = lang === "es"
    ? new Date(`${b.event_date.slice(0, 10)}T12:00:00Z`).toLocaleDateString("es-MX", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      })
    : formatEventDate(b.event_date);
  const totalUsd = typeof meta.total_usd === "number" ? meta.total_usd : agreement?.totalUsd ?? null;
  const isAll = remaining !== null && amountCents === remaining;
  const expiresAt = new Date(Date.now() + SESSION_MS);
  const expiresIso = expiresAt.toISOString();

  let sessionId: string | null = null;
  let checkoutUrl: string | null = null;
  try {
    const session = await createStripeCheckoutSession({
      amountCents,
      currency,
      productName:
        lang === "es"
          ? `${site.brand} — ${isAll ? "saldo final" : "abono al saldo"}${tier ? ` · ${tier}` : ""}`
          : `${site.brand} — ${isAll ? "balance" : "balance payment"}${tier ? ` · ${tier}` : ""}`,
      productDescription:
        lang === "es"
          ? `Para el ${prettyDate}.${totalUsd ? ` Se abona a tu total de $${totalUsd.toLocaleString("en-US")}.` : ""}`
          : `For ${prettyDate}.${totalUsd ? ` Goes toward your total of $${totalUsd.toLocaleString("en-US")}.` : ""}`,
      paymentDescription: `TX Quince balance — ${b.event_date}`,
      clientReferenceId: b.id,
      customerEmail: b.email,
      locale: lang,
      successUrl,
      cancelUrl: backUrl,
      expiresAt,
      idempotencyKey: `txq-balance-${row.id}`,
      metadata: {
        source: "txquince",
        flow: "balance",
        booking_id: b.id,
        payment_id: row.id,
        event_date: b.event_date,
      },
    });
    sessionId = session.id;
    checkoutUrl = session.url;
    if (!checkoutUrl) throw new Error("Stripe returned no checkout URL.");
    const { error } = await db
      .from("booking_payments")
      .update({
        status: "open",
        stripe_checkout_session_id: session.id,
        checkout_url: checkoutUrl,
        checkout_expires_at: expiresIso,
      })
      .eq("id", row.id)
      .eq("status", "opening");
    if (error) throw new Error(error.message);
  } catch (err) {
    console.error("[admin/balance-link] checkout:", err);
    if (sessionId) await expireStripeCheckoutSession(sessionId).catch(() => null);
    await db.from("booking_payments").update({ status: "failed" }).eq("id", row.id).eq("status", "opening");
    return NextResponse.json({ error: "Could not open Stripe checkout link. Please try again." }, { status: 502 });
  }

  const shortUrl = balancePayUrl(siteUrl, row.id);
  let emailed = false;
  let emailError: string | undefined;
  if (sendEmail) {
    const mail = await sendBalanceLinkEmail(b, shortUrl, amountCents, {
      lang,
      remainingAfterCents: remaining !== null ? Math.max(0, remaining - amountCents) : null,
    });
    emailed = mail.ok;
    if (!mail.ok) emailError = mail.error;
  }

  revalidatePath("/admin");
  revalidatePath("/admin/bookings");
  revalidatePath("/admin/payments");

  return NextResponse.json({
    ok: true,
    url: shortUrl,
    amountCents,
    expiresAt: expiresIso,
    emailed,
    ...(emailError ? { emailError } : {}),
  });
}
