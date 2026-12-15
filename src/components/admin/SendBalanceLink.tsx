"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export type OpenBalanceLink = {
  booking_id: string;
  amount_cents: number;
  checkout_url: string | null;
  checkout_expires_at: string | null;
};

type Lang = "en" | "es";

function usd(cents: number) {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: cents % 100 === 0 ? 0 : 2,
  });
}

function buildBalanceSms({
  firstName,
  amountLabel,
  eventLabel,
  url,
  lang,
}: {
  firstName: string;
  amountLabel: string;
  eventLabel: string;
  url: string;
  lang: Lang;
}) {
  if (lang === "es") {
    return `Hola ${firstName}, soy Dang de TX Quince. Aquí tienes tu enlace seguro para pagar ${amountLabel} hacia tu saldo del ${eventLabel}: ${url} — Al pagar puedes usar Apple Pay, tarjeta, o dividir tu pago con Afterpay, Klarna o Affirm si calificas.`;
  }
  return `Hi ${firstName}, it's Dang from TX Quince! Here's your secure payment link for ${amountLabel} toward your balance for ${eventLabel}: ${url} — At checkout you can pay with Apple Pay, card, or split it with Afterpay, Klarna, or Affirm if you qualify.`;
}

/**
 * SendBalanceLink — 1-click "Send balance payment link" on /admin/bookings for
 * ANY paid booking (signed-agreement OR inquiry-deposit). Opens a live Stripe
 * Checkout link (Apple Pay, Card, Afterpay, Klarna, Affirm) for the full
 * remaining balance or any partial amount.
 */
