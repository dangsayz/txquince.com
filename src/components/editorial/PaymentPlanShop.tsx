"use client";

import { forwardRef, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { useSite } from "@/components/txq/state";
import { usePriceBook } from "@/components/PriceBookProvider";
import { TIERS, money, tierBullets, tierNameL } from "@/components/txq/data";
import {
  fmtHours,
  momentsDateAllowed,
  quoteCommission,
  type PublicTierId,
} from "@/lib/commission";
import { balanceDueYmd } from "@/lib/account";
import { CONTACT_EVENT, whatsappHref } from "@/lib/contact";
import { trackEvent } from "@/components/Tracker";
import "./payment-plan-shop.css";

function moneyCents(usdAmount: number) {
  return usdAmount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: usdAmount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function formatShortDate(ymd: string, lang: "en" | "es"): string {
  const ms = Date.parse(`${ymd}T12:00:00Z`);
  if (Number.isNaN(ms)) return ymd;
  return new Date(ms).toLocaleDateString(lang === "es" ? "es-MX" : "en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const COPY = {
  en: {
    eyebrow: "Payment plans · Instant booking",
    title: "Lock in her date today. Split the deposit in 4.",
    sub: (pct: number) =>
      `Reserve online in under a minute with ${pct}% down — or split that deposit into 4 interest-free payments with Afterpay, Klarna, or Affirm. Instant Stripe receipt & balance dashboard included.`,
    step1: "1. Choose her package",
    popular: "Most chosen",
    hours: (h: string) => (h === "1" ? "1 hr" : `${h} hrs`),
    depositToday: (amt: string) => `${amt} deposit today`,
    splitShort: (q: string) => `or 4 × ${q} with Afterpay / Klarna`,
    t1Kicker: "Today · Lock the date",
    t1Desc: (pct: number, q: string) =>
      `${pct}% deposit — or 4 interest-free payments of ${q} every 2 weeks via Afterpay, Klarna, or Affirm.`,
    t2Kicker: "Remaining balance",
    t2Desc: (days: number) =>
      `Due ${days} days before her quinceañera. Pay in full or partial payments anytime online.`,
    t3Kicker: "Right after checkout",
    t3Title: "Receipt & dashboard",
    t3Desc:
      "Date locked immediately, official Stripe receipt emailed, and every payment tracked on your private booking page.",
    securedNote: "Secured by Stripe · Instant receipt",
    bagTitle: "2. Lock in her date",
    dateLabel: "Quinceañera date",
    availOpen: "Date available",
    availTaken: "Date already booked — pick another",
    availMoments: (days: number) =>
      `Just the Moments books Saturdays within ${days} days — pick The Solo, Duo, or Trio`,
    nameLabel: "Your full name",
    namePlaceholder: "Maria Garcia",
    emailLabel: "Email (for your instant receipt)",
    emailPlaceholder: "maria@email.com",
    phoneLabel: "Mobile number",
    phonePlaceholder: "(214) 555-0199",
    summaryBalance: (days: number, dueDate: string | null) =>
      dueDate ? `Remaining balance (due ${dueDate})` : `Remaining balance (${days} days before)`,
    summaryDue: (pct: number) => `Due today (${pct}% deposit)`,
    bnplLine: (q: string) =>
      `Or split today’s deposit into 4 interest-free payments of ${q} with Afterpay, Klarna, or Affirm at checkout.`,
    terms: (days: number) =>
      `I agree to the TX Quince booking terms: the deposit locks in my date and is non-refundable; the remaining balance is due ${days} days before the event.`,
    cta: (amt: string) => `Lock in date — Pay ${amt}`,
    ctaBusy: "Opening secure checkout…",
    foot: "Apple Pay, Card, Afterpay, Klarna & Affirm accepted at checkout.",
    waPrompt: "Have a question first? Chat on WhatsApp ↗",
    errDate: "Pick her quinceañera date to check availability.",
    errTaken: "That date is already booked — please pick another date.",
    errName: "Enter your full name.",
    errEmail: "Enter a valid email address so we can send your receipt.",
    errPhone: "Enter a mobile number.",
    errTerms: "Check the box to accept the booking terms.",
    errNet: "Could not open secure checkout. Please try again.",
  },
  es: {
    eyebrow: "Planes de pago · Reserva al instante",
    title: "Aparta su fecha hoy. Divide el depósito en 4.",
    sub: (pct: number) =>
      `Reserva en línea en menos de un minuto con el ${pct}% de depósito — o divídelo en 4 pagos sin intereses con Afterpay, Klarna o Affirm. Incluye recibo inmediato de Stripe y tu panel de saldo.`,
    step1: "1. Elige su paquete",
    popular: "Más elegido",
    hours: (h: string) => (h === "1" ? "1 hr" : `${h} hrs`),
    depositToday: (amt: string) => `${amt} de depósito hoy`,
    splitShort: (q: string) => `o 4 × ${q} con Afterpay / Klarna`,
    t1Kicker: "Hoy · Aparta la fecha",
    t1Desc: (pct: number, q: string) =>
      `Depósito del ${pct}% — o 4 pagos sin intereses de ${q} cada 2 semanas con Afterpay, Klarna o Affirm.`,
    t2Kicker: "Saldo restante",
    t2Desc: (days: number) =>
      `Se liquida ${days} días antes de los XV. Paga en abonos o completo cuando quieras en línea.`,
    t3Kicker: "Al terminar el pago",
    t3Title: "Recibo y panel",
    t3Desc:
      "Fecha apartada al instante, recibo oficial de Stripe por correo y cada pago registrado en tu página privada.",
    securedNote: "Pago seguro con Stripe · Recibo al instante",
    bagTitle: "2. Aparta su fecha",
    dateLabel: "Fecha de la quinceañera",
    availOpen: "Fecha disponible",
    availTaken: "Fecha reservada — elige otra",
    availMoments: (days: number) =>
      `Los Momentos reserva sábados dentro de ${days} días — elige El Solo, El Dúo o El Trío`,
    nameLabel: "Tu nombre completo",
    namePlaceholder: "María García",
    emailLabel: "Correo (para tu recibo al instante)",
    emailPlaceholder: "maria@correo.com",
    phoneLabel: "Celular",
    phonePlaceholder: "(214) 555-0199",
    summaryBalance: (days: number, dueDate: string | null) =>
      dueDate ? `Saldo restante (vence el ${dueDate})` : `Saldo restante (${days} días antes)`,
    summaryDue: (pct: number) => `Pagas hoy (depósito del ${pct}%)`,
    bnplLine: (q: string) =>
      `O divide el depósito de hoy en 4 pagos sin intereses de ${q} con Afterpay, Klarna o Affirm al pagar.`,
    terms: (days: number) =>
      `Acepto los términos de TX Quince: el depósito aparta mi fecha y no es reembolsable; el saldo restante se liquida ${days} días antes del evento.`,
    cta: (amt: string) => `Apartar fecha — Pagar ${amt}`,
    ctaBusy: "Abriendo pago seguro…",
    foot: "Aceptamos Apple Pay, tarjeta, Afterpay, Klarna y Affirm.",
    waPrompt: "¿Tienes dudas primero? Escríbenos por WhatsApp ↗",
    errDate: "Elige la fecha de la quinceañera para verificar disponibilidad.",
    errTaken: "Esa fecha ya está reservada — elige otra fecha.",
    errName: "Escribe tu nombre completo.",
    errEmail: "Escribe un correo válido para enviarte tu recibo.",
    errPhone: "Escribe tu número de celular.",
    errTerms: "Marca la casilla para aceptar los términos.",
    errNet: "No pudimos abrir el pago seguro. Intenta de nuevo.",
  },
} as const;

/**
 * PaymentPlanShop — true e-commerce payment-plan & instant-booking section
 * placed right under the editorial homepage hero. Reads live prices from
 * PriceBookProvider, checks live date availability via /api/availability, and
 * launches tamper-proof server-priced Stripe Checkout via /api/booking/instant.
 */
export const PaymentPlanShop = forwardRef<HTMLElement>(function PaymentPlanShop(_, ref) {
  const { lang } = useSite();
  const { book } = usePriceBook();
  const c = COPY[lang];
  const uid = useId();

  const defaultTier = (TIERS.find((t) => t.recommended)?.id ?? "trio") as PublicTierId;
  const [tier, setTier] = useState<PublicTierId>(defaultTier);
  const [eventDate, setEventDate] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [takenDates, setTakenDates] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/availability")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { takenDates?: string[] } | null) => {
        if (active && Array.isArray(d?.takenDates)) {
          setTakenDates(new Set(d.takenDates));
        }
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, []);

  const quote = useMemo(() => quoteCommission(book, tier, []), [book, tier]);
  const quarterPay = quote.retainerUsd / 4;
  const minDate = useMemo(() => todayYmd(), []);
  const dateTaken = Boolean(eventDate && takenDates.has(eventDate));
  const momentsBlocked = Boolean(
    eventDate && !momentsDateAllowed(book, tier, eventDate, minDate),
  );
  const dueYmd = eventDate ? balanceDueYmd(eventDate, book.balanceDueDays) : null;
  const dueLabel = dueYmd ? formatShortDate(dueYmd, lang) : null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!eventDate || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
      setError(c.errDate);
      return;
    }
    if (dateTaken) {
      setError(c.errTaken);
      return;
    }
    if (momentsBlocked) {
      setError(c.availMoments(book.momentsSaturdayDays));
      return;
    }
    if (name.trim().length < 2) {
      setError(c.errName);
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError(c.errEmail);
      return;
    }
    if (phone.trim().length < 7) {
      setError(c.errPhone);
      return;
    }
    if (!acceptedTerms) {
      setError(c.errTerms);
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/booking/instant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tier,
          eventDate,
          name: name.trim(),
          email: email.trim().toLowerCase(),
          phone: phone.trim(),
          lang,
          acceptedTerms: true,
          quotedDepositUsd: quote.retainerUsd,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        url?: string;
        error?: string;
      };
      if (!res.ok || !data.url) {
        setError(data.error ?? c.errNet);
        setBusy(false);
        return;
      }
      window.location.assign(data.url);
    } catch {
      setError(c.errNet);
      setBusy(false);
    }
  }

  return (
    <section
      ref={ref}
      id="payment-plan"
      className="pp"
      aria-labelledby="pp-heading"
    >
      <div className="ed-wrap">
        <div className="pp-head">
          <p className="pp-eyebrow">{c.eyebrow}</p>
          <h2 id="pp-heading" className="ed-display ed-display--lg">
            {c.title}
          </h2>
          <p className="pp-sub">{c.sub(book.depositPercent)}</p>
        </div>

        <div className="pp-grid">
          {/* LEFT: Package selector cards + visual 3-step payment timeline + badges */}
          <div className="pp-col">
            <div>
              <p className="pp-step-label">{c.step1}</p>
              <div className="pp-tiers" role="radiogroup" aria-label={c.step1}>
                {TIERS.map((t) => {
                  const id = t.id as PublicTierId;
                  const q = quoteCommission(book, id, []);
                  const selected = tier === id;
                  const bullets = tierBullets(book, id).slice(0, 2);
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className="pp-tier"
                      onClick={() => {
                        setTier(id);
                        setError(null);
                      }}
                    >
                      <div className="pp-tier__top">
                        <div className="pp-tier__title-row">
                          <span className="pp-tier__name">
                            {tierNameL(book, id)[lang]}
                          </span>
                          {t.recommended ? (
                            <span className="pp-tier__badge">{c.popular}</span>
                          ) : null}
                        </div>
                        <div className="pp-tier__price-col">
                          <span className="pp-tier__price">{money(q.totalUsd)}</span>
                          <span className="pp-tier__hours">
                            {c.hours(fmtHours(q.hours))}
                          </span>
                        </div>
                      </div>
                      <ul className="pp-tier__bullets">
                        {bullets.map((b) => (
                          <li key={b.en}>{b[lang]}</li>
                        ))}
                      </ul>
                      <div className="pp-tier__bnpl">
                        <strong>{c.depositToday(money(q.retainerUsd))}</strong>{" "}
                        <span>· {c.splitShort(moneyCents(q.retainerUsd / 4))}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Visual 3-part payment plan timeline */}
            <div className="pp-timeline" aria-label="Payment plan breakdown">
              <div className="pp-tstep">
                <span className="pp-tstep__kicker">{c.t1Kicker}</span>
                <span className="pp-tstep__amount">{money(quote.retainerUsd)}</span>
                <p className="pp-tstep__desc">
                  {c.t1Desc(book.depositPercent, moneyCents(quarterPay))}
                </p>
              </div>
              <div className="pp-tstep">
                <span className="pp-tstep__kicker">{c.t2Kicker}</span>
                <span className="pp-tstep__amount">{money(quote.balanceUsd)}</span>
                <p className="pp-tstep__desc">{c.t2Desc(book.balanceDueDays)}</p>
              </div>
              <div className="pp-tstep">
                <span className="pp-tstep__kicker">{c.t3Kicker}</span>
                <span className="pp-tstep__amount">{c.t3Title}</span>
                <p className="pp-tstep__desc">{c.t3Desc}</p>
              </div>
            </div>

            {/* Payment badges strip */}
            <div className="pp-methods" aria-label="Accepted payment methods">
              <span className="pp-pill">Apple Pay</span>
              <span className="pp-pill pp-pill--afterpay">Afterpay</span>
              <span className="pp-pill pp-pill--klarna">Klarna</span>
              <span className="pp-pill pp-pill--affirm">Affirm</span>
              <span className="pp-pill">Visa · Mastercard · Amex</span>
              <span className="pp-methods__note">{c.securedNote}</span>
            </div>
          </div>

          {/* RIGHT: Sticky e-commerce order summary & instant checkout form */}
          <form className="pp-bag" onSubmit={onSubmit} noValidate>
            <div className="pp-bag__head">
              <h3 className="pp-bag__title">{c.bagTitle}</h3>
              <span className="pp-bag__meta">
                {tierNameL(book, tier)[lang]} · {c.hours(fmtHours(quote.hours))}
              </span>
            </div>

            <div className="pp-fields">
              <label className="pp-field" htmlFor={`${uid}-date`}>
                <span className="pp-field__label">
                  <span>{c.dateLabel}</span>
                  {eventDate && !dateTaken && !momentsBlocked ? (
                    <span className="pp-avail pp-avail--open">✓ {c.availOpen}</span>
                  ) : null}
                  {dateTaken ? (
                    <span className="pp-avail pp-avail--taken">{c.availTaken}</span>
                  ) : null}
                </span>
                <input
                  id={`${uid}-date`}
                  type="date"
                  min={minDate}
                  required
                  value={eventDate}
                  onChange={(e) => {
                    setEventDate(e.target.value);
                    setError(null);
                  }}
                  disabled={busy}
                  className="pp-input"
                />
                {momentsBlocked ? (
                  <span className="pp-avail pp-avail--taken">
                    {c.availMoments(book.momentsSaturdayDays)}
                  </span>
                ) : null}
              </label>

              <label className="pp-field" htmlFor={`${uid}-name`}>
                <span className="pp-field__label">{c.nameLabel}</span>
                <input
                  id={`${uid}-name`}
                  type="text"
                  autoComplete="name"
                  required
                  placeholder={c.namePlaceholder}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={busy}
                  className="pp-input"
                />
              </label>

              <label className="pp-field" htmlFor={`${uid}-email`}>
                <span className="pp-field__label">{c.emailLabel}</span>
                <input
                  id={`${uid}-email`}
                  type="email"
                  autoComplete="email"
                  required
                  placeholder={c.emailPlaceholder}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={busy}
                  className="pp-input"
                />
              </label>

              <label className="pp-field" htmlFor={`${uid}-phone`}>
                <span className="pp-field__label">{c.phoneLabel}</span>
                <input
                  id={`${uid}-phone`}
                  type="tel"
                  autoComplete="tel"
                  required
                  placeholder={c.phonePlaceholder}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  disabled={busy}
                  className="pp-input"
                />
              </label>
            </div>

            <div className="pp-summary" aria-live="polite">
              <div className="pp-row">
                <span>
                  {tierNameL(book, tier)[lang]} ({c.hours(fmtHours(quote.hours))})
                </span>
                <span>{money(quote.totalUsd)}</span>
              </div>
              <div className="pp-row">
                <span>{c.summaryBalance(book.balanceDueDays, dueLabel)}</span>
                <span>{money(quote.balanceUsd)}</span>
              </div>
              <div className="pp-row pp-row--due">
                <span>{c.summaryDue(book.depositPercent)}</span>
                <span>{money(quote.retainerUsd)}</span>
              </div>
              <div className="pp-bnpl-box">
                <strong>{c.bnplLine(moneyCents(quarterPay))}</strong>
              </div>
            </div>

            <label className="pp-terms" htmlFor={`${uid}-terms`}>
              <input
                id={`${uid}-terms`}
                type="checkbox"
                checked={acceptedTerms}
                onChange={(e) => setAcceptedTerms(e.target.checked)}
                disabled={busy}
              />
              <span>{c.terms(book.balanceDueDays)}</span>
            </label>

            {error ? (
              <p role="alert" className="pp-error">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              className="pp-submit"
              disabled={busy || dateTaken || momentsBlocked}
            >
              {busy ? c.ctaBusy : c.cta(money(quote.retainerUsd))}
            </button>

            <div className="pp-bag__foot">
              <span>{c.foot}</span>
              <a
                href={whatsappHref(lang)}
                target="_blank"
                rel="noopener noreferrer"
                className="pp-bag__wa"
                onClick={() => trackEvent(CONTACT_EVENT.whatsapp, "payment-plan")}
              >
                {c.waPrompt}
              </a>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
});
