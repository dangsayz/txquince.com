"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useSite } from "@/components/txq/state";
import { usePriceBook } from "@/components/PriceBookProvider";
import { TIERS, money, tierNameL } from "@/components/txq/data";
import {
  momentsDateAllowed,
  quoteCommission,
  type PublicTierId,
} from "@/lib/commission";
import { balanceDueYmd } from "@/lib/account";
import "./payment-plan-shop.css";

const DISMISS_KEY = "txq_pay_nudge_collapsed";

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
    ribbonText: (pct: number) => `Split your ${pct}% deposit in 4 interest-free payments`,
    ribbonBtn: "Quick pay →",
    pillLabel: "Pay in 4 · Klarna · Afterpay",
    pillAria: "Open quick deposit payment options",
    closeAria: "Collapse payment options",
    nudgeEyebrow: "Flexible payments",
    nudgeTitle: "Want to pay with Klarna or Afterpay today?",
    nudgeBody: (pct: number) =>
      `Lock in her date with ${pct}% down — or 4 interest-free payments. Instant Stripe receipt included.`,
    nudgeCta: "Quick pay deposit →",
    cardEyebrow: "Quick deposit",
    cardTitle: "Lock in her date in 30 seconds",
    pkgLabel: "Package",
    todayLabel: (pct: number) => `Today (${pct}% deposit)`,
    splitNote: (q: string, bal: string, due: string | null, days: number) =>
      `Or 4 × ${q} w/ Klarna, Afterpay or Affirm · Rest (${bal}) due ${due ?? `${days} days before`}`,
    dateLabel: "Quinceañera date",
    availOpen: "Available",
    availTaken: "Date booked",
    availMoments: (days: number) =>
      `Just the Moments books Saturdays within ${days} days`,
    nameLabel: "Full name",
    namePlaceholder: "Maria Garcia",
    emailLabel: "Email (for receipt)",
    emailPlaceholder: "maria@email.com",
    phoneLabel: "Mobile",
    phonePlaceholder: "(214) 555-0199",
    terms: (days: number) =>
      `Deposit locks my date & is non-refundable; remaining balance due ${days} days before.`,
    cta: (amt: string) => `Pay ${amt} deposit →`,
    ctaBusy: "Opening checkout…",
    foot: "Apple Pay, Card, Klarna, Afterpay & Affirm · Instant receipt & dashboard.",
    fullFormLink: "Need custom hours or add-ons? Full booking form ↓",
    errDate: "Pick her quinceañera date.",
    errTaken: "That date is booked — pick another.",
    errName: "Enter your full name.",
    errEmail: "Enter a valid email for your receipt.",
    errPhone: "Enter a mobile number.",
    errTerms: "Accept the booking terms to continue.",
    errNet: "Could not open checkout. Please try again.",
  },
  es: {
    ribbonText: (pct: number) => `Divide tu depósito del ${pct}% en 4 pagos sin intereses`,
    ribbonBtn: "Pago rápido →",
    pillLabel: "Paga en 4 · Klarna · Afterpay",
    pillAria: "Abrir opciones de pago rápido",
    closeAria: "Minimizar opciones de pago",
    nudgeEyebrow: "Pagos flexibles",
    nudgeTitle: "¿Quieres pagar con Klarna o Afterpay hoy?",
    nudgeBody: (pct: number) =>
      `Aparta su fecha con ${pct}% — o 4 pagos sin intereses. Recibo inmediato de Stripe incluido.`,
    nudgeCta: "Pagar depósito →",
    cardEyebrow: "Depósito rápido",
    cardTitle: "Aparta su fecha en 30 segundos",
    pkgLabel: "Paquete",
    todayLabel: (pct: number) => `Hoy (${pct}% depósito)`,
    splitNote: (q: string, bal: string, due: string | null, days: number) =>
      `O 4 × ${q} con Klarna, Afterpay o Affirm · Resto (${bal}) vence ${due ?? `${days} días antes`}`,
    dateLabel: "Fecha de los XV",
    availOpen: "Disponible",
    availTaken: "Fecha reservada",
    availMoments: (days: number) =>
      `Los Momentos reserva sábados dentro de ${days} días`,
    nameLabel: "Nombre completo",
    namePlaceholder: "María García",
    emailLabel: "Correo (para tu recibo)",
    emailPlaceholder: "maria@correo.com",
    phoneLabel: "Celular",
    phonePlaceholder: "(214) 555-0199",
    terms: (days: number) =>
      `El depósito aparta mi fecha y no es reembolsable; el resto se liquida ${days} días antes.`,
    cta: (amt: string) => `Pagar depósito de ${amt} →`,
    ctaBusy: "Abriendo pago…",
    foot: "Apple Pay, tarjeta, Klarna, Afterpay y Affirm · Recibo y panel al instante.",
    fullFormLink: "¿Buscas horas extra o adicionales? Formulario completo ↓",
    errDate: "Elige la fecha de la quinceañera.",
    errTaken: "Esa fecha está reservada — elige otra.",
    errName: "Escribe tu nombre completo.",
    errEmail: "Escribe un correo válido para tu recibo.",
    errPhone: "Escribe tu celular.",
    errTerms: "Acepta los términos para continuar.",
    errNet: "No pudimos abrir el pago. Intenta de nuevo.",
  },
} as const;

