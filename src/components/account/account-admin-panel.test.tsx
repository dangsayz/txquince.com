import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PRICE_BOOK } from "@/lib/commission";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/components/plan/HideDock", () => ({ HideDock: () => null }));
vi.mock("@/components/ContactButtons", () => ({ ContactButtons: () => null }));
vi.mock("./SupportForm", () => ({ SupportForm: () => null }));
vi.mock("./AdminSessionSync", () => ({ AdminSessionSync: () => null }));

describe("AccountView Studio admin panel", () => {
  it("never renders Studio admin links for regular families", async () => {
    const { AccountView } = await import("./AccountDashboard");
    const html = renderToStaticMarkup(
      <AccountView
        lang="en"
        displayName="Maria G."
        email="mom@example.com"
        bookings={[]}
        book={DEFAULT_PRICE_BOOK}
      />,
    );
    expect(html).not.toContain("acct-studio");
    expect(html).not.toContain("/api/login/clerk");
    expect(html).not.toContain("Studio admin");
  });

  it("renders the Studio admin panel and quick links in EN and ES when isAdmin is true", async () => {
    const { AccountView } = await import("./AccountDashboard");
    const en = renderToStaticMarkup(
      <AccountView
        lang="en"
        displayName="Dang"
        email="dangzr1@gmail.com"
        bookings={[]}
        book={DEFAULT_PRICE_BOOK}
        isAdmin
      />,
    );
    expect(en).toContain('id="acct-studio"');
    expect(en).toContain("Open Studio admin");
    expect(en).toContain("/api/login/clerk?next=%2Fadmin");
    expect(en).toContain("/api/login/clerk?next=%2Fadmin%2Finquiries");
    expect(en).toContain("/api/login/clerk?next=%2Fadmin%2Fbookings");

    const es = renderToStaticMarkup(
      <AccountView
        lang="es"
        displayName="Dang"
        email="dangzr1@gmail.com"
        bookings={[]}
        book={DEFAULT_PRICE_BOOK}
        isAdmin
      />,
    );
    expect(es).toContain('id="acct-studio"');
    expect(es).toContain("Abrir panel de admin");
    expect(es).toContain("/api/login/clerk?next=%2Fadmin");
  });
});
