"use client";

// A page that was there a moment ago can be "not found" because the login session's one active company was switched by
// another tab (lib/tab-org.ts). Before leaving, this tab puts the session back to its own company and tries again once.
//
// The 404 page: instead of a dead end, send the user to the nearest page that exists: for a record that is gone or
// an address that is wrong, the list it would have been in (the longest sidebar page that is part of the address),
// else the dashboard home; outside the dashboard, the home page.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { navConfig } from "@/lib/nav";
import { getTabOrg, takeOrgSwitch } from "@/lib/tab-org";

// lists that have records but no sidebar entry of their own
const EXTRA_LISTS = ["/dashboard/sales/consignment"];
const NAV_URLS = [...new Set([...navConfig.flatMap((g) => [g.url, ...g.items.map((i) => i.url)]), ...EXTRA_LISTS].filter((u) => u.startsWith("/dashboard")))];

/** Where to send someone who landed on `path`, which doesn't exist */
export function fallbackFor(path: string): string {
  if (path !== "/dashboard" && !path.startsWith("/dashboard/")) return "/";
  const inside = NAV_URLS
    .filter((u) => u !== "/dashboard" && u !== path && (path === u || path.startsWith(u + "/")))
    .sort((a, b) => b.length - a.length)[0];
  return inside ?? "/dashboard";
}

// remembers that this page has had its one retry (the page is rendered again after it, as a fresh component)
const RETRY_KEY = "nx_not_found_retry";
const alreadyRetried = (path: string) => {
  try { const [p, at] = (sessionStorage.getItem(RETRY_KEY) ?? "").split("|"); return p === path && Date.now() - Number(at) < 15_000; } catch { return false; }
};
const markRetried = (path: string) => { try { sessionStorage.setItem(RETRY_KEY, `${path}|${Date.now()}`); } catch { /* ignore */ } };

export function RedirectNotFound() {
  const path = usePathname();
  const router = useRouter();
  const target = fallbackFor(path);
  // never to itself: a missing home page would otherwise loop
  const loops = target === path;
  // arriving here right after switching company: the record belongs to the other company
  const [switched, setSwitched] = useState(false);
  const checked = useRef(false);

  useEffect(() => {
    if (loops) return;
    let alive = true;
    (async () => {
      if (!checked.current) {
        checked.current = true;
        const fromSwitch = takeOrgSwitch();
        // Not an intentional switch: before concluding it is missing, try once more as this tab's own company. Another tab may
        // have switched the login session's company a moment ago (and the page restores it), which makes a page that exists "not found".
        const mine = fromSwitch ? null : getTabOrg();
        if (mine && !alreadyRetried(path)) {
          // The page restores the session's company by itself (components/live-refresh.tsx): wait for that, up to a few seconds,
          // then load the page once more. Nothing else touches the company here, so the two never fight over it.
          for (let i = 0; i < 12 && alive; i++) {
            try {
              const res = await fetch("/api/live?scopes=", { cache: "no-store" });
              const data = res.ok ? ((await res.json()) as { org: string }) : null;
              if (data?.org === mine) {
                markRetried(path);
                window.location.reload(); // a full load: the page is swapped in cleanly; if it is still missing, the marker sends the user to the list
                return;
              }
            } catch { /* try again */ }
            await new Promise((r) => setTimeout(r, 500));
          }
        }
        if (!alive) return;
        setSwitched(fromSwitch);
        toast[fromSwitch ? "info" : "error"](
          fromSwitch ? "That record belongs to the other company, so you were taken to the list." : "That page or record wasn't found, so you were taken here.",
          { id: "not-found" },
        );
      }
      if (alive) router.replace(target);
    })();
    return () => { alive = false; };
  }, [target, loops, router, path]);

  if (switched) return <main className="flex min-h-[60vh] items-center justify-center p-6 text-sm text-muted-foreground">Switching company…</main>;

  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center gap-2 p-6 text-center">
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="text-sm text-muted-foreground">{loops ? "This page doesn't exist." : "Taking you to the nearest page…"}</p>
      <Link href={target} className="text-sm text-primary hover:underline">Go there now</Link>
    </main>
  );
}
