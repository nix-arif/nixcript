"use client";

import { OrderProgressBadge } from "@/components/so-stock-chip";
import { RevBadge, useRevisions } from "@/components/amendment-history";
import { PoLegend } from "../_shared/po-legend";
import { PoRowDetail } from "../_shared/po-row-detail";
import { PoTrailHover } from "../po-trail-hover";
import { PackingListBadges } from "../_shared/packing-list-badges";
import { ReceivedBadge } from "../_shared/received-badge";
import { useState } from "react";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { getPurchaseOrdersCentralized, type CentralizedPurchaseOrder } from "@/server/purchase-order";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/page-header";
import { Highlight } from "@/components/highlight";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  SearchIcon, XIcon, TruckIcon, BuildingIcon, CalendarIcon,
  RefreshCwIcon, LayersIcon, ClipboardListIcon, EyeIcon,
  ArrowUpDownIcon, CheckIcon, TagIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { CategoryFilter, CategoryTags, RecordCount, poStatsCentralFor, StatCards, useListFilters } from "@/components/list-stat-filters";
import type { CategoryOption } from "@/server/document-category-chain";

type SortKey = "date" | "poNo" | "supplier" | "amount";
type SortDir = "asc" | "desc";
interface SortOption { key: SortKey; dir: SortDir; label: string }

const SORT_OPTIONS: SortOption[] = [
  { key: "date", dir: "desc", label: "Newest first" },
  { key: "date", dir: "asc", label: "Oldest first" },
  { key: "poNo", dir: "asc", label: "PO No (A→Z)" },
  { key: "poNo", dir: "desc", label: "PO No (Z→A)" },
  { key: "supplier", dir: "asc", label: "Supplier (A→Z)" },
  { key: "supplier", dir: "desc", label: "Supplier (Z→A)" },
  { key: "amount", dir: "desc", label: "Amount (High→Low)" },
  { key: "amount", dir: "asc", label: "Amount (Low→High)" },
];

function sortOrders(orders: CentralizedPurchaseOrder[], sort: SortOption): CentralizedPurchaseOrder[] {
  const sorted = [...orders].sort((a, b) => {
    switch (sort.key) {
      case "poNo":
        return (a.poNo ?? "").localeCompare(b.poNo ?? "");
      case "supplier": {
        const an = (a.supplierSnapshot as { name?: string } | null)?.name ?? "";
        const bn = (b.supplierSnapshot as { name?: string } | null)?.name ?? "";
        return an.localeCompare(bn);
      }
      case "amount":
        return (parseFloat(a.grandTotal ?? "0") || 0) - (parseFloat(b.grandTotal ?? "0") || 0);
      case "date":
      default:
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    }
  });
  return sort.dir === "asc" ? sorted : sorted.reverse();
}

