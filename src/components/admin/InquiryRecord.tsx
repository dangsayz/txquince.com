import Link from "next/link";
import type { ReactNode } from "react";
import type { InquiryActivityRow, InquiryRow } from "@/lib/clients-db";
import { formatEventDate, packageLabel } from "@/lib/booking";
import { InquiryActions } from "@/components/InquiryActions";
import { InquiryActivityPanel } from "@/components/admin/InquiryActivityPanel";
import { InquiryDepositLink, type LinkedInquiryBooking } from "@/components/admin/InquiryDepositLink";
import { QuickContactBar } from "@/components/admin/QuickContactBar";
import { countdownLabel, dallasDateTime, daysUntil, formatPhone, hoursSince, phoneDigits, waitLabel } from "@/lib/inquiry-time";
import { venues } from "@/content/venues";
import { callScript, parsePickedRequest, scriptBookends, scriptLangFor, startTimeCheck } from "@/lib/inquiry-message";

/**
 * InquiryRecord — calm, 1-click autopilot view for /admin/inquiries/[id].
 *
 * Top of screen: ONE unified Command Card (live date open/booked badge, key
 * package/deposit facts, 1-click Deposit Link, and auto-logging WhatsApp/Text/
 * Call/Email buttons). Secondary detail (full request breakdown, phone script,
 * activity log, attribution path, and close controls) sits in neat collapsed
 * drawers so the owner is never overwhelmed.
 */

type Tone = "urgent" | "due" | "calm" | "done" | "stop";

const TONE_PILL: Record<Tone, string> = {
  urgent: "urgent",
  due: "urgent",
  calm: "",
  done: "good",
  stop: "",
};

const eyebrow = "m-0 text-[13px] font-medium uppercase leading-5 tracking-[0.08em] text-[var(--tq-ink-mute)]";

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

