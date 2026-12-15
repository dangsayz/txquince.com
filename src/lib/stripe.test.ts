import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createStripeCheckoutSession, normalizeStripePaymentProvider } from "./stripe";

describe("createStripeCheckoutSession", () => {
  const originalKey = process.env.STRIPE_SECRET_KEY;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = "sk_test_mock_key";
  });

  afterEach(() => {
    process.env.STRIPE_SECRET_KEY = originalKey;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("collects US billing and shipping addresses so Stripe includes Afterpay in dynamic payment methods", async () => {
    let capturedUrl = "";
    let capturedBody = "";

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          id: "cs_test_123",
          url: "https://checkout.stripe.com/c/pay/cs_test_123",
          payment_status: "unpaid",
          payment_intent: null,
          client_reference_id: "bk_1",
          amount_total: 40000,
          currency: "usd",
          metadata: { booking_id: "bk_1" },
          customer_details: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const session = await createStripeCheckoutSession({
      amountCents: 40000,
      currency: "usd",
      productName: "TX Quince — The Solo Deposit",
      productDescription: "Locks in Saturday, December 18, 2027.",
      paymentDescription: "TX Quince deposit — 2027-12-18",
      clientReferenceId: "bk_1",
      customerEmail: "mom@example.com",
      locale: "en",
      successUrl: "https://txquince.com/reserve/success?session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "https://txquince.com/",
      expiresAt: new Date("2026-12-16T04:00:00Z"),
      metadata: { booking_id: "bk_1", flow: "inquiry-deposit" },
    });

    expect(session.id).toBe("cs_test_123");
    expect(capturedUrl).toBe("https://api.stripe.com/v1/checkout/sessions");

    const params = new URLSearchParams(capturedBody);
    expect(params.get("mode")).toBe("payment");
    expect(params.get("submit_type")).toBe("book");
    expect(params.get("billing_address_collection")).toBe("required");
    expect(params.get("shipping_address_collection[allowed_countries][0]")).toBe("US");
    expect(params.get("line_items[0][price_data][currency]")).toBe("usd");
    expect(params.get("line_items[0][price_data][unit_amount]")).toBe("40000");
    // Dynamic payment methods: never pin payment_method_types so Stripe Dashboard controls BNPL/wallets.
    expect(params.has("payment_method_types[0]")).toBe(false);
    expect(params.get("metadata[booking_id]")).toBe("bk_1");
    expect(params.get("payment_intent_data[metadata][booking_id]")).toBe("bk_1");
  });
});

describe("normalizeStripePaymentProvider", () => {
  it("maps Afterpay, Klarna, Affirm, Card, Bank, and Link cleanly", () => {
    expect(normalizeStripePaymentProvider("afterpay_clearpay")).toBe("afterpay");
    expect(normalizeStripePaymentProvider("klarna")).toBe("klarna");
    expect(normalizeStripePaymentProvider("affirm")).toBe("affirm");
    expect(normalizeStripePaymentProvider("card")).toBe("card");
    expect(normalizeStripePaymentProvider("us_bank_account")).toBe("bank");
    expect(normalizeStripePaymentProvider("link")).toBe("link");
    expect(normalizeStripePaymentProvider("unknown")).toBeNull();
  });
});
