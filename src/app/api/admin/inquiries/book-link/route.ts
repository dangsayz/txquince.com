/**
 * POST /api/admin/inquiries/book-link — one-click "Send sign & book link" from
 * an inquiry detail page (/admin/inquiries/[id]).
 *
 * Emails the family their private /account/book (or /es/cuenta/reservar) link
 * pre-selected with their package, explains that nothing is charged until they
 * sign and the studio approves, and clearly highlights that they can pay just
 * their deposit by card or split it with Afterpay, Klarna, or Affirm.
 * Also logs a "contact" row in inquiry_activity so the reply timer stops.
 */
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getAdminEmail } from "@/lib/require-admin";
import { unauthorizedAdminResponse } from "@/lib/admin-auth";
import { getDb } from "@/lib/db";
import { PUBLIC_TIER_IDS, type PublicTierId } from "@/lib/commission";
import { getPriceBook } from "@/lib/pricing";
import { tierName } from "@/lib/price-text";
import { getSiteUrl } from "@/lib/site-url";
import { buildSignAndBookUrl } from "@/lib/inquiry-book-link";
import { sendInquiryBookLinkEmail } from "@/lib/agreement-email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Schema = z
  .object({
    id: z.string().uuid(),
    lang: z.enum(["en", "es"]).default("en"),
    tier: z.enum(PUBLIC_TIER_IDS).nullable().optional(),
  })
  .strict();

export async function POST(request: Request) {
  const actor = await getAdminEmail();
  if (!actor) return unauthorizedAdminResponse();

  const parsed = Schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const { id, lang, tier } = parsed.data;

  const db = getDb();
  const { data: inquiry, error } = await db
    .from("inquiries")
    .select("id, name, email, event_date, status, unsubscribed_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return NextResponse.json({ error: "Could not load this inquiry." }, { status: 503 });
  if (!inquiry) return NextResponse.json({ error: "Inquiry not found." }, { status: 404 });
  if (inquiry.unsubscribed_at) {
    return NextResponse.json({ error: "This family unsubscribed — do not email them." }, { status: 409 });
  }

  const book = await getPriceBook();
  const url = buildSignAndBookUrl({ siteUrl: getSiteUrl(), lang, tier: (tier ?? null) as PublicTierId | null });
  const pkgLabel = tier ? tierName(book, tier) : null;

  const mail = await sendInquiryBookLinkEmail({
    name: inquiry.name,
    email: inquiry.email,
    eventDate: inquiry.event_date,
    packageLabel: pkgLabel,
    bookUrl: url,
    lang,
    depositPercent: book.depositPercent,
    balanceDueDays: book.balanceDueDays,
  });

  // Record contact activity when the email went out so the reply clock stops.
  if (mail.ok) {
    const note = `Sent sign & book link (${lang.toUpperCase()}${pkgLabel ? ` · ${pkgLabel}` : ""})`;
    const { error: actErr } = await db.from("inquiry_activity").insert({
      inquiry_id: inquiry.id,
      kind: "contact",
      note,
      actor_email: actor,
      due_at: null,
    });
    if (actErr) console.error("[inquiry/book-link] activity insert:", actErr.message);
    revalidatePath("/admin");
    revalidatePath("/admin/inquiries");
    revalidatePath(`/admin/inquiries/${inquiry.id}`);
  }

  return NextResponse.json({
    ok: true,
    url,
    emailed: mail.ok,
    ...(mail.ok ? {} : { emailError: mail.error ?? "Email not sent" }),
  });
}
