/**
 * account.ts — what a signed-in family sees on /account.
 *
 * A booking belongs to an account when the booking's email is one of the
 * account's VERIFIED emails (Clerk verified it: Google, or the emailed code).
 * Nothing else links them, so nobody can see another family's booking.
 *
 * The view model is built from the SIGNED agreement and the stored deposit,
 * never the current price book, the same as /booking/[id].
 */
import { isSignedAgreement } from "@/lib/agreement";
import { balanceCentsFrom, paidCents } from "@/lib/balance";
import type { StripePaymentProvider } from "@/lib/stripe";

export type AccountBookingState = "review" | "approved" | "booked" | "closed";
export type BnplProvider = "afterpay" | "klarna" | "affirm";

export const BNPL_INFO: Record<BnplProvider, { name: string; helpUrl: string }> = {
  afterpay: { name: "Afterpay", helpUrl: "https://help.afterpay.com" },
  klarna: { name: "Klarna", helpUrl: "https://www.klarna.com/us/customer-service/" },
  affirm: { name: "Affirm", helpUrl: "https://helpcenter.affirm.com" },
};

export function isBnplProvider(v: string | null | undefined): v is BnplProvider {
  return v === "afterpay" || v === "klarna" || v === "affirm";
}

/** Unique BNPL providers used on non-refunded payments, preserving order. */
export function bnplProvidersUsed(payments: Pick<AccountPayment, "provider" | "refunded">[]): BnplProvider[] {
  const out: BnplProvider[] = [];
  for (const p of payments) {
    if (p.refunded) continue;
    if (isBnplProvider(p.provider) && !out.includes(p.provider)) out.push(p.provider);
  }
  return out;
}

/** Exact YYYY-MM-DD date when the remaining balance is due (event date minus signed days, or 2 days for legacy 48h agreements). */
export function balanceDueYmd(eventDate: string, balanceDueDays?: number | null): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return null;
  const days = typeof balanceDueDays === "number" && Number.isFinite(balanceDueDays) && balanceDueDays >= 0 ? balanceDueDays : 2;
  const ms = Date.parse(`${eventDate}T12:00:00Z`);
  if (Number.isNaN(ms)) return null;
  return new Date(ms - days * 86_400_000).toISOString().slice(0, 10);
}

export type AccountBooking = {
  id: string;
  state: AccountBookingState;
  eventDate: string;
  tier: string | null;
  /** Human-readable package label fallback when tier is absent (e.g. direct deposit links). */
  packageName?: string | null;
  /** False for direct deposit-link bookings without a signed contract PDF. */
  hasAgreement?: boolean;
  lang: "en" | "es";
  /** Null when a deposit-only link was sent without a package total on record yet. */
  totalUsd: number | null;
  depositCents: number;
  /** Deposit + balance payments received (0 until the deposit is in). */
  paidCents: number;
  /** Balance still to pay after the deposit (0 until booked). */
  leftCents: number;
  /** Signed balance-due days before the event (null on legacy 48h agreements). */
  balanceDueDays: number | null;
  /** Exact calendar date (YYYY-MM-DD) the remaining balance is due. */
  balanceDueDate: string | null;
  processing: boolean;
  /** Key for the pay buttons and the private booking page; null until approved. */
  payToken: string | null;
  /** Money received, oldest first (deposit, then balance payments). */
  payments: AccountPayment[];
};

export type AccountPayment = {
  /** "test" = the owner's $1 payment test from the Studio; never a booking. */
  kind: "deposit" | "balance" | "test";
  amountCents: number;
  paidAt: string | null;
  /** Stripe payment id, kept server-side to look up the receipt. Never rendered. */
  paymentIntent: string | null;
  /** "cash" | "zelle" | "check" | "other" when the studio recorded it by hand; otherwise "stripe". */
  method: string;
  /** Exact Stripe payment method (afterpay, klarna, affirm, card, bank, link), filled in by account-db. */
  provider?: StripePaymentProvider | null;
  /** Last 4 digits when paid by card, filled in by account-db. */
  cardLast4?: string | null;
  /** Stripe's receipt page, filled in by account-db when available. */
  receiptUrl?: string | null;
  /** The money went back (only tracked for tests today). */
  refunded?: boolean;
};

