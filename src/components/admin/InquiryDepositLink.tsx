"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { BookLinkLang } from "@/lib/inquiry-book-link";

export type LinkedInquiryBooking = {
  id: string;
  status: string;
  eventDate: string;
  depositCents: number;
  totalUsd: number | null;
  checkoutUrl: string | null;
  checkoutExpiresAt: string | null;
};

function money(usdAmount: number) {
  return usdAmount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: usdAmount % 1 === 0 ? 0 : 2,
  });
}

function buildDepositSms({
  firstName,
  depositLabel,
  eventLabel,
  url,
  lang,
}: {
  firstName: string;
  depositLabel: string;
  eventLabel?: string | null;
  url: string;
  lang: BookLinkLang;
}) {
  if (lang === "es") {
    return `Hola ${firstName}, soy Dang de TX Quince. Aquí tienes tu enlace seguro para pagar tu depósito de ${depositLabel} y apartar tu fecha${eventLabel ? ` (${eventLabel})` : ""}: ${url} — Al pagar puedes usar Apple Pay, tarjeta, o dividir tu depósito con Afterpay, Klarna o Affirm si calificas.`;
  }
  return `Hi ${firstName}, it's Dang from TX Quince! Here's your secure payment link for your ${depositLabel} deposit to lock in your date${eventLabel ? ` (${eventLabel})` : ""}: ${url} — At checkout you can pay with Apple Pay, card, or split it with Afterpay, Klarna, or Affirm if you qualify.`;
}

/**
 * InquiryDepositLink — 1-click "Send deposit payment link" directly on an
 * inquiry (/admin/inquiries/[id]).
 *
 * Creates a booking + live Stripe Checkout Session for ONLY the deposit amount
 * so the client goes straight to Stripe Checkout (Apple Pay, Card, Afterpay,
 * Klarna, Affirm) with zero login or re-entering info.
 */
