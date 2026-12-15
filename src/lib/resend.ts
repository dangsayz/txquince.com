/**
 * resend.ts — TWO transactional emails on a successful inquiry (server-only).
 *   #1 → operator: every field + a "reply within 24h" reminder (structured).
 *   #2 → inquirer: branded, warm auto-acknowledgment. Scarcity-aware: it does
 *        NOT promise the date is open — it promises a personal reply. Bilingual P.S.
 *
 * DELIVERABILITY (LAW — silently fails without this): Resend needs a VERIFIED
 * SENDING DOMAIN (SPF/DKIM) to send from hello@txquince.com. Until then, set
 * RESEND_FROM to "onboarding@resend.dev" for local testing only. See README.
 *
 * Clients are created lazily; missing env never crashes the build.
 */
import "server-only";
import { Resend } from "resend";
import { site } from "@/content/site";
import { getSiteUrl } from "@/lib/site-url";
import { escapeHtml } from "@/lib/html-escape";
import type { InquiryInput } from "@/lib/inquiry";
import {
  type BookingRecord,
  formatEventDate,
  formatMoney,
  packageLabel,
} from "@/lib/booking";
import { collectionLabel } from "@/content/packages";
import { TIER_NAME_EN, usd, type TierId } from "@/lib/commission";
import { getPriceBook } from "@/lib/pricing";
import { tierName } from "@/lib/price-text";
import { isSignedAgreement, signedBalanceDue } from "@/lib/agreement";
import {
  type EmailCopy,
  type LeadLang,
  type LeadLangChoice,
  bothSubject,
  copyToText,
  followupCopy,
  isFollowupStep,
  leadLangFrom,
  recoveryCopy,
} from "@/lib/lead-email-copy";

/**
 * When the rest is due ("14 days"). A signed booking keeps the terms in its
 * agreement; anything else reads the live price book.
 */
async function balanceDue(booking: Pick<BookingRecord, "metadata"> | null, lang: "en" | "es"): Promise<string> {
  const agreement = booking?.metadata?.agreement;
  if (isSignedAgreement(agreement)) return signedBalanceDue(agreement, lang);
  const d = (await getPriceBook()).balanceDueDays;
  return lang === "es" ? `${d} ${d === 1 ? "día" : "días"}` : `${d} ${d === 1 ? "day" : "days"}`;
}

/** Package for homepage bookings (stored in metadata); legacy collection otherwise. */
async function tierLabel(booking: BookingRecord): Promise<string> {
  const tier = booking.metadata?.tier;
  if (typeof tier === "string" && tier in TIER_NAME_EN) return tierName(await getPriceBook(), tier as TierId);
  return collectionLabel(booking.collection);
}

/** Hours on the day, when the booking carries them (homepage bookings). */
function hoursLabel(booking: BookingRecord): string {
  const hours = booking.metadata?.hours;
  return typeof hours === "number" && Number.isFinite(hours) ? `${hours} hours` : "—";
}

let cached: Resend | null = null;

function getResend(): Resend | null {
  if (cached) return cached;
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  cached = new Resend(key);
  return cached;
}

export function isResendConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

const FROM = process.env.RESEND_FROM ?? `${site.brand} <hello@${site.domain}>`;
const WINE = "#8a6f43";
const CREAM = "#faf7f2";
const INK = "#1a1a1a";

// Escapes quotes too: values land in href="tel:…"/"mailto:…" attributes.
const esc = escapeHtml;

function field(label: string, value?: string): string {
  return `${label}: ${value && value.trim() ? value.trim() : "—"}`;
}