/**
 * Whisper-thin 1-line strip right underneath the Hero so the portfolio/venues
 * breathe immediately, while giving moms a 1-tap path to open the quick-pay
 * pop-out.
 */
export function PaymentPlanRibbon({ onOpen }: { onOpen: () => void }) {
  const { lang } = useSite();
  const { book } = usePriceBook();
  const c = COPY[lang];

  return (
    <div id="payment-plan" className="pp-ribbon" role="region" aria-label={c.nudgeEyebrow}>
      <div className="ed-wrap pp-ribbon__in">
        <div className="pp-ribbon__left">
          <p className="pp-ribbon__text">{c.ribbonText(book.depositPercent)}</p>
          <span className="pp-ribbon__pills" aria-hidden="true">
            <span className="pp-chip pp-chip--afterpay">Afterpay</span>
            <span className="pp-chip pp-chip--klarna">Klarna</span>
            <span className="pp-chip pp-chip--affirm">Affirm</span>
            <span className="pp-chip">Apple Pay</span>
          </span>
        </div>
        <button type="button" className="pp-ribbon__btn" onClick={onOpen}>
          {c.ribbonBtn}
        </button>
      </div>
    </div>
  );
}

export type PopoutMode = "pill" | "nudge" | "checkout";

/**
 * Always-there collapsible floating pop-out widget:
 *  - "pill": quiet floating capsule ("Pay in 4 · Klarna · Afterpay ▴")
 *  - "nudge": soft pop-out reminder card (opens gently once per session,
 *    collapses back into the pill on × — never disappears permanently)
 *  - "checkout": compact 30-second instant Stripe Checkout card (Apple Pay,
 *    Card, Klarna, Afterpay, Affirm) with immediate receipt + balance dashboard.
 */
