/**
 * /api/inquiry — the ONLY backend. (LAW: owned capture)
 *
 * Flow: parse → honeypot → best-effort rate limit → Turnstile (primary gate) →
 * server-side zod validation → insert to Supabase (service role, RLS-locked) →
 * two Resend emails → JSON success. The client then redirects to /thank-you and
 * fires the inquiry_submitted analytics event.
 *
 * Never trust the client: every field is re-validated here.
 */
import { NextResponse, type NextRequest } from "next/server";
import {
  inquirySchema,
  budgetStoredText,
  HONEYPOT_FIELD,
  TURNSTILE_FIELD,
} from "@/lib/inquiry";
import { getDb, isDbConfigured } from "@/lib/db";
import { verifyTurnstile } from "@/lib/turnstile";
import { sendOperatorEmail, sendInquirerEmail } from "@/lib/resend";
import { sanitizeAttribution } from "@/lib/attribution";
import { clientIp } from "@/lib/client-ip";
import { rateLimiter } from "@/lib/rate-limit";
import { getPriceBook } from "@/lib/pricing";
import { momentsDateAllowed, quoteCommission } from "@/lib/commission";
import { tierName } from "@/lib/price-text";
import { getTakenEventDates } from "@/lib/clients-db";
import { inquiryPayUrl } from "@/lib/pay-link";
import { getSiteUrl } from "@/lib/site-url";
import { todayInDallas } from "@/lib/plan";
import { BUDGET_FOR_TIER, describeInquiryPackage, inquiryPackageSchema, servicesForTier } from "@/lib/inquiry-package";

// Always run server-side at request time.
export const dynamic = "force-dynamic";

