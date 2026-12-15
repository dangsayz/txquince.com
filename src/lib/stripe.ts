/**
 * stripe.ts — minimal, dependency-free Stripe REST client (server-only).
 *
 * We talk to the Stripe API directly over fetch with form-encoded bodies, so
 * there's no `stripe` npm package to install or keep in sync. Only two calls are
 * needed for the deposit flow:
 *   - createStripeCheckoutSession() — one-time payment, price built INLINE via
 *     price_data (no Product/Price objects to manage).
 *   - retrieveStripeCheckoutSession() — read back the session on the success page.
 *
 * SECURITY LAW: STRIPE_SECRET_KEY is server-only. This module is imported only by
 * API routes / server components.
 *
 * Local testing: STRIPE_API_BASE points at a local mock, and is honored ONLY
 * outside production with an sk_test_ key, so it can never redirect a live key.
 */
import "server-only";

const DEFAULT_STRIPE_API_BASE = "https://api.stripe.com/v1";

function stripeApiBase(): string {
  const override = process.env.STRIPE_API_BASE;
  if (override && process.env.NODE_ENV !== "production" && getStripeSecretKey().startsWith("sk_test_")) {
    return override.replace(/\/+$/, "");
  }
  return DEFAULT_STRIPE_API_BASE;
}

export interface StripeCheckoutSession {
  id: string;
  url: string | null;
  payment_status: string | null;
  payment_intent: string | null;
  client_reference_id: string | null;
  amount_total: number | null;
  currency: string | null;
  metadata: Record<string, string> | null;
  customer_details: { email: string | null } | null;
}

type StripeMetadata = Record<string, string | number | boolean | null | undefined>;

interface StripeErrorResponse {
  error?: { message?: string };
}

interface CreateCheckoutSessionInput {
  amountCents: number;
  currency: string;
  productName: string;
  productDescription?: string;
  clientReferenceId: string;
  /** Prefills Checkout and the receipt. Omit and Stripe Checkout asks for it. */
  customerEmail?: string | null;
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date;
  metadata?: StripeMetadata;
  /** Checkout UI language, e.g. "es" for Spanish-preferring families. */
  locale?: string;
  /** Statement/receipt line for the PaymentIntent. */
  paymentDescription?: string;
  /** Stripe Idempotency-Key: a retry with the same key can't open a second session. */
  idempotencyKey?: string;
}

export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

function getStripeSecretKey(): string {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Missing STRIPE_SECRET_KEY.");
  return key;
}

function isStripeErrorResponse(value: unknown): value is StripeErrorResponse {
  return Boolean(value && typeof value === "object" && "error" in value);
}

function appendMetadata(
  params: URLSearchParams,
  metadata: StripeMetadata | undefined,
  prefix = "metadata",
) {
  if (!metadata) return;
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined || value === null) continue;
    params.set(`${prefix}[${key}]`, String(value));
  }
}

async function stripeRequest<T>(
  path: string,
  init: { method: "GET" | "POST"; params?: URLSearchParams; idempotencyKey?: string },
): Promise<T> {
  const response = await fetch(`${stripeApiBase()}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${getStripeSecretKey()}`,
      ...(init.method === "POST"
        ? { "Content-Type": "application/x-www-form-urlencoded" }
        : {}),
      // A retried POST with the same key returns the first result, never a second object.
      ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
    },
    body: init.params?.toString(),
    cache: "no-store",
  });

  let json: unknown = null;
  try {
    json = (await response.json()) as unknown;
  } catch {
    json = null;
  }

  if (!response.ok) {
    const message =
      isStripeErrorResponse(json) && json.error?.message
        ? json.error.message
        : "Stripe request failed.";
    throw new Error(message);
  }

  return json as T;
}

export async function createStripeCheckoutSession(
  input: CreateCheckoutSessionInput,
): Promise<StripeCheckoutSession> {
  const params = new URLSearchParams();
  params.set("mode", "payment");
  params.set("submit_type", "book");
  // Afterpay / Clearpay requires shipping + billing address collection on Stripe
  // Checkout Sessions; without it, Stripe silently omits afterpay_clearpay from
  // dynamic payment_method_types even when enabled in the Dashboard.
  params.set("billing_address_collection", "required");
  params.set("shipping_address_collection[allowed_countries][0]", "US");
  // Inline price — no pre-created Product/Price needed.
  params.set("line_items[0][quantity]", "1");
  params.set("line_items[0][price_data][currency]", input.currency);
  params.set("line_items[0][price_data][unit_amount]", String(input.amountCents));
  params.set("line_items[0][price_data][product_data][name]", input.productName);
  if (input.productDescription) {
    params.set(
      "line_items[0][price_data][product_data][description]",
      input.productDescription,
    );
  }
  params.set("client_reference_id", input.clientReferenceId);
  if (input.customerEmail) {
    params.set("customer_email", input.customerEmail);
    params.set("payment_intent_data[receipt_email]", input.customerEmail);
  }
  params.set("success_url", input.successUrl);
  params.set("cancel_url", input.cancelUrl);
  params.set("expires_at", String(Math.floor(input.expiresAt.getTime() / 1000)));
  if (input.locale) params.set("locale", input.locale);
  if (input.paymentDescription) {
    params.set("payment_intent_data[description]", input.paymentDescription);
  }
  appendMetadata(params, input.metadata);
  appendMetadata(params, input.metadata, "payment_intent_data[metadata]");

  return stripeRequest<StripeCheckoutSession>("/checkout/sessions", {
    method: "POST",
    params,
    idempotencyKey: input.idempotencyKey,
  });
}

