"use client";

import { useEffect } from "react";
import { markAdminSessionActive } from "@/components/EditMode";

/**
 * Mounted on /account and /es/cuenta ONLY when the server has already verified
 * the signed-in Clerk email is on ADMIN_EMAILS. Ensures this browser holds an
 * active Studio session cookie and lights up the header/menu/footer Admin
 * controls right away without a second sign-in.
 */
export function AdminSessionSync() {
  useEffect(() => {
    let alive = true;
    fetch("/api/login/clerk", { method: "POST", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { admin: false }))
      .then((d: { admin?: boolean }) => {
        if (alive && d.admin) markAdminSessionActive();
      })
      .catch(() => {
        /* non-fatal: clicking any Studio link still runs GET /api/login/clerk */
      });
    return () => {
      alive = false;
    };
  }, []);
  return null;
}
