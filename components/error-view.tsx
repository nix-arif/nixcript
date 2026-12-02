"use client";

// The page shown when something breaks while a page is loading (app/error.tsx and app/dashboard/error.tsx).
// It never shows the error's own text: on a live site Next.js replaces a server error's message with a
// stock sentence ("An error occurred in the Server Components render …") that means nothing to a person.
// It says what happened in plain words, what to try, and gives a reference to quote to support.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangleIcon, ArrowLeftIcon, CheckIcon, CopyIcon, RefreshCwIcon, WifiOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

type Kind = "newVersion" | "offline" | "problem";

function kindOf(error: Error): Kind {
  const text = `${error.name} ${error.message}`;
  // the page was replaced by a new release while it was open: its files are gone until it is reloaded
  if (/ChunkLoadError|Loading chunk|dynamically imported module|Importing a module script failed/i.test(text)) return "newVersion";
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  if (/NetworkError|Failed to fetch|Load failed|network/i.test(text) && !(error as { digest?: string }).digest) return "offline";
  return "problem";
}

const WORDS: Record<Kind, { title: string; body: string }> = {
  newVersion: {
    title: "A new version is available",
    body: "niXcriP was updated while this page was open. Reload the page to continue; nothing you saved is lost.",
  },
  offline: {
    title: "You seem to be offline",
    body: "The page could not reach the server. Check your internet connection, then try again.",
  },
  problem: {
    title: "This page could not be loaded",
    body: "Something went wrong on our side while preparing it. Nothing was changed or lost. Please try again; if it keeps happening, tell your administrator and quote the reference below.",
  },
};

export function ErrorView({
  error, retry, where, fullScreen = false,
}: {
  error: Error & { digest?: string };
  /** reload the page's data and show it again (Next's unstable_retry) */
  retry: () => void;
  /** for the log, e.g. "dashboard/error" */
  where: string;
  fullScreen?: boolean;
}) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const kind = kindOf(error);
  const words = WORDS[kind];

  useEffect(() => {
    console.error(`[${where}]`, error);
  }, [error, where]);

  async function copy() {
    const details = [`Ref: ${error.digest ?? "none"}`, `Page: ${window.location.pathname}`, `Time: ${new Date().toISOString()}`].join("\n");
    try { await navigator.clipboard.writeText(details); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* no clipboard */ }
  }

  return (
    <div role="alert" className={`flex flex-col items-center justify-center gap-6 p-6 text-center ${fullScreen ? "min-h-screen" : "min-h-[60vh]"}`}>
      <div className="flex flex-col items-center gap-3">
        <div className="flex size-12 items-center justify-center rounded-full bg-destructive/10">
          {kind === "offline" ? <WifiOffIcon className="size-6 text-destructive" /> : <AlertTriangleIcon className="size-6 text-destructive" />}
        </div>
        <div>
          <h2 className="text-lg font-semibold text-foreground">{words.title}</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{words.body}</p>
          {kind === "problem" && (
            <p className="mt-3 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="font-mono">Reference: {error.digest ?? "—"}</span>
              <button
                type="button"
                onClick={copy}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 outline-none"
              >
                {copied ? <><CheckIcon className="size-3" /> Copied</> : <><CopyIcon className="size-3" /> Copy details</>}
              </button>
            </p>
          )}
          {process.env.NODE_ENV !== "production" && error.message && (
            <pre className="mx-auto mt-3 max-w-lg overflow-x-auto rounded-md bg-muted/50 p-2 text-left text-[11px] text-muted-foreground">{error.message}</pre>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2">
        {kind === "newVersion" ? (
          <Button size="sm" onClick={() => window.location.reload()}>
            <RefreshCwIcon className="mr-1.5 size-3.5" /> Reload page
          </Button>
        ) : (
          <>
            <Button variant="outline" size="sm" onClick={() => router.back()}>
              <ArrowLeftIcon className="mr-1.5 size-3.5" /> Go back
            </Button>
            <Button size="sm" onClick={retry}>
              <RefreshCwIcon className="mr-1.5 size-3.5" /> Try again
            </Button>
          </>
        )}
        <Button variant="ghost" size="sm" asChild>
          <Link href="/dashboard">Dashboard</Link>
        </Button>
      </div>
    </div>
  );
}
