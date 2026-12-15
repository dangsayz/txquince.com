"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { PublicTierId } from "@/lib/commission";
import {
  BOOK_LINK_TIER_OPTIONS,
  buildSignAndBookSms,
  buildSignAndBookUrl,
  type BookLinkLang,
} from "@/lib/inquiry-book-link";

/**
 * InquiryBookLink — owner one-click panel on /admin/inquiries/[id] to send a
 * family their private "Sign & book" link (/account/book or /es/cuenta/reservar).
 *
 * Once they sign their agreement there, they appear in /admin/bookings where
 * approving unlocks deposit checkout (Card, Afterpay, Klarna, Affirm) + their
 * full client dashboard.
 */
export function InquiryBookLink({
  inquiryId,
  firstName,
  eventLabelEn,
  eventLabelEs,
  phoneDigits,
  siteUrl,
  defaultLang,
  defaultTier,
}: {
  inquiryId: string;
  firstName: string;
  eventLabelEn?: string | null;
  eventLabelEs?: string | null;
  phoneDigits?: string | null;
  siteUrl: string;
  defaultLang: BookLinkLang;
  defaultTier: PublicTierId | null;
}) {
  const router = useRouter();
  const [lang, setLang] = useState<BookLinkLang>(defaultLang);
  const [tier, setTier] = useState<PublicTierId | "">(defaultTier ?? "");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ url: string; emailed: boolean } | null>(null);

  const selectedTier: PublicTierId | null = tier === "" ? null : tier;
  const url = buildSignAndBookUrl({ siteUrl, lang, tier: selectedTier });
  const smsBody = buildSignAndBookSms({
    firstName,
    eventLabel: lang === "es" ? eventLabelEs ?? eventLabelEn : eventLabelEn,
    url,
    lang,
  });

  async function sendEmail() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/inquiries/book-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: inquiryId, lang, tier: selectedTier }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; url?: string; emailed?: boolean; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not send the booking link.");
        return;
      }
      setSent({ url: data.url ?? url, emailed: Boolean(data.emailed) });
      router.refresh();
    } catch {
      setError("Could not send the booking link. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function copyLink() {
    setError(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setError("Could not copy automatically — copy the link shown below.");
    }
  }

  return (
    <section aria-labelledby="book-link-title" className="st-card mt-6 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="book-link-title" className="st-h2">Send sign &amp; book link</h2>
        <span className="text-[13px] font-medium text-[var(--tq-ink-mute)]">Card · Afterpay · Klarna · Affirm</span>
      </div>
      <p className="mt-1 max-w-[44rem] text-sm text-[var(--tq-ink-mute)]">
        Sends {firstName} to sign her agreement and unlock her client dashboard. Once you approve it in{" "}
        <a href="/admin/bookings" className="underline underline-offset-4 hover:text-[var(--tq-ink)]">Bookings</a>, she can pay just her deposit by card or split it with Afterpay, Klarna, or Affirm.
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-[13px] text-[var(--tq-ink-mute)]">
          <span>Package</span>
          <select
            value={tier}
            onChange={(e) => setTier(e.target.value as PublicTierId | "")}
            disabled={busy}
            className="st-input"
          >
            <option value="">Let them pick</option>
            {BOOK_LINK_TIER_OPTIONS.map((o) => (
              <option key={o.id} value={o.id}>{o.label}</option>
            ))}
          </select>
        </label>

        <div className="grid gap-1 text-[13px] text-[var(--tq-ink-mute)]">
          <span>Language</span>
          <div role="group" aria-label="Booking link language" className="flex gap-1.5">
            <button
              type="button"
              disabled={busy}
              aria-pressed={lang === "en"}
              onClick={() => setLang("en")}
              className="st-filter"
            >
              English
            </button>
            <button
              type="button"
              disabled={busy}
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
        <button type="button" disabled={busy} onClick={sendEmail} className="st-btn">
          {busy ? "Sending…" : `Email sign & book link`}
        </button>
        <button type="button" disabled={busy} onClick={copyLink} className="st-btn-ghost bg-white">
          {copied ? "Copied ✓" : "Copy link"}
        </button>
        {phoneDigits ? (
          <a href={`sms:+${phoneDigits}?&body=${encodeURIComponent(smsBody)}`} className="st-btn-ghost bg-white">
            Text link
          </a>
        ) : null}
        {phoneDigits ? (
          <a
            href={`https://wa.me/${phoneDigits}?text=${encodeURIComponent(smsBody)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="st-btn-ghost bg-white"
          >
            WhatsApp link ↗
          </a>
        ) : null}
      </div>

      <p className="mt-3 break-all text-[13px] text-[var(--tq-ink-mute)]">
        Link:{" "}
        <a href={url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-[var(--tq-ink)]">
          {url}
        </a>
      </p>

      {sent ? (
        <div role="status" className="mt-3 rounded-[var(--tq-radius-sm)] bg-[var(--tq-canvas)] px-4 py-3 text-sm text-[var(--tq-ink)]">
          {sent.emailed
            ? `✓ Emailed the sign & book link to ${firstName} and logged contact.`
            : "Link ready (email not sent — check Resend config, or use Copy / Text link above)."}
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
