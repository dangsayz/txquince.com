/** account-db.ts — SERVER-ONLY: the bookings that belong to an account's verified emails. */
import "server-only";
import { getD1 } from "@/lib/d1";
import { releaseExpiredHolds } from "@/lib/db";
import { fromDb } from "@/lib/db/d1-query";
import { isStripeConfigured, retrievePaymentDetails } from "@/lib/stripe";
import { sortAccountBookings, toAccountBooking, type AccountBooking, type AccountPayment } from "@/lib/account";
import { latestPaymentTests, TEST_AMOUNT_CENTS } from "@/lib/payment-test";

export async function getAccountBookings(verifiedEmails: string[]): Promise<AccountBooking[]> {
  const emails = [...new Set(verifiedEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 10);
  const db = await getD1();
  if (!db || emails.length === 0) return [];
  await releaseExpiredHolds();
  const marks = emails.map(() => "?").join(", ");
  const rows = await db
    .prepare(
      `SELECT id, event_date, status, deposit_amount_cents, expires_at, metadata, paid_at, stripe_payment_intent_id
         FROM bookings WHERE lower(email) IN (${marks}) ORDER BY event_date ASC LIMIT 20`,
    )
    .bind(...emails)
    .all<Record<string, unknown>>();
  const bookings = rows.results.map((r) => fromDb("bookings", r));
  if (bookings.length === 0) return [];
  const ids = bookings.map((b) => String(b.id));
  const pays = await db
    .prepare(
      `SELECT booking_id, status, amount_cents, paid_at, stripe_payment_intent_id, method FROM booking_payments
        WHERE kind = 'balance' AND booking_id IN (${ids.map(() => "?").join(", ")})`,
    )
    .bind(...ids)
    .all<{ booking_id: string; status: string; amount_cents: number; paid_at: string | null; stripe_payment_intent_id: string | null; method: string | null }>();
  return sortAccountBookings(
    bookings.map((b) => toAccountBooking(b, pays.results)).filter((b): b is AccountBooking => b !== null),
  );
}

/**
 * Adds Stripe's receipt link and payment method (Afterpay, Klarna, Affirm,
 * card, etc.) to each payment in one parallel pass. A failed lookup just
 * leaves that payment without a link or provider label.
 */
export async function withReceipts(bookings: AccountBooking[]): Promise<AccountBooking[]> {
  if (!isStripeConfigured()) return bookings;
  return Promise.all(
    bookings.map(async (b) => ({
      ...b,
      payments: await Promise.all(
        b.payments.slice(0, 12).map(async (p) => {
          if (!p.paymentIntent) return { ...p, receiptUrl: null };
          const d = await retrievePaymentDetails(p.paymentIntent);
          return { ...p, receiptUrl: d.receiptUrl, provider: d.provider, cardLast4: d.cardLast4 };
        }),
      ),
    })),
  );
}

/** True when this booking id belongs to one of these verified emails. */
export async function ownsBooking(verifiedEmails: string[], bookingId: string): Promise<boolean> {
  return (await getAccountBookings(verifiedEmails)).some((b) => b.id === bookingId);
}

/**
 * The owner's $1 payment tests paid from one of these emails, newest first,
 * with Stripe's receipt. Only the Studio can start a test, so only the owner
 * ever has rows here; families never see this.
 */
export async function getAccountTestPayments(verifiedEmails: string[]): Promise<AccountPayment[]> {
  const mine = new Set(verifiedEmails.map((e) => e.toLowerCase()));
  if (!mine.size) return [];
  const tests = (await latestPaymentTests(10).catch(() => [])).filter((t) => t.receivedAt && t.paymentIntent && mine.has((t.by ?? "").toLowerCase()));
  return Promise.all(
    tests.map(async (t) => {
      const d = isStripeConfigured() && t.paymentIntent ? await retrievePaymentDetails(t.paymentIntent) : null;
      return {
        kind: "test" as const,
        amountCents: TEST_AMOUNT_CENTS,
        paidAt: t.receivedAt,
        paymentIntent: t.paymentIntent,
        method: "stripe",
        provider: d?.provider ?? null,
        cardLast4: d?.cardLast4 ?? null,
        receiptUrl: d?.receiptUrl ?? null,
        refunded: Boolean(t.refundedAt),
      };
    }),
  );
}
