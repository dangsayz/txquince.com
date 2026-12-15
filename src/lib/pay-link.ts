/**
 * pay-link.ts — short, branded payment links:
 *   - https://txquince.com/pay/d/<bookingId> (deposit link; auto-refreshes if expired & date still open)
 *   - https://txquince.com/pay/b/<paymentId> (balance link)
 *   - https://txquince.com/pay/i/<inquiryId> (zero-click auto-sent inquiry deposit link; mints hold + Stripe Checkout on click)
 *
 * Only ever redirects to verified https://checkout.stripe.com/ URLs.
 */
import { getDb, isDbConfigured } from "@/lib/db";
import { getTakenEventDates } from "@/lib/clients-db";
import { createStripeCheckoutSession, isStripeConfigured } from "@/lib/stripe";
import { formatEventDate } from "@/lib/booking";
import { getPriceBook } from "@/lib/pricing";
import { parsePickedRequest, scriptLangFor } from "@/lib/inquiry-message";
import { getSiteUrl } from "@/lib/site-url";
import { todayInDallas } from "@/lib/plan";
import { site } from "@/content/site";

function normalizeService(raw: string | null | undefined): "photo" | "video" | "both" {
  const s = (raw ?? "").toLowerCase();
  if (s === "photo" || s === "video" || s === "both") return s;
  if (s.includes("photo") && (s.includes("video") || s.includes("film"))) return "both";
  if (s.includes("video") || s.includes("film")) return "video";
  return "both";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_MS = 23 * 60 * 60 * 1000;

export type PayLinkKind = "d" | "b" | "i";

export type PayLinkResolution =
  | { action: "redirect"; url: string }
  | { action: "paid"; lang: "en" | "es"; kind: PayLinkKind }
  | { action: "expired"; lang: "en" | "es"; kind: PayLinkKind }
  | { action: "not_found" };

export function depositPayUrl(siteUrl: string, bookingId: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/pay/d/${bookingId}`;
}

export function balancePayUrl(siteUrl: string, paymentId: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/pay/b/${paymentId}`;
}

export function inquiryPayUrl(siteUrl: string, inquiryId: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/pay/i/${inquiryId}`;
}

/** Only redirect to genuine Stripe Checkout URLs — prevents open-redirect abuse. */
export function isValidStripeCheckoutUrl(url: unknown): url is string {
  return typeof url === "string" && url.startsWith("https://checkout.stripe.com/");
}

function langFromMeta(meta: unknown): "en" | "es" {
  const m = (meta ?? {}) as Record<string, unknown>;
  if (m.language === "es") return "es";
  const agreement = m.agreement as { lang?: unknown } | undefined;
  return agreement?.lang === "es" ? "es" : "en";
}

function parseUsd(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw.replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function prettyEventDate(eventDate: string, lang: "en" | "es"): string {
  if (lang === "es") {
    return new Date(`${eventDate}T12:00:00Z`).toLocaleDateString("es-MX", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  }
  return formatEventDate(eventDate);
}

async function mintFreshDepositSession(opts: {
  bookingId: string;
  email: string;
  eventDate: string;
  depositCents: number;
  currency: string;
  lang: "en" | "es";
  packageName: string | null;
  totalUsd: number | null;
  inquiryId: string | null;
  existingMeta: Record<string, unknown>;
  nowMs: number;
}): Promise<string | null> {
  if (!isStripeConfigured()) return null;
  const siteUrl = getSiteUrl();
  const expiresAt = new Date(opts.nowMs + SESSION_MS);
  const expiresIso = expiresAt.toISOString();
  const prettyDate = prettyEventDate(opts.eventDate, opts.lang);
  const pkgLabel = opts.packageName || (opts.lang === "es" ? "Reservación de quinceañera" : "Quinceañera deposit");

  let session;
  try {
    session = await createStripeCheckoutSession({
      amountCents: opts.depositCents,
      currency: opts.currency,
      productName:
        opts.lang === "es"
          ? `${site.brand} — Depósito · ${pkgLabel}`
          : `${site.brand} — ${pkgLabel} Deposit`,
      productDescription:
        opts.lang === "es"
          ? `Depósito para apartar tu fecha (${prettyDate}).${opts.totalUsd ? ` Se abona a tu total de $${opts.totalUsd.toLocaleString("en-US")}.` : ""} Puedes pagar con Apple Pay, tarjeta, o en pagos con Afterpay, Klarna o Affirm.`
          : `Deposit to lock in your date (${prettyDate}).${opts.totalUsd ? ` Goes toward your $${opts.totalUsd.toLocaleString("en-US")} total.` : ""} Pay with Apple Pay, card, or split with Afterpay, Klarna, or Affirm.`,
      paymentDescription: `TX Quince deposit — ${prettyDate}`,
      clientReferenceId: opts.bookingId,
      customerEmail: opts.email,
      locale: opts.lang,
      successUrl: `${siteUrl}/reserve/success?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${siteUrl}${opts.lang === "es" ? "/es" : "/"}`,
      expiresAt,
      metadata: {
        source: "txquince-autopilot",
        flow: "inquiry-deposit",
        booking_id: opts.bookingId,
        inquiry_id: opts.inquiryId ?? "",
        event_date: opts.eventDate,
      },
    });
  } catch (err) {
    console.error("[pay-link] stripe session error:", err);
    return null;
  }

  if (!isValidStripeCheckoutUrl(session.url)) return null;

  const db = getDb();
  const { error } = await db
    .from("bookings")
    .update({
      status: "pending_payment",
      expires_at: expiresIso,
      stripe_checkout_session_id: session.id,
      metadata: {
        ...opts.existingMeta,
        checkout: { id: session.id, url: session.url, expiresAt: expiresIso, addressCollected: true },
      },
    })
    .eq("id", opts.bookingId);
  if (error) {
    console.error("[pay-link] booking refresh update error:", error.message);
    return null;
  }
  return session.url;
}

export async function resolvePayLink(
  kind: string,
  id: string,
  nowMs = Date.now(),
): Promise<PayLinkResolution> {
  if ((kind !== "d" && kind !== "b" && kind !== "i") || !UUID_RE.test(id) || !isDbConfigured()) {
    return { action: "not_found" };
  }

  const db = getDb();

  if (kind === "i") {
    const { data: inq } = await db
      .from("inquiries")
      .select("id, name, email, phone, event_date, venue, services, status, message, attribution")
      .eq("id", id)
      .maybeSingle();
    if (!inq) return { action: "not_found" };

    const inquiry = inq as {
      id: string;
      name: string;
      email: string;
      phone: string | null;
      event_date: string | null;
      venue: string | null;
      services: string | null;
      status: string;
      message: string | null;
      attribution: unknown;
    };
    const picked = parsePickedRequest(inquiry.message);
    const lang: "en" | "es" = picked ? scriptLangFor(picked) : "en";

    if (inquiry.status === "won") return { action: "paid", lang, kind: "i" };
    if (inquiry.status === "lost") return { action: "expired", lang, kind: "i" };

    const { data: allBookings } = await db
      .from("bookings")
      .select("id, email, event_date, status, deposit_amount_cents, currency, expires_at, metadata")
      .eq("email", inquiry.email)
      .neq("status", "cancelled")
      .limit(20);
    const existing = ((allBookings ?? []) as Array<{
      id: string;
      email: string;
      event_date: string;
      status: string;
      deposit_amount_cents: number;
      currency: string | null;
      expires_at: string | null;
      metadata: Record<string, unknown> | null;
    }>).find((b) => b.metadata?.inquiry_id === inquiry.id);

    if (existing) {
      if (existing.status === "paid" || existing.status === "payment_review") {
        return { action: "paid", lang, kind: "i" };
      }
      const checkout = (existing.metadata?.checkout ?? null) as { url?: unknown; expiresAt?: unknown; addressCollected?: unknown } | null;
      const expIso = typeof checkout?.expiresAt === "string" ? checkout.expiresAt : existing.expires_at ?? null;
      const expired = expIso ? Date.parse(expIso) <= nowMs + 5 * 60_000 : true;
      if (existing.status === "pending_payment" && !expired && checkout?.addressCollected === true && isValidStripeCheckoutUrl(checkout.url)) {
        return { action: "redirect", url: checkout.url };
      }
    }

    const eventDate = existing?.event_date || (inquiry.event_date ? inquiry.event_date.slice(0, 10) : null);
    if (!eventDate || eventDate < todayInDallas()) {
      return { action: "expired", lang, kind: "i" };
    }

    const taken = await getTakenEventDates();
    if (taken.includes(eventDate)) {
      return { action: "expired", lang, kind: "i" };
    }

    const totalUsd = parseUsd(picked?.total);
    const depositUsd = existing
      ? Math.round(existing.deposit_amount_cents / 100)
      : parseUsd(picked?.deposit) ?? (totalUsd ? Math.round(totalUsd * 0.25) : null);
    if (!depositUsd || depositUsd < 1 || !isStripeConfigured()) {
      return { action: "expired", lang, kind: "i" };
    }

    const book = await getPriceBook();
    const depositCents = depositUsd * 100;
    const balanceUsd = totalUsd !== null ? Math.max(0, totalUsd - depositUsd) : null;
    const pkgLabel = picked?.packageName || null;
    const expiresIso = new Date(nowMs + SESSION_MS).toISOString();

    let bookingId = existing?.id ?? null;
    const bookingMeta: Record<string, unknown> = {
      ...((existing?.metadata ?? {}) as Record<string, unknown>),
      source: "txquince-autopilot",
      flow: "inquiry-deposit",
      inquiry_id: inquiry.id,
      package_name: pkgLabel ?? undefined,
      total_usd: totalUsd ?? undefined,
      balance_usd: balanceUsd ?? undefined,
      balance_due_days: book.balanceDueDays,
      language: lang,
      venue: inquiry.venue ?? undefined,
    };

    if (!bookingId) {
      const notes = [
        pkgLabel ? `Package: ${pkgLabel}` : null,
        totalUsd ? `Total: $${totalUsd.toLocaleString("en-US")} · Deposit: $${depositUsd.toLocaleString("en-US")}` : `Deposit: $${depositUsd.toLocaleString("en-US")}`,
        inquiry.venue ? `Venue: ${inquiry.venue}` : null,
        `Auto-checkout from inquiry ${inquiry.id}`,
      ]
        .filter(Boolean)
        .join("\n");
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
          metadata: bookingMeta,
          attribution: inquiry.attribution ?? null,
        })
        .select("id")
        .single();
      if (insErr || !inserted) return { action: "expired", lang, kind: "i" };
      bookingId = (inserted as { id: string }).id;
    }

    const freshUrl = await mintFreshDepositSession({
      bookingId,
      email: inquiry.email,
      eventDate,
      depositCents,
      currency: site.booking.currency,
      lang,
      packageName: pkgLabel,
      totalUsd,
      inquiryId: inquiry.id,
      existingMeta: bookingMeta,
      nowMs,
    });
    if (freshUrl) return { action: "redirect", url: freshUrl };
    return { action: "expired", lang, kind: "i" };
  }

  if (kind === "d") {
    const { data } = await db
      .from("bookings")
      .select("id, email, event_date, status, deposit_amount_cents, currency, expires_at, metadata")
      .eq("id", id)
      .maybeSingle();
    if (!data) return { action: "not_found" };
    const row = data as {
      id: string;
      email: string | null;
      event_date: string | null;
      status: string;
      deposit_amount_cents: number;
      currency: string | null;
      expires_at?: string | null;
      metadata?: Record<string, unknown> | null;
    };
    const lang = langFromMeta(row.metadata);
    if (row.status === "paid" || row.status === "payment_review") {
      return { action: "paid", lang, kind: "d" };
    }
    const checkout = (row.metadata?.checkout ?? null) as { url?: unknown; expiresAt?: unknown } | null;
    const expIso = typeof checkout?.expiresAt === "string" ? checkout.expiresAt : row.expires_at ?? null;
    const expired = expIso ? Date.parse(expIso) <= nowMs : false;
    if (row.status === "pending_payment" && !expired && isValidStripeCheckoutUrl(checkout?.url)) {
      return { action: "redirect", url: checkout.url };
    }

    // Auto-refresh an expired deposit link on the fly if Stripe is live and the date is still open!
    if (
      expired &&
      (row.status === "pending_payment" || row.status === "expired") &&
      row.email &&
      row.event_date &&
      row.event_date >= todayInDallas() &&
      row.deposit_amount_cents >= 100 &&
      isStripeConfigured()
    ) {
      const taken = await getTakenEventDates();
      if (!taken.includes(row.event_date)) {
        const meta = (row.metadata ?? {}) as Record<string, unknown>;
        const freshUrl = await mintFreshDepositSession({
          bookingId: row.id,
          email: row.email,
          eventDate: row.event_date,
          depositCents: row.deposit_amount_cents,
          currency: row.currency || site.booking.currency,
          lang,
          packageName: typeof meta.package_name === "string" ? meta.package_name : null,
          totalUsd: typeof meta.total_usd === "number" ? meta.total_usd : null,
          inquiryId: typeof meta.inquiry_id === "string" ? meta.inquiry_id : null,
          existingMeta: meta,
          nowMs,
        });
        if (freshUrl) return { action: "redirect", url: freshUrl };
      }
    }

    return { action: "expired", lang, kind: "d" };
  }

  // kind === "b" (balance payment row in booking_payments)
  const { data } = await db
    .from("booking_payments")
    .select("id, booking_id, status, checkout_url, checkout_expires_at")
    .eq("id", id)
    .maybeSingle();
  if (!data) return { action: "not_found" };
  const pay = data as {
    id: string;
    booking_id: string;
    status: string;
    checkout_url: string | null;
    checkout_expires_at: string | null;
  };
  const { data: bk } = await db
    .from("bookings")
    .select("metadata")
    .eq("id", pay.booking_id)
    .maybeSingle();
  const lang = langFromMeta((bk as { metadata?: unknown } | null)?.metadata);

  if (pay.status === "paid" || pay.status === "processing") {
    return { action: "paid", lang, kind: "b" };
  }
  const expired = pay.checkout_expires_at ? Date.parse(pay.checkout_expires_at) <= nowMs : false;
  if (pay.status === "open" && !expired && isValidStripeCheckoutUrl(pay.checkout_url)) {
    return { action: "redirect", url: pay.checkout_url };
  }
  return { action: "expired", lang, kind: "b" };
}
