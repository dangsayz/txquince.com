/**
 * inquiry-book-link.ts — pure helpers for turning an inquiry into a pre-filled
 * "Sign & book" link (/account/book or /es/cuenta/reservar) that unlocks the
 * full agreement + deposit checkout (Card, Afterpay, Klarna, Affirm) flow.
 */
import { PUBLIC_TIER_IDS, TIER_NAME_EN, type PublicTierId } from "@/lib/commission";

export type BookLinkLang = "en" | "es";

const TIER_NAME_ALIASES: Record<string, PublicTierId> = {
  "portrait session": "study",
  "sesión de retratos": "study",
  "sesion de retratos": "study",
  "just the moments": "moments",
  "solo los momentos": "moments",
  "the solo": "solo",
  "el solo": "solo",
  "the duo": "cinema",
  "el dúo": "cinema",
  "el duo": "cinema",
  "the trio": "trio",
  "el trío": "trio",
  "el trio": "trio",
};

/** Best-effort match from a picked inquiry's package name back to a bookable tier id. */
export function tierIdFromPackageName(packageName: string | null | undefined): PublicTierId | null {
  const clean = (packageName ?? "").trim().toLowerCase();
  if (!clean) return null;
  if ((PUBLIC_TIER_IDS as readonly string[]).includes(clean)) return clean as PublicTierId;
  if (clean in TIER_NAME_ALIASES) return TIER_NAME_ALIASES[clean];
  for (const [alias, id] of Object.entries(TIER_NAME_ALIASES)) {
    if (clean.includes(alias)) return id;
  }
  return null;
}

export const BOOK_LINK_TIER_OPTIONS: { id: PublicTierId; label: string }[] = PUBLIC_TIER_IDS.map((id) => ({
  id,
  label: TIER_NAME_EN[id],
}));

/** Builds the absolute sign-and-book URL for a family (preserving language and chosen package). */
export function buildSignAndBookUrl({
  siteUrl,
  lang,
  tier,
}: {
  siteUrl: string;
  lang: BookLinkLang;
  tier?: PublicTierId | null;
}): string {
  const base = siteUrl.replace(/\/+$/, "");
  const path = lang === "es" ? "/es/cuenta/reservar" : "/account/book";
  return tier ? `${base}${path}?collection=${encodeURIComponent(tier)}#intake` : `${base}${path}`;
}

/** Pre-written SMS / WhatsApp message with the sign-and-book link and BNPL (Afterpay / Klarna / Affirm) mention. */
export function buildSignAndBookSms({
  firstName,
  eventLabel,
  url,
  lang,
}: {
  firstName: string;
  eventLabel?: string | null;
  url: string;
  lang: BookLinkLang;
}): string {
  const who = firstName.trim() || (lang === "es" ? "hola" : "there");
  if (lang === "es") {
    return `Hola ${who}, soy Dang de TX Quince. Aquí tienes tu enlace privado para elegir tu paquete, firmar tu contrato y apartar tu fecha${eventLabel ? ` (${eventLabel})` : ""}: ${url} — Hoy no se cobra nada; al aprobarlo pagas solo tu depósito con tarjeta o en pagos con Afterpay, Klarna o Affirm si calificas.`;
  }
  return `Hi ${who}, it's Dang from TX Quince! Here's your private link to sign your agreement and lock in your date${eventLabel ? ` (${eventLabel})` : ""}: ${url} — Nothing is charged today; once I approve it, you'll pay just your deposit by card or split it with Afterpay, Klarna, or Affirm if you qualify.`;
}