/**
 * Closes an open Checkout Session so it can never be paid. Returns the
 * session's state afterwards: "expired" when closed, or "complete" when the
 * family already finished paying (Stripe refuses to expire those).
 */
export async function expireStripeCheckoutSession(
  sessionId: string,
): Promise<"expired" | "complete" | "open"> {
  try {
    const s = await stripeRequest<{ status?: string }>(
      `/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
      { method: "POST" },
    );
    if (s.status === "expired" || s.status === "complete") return s.status;
  } catch {
    // Already expired or completed: read the real state below.
  }
  const s = await stripeRequest<{ status?: string }>(
    `/checkout/sessions/${encodeURIComponent(sessionId)}`,
    { method: "GET" },
  );
  return s.status === "expired" || s.status === "complete" ? s.status : "open";
}

export async function retrieveStripeCheckoutSession(
  sessionId: string,
): Promise<StripeCheckoutSession> {
  return stripeRequest<StripeCheckoutSession>(
    `/checkout/sessions/${encodeURIComponent(sessionId)}`,
    { method: "GET" },
  );
}

export type StripePaymentProvider = "afterpay" | "klarna" | "affirm" | "card" | "bank" | "link";

export interface StripePaymentDetails {
  receiptUrl: string | null;
  provider: StripePaymentProvider | null;
  cardLast4: string | null;
}

export function normalizeStripePaymentProvider(type: unknown): StripePaymentProvider | null {
  if (typeof type !== "string") return null;
  switch (type) {
    case "afterpay_clearpay":
      return "afterpay";
    case "klarna":
      return "klarna";
    case "affirm":
      return "affirm";
    case "card":
      return "card";
    case "us_bank_account":
      return "bank";
    case "link":
      return "link";
    default:
      return null;
  }
}

/**
 * Stripe's hosted receipt page and payment method (card, Klarna, Afterpay,
 * Affirm, bank, Link) for a payment. Single read-only API call; used on the
 * family's dashboard and booking page so they can see exactly how each payment
 * was made and open their receipt.
 */
export async function retrievePaymentDetails(paymentIntentId: string): Promise<StripePaymentDetails> {
  try {
    const pi = await stripeRequest<{
      latest_charge?:
        | {
            receipt_url?: string | null;
            payment_method_details?: {
              type?: string | null;
              card?: { last4?: string | null } | null;
            } | null;
          }
        | string
        | null;
    }>(`/payment_intents/${encodeURIComponent(paymentIntentId)}?expand[]=latest_charge`, { method: "GET" });
    const charge = pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
    const url = charge?.receipt_url;
    const details = charge?.payment_method_details ?? null;
    const provider = normalizeStripePaymentProvider(details?.type);
    const last4 = provider === "card" && typeof details?.card?.last4 === "string" ? details.card.last4 : null;
    return {
      receiptUrl: typeof url === "string" && url.startsWith("https://") ? url : null,
      provider,
      cardLast4: last4,
    };
  } catch {
    return { receiptUrl: null, provider: null, cardLast4: null };
  }
}

/**
 * Stripe's hosted receipt page for a payment (card, Klarna, Afterpay, Affirm),
 * or null when there is none yet. Read-only; used on the family's dashboard.
 */
export async function retrieveReceiptUrl(paymentIntentId: string): Promise<string | null> {
  return (await retrievePaymentDetails(paymentIntentId)).receiptUrl;
}

/** Full refund of one payment (used by the owner's $1 test). Idempotent per payment. */
export async function refundStripePayment(paymentIntentId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const params = new URLSearchParams();
    params.set("payment_intent", paymentIntentId);
    await stripeRequest("/refunds", { method: "POST", params, idempotencyKey: `txq-test-refund-${paymentIntentId}` });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err as Error).message ?? err) };
  }
}