function parseUsd(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw.replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

export function InquiryRecord({
  inquiry,
  activity,
  now,
  linkedBooking = null,
  dateAvailable = null,
  sourceLabel = null,
  originPanel,
}: {
  inquiry: InquiryRow;
  activity: InquiryActivityRow[];
  now: Date;
  linkedBooking?: LinkedInquiryBooking | null;
  /** True when the requested event date still has open studio capacity; false when full. */
  dateAvailable?: boolean | null;
  /** Short source label (e.g. "Instagram", "Google") shown on the collapsed drawer summary. */
  sourceLabel?: string | null;
  /** The route's "Where they came from" panel (attribution + page path). */
  originPanel?: ReactNode;
}) {
  const contacts = activity.filter((row) => row.kind === "contact").sort((a, b) => b.created_at.localeCompare(a.created_at));
  const lastContact = contacts[0] ?? null;
  const nextReminder =
    activity.filter((row) => row.kind === "reminder" && !row.completed_at && row.due_at).sort((a, b) => (a.due_at ?? "").localeCompare(b.due_at ?? ""))[0] ?? null;
  const canContact = !inquiry.unsubscribed_at;
  const canSchedule = canContact && inquiry.status === "new";
  const serviceLabel = inquiry.services ? packageLabel(inquiry.services) : null;
  const eventLabel = inquiry.event_date ? formatEventDate(inquiry.event_date) : null;
  const countdown = inquiry.event_date ? countdownLabel(daysUntil(inquiry.event_date, now)) : null;
  const received = dallasDateTime(inquiry.created_at);
  const waited = waitLabel(inquiry.created_at, now);
  const venueMatch = inquiry.venue ? venues.find((v) => inquiry.venue!.toLowerCase().includes(v.venue.toLowerCase())) : undefined;
  const digits = phoneDigits(inquiry.phone);
  const name = firstName(inquiry.name);

  let tone: Tone;
  let status: string;
  let detail: string;
  if (inquiry.unsubscribed_at) {
    tone = "stop";
    status = "Unsubscribed";
    detail = "This family unsubscribed — do not send follow-ups.";
  } else if (inquiry.status === "won" || linkedBooking?.status === "paid") {
    tone = "done";
    status = "Booked";
    detail = lastContact ? `Deposit paid · Last contact ${waitLabel(lastContact.created_at, now)} ago.` : "Deposit paid — date locked in.";
  } else if (inquiry.status === "lost") {
    tone = "calm";
    status = "Closed";
    detail = [inquiry.lost_reason, inquiry.competitor_name ? `Booked ${inquiry.competitor_name}` : null].filter(Boolean).join(" · ") || "Marked closed.";
  } else if (!lastContact) {
    const h = hoursSince(inquiry.created_at, now);
    tone = h >= 24 ? "urgent" : "due";
    status = "Needs reply";
    detail = waited === "Just now" ? "Just came in — send deposit link or message in 1 tap." : `Waiting ${waited} — send deposit link or message in 1 tap.`;
  } else if (nextReminder?.due_at && new Date(nextReminder.due_at) <= now) {
    tone = "due";
    status = "Follow-up due";
    detail = `${nextReminder.note || "Follow-up"} due ${dallasDateTime(nextReminder.due_at)}.`;
  } else {
    tone = "calm";
    status = "In progress";
    detail = `Last contact ${waitLabel(lastContact.created_at, now)} ago.`;
  }

  const subject = `Your quinceañera${eventLabel ? ` on ${eventLabel}` : ""} · TX Quince`;
  const body = `Hi ${name},\n\nThank you for reaching out to TX Quince${eventLabel ? ` about ${eventLabel}` : ""}${inquiry.venue ? ` at ${inquiry.venue}` : ""}.\n\n`;
  const text = `Hi ${name}, it's Dang from TX Quince. Thank you for your inquiry${eventLabel ? ` for ${eventLabel}` : ""}!`;
  const mailto = `mailto:${inquiry.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  const picked = parsePickedRequest(inquiry.message);
  const scriptLang = picked ? scriptLangFor(picked) : "en";
  const eventLabelEs = inquiry.event_date
    ? new Date(`${inquiry.event_date.slice(0, 10)}T12:00:00Z`).toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
    : null;
  const script = picked ? callScript(picked, scriptLang === "es" ? eventLabelEs : eventLabel, scriptLang) : [];
  const bookends = scriptBookends(scriptLang, name);
  const timeCheck = picked ? startTimeCheck(picked) : null;
  const requestRows = picked
    ? ([
        ["Hours on the day", picked.hours],
        ["Team", picked.team],
        ["Extras", picked.extras.length ? picked.extras.map((e) => (e.price ? `${e.name} · ${e.price}` : e.name)).join("\n") : null],
        ["Coordinator", picked.coordinatorIncluded ? "Included" : null],
        ["City", picked.city],
        ["Venue", picked.venue],
        ["Starts", picked.startTime],
        ["Quinceañera", picked.honoree],
        ["Language", picked.language],
        ["Photo sharing", picked.sharePhotos === null ? null : picked.sharePhotos ? "Yes, some photos can be public" : "No public photos"],
        ["Signed by", picked.signedBy],
      ].filter(([, v]) => v) as [string, string][])
    : [];

  const source = [
    ["How they found us", inquiry.referral || inquiry.attribution?.source],
    ["Link tag", inquiry.attribution?.src ? `${inquiry.attribution.src}${inquiry.attribution.srcLanding ? ` · on ${inquiry.attribution.srcLanding}` : ""}` : inquiry.attribution?.ref ?? null],
    ["First page", inquiry.attribution?.source ? `${inquiry.attribution.source}${inquiry.attribution.landing ? ` → ${inquiry.attribution.landing}` : ""}` : null],
  ].filter(([, v]) => v) as [string, string][];

  const defaultDepositUsd = parseUsd(picked?.deposit) ?? (parseUsd(picked?.total) ? Math.round(parseUsd(picked?.total)! * 0.25) : 500);
  const defaultTotalUsd = parseUsd(picked?.total);

  const facts: { label: string; value: string; sub?: string | null; href?: string }[] = [
    { label: "Celebration", value: eventLabel ?? "Date to confirm", sub: countdown },
    { label: "Package", value: picked?.packageName || serviceLabel || "To confirm", sub: picked?.total ? `Total ${picked.total} · Deposit ${picked.deposit ?? `$${defaultDepositUsd}`}` : null },
    { label: "Venue", value: inquiry.venue || "To confirm", href: venueMatch ? `/venues/${venueMatch.slug}` : undefined, sub: venueMatch ? "Venue page ↗" : null },
    { label: "Budget", value: inquiry.budget_range || "Not given", sub: inquiry.phone ? formatPhone(inquiry.phone) : inquiry.email },
  ];

  const touchSummary = [
    contacts.length ? `${contacts.length} ${contacts.length === 1 ? "contact" : "contacts"}` : "No touches yet",
    sourceLabel ? `via ${sourceLabel}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <main className="mx-auto max-w-[64rem] px-4 pb-20 pt-8 sm:px-8 lg:pt-12">
      <Link href="/admin/inquiries" className="st-link -mt-2 text-[var(--tq-ink-mute)]">
        <span aria-hidden="true">←</span> All inquiries
      </Link>

      {/* Header: who, status, and instant open/booked date badge */}
      <header className="mt-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="st-h1 min-w-0 break-words">{inquiry.name}</h1>
          <span className="st-chip" data-tone={TONE_PILL[tone] || undefined}>{status}</span>
          {dateAvailable === true && eventLabel ? (
            <span className="st-chip" data-tone="good">✓ Date is OPEN</span>
          ) : null}
          {dateAvailable === false && eventLabel ? (
            <span className="st-chip" data-tone="urgent">⚠ Date is FULL</span>
          ) : null}
        </div>
        <p className="mt-2 text-sm text-[var(--tq-ink-mute)]">
          Received <time dateTime={inquiry.created_at}>{received}</time>
          <span aria-hidden> · </span>
          <span className="font-medium text-[var(--tq-ink)]">{waited === "Just now" ? "just now" : `${waited} ago`}</span>
          <span aria-hidden> · </span>
          {detail}
        </p>
      </header>

      {/* ONE unified 1-click Command Card */}
      <section aria-label="Quick actions" className="st-card mt-6 overflow-hidden">
        {/* Compact 4-fact strip */}
        <dl className="m-0 grid grid-cols-2 gap-px border-b border-[var(--tq-surface-2)] bg-[var(--tq-surface-2)] md:grid-cols-4">
          {facts.map((f) => (
            <div key={f.label} className="min-w-0 bg-white px-4 py-3.5 sm:px-5">
              <dt className="text-[12px] uppercase tracking-[0.06em] text-[var(--tq-ink-mute)]">{f.label}</dt>
              <dd className="m-0 mt-1 break-words text-[15px] font-medium leading-snug text-[var(--tq-ink)]">{f.value}</dd>
              {f.sub ? (
                f.href ? (
                  <dd className="m-0">
                    <Link href={f.href} className="mt-0.5 inline-block text-xs text-[var(--tq-ink-mute)] underline underline-offset-4 hover:text-[var(--tq-ink)]">
                      {f.sub}
                    </Link>
                  </dd>
                ) : (
                  <dd className="m-0 mt-0.5 text-xs text-[var(--tq-ink-mute)]">{f.sub}</dd>
                )
              ) : null}
            </div>
          ))}
        </dl>

        {/* Primary 1-click Deposit Link + Auto-logging Contact buttons */}
        <div className="space-y-5 px-5 py-5 sm:px-6">
          {inquiry.status !== "lost" ? (
            <InquiryDepositLink
              inquiryId={inquiry.id}
              firstName={name}
              defaultEventDate={inquiry.event_date ? inquiry.event_date.slice(0, 10) : ""}
              defaultDepositUsd={defaultDepositUsd}
              defaultTotalUsd={defaultTotalUsd}
              defaultPackageName={picked?.packageName || serviceLabel || null}
              defaultLang={scriptLang}
              phoneDigits={digits}
              unsubscribed={Boolean(inquiry.unsubscribed_at)}
              linkedBooking={linkedBooking}
              nowMs={now.getTime()}
              embedded
            />
          ) : null}

          {canContact && inquiry.status !== "lost" ? (
            <div className="border-t border-[var(--tq-surface-2)] pt-4">
              <p className="m-0 mb-2.5 text-xs font-medium uppercase tracking-[0.08em] text-[var(--tq-ink-mute)]">
                Message {name} (auto-logs contact)
              </p>
              <QuickContactBar
                inquiryId={inquiry.id}
                firstName={name}
                mailto={mailto}
                phoneDigits={digits}
                smsBody={text}
              />
            </div>
          ) : null}
        </div>
      </section>

      {/* Freeform client note surfaced cleanly if they wrote one */}
      {(picked?.note || (!picked && inquiry.message)) ? (
        <section className="st-card mt-4 px-5 py-4 sm:px-6">
          <p className={eyebrow}>Note from {name}</p>
          <blockquote className="m-0 mt-2 whitespace-pre-wrap break-words border-l-2 border-[var(--tq-ink)] pl-3.5 text-[15px] leading-6 text-[var(--tq-ink)]">
            {picked?.note ?? inquiry.message}
          </blockquote>
        </section>
      ) : null}

      {/* Secondary details tucked neatly into calm collapsed drawers */}
      <div className="mt-5 space-y-3">
        {picked ? (
          <details className="st-card group px-5 py-4 sm:px-6">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium text-[var(--tq-ink)]">
              <span>Full package request ({picked.packageName}{picked.total ? ` · ${picked.total}` : ""})</span>
              <span className="text-xs text-[var(--tq-ink-mute)] group-open:hidden">Show ▾</span>
              <span className="hidden text-xs text-[var(--tq-ink-mute)] group-open:inline">Hide ▴</span>
            </summary>
            <div className="mt-4 border-t border-[var(--tq-surface-2)] pt-4">
              {picked.total ? (
                <dl className="m-0 grid grid-cols-3 gap-px overflow-hidden rounded-[var(--tq-radius-sm)] border border-[var(--tq-surface-2)] bg-[var(--tq-surface-2)]">
                  {[
                    ["Total", picked.total],
                    [picked.depositPercent ? `Deposit · ${picked.depositPercent}%` : "Deposit", picked.deposit],
                    ["Balance", picked.balance],
                  ].map(([label, value]) => (
                    <div key={label} className="min-w-0 bg-white px-3 py-2.5 sm:px-4">
                      <dt className="text-xs text-[var(--tq-ink-mute)]">{label}</dt>
                      <dd className="m-0 mt-0.5 text-base font-medium tabular-nums sm:text-lg">{value ?? "—"}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              <dl className="m-0 mt-4 divide-y divide-[var(--tq-surface-2)] border-y border-[var(--tq-surface-2)]">
                {requestRows.map(([label, value]) => (
                  <div key={label} className="grid gap-x-4 gap-y-0.5 py-2.5 text-sm sm:grid-cols-[8.5rem_minmax(0,1fr)]">
                    <dt className="text-[var(--tq-ink-mute)]">{label}</dt>
                    <dd className="m-0 min-w-0 whitespace-pre-line break-words font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </details>
        ) : null}

        {picked && script.length > 0 ? (
          <details className="st-card group px-5 py-4 sm:px-6">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium text-[var(--tq-ink)]">
              <span>Phone script (“Say it back” · {scriptLang === "es" ? "Español" : "English"})</span>
              <span className="text-xs text-[var(--tq-ink-mute)] group-open:hidden">Open for call ▾</span>
              <span className="hidden text-xs text-[var(--tq-ink-mute)] group-open:inline">Hide ▴</span>
            </summary>
            <div className="mt-4 border-t border-[var(--tq-surface-2)] pt-4">
              {timeCheck ? (
                <p role="note" className="m-0 mb-4 rounded-[var(--tq-radius-sm)] border border-[var(--tq-ink)] bg-white px-4 py-3 text-sm leading-6">
                  <span className="font-medium">Check on the call: </span>
                  {timeCheck}
                </p>
              ) : null}
              <p lang={scriptLang} className="m-0 text-lg font-medium leading-snug">“{bookends.open}”</p>
              <ol lang={scriptLang} className="m-0 mt-4 grid list-none gap-2.5 p-0">
                {script.map((step, i) => (
                  <li key={step.topic} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 rounded-[var(--tq-radius-sm)] bg-[var(--tq-canvas)] px-4 py-3">
                    <span aria-hidden="true" className="pt-0.5 text-xs tabular-nums text-[var(--tq-ink-mute)]">{String(i + 1).padStart(2, "0")}</span>
                    <div className="min-w-0">
                      <p className={eyebrow}>{step.topic}</p>
                      <p className="m-0 mt-1 break-words text-base leading-6">{/^(You told us|Nos dijo)/.test(step.say) ? step.say : `“${step.say}”`}</p>
                    </div>
                  </li>
                ))}
              </ol>
              <p lang={scriptLang} className="m-0 mt-4 text-lg font-medium leading-snug">“{bookends.close}”</p>
            </div>
          </details>
        ) : null}

        <details className="st-card group px-5 py-4 sm:px-6">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium text-[var(--tq-ink)]">
            <span>Activity, tracking &amp; close status</span>
            <span className="text-xs text-[var(--tq-ink-mute)]">{touchSummary} ▾</span>
          </summary>
          <div className="mt-5 grid items-start gap-6 border-t border-[var(--tq-surface-2)] pt-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(18rem,1fr)]">
            <div>
              <InquiryActivityPanel inquiryId={inquiry.id} activity={activity} canSchedule={canSchedule} />
            </div>

            <aside className="grid gap-6">
              <section aria-labelledby="pipeline-title">
                <h2 id="pipeline-title" className="st-h2">Booked or closed?</h2>
                <p className="mt-1 text-sm text-[var(--tq-ink-mute)]">Paying a deposit link marks Won automatically; use this to close or mark lost.</p>
                <InquiryActions id={inquiry.id} status={inquiry.status} lostReason={inquiry.lost_reason} competitorName={inquiry.competitor_name} />
              </section>

              <section aria-labelledby="contact-title">
                <h2 id="contact-title" className="st-h2">Contact</h2>
                <dl className="mt-3 divide-y divide-[var(--tq-surface-2)] border-y border-[var(--tq-surface-2)] text-sm">
                  <div className="grid gap-1 py-2.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-3">
                    <dt className="text-[var(--tq-ink-mute)]">Email</dt>
                    <dd className="min-w-0 break-all font-medium"><a href={`mailto:${inquiry.email}`} className="hover:underline">{inquiry.email}</a></dd>
                  </div>
                  <div className="grid gap-1 py-2.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-3">
                    <dt className="text-[var(--tq-ink-mute)]">Phone</dt>
                    <dd className="font-medium tabular-nums">{inquiry.phone ? (digits ? <a href={`tel:+${digits}`} className="hover:underline">{formatPhone(inquiry.phone)}</a> : inquiry.phone) : "Not given"}</dd>
                  </div>
                  <div className="grid gap-1 py-2.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-3">
                    <dt className="text-[var(--tq-ink-mute)]">Last contact</dt>
                    <dd className="font-medium">{lastContact ? `${dallasDateTime(lastContact.created_at)} (${waitLabel(lastContact.created_at, now)} ago)` : "Not recorded"}</dd>
                  </div>
                </dl>
              </section>

              {originPanel ?? (source.length ? (
                <section aria-labelledby="source-title">
                  <h2 id="source-title" className="st-h2">Where they came from</h2>
                  <dl className="mt-3 divide-y divide-[var(--tq-surface-2)] border-y border-[var(--tq-surface-2)] text-sm">
                    {source.map(([label, value]) => (
                      <div key={label} className="grid gap-1 py-2.5 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-3">
                        <dt className="text-[var(--tq-ink-mute)]">{label}</dt>
                        <dd className="min-w-0 break-words font-medium">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ) : null)}
            </aside>
          </div>
        </details>
      </div>
    </main>
  );
}
