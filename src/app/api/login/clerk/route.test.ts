import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  user: null as null | { verifiedEmails: string[] },
  existingSession: null as string | null,
  created: [] as string[],
}));
vi.mock("@/lib/clerk-user", () => ({ getSignedInUser: async () => state.user }));
vi.mock("@/lib/admin-session", async () => {
  const { isAuthorizedAdminEmail } = await import("@/lib/admin-auth");
  return {
    getSessionEmail: async () => (state.existingSession && isAuthorizedAdminEmail(state.existingSession) ? state.existingSession : null),
    createAdminSession: async (e: string) => (isAuthorizedAdminEmail(e) ? (state.created.push(e), "t".repeat(43)) : null),
    sessionCookie: (v: string) => ({ name: "txq_admin", value: v, httpOnly: true, path: "/" }),
  };
});

import { GET, POST } from "./route";
const get = (q = "") => GET(new NextRequest(`https://txquince.com/api/login/clerk${q}`));
const post = (origin?: string) =>
  POST(
    new NextRequest("https://txquince.com/api/login/clerk", {
      method: "POST",
      headers: origin ? { origin } : undefined,
    }),
  );

beforeEach(() => {
  state.user = null;
  state.existingSession = null;
  state.created = [];
  vi.stubEnv("ADMIN_EMAILS", "owner@example.com");
});

describe("Studio sign-in with Google (Clerk)", () => {
  it("not signed in to Clerk → back to Studio login", async () => {
    const r = await get();
    expect(r.headers.get("location")).toBe("https://txquince.com/admin/login?error=google");
  });
  it("a Google account that isn't on the admin list gets no session", async () => {
    state.user = { verifiedEmails: ["mom@example.com"] };
    const r = await get();
    expect(r.headers.get("location")).toBe("https://txquince.com/admin/login?error=not-admin&as=mom%40example.com");
    expect(state.created).toEqual([]);
    expect(r.headers.get("set-cookie")).toBeNull();
  });
  it("the owner's verified Google email → Studio session, back to next", async () => {
    state.user = { verifiedEmails: ["other@example.com", "owner@example.com"] };
    const r = await get("?next=%2Fadmin%2Fbookings");
    expect(r.headers.get("location")).toBe("https://txquince.com/admin/bookings");
    expect(state.created).toEqual(["owner@example.com"]);
    expect(r.headers.get("set-cookie")).toContain("txq_admin=");
  });
  it("never redirects off /admin (no open redirect)", async () => {
    state.user = { verifiedEmails: ["owner@example.com"] };
    for (const bad of ["https://evil.example", "//evil.example", "/login"]) {
      const r = await get(`?next=${encodeURIComponent(bad)}`);
      expect(r.headers.get("location")).toBe("https://txquince.com/admin");
    }
  });
});

describe("POST /api/login/clerk — silent Studio session sync", () => {
  it("blocks cross-origin POSTs", async () => {
    state.user = { verifiedEmails: ["owner@example.com"] };
    const r = await post("https://evil.example");
    expect(r.status).toBe(403);
    expect(state.created).toEqual([]);
    expect(r.headers.get("set-cookie")).toBeNull();
  });
  it("signed-out or non-admin caller gets { admin: false } and no cookie", async () => {
    const r1 = await post("https://txquince.com");
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ admin: false });
    expect(r1.headers.get("set-cookie")).toBeNull();

    state.user = { verifiedEmails: ["mom@example.com"] };
    const r2 = await post("https://txquince.com");
    expect(await r2.json()).toEqual({ admin: false });
    expect(state.created).toEqual([]);
    expect(r2.headers.get("set-cookie")).toBeNull();
  });
  it("allowlisted Clerk email mints a Studio session cookie", async () => {
    state.user = { verifiedEmails: ["owner@example.com"] };
    const r = await post("https://txquince.com");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ admin: true });
    expect(state.created).toEqual(["owner@example.com"]);
    expect(r.headers.get("set-cookie")).toContain("txq_admin=");
  });
  it("reuses an existing valid Studio session without creating a duplicate row", async () => {
    state.user = { verifiedEmails: ["owner@example.com"] };
    state.existingSession = "owner@example.com";
    const r = await post("https://txquince.com");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ admin: true });
    expect(state.created).toEqual([]);
  });
});
