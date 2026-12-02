"use client";

// The 404 page: instead of a dead end, send the user to the nearest page that exists: for a record that is gone or
// an address that is wrong, the list it would have been in (the longest sidebar page that is part of the address),
// else the dashboard home; outside the dashboard, the home page.

import { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { navConfig } from "@/lib/nav";

const NAV_URLS = [...new Set(navConfig.flatMap((g) => [g.url, ...g.items.map((i) => i.url)]).filter((u) => u.startsWith("/dashboard")))];

/** Where to send someone who landed on `path`, which doesn't exist */
export function fallbackFor(path: string): string {
  if (path !== "/dashboard" && !path.startsWith("/dashboard/")) return "/";
  const inside = NAV_URLS
    .filter((u) => u !== "/dashboard" && u !== path && (path === u || path.startsWith(u + "/")))
    .sort((a, b) => b.length - a.length)[0];
  return inside ?? "/dashboard";
}

export function RedirectNotFound() {
  const path = usePathname();
  const router = useRouter();
  const target = fallbackFor(path);
  // never to itself: a missing home page would otherwise loop
  const loops = target === path;

  useEffect(() => {
    if (loops) return;
    toast.error("That page or record wasn't found, so you were taken here.", { id: "not-found" });
    router.replace(target);
  }, [target, loops, router]);

  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center gap-2 p-6 text-center">
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="text-sm text-muted-foreground">{loops ? "This page doesn't exist." : "Taking you to the nearest page…"}</p>
      <Link href={target} className="text-sm text-primary hover:underline">Go there now</Link>
    </main>
  );
}
