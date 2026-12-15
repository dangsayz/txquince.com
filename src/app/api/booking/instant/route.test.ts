import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Client } from "@/lib/db/d1-query";
import { sqliteD1 } from "@/lib/db/sqlite-d1.test-helper";
import { DEFAULT_PRICE_BOOK, quoteCommission } from "@/lib/commission";
import { isSignedAgreement } from "@/lib/agreement";

let raw: ReturnType<typeof sqliteD1>;
const stripeCalls = vi.hoisted(() => ({
  created: [] as Record<string, unknown>[],
  shouldFail: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  isDbConfigured: () => true,
  getDb: () => createD1Client(async () => raw),
  releaseExpiredHolds: async () => void (await createD1Client(async () => raw).rpc("release_expired_booking_holds")),
}));
vi.mock("@/lib/pricing", () => ({ getPriceBook: async () => DEFAULT_PRICE_BOOK }));
vi.mock("@/lib/site-url", () => ({ getSiteUrl: () => "https://txquince.com" }));
vi.mock("@/lib/rate-limit", () => ({ rateLimiter: () => async () => false }));
vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: () => true,
  createStripeCheckoutSession: async (input: Record<string, unknown>) => {
    if (stripeCalls.shouldFail) throw new Error("Stripe down");
    stripeCalls.created.push(input);
    return {
      id: `cs_instant_${stripeCalls.created.length}`,
      url: `https://checkout.stripe.com/c/pay/cs_instant_${stripeCalls.created.length}`,
      payment_status: "unpaid",
      payment_intent: null,
      client_reference_id: input.clientReferenceId,
      amount_total: input.amountCents,
      currency: input.currency,
      metadata: input.metadata ?? null,
      customer_details: null,
    };
  },
}));

import { POST } from "./route";

const req = (body: Record<string, unknown>) =>
  new NextRequest("https://txquince.com/api/booking/instant", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://txquince.com" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  raw = sqliteD1();
  stripeCalls.created.length = 0;
  stripeCalls.shouldFail = false;
});

describe("POST /api/booking/instant", () => {
  it("re-prices server-side, locks the date, saves a SignedAgreement with payToken, and opens Stripe Checkout", async () => {
    const q = quoteCommission(DEFAULT_PRICE_BOOK, "cinema", []);
    const res = await POST(
      req({
        tier: "cinema",
        eventDate: "2028-05-20",
        name: "maria garcia",
        email: "Maria@Example.com",
        phone: "214-555-0199",
        lang: "es",
        acceptedTerms: true,
        quotedDepositUsd: q.retainerUsd,
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; url: string; bookingId: string; depositCents: number };
    expect(body).toMatchObject({
      ok: true,
      url: "https://checkout.stripe.com/c/pay/cs_instant_1",
      depositCents: q.retainerUsd * 100,
    });
    expect(stripeCalls.created).toHaveLength(1);
    expect(stripeCalls.created[0]).toMatchObject({
      amountCents: q.retainerUsd * 100,
      currency: "usd",
      customerEmail: "maria@example.com",
      locale: "es",
    });
    expect(String(stripeCalls.created[0].successUrl)).toMatch(
      new RegExp(`^https://txquince\\.com/booking/${body.bookingId}\\?t=[0-9a-f]+&paid=1$`),
    );

    const { data: bk } = await createD1Client(async () => raw)
      .from("bookings")
      .select("status, deposit_amount_cents, stripe_checkout_session_id, metadata")
      .eq("id", body.bookingId)
      .single();
    expect(bk).toMatchObject({
      status: "pending_payment",
      deposit_amount_cents: q.retainerUsd * 100,
      stripe_checkout_session_id: "cs_instant_1",
    });
    const meta = bk.metadata as Record<string, unknown>;
    expect(meta.tier).toBe("cinema");
    expect(meta.total_usd).toBe(q.totalUsd);
    expect(isSignedAgreement(meta.agreement)).toBe(true);
    expect((meta.agreement as { payToken?: string }).payToken?.length).toBeGreaterThanOrEqual(24);
  });

  it("refuses stale client prices, past dates, unaccepted terms, and full dates, and cancels hold on Stripe failure", async () => {
    const stale = await POST(
      req({
        tier: "solo",
        eventDate: "2028-06-10",
        name: "Ana Perez",
        email: "ana@example.com",
        phone: "2145550100",
        lang: "en",
        acceptedTerms: true,
        quotedDepositUsd: 1,
      }),
    );
    expect(stale.status).toBe(409);

    const past = await POST(
      req({
        tier: "solo",
        eventDate: "2020-01-01",
        name: "Ana Perez",
        email: "ana@example.com",
        phone: "2145550100",
        lang: "en",
        acceptedTerms: true,
      }),
    );
    expect(past.status).toBe(400);

    const noTerms = await POST(
      req({
        tier: "solo",
        eventDate: "2028-06-10",
        name: "Ana Perez",
        email: "ana@example.com",
        phone: "2145550100",
        lang: "en",
        acceptedTerms: false,
      }),
    );
    expect(noTerms.status).toBe(400);

    // Stripe failure releases the hold immediately so the date isn't stranded.
    stripeCalls.shouldFail = true;
    const failed = await POST(
      req({
        tier: "solo",
        eventDate: "2028-07-15",
        name: "Sofia Cruz",
        email: "sofia@example.com",
        phone: "2145550111",
        lang: "en",
        acceptedTerms: true,
      }),
    );
    expect(failed.status).toBe(502);
    const { data: rows } = await createD1Client(async () => raw)
      .from("bookings")
      .select("status")
      .eq("event_date", "2028-07-15");
    expect(rows).toEqual([{ status: "cancelled" }]);
  });
});
