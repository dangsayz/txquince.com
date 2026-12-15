/**
 * pay-link.ts — short, branded payment links (https://txquince.com/pay/d/<id>
 * and /pay/b/<id>) that redirect straight to the live Stripe Checkout URL
 * stored in D1. Keeps SMS, WhatsApp, and email links short and trustworthy
 * instead of exposing Stripe's 350+ character #fid... hash.
 */
import { getDb, isDbConfigured } from "@/lib/db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PayLinkKind = "d" | "b";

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

export async function resolvePayLink(
  kind: string,
  id: string,
  nowMs = Date.now(),
): Promise<PayLinkResolution> {
  if ((kind !== "d" && kind !== "b") || !UUID_RE.test(id) || !isDbConfigured()) {
    return { action: "not_found" };
  }

  const db = getDb();

  if (kind === "d") {
    const { data } = await db
      .from("bookings")
      .select("id, status, expires_at, metadata")
      .eq("id", id)
      .maybeSingle();
    if (!data) return { action: "not_found" };
    const row = data as {
      id: string;
      status: string;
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
