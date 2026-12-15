/**
 * POST /api/admin/inquiries/deposit-link — 1-click "Send deposit payment link"
 * directly from an inquiry (/admin/inquiries/[id]).
 *
 * Creates (or updates) a `bookings` row for the inquiry and opens a live Stripe
 * Checkout Session for ONLY the deposit amount (with Apple Pay, Card, Afterpay,
 * Klarna, and Affirm via Stripe Dynamic Payment Methods).
 *
 * When the family pays:
 *   - Stripe webhook confirms the booking (`status = 'paid'`)
 *   - Inquiry is automatically marked `won`
 *   - Both operator & family receive booking confirmation emails
 */
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAdminEmail } from "@/lib/require-admin";
import { unauthorizedAdminResponse } from "@/lib/admin-auth";
import { getDb, releaseExpiredHolds } from "@/lib/db";
import {
  createStripeCheckoutSession,
  expireStripeCheckoutSession,
  isStripeConfigured,
} from "@/lib/stripe";
import { sendDepositLinkEmail } from "@/lib/resend";
import { formatEventDate, type BookingRecord } from "@/lib/booking";
import { tierIdFromPackageName } from "@/lib/inquiry-book-link";
import { getPriceBook } from "@/lib/pricing";
import { getSiteUrl } from "@/lib/site-url";
import { depositPayUrl } from "@/lib/pay-link";
import { site } from "@/content/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Schema = z
  .object({
    id: z.string().uuid(),
    eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a valid event date."),
    depositUsd: z.number().finite().min(1, "Deposit must be at least $1.").max(100_000),
    totalUsd: z.number().finite().min(1).max(200_000).nullable().optional(),
    packageName: z.string().trim().max(120).nullable().optional(),
    lang: z.enum(["en", "es"]).default("en"),
    sendEmail: z.boolean().default(true),
  })
  .strict();

const SESSION_MS = 23 * 3600 * 1000; // Stripe Checkout max is 24h
const REUSE_MIN_LEFT_MS = 15 * 60 * 1000;

function normalizeService(services: string | null | undefined): "photo" | "video" | "both" {
  const s = (services ?? "").toLowerCase();
  if (s === "photo" || s === "stills" || s === "portrait") return "photo";
  if (s === "video" || s === "motion") return "video";
  return "both";
}

function moneyFmt(cents: number) {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: cents % 100 === 0 ? 0 : 2,
  });
}

