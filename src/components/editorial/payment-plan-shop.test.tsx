import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PriceBookProvider } from "@/components/PriceBookProvider";
import { DEFAULT_PRICE_BOOK, quoteCommission } from "@/lib/commission";

let mockLang: "en" | "es" = "en";

vi.mock("@/components/txq/state", () => ({
  useSite: () => ({ lang: mockLang }),
}));

vi.mock("@/components/Tracker", () => ({
  trackEvent: vi.fn(),
}));

describe("PaymentPlanShop e-commerce checkout section", () => {
  it("renders live PriceBook prices, 4-payment BNPL breakdown, and instant checkout CTA in EN", async () => {
    mockLang = "en";
    const { PaymentPlanShop } = await import("./PaymentPlanShop");
    const html = renderToStaticMarkup(
      <PriceBookProvider book={DEFAULT_PRICE_BOOK}>
        <PaymentPlanShop />
      </PriceBookProvider>,
    );

    const trio = quoteCommission(DEFAULT_PRICE_BOOK, "trio", []);
    const quarter = Math.round((trio.retainerUsd / 4) * 100) / 100;
    const quarterStr = quarter.toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: quarter % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });

    expect(html).toContain('id="payment-plan"');
    expect(html).toContain("Lock in her date today. Split the deposit in 4.");
    expect(html).toContain(`$${trio.totalUsd.toLocaleString("en-US")}`);
    expect(html).toContain(`$${trio.retainerUsd.toLocaleString("en-US")}`);
    expect(html).toContain(quarterStr);
    expect(html).toContain("Afterpay");
    expect(html).toContain("Klarna");
    expect(html).toContain("Affirm");
    expect(html).toContain("Apple Pay");
    expect(html).toContain(`Lock in date — Pay $${trio.retainerUsd.toLocaleString("en-US")}`);
  });

  it("renders full Spanish copy and live deposit numbers in ES", async () => {
    mockLang = "es";
    const { PaymentPlanShop } = await import("./PaymentPlanShop");
    const html = renderToStaticMarkup(
      <PriceBookProvider book={DEFAULT_PRICE_BOOK}>
        <PaymentPlanShop />
      </PriceBookProvider>,
    );

    const trio = quoteCommission(DEFAULT_PRICE_BOOK, "trio", []);

    expect(html).toContain("Aparta su fecha hoy. Divide el depósito en 4.");
    expect(html).toContain(`Apartar fecha — Pagar $${trio.retainerUsd.toLocaleString("en-US")}`);
    expect(html).toContain("Afterpay");
    expect(html).toContain("Klarna");
    expect(html).toContain("Affirm");
  });
});
