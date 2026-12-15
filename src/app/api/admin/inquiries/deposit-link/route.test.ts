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
vi.mock("@/lib/db", () => ({
  getDb: () => createD1Client(async () => raw),
  releaseExpiredHolds: async () => void (await createD1Client(async () => raw).rpc("release_expired_booking_holds")),
}));
vi.mock("@/lib/site-url", () => ({ getSiteUrl: () => "https://txquince.com" }));
vi.mock("@/lib/stripe", () => ({
  isStripeConfigured: () => true,
  createStripeCheckoutSession: async (input: Record<string, unknown>) => {
    stripeCalls.seq += 1;
    stripeCalls.created.push(input);
    return {
      id: `cs_live_${stripeCalls.seq}`,
      url: `https://checkout.stripe.com/c/pay/cs_live_${stripeCalls.seq}`,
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
  sendDepositLinkEmail: async (booking: unknown, url: string, lang: string) => {
    emails.calls.push({ booking, url, lang });
    return { ok: true };
  },
}));

import { POST } from "./route";

const req = (body: Record<string, unknown>) =>
  new Request("https://txquince.com/api/admin/inquiries/deposit-link", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  raw = sqliteD1();
  auth.email = "owner@example.com";
  stripeCalls.created.length = 0;
  stripeCalls.expired.length = 0;
  stripeCalls.seq = 0;
  emails.calls.length = 0;
});

describe("POST /api/admin/inquiries/deposit-link", () => {
  it("creates a booking + live Stripe Checkout link for ONLY the deposit, emails it, and logs contact", async () => {
    const db = createD1Client(async () => raw);
    const { data: inq } = await db
      .from("inquiries")
      .insert({
        name: "Maria G",
        email: "maria@example.com",
        phone: "2145550199",
        event_date: "2027-05-15",
        services: "both",
        venue: "Oasis Ballroom",
        status: "new",
      })
      .select("id")
      .single();

    const res = await POST(
      req({
        id: inq.id,
        eventDate: "2027-05-15",
        depositUsd: 500,
        totalUsd: 2000,
        packageName: "The Duo",
        lang: "es",
        sendEmail: true,
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; url: string; bookingId: string; depositCents: number; emailed: boolean };
    expect(body).toMatchObject({
      ok: true,
      url: `https://txquince.com/pay/d/${body.bookingId}`,
      depositCents: 50000,
      emailed: true,
    });
    expect(stripeCalls.created).toHaveLength(1);
    expect(stripeCalls.created[0]).toMatchObject({
      amountCents: 50000,
      currency: "usd",
      customerEmail: "maria@example.com",
      locale: "es",
    });
    expect(emails.calls).toHaveLength(1);
    expect((emails.calls[0] as { url: string; lang: string })).toMatchObject({
      url: `https://txquince.com/pay/d/${body.bookingId}`,
      lang: "es",
    });

    const { data: bk } = await db
      .from("bookings")
      .select("status, deposit_amount_cents, stripe_checkout_session_id, metadata")
      .eq("id", body.bookingId)
      .single();
    expect(bk).toMatchObject({
      status: "pending_payment",
      deposit_amount_cents: 50000,
      stripe_checkout_session_id: "cs_live_1",
    });
    expect((bk.metadata as Record<string, unknown>).inquiry_id).toBe(inq.id);
    expect(((bk.metadata as Record<string, unknown>).checkout as { url: string }).url).toBe(
      "https://checkout.stripe.com/c/pay/cs_live_1",
    );

    const { data: act } = await db.from("inquiry_activity").select("kind, note").eq("inquiry_id", inq.id);
    expect(act).toHaveLength(1);
    expect(act[0].kind).toBe("contact");
  });

  it("reuses an active link when date & deposit match, and expires old session when deposit changes", async () => {
    const db = createD1Client(async () => raw);
    const { data: inq } = await db
      .from("inquiries")
      .insert({ name: "Ana P", email: "ana@example.com", event_date: "2027-06-12", status: "new" })
      .select("id")
      .single();

    const first = await POST(
      req({ id: inq.id, eventDate: "2027-06-12", depositUsd: 500, totalUsd: 2000, lang: "en", sendEmail: false }),
    );
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { bookingId: string; url: string };
    expect(firstBody.url).toBe(`https://txquince.com/pay/d/${firstBody.bookingId}`);
    expect(stripeCalls.created).toHaveLength(1);
    expect(emails.calls).toHaveLength(0);

    // Same date & amount → reuses cs_live_1 without creating a second Stripe session.
    const second = await POST(
      req({ id: inq.id, eventDate: "2027-06-12", depositUsd: 500, totalUsd: 2000, lang: "en", sendEmail: false }),
    );
    expect(second.status).toBe(200);
    expect(((await second.json()) as { url: string }).url).toBe(`https://txquince.com/pay/d/${firstBody.bookingId}`);
    expect(stripeCalls.created).toHaveLength(1);

    // Changed deposit to $700 → expires cs_live_1 and opens cs_live_2 behind the same short booking link.
    const third = await POST(
      req({ id: inq.id, eventDate: "2027-06-12", depositUsd: 700, totalUsd: 2800, lang: "en", sendEmail: false }),
    );
    expect(third.status).toBe(200);
    expect(stripeCalls.expired).toEqual(["cs_live_1"]);
    expect(((await third.json()) as { url: string }).url).toBe(`https://txquince.com/pay/d/${firstBody.bookingId}`);
    expect(stripeCalls.created).toHaveLength(2);
    expect(stripeCalls.created[1]).toMatchObject({ amountCents: 70000 });
  });

  it("expires and replaces a legacy open link that was created before address collection was enabled", async () => {
    const db = createD1Client(async () => raw);
    const { data: inq } = await db
      .from("inquiries")
      .insert({ name: "Rosa M", email: "rosa@example.com", event_date: "2027-12-18", status: "new" })
      .select("id")
      .single();

    const expiresAt = new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString();
    const { data: legacy } = await db
      .from("bookings")
      .insert({
        name: "Rosa M",
        email: "rosa@example.com",
        event_date: "2027-12-18",
        package: "photo",
        status: "pending_payment",
        deposit_amount_cents: 40000,
        currency: "usd",
        expires_at: expiresAt,
        stripe_checkout_session_id: "cs_legacy_no_addr",
        metadata: {
          inquiry_id: inq.id,
          checkout: { id: "cs_legacy_no_addr", url: "https://checkout.stripe.com/c/pay/cs_legacy_no_addr", expiresAt },
        },
      })
      .select("id")
      .single();

    const res = await POST(
      req({ id: inq.id, eventDate: "2027-12-18", depositUsd: 400, totalUsd: 1500, lang: "en", sendEmail: false }),
    );
    expect(res.status).toBe(200);
    expect(stripeCalls.expired).toEqual(["cs_legacy_no_addr"]);
    expect(stripeCalls.created).toHaveLength(1);
    expect(((await res.json()) as { url: string }).url).toBe(`https://txquince.com/pay/d/${legacy.id}`);
  });

  it("refuses already-paid inquiries, unsubscribed email sends, and unauthenticated callers", async () => {
    const db = createD1Client(async () => raw);
    const { data: inq } = await db
      .from("inquiries")
      .insert({ name: "Sofia R", email: "sofia@example.com", unsubscribed_at: "2026-12-01T00:00:00Z" })
      .select("id")
      .single();

    const unsub = await POST(req({ id: inq.id, eventDate: "2027-07-10", depositUsd: 500, sendEmail: true }));
    expect(unsub.status).toBe(409);

    // Creating a link without email is allowed for an unsubscribed inquiry.
    const linkOnly = await POST(req({ id: inq.id, eventDate: "2027-07-10", depositUsd: 500, sendEmail: false }));
    expect(linkOnly.status).toBe(200);
    const { bookingId } = (await linkOnly.json()) as { bookingId: string };

    // Once paid, refuses creating another deposit link.
    await db.from("bookings").update({ status: "paid" }).eq("id", bookingId);
    const alreadyPaid = await POST(req({ id: inq.id, eventDate: "2027-07-10", depositUsd: 500, sendEmail: false }));
    expect(alreadyPaid.status).toBe(409);

    auth.email = null;
    const unauth = await POST(req({ id: inq.id, eventDate: "2027-07-10", depositUsd: 500, sendEmail: false }));
    expect(unauth.status).toBe(401);
  });
});