export function SendBalanceLink({
  bookingId,
  firstName,
  eventDate,
  phoneDigits,
  leftCents,
  defaultLang,
  openLink = null,
  nowMs,
}: {
  bookingId: string;
  firstName: string;
  eventDate: string;
  phoneDigits?: string | null;
  leftCents: number | null;
  defaultLang: Lang;
  openLink?: OpenBalanceLink | null;
  nowMs: number;
}) {
  const router = useRouter();
  const initialAmount = leftCents && leftCents > 0 ? String(leftCents / 100) : "";
  const [amountStr, setAmountStr] = useState(initialAmount);
  const [lang, setLang] = useState<Lang>(defaultLang);
  const [busy, setBusy] = useState<"email" | "link" | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialLiveUrl =
    openLink?.checkout_url &&
    (!openLink.checkout_expires_at || Date.parse(openLink.checkout_expires_at) > nowMs + 5 * 60_000)
      ? openLink.checkout_url
      : null;

  const [result, setResult] = useState<{
    url: string;
    amountCents: number;
    emailed: boolean;
    justCreated: boolean;
  } | null>(
    initialLiveUrl && openLink
      ? { url: initialLiveUrl, amountCents: openLink.amount_cents, emailed: false, justCreated: false }
      : null,
  );

  if (leftCents === 0) return null;

  const parsedAmount = Number(amountStr.replace(/[^0-9.]/g, ""));
  const validAmount = Number.isFinite(parsedAmount) && parsedAmount >= 1;
  const amountLabel = validAmount ? usd(Math.round(parsedAmount * 100)) : "balance";

  async function generate(sendEmail: boolean) {
    if (!validAmount) {
      setError("Enter a payment amount of at least $1.");
      return;
    }
    if (leftCents !== null && Math.round(parsedAmount * 100) > leftCents) {
      setError(`That's more than the balance still due (${usd(leftCents)}).`);
      return;
    }
    setBusy(sendEmail ? "email" : "link");
    setError(null);
    try {
      const res = await fetch("/api/admin/bookings/balance-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bookingId, amountUsd: parsedAmount, lang, sendEmail }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        url?: string;
        amountCents?: number;
        emailed?: boolean;
        error?: string;
      };
      if (!res.ok || !data.url) {
        setError(data.error ?? "Could not create the balance payment link.");
        return;
      }
      setResult({
        url: data.url,
        amountCents: data.amountCents ?? Math.round(parsedAmount * 100),
        emailed: Boolean(data.emailed),
        justCreated: true,
      });
      router.refresh();
    } catch {
      setError("Could not reach the site. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function copyUrl(url: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setError("Could not copy automatically — copy the link shown below.");
    }
  }

  const prettyDate = /^\d{4}-\d{2}-\d{2}$/.test(eventDate)
    ? new Date(`${eventDate}T12:00:00Z`).toLocaleDateString(lang === "es" ? "es-MX" : "en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })
    : eventDate;

  const smsText = result
    ? buildBalanceSms({
        firstName,
        amountLabel: usd(result.amountCents),
        eventLabel: prettyDate,
        url: result.url,
        lang,
      })
    : "";

  return (
    <details className="bk-more" open={Boolean(result?.justCreated) || undefined}>
      <summary>
        <span className="font-medium">Send balance payment link</span>
        <span className="min-w-0 truncate text-[var(--tq-ink-mute)]">
          {result
            ? `Active ${usd(result.amountCents)} Stripe link ready`
            : `Apple Pay, Card, Afterpay, Klarna, Affirm${leftCents !== null ? ` · ${usd(leftCents)} left` : ""}`}
        </span>
      </summary>

      <div className="mt-3 max-w-2xl">
        <p className="m-0 text-sm text-[var(--tq-ink-mute)]">
          Creates a live Stripe Checkout link for the full balance or any partial payment — {firstName} taps straight into checkout with zero login.
        </p>

        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-[13px] text-[var(--tq-ink-mute)]">
            <span>Amount ($)</span>
            <input
              type="number"
              min={1}
              step="0.01"
              inputMode="decimal"
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              disabled={busy !== null}
              placeholder={leftCents ? String(leftCents / 100) : "500"}
              className="st-input w-40"
            />
          </label>

          {leftCents && leftCents > 0 && Math.round(parsedAmount * 100) !== leftCents ? (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setAmountStr(String(leftCents / 100))}
              className="st-btn-ghost bg-white"
            >
              Full balance ({usd(leftCents)})
            </button>
          ) : null}

          <div className="grid gap-1 text-[13px] text-[var(--tq-ink-mute)]">
            <span>Language</span>
            <div role="group" aria-label="Balance link language" className="flex gap-1.5">
              <button
                type="button"
                disabled={busy !== null}
                aria-pressed={lang === "en"}
                onClick={() => setLang("en")}
                className="st-filter"
              >
                English
              </button>
              <button
                type="button"
                disabled={busy !== null}
                aria-pressed={lang === "es"}
                onClick={() => setLang("es")}
                className="st-filter"
              >
                Español
              </button>
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => generate(true)}
            className="st-btn"
          >
            {busy === "email" ? "Creating & emailing…" : `Email ${amountLabel} payment link`}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => generate(false)}
            className="st-btn-ghost bg-white"
          >
            {busy === "link" ? "Creating link…" : "Create link to copy / text"}
          </button>
        </div>

        {result ? (
          <div role="status" className="mt-4 rounded-[var(--tq-radius-sm)] border border-[var(--tq-surface-2)] bg-[var(--tq-canvas)] p-4">
            <p className="m-0 text-sm font-medium text-[var(--tq-ink)]">
              {result.justCreated
                ? result.emailed
                  ? `✓ Emailed ${usd(result.amountCents)} Stripe balance link to ${firstName}.`
                  : `✓ Live ${usd(result.amountCents)} Stripe balance link ready (valid 23 hours).`
                : `Active ${usd(result.amountCents)} Stripe balance link ready:`}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => copyUrl(result.url)} className="st-btn">
                {copied ? "Copied ✓" : "Copy payment link"}
              </button>
              {phoneDigits ? (
                <a href={`sms:+${phoneDigits}?&body=${encodeURIComponent(smsText)}`} className="st-btn-ghost bg-white">
                  Text payment link
                </a>
              ) : null}
              {phoneDigits ? (
                <a
                  href={`https://wa.me/${phoneDigits}?text=${encodeURIComponent(smsText)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="st-btn-ghost bg-white"
                >
                  WhatsApp link ↗
                </a>
              ) : null}
              <a
                href={result.url}
                target="_blank"
                rel="noopener noreferrer"
                className="st-btn-ghost bg-white"
              >
                Open checkout ↗
              </a>
            </div>
            <p className="m-0 mt-3 break-all text-xs text-[var(--tq-ink-mute)]">{result.url}</p>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="mt-3 text-sm text-[var(--tq-status-down)]">
            {error}
          </p>
        ) : null}
      </div>
    </details>
  );
}
