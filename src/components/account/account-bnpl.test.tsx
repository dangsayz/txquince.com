import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PRICE_BOOK } from "@/lib/commission";
import type { AccountBooking } from "@/lib/account";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/components/plan/HideDock", () => ({ HideDock: () => null }));
vi.mock("@/components/ContactButtons", () => ({ ContactButtons: () => null }));
vi.mock("./SupportForm", () => ({ SupportForm: () => null }));
vi.mock("./AdminSessionSync", () => ({ AdminSessionSync: () => null }));

const makeBooking = (over: Partial<AccountBooking> = {}): AccountBooking => ({
  id: "11111111-1111-1111-1111-111111111111",
  state: "booked",
  eventDate: "2027-05-15",
  tier: "cinema",
  lang: "en",
  totalUsd: 2000,
  depositCents: 50000,
  paidCents: 50000,
  leftCents: 150000,
  balanceDueDays: 14,
  balanceDueDate: "2027-05-01",
  processing: false,
  payToken: "abcdefghijklmnopqrstuvwx",
  payments: [
    {
      kind: "deposit",
      amountCents: 50000,
      paidAt: "2026-12-14T20:00:00Z",
      paymentIntent: "pi_afterpay_1",
      method: "stripe",
      provider: "afterpay",
      cardLast4: null,
      receiptUrl: "https://pay.stripe.com/receipts/pi_afterpay_1",
    },
  ],
  ...over,
});

describe("AccountView BNPL & remaining balance documentation", () => {
  it("shows Paid with Afterpay, remaining balance + due date, and Afterpay support notice in EN", async () => {
    const { AccountView } = await import("./AccountDashboard");
    const html = renderToStaticMarkup(
      <AccountView
        lang="en"
        displayName="Maria G."
        email="mom@example.com"
        bookings={[makeBooking()]}
        book={DEFAULT_PRICE_BOOK}
      />,
    );
    expect(html).toContain("Paid to TX Quince");
    expect(html).toContain("Left to pay TX Quince");
    expect(html).toContain("Remaining balance due by");
    expect(html).toContain("May 1, 2027");
    expect(html).toContain("Paid with Afterpay");
    expect(html).toContain("managed directly by Afterpay, not TX Quince");
    expect(html).toContain("https://help.afterpay.com");
    expect(html).toContain("https://pay.stripe.com/receipts/pi_afterpay_1");
    expect(html).toContain("I paid with Klarna, Afterpay or Affirm");
  });

  it("renders Spanish BNPL notice and Klarna support link when paid with Klarna", async () => {
    const { AccountView } = await import("./AccountDashboard");
    const html = renderToStaticMarkup(
      <AccountView
        lang="es"
        displayName="Maria G."
        email="mom@example.com"
        bookings={[
          makeBooking({
            lang: "es",
            payments: [
              {
                kind: "deposit",
                amountCents: 50000,
                paidAt: "2026-12-14T20:00:00Z",
                paymentIntent: "pi_klarna_1",
                method: "stripe",
                provider: "klarna",
                cardLast4: null,
                receiptUrl: "https://pay.stripe.com/receipts/pi_klarna_1",
              },
            ],
          }),
        ]}
        book={DEFAULT_PRICE_BOOK}
      />,
    );
    expect(html).toContain("Pagado con Klarna");
    expect(html).toContain("no TX Quince");
    expect(html).toContain("https://www.klarna.com/us/customer-service/");
    expect(html).toContain("Fecha límite del saldo");
  });

  it("hides the BNPL callout box when the client paid by card, while showing card last4", async () => {
    const { AccountView } = await import("./AccountDashboard");
    const html = renderToStaticMarkup(
      <AccountView
        lang="en"
        displayName="Maria G."
        email="mom@example.com"
        bookings={[
          makeBooking({
            payments: [
              {
                kind: "deposit",
                amountCents: 50000,
                paidAt: "2026-12-14T20:00:00Z",
                paymentIntent: "pi_card_1",
                method: "stripe",
                provider: "card",
                cardLast4: "4242",
                receiptUrl: "https://pay.stripe.com/receipts/pi_card_1",
              },
            ],
          }),
        ]}
        book={DEFAULT_PRICE_BOOK}
      />,
    );
    expect(html).toContain("Paid by card •••• 4242");
    expect(html).not.toContain('class="acct-bnpl"');
  });

  it("renders a paid $400 direct deposit-link client (no signed agreement) with receipt, Afterpay notice, remaining balance, and balance pay CTA", async () => {
    const { AccountView } = await import("./AccountDashboard");
    const html = renderToStaticMarkup(
      <AccountView
        lang="en"
        displayName="Client Mom"
        email="client@example.com"
        bookings={[
          makeBooking({
            tier: null,
            packageName: "The Solo",
            hasAgreement: false,
            payToken: null,
            totalUsd: 1500,
            depositCents: 40000,
            paidCents: 40000,
            leftCents: 110000,
            payments: [
              {
                kind: "deposit",
                amountCents: 40000,
                paidAt: "2026-12-15T05:30:00Z",
                paymentIntent: "pi_400_afterpay",
                method: "stripe",
                provider: "afterpay",
                cardLast4: null,
                receiptUrl: "https://pay.stripe.com/receipts/pi_400_afterpay",
              },
            ],
          }),
        ]}
        book={DEFAULT_PRICE_BOOK}
      />,
    );
    expect(html).toContain("The Solo");
    expect(html).toContain("$1,500");
    expect(html).toContain("$400");
    expect(html).toContain("$1,100");
    expect(html).toContain("Paid with Afterpay");
    expect(html).toContain("https://pay.stripe.com/receipts/pi_400_afterpay");
    expect(html).toContain("Pay $1,100 now");
    expect(html).not.toContain("See your signed agreement");
    expect(html).not.toContain("/api/account/contract");
  });
});
