import { beforeEach, describe, expect, it, vi } from "vitest";
import { createD1Client } from "@/lib/db/d1-query";
import { sqliteD1 } from "@/lib/db/sqlite-d1.test-helper";

let raw: ReturnType<typeof sqliteD1>;
const auth = vi.hoisted(() => ({ email: "owner@example.com" as string | null }));
const emails = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/require-admin", () => ({ getAdminEmail: async () => auth.email }));
vi.mock("@/lib/db", () => ({ getDb: () => createD1Client(async () => raw) }));
vi.mock("@/lib/site-url", () => ({ getSiteUrl: () => "https://txquince.com" }));
vi.mock("@/lib/agreement-email", () => ({
  sendInquiryBookLinkEmail: async (input: Record<string, unknown>) => {
    emails.calls.push(input);
    return { ok: true };
  },
}));

import { POST } from "./route";

const req = (body: Record<string, unknown>) =>
  new Request("https://txquince.com/api/admin/inquiries/book-link", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  raw = sqliteD1();
  auth.email = "owner@example.com";
  emails.calls.length = 0;
});

describe("POST /api/admin/inquiries/book-link", () => {
  it("emails the pre-filled sign & book link and logs contact activity", async () => {
    const db = createD1Client(async () => raw);
    const { data: inq } = await db
      .from("inquiries")
      .insert({
        name: "Maria G",
        email: "maria@example.com",
        event_date: "2027-05-15",
        services: "both",
        status: "new",
      })
      .select("id")
      .single();

    const res = await POST(req({ id: inq.id, lang: "es", tier: "cinema" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; url: string; emailed: boolean };
    expect(body).toEqual({
      ok: true,
      url: "https://txquince.com/es/cuenta/reservar?collection=cinema#intake",
      emailed: true,
    });
    expect(emails.calls).toHaveLength(1);
    expect(emails.calls[0]).toMatchObject({
      name: "Maria G",
      email: "maria@example.com",
      lang: "es",
      bookUrl: "https://txquince.com/es/cuenta/reservar?collection=cinema#intake",
    });

    const { data: act } = await db.from("inquiry_activity").select("kind, note, actor_email").eq("inquiry_id", inq.id);
    expect(act).toHaveLength(1);
    expect(act[0]).toMatchObject({ kind: "contact", actor_email: "owner@example.com" });
    expect(String(act[0].note)).toContain("Sent sign & book link (ES");
  });

  it("refuses unsubscribed families and unauthenticated callers", async () => {
    const db = createD1Client(async () => raw);
    const { data: inq } = await db
      .from("inquiries")
      .insert({
        name: "Ana P",
        email: "ana@example.com",
        unsubscribed_at: "2026-12-01T00:00:00Z",
      })
      .select("id")
      .single();

    const unsub = await POST(req({ id: inq.id, lang: "en" }));
    expect(unsub.status).toBe(409);
    expect(emails.calls).toHaveLength(0);

    auth.email = null;
    const unauth = await POST(req({ id: inq.id, lang: "en" }));
    expect(unauth.status).toBe(401);
  });
});