/** Email #1 → operator. Structured, everything visible, reply reminder. */
export async function sendOperatorEmail(
  data: InquiryInput,
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  const to = process.env.OPERATOR_NOTIFY_EMAIL;
  if (!resend) return { ok: false, error: "resend-not-configured" };
  if (!to) return { ok: false, error: "operator-email-not-set" };

  const lines = [
    "NEW INQUIRY — reply within 24 hours.",
    "",
    field("Name", data.name),
    field("Email", data.email),
    field("Phone", data.phone),
    field("Event date", data.event_date),
    field("Venue / city", data.venue),
    field("Services", data.services),
    field("Budget range", data.budget_range),
    field("How they heard", data.referral),
    "",
    "Message:",
    data.message?.trim() ? data.message.trim() : "—",
  ].join("\n");

  const html = `
  <div style="font-family:ui-sans-serif,system-ui,Arial,sans-serif;color:${INK};max-width:560px">
    <p style="font-weight:600;color:${WINE};margin:0 0 4px">New inquiry — reply within 24 hours.</p>
    <table style="border-collapse:collapse;width:100%;font-size:14px">
      ${[
        ["Name", data.name],
        ["Email", `<a href="mailto:${esc(data.email)}">${esc(data.email)}</a>`],
        ["Phone", data.phone ? `<a href="tel:${esc(data.phone)}">${esc(data.phone)}</a>` : "—"],
        ["Event date", data.event_date || "—"],
        ["Venue / city", data.venue || "—"],
        ["Services", data.services],
        ["Budget range", data.budget_range],
        ["How they heard", data.referral || "—"],
      ]
        .map(
          ([k, v]) =>
            `<tr><td style="padding:6px 12px 6px 0;color:#8a837b;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:6px 0">${v}</td></tr>`,
        )
        .join("")}
    </table>
    <p style="font-size:14px;color:#8a837b;margin:16px 0 4px">Message</p>
    <p style="font-size:14px;white-space:pre-wrap;margin:0">${data.message?.trim() ? esc(data.message.trim()) : "—"}</p>
  </div>`;

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to,
      replyTo: data.email,
      subject: `New quince inquiry — ${data.name} (${data.budget_range})`,
      text: lines,
      html,
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** Email #2 → inquirer. Branded acknowledgment. Does NOT promise availability. */
export type InstantInquiryPay = {
  url: string;
  depositUsd: number;
  eventDate: string;
  packageName?: string | null;
};

export async function sendInquirerEmail(
  data: InquiryInput,
  opts: { instantPay?: InstantInquiryPay | null } = {},
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  if (!resend) return { ok: false, error: "resend-not-configured" };

  const pay = opts.instantPay ?? null;
  const depFmt = pay ? `$${pay.depositUsd.toLocaleString("en-US")}` : null;
  const dateFmt = pay ? formatEventDate(pay.eventDate) : null;
  const subject = pay
    ? `Good news — ${dateFmt} is open · ${site.brand}`
    : `Thank you — I'll personally reach out within 24 hours · ${site.brand}`;

  const text = [
    `Hi ${data.name.split(" ")[0]},`,
    "",
    "Thank you for reaching out about your daughter's quinceañera.",
    "",
    ...(pay
      ? [
          `Good news — ${dateFmt} is currently open${pay.packageName ? ` for ${pay.packageName}` : ""}!`,
          `If you'd like to lock in your date right now without waiting, you can pay your ${depFmt} deposit securely here:`,
          pay.url,
          "At checkout you can use Apple Pay, card, or split it into 4 interest-free payments with Afterpay, Klarna, or Affirm. Your Stripe receipt and balance dashboard open immediately.",
          "",
          "Have questions first? Just reply to this email — I'll also reach out personally within 24 hours.",
        ]
      : [
          "I'll personally reply within 24 hours to confirm whether your date is open. I take a limited number of celebrations each season, so if your date is already reserved I'll let you know honestly and add you to the cancellation waitlist.",
        ]),
    "",
    "Talk soon,",
    site.brand,
    `${site.url}`,
    "",
    "— — —",
    pay
      ? `P.D. (Español): ¡Buenas noticias! Tu fecha (${pay.eventDate}) está disponible. Si deseas apartarla hoy mismo con tu depósito de ${depFmt} (Apple Pay, tarjeta, Afterpay, Klarna o Affirm), usa este enlace seguro: ${pay.url}`
      : "P.D. (Español): Gracias por escribir. Te responderé personalmente dentro de 24 horas para confirmar si tu fecha está disponible.",
  ].join("\n");

  const payHtml = pay
    ? `
        <div style="margin:20px 0;padding:18px 20px;background:#faf7f2;border:1px solid #e6ddd1;border-radius:6px">
          <p style="margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:0.12em;color:${WINE}">Date currently open</p>
          <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:${INK}">
            <strong>${esc(dateFmt ?? pay.eventDate)}</strong> is available${pay.packageName ? ` for <strong>${esc(pay.packageName)}</strong>` : ""}. Want to lock it in right now?
          </p>
          <p style="margin:0 0 12px">
            <a href="${pay.url}" style="display:inline-block;padding:12px 22px;background:${INK};color:#ffffff;text-decoration:none;border-radius:999px;font-size:14px;font-weight:500">Lock in date — Pay ${esc(depFmt ?? "")} deposit →</a>
          </p>
          <p style="margin:0;font-size:13px;line-height:1.5;color:#787169">
            Apple Pay, card, or 4 interest-free payments with <strong>Afterpay, Klarna, or Affirm</strong>. Instant Stripe receipt &amp; balance dashboard included.
          </p>
        </div>`
    : "";

  const html = `
  <div style="background:${CREAM};padding:32px 0;font-family:ui-sans-serif,system-ui,Arial,sans-serif">
    <div style="max-width:520px;margin:0 auto;background:#fffdf9;border:1px solid #e6ddd1;border-radius:6px;overflow:hidden">
      <div style="padding:28px 32px;border-bottom:1px solid #e6ddd1">
        <span style="font-family:Georgia,'Times New Roman',serif;font-size:22px;letter-spacing:-0.01em;color:${INK}">${site.brand}</span>
      </div>
      <div style="padding:32px">
        <p style="margin:0 0 16px;font-size:16px;color:${INK}">Hi ${esc(data.name.split(" ")[0])},</p>
        <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Thank you for reaching out about your daughter's quinceañera.</p>
        ${payHtml}
        <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">
          ${
            pay
              ? `Have a question before booking? Just reply to this email — I'll also reach out personally <strong style="color:${INK}">within 24 hours</strong>.`
              : `I'll personally reply <strong style="color:${INK}">within 24 hours</strong> to confirm whether your date is open. I take a limited number of celebrations each season — so if your date is already reserved, I'll tell you honestly and add you to the cancellation waitlist.`
          }
        </p>
        <p style="margin:24px 0 4px;font-size:15px;color:${INK}">Talk soon,</p>
        <p style="margin:0;font-size:15px;color:${INK}">${site.brand}</p>
        <p style="margin:24px 0 0;padding-top:20px;border-top:1px solid #e6ddd1;font-size:13px;line-height:1.6;color:#8a837b">
          <em>P.D. (Español):</em> ${
            pay
              ? `¡Buenas noticias! Tu fecha está disponible. Si deseas apartarla hoy con tu depósito de ${esc(depFmt ?? "")} (Apple Pay, tarjeta, Afterpay, Klarna o Affirm), usa <a href="${pay.url}" style="color:${WINE}">este enlace seguro</a>.`
              : "Gracias por escribir. Te responderé personalmente dentro de 24 horas para confirmar si tu fecha está disponible."
          }
        </p>
      </div>
    </div>
    <p style="max-width:520px;margin:16px auto 0;text-align:center;font-size:12px;color:#8a837b">${site.serviceArea} · <a href="${site.url}" style="color:${WINE}">${site.domain}</a></p>
  </div>`;

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to: data.email,
      subject,
      text,
      html,
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

// ============================================================================
// BOOKING emails — sent from the Stripe webhook AFTER a deposit is paid.
//   #1 → operator: the date is locked, here's who + what + how much.
//   #2 → client: confirmation that their date is reserved (only when 'paid').
// ============================================================================

/** Email #1 → operator. Fires on every paid deposit (and review cases). */
export async function sendBookingOperatorEmail(
  booking: BookingRecord,
  opts: { review?: boolean } = {},
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  const to = process.env.OPERATOR_NOTIFY_EMAIL;
  if (!resend) return { ok: false, error: "resend-not-configured" };
  if (!to) return { ok: false, error: "operator-email-not-set" };

  const dateStr = formatEventDate(booking.event_date);
  const deposit = formatMoney(booking.deposit_amount_cents, booking.currency);
  const pkgName = await tierLabel(booking);
  const headline = opts.review
    ? "DEPOSIT PAID — needs review (possible date conflict)."
    : `DATE RESERVED — ${deposit} deposit paid.`;

  const lines = [
    headline,
    "",
    field("Name", booking.name),
    field("Email", booking.email),
    field("Phone", booking.phone ?? ""),
    field("Event date", dateStr),
    field("Package", pkgName),
    field("Hours", hoursLabel(booking)),
    field("Coverage", packageLabel(booking.package)),
    field("Deposit paid", deposit),
    "",
    "Notes:",
    booking.notes?.trim() ? booking.notes.trim() : "—",
  ].join("\n");

  const html = `
  <div style="font-family:ui-sans-serif,system-ui,Arial,sans-serif;color:${INK};max-width:560px">
    <p style="font-weight:600;color:${WINE};margin:0 0 4px">${esc(headline)}</p>
    <table style="border-collapse:collapse;width:100%;font-size:14px">
      ${[
        ["Name", esc(booking.name)],
        ["Email", `<a href="mailto:${esc(booking.email)}">${esc(booking.email)}</a>`],
        ["Phone", booking.phone ? `<a href="tel:${esc(booking.phone)}">${esc(booking.phone)}</a>` : "—"],
        ["Event date", esc(dateStr)],
        ["Package", esc(pkgName)],
        ["Hours", esc(hoursLabel(booking))],
        ["Coverage", esc(packageLabel(booking.package))],
        ["Deposit paid", esc(deposit)],
      ]
        .map(
          ([k, v]) =>
            `<tr><td style="padding:6px 12px 6px 0;color:#8a837b;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:6px 0">${v}</td></tr>`,
        )
        .join("")}
    </table>
    <p style="font-size:14px;color:#8a837b;margin:16px 0 4px">Notes</p>
    <p style="font-size:14px;white-space:pre-wrap;margin:0">${booking.notes?.trim() ? esc(booking.notes.trim()) : "—"}</p>
  </div>`;

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to,
      replyTo: booking.email,
      subject: opts.review
        ? `⚠ Booking needs review — ${booking.name} (${dateStr})`
        : `Date reserved — ${booking.name} · ${dateStr}`,
      text: lines,
      html,
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** Email #2 → client. Their date is locked in. Only sent for 'paid' bookings. */
export async function sendBookingClientEmail(
  booking: BookingRecord,
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  if (!resend) return { ok: false, error: "resend-not-configured" };

  const firstName = booking.name.split(" ")[0];
  const dateStr = formatEventDate(booking.event_date);
  const deposit = formatMoney(booking.deposit_amount_cents, booking.currency);
  const [dueEn, dueEs] = await Promise.all([balanceDue(booking, "en"), balanceDue(booking, "es")]);
  const subject = `Your date is reserved — ${dateStr} · ${site.brand}`;

  const accountUrl = `${site.url}/account`;
  const accountUrlEs = `${site.url}/es/cuenta`;

  const text = [
    `Hi ${firstName},`,
    "",
    `Your date is officially reserved: ${dateStr}.`,
    "",
    `I've received your ${deposit} deposit. It goes toward your total, and the rest is due ${dueEn} before the event. Your day is held just for you — I won't take another celebration on this date.`,
    "",
    `View your payment receipt, remaining balance, and due date anytime in your account (sign in with ${booking.email}):`,
    accountUrl,
    "",
    "If you paid with Afterpay, Klarna, or Affirm, your split installments and billing schedule are managed directly in their app — TX Quince has already credited your full deposit above.",
    "",
    "I'll be in touch personally over the next day or two to start planning the details — timeline, locations, and what matters most to your family.",
    "",
    "Can't wait to capture her day.",
    site.brand,
    `${site.url}`,
    "",
    "— — —",
    `P.D. (Español): ¡Tu fecha está reservada! Recibí tu depósito de ${deposit}; se abona a tu total y el resto se paga ${dueEs} antes del evento. Puedes ver tu recibo y saldo en cualquier momento en ${accountUrlEs} iniciando sesión con este correo.`,
  ].join("\n");

  const html = `
  <div style="background:${CREAM};padding:32px 0;font-family:ui-sans-serif,system-ui,Arial,sans-serif">
    <div style="max-width:520px;margin:0 auto;background:#fffdf9;border:1px solid #e6ddd1;border-radius:6px;overflow:hidden">
      <div style="padding:28px 32px;border-bottom:1px solid #e6ddd1">
        <span style="font-family:Georgia,'Times New Roman',serif;font-size:22px;letter-spacing:-0.01em;color:${INK}">${site.brand}</span>
      </div>
      <div style="padding:32px">
        <p style="margin:0 0 16px;font-size:16px;color:${INK}">Hi ${esc(firstName)},</p>
        <p style="margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:0.12em;color:${WINE}">Your date is reserved</p>
        <p style="margin:0 0 20px;font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:1.2;color:${INK}">${esc(dateStr)}</p>
        <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">
          I've received your <strong style="color:${INK}">${esc(deposit)} deposit</strong>. It goes toward your total, and the rest is due ${dueEn} before the event. Your day is held just for you; I won't take another celebration on this date.
        </p>
        <p style="margin:20px 0">
          <a href="${accountUrl}" style="display:inline-block;padding:12px 22px;background:${INK};color:#ffffff;text-decoration:none;border-radius:999px;font-size:14px;font-weight:500">View receipt &amp; remaining balance →</a>
        </p>
        <p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#787169">
          Sign in with <strong style="color:${INK}">${esc(booking.email)}</strong> anytime to track every payment, open your official Stripe receipt, and pay the remaining balance. Paid with Afterpay, Klarna, or Affirm? Your split installments are managed directly in their app.
        </p>
        <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">
          I'll reach out personally over the next day or two to start planning the details — timeline, locations, and what matters most to your family.
        </p>
        <p style="margin:24px 0 4px;font-size:15px;color:${INK}">Can't wait to capture her day,</p>
        <p style="margin:0;font-size:15px;color:${INK}">${site.brand}</p>
        <p style="margin:24px 0 0;padding-top:20px;border-top:1px solid #e6ddd1;font-size:13px;line-height:1.6;color:#8a837b">
          <em>P.D. (Español):</em> ¡Tu fecha está reservada! Recibí tu depósito de ${esc(deposit)}; se abona a tu total y el resto se paga ${dueEs} antes del evento. Ve tu recibo y saldo en <a href="${accountUrlEs}" style="color:${WINE}">${accountUrlEs}</a>.
        </p>
      </div>
    </div>
    <p style="max-width:520px;margin:16px auto 0;text-align:center;font-size:12px;color:#8a837b">${site.serviceArea} · <a href="${site.url}" style="color:${WINE}">${site.domain}</a></p>
  </div>`;

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to: booking.email,
      subject,
      text,
      html,
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

// ============================================================================
// FOLLOW-UP SEQUENCE — sent by /api/cron/followups to leads that haven't booked.
// 3 value-add touches (galleries → payment plans → soft scarcity). Each carries a
// one-click unsubscribe (CAN-SPAM). The instant acknowledgment is "touch 0".
// ============================================================================

export type FollowupRecipient = {
  id: string; // inquiry id — doubles as the unsubscribe token
  name: string;
  email: string;
};

/** Branded email shell shared by every follow-up touch. */
function followupHtml(opts: {
  firstName: string;
  bodyHtml: string;
  ctaUrl: string;
  ctaLabel: string;
  /** Omitted for one-time transactional sends (e.g. booking recovery). */
  unsubscribeUrl?: string;
}): string {
  return `
  <div style="background:${CREAM};padding:32px 0;font-family:ui-sans-serif,system-ui,Arial,sans-serif">
    <div style="max-width:520px;margin:0 auto;background:#fffdf9;border:1px solid #e6ddd1;border-radius:6px;overflow:hidden">
      <div style="padding:24px 32px;border-bottom:1px solid #e6ddd1">
        <span style="font-family:Georgia,'Times New Roman',serif;font-size:20px;color:${INK}">${site.brand}</span>
      </div>
      <div style="padding:32px">
        <p style="margin:0 0 16px;font-size:16px;color:${INK}">Hi ${esc(opts.firstName)},</p>
        ${opts.bodyHtml}
        <p style="margin:28px 0 0">
          <a href="${opts.ctaUrl}" style="display:inline-block;background:${WINE};color:${CREAM};text-decoration:none;padding:13px 28px;border-radius:999px;font-size:12px;letter-spacing:0.18em;text-transform:uppercase">${esc(opts.ctaLabel)}</a>
        </p>
      </div>
    </div>
    <p style="max-width:520px;margin:16px auto 0;text-align:center;font-size:12px;color:#8a837b">
      ${site.brand} · ${site.serviceArea}${
        opts.unsubscribeUrl
          ? `<br/>Not planning a quinceañera anymore? <a href="${opts.unsubscribeUrl}" style="color:#8a837b">Unsubscribe</a> and I won't reach out again.`
          : ""
      }
    </p>
  </div>`;
}

/**
 * Branded shell for the lead emails, in one or both languages. Same look as
 * followupHtml, but the greeting, body and footer follow the copy's language.
 */
function leadHtml(parts: { lang: LeadLang; copy: EmailCopy }[], unsubscribeUrl?: string): string {
  const p = (inner: string) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">${inner}</p>`;
  const section = ({ copy }: { lang: LeadLang; copy: EmailCopy }) => `
        <p style="margin:0 0 16px;font-size:16px;color:${INK}">${esc(copy.greeting)}</p>
        ${copy.lines
          .map((l) => p(l.link ? `${esc(l.text)} <a href="${esc(l.link.url)}" style="color:${WINE}">${esc(l.link.label)}</a>` : esc(l.text)))
          .join("\n        ")}
        <p style="margin:28px 0 0">
          <a href="${esc(copy.cta.url)}" style="display:inline-block;background:${WINE};color:${CREAM};text-decoration:none;padding:13px 28px;border-radius:999px;font-size:12px;letter-spacing:0.18em;text-transform:uppercase">${esc(copy.cta.label)}</a>
        </p>`;
  const divider = `<hr style="border:none;border-top:1px solid #e6ddd1;margin:32px 0" />`;
  const unsub = unsubscribeUrl
    ? parts
        .map(({ lang }) =>
          lang === "es"
            ? `¿Ya no están planeando una quinceañera? <a href="${unsubscribeUrl}" style="color:#8a837b">Cancelar suscripción</a> y no les vuelvo a escribir.`
            : `Not planning a quinceañera anymore? <a href="${unsubscribeUrl}" style="color:#8a837b">Unsubscribe</a> and I won't reach out again.`,
        )
        .map((line) => `<br/>${line}`)
        .join("")
    : "";
  return `
  <div style="background:${CREAM};padding:32px 0;font-family:ui-sans-serif,system-ui,Arial,sans-serif">
    <div style="max-width:520px;margin:0 auto;background:#fffdf9;border:1px solid #e6ddd1;border-radius:6px;overflow:hidden">
      <div style="padding:24px 32px;border-bottom:1px solid #e6ddd1">
        <span style="font-family:Georgia,'Times New Roman',serif;font-size:20px;color:${INK}">${site.brand}</span>
      </div>
      <div style="padding:32px">${parts.map(section).join(divider)}
      </div>
    </div>
    <p style="max-width:520px;margin:16px auto 0;text-align:center;font-size:12px;color:#8a837b">
      ${site.brand} · ${site.serviceArea}${unsub}
    </p>
  </div>`;
}