export function InquiryDepositLink({
  inquiryId,
  firstName,
  defaultEventDate,
  defaultDepositUsd,
  defaultTotalUsd,
  defaultPackageName,
  defaultLang,
  phoneDigits,
  unsubscribed = false,
  linkedBooking = null,
  nowMs,
}: {
  inquiryId: string;
  firstName: string;
  defaultEventDate: string;
  defaultDepositUsd: number;
  defaultTotalUsd: number | null;
  defaultPackageName: string | null;
  defaultLang: BookLinkLang;
  phoneDigits?: string | null;
  unsubscribed?: boolean;
  linkedBooking?: LinkedInquiryBooking | null;
  nowMs: number;
}) {
  const router = useRouter();
  const [eventDate, setEventDate] = useState(linkedBooking?.eventDate || defaultEventDate);
  const [depositStr, setDepositStr] = useState(
    String(linkedBooking ? Math.round(linkedBooking.depositCents / 100) : defaultDepositUsd),
  );
  const [totalStr, setTotalStr] = useState(
    linkedBooking?.totalUsd ? String(linkedBooking.totalUsd) : defaultTotalUsd ? String(defaultTotalUsd) : "",
  );
  const [lang, setLang] = useState<BookLinkLang>(defaultLang);
  const [busy, setBusy] = useState<"email" | "link" | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialLiveUrl =
    linkedBooking?.status === "pending_payment" &&
    linkedBooking.checkoutUrl &&
    (!linkedBooking.checkoutExpiresAt || Date.parse(linkedBooking.checkoutExpiresAt) > nowMs + 5 * 60_000)
      ? linkedBooking.checkoutUrl
      : null;

  const [result, setResult] = useState<{
    url: string;
    depositCents: number;
    emailed: boolean;
    justCreated: boolean;
  } | null>(
    initialLiveUrl && linkedBooking
      ? { url: initialLiveUrl, depositCents: linkedBooking.depositCents, emailed: false, justCreated: false }
      : null,
  );

  if (linkedBooking && (linkedBooking.status === "paid" || linkedBooking.status === "payment_review")) {
    return (
      <section aria-labelledby="deposit-link-title" className="st-card mt-6 px-5 py-5 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="deposit-link-title" className="st-h2">
              {linkedBooking.status === "paid" ? "✓ Deposit paid" : "Payment received — review needed"}
            </h2>
            <p className="mt-1 text-sm text-[var(--tq-ink-mute)]">
              {money(linkedBooking.depositCents / 100)} deposit on record for {linkedBooking.eventDate}.
            </p>
          </div>
          <Link href={`/admin/bookings#${linkedBooking.id}`} className="st-btn">
            View in Bookings →
          </Link>
        </div>
      </section>
    );
  }

  const parsedDeposit = Number(depositStr.replace(/[^0-9.]/g, ""));
  const parsedTotal = totalStr.trim() ? Number(totalStr.replace(/[^0-9.]/g, "")) : null;
  const depositLabel = Number.isFinite(parsedDeposit) && parsedDeposit >= 1 ? money(parsedDeposit) : "deposit";

  async function generate(sendEmail: boolean) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
      setError("Pick an event date first.");
      return;
    }
    if (!Number.isFinite(parsedDeposit) || parsedDeposit < 1) {
      setError("Enter a deposit amount (at least $1).");
      return;
    }
    setBusy(sendEmail ? "email" : "link");
    setError(null);
    try {
      const res = await fetch("/api/admin/inquiries/deposit-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: inquiryId,
          eventDate,
          depositUsd: parsedDeposit,
          totalUsd: parsedTotal && Number.isFinite(parsedTotal) && parsedTotal >= parsedDeposit ? parsedTotal : null,
          packageName: defaultPackageName,
          lang,
          sendEmail,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        url?: string;
        depositCents?: number;
        emailed?: boolean;
        error?: string;
      };
      if (!res.ok || !data.url) {
        setError(data.error ?? "Could not create the payment link.");
        return;
      }
      setResult({
        url: data.url,
        depositCents: data.depositCents ?? Math.round(parsedDeposit * 100),
        emailed: Boolean(data.emailed),
        justCreated: true,
      });
      router.refresh();
    } catch {
      setError("Could not create the payment link. Check your connection and try again.");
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

  const prettyEventDate = /^\d{4}-\d{2}-\d{2}$/.test(eventDate)
    ? new Date(`${eventDate}T12:00:00Z`).toLocaleDateString(lang === "es" ? "es-MX" : "en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })
    : null;

  const smsText = result
    ? buildDepositSms({
        firstName,
        depositLabel: money(result.depositCents / 100),
        eventLabel: prettyEventDate,
        url: result.url,
        lang,
      })
    : "";

  return (
    <section aria-labelledby="deposit-link-title" className="st-card mt-6 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="deposit-link-title" className="st-h2">Send deposit payment link</h2>
        <span className="text-[13px] font-medium text-[var(--tq-ink-mute)]">
          Apple Pay · Card · Afterpay · Klarna · Affirm
        </span>
      </div>
      <p className="mt-1 max-w-[46rem] text-sm text-[var(--tq-ink-mute)]">
        Opens a live Stripe Checkout link for <strong>just the deposit</strong> — {firstName} taps straight into checkout with zero login. Once she pays, her booking marks <strong>Paid</strong> and you get notified immediately.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="grid gap-1 text-[13px] text-[var(--tq-ink-mute)]">
          <span>Event date</span>
          <input
            type="date"
            value={eventDate}
            onChange={(e) => setEventDate(e.target.value)}
            disabled={busy !== null}
            className="st-input"
          />
        </label>

        <label className="grid gap-1 text-[13px] text-[var(--tq-ink-mute)]">
          <span>Deposit now ($)</span>
          <input
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={depositStr}
            onChange={(e) => setDepositStr(e.target.value)}
            disabled={busy !== null}
            placeholder="500"
            className="st-input"
          />
        </label>

        <label className="grid gap-1 text-[13px] text-[var(--tq-ink-mute)]">
          <span>Package total ($)</span>
          <input
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={totalStr}
            onChange={(e) => setTotalStr(e.target.value)}
            disabled={busy !== null}
            placeholder="Optional"
            className="st-input"
          />
        </label>

        <div className="grid gap-1 text-[13px] text-[var(--tq-ink-mute)]">
          <span>Language</span>
          <div role="group" aria-label="Payment link language" className="flex gap-1.5">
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

      <div className="mt-4 flex flex-wrap gap-3">
        {!unsubscribed ? (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => generate(true)}
            className="st-btn"
          >
            {busy === "email" ? "Creating & emailing…" : `Email ${depositLabel} deposit link`}
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => generate(false)}
          className={unsubscribed ? "st-btn" : "st-btn-ghost bg-white"}
        >
          {busy === "link" ? "Creating link…" : "Create link to copy / text"}
        </button>
      </div>

      {result ? (
        <div role="status" className="mt-4 rounded-[var(--tq-radius-sm)] border border-[var(--tq-surface-2)] bg-[var(--tq-canvas)] p-4">
          <p className="m-0 text-sm font-medium text-[var(--tq-ink)]">
            {result.justCreated
              ? result.emailed
                ? `✓ Emailed ${money(result.depositCents / 100)} Stripe deposit link to ${firstName}.`
                : `✓ Live ${money(result.depositCents / 100)} Stripe deposit link ready (valid 24 hours).`
              : `Active ${money(result.depositCents / 100)} Stripe deposit link ready:`}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => copyUrl(result.url)}
              className="st-btn"
            >
              {copied ? "Copied ✓" : "Copy payment link"}
            </button>
            {phoneDigits ? (
              <a
                href={`sms:+${phoneDigits}?&body=${encodeURIComponent(smsText)}`}
                className="st-btn-ghost bg-white"
              >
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
          <p className="m-0 mt-3 break-all text-xs text-[var(--tq-ink-mute)]">
            {result.url}
          </p>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-sm text-[var(--tq-status-down)]">
          {error}
        </p>
      ) : null}
    </section>
  );
}
