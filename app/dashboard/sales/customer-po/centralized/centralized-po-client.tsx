"use client";

import { IntercompanySourceLine } from "@/components/intercompany-source";
import { OrderProgressBadge } from "@/components/so-stock-chip";
import { RevBadge, useRevisions } from "@/components/amendment-history";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { toast } from "sonner";
import { getCustomerPosCentralized, type CentralizedCustomerPo } from "@/server/customer-purchase-order";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/page-header";
import { Highlight } from "@/components/highlight";
import {
  SearchIcon,
  XIcon,
  FileTextIcon,
  UserIcon,
  BuildingIcon,
  RefreshCwIcon,
  LayersIcon,
  Link2Icon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { CategoryOption } from "@/server/document-category-chain";
import { CategoryFilter, CategoryTags, CPO_STATS, RecordCount, StatCards, useListFilters } from "@/components/list-stat-filters";

const fmt = (v: string | number | null | undefined) =>
  `RM ${Number(v ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;

const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" }) : "—";

const STATUS: Record<string, { label: string; className: string }> = {
  received: { label: "Received", className: "bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400" },
  draft: { label: "Draft", className: "bg-slate-100 dark:bg-slate-800/50 text-slate-700 dark:text-slate-300" },
  acknowledged: { label: "Acknowledged", className: "bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400" },
  fulfilled: { label: "Fulfilled", className: "bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400" },
  cancelled: { label: "Cancelled", className: "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400" },
};

function StatusBadge({ status }: { status: string }) {
  const cfg = STATUS[status] ?? STATUS.received;
  return <span className={cn("text-[11px] font-medium rounded px-2 py-0.5", cfg.className)}>{cfg.label}</span>;
}

interface Props {
  initialPos: CentralizedCustomerPo[];
  // "external": real customers' POs. "intercompany": CPOs auto-created when a
  // sibling org issued a PO to this one — listed on their own page.
  kind?: "external" | "intercompany";
  /** Every company's categories (the filter chips go by name) */
  categories?: CategoryOption[];
}

export function CentralizedCustomerPoClient({ initialPos, kind = "external", categories = [] }: Props) {
  const isIc = kind === "intercompany";
  const router = useRouter();
  const [pos, setPos] = useState(initialPos);
  // Server data re-sent (live refresh / router.refresh): show it
  const [seenInitialPos, setSeenInitialPos] = useState(initialPos);
  if (initialPos !== seenInitialPos) { setSeenInitialPos(initialPos); setPos(initialPos); }
  // search and filters are kept for this tab, so they're still there after opening a CPO and coming back
  const keep = `cpo-central:${kind}`;
  const [search, setSearch] = usePersistedState(`${keep}:search`, "");
  const [orgFilter, setOrgFilter] = usePersistedState<string | null>(`${keep}:org`, null);
  const [refreshing, setRefreshing] = useState(false);

  const orgs = [...new Set(pos.map((p) => p.organizationName))].sort();

  // the stat cards count the company chosen (and the categories chosen)
  const inOrg = orgFilter ? pos.filter((p) => p.organizationName === orgFilter) : pos;
  const f = useListFilters(inOrg, categories, CPO_STATS, true, keep);

  const revs = useRevisions("cpo", pos.map((x) => x.id)); // amended: Rev N by the number
  const filtered = f.inScope.filter((p) => {
    if (!f.inBucketNow(p)) return false;
    if (!search) return true;
    const s = search.toLowerCase();
    const snap = p.customerSnapshot;
    return (
      p.customerPoNo.toLowerCase().includes(s) ||
      [snap?.title, snap?.name].filter(Boolean).join(" ").toLowerCase().includes(s) ||
      snap?.organizationName?.toLowerCase().includes(s) ||
      p.quotationNo?.toLowerCase().includes(s) ||
      p.salesOrderNo?.toLowerCase().includes(s) ||
      p.organizationName.toLowerCase().includes(s) ||
      f.searchCats(p, s)
    );
  });

  async function handleRefresh() {
    setRefreshing(true);
    try {
      setPos(await getCustomerPosCentralized(kind));
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Failed to refresh");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="p-6">
      <PageHeader
        title={isIc ? "Centralized Intercompany POs" : "Centralized Customer POs"}
        description={
          isIc
            ? "POs one of your organizations issued to another — auto-recorded as a Customer PO in the receiving organization"
            : "Every external Customer PO recorded across all organizations under the same owner (intercompany POs are listed separately)"
        }
        action={
          <Button variant="outline" size="sm" className="gap-1.5" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCwIcon className={cn("w-3.5 h-3.5", refreshing && "animate-spin")} />
            Refresh
          </Button>
        }
      />

      <StatCards f={f} />
      <CategoryFilter f={f} />

      <div className="flex items-center gap-2 mb-4 flex-wrap">
        <div className="relative flex-1 min-w-48 lg:flex-none lg:w-1/2">
          <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isIc ? "Search by PO no., ordering org, SO no., receiving org, category…" : "Search by PO no., customer, QT no., SO no., organization, category…"}
            className="pl-9 h-9 text-sm"
          />
          {search && (
            <button onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground">
              <XIcon className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {orgs.length > 1 && (
          <div className="flex items-center gap-1 flex-wrap">
            <button
              onClick={() => setOrgFilter(null)}
              className={cn(
                "text-[11px] font-medium rounded-full px-2.5 py-1 border transition-colors",
                orgFilter === null ? "bg-foreground text-background border-foreground" : "border-border text-muted-foreground hover:bg-muted/50",
              )}
            >
              All orgs
            </button>
            {orgs.map((org) => (
              <button
                key={org}
                onClick={() => setOrgFilter(org)}
                className={cn(
                  "text-[11px] font-medium rounded-full px-2.5 py-1 border transition-colors",
                  orgFilter === org ? "bg-foreground text-background border-foreground" : "border-border text-muted-foreground hover:bg-muted/50",
                )}
              >
                {org}
              </button>
            ))}
          </div>
        )}
      </div>

      <RecordCount f={f} count={filtered.length} />

      {filtered.length === 0 ? (
        <div className="border border-border rounded-xl py-16 text-center text-muted-foreground">
          <LayersIcon className="w-8 h-8 mx-auto mb-3 opacity-30" />
          <div className="text-sm font-medium mb-1">{isIc ? "No intercompany POs found" : "No customer POs found"}</div>
          <div className="text-xs">
            {pos.length === 0
              ? isIc ? "None of your organizations has issued a PO to another yet." : "No Customer POs recorded across any of your organizations yet."
              : "No records match your filters."}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((p) => {
            const snap = p.customerSnapshot;
            return (
              <div
                key={p.id}
                className="border border-border rounded-xl bg-background hover:bg-muted/20 transition-colors cursor-pointer"
                onClick={() => router.push(`/dashboard/sales/customer-po/centralized/${p.id}`)}
              >
                <div className="flex items-center gap-3 px-4 py-3">
                  <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-muted/40 shrink-0">
                    <FileTextIcon className="w-3.5 h-3.5 text-muted-foreground" />
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      {/* the number, and its revision below it */}
                      <span className="inline-flex flex-col items-start gap-0.5 leading-tight">
                        <span className="font-mono text-sm font-medium">
                        <Highlight text={p.customerPoNo} query={search} />
                        </span>
                        <RevBadge revision={revs[p.id]} />
                      </span>
                      <StatusBadge status={p.status} />
                      <OrderProgressBadge soId={p.salesOrderId} />
                      <span className="text-[10px] font-medium text-indigo-700 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/20 rounded px-1.5 py-0.5">
                        <Highlight text={p.organizationName} query={search} />
                      </span>
                      {p.isIntercompany && !isIc && (
                        <span
                          className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 border border-purple-200 dark:border-purple-800"
                          title="Auto-created from a sibling organization's purchase order — not a real external customer"
                        >
                          <Link2Icon className="w-3 h-3 shrink-0" />
                          Intercompany
                        </span>
                      )}
                      {p.quotationNo && (
                        <span className="text-[10px] bg-muted/50 text-muted-foreground rounded px-1.5 py-0.5 font-mono">
                          QT: <Highlight text={p.quotationNo} query={search} />
                        </span>
                      )}
                      {p.salesOrderNo ? (
                        <span className="text-[10px] bg-muted/50 text-muted-foreground rounded px-1.5 py-0.5 font-mono">
                          SO: <Highlight text={p.salesOrderNo} query={search} />
                        </span>
                      ) : p.status !== "cancelled" && p.status !== "fulfilled" ? (
                        <span className="text-[10px] bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 rounded px-1.5 py-0.5 font-medium">
                          Pending SO
                        </span>
                      ) : null}
                      <span className="text-[10px] text-muted-foreground bg-muted/50 rounded px-1.5 py-0.5 ml-auto tabular-nums">
                        {fmtDate(p.receivedDate ?? p.createdAt)}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 mt-0.5 flex-wrap">
                      {snap?.name && (
                        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                          {isIc ? <Link2Icon className="w-3 h-3" /> : <UserIcon className="w-3 h-3" />}
                          {isIc && "From "}
                          <Highlight text={[snap.title, snap.name].filter(Boolean).join(" ")} query={search} />
                        </span>
                      )}
                      {snap?.organizationName && (
                        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                          <BuildingIcon className="w-3 h-3" />
                          <Highlight text={snap.organizationName} query={search} />
                        </span>
                      )}
                      <CategoryTags list={f.categoriesOf(p)} query={search} />
                      <span className="text-[11px] font-semibold text-foreground ml-auto tabular-nums">
                        {fmt(p.amount)} {p.currency !== "MYR" ? p.currency : ""}
                      </span>
                    </div>
                    {p.intercompanySource && <IntercompanySourceLine source={p.intercompanySource} />}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
