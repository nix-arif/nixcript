"use client";

/**
 * NavigationLoader — shows the dashboard skeleton on every internal navigation.
 *
 * Why this is needed:
 * Next.js 16 uses React startTransition for all client-side navigations.
 * startTransition keeps the OLD page visible while the new page loads, which
 * means loading.tsx Suspense fallbacks never fire on repeated navigations.
 * loading.tsx only works when the skeleton has been prefetched ahead of time —
 * which only happens in production, not in development mode.
 *
 * This component:
 *   1. Captures the click at the document level (capture phase, before React)
 *   2. Immediately swaps in the skeleton — no waiting on startTransition
 *   3. Resets when usePathname() reports the new route (navigation committed)
 *   4. Resets on a 10s safety timeout to recover from failed navigations
 *
 * Back and Forward never get the skeleton: the page usually comes from the
 * router's cache at once, and can arrive before the skeleton is put up, which
 * then had nothing left to clear it but the 10s timeout.
 */

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { DashboardLoadingSkeleton } from "./_loading-skeleton";
import { useAppStore } from "@/lib/store/use-app-store";
import type { HistoryBackEvent } from "@/components/back-button";

export function NavigationLoader({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const prevPathname = useRef(pathname);
  const [isLoading, setIsLoading] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSwitchingOrg = useAppStore((s) => s.isSwitchingOrg);
  // Track whether the current loading state was triggered by an org switch
  const isOrgSwitchLoading = useRef(false);

  // Org switch: show skeleton on start, clear on completion
  // isSwitchingOrg goes true  → show skeleton
  // isSwitchingOrg goes false → clear (org switcher calls setOrgSwitching(false) when done)
  useEffect(() => {
    if (isSwitchingOrg) {
      isOrgSwitchLoading.current = true;
      setIsLoading(true);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => {
        isOrgSwitchLoading.current = false;
        setIsLoading(false);
      }, 10_000);
    } else if (isOrgSwitchLoading.current) {
      // org switch completed — clear skeleton
      isOrgSwitchLoading.current = false;
      setIsLoading(false);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    }
  }, [isSwitchingOrg]);

  // Clear loading when pathname actually changes (regular nav committed)
  useEffect(() => {
    if (pathname !== prevPathname.current) {
      prevPathname.current = pathname;
      setIsLoading(false);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    }
  }, [pathname]);

  // Intercept every click on an internal <a> element
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement).closest("a");
      if (!anchor) return;

      const href = anchor.getAttribute("href");
      // Skip: no href, external links, hash-only, mailto, or same page
      if (!href) return;
      if (href.startsWith("http") || href.startsWith("//")) return;
      if (href.startsWith("mailto:") || href.startsWith("tel:")) return;
      if (href.startsWith("#")) return;
      // Skip file downloads — these are blob:/data: URLs (or have a download
      // attribute) that trigger a browser save, not an in-app route change.
      if (anchor.hasAttribute("download")) return;
      if (href.startsWith("blob:") || href.startsWith("data:")) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) return; // open-in-new-tab
      if (anchor.target === "_blank") return;

      // Strip query/hash to compare pathname only
      const destPathname = href.split("?")[0].split("#")[0];
      if (!destPathname || destPathname === prevPathname.current) return;

      // Defer by one task. This listener runs in the capture phase, *before*
      // React's own click handling — setting state here gets flushed in the
      // microtask right after, swapping {children} for the skeleton and
      // unmounting the clicked <Link> before its onClick runs. Next's Link
      // then never calls preventDefault/router.push and the browser does a
      // full document navigation (slow, and back/forward reloads everything).
      // After the event finishes, defaultPrevented tells us Link handled it
      // as a client-side navigation — only then show the skeleton.
      const from = window.location.pathname;
      setTimeout(() => {
        if (!e.defaultPrevented) return;
        // a Back button (components/back-button.tsx), or a page already left: no skeleton
        if ((e as HistoryBackEvent).historyBack || window.location.pathname !== from) return;
        setIsLoading(true);

        // Safety reset — if navigation never commits (error, network)
        if (timeoutRef.current) clearTimeout(timeoutRef.current);
        timeoutRef.current = setTimeout(() => setIsLoading(false), 10_000);
      }, 0);
    };

    // going back or forward ends any loading state (the pathname may not even change)
    const handlePop = () => {
      setIsLoading(false);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };

    document.addEventListener("click", handleClick, true);
    window.addEventListener("popstate", handlePop);
    return () => {
      window.removeEventListener("popstate", handlePop);
      document.removeEventListener("click", handleClick, true);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []); // stable — prevPathname is a ref, no deps needed

  if (isLoading) {
    return <DashboardLoadingSkeleton />;
  }

  return <>{children}</>;
}