export async function POST(request: Request) {
  const actor = await getAdminEmail();
  if (!actor) return unauthorizedAdminResponse();

  const parsed = Schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    const firstErr = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
    return NextResponse.json({ error: firstErr || "Check the date and deposit amount." }, { status: 400 });
  }
  if (!isStripeConfigured()) {
    return NextResponse.json({ error: "Stripe is not configured." }, { status: 503 });
  }

  const { id, eventDate, depositUsd, totalUsd, packageName, lang, sendEmail } = parsed.data;
  const depositCents = Math.round(depositUsd * 100);
  const cleanTotalUsd = totalUsd && totalUsd >= depositUsd ? Math.round(totalUsd) : null;

  const db = getDb();
  const { data: inquiry, error: inqErr } = await db
    .from("inquiries")
    .select("id, name, email, phone, event_date, services, venue, status, unsubscribed_at, attribution")
    .eq("id", id)
    .maybeSingle();
  if (inqErr) return NextResponse.json({ error: "Could not load this inquiry." }, { status: 503 });
  if (!inquiry) return NextResponse.json({ error: "Inquiry not found." }, { status: 404 });
  if (sendEmail && inquiry.unsubscribed_at) {
    return NextResponse.json({ error: "This family unsubscribed — create the link without emailing instead." }, { status: 409 });
  }

  await releaseExpiredHolds();

  // Check if a booking already exists for this inquiry.
  const { data: candidates } = await db
    .from("bookings")
    .select("id, name, email, phone, event_date, package, collection, notes, status, deposit_amount_cents, currency, expires_at, stripe_checkout_session_id, metadata")
    .eq("email", inquiry.email)
    .order("created_at", { ascending: false })
    .limit(20);
  const existing = ((candidates ?? []) as (BookingRecord & { expires_at?: string; stripe_checkout_session_id?: string | null })[]).find(
    (b) => (b.metadata as Record<string, unknown> | null)?.inquiry_id === inquiry.id,
  );

  if (existing && (existing.status === "paid" || existing.status === "payment_review")) {
    return NextResponse.json({ error: "This inquiry's deposit is already paid." }, { status: 409 });
  }

  const book = await getPriceBook();
  const pkgLabel = packageName?.trim() || null;
  const tier = tierIdFromPackageName(pkgLabel);
  const siteUrl = getSiteUrl();

  // Reuse an already-live checkout link if date + deposit amount match, it includes
  // address collection (required for Afterpay), and it still has time left.
  if (existing && existing.status === "pending_payment") {
    const meta = (existing.metadata ?? {}) as Record<string, unknown>;
    const open = meta.checkout as { id?: string; url?: string; expiresAt?: string; addressCollected?: boolean } | undefined;
    const leftMs = open?.expiresAt ? new Date(open.expiresAt).getTime() - Date.now() : 0;
    if (
      open?.url &&
      open.addressCollected === true &&
      leftMs > REUSE_MIN_LEFT_MS &&
      existing.event_date === eventDate &&
      existing.deposit_amount_cents === depositCents
    ) {
      const shortUrl = depositPayUrl(siteUrl, existing.id);
      let emailed = false;
      if (sendEmail) {
        const mail = await sendDepositLinkEmail(existing, shortUrl, lang);
        emailed = mail.ok;
        if (mail.ok) {
          await db.from("inquiry_activity").insert({
            inquiry_id: inquiry.id,
            kind: "contact",
            note: `Resent ${moneyFmt(depositCents)} deposit link (${lang.toUpperCase()})`,
            actor_email: actor,
            due_at: null,
          });
        }
      }
      revalidatePath("/admin");
      revalidatePath("/admin/inquiries");
      revalidatePath(`/admin/inquiries/${inquiry.id}`);
      revalidatePath("/admin/bookings");
      return NextResponse.json({
        ok: true,
        url: shortUrl,
        bookingId: existing.id,
        depositCents,
        expiresAt: open.expiresAt,
        emailed,
      });
    }

    // Amount/date changed or link nearly expired — expire the old Stripe session FIRST so it can't be double-paid.
    if (existing.stripe_checkout_session_id) {
      const state = await expireStripeCheckoutSession(existing.stripe_checkout_session_id).catch(() => "open" as const);
      if (state === "complete") {
        return NextResponse.json(
          { error: "This client already finished paying their previous deposit link — refresh Bookings to verify." },
          { status: 409 },
        );
      }
    }
  }

  const expiresAt = new Date(Date.now() + SESSION_MS);
  const expiresIso = expiresAt.toISOString();
  const balanceUsd = cleanTotalUsd !== null ? Math.max(0, Math.round(cleanTotalUsd - depositUsd)) : null;
  const depositPercent = cleanTotalUsd ? Math.round((depositUsd / cleanTotalUsd) * 100) : book.depositPercent;
  const prettyDate = lang === "es"
    ? new Date(`${eventDate}T12:00:00Z`).toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
    : formatEventDate(eventDate);

  const notes = [
    pkgLabel ? `Package: ${pkgLabel}` : null,
    cleanTotalUsd ? `Total: $${cleanTotalUsd.toLocaleString("en-US")} · Deposit: ${moneyFmt(depositCents)}` : `Deposit: ${moneyFmt(depositCents)}`,
    inquiry.venue ? `Venue: ${inquiry.venue}` : null,
    `Created from inquiry ${inquiry.id}`,
  ]
    .filter(Boolean)
    .join("\n");

  const baseMeta: Record<string, unknown> = {
    source: "txquince-admin",
    flow: "inquiry-deposit",
    inquiry_id: inquiry.id,
    tier: tier ?? undefined,
    package_name: pkgLabel ?? undefined,
    total_usd: cleanTotalUsd ?? undefined,
    balance_usd: balanceUsd ?? undefined,
    deposit_percent: depositPercent,
    balance_due_days: book.balanceDueDays,
    language: lang,
    venue: inquiry.venue ?? undefined,
  };

  let bookingId: string;
  let createdFresh = false;
  if (existing) {
    const { error: upErr } = await db
      .from("bookings")
      .update({
        event_date: eventDate,
        deposit_amount_cents: depositCents,
        status: "pending_payment",
        expires_at: expiresIso,
        recovery_sent_at: null,
        notes,
        metadata: { ...((existing.metadata ?? {}) as Record<string, unknown>), ...baseMeta },
      })
      .eq("id", existing.id);
    if (upErr) {
      if (upErr.code === "23505" || upErr.message?.includes("date_unavailable")) {
        return NextResponse.json({ error: "That date is already full in Bookings." }, { status: 409 });
      }
      console.error("[inquiry/deposit-link] booking update:", upErr.message);
      return NextResponse.json({ error: "Could not update the booking for this date." }, { status: 500 });
    }
    bookingId = existing.id;
  } else {
    const { data: inserted, error: insErr } = await db
      .from("bookings")
      .insert({
        name: inquiry.name,
        email: inquiry.email,
        phone: inquiry.phone || null,
        event_date: eventDate,
        package: normalizeService(inquiry.services),
        notes,
        status: "pending_payment",
        deposit_amount_cents: depositCents,
        currency: site.booking.currency,
        expires_at: expiresIso,
        metadata: baseMeta,
        attribution: inquiry.attribution ?? null,
      })
      .select("id")
      .single();
    if (insErr || !inserted) {
      if (insErr?.code === "23505" || insErr?.message?.includes("date_unavailable")) {
        return NextResponse.json({ error: "That date is already full in Bookings." }, { status: 409 });
      }
      console.error("[inquiry/deposit-link] booking insert:", insErr?.message);
      return NextResponse.json({ error: "Could not create the booking hold." }, { status: 500 });
    }
    bookingId = inserted.id;
    createdFresh = true;
  }

  let session;
  try {
    session = await createStripeCheckoutSession({
      amountCents: depositCents,
      currency: site.booking.currency,
      productName:
        lang === "es"
          ? `${site.brand} — Depósito${pkgLabel ? ` · ${pkgLabel}` : ""}`
          : `${site.brand} — ${pkgLabel ? `${pkgLabel} Deposit` : "Deposit"}`,
      productDescription:
        lang === "es"
          ? `Aparta el ${prettyDate}.${cleanTotalUsd ? ` Se abona a tu total de $${cleanTotalUsd.toLocaleString("en-US")}.` : ""}`
          : `Locks in ${prettyDate}.${cleanTotalUsd ? ` Goes toward your total of $${cleanTotalUsd.toLocaleString("en-US")}.` : ""}`,
      paymentDescription: `TX Quince deposit — ${eventDate}`,
      clientReferenceId: bookingId,
      customerEmail: inquiry.email,
      locale: lang,
      successUrl: `${siteUrl}/reserve/success?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${siteUrl}/`,
      expiresAt,
      metadata: {
        source: "txquince-admin",
        flow: "inquiry-deposit",
        booking_id: bookingId,
        inquiry_id: inquiry.id,
        event_date: eventDate,
        tier: tier ?? "",
        total_usd: cleanTotalUsd ? String(cleanTotalUsd) : "",
      },
    });
    if (!session.url) throw new Error("Stripe returned no checkout URL.");
  } catch (err) {
    console.error("[inquiry/deposit-link] stripe error:", err);
    if (createdFresh) {
      await db.from("bookings").update({ status: "cancelled", cancelled_at: new Date().toISOString() }).eq("id", bookingId);
    }
    return NextResponse.json({ error: "Could not create the Stripe payment link. Try again." }, { status: 502 });
  }

  const finalMeta = { ...baseMeta, checkout: { id: session.id, url: session.url, expiresAt: expiresIso, addressCollected: true } };
  const { error: saveErr } = await db
    .from("bookings")
    .update({
      stripe_checkout_session_id: session.id,
      metadata: finalMeta,
    })
    .eq("id", bookingId);
  if (saveErr) {
    console.error("[inquiry/deposit-link] save session:", saveErr.message);
    await expireStripeCheckoutSession(session.id).catch(() => null);
    if (createdFresh) {
      await db.from("bookings").update({ status: "cancelled", cancelled_at: new Date().toISOString() }).eq("id", bookingId);
    }
    return NextResponse.json({ error: "Could not save the payment link. Please try again." }, { status: 500 });
  }

  const shortUrl = depositPayUrl(siteUrl, bookingId);
  let emailed = false;
  let emailError: string | undefined;
  if (sendEmail) {
    const bookingRecord: BookingRecord = {
      id: bookingId,
      name: inquiry.name,
      email: inquiry.email,
      phone: inquiry.phone || null,
      event_date: eventDate,
      package: normalizeService(inquiry.services),
      collection: null,
      notes,
      status: "pending_payment",
      deposit_amount_cents: depositCents,
      currency: site.booking.currency,
      metadata: finalMeta,
    };
    const mail = await sendDepositLinkEmail(bookingRecord, shortUrl, lang);
    emailed = mail.ok;
    if (!mail.ok) emailError = mail.error;
  }

  const note = `${sendEmail && emailed ? "Sent" : "Created"} ${moneyFmt(depositCents)} deposit link (Stripe · ${lang.toUpperCase()}${pkgLabel ? ` · ${pkgLabel}` : ""})`;
  await db.from("inquiry_activity").insert({
    inquiry_id: inquiry.id,
    kind: "contact",
    note,
    actor_email: actor,
    due_at: null,
  });

  revalidatePath("/admin");
  revalidatePath("/admin/inquiries");
  revalidatePath(`/admin/inquiries/${inquiry.id}`);
  revalidatePath("/admin/bookings");
  revalidatePath("/admin/payments");

  return NextResponse.json({
    ok: true,
    url: shortUrl,
    bookingId,
    depositCents,
    expiresAt: expiresIso,
    emailed,
    ...(emailError ? { emailError } : {}),
  });
}
