import type { Metadata } from "next";
import { ConfirmationPage } from "@/components/ConfirmationPage";
import {
  retrievePaymentDetails,
  retrieveStripeCheckoutSession,
  isStripeConfigured,
} from "@/lib/stripe";
import { BNPL_INFO, isBnplProvider, type BnplProvider } from "@/lib/account";
import { formatEventDate, formatMoney } from "@/lib/booking";
import { reservationConfirmation } from "@/lib/reservation-confirmation";

export const metadata: Metadata = {
  title: "Reservation Status",
  description: "Check the status of your TX Quince date request and deposit.",
  alternates: { canonical: "/reserve/success" },
  robots: { index: false, follow: false },
};

export default async function ReserveSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ session_id?: string }>;
}) {
  const { session_id } = await searchParams;

  // Optimistic read straight from Stripe so the page is right even before the
  // webhook lands. The webhook is the source of truth for the DB + emails.
  let eventDate: string | null = null;
  let depositLabel: string | null = null;
  let paid = false;
  let checkoutFound = false;
  let isBalance = false;
  let bnplProvider: BnplProvider | null = null;
  let receiptUrl: string | null = null;

  if (session_id && isStripeConfigured()) {
    try {
      const session = await retrieveStripeCheckoutSession(session_id);
      checkoutFound = true;
      paid = session.payment_status === "paid";
      isBalance = session.metadata?.flow === "balance";
      if (session.amount_total != null) {
        depositLabel = formatMoney(session.amount_total, session.currency ?? "usd");
      }
      const rawDate = session.metadata?.event_date;
      if (rawDate) eventDate = formatEventDate(rawDate);
      if (paid && session.payment_intent) {
        const details = await retrievePaymentDetails(session.payment_intent);
        receiptUrl = details.receiptUrl;
        if (isBnplProvider(details.provider)) bnplProvider = details.provider;
      }
    } catch {
      // Fall back to the generic confirmation below.
    }
  }

  const confirmation =
    isBalance && paid
      ? {
          eyebrow: "Payment received",
          title: "Thank you — payment received.",
          message: `We received your ${depositLabel ?? "balance"} payment${eventDate ? ` for ${eventDate}` : ""}. A receipt has been emailed to you, and your remaining balance has been updated.`,
        }
      : reservationConfirmation({ paid, checkoutFound, eventDate, depositLabel });
  const bnpl = bnplProvider ? BNPL_INFO[bnplProvider] : null;

  return (
    <ConfirmationPage
      eyebrow={confirmation.eyebrow}
      title={confirmation.title}
      primaryLabel="See the galleries"
      homeLabel="Back home"
      homeHref="/"
      contactLabel="Questions about your reservation? Write us at"
    >
      <p>{confirmation.message}</p>
      {bnpl ? (
        <p style={{ marginTop: 16 }}>
          <strong>Paid with {bnpl.name}:</strong> TX Quince received your full payment{isBalance ? "" : " and your date is locked in"}. Your split payments, installment due dates, and any billing questions are managed directly by {bnpl.name} (not TX Quince) —{" "}
          <a href={bnpl.helpUrl} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline", textUnderlineOffset: 4 }}>
            {bnpl.name} support ↗
          </a>
          .
        </p>
      ) : null}
      {paid ? (
        <p style={{ marginTop: 12 }}>
          <a href="/account" style={{ textDecoration: "underline", textUnderlineOffset: 4, fontWeight: 500 }}>
            View your dashboard, receipts &amp; remaining balance →
          </a>
        </p>
      ) : null}
      {receiptUrl ? (
        <p style={{ marginTop: 10 }}>
          <a href={receiptUrl} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline", textUnderlineOffset: 4 }}>
            View your Stripe receipt ↗
          </a>
        </p>
      ) : null}
    </ConfirmationPage>
  );
}
