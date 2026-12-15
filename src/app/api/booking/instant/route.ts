/**
 * POST /api/booking/instant — frictionless e-commerce deposit checkout from
 * the homepage Payment Plan section.
 *
 * Security & pricing invariants:
 *   - Re-prices on the server from the live price book (`getPriceBook()`),
 *     never trusting client amounts.
 *   - Checks `quotedDepositUsd` when supplied so nobody is charged a number
 *     different from what they saw if prices changed while the tab was open.
 *   - Atomically claims a slot on the event date via `create_booking_hold()`
 *     (database trigger enforces `BOOKINGS_PER_DATE`).
 *   - Stores a `SignedAgreement` snapshot with a random `payToken` so after
 *     paying on Stripe Checkout the mom lands straight on her permanent
 *     `/booking/[id]?t=<payToken>&paid=1` receipt + remaining-balance page
 *     (and sees the same booking on `/account` anytime she signs in).
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb, isDbConfigured, releaseExpiredHolds } from "@/lib/db";
import { createStripeCheckoutSession, isStripeConfigured } from "@/lib/stripe";
import {
  PUBLIC_TIER_IDS,
  TIER_NAME_EN,
  TIER_SERVICE,
  momentsDateAllowed,
  quoteCommission,
  usd,
} from "@/lib/commission";
import { buildAgreement, type SignedAgreement } from "@/lib/agreement";
import { getPriceBook } from "@/lib/pricing";
import { tierName } from "@/lib/price-text";
import { formatEventDate } from "@/lib/booking";
import { tidyName } from "@/lib/person-name";
import { clientIp } from "@/lib/client-ip";
import { rateLimiter } from "@/lib/rate-limit";
import { getSiteUrl } from "@/lib/site-url";
import { site } from "@/content/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const rateLimited = rateLimiter("pay");
/** Stripe Checkout floor is 30 min; DB hold outlives the session by 4 min. */
const SESSION_MS = 31 * 60 * 1000;
const HOLD_MINUTES = 35;