export function PaymentPlanPopout({
  mode,
  onModeChange,
  hidden = false,
}: {
  mode: PopoutMode;
  onModeChange: (next: PopoutMode) => void;
  hidden?: boolean;
}) {
  const { lang, homeHref } = useSite();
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
  const [availLoaded, setAvailLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aboveWa, setAboveWa] = useState(false);
  const hasAutoNudgedRef = useRef(false);

  // Sit cleanly above WhatsAppFloat once the visitor scrolls past the hero.
  useEffect(() => {
    const onScroll = () => setAboveWa(window.scrollY > window.innerHeight * 0.7);
    const id = requestAnimationFrame(onScroll);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  // Gently pop out the soft reminder once per session after 2.8s if still collapsed.
  useEffect(() => {
    if (hasAutoNudgedRef.current || mode !== "pill") return;
    let dismissed = false;
    try {
      dismissed = sessionStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      dismissed = false;
    }
    if (dismissed) {
      hasAutoNudgedRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      hasAutoNudgedRef.current = true;
      onModeChange("nudge");
    }, 2800);
    return () => window.clearTimeout(timer);
  }, [mode, onModeChange]);

  // Fetch taken dates lazily the first time checkout opens.
  useEffect(() => {
    if (mode !== "checkout" || availLoaded) return;
    let active = true;
    fetch("/api/availability")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { takenDates?: string[] } | null) => {
        if (active) {
          if (Array.isArray(d?.takenDates)) setTakenDates(new Set(d.takenDates));
          setAvailLoaded(true);
        }
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, [mode, availLoaded]);

  // Esc collapses back to the quiet pill.
  useEffect(() => {
    if (mode === "pill") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") collapseToPill();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  function collapseToPill() {
    hasAutoNudgedRef.current = true;
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore storage errors */
    }
    setError(null);
    onModeChange("pill");
  }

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

  const isHidden = hidden && mode !== "checkout";

  return (
    <div
      className="pp-pop"
      data-mode={mode}
      data-above-wa={aboveWa}
      data-hidden={isHidden}
      aria-hidden={isHidden || undefined}
      inert={isHidden || undefined}
    >
      {mode === "pill" ? (
        <button
          type="button"
          className="pp-trigger"
          aria-expanded="false"
          aria-label={c.pillAria}
          onClick={() => onModeChange("checkout")}
        >
          <span className="pp-trigger__dot" aria-hidden="true" />
          <span>{c.pillLabel}</span>
          <span className="pp-trigger__chev" aria-hidden="true">▴</span>
        </button>
      ) : null}

      {mode === "nudge" ? (
        <aside className="pp-nudge" aria-label={c.nudgeEyebrow}>
          <button
            type="button"
            className="pp-close"
            aria-label={c.closeAria}
            onClick={collapseToPill}
          >
            <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true">
              <path d="M1 1l12 12M13 1 1 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
          <p className="pp-nudge__eyebrow">{c.nudgeEyebrow}</p>
          <p className="pp-nudge__title">{c.nudgeTitle}</p>
          <p className="pp-nudge__body">{c.nudgeBody(book.depositPercent)}</p>
          <div className="pp-ribbon__pills" aria-hidden="true">
            <span className="pp-chip pp-chip--klarna">Klarna</span>
            <span className="pp-chip pp-chip--afterpay">Afterpay</span>
            <span className="pp-chip pp-chip--affirm">Affirm</span>
            <span className="pp-chip">Apple Pay</span>
          </div>
          <button
            type="button"
            className="pp-nudge__cta"
            onClick={() => onModeChange("checkout")}
          >
            {c.nudgeCta}
          </button>
        </aside>
      ) : null}

      {mode === "checkout" ? (
        <form
          className="pp-card"
          onSubmit={onSubmit}
          noValidate
          aria-label={c.cardTitle}
        >
          <button
            type="button"
            className="pp-close"
            aria-label={c.closeAria}
            onClick={collapseToPill}
          >
            <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true">
              <path d="M1 1l12 12M13 1 1 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>

          <div className="pp-card__head">
            <p className="pp-card__eyebrow">{c.cardEyebrow}</p>
            <p className="pp-card__title">{c.cardTitle}</p>
          </div>

          <div className="pp-fields">
            <label className="pp-field" htmlFor={`${uid}-tier`}>
              <span className="pp-field__label">{c.pkgLabel}</span>
              <select
                id={`${uid}-tier`}
                className="pp-select"
                value={tier}
                disabled={busy}
                onChange={(e) => {
                  setTier(e.target.value as PublicTierId);
                  setError(null);
                }}
              >
                {TIERS.map((t) => {
                  const id = t.id as PublicTierId;
                  const q = quoteCommission(book, id, []);
                  return (
                    <option key={id} value={id}>
                      {tierNameL(book, id)[lang]} — {money(q.totalUsd)} ({money(q.retainerUsd)} dep.)
                    </option>
                  );
                })}
              </select>
            </label>

            <div className="pp-summary-strip" aria-live="polite">
              <div className="pp-summary-strip__main">
                <span>{c.todayLabel(book.depositPercent)}</span>
                <span>{money(quote.retainerUsd)}</span>
              </div>
              <span className="pp-summary-strip__sub">
                {c.splitNote(
                  moneyCents(quarterPay),
                  money(quote.balanceUsd),
                  dueLabel,
                  book.balanceDueDays,
                )}
              </span>
            </div>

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

          <div className="pp-card__foot">
            <span>{c.foot}</span>
            <a
              href={homeHref("#commissions")}
              className="pp-card__link"
              onClick={collapseToPill}
            >
              {c.fullFormLink}
            </a>
          </div>
        </form>
      ) : null}
    </div>
  );
}
