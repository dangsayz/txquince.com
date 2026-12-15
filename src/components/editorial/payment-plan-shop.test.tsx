import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PriceBookProvider } from "@/components/PriceBookProvider";
import { DEFAULT_PRICE_BOOK, quoteCommission } from "@/lib/commission";

let mockLang: "en" | "es" = "en";

vi.mock("@/components/txq/state", () => ({
  useSite: () => ({
    lang: mockLang,
    homeHref: (hash: string) => (mockLang === "es" ? `/es${hash}` : `/${hash}`),
  }),
}));

describe("PaymentPlanRibbon + PaymentPlanPopout", () => {
  it("renders the slim 1-line ribbon with live deposit % and BNPL pills", async () => {
    mockLang = "en";
    const { PaymentPlanRibbon } = await import("./PaymentPlanShop");
    const html = renderToStaticMarkup(
      <PriceBookProvider book={DEFAULT_PRICE_BOOK}>
        <PaymentPlanRibbon onOpen={() => {}} />
      </PriceBookProvider>,
    );

    expect(html).toContain('id="payment-plan"');
    expect(html).toContain(`Split your ${DEFAULT_PRICE_BOOK.depositPercent}% deposit in 4 interest-free payments`);
    expect(html).toContain("Afterpay");
    expect(html).toContain("Klarna");
    expect(html).toContain("Affirm");
    expect(html).toContain("Quick pay →");
  });

  it("renders collapsed pill, soft pop-out reminder, and compact checkout with live PriceBook numbers", async () => {
    mockLang = "en";
    const { PaymentPlanPopout } = await import("./PaymentPlanShop");
    const trio = quoteCommission(DEFAULT_PRICE_BOOK, "trio", []);

    const pillHtml = renderToStaticMarkup(
      <PriceBookProvider book={DEFAULT_PRICE_BOOK}>
        <PaymentPlanPopout mode="pill" onModeChange={() => {}} />
      </PriceBookProvider>,
    );
    expect(pillHtml).toContain("Pay in 4 · Klarna · Afterpay");

    const nudgeHtml = renderToStaticMarkup(
      <PriceBookProvider book={DEFAULT_PRICE_BOOK}>
        <PaymentPlanPopout mode="nudge" onModeChange={() => {}} />
      </PriceBookProvider>,
    );
    expect(nudgeHtml).toContain("Want to pay with Klarna or Afterpay today?");
    expect(nudgeHtml).toContain("Quick pay deposit →");

    const checkoutHtml = renderToStaticMarkup(
      <PriceBookProvider book={DEFAULT_PRICE_BOOK}>
        <PaymentPlanPopout mode="checkout" onModeChange={() => {}} />
      </PriceBookProvider>,
    );
    expect(checkoutHtml).toContain(`Pay $${trio.retainerUsd.toLocaleString("en-US")} deposit →`);
    expect(checkoutHtml).toContain(`$${trio.totalUsd.toLocaleString("en-US")}`);
    expect(checkoutHtml).toContain("Klarna, Afterpay or Affirm");
  });

  it("renders Spanish ribbon and soft pop-out copy in ES", async () => {
    mockLang = "es";
    const { PaymentPlanRibbon, PaymentPlanPopout } = await import("./PaymentPlanShop");

    const ribbonHtml = renderToStaticMarkup(
      <PriceBookProvider book={DEFAULT_PRICE_BOOK}>
        <PaymentPlanRibbon onOpen={() => {}} />
      </PriceBookProvider>,
    );
    expect(ribbonHtml).toContain("Pago rápido →");

    const nudgeHtml = renderToStaticMarkup(
      <PriceBookProvider book={DEFAULT_PRICE_BOOK}>
        <PaymentPlanPopout mode="nudge" onModeChange={() => {}} />
      </PriceBookProvider>,
    );
    expect(nudgeHtml).toContain("¿Quieres pagar con Klarna o Afterpay hoy?");
    expect(nudgeHtml).toContain("Pagar depósito →");
  });
});