const fmt = (v: string | number | null | undefined, currency = "MYR") =>
  `${currency} ${Number(v ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;

const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" }) : "—";

const PO_STATUS: Record<string, { label: string; className: string }> = {
  draft:     { label: "Draft",     className: "bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400" },
  submitted: { label: "Submitted", className: "bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400" },
  confirmed: { label: "Confirmed", className: "bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400" },
  fulfilled: { label: "Fulfilled",  className: "bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400" },
  cancelled: { label: "Cancelled",  className: "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400" },
};

function StatusBadge({ status }: { status: string }) {
  const cfg = PO_STATUS[status] ?? { label: status, className: "bg-muted text-muted-foreground" };
  return <span className={cn("text-[11px] font-medium rounded px-2 py-0.5", cfg.className)}>{cfg.label}</span>;
}

const DEFAULT_SORT = SORT_OPTIONS.find((o) => o.key === "poNo" && o.dir === "desc")!;
const sortFromCookie = (v: string | null) => SORT_OPTIONS.find((o) => `${o.key}:${o.dir}` === v) ?? DEFAULT_SORT;
// Remember the user's sort choice for next time (read back by page.tsx)
function rememberSort(cookie: string, opt: SortOption) {
  document.cookie = `${cookie}=${opt.key}:${opt.dir}; path=/; max-age=31536000; samesite=lax`;
}

interface Props {
  initialPos: CentralizedPurchaseOrder[];
  initialSort?: string | null;
  sortCookie?: string;
  /** Every company's categories (the filter chips go by name) */
  categories?: CategoryOption[];
  /** may see selling prices and costs together in some company: the Gross profit card */
  canSeeProfit?: boolean;
}

export function CentralizedPurchaseOrderClient({ initialPos, initialSort = null, sortCookie, categories = [], canSeeProfit = false }: Props) {
  const router = useRouter();
  const [pos, setPos] = useState(initialPos);
  // Server data re-sent (live refresh / router.refresh): show it
  const [seenInitialPos, setSeenInitialPos] = useState(initialPos);
  if (initialPos !== seenInitialPos) { setSeenInitialPos(initialPos); setPos(initialPos); }
  // search, company and filters are kept for the back button; the sort has its own cookie
  const [search, setSearch] = usePersistedState("spo-central:search", "");
  const [sort, setSortState] = useState<SortOption>(() => sortFromCookie(initialSort));
  const setSort = (opt: SortOption) => {
    setSortState(opt);
    if (sortCookie) rememberSort(sortCookie, opt);
  };
  const [orgFilter, setOrgFilter] = usePersistedState<string | null>("spo-central:org", null);
  const [refreshing, setRefreshing] = useState(false);

  const orgs = [...new Set(pos.map((p) => p.organizationName))].sort();

  // the stat cards count the company chosen (and the categories chosen)
  const inOrg = orgFilter ? pos.filter((p) => p.organizationName === orgFilter) : pos;
  const f = useListFilters(inOrg, categories, poStatsCentralFor(canSeeProfit), true, "spo-central");

  const revs = useRevisions("po", pos.map((x) => x.id)); // amended: Rev N by the number
  const filtered = sortOrders(f.inScope.filter((p) => {
    if (!f.inBucketNow(p)) return false;
    if (!search) return true;
    const s = search.toLowerCase();
    const snap = p.supplierSnapshot as { name?: string } | null;
    return (
      (p.poNo ?? "").toLowerCase().includes(s) ||
      (p.prNo ?? "").toLowerCase().includes(s) ||
      snap?.name?.toLowerCase().includes(s) ||
      p.organizationName.toLowerCase().includes(s) ||
      p.customerPoNos.some((c) => c.toLowerCase().includes(s)) ||
      p.packingLists.some((pl) => pl.packingListNo.toLowerCase().includes(s) || (pl.supplierRefNo ?? "").toLowerCase().includes(s)) ||
      p.setGroupLabels.some((set) => set.toLowerCase().includes(s)) ||
      p.itemCustomers.some((c) =>
        c.name.toLowerCase().includes(s) || c.organization?.toLowerCase().includes(s),
      ) ||
      f.searchCats(p, s)
    );
  }), sort);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      setPos(await getPurchaseOrdersCentralized());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to refresh");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="p-6">
      <PageHeader
        title="Centralized Supplier POs"
        description="Every Supplier PO recorded across all organizations under the same owner"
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
            placeholder="Search by PO no., PR no., supplier, organization, customer, set name, category…"
            className="pl-9 h-9 text-sm"
          />
          {search && (
            <button onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground">
              <XIcon className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="h-9 gap-1.5 text-xs shrink-0">
              <ArrowUpDownIcon className="w-3.5 h-3.5" /> {sort.label}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {SORT_OPTIONS.map((opt) => (
              <DropdownMenuItem key={opt.label} onClick={() => setSort(opt)} className="justify-between gap-3">
                {opt.label}
                {sort.label === opt.label && <CheckIcon className="w-3.5 h-3.5" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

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

      {filtered.length > 0 && <PoLegend centralized />}

      {filtered.length === 0 ? (
        <div className="border border-border rounded-xl py-16 text-center text-muted-foreground">
          <LayersIcon className="w-8 h-8 mx-auto mb-3 opacity-30" />
          <div className="text-sm font-medium mb-1">No supplier POs found</div>
          <div className="text-xs">
            {pos.length === 0 ? "No Supplier POs recorded across any of your organizations yet." : "No records match your filters."}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((p) => {
            const snap = p.supplierSnapshot as { name?: string } | null;
            return (
              <PoTrailHover key={p.id} id={p.id} poNo={p.poNo ?? p.prNo ?? "Supplier PO"} centralized>
              <div
                className="border border-border rounded-xl bg-background hover:bg-muted/20 transition-colors cursor-pointer"
                onClick={() => router.push(`/dashboard/procurement/purchase-order/centralized/${p.id}`)}
              >
                <div className="flex items-center gap-3 px-4 py-3">
                  <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-900/20 shrink-0">
                    <TruckIcon className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      {/* the number, and its revision below it */}
                      <span className="inline-flex flex-col items-start gap-0.5 leading-tight">
                        <span className="font-mono text-sm font-medium">
                        <Highlight text={p.poNo ?? p.id} query={search} />
                        </span>
                        <RevBadge revision={revs[p.id]} />
                      </span>
                      <StatusBadge status={p.status} />
                      <OrderProgressBadge soId={p.salesOrderId} />
                      <span className="text-[10px] font-medium text-indigo-700 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/20 rounded px-1.5 py-0.5">
                        <Highlight text={p.organizationName} query={search} />
                      </span>
                      {p.prNo && (
                        <span className="flex items-center gap-1 text-[10px] text-muted-foreground bg-muted/40 rounded px-1.5 py-0.5 font-mono">
                          <ClipboardListIcon className="w-2.5 h-2.5 shrink-0" />
                          <Highlight text={p.prNo} query={search} />
                        </span>
                      )}
                      {!p.canEdit && (
                        <span className="flex items-center gap-1 text-[10px] text-muted-foreground bg-muted/40 rounded px-1.5 py-0.5">
                          <EyeIcon className="w-2.5 h-2.5 shrink-0" /> View only
                        </span>
                      )}
                      <span className="text-[10px] text-muted-foreground bg-muted/50 rounded px-1.5 py-0.5 ml-auto tabular-nums">
                        {fmtDate(p.createdAt)}
                      </span>
                    </div>
                    {(["submitted", "confirmed", "fulfilled"].includes(p.status) || p.packingLists.length > 0) && (
                      <div className="flex items-center gap-2 flex-wrap mt-1">
                        <ReceivedBadge status={p.status} pct={p.receivedPct} />
                        <PackingListBadges lists={p.packingLists} basePath="/dashboard/procurement/packing-list/centralized" highlight={(t) => <Highlight text={t} query={search} />} />
                      </div>
                    )}
                    {p.itemCustomers.length > 0 && (
                      <div className="flex items-center gap-2 flex-wrap mt-1">
                        {p.itemCustomers.map((c) => (
                        <span key={`${c.name}-${c.organization}`} className="inline-flex items-center gap-1">
                          {c.organization && (
                            <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-violet-50 dark:bg-violet-900/20 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800">
                              <Highlight text={c.organization} query={search} />
                            </span>
                          )}
                          <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">
                            <Highlight text={c.name} query={search} />
                          </span>
                        </span>
                      ))}
                      </div>
                    )}
                    {p.setGroupLabels.length > 0 && (
                      <div className="flex items-center gap-2 flex-wrap mt-1">
                        {p.setGroupLabels.map((set) => (
                          <span key={set} className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-teal-50 dark:bg-teal-900/20 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800">
                            <TagIcon className="w-2.5 h-2.5 shrink-0" />
                            <Highlight text={set} query={search} />
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center gap-3 mt-0.5 flex-wrap">
                      {snap?.name && (
                        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                          <BuildingIcon className="w-3 h-3" />
                          <Highlight text={snap.name} query={search} />
                        </span>
                      )}
                      {p.createdByName && (
                        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                          <CalendarIcon className="w-3 h-3" />
                          {p.createdByName}
                        </span>
                      )}
                      <CategoryTags list={f.categoriesOf(p)} query={search} />
                      {p.canEdit && (
                        <span className="text-[11px] font-semibold text-foreground ml-auto tabular-nums">
                          {fmt(p.grandTotal, p.currency ?? "MYR")}
                        </span>
                      )}
                    </div>
                    <PoRowDetail o={p} showMoney={p.canEdit} />
                  </div>
                </div>
              </div>
              </PoTrailHover>
            );
          })}
        </div>
      )}
    </div>
  );
}
