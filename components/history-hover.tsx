"use client";

// A document's short history, shown on hover over its row in a list (large
// screens only: no hover on touch, and too cramped on small ones). The events
// are loaded once, the first time the card opens, and listed by document stage (STAGE). Used by the Customer PO list
// (cpo-trail-hover.tsx), the Sales Order list (so-trail-hover.tsx) and the
// Supplier PO list (po-trail-hover.tsx).

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ChevronDownIcon } from "lucide-react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";

const LARGE = "(min-width: 1024px)";
function useLargeScreen() {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(LARGE);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(LARGE).matches,
    () => false,
  );
}

export type HistoryTone = "blue" | "slate" | "violet" | "amber" | "green" | "red";
// Where a document sits in the chain; the card lists events by this, then by date within the same stage.
// A document's own later steps (submitted, approved, amended) add a fraction to its stage, so they follow its creation.
export const STAGE = {
  source: 0,          // what it was raised from (an intercompany origin)
  customerPo: 1,
  salesOrder: 2,
  requisition: 3,
  supplierPo: 4,
  siblingSalesOrder: 5, // the sibling company's sales order for a supplier PO
  packingList: 6,
  goodsReceipt: 7,
  delivery: 8,
  invoice: 9,
  payment: 10,
  closing: 99,        // cancelled, fulfilled, last edited
} as const;
// doc: events with the same key are one document: its main event is the row, its `step` events (submitted, approved,
// Rev 1 …) are small badges on it that open to their detail. An event without a doc is a row of its own.
export type HistoryEvent = { at: Date; stage: number; title: string; detail?: string; tone: HistoryTone; icon: React.ReactNode; doc?: string; step?: boolean };

const TONE: Record<HistoryTone, string> = {
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  slate: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  violet: "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300",
  amber: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  green: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
  red: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
};

export const historyWord = (s: string) => s.replace(/[_-]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
export const historyMoney = (v: string | number | null | undefined) =>
  `RM ${Number(v ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;
const when = (d: Date) =>
  d.toLocaleString("en-MY", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const day = (d: Date) => d.toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" });

type Row = { main: HistoryEvent; steps: HistoryEvent[] };

// One row per document, in chain order (then date); its later steps hang off it, in date order
function toRows(events: HistoryEvent[]): Row[] {
  const sorted = [...events].sort((a, b) => a.at.getTime() - b.at.getTime());
  const rows: Row[] = [];
  const byDoc = new Map<string, Row>();
  for (const e of sorted) {
    if (e.step) continue;
    const row: Row = { main: e, steps: [] };
    rows.push(row);
    if (e.doc) byDoc.set(e.doc, row);
  }
  for (const e of sorted) {
    if (!e.step) continue;
    const row = e.doc ? byDoc.get(e.doc) : undefined;
    if (row) row.steps.push(e);
    else rows.push({ main: { ...e, step: false }, steps: [] }); // a step whose document isn't listed stands alone
  }
  return rows.sort((a, b) => a.main.stage - b.main.stage || a.main.at.getTime() - b.main.at.getTime());
}

function Timeline({ state }: { state: "loading" | "error" | HistoryEvent[] | null }) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  if (state === "loading")
    return (
      <div className="space-y-3 animate-pulse" aria-label="Loading">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex gap-3">
            <div className="size-6 rounded-full bg-muted shrink-0" />
            <div className="flex-1 space-y-1.5"><div className="h-3 w-2/3 rounded bg-muted" /><div className="h-2.5 w-1/3 rounded bg-muted/70" /></div>
          </div>
        ))}
      </div>
    );
  if (state === "error" || !state)
    return <p className="text-xs text-muted-foreground">The history could not be loaded.</p>;

  const rows = toRows(state);
  const toggle = (i: number) => setOpen((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  return (
    <ol className="relative space-y-3">
      <span aria-hidden className="absolute left-3 top-3 bottom-3 w-px bg-border" />
      {rows.map(({ main: e, steps }, i) => {
        const expanded = open.has(i);
        return (
          <li key={i} className="relative flex gap-3">
            <span className={cn("relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full ring-4 ring-popover", TONE[e.tone])}>
              {e.icon}
            </span>
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 break-words text-[13px] font-medium leading-snug">{e.title}</div>
                <div className="shrink-0 text-[10px] tabular-nums text-muted-foreground/80 pt-0.5" title={when(e.at)}>{day(e.at)}</div>
              </div>
              {e.detail && <div className="mt-0.5 break-words text-[11px] leading-snug text-muted-foreground">{e.detail}</div>}
              {steps.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => toggle(i)}
                    aria-expanded={expanded}
                    className="mt-1 flex flex-wrap items-center gap-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    {steps.map((st, k) => (
                      <span key={k} className={cn("rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none", TONE[st.tone])}>{st.title}</span>
                    ))}
                    <ChevronDownIcon className={cn("size-3 text-muted-foreground transition-transform", expanded && "rotate-180")} aria-hidden />
                    <span className="sr-only">{expanded ? "Hide details" : "Show details"}</span>
                  </button>
                  {expanded && (
                    <ul className="mt-1.5 space-y-1.5 border-l border-border pl-2.5">
                      {steps.map((st, k) => (
                        <li key={k}>
                          <div className="text-[11px] font-medium leading-snug">{st.title} <span className="font-normal tabular-nums text-muted-foreground/80">· {when(st.at)}</span></div>
                          {st.detail && <div className="break-words text-[11px] leading-snug text-muted-foreground">{st.detail}</div>}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Wraps a list row: hovering it shows `label`'s history, from `load` (called once). `footer`: a link to the full trail. */
export function HistoryHover({
  label, load, footer, children,
}: { label: string; load: () => Promise<HistoryEvent[] | null>; footer?: { href: string; label?: string } | null; children: React.ReactElement }) {
  const large = useLargeScreen();
  const [state, setState] = useState<"loading" | "error" | HistoryEvent[] | null>(null);

  function onOpenChange(open: boolean) {
    if (!open || state) return;
    setState("loading");
    load()
      .then((events) => setState(events ?? "error"))
      .catch(() => setState("error"));
  }

  if (!large) return children;
  return (
    <HoverCard openDelay={450} closeDelay={80} onOpenChange={onOpenChange}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      {/* never taller than the room on screen: the list inside scrolls */}
      <HoverCardContent
        className="flex w-[23rem] max-h-[var(--radix-hover-card-content-available-height)] flex-col gap-0 p-0"
        side="bottom"
        collisionPadding={16}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-3 pt-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">History</div>
          <div className="truncate font-mono text-[11px] text-muted-foreground">{label}</div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          <Timeline state={state} />
        </div>
        {footer && (
          <div className="shrink-0 border-t border-border px-4 py-2">
            <Link href={footer.href} className="text-[11px] font-medium text-primary hover:underline">{footer.label ?? "Open full trail"} →</Link>
          </div>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
