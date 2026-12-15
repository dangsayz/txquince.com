import { describe, expect, it } from "vitest";
import { buildSignAndBookSms, buildSignAndBookUrl, tierIdFromPackageName } from "./inquiry-book-link";

describe("tierIdFromPackageName", () => {
  it("matches English and Spanish package names back to public tier ids", () => {
    expect(tierIdFromPackageName("The Duo")).toBe("cinema");
    expect(tierIdFromPackageName("El Dúo")).toBe("cinema");
    expect(tierIdFromPackageName("The Trio")).toBe("trio");
    expect(tierIdFromPackageName("The Solo")).toBe("solo");
    expect(tierIdFromPackageName("Just the Moments")).toBe("moments");
    expect(tierIdFromPackageName("Portrait Session")).toBe("study");
    expect(tierIdFromPackageName("Custom unknown")).toBeNull();
    expect(tierIdFromPackageName(null)).toBeNull();
  });
});

describe("buildSignAndBookUrl", () => {
  it("builds EN and ES booking URLs with optional pre-selected package", () => {
    expect(buildSignAndBookUrl({ siteUrl: "https://txquince.com/", lang: "en", tier: "cinema" })).toBe(
      "https://txquince.com/account/book?collection=cinema#intake",
    );
    expect(buildSignAndBookUrl({ siteUrl: "https://txquince.com", lang: "es", tier: "trio" })).toBe(
      "https://txquince.com/es/cuenta/reservar?collection=trio#intake",
    );
    expect(buildSignAndBookUrl({ siteUrl: "https://txquince.com", lang: "en", tier: null })).toBe(
      "https://txquince.com/account/book",
    );
  });
});

describe("buildSignAndBookSms", () => {
  it("includes the booking link and explicitly mentions Afterpay, Klarna, and Affirm in EN and ES", () => {
    const en = buildSignAndBookSms({
      firstName: "Maria",
      eventLabel: "Saturday, May 15, 2027",
      url: "https://txquince.com/account/book?collection=cinema#intake",
      lang: "en",
    });
    expect(en).toContain("https://txquince.com/account/book?collection=cinema#intake");
    expect(en).toContain("Afterpay");
    expect(en).toContain("Klarna");
    expect(en).toContain("Affirm");

    const es = buildSignAndBookSms({
      firstName: "Maria",
      eventLabel: "sábado, 15 de mayo de 2027",
      url: "https://txquince.com/es/cuenta/reservar?collection=cinema#intake",
      lang: "es",
    });
    expect(es).toContain("https://txquince.com/es/cuenta/reservar?collection=cinema#intake");
    expect(es).toContain("Afterpay");
    expect(es).toContain("Klarna");
    expect(es).toContain("Affirm");
  });
});