type Row = Record<string, unknown>;
type PaymentRow = { booking_id: string; status: string; amount_cents: number; paid_at?: string | null; stripe_payment_intent_id?: string | null; method?: string | null };

export function toAccountBooking(row: Row, payments: PaymentRow[], now = Date.now()): AccountBooking | null {
  const meta = (row.metadata ?? {}) as Row;
  const agreement = meta.agreement;
  const hasAgreement = isSignedAgreement(agreement);
  const status = String(row.status);
  const live = status === "pending_payment" && new Date(String(row.expires_at)).getTime() > now;
  const isPaid = status === "paid" || status === "payment_review";
  const isDirectDeposit = !hasAgreement && (isPaid || (live && meta.flow === "inquiry-deposit"));

  if (!hasAgreement && !isDirectDeposit) return null;

  const state: AccountBookingState =
    isPaid ? "booked" : live ? "approved" : status === "requested" ? "review" : "closed";

  const mine = payments.filter((p) => p.booking_id === row.id);
  const deposit = Number(row.deposit_amount_cents) || 0;
  const balancePaid = paidCents(mine);
  const eventDate = String(row.event_date);

  let totalUsd: number | null;
  let balance: number;
  let dueDays: number | null;
  let lang: "en" | "es";
  let payToken: string | null;

  if (hasAgreement) {
    totalUsd = agreement.totalUsd;
    balance = balanceCentsFrom(agreement.balanceUsd) ?? 0;
    dueDays = typeof agreement.balanceDueDays === "number" ? agreement.balanceDueDays : null;
    lang = agreement.lang === "es" ? "es" : "en";
    payToken = state === "approved" || state === "booked" ? agreement.payToken ?? null : null;
  } else {
    const rawTotal = typeof meta.total_usd === "number" && Number.isFinite(meta.total_usd) && meta.total_usd > 0 ? meta.total_usd : null;
    totalUsd = rawTotal;
    const rawBal = typeof meta.balance_usd === "number" && Number.isFinite(meta.balance_usd) && meta.balance_usd >= 0 ? meta.balance_usd : null;
    balance =
      rawBal !== null
        ? Math.round(rawBal * 100)
        : rawTotal !== null
          ? Math.max(0, Math.round(rawTotal * 100) - deposit)
          : 0;
    dueDays = typeof meta.balance_due_days === "number" && Number.isFinite(meta.balance_due_days) ? meta.balance_due_days : null;
    lang = meta.language === "es" ? "es" : "en";
    payToken =
      (state === "approved" || state === "booked") && typeof meta.pay_token === "string"
        ? meta.pay_token
        : null;
  }

  return {
    id: String(row.id),
    state,
    eventDate,
    tier: typeof meta.tier === "string" ? meta.tier : null,
    packageName: typeof meta.package_name === "string" && meta.package_name.trim() ? meta.package_name.trim() : null,
    hasAgreement,
    lang,
    totalUsd,
    depositCents: deposit,
    paidCents: state === "booked" ? deposit + balancePaid : 0,
    leftCents: state === "booked" && totalUsd !== null ? Math.max(0, balance - balancePaid) : 0,
    balanceDueDays: dueDays,
    balanceDueDate: totalUsd !== null ? balanceDueYmd(eventDate, dueDays) : null,
    processing: mine.some((p) => p.status === "processing"),
    payToken,
    payments:
      state === "booked"
        ? [
            { kind: "deposit" as const, amountCents: deposit, paidAt: row.paid_at ? String(row.paid_at) : null, paymentIntent: row.stripe_payment_intent_id ? String(row.stripe_payment_intent_id) : null, method: "stripe" },
            ...mine
              .filter((p) => p.status === "paid")
              .map((p) => ({ kind: "balance" as const, amountCents: p.amount_cents, paidAt: p.paid_at ?? null, paymentIntent: p.stripe_payment_intent_id ?? null, method: p.method ?? "stripe" }))
              .sort((a, b) => String(a.paidAt).localeCompare(String(b.paidAt))),
          ]
        : [],
  };
}

/** Newest event first among open ones; closed ones last. */
export function sortAccountBookings(list: AccountBooking[]): AccountBooking[] {
  const rank = (b: AccountBooking) => (b.state === "closed" ? 1 : 0);
  return [...list].sort((a, b) => rank(a) - rank(b) || a.eventDate.localeCompare(b.eventDate));
}
