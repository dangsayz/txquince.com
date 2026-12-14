/**
 * GET /api/login/clerk?next=/admin — Studio sign-in with Google (via Clerk).
 *
 * The Studio login page sends the owner through the site's Clerk log in
 * (/login, which shows "Continue with Google"), which returns here. If the
 * Clerk user has a VERIFIED email on ADMIN_EMAILS, we start a normal Studio
 * session (same HttpOnly cookie as the email code) and go to `next`.
 * Anyone else goes back to the Studio login with a plain message.
 * Clerk runs on this route (middleware CLERK_ROUTES), so the session is real.
 */
import { NextResponse, type NextRequest } from "next/server";
import { getSignedInUser } from "@/lib/clerk-user";
import { isAuthorizedAdminEmail } from "@/lib/admin-auth";
import { createAdminSession, getSessionEmail, sessionCookie } from "@/lib/admin-session";
import { sameOriginRequest } from "@/lib/same-origin";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const asked = req.nextUrl.searchParams.get("next") ?? "";
  const next = /^\/admin(?:[/?#]|$)/.test(asked) && !asked.startsWith("//") ? asked : "/admin";
  const back = (error: string, as?: string) => {
    const u = new URL("/admin/login", req.nextUrl.origin);
    u.searchParams.set("error", error);
    // The signed-in account's own email, so the page can say which Google
    // account this is (the owner has several) and offer to switch.
    if (as) u.searchParams.set("as", as);
    return NextResponse.redirect(u, { headers: { "Cache-Control": "no-store" } });
  };

  const user = await getSignedInUser();
  if (!user) return back("google");
  const email = user.verifiedEmails.find((e) => isAuthorizedAdminEmail(e));
  if (!email) return back("not-admin", user.verifiedEmails[0]);

  const token = await createAdminSession(email, req.headers.get("user-agent") ?? "");
  if (!token) return back("google");
  const res = NextResponse.redirect(new URL(next, req.nextUrl.origin), { headers: { "Cache-Control": "no-store" } });
  res.cookies.set(sessionCookie(token));
  return res;
}

/**
 * POST /api/login/clerk — silent Studio session sync for an already-signed-in
 * Clerk user. When the verified Clerk email is on ADMIN_EMAILS, ensures this
 * browser has a real HttpOnly Studio session cookie so the Admin controls and
 * /admin work right after signing in through /login. Non-admins get
 * `{ admin: false }` and no cookie.
 */
export async function POST(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  if (!sameOriginRequest(req)) return NextResponse.json({ admin: false }, { status: 403, headers });

  const user = await getSignedInUser();
  const email = user?.verifiedEmails.find((e) => isAuthorizedAdminEmail(e));
  if (!email) return NextResponse.json({ admin: false }, { headers });

  // Already holding a valid Studio session on this browser: reuse it.
  if (await getSessionEmail().catch(() => null)) {
    return NextResponse.json({ admin: true }, { headers });
  }

  const token = await createAdminSession(email, req.headers.get("user-agent") ?? "");
  if (!token) return NextResponse.json({ admin: false }, { headers });
  const res = NextResponse.json({ admin: true }, { headers });
  res.cookies.set(sessionCookie(token));
  return res;
}
