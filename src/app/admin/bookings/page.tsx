import Link from "next/link";
import { StudioPage } from "@/components/admin/StudioPage";
import { BookingsBoard, splitBookings } from "@/components/admin/BookingsBoard";
import { getBookings, countPaid } from "@/lib/clients-db";
import { MoneyPanel } from "@/components/admin/MoneyPanel";
import { AutoRefresh } from "@/components/admin/AutoRefresh";
import { getMoney } from "@/lib/money-db";
import { getDb, isDbConfigured } from "@/lib/db";
import type { LedgerRow } from "@/components/admin/BookingsBoard";
import type { OpenBalanceLink } from "@/components/admin/SendBalanceLink";
import { requireAdminPage } from "@/lib/require-admin";
import { getSiteUrl } from "@/lib/site-url";
import { balancePayUrl } from "@/lib/pay-link";

export const dynamic = "force-dynamic";

/** Every received balance payment (card or recorded by hand), for the money column and the record form. */
async function getLedger(): Promise<LedgerRow[]> {
  if (!isDbConfigured()) return [];
  const { data } = await getDb().from("booking_payments").select("id, booking_id, amount_cents, method, paid_at, note").eq("status", "paid").order("paid_at", { ascending: false }).limit(2000);
  return (data ?? []) as LedgerRow[];
}

/** Active Stripe balance checkout links so the owner can copy/resend without reopening a new session. */
async function getOpenLinks(): Promise<OpenBalanceLink[]> {
  if (!isDbConfigured()) return [];
  const { data } = await getDb()
    .from("booking_payments")
    .select("id, booking_id, amount_cents, checkout_url, checkout_expires_at")
    .eq("kind", "balance")
    .eq("status", "open")
    .limit(500);
  const siteUrl = getSiteUrl();
  return ((data ?? []) as (OpenBalanceLink & { id: string })[]).map((row) => ({
    booking_id: row.booking_id,
    amount_cents: row.amount_cents,
    checkout_url: row.checkout_url ? balancePayUrl(siteUrl, row.id) : null,
    checkout_expires_at: row.checkout_expires_at,
  }));
}

export default async function AdminBookings() {
  await requireAdminPage("/admin/bookings"); // server-side gate; middleware is not enough
  const [bookings, money, ledger, openLinks] = await Promise.all([
    getBookings(),
    getMoney(6).catch(() => null),
    getLedger(),
    getOpenLinks(),
  ]);
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(now);
  const { needs, upcoming } = splitBookings(bookings, today);

  return (
    <StudioPage
      title="Bookings"
      intro={`${countPaid(bookings)} paid · ${upcoming.length} coming up${needs.length ? ` · ${needs.length} need${needs.length === 1 ? "s" : ""} you` : ""}.`}
      actions={<Link href="/admin/payments" className="st-btn-ghost">Payments</Link>}
    >
      <AutoRefresh seconds={45} />
      {/* The same Payments section as Today, so money reads the same on every page. */}
      {money ? <MoneyPanel money={money} now={now} /> : null}
      <BookingsBoard bookings={bookings} today={today} ledger={ledger} openLinks={openLinks} nowMs={now.getTime()} />
    </StudioPage>
  );
}
