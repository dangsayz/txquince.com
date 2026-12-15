import { beforeEach, describe, expect, it, vi } from "vitest";
import { createD1Client } from "@/lib/db/d1-query";
import { sqliteD1 } from "@/lib/db/sqlite-d1.test-helper";

let raw: ReturnType<typeof sqliteD1>;
const auth = vi.hoisted(() => ({ email: "owner@example.com" as string | null }));
const stripeCalls = vi.hoisted(() => ({
  created: [] as Record<string, unknown>[],
  expired: [] as string[],
  seq: 0,
}));
const emails = vi.hoisted(() => ({ calls: [] as unknown[] }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/require-admin", () => ({ getAdminEmail: async () => auth.email }));
vi.mock("@/lib/db", () => ({ getDb: () => createD1Client(async () => raw) }));
vi.mock("@/lib/site-url", () => ({ getSiteUrl: () => "https://txquince.com" }));
vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: () => true,
  createStripeCheckoutSession: async (input: Record<string, unknown>) => {
    stripeCalls.seq += 1;
    stripeCalls.created.push(input);
    return {
      id: `cs_bal_${stripeCalls.seq}`,
      url: `https://checkout.stripe.com/c/pay/cs_bal_${stripeCalls.seq}`,
      payment_status: "unpaid",
      payment_intent: null,
      client_reference_id: input.clientReferenceId,
      amount_total: input.amountCents,
      currency: input.currency,
      metadata: input.metadata ?? null,
      customer_details: null,
    };
  },
  expireStripeCheckoutSession: async (sessionId: string) => {
    stripeCalls.expired.push(sessionId);
    return "expired" as const;
  },
}));
vi.mock("@/lib/resend", () => ({
  sendBalanceLinkEmail: async (booking: unknown, url: string, amountCents: number, opts: unknown) => {
    emails.calls.push({ booking, url, amountCents, opts });
    return { ok: true };
  },
}));

import { POST } from "./route";

const req = (body: Record<string, unknown>) =>
  new Request("https://txquince.com/api/admin/bookings/balance-link", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const seedBooking = async (over: Record<string, unknown> = {}) => {
  const { data } = await createD1Client(async () => raw)
    .from("bookings")
    .insert({
      name: "Maria G",
      email: "maria@example.com",
      phone: "2145550199",
      event_date: "2027-05-15",
      package: "both",
      status: "paid",
      deposit_amount_cents: 50000,
      currency: "usd",
      expires_at: "2099-01-01T00:00:00.000Z",
      metadata: { flow: "inquiry-deposit", total_usd: 2000, package_name: "The Duo", language: "es" },
      ...over,
    })
    .select("id")
    .single();
  return data.id as string;
};

beforeEach(() => {
  raw = sqliteD1();
  auth.email = "owner@example.com";
  stripeCalls.created.length = 0;
  stripeCalls.expired.length = 0;
  stripeCalls.seq = 0;
  emails.calls.length = 0;
});

describe("POST /api/admin/bookings/balance-link", () => {
  it("creates a live Stripe balance checkout link, saves open ledger row, and emails client", async () => {
    const bookingId = await seedBooking();
    const res = await POST(req({ bookingId, amountUsd: 1500, lang: "es", sendEmail: true }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; url: string; amountCents: number; emailed: boolean };
    const { data: rows } = await createD1Client(async () => raw)
      .from("booking_payments")
      .select("id, status, amount_cents, stripe_checkout_session_id, checkout_url")
      .eq("booking_id", bookingId);
    expect(rows).toHaveLength(1);
    expect(body).toMatchObject({
      ok: true,
      url: `https://txquince.com/pay/b/${rows[0].id}`,
      amountCents: 150000,
      emailed: true,
    });
    expect(stripeCalls.created).toHaveLength(1);
    expect(stripeCalls.created[0]).toMatchObject({
      amountCents: 150000,
      currency: "usd",
      locale: "es",
      successUrl: "https://txquince.com/reserve/success?session_id={CHECKOUT_SESSION_ID}",
    });
    expect(emails.calls).toHaveLength(1);
    expect((emails.calls[0] as { url: string }).url).toBe(`https://txquince.com/pay/b/${rows[0].id}`);
    expect(rows[0]).toMatchObject({
      status: "open",
      amount_cents: 150000,
      stripe_checkout_session_id: "cs_bal_1",
      checkout_url: "https://checkout.stripe.com/c/pay/cs_bal_1",
    });
  });

  it("reuses open link when amount matches, and expires old Stripe session when amount changes", async () => {
    const bookingId = await seedBooking();
    const r1 = await POST(req({ bookingId, amountUsd: 500, lang: "en", sendEmail: false }));
    expect(r1.status).toBe(200);
    const url1 = ((await r1.json()) as { url: string }).url;
    expect(url1).toMatch(/^https:\/\/txquince\.com\/pay\/b\/[0-9a-f-]+$/i);
    expect(stripeCalls.created).toHaveLength(1);

    const r2 = await POST(req({ bookingId, amountUsd: 500, lang: "en", sendEmail: false }));
    expect(r2.status).toBe(200);
    expect(((await r2.json()) as { url: string }).url).toBe(url1);
    expect(stripeCalls.created).toHaveLength(1);

    const r3 = await POST(req({ bookingId, amountUsd: 750, lang: "en", sendEmail: false }));
    expect(r3.status).toBe(200);
    expect(stripeCalls.expired).toEqual(["cs_bal_1"]);
    const url3 = ((await r3.json()) as { url: string }).url;
    expect(url3).toMatch(/^https:\/\/txquince\.com\/pay\/b\/[0-9a-f-]+$/i);
    expect(url3).not.toBe(url1);
    expect(stripeCalls.created).toHaveLength(2);
  });

  it("enforces remaining balance, deposit-first, paid-in-full, and admin auth guards", async () => {
    const unpaidId = await seedBooking({ status: "pending_payment" });
    expect((await POST(req({ bookingId: unpaidId, amountUsd: 500 }))).status).toBe(409);

    const bookingId = await seedBooking({ event_date: "2027-06-20" });
    // Over the $1,500 remaining balance → 400
    expect((await POST(req({ bookingId, amountUsd: 1600, sendEmail: false }))).status).toBe(400);

    // Already paid in full → 409
    await createD1Client(async () => raw)
      .from("booking_payments")
      .insert({ booking_id: bookingId, kind: "balance", amount_cents: 150000, status: "paid" });
    expect((await POST(req({ bookingId, amountUsd: 100, sendEmail: false }))).status).toBe(409);

    auth.email = null;
    expect((await POST(req({ bookingId, amountUsd: 100, sendEmail: false }))).status).toBe(401);
  });
});
