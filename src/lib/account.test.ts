import { describe, expect, it } from "vitest";
import { balanceDueYmd, bnplProvidersUsed, sortAccountBookings, toAccountBooking } from "./account";

const agreement = { lang: "es", title: "x", intro: "x", sections: [], totalUsd: 3000, depositUsd: 750, balanceUsd: 2250, balanceDueDays: 14, signedName: "A", signature: "x", signedAt: "2026-01-01", ip: "x", userAgent: "x", version: "x", payToken: "abcdefghijklmnopqrstuvwx" };
const row = (over: Record<string, unknown> = {}) => ({ id: "b1", event_date: "2027-05-15", status: "paid", deposit_amount_cents: 75000, expires_at: "2099-01-01T00:00:00Z", metadata: { tier: "trio", agreement }, ...over });
const NOW = Date.parse("2026-11-09T00:00:00Z");

describe("toAccountBooking", () => {
  it("booked: deposit + settled balance payments, what's left, due date, pay token", () => {
    const b = toAccountBooking(row(), [
      { booking_id: "b1", status: "paid", amount_cents: 50000 },
      { booking_id: "b1", status: "open", amount_cents: 99999 },
      { booking_id: "other", status: "paid", amount_cents: 99999 },
    ], NOW)!;
    expect(b).toMatchObject({
      state: "booked",
      paidCents: 125000,
      leftCents: 175000,
      balanceDueDays: 14,
      balanceDueDate: "2027-05-01",
      lang: "es",
      tier: "trio",
      payToken: agreement.payToken,
      processing: false,
    });
  });
  it("in review: nothing paid, NO pay token (can't pay before approval)", () => {
    const b = toAccountBooking(row({ status: "requested" }), [], NOW)!;
    expect(b).toMatchObject({ state: "review", paidCents: 0, leftCents: 0, payToken: null });
  });
  it("approved while the hold is live; closed once it lapses (no token)", () => {
    expect(toAccountBooking(row({ status: "pending_payment" }), [], NOW)!.state).toBe("approved");
    const lapsed = toAccountBooking(row({ status: "pending_payment", expires_at: "2026-01-01T00:00:00Z" }), [], NOW)!;
    expect(lapsed).toMatchObject({ state: "closed", payToken: null });
    expect(toAccountBooking(row({ status: "refunded" }), [], NOW)!.state).toBe("closed");
  });
  it("paid direct deposit-link bookings appear on /account with balance & receipt; unpaid empty bookings stay hidden", () => {
    const direct = toAccountBooking(
      row({
        deposit_amount_cents: 40000,
        metadata: {
          flow: "inquiry-deposit",
          package_name: "The Solo",
          total_usd: 1500,
          balance_usd: 1100,
          balance_due_days: 14,
          language: "en",
        },
      }),
      [],
      NOW,
    )!;
    expect(direct).toMatchObject({
      state: "booked",
      hasAgreement: false,
      packageName: "The Solo",
      totalUsd: 1500,
      paidCents: 40000,
      leftCents: 110000,
      balanceDueDate: "2027-05-01",
    });
    expect(toAccountBooking(row({ status: "expired", metadata: {} }), [], NOW)).toBeNull();
  });
  it("processing payment is flagged", () => {
    expect(toAccountBooking(row(), [{ booking_id: "b1", status: "processing", amount_cents: 100 }], NOW)!.processing).toBe(true);
  });
});

describe("balanceDueYmd & bnplProvidersUsed", () => {
  it("computes exact calendar due date (or 2 days before for legacy 48h agreements)", () => {
    expect(balanceDueYmd("2027-05-15", 14)).toBe("2027-05-01");
    expect(balanceDueYmd("2027-05-15", null)).toBe("2027-05-13");
    expect(balanceDueYmd("bad-date", 14)).toBeNull();
  });
  it("extracts unique non-refunded BNPL providers in order", () => {
    expect(
      bnplProvidersUsed([
        { provider: "afterpay" },
        { provider: "card" },
        { provider: "klarna", refunded: true },
        { provider: "afterpay" },
        { provider: "affirm" },
      ]),
    ).toEqual(["afterpay", "affirm"]);
  });
});

describe("sortAccountBookings", () => {
  it("open bookings first by date, closed last", () => {
    const mk = (id: string, state: string, eventDate: string) => ({ ...toAccountBooking(row(), [], NOW)!, id, state, eventDate }) as ReturnType<typeof toAccountBooking> & object;
    const out = sortAccountBookings([mk("c", "closed", "2026-01-01"), mk("b", "booked", "2028-01-01"), mk("a", "review", "2027-01-01")] as never);
    expect(out.map((b) => b.id)).toEqual(["a", "b", "c"]);
  });
});
