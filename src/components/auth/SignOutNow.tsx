"use client";

import { useEffect } from "react";
import { useClerk } from "@clerk/nextjs";
import { clearAdminHints } from "@/components/EditMode";

export function SignOutNow({ enabled, to }: { enabled: boolean; to: string }) {
  if (!enabled) return <Go to={to} />;
  return <Inner to={to} />;
}

function Go({ to }: { to: string }) {
  useEffect(() => window.location.replace(to), [to]);
  return <p role="status">Logging out…</p>;
}

function Inner({ to }: { to: string }) {
  const clerk = useClerk();
  useEffect(() => {
    if (!clerk.loaded) return;
    let alive = true;
    (async () => {
      try {
        await fetch("/api/admin/signout", { method: "POST" });
      } catch {
        /* ignore */
      }
      clearAdminHints();
      if (alive) await clerk.signOut({ redirectUrl: to });
    })();
    return () => {
      alive = false;
    };
  }, [clerk, clerk.loaded, to]);
  return <p role="status">Logging out…</p>;
}