// Per-IP limit: Workers Rate Limiting binding in production, in-memory in
// dev (src/lib/rate-limit.ts). Turnstile remains the primary gate.
const rateLimited = rateLimiter("inquiry");

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }

  // 1) Honeypot — a filled hidden field means a bot. Pretend success (don't tip off).
  const honeypot = body[HONEYPOT_FIELD];
  if (typeof honeypot === "string" && honeypot.trim() !== "") {
    return NextResponse.json({ ok: true });
  }

  // 2) Best-effort rate limit (Turnstile is the primary gate).
  const ip = clientIp(req);
  if (await rateLimited(ip)) {
    return NextResponse.json(
      { ok: false, error: "Too many requests. Please try again in a minute." },
      { status: 429 },
    );
  }

  // 3) Turnstile — primary abuse gate, verified BEFORE any DB write.
  const token =
    (typeof body[TURNSTILE_FIELD] === "string"
      ? (body[TURNSTILE_FIELD] as string)
      : undefined) ??
    (typeof body["turnstileToken"] === "string"
      ? (body["turnstileToken"] as string)
      : undefined);
  const turnstile = await verifyTurnstile(token, ip);
  if (!turnstile.ok) {
    return NextResponse.json(
      { ok: false, error: "Verification failed. Please refresh and try again." },
      { status: 403 },
    );
  }

  // 4) Server-side validation (never trust the client). A package-picker
  // request carries its package, and the server derives services and budget
  // from it (below), so validate with those derived keys rather than whatever
  // placeholder the browser sent: a budget key the picker no longer knows must
  // never be able to turn every homepage request away.
  const pkgPick = body.package !== undefined ? inquiryPackageSchema.safeParse(body.package) : null;
  const parsed = inquirySchema.safeParse(
    pkgPick?.success
      ? { ...body, services: servicesForTier(pkgPick.data.tier, pkgPick.data.add_ons), budget_range: BUDGET_FOR_TIER[pkgPick.data.tier] }
      : body,
  );
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return NextResponse.json(
      { ok: false, error: "Please check the highlighted fields.", fieldErrors },
      { status: 422 },
    );
  }
  const book = await getPriceBook();
  let fields = parsed.data;

  // From the homepage package picker: re-validate and re-price the family's
  // picks on the server; the summary (not any client total) goes in the message.
  if (body.package !== undefined) {
    const pkg = pkgPick!;
    if (!pkg.success || !fields.event_date) {
      return NextResponse.json(
        { ok: false, error: "Please check your package choices and date, then try again." },
        { status: 422 },
      );
    }
    // Just the Moments takes a Saturday only within the window (book.momentsSaturdayDays).
    if (!momentsDateAllowed(book, pkg.data.tier, fields.event_date, todayInDallas())) {
      return NextResponse.json(
        {
          ok: false,
          error: `Just the Moments can be booked on a Saturday only within ${book.momentsSaturdayDays} days of the date. Pick a Friday or Sunday, or another package.`,
        },
        { status: 422 },
      );
    }
    fields = {
      ...fields,
      services: servicesForTier(pkg.data.tier, pkg.data.add_ons),
      budget_range: BUDGET_FOR_TIER[pkg.data.tier],
      message: describeInquiryPackage(
        pkg.data,
        {
          name: fields.name,
          email: fields.email,
          phone: fields.phone ?? "",
          eventDate: fields.event_date,
          note: fields.message ?? "",
        },
        book,
      ),
    };
  }

  // Budget arrives as a stable key; store/email it as priced text from the live book.
  const data = { ...fields, budget_range: budgetStoredText(fields.budget_range, book) };

  // 5) Insert to Supabase (service role; RLS blocks anon entirely).
  if (!isDbConfigured()) {
    console.error("[inquiry] Supabase not configured — cannot save lead.");
    return NextResponse.json(
      { ok: false, error: "We couldn't save your inquiry. Please try again shortly." },
      { status: 500 },
    );
  }

  let insertedId: string | null = null;
  try {
    const db = getDb();
    const { data: inserted, error } = await db
      .from("inquiries")
      .insert({
        name: data.name,
        email: data.email,
        phone: data.phone || null,
        event_date: data.event_date || null,
        venue: data.venue || null,
        services: data.services,
        budget_range: data.budget_range,
        referral: data.referral || null,
        message: data.message || null,
        attribution: sanitizeAttribution(body.attribution, req.headers.get("user-agent")),
      })
      .select("id")
      .single();
    if (error) {
      console.error("[inquiry] Supabase insert error:", error.message);
      return NextResponse.json(
        { ok: false, error: "We couldn't save your inquiry. Please try again shortly." },
        { status: 500 },
      );
    }
    insertedId = (inserted as { id?: string } | null)?.id ?? null;
  } catch (err) {
    console.error("[inquiry] Supabase exception:", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't save your inquiry. Please try again shortly." },
      { status: 500 },
    );
  }

  // Zero-click autopilot: if they picked a package and an open future date,
  // include a 1-tap deposit link (/pay/i/<id>) right in their instant email.
  let instantPay: { url: string; depositUsd: number; eventDate: string; packageName: string } | null = null;
  if (insertedId && pkgPick?.success && fields.event_date && fields.event_date >= todayInDallas()) {
    const taken = await getTakenEventDates().catch(() => null);
    if (taken && !taken.includes(fields.event_date)) {
      const q = quoteCommission(book, pkgPick.data.tier, pkgPick.data.add_ons, pkgPick.data.hours);
      instantPay = {
        url: inquiryPayUrl(getSiteUrl(), insertedId),
        depositUsd: q.retainerUsd,
        eventDate: fields.event_date,
        packageName: tierName(book, pkgPick.data.tier),
      };
    }
  }

  // 6) Emails — the lead is already saved, so email failures don't block success.
  const [op, ack] = await Promise.all([
    sendOperatorEmail(data),
    sendInquirerEmail(data, { instantPay }),
  ]);
  if (!op.ok) console.error("[inquiry] operator email failed:", op.error);
  if (!ack.ok) console.error("[inquiry] inquirer email failed:", ack.error);

  return NextResponse.json({ ok: true });
}