const Schema = z
  .object({
    tier: z.enum(PUBLIC_TIER_IDS),
    eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a valid event date."),
    name: z.string().trim().min(2, "Please enter your name.").max(120),
    email: z.string().trim().toLowerCase().email("Please enter a valid email."),
    phone: z.string().trim().min(7, "Please enter a phone number.").max(40),
    lang: z.enum(["en", "es"]).default("en"),
    acceptedTerms: z.literal(true, { message: "Please accept the booking terms to continue." }),
    quotedDepositUsd: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict();

function todayInDallas(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(getSiteUrl()).origin && origin !== request.nextUrl.origin) {
    return NextResponse.json({ ok: false, error: "Not allowed." }, { status: 403 });
  }
  const ip = clientIp(request);
  if (await rateLimited(ip)) {
    return NextResponse.json(
      { ok: false, error: "Too many tries. Please wait a minute and try again." },
      { status: 429 },
    );
  }

  const parsed = Schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Check your details and try again." },
      { status: 400 },
    );
  }

  if (!isDbConfigured() || !isStripeConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Online checkout is briefly unavailable. Please message us on WhatsApp." },
      { status: 503 },
    );
  }

  const { tier, eventDate, name, email, phone, lang, quotedDepositUsd } = parsed.data;
  const es = lang === "es";
  const today = todayInDallas();

  if (eventDate < today) {
    return NextResponse.json(
      { ok: false, error: es ? "Elige una fecha futura." : "Please pick a future event date." },
      { status: 400 },
    );
  }

  const book = await getPriceBook();
  if (!momentsDateAllowed(book, tier, eventDate, today)) {
    return NextResponse.json(
      {
        ok: false,
        error: es
          ? `Los Momentos solo reserva sábados dentro de los próximos ${book.momentsSaturdayDays} días. Elige El Solo, El Dúo o El Trío para esa fecha.`
          : `Just the Moments books Saturdays within ${book.momentsSaturdayDays} days. Pick The Solo, The Duo, or The Trio for that date.`,
      },
      { status: 400 },
    );
  }

  const quote = quoteCommission(book, tier, []);
  if (quotedDepositUsd !== undefined && quotedDepositUsd !== quote.retainerUsd) {
    return NextResponse.json(
      {
        ok: false,
        code: "prices_changed",
        error: es
          ? "Los precios se actualizaron. Recarga la página para ver el depósito actual."
          : "Prices were just updated. Refresh the page to see the current deposit.",
      },
      { status: 409 },
    );
  }

  const depositCents = quote.retainerUsd * 100;
  const pkgLabel = tierName(book, tier);
  const cleanName = tidyName(name);
  const db = getDb();

  await releaseExpiredHolds();

  const notes = [
    `Instant online booking — ${TIER_NAME_EN[tier]}`,
    `Total: ${usd(quote.totalUsd)} (${quote.hours} hrs) · Deposit (${quote.depositPercent}%): ${usd(quote.retainerUsd)} · Balance: ${usd(quote.balanceUsd)}`,
    `Preferred language: ${es ? "Español" : "English"}`,
  ].join("\n");

  const { data: hold, error: holdErr } = await db.rpc("create_booking_hold", {
    p_name: cleanName,
    p_email: email,
    p_phone: phone,
    p_event_date: eventDate,
    p_package: TIER_SERVICE[tier],
    p_notes: notes,
    p_deposit_cents: depositCents,
    p_currency: site.booking.currency,
    p_hold_minutes: HOLD_MINUTES,
  });

  if (holdErr || !hold?.[0]?.booking_id) {
    if (holdErr?.message?.includes("date_unavailable")) {
      return NextResponse.json(
        {
          ok: false,
          code: "date_unavailable",
          error: es
            ? "Esa fecha ya está reservada. Elige otra fecha o escríbenos por WhatsApp."
            : "That date is already booked. Pick another date or message us on WhatsApp.",
        },
        { status: 409 },
      );
    }
    console.error("[booking/instant] create_booking_hold failed:", holdErr?.message);
    return NextResponse.json(
      { ok: false, error: es ? "No pudimos apartar la fecha. Intenta de nuevo." : "Could not hold your date. Please try again." },
      { status: 500 },
    );
  }

  const bookingId = hold[0].booking_id as string;
  const nowIso = new Date().toISOString();
  const payToken = `${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;

  const baseAgreement = buildAgreement(
    {
      lang,
      tier,
      addOns: [],
      eventDate,
      cityLabel: "Dallas–Fort Worth",
      venue: "",
      startTime: "",
      honoree: "",
      name: cleanName,
      email,
      phone,
      sharePermission: true,
    },
    book,
  );
  const agreement: SignedAgreement = {
    ...baseAgreement,
    signedName: cleanName,
    signature: "",
    signedAt: nowIso,
    approvedAt: nowIso,
    payToken,
    ip,
    userAgent: (request.headers.get("user-agent") ?? "").slice(0, 240),
    sharePermission: true,
  };

  const siteUrl = getSiteUrl();
  const expiresAt = new Date(Date.now() + SESSION_MS);
  const prettyDate = es
    ? new Date(`${eventDate}T12:00:00Z`).toLocaleDateString("es-MX", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      })
    : formatEventDate(eventDate);

  const successUrl = `${siteUrl}/booking/${bookingId}?t=${encodeURIComponent(payToken)}&paid=1`;
  const cancelUrl = `${siteUrl}${es ? "/es" : "/"}#payment-plan`;

  let session;
  try {
    session = await createStripeCheckoutSession({
      amountCents: depositCents,
      currency: site.booking.currency,
      productName: es
        ? `${site.brand} — Depósito (${quote.depositPercent}%) · ${pkgLabel}`
        : `${site.brand} — ${quote.depositPercent}% Deposit · ${pkgLabel}`,
      productDescription: es
        ? `Aparta el ${prettyDate}. Se abona a tu total de ${usd(quote.totalUsd)}.`
        : `Locks in ${prettyDate}. Goes toward your total of ${usd(quote.totalUsd)}.`,
      paymentDescription: `TX Quince deposit — ${eventDate}`,
      clientReferenceId: bookingId,
      customerEmail: email,
      locale: lang,
      successUrl,
      cancelUrl,
      expiresAt,
      idempotencyKey: `txq-instant-${bookingId}`,
      metadata: {
        source: "txquince-instant",
        flow: "instant",
        booking_id: bookingId,
        event_date: eventDate,
        tier,
        total_usd: String(quote.totalUsd),
      },
    });
    if (!session.url) throw new Error("Stripe returned no checkout URL.");
  } catch (err) {
    console.error("[booking/instant] stripe error:", err);
    await db
      .from("bookings")
      .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
      .eq("id", bookingId);
    return NextResponse.json(
      {
        ok: false,
        error: es
          ? "No pudimos abrir el pago seguro. Intenta de nuevo."
          : "Could not open secure checkout. Please try again.",
      },
      { status: 502 },
    );
  }

  const { error: saveErr } = await db
    .from("bookings")
    .update({
      stripe_checkout_session_id: session.id,
      metadata: {
        source: "txquince-instant",
        flow: "instant",
        tier,
        package_name: pkgLabel,
        total_usd: quote.totalUsd,
        balance_usd: quote.balanceUsd,
        deposit_percent: quote.depositPercent,
        balance_due_days: book.balanceDueDays,
        language: lang,
        agreement,
        checkout: {
          id: session.id,
          url: session.url,
          expiresAt: expiresAt.toISOString(),
          addressCollected: true,
        },
      },
    })
    .eq("id", bookingId);

  if (saveErr) {
    console.error("[booking/instant] save session failed:", saveErr.message);
    await db
      .from("bookings")
      .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
      .eq("id", bookingId);
    return NextResponse.json(
      { ok: false, error: es ? "No pudimos guardar tu reserva. Intenta de nuevo." : "Could not save your booking. Please try again." },
      { status: 500 },
    );
  }

  return NextResponse.json({
    ok: true,
    url: session.url,
    bookingId,
    depositCents,
  });
}