/** The languages one lead email carries: theirs, or English then Spanish. */
function langsFor(choice: LeadLangChoice): LeadLang[] {
  return choice === "both" ? ["en", "es"] : [choice];
}

function subjectFor(parts: { copy: EmailCopy }[]): string {
  return parts.length === 2 ? bothSubject(parts[0].copy.subject, parts[1].copy.subject) : parts[0].copy.subject;
}

/** "YYYY-MM-DD" → "sábado, 9 de mayo de 2026" (UTC-safe). */
function formatEventDateEs(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("es-MX", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

/**
 * Send follow-up touch `step` (1, 2, or 3) to a lead, in their language
 * (`lang`), or English and Spanish when we don't know it. Returns {ok:false}
 * for any out-of-range step so the cron never advances past the sequence.
 */
export async function sendFollowupEmail(
  recipient: FollowupRecipient,
  step: number,
  lang: LeadLangChoice = "both",
): Promise<{ ok: boolean; error?: string }> {
  if (!isFollowupStep(step)) return { ok: false, error: "step-out-of-range" };
  const resend = getResend();
  if (!resend) return { ok: false, error: "resend-not-configured" };

  const firstName = recipient.name.trim().split(/\s+/)[0] || "";
  const siteUrl = getSiteUrl();
  const unsubscribeUrl = `${siteUrl}/api/unsubscribe?id=${encodeURIComponent(recipient.id)}`;
  const book = await getPriceBook();
  const ctx = {
    firstName,
    siteUrl,
    portraitPrice: usd(book.packages.study.price),
    photoVideoFrom: usd(book.packages.solo.price),
    depositPercent: book.depositPercent,
    balanceDue: { en: await balanceDue(null, "en"), es: await balanceDue(null, "es") },
  };
  const parts = langsFor(lang).map((l) => ({ lang: l, copy: followupCopy(step, l, ctx) }));
  const text = parts.map((x) => copyToText(x.copy)).join("\n\n— — —\n\n");

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to: recipient.email,
      subject: subjectFor(parts),
      text: `${text}\n\n— — —\n${lang === "es" ? "Cancelar suscripción" : "Unsubscribe"}: ${unsubscribeUrl}`,
      html: leadHtml(parts, unsubscribeUrl),
      headers: {
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

// ============================================================================
// BOOKING RECOVERY — one transactional note when a hold expires unpaid and the
// date is not full when the cron runs. It asks them to reply for a fresh deposit
// link (self-checkout is paused, so there is no checkout to "pick up").
// Single send (guarded by recovery_sent_at), so no unsubscribe sequence needed.
// ============================================================================

/** The language a booking was made in: the signed agreement's, else metadata.language. */
export function bookingLang(booking: Pick<BookingRecord, "metadata">): LeadLangChoice {
  const m = booking.metadata ?? {};
  const agreement = (m as { agreement?: { lang?: unknown } }).agreement;
  return leadLangFrom(agreement?.lang ?? (m as { language?: unknown }).language);
}

/** "Your date is still open" — sent once by /api/cron/booking-recovery. */
export async function sendBookingRecoveryEmail(
  booking: BookingRecord,
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  if (!resend) return { ok: false, error: "resend-not-configured" };

  const tier = await tierLabel(booking);
  const ctx = {
    firstName: booking.name.trim().split(/\s+/)[0] || "",
    eventDate: { en: formatEventDate(booking.event_date), es: formatEventDateEs(booking.event_date) },
    packageName: tier && tier !== "—" ? tier : "",
    replyEmail: process.env.OPERATOR_NOTIFY_EMAIL || site.contact.email,
  };
  const parts = langsFor(bookingLang(booking)).map((l) => ({ lang: l, copy: recoveryCopy(l, ctx) }));

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to: booking.email,
      replyTo: ctx.replyEmail,
      subject: subjectFor(parts),
      text: parts.map((x) => copyToText(x.copy)).join("\n\n— — —\n\n"),
      html: leadHtml(parts),
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

// ============================================================================
// RESERVATION REQUEST — capture-first flow. The family submits a request (no
// payment); the operator confirms and sends a deposit link later. Two emails:
// operator notification + client acknowledgement.
// ============================================================================

/** Operator notification — a new date request to follow up on. */
export async function sendReservationRequestOperatorEmail(
  booking: BookingRecord,
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  const to = process.env.OPERATOR_NOTIFY_EMAIL;
  if (!resend) return { ok: false, error: "resend-not-configured" };
  if (!to) return { ok: false, error: "operator-email-not-set" };

  const dateStr = formatEventDate(booking.event_date);
  const tier = await tierLabel(booking);
  const deposit = formatMoney(booking.deposit_amount_cents, booking.currency);

  const rows: [string, string][] = [
    ["Name", esc(booking.name)],
    ["Email", `<a href="mailto:${esc(booking.email)}">${esc(booking.email)}</a>`],
    ["Phone", booking.phone ? `<a href="tel:${esc(booking.phone)}">${esc(booking.phone)}</a>` : "—"],
    ["Event date", esc(dateStr)],
    ["Package", `${esc(tier)} (${esc(packageLabel(booking.package))})`],
    ["Hours", esc(hoursLabel(booking))],
    ["Deposit to collect", esc(deposit)],
  ];

  const html = `
  <div style="font-family:ui-sans-serif,system-ui,Arial,sans-serif;color:${INK};max-width:560px">
    <p style="font-weight:600;color:${WINE};margin:0 0 4px">NEW DATE REQUEST — reach out to confirm + send the deposit link.</p>
    <table style="border-collapse:collapse;width:100%;font-size:14px">
      ${rows.map(([k, v]) => `<tr><td style="padding:6px 12px 6px 0;color:#8a837b;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:6px 0">${v}</td></tr>`).join("")}
    </table>
    <p style="font-size:14px;color:#8a837b;margin:16px 0 4px">Notes</p>
    <p style="font-size:14px;white-space:pre-wrap;margin:0">${booking.notes?.trim() ? esc(booking.notes.trim()) : "—"}</p>
  </div>`;

  const text = [
    `NEW DATE REQUEST — reach out to confirm + send the deposit link.`,
    "",
    `Name: ${booking.name}`,
    `Email: ${booking.email}`,
    `Phone: ${booking.phone ?? "—"}`,
    `Event date: ${dateStr}`,
    `Package: ${tier} (${packageLabel(booking.package)})`,
    `Hours: ${hoursLabel(booking)}`,
    `Deposit to collect: ${deposit}`,
    "",
    `Notes: ${booking.notes?.trim() ? booking.notes.trim() : "—"}`,
  ].join("\n");

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to,
      replyTo: booking.email,
      subject: `New date request — ${booking.name} · ${dateStr}`,
      text,
      html,
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** Client acknowledgement — request received, deposit link coming. */
export async function sendReservationRequestClientEmail(
  booking: BookingRecord,
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  if (!resend) return { ok: false, error: "resend-not-configured" };

  const firstName = booking.name.split(" ")[0] || "there";
  const siteUrl = getSiteUrl();
  const dateStr = formatEventDate(booking.event_date);
  const tier = await tierLabel(booking);

  const subject = `${firstName}, I've got your date request — ${dateStr}`;

  const text = [
    `Hi ${firstName},`,
    "",
    `Thank you for choosing me for your daughter's quinceañera on ${dateStr}${tier && tier !== "—" ? ` (${tier})` : ""}.`,
    "",
    "Here's what happens next: I'll personally confirm your date is open and reach out — usually within 24 hours — to talk through the day and send you a secure link to place your deposit and lock it in. No payment is needed right now.",
    "",
    "Your request holds your date while we connect.",
    "",
    "Talk soon,",
    site.brand,
  ].join("\n");

  const bodyHtml = `
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Thank you for choosing me for your daughter&apos;s quinceañera on <strong style="color:${INK}">${esc(dateStr)}</strong>${tier && tier !== "—" ? ` (${esc(tier)})` : ""}.</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Here&apos;s what happens next: I&apos;ll personally confirm your date is open and reach out — usually within 24 hours — to talk through the day and send you a <strong style="color:${INK}">secure link to place your deposit</strong> and lock it in. <strong style="color:${INK}">No payment is needed right now.</strong></p>
    <p style="margin:0;font-size:15px;line-height:1.7;color:#56504a">Your request holds your date while we connect.</p>`;

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to: booking.email,
      replyTo: process.env.OPERATOR_NOTIFY_EMAIL || undefined,
      subject,
      text,
      html: followupHtml({
        firstName,
        bodyHtml,
        ctaUrl: `${siteUrl}/portfolio`,
        ctaLabel: "See the galleries",
      }),
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * Operator-triggered: send the family their secure deposit link (the manual
 * step-two of the request-first flow). Fired from /admin/bookings → "Send
 * deposit link" after the operator has confirmed the date.
 */
export async function sendDepositLinkEmail(
  booking: BookingRecord,
  checkoutUrl: string,
  lang: "en" | "es" = "en",
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  if (!resend) return { ok: false, error: "resend-not-configured" };

  const es = lang === "es";
  const firstName = booking.name.split(" ")[0] || (es ? "hola" : "there");
  const dateStr = es
    ? new Date(`${booking.event_date.slice(0, 10)}T12:00:00Z`).toLocaleDateString("es-MX", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      })
    : formatEventDate(booking.event_date);
  const tier = await tierLabel(booking);
  const meta = (booking.metadata ?? {}) as Record<string, unknown>;
  const pkgName = (typeof meta.package_name === "string" && meta.package_name.trim()) || (tier && tier !== "—" ? tier : "");
  const deposit = (booking.deposit_amount_cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: (booking.currency || "usd").toUpperCase(),
    maximumFractionDigits: 0,
  });

  const due = await balanceDue(booking, lang);
  const subject = es
    ? `${firstName}, aquí tienes tu enlace para apartar el ${dateStr}`
    : `${firstName}, here's your link to lock in ${dateStr}`;

  const text = es
    ? [
        `Hola ${firstName},`,
        "",
        `Tu fecha está disponible — aquí tienes tu enlace seguro para pagar tu depósito de ${deposit} y apartar el ${dateStr}${pkgName ? ` (${pkgName})` : ""}:`,
        "",
        checkoutUrl,
        "",
        "Al pagar puedes usar Apple Pay, tarjeta, o dividir tu depósito en pagos más pequeños con Afterpay, Klarna o Affirm si calificas.",
        `Tu depósito se abona a tu total, y el resto se paga ${due} antes del evento. Este enlace aparta tu fecha por las próximas 24 horas.`,
        "",
        "Nos dará muchísimo gusto acompañarte,",
        site.brand,
      ].join("\n")
    : [
        `Hi ${firstName},`,
        "",
        `Your date is open and yours to claim — here's the secure link to place your ${deposit} deposit and reserve ${dateStr}${pkgName ? ` (${pkgName})` : ""}:`,
        "",
        checkoutUrl,
        "",
        "At checkout you can pay with Apple Pay, card, or split your deposit into smaller payments with Afterpay, Klarna or Affirm if you qualify.",
        `The deposit goes toward your total, and the rest is due ${due} before the event. This link holds your date for the next 24 hours.`,
        "",
        "Can't wait to tell her story,",
        site.brand,
      ].join("\n");

  const bodyHtml = es
    ? `
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Tu fecha está disponible. Aquí tienes tu enlace seguro para pagar tu <strong style="color:${INK}">depósito de ${esc(deposit)}</strong> y apartar el <strong style="color:${INK}">${esc(dateStr)}</strong>${pkgName ? ` (${esc(pkgName)})` : ""}.</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Al pagar puedes usar <strong style="color:${INK}">Apple Pay, tarjeta, o dividir tu depósito en pagos con Afterpay, Klarna o Affirm</strong> si calificas.</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Tu depósito se abona a tu total, y el resto se paga ${esc(due)} antes del evento.</p>
    <p style="margin:0;font-size:14px;line-height:1.7;color:#8c7d69">Este enlace aparta tu fecha por las próximas 24 horas.</p>`
    : `
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Your date is open and yours to claim. Here&apos;s your secure link to place your <strong style="color:${INK}">${esc(deposit)} deposit</strong> and reserve <strong style="color:${INK}">${esc(dateStr)}</strong>${pkgName ? ` (${esc(pkgName)})` : ""}.</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">At checkout you can pay with <strong style="color:${INK}">Apple Pay, card, or split your deposit with Afterpay, Klarna or Affirm</strong> if you qualify.</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">The deposit goes toward your total, and the rest is due ${esc(due)} before the event.</p>
    <p style="margin:0;font-size:14px;line-height:1.7;color:#8c7d69">This link holds your date for the next 24 hours.</p>`;

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to: booking.email,
      replyTo: process.env.OPERATOR_NOTIFY_EMAIL || undefined,
      subject,
      text,
      html: followupHtml({
        firstName,
        bodyHtml,
        ctaUrl: checkoutUrl,
        ctaLabel: es ? `Pagar depósito de ${deposit}` : `Pay ${deposit} deposit`,
      }),
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * Operator-triggered "send balance payment link" from /admin/bookings for a
 * paid booking's remaining balance (full or partial). Bilingual EN/ES.
 */
export async function sendBalanceLinkEmail(
  booking: BookingRecord,
  checkoutUrl: string,
  amountCents: number,
  options: { lang?: "en" | "es"; remainingAfterCents?: number | null } = {},
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  if (!resend) return { ok: false, error: "resend-not-configured" };

  const lang = options.lang ?? "en";
  const es = lang === "es";
  const firstName = booking.name.split(" ")[0] || (es ? "hola" : "there");
  const dateStr = es
    ? new Date(`${booking.event_date.slice(0, 10)}T12:00:00Z`).toLocaleDateString("es-MX", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      })
    : formatEventDate(booking.event_date);
  const amount = (amountCents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: (booking.currency || "usd").toUpperCase(),
    maximumFractionDigits: amountCents % 100 === 0 ? 0 : 2,
  });
  const isFinal = options.remainingAfterCents === 0;
  const due = await balanceDue(booking, lang);

  const subject = es
    ? `${firstName}, aquí tienes tu enlace para pagar ${amount} — ${dateStr}`
    : `${firstName}, here's your ${amount} payment link — ${dateStr}`;

  const text = es
    ? [
        `Hola ${firstName},`,
        "",
        `Aquí tienes tu enlace seguro para pagar ${amount}${isFinal ? " y liquidar tu saldo" : " hacia tu saldo"} para el ${dateStr}:`,
        "",
        checkoutUrl,
        "",
        "Al pagar puedes usar Apple Pay, tarjeta, o dividir tu pago con Afterpay, Klarna o Affirm si calificas.",
        `El saldo completo se paga ${due} antes del evento. Este enlace es válido por 23 horas.`,
        "",
        "¡Gracias!",
        site.brand,
      ].join("\n")
    : [
        `Hi ${firstName},`,
        "",
        `Here's your secure link to pay ${amount}${isFinal ? " and finish your balance" : " toward your balance"} for ${dateStr}:`,
        "",
        checkoutUrl,
        "",
        "At checkout you can pay with Apple Pay, card, or split your payment with Afterpay, Klarna or Affirm if you qualify.",
        `The full balance is due ${due} before the event. This link stays open for 23 hours.`,
        "",
        "Thank you!",
        site.brand,
      ].join("\n");

  const bodyHtml = es
    ? `
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Aquí tienes tu enlace seguro para pagar <strong style="color:${INK}">${esc(amount)}</strong>${isFinal ? " y liquidar tu saldo" : " hacia tu saldo"} para el <strong style="color:${INK}">${esc(dateStr)}</strong>.</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Al pagar puedes usar <strong style="color:${INK}">Apple Pay, tarjeta, o dividir tu pago con Afterpay, Klarna o Affirm</strong> si calificas.</p>
    <p style="margin:0;font-size:14px;line-height:1.7;color:#8c7d69">El saldo completo se paga ${esc(due)} antes del evento. Este enlace es válido por 23 horas.</p>`
    : `
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Here&apos;s your secure link to pay <strong style="color:${INK}">${esc(amount)}</strong>${isFinal ? " and finish your balance" : " toward your balance"} for <strong style="color:${INK}">${esc(dateStr)}</strong>.</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">At checkout you can pay with <strong style="color:${INK}">Apple Pay, card, or split your payment with Afterpay, Klarna or Affirm</strong> if you qualify.</p>
    <p style="margin:0;font-size:14px;line-height:1.7;color:#8c7d69">The full balance is due ${esc(due)} before the event. This link stays open for 23 hours.</p>`;

  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to: booking.email,
      replyTo: process.env.OPERATOR_NOTIFY_EMAIL || undefined,
      subject,
      text,
      html: followupHtml({
        firstName,
        bodyHtml,
        ctaUrl: checkoutUrl,
        ctaLabel: es ? `Pagar ${amount}` : `Pay ${amount}`,
      }),
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/** Post-event review request with the mom's own one-time /review link; called only by the authenticated cron. */
export async function sendReviewRequestEmail(
  booking: BookingRecord,
  reviewUrl: string,
): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  if (!resend) return { ok: false, error: "resend-not-configured" };
  const firstName = booking.name.split(" ")[0] || "there";
  const subject = `${firstName}, thank you for trusting us with her day`;
  const text = [
    `Hi ${firstName},`,
    "",
    "Thank you for inviting us to be part of her quinceañera. We hope the photographs and video bring the day back every time you see them.",
    "",
    "If you have a moment, would you share your experience with other families? Your honest review helps them choose with confidence. You can add a photo or two from your gallery too. This link is just for you:",
    reviewUrl,
    "",
    "Thank you again,",
    site.brand,
  ].join("\n");
  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to: booking.email,
      replyTo: process.env.OPERATOR_NOTIFY_EMAIL || undefined,
      subject,
      text,
      html: followupHtml({
        firstName,
        bodyHtml: `<p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#56504a">Thank you for inviting us to be part of her quinceañera. We hope the photographs and video bring the day back every time you see them.</p><p style="margin:0;font-size:15px;line-height:1.7;color:#56504a">If you have a moment, would you share your experience with other families? Your honest review helps them choose with confidence. You can add a photo or two from your gallery too.</p>`,
        ctaUrl: reviewUrl,
        ctaLabel: "Share your experience",
      }),
    });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

/** New blog comment waiting for approval → the owner (OPERATOR_NOTIFY_EMAIL). */
export async function sendCommentNoticeEmail(c: {
  postTitle: string;
  postUrl: string;
  adminUrl: string;
  author: string;
  body: string;
}): Promise<{ ok: boolean; error?: string }> {
  const resend = getResend();
  const to = process.env.OPERATOR_NOTIFY_EMAIL;
  if (!resend) return { ok: false, error: "resend-not-configured" };
  if (!to) return { ok: false, error: "operator-email-not-set" };
  const text = [
    `New comment on "${c.postTitle}" from ${c.author}. It is hidden until you approve it.`,
    "",
    c.body,
    "",
    `Approve or answer: ${c.adminUrl}`,
    `Post: ${c.postUrl}`,
  ].join("\n");
  const html = `
  <div style="font-family:ui-sans-serif,system-ui,Arial,sans-serif;color:${INK};max-width:560px">
    <p style="font-weight:600;color:${WINE};margin:0 0 4px">New comment, waiting for you</p>
    <p style="font-size:14px;margin:0 0 12px">${esc(c.author)} on <a href="${esc(c.postUrl)}">${esc(c.postTitle)}</a></p>
    <p style="font-size:14px;white-space:pre-wrap;margin:0 0 16px;padding:12px;background:#f2efe9;border-radius:8px">${esc(c.body)}</p>
    <p style="margin:0"><a href="${esc(c.adminUrl)}" style="color:${INK}">Approve or answer it</a></p>
  </div>`;
  try {
    const { error } = await resend.emails.send({ from: FROM, to, subject: `New comment — ${c.postTitle}`, text, html });
    if (error) return { ok: false, error: String(error.message ?? error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}
