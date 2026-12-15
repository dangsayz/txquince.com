"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * QuickContactBar — one-tap WhatsApp / Text / Call / Email buttons that
 * automatically log a "contact" touch on the inquiry in the background so the
 * owner never has to open "Record activity" by hand.
 */
export function QuickContactBar({
  inquiryId,
  firstName,
  mailto,
  phoneDigits,
  smsBody,
}: {
  inquiryId: string;
  firstName: string;
  mailto: string;
  phoneDigits: string | null;
  smsBody: string;
}) {
  const router = useRouter();
  const [logged, setLogged] = useState<string | null>(null);

  function logTouch(channel: string) {
    setLogged(channel);
    void fetch("/api/admin/inquiries/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        inquiry_id: inquiryId,
        kind: "contact",
        note: `Reached out via ${channel}`,
      }),
    })
      .then((res) => {
        if (res.ok) router.refresh();
      })
      .catch(() => null);
  }

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      {phoneDigits ? (
        <a
          href={`https://wa.me/${phoneDigits}?text=${encodeURIComponent(smsBody)}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => logTouch("WhatsApp")}
          className="st-btn-ghost bg-white"
        >
          WhatsApp ↗
        </a>
      ) : null}
      {phoneDigits ? (
        <a
          href={`sms:+${phoneDigits}?&body=${encodeURIComponent(smsBody)}`}
          onClick={() => logTouch("SMS")}
          className="st-btn-ghost bg-white"
        >
          Text {firstName}
        </a>
      ) : null}
      {phoneDigits ? (
        <a
          href={`tel:+${phoneDigits}`}
          onClick={() => logTouch("Phone call")}
          className="st-btn-ghost bg-white"
        >
          Call
        </a>
      ) : null}
      <a
        href={mailto}
        onClick={() => logTouch("Email")}
        className="st-btn-ghost bg-white"
      >
        Email ↗
      </a>
      {logged ? (
        <span className="text-xs text-[var(--tq-ink-mute)]">✓ Logged {logged}</span>
      ) : null}
    </div>
  );
}
