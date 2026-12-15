import { beforeEach, describe, expect, it, vi } from "vitest";
import { createD1Client } from "@/lib/db/d1-query";
import { sqliteD1 } from "@/lib/db/sqlite-d1.test-helper";

let raw: ReturnType<typeof sqliteD1>;

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  isDbConfigured: () => true,
  getDb: () => createD1Client(async () => raw),
}));

import { balancePayUrl, depositPayUrl, inquiryPayUrl, isValidStripeCheckoutUrl, resolvePayLink } from "./pay-link";

beforeEach(() => {
  raw = sqliteD1();
});

describe("pay-link helpers", () => {
  it("builds short branded deposit, balance, and inquiry URLs", () => {
    expect(depositPayUrl("https://txquince.com/", "11111111-1111-1111-1111-111111111111")).toBe(
      "https://txquince.com/pay/d/11111111-1111-1111-1111-111111111111",
    );
    expect(balancePayUrl("https://txquince.com", "22222222-2222-2222-2222-222222222222")).toBe(
      "https://txquince.com/pay/b/22222222-2222-2222-2222-222222222222",
    );
    expect(inquiryPayUrl("https://txquince.com", "33333333-3333-3333-3333-333333333333")).toBe(
      "https://txquince.com/pay/i/33333333-3333-3333-3333-333333333333",
    );
  });

  it("allows only genuine https://checkout.stripe.com/ redirect targets", () => {
    expect(isValidStripeCheckoutUrl("https://checkout.stripe.com/c/pay/cs_live_123")).toBe(true);
    expect(isValidStripeCheckoutUrl("https://evil.example/checkout.stripe.com")).toBe(false);
    expect(isValidStripeCheckoutUrl("javascript:alert(1)")).toBe(false);
    expect(isValidStripeCheckoutUrl(null)).toBe(false);
  });
});

describe("resolvePayLink", () => {
  it("redirects active deposit links, reports paid/expired cleanly, and rejects non-Stripe URLs", async () => {
    const db = createD1Client(async () => raw);
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    const { data: active } = await db
      .from("bookings")
      .insert({
        name: "Ana",
        email: "ana@example.com",
        event_date: "2027-06-12",
        package: "photo",
        status: "pending_payment",
        deposit_amount_cents: 40000,
        currency: "usd",
        expires_at: future,
        metadata: {
          language: "es",
          checkout: { id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1", expiresAt: future },
        },
      })
      .select("id")
      .single();

    expect(await resolvePayLink("d", active.id)).toEqual({
      action: "redirect",
      url: "https://checkout.stripe.com/c/pay/cs_1",
    });

    await db.from("bookings").update({ status: "paid" }).eq("id", active.id);
    expect(await resolvePayLink("d", active.id)).toEqual({ action: "paid", lang: "es", kind: "d" });

    const { data: expired } = await db
      .from("bookings")
      .insert({
        name: "Luz",
        email: "luz@example.com",
        event_date: "2027-07-12",
        package: "photo",
        status: "pending_payment",
        deposit_amount_cents: 40000,
        currency: "usd",
        expires_at: past,
        metadata: {
          language: "en",
          checkout: { id: "cs_old", url: "https://checkout.stripe.com/c/pay/cs_old", expiresAt: past },
        },
      })
      .select("id")
      .single();
    expect(await resolvePayLink("d", expired.id)).toEqual({ action: "expired", lang: "en", kind: "d" });

    const { data: tampered } = await db
      .from("bookings")
      .insert({
        name: "Evil",
        email: "evil@example.com",
        event_date: "2027-08-12",
        package: "photo",
        status: "pending_payment",
        deposit_amount_cents: 40000,
        currency: "usd",
        expires_at: future,
        metadata: {
          checkout: { id: "cs_bad", url: "https://evil.example/phish", expiresAt: future },
        },
      })
      .select("id")
      .single();
    expect(await resolvePayLink("d", tampered.id)).toEqual({ action: "expired", lang: "en", kind: "d" });

    expect(await resolvePayLink("d", "not-a-uuid")).toEqual({ action: "not_found" });
    expect(await resolvePayLink("x", active.id)).toEqual({ action: "not_found" });
  });

  it("redirects active balance links and reports paid/expired cleanly", async () => {
    const db = createD1Client(async () => raw);
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const { data: bk } = await db
      .from("bookings")
      .insert({
        name: "Sofia",
        email: "sofia@example.com",
        event_date: "2027-09-12",
        package: "both",
        status: "paid",
        deposit_amount_cents: 50000,
        currency: "usd",
        expires_at: future,
        metadata: { language: "es" },
      })
      .select("id")
      .single();
    const { data: pay } = await db
      .from("booking_payments")
      .insert({
        booking_id: bk.id,
        kind: "balance",
        amount_cents: 100000,
        currency: "usd",
        status: "open",
        checkout_url: "https://checkout.stripe.com/c/pay/cs_bal_1",
        checkout_expires_at: future,
      })
      .select("id")
      .single();

    expect(await resolvePayLink("b", pay.id)).toEqual({
      action: "redirect",
      url: "https://checkout.stripe.com/c/pay/cs_bal_1",
    });

    await db.from("booking_payments").update({ status: "paid" }).eq("id", pay.id);
    expect(await resolvePayLink("b", pay.id)).toEqual({ action: "paid", lang: "es", kind: "b" });

    await db.from("booking_payments").update({ status: "expired" }).eq("id", pay.id);
    expect(await resolvePayLink("b", pay.id)).toEqual({ action: "expired", lang: "es", kind: "b" });
  });
});
