"use client";

import { OrderProgressBadge } from "@/components/so-stock-chip";
import { DocRevBadge } from "@/components/amendment-history";
import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { deletePurchaseRequisition, type PrListRow, type PendingSoForPrRow } from "@/server/purchase-requisition";
import { hasAccess } from "@/lib/permissions/has-access";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/page-header";
import { Highlight } from "@/components/highlight";
import { PrTrailHover } from "./pr-trail-hover";
import { CategoryFilter, CategoryTags, RecordCount, prStats, StatCards, useListFilters } from "@/components/list-stat-filters";
import type { CategoryOption } from "@/server/document-category-chain";
import { PlusIcon, SearchIcon, TrashIcon, FileTextIcon, LinkIcon, ShoppingCartIcon, ArrowRightIcon, BuildingIcon, CalendarIcon, RefreshCwIcon, FlaskConicalIcon } from "lucide-react";

const fmt = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" }) : "—";

const PR_STATUS: Record<string, { label: string; className: string }> = {
  draft:             { label: "Draft",             className: "bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400" },
  submitted:         { label: "Pending Approval",  className: "bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400" },
  approved:          { label: "Approved",          className: "bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400" },
  partially_ordered: { label: "Partially Ordered", className: "bg-cyan-50 dark:bg-cyan-900/20 text-cyan-700 dark:text-cyan-400" },
  ordered:           { label: "Fully Ordered",     className: "bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400" },
  cancelled:         { label: "Cancelled",         className: "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400" },
};

const fmtAmt = (v: string | number | null | undefined) =>
  Number(v ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2 });

const PR_TYPE_CFG: Record<string, { label: string; className: string; icon: React.ElementType }> = {
  replenishment: { label: "Replenishment", className: "bg-orange-50 dark:bg-orange-900/20 text-orange-700 dark:text-orange-400", icon: RefreshCwIcon },
  sample_demo:   { label: "Sample / Demo", className: "bg-teal-50 dark:bg-teal-900/20 text-teal-700 dark:text-teal-400",     icon: FlaskConicalIcon },
};

interface Props {
  requisitions: PrListRow[];
  pendingSos: PendingSoForPrRow[];
  permissions: string[];
  /** This company's categories, for the filter chips */
  categories?: CategoryOption[];
  /** may see selling prices and costs together: the Gross profit card */
  canSeeProfit?: boolean;
  /** may see what the requisitions cost (purchase-order:view-cost) */
  canSeeCost?: boolean;
}

export function PrListClient({ requisitions, pendingSos, permissions, categories = [], canSeeProfit = false, canSeeCost = false }: Props) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [cpoFilter, setCpoFilter] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const canCreate  = hasAccess(permissions, "purchase-requisition:create");
  const canDelete  = hasAccess(permissions, "purchase-requisition:delete");
  const f = useListFilters(requisitions, categories, prStats(canSeeProfit));
  const q = search.trim().toLowerCase();
  const cpoOptions = [...new Set(requisitions.flatMap((r) => r.cpoNos))].sort();
  const filtered = f.inScope.filter((r) =>
    f.inBucketNow(r) && (!cpoFilter || r.cpoNos.includes(cpoFilter)) && (!q ||
      r.prNo.toLowerCase().includes(q) ||
      (r.salesOrderNo ?? "").toLowerCase().includes(q) ||
      r.cpoNos.some((n) => n.toLowerCase().includes(q)) ||
      r.poNos.some((n) => n.toLowerCase().includes(q)) ||
      r.supplierNames.some((n) => n.toLowerCase().includes(q)) ||
      r.customers.some((c) => (c.name ?? "").toLowerCase().includes(q) || (c.organization ?? "").toLowerCase().includes(q)) ||
      r.setGroupLabels.some((n) => n.toLowerCase().includes(q)) ||
      f.searchCats(r, q)),
  );

  async function handleDelete(id: string, prNo: string) {
    if (!confirm(`Delete requisition ${prNo}? This cannot be undone.`)) return;
    setDeletingId(id);
    try {
      const res = await deletePurchaseRequisition(id);
      if (!res.ok) toast.error(res.error);
      else {
        toast.success("Requisition deleted");
        router.refresh();
      }
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="p-6 space-y-5">
      <PageHeader
        title="Purchase Requisitions"
        description="Internal requests for procurement. Approved PRs are converted to Supplier POs."
        action={
          canCreate && (
            <Button size="sm" className="gap-1.5" onClick={() => router.push("/dashboard/procurement/requisition/create")}>
              <PlusIcon className="w-3.5 h-3.5" /> New Requisition
            </Button>
          )
        }
      />

      {/* Stat cards: each one filters the list (click again to show everything) */}
      <div>
        <StatCards f={f} />
        <CategoryFilter f={f} />
      </div>

      <div className="relative">
        <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by PR, SO or customer PO number, category…"
          className="pl-9 h-9 text-sm max-w-sm"
        />
      </div>
      {cpoOptions.length > 0 && (
        <div className="flex items-center gap-2">
          <label htmlFor="pr-cpo-filter" className="text-xs text-muted-foreground">Customer PO</label>
          <select
            id="pr-cpo-filter"
            value={cpoFilter}
            onChange={(e) => setCpoFilter(e.target.value)}
            className="h-8 max-w-64 rounded-md border bg-background px-2 text-xs font-mono"
          >
            <option value="">All customer POs</option>
            {cpoOptions.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          {cpoFilter && <button type="button" onClick={() => setCpoFilter("")} className="text-xs text-muted-foreground underline">Clear</button>}
        </div>
      )}

      {pendingSos.length > 0 && (
        <div className="border border-orange-200 dark:border-orange-800/50 rounded-xl overflow-hidden">
          <div className="flex items-center gap-2 px-4 py-2.5 bg-orange-50 dark:bg-orange-950/20 border-b border-orange-200 dark:border-orange-800/50">
            <ShoppingCartIcon className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400 shrink-0" />
            <span className="text-xs font-semibold text-orange-700 dark:text-orange-400">
              Pending PR Creation
            </span>
            <span className="ml-auto text-[10px] text-orange-600 dark:text-orange-500 tabular-nums">
              {pendingSos.length} sales order{pendingSos.length !== 1 ? "s" : ""} without a requisition
            </span>
          </div>
          <div className="divide-y divide-border/60">
            {pendingSos.map((so) => (
              <div
                key={so.id}
                className="flex items-center gap-3 px-4 py-3 bg-background hover:bg-muted/20 transition-colors cursor-pointer"
                onClick={() => router.push(`/dashboard/procurement/requisition/create?soId=${so.id}`)}
              >
                <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-orange-50 dark:bg-orange-900/20 shrink-0">
                  <ShoppingCartIcon className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-sm font-medium">{so.soNo}</span>
                    {so.customerPoNos.map((cpo) => (
                      <span key={cpo} className="text-[10px] font-mono font-medium px-1.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                        {cpo}
                      </span>
                    ))}
                    <span className="text-[11px] font-semibold text-foreground tabular-nums ml-auto">
                      MYR {fmtAmt(so.grandTotal)}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 mt-0.5 flex-wrap">
                    {so.customers.length > 0 && (
                      <span className="flex items-start gap-1 text-[11px] text-muted-foreground">
                        <BuildingIcon className="w-3 h-3 shrink-0 mt-px" />
                        <span className="flex flex-wrap gap-x-2 gap-y-0.5">
                          {so.customers.map((c, i) => (
                            <span key={i}>
                              {c.name}
                              {c.organizationName && (
                                <span className="text-muted-foreground/60"> · {c.organizationName}</span>
                              )}
                            </span>
                          ))}
                        </span>
                      </span>
                    )}
                    <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                      <CalendarIcon className="w-3 h-3 shrink-0" />
                      {fmt(so.createdAt)}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-orange-600 dark:text-orange-400 shrink-0">
                  Create PR <ArrowRightIcon className="w-3 h-3" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="-mb-2"><RecordCount f={f} count={filtered.length} noun="requisition" /></div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-border bg-background p-10 text-center">
          <FileTextIcon className="w-8 h-8 text-muted-foreground mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">
            {search || cpoFilter || f.anyActive ? "No requisitions match" : "No purchase requisitions yet"}
          </p>
          {!search && !f.anyActive && canCreate && (
            <Button size="sm" className="mt-3 gap-1.5" onClick={() => router.push("/dashboard/procurement/requisition/create")}>
              <PlusIcon className="w-3.5 h-3.5" /> Create first requisition
            </Button>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-background overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/30 text-xs text-muted-foreground">
                <th className="text-left px-4 py-2.5 font-medium">PR No.</th>
                <th className="text-left px-4 py-2.5 font-medium hidden sm:table-cell">Linked SO</th>
                <th className="text-left px-4 py-2.5 font-medium hidden md:table-cell">Customer PO</th>
                <th className="text-left px-4 py-2.5 font-medium hidden md:table-cell">Items</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                {canSeeCost && <th className="text-right px-4 py-2.5 font-medium hidden lg:table-cell">Cost{canSeeProfit ? " / profit" : ""}</th>}
                <th className="text-left px-4 py-2.5 font-medium hidden lg:table-cell">Requested by</th>
                <th className="text-left px-4 py-2.5 font-medium hidden xl:table-cell">Approved</th>
                <th className="text-left px-4 py-2.5 font-medium hidden lg:table-cell">Date</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {filtered.map((pr) => {
                const st = PR_STATUS[pr.status] ?? { label: pr.status, className: "bg-muted text-muted-foreground" };
                return (
                  <PrTrailHover key={pr.id} id={pr.id} prNo={pr.prNo}>
                  <tr
                    className="hover:bg-muted/30 cursor-pointer transition-colors"
                    onClick={() => router.push(`/dashboard/procurement/requisition/${pr.id}`)}
                  >
                    <td className="px-4 py-3">
                      <div className="font-mono font-semibold text-sm">
                        <Highlight text={pr.prNo} query={search} />
                        <DocRevBadge docType="pr" docId={pr.id} />
                      </div>
                      <OrderProgressBadge soId={pr.salesOrderId} />
                      <div className="mt-0.5 flex flex-wrap gap-1"><CategoryTags list={f.categoriesOf(pr)} query={search} /></div>
                      {/* what is ordered: how many lines are on a supplier PO, which POs, and from whom */}
                      {pr.itemCount > 0 && !["draft", "cancelled"].includes(pr.status) && (
                        <div className="mt-1 max-w-64 space-y-0.5">
                          <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                            <span className="h-1.5 w-16 overflow-hidden rounded-full bg-muted" aria-hidden>
                              <span className="block h-full rounded-full bg-green-500" style={{ width: `${Math.round((pr.orderedLines / pr.itemCount) * 100)}%` }} />
                            </span>
                            {pr.orderedLines} of {pr.itemCount} lines ordered
                          </div>
                          {pr.poNos.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {pr.poNos.map((n) => <span key={n} className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-foreground/80"><Highlight text={n} query={search} /></span>)}
                            </div>
                          )}
                        </div>
                      )}
                      {pr.supplierNames.length > 0 && (
                        <div className="mt-0.5 max-w-64 truncate text-[11px] text-muted-foreground" title={pr.supplierNames.join(", ")}>
                          <BuildingIcon className="mr-1 inline h-3 w-3" /><Highlight text={pr.supplierNames.join(", ")} query={search} />
                        </div>
                      )}
                      {pr.prType && PR_TYPE_CFG[pr.prType] && (() => {
                        const cfg = PR_TYPE_CFG[pr.prType!];
                        const Icon = cfg.icon;
                        return (
                          <span className={`inline-flex items-center gap-1 mt-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded ${cfg.className}`}>
                            <Icon className="w-2.5 h-2.5 shrink-0" />{cfg.label}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="px-4 py-3 hidden sm:table-cell">
                      {pr.salesOrderNo ? (
                        <span className="inline-flex flex-col items-start gap-0.5 leading-tight">
                          <span className={`flex items-center gap-1 text-xs ${pr.status === "cancelled" ? "text-muted-foreground" : "text-blue-600 dark:text-blue-400"}`}>
                            <LinkIcon className="w-3 h-3" />
                            <Highlight text={pr.salesOrderNo} query={search} />
                          </span>
                          {/* the SO's revision: amended after the PR was raised */}
                          <DocRevBadge docType="so" docId={pr.salesOrderId} />
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 hidden md:table-cell">
                      {pr.cpoNos.length > 0 ? (
                        <div className="flex flex-col items-start gap-1">
                          {pr.cpoNos.map((n) => (
                            <button key={n} type="button" onClick={() => setCpoFilter(n)} title="Filter by this customer PO" className="text-[11px] font-mono font-medium px-1.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 hover:bg-blue-100">
                              <Highlight text={n} query={search} />
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                      {pr.customers.slice(0, 2).map((c, i) => (
                        <div key={i} className="mt-1 max-w-56 truncate text-[11px] leading-tight text-muted-foreground" title={[c.name, c.organization].filter(Boolean).join(" · ")}>
                          <Highlight text={[c.name, c.organization].filter(Boolean).join(" · ")} query={search} />
                        </div>
                      ))}
                      {pr.customers.length > 2 && <div className="text-[10px] text-muted-foreground">+{pr.customers.length - 2} more</div>}
                      {pr.setGroupLabels.length > 0 && (
                        <div className="mt-1 flex max-w-56 flex-wrap gap-1">
                          {pr.setGroupLabels.slice(0, 3).map((n) => <span key={n} className="rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 text-[10px] text-teal-700 dark:border-teal-800 dark:bg-teal-900/20 dark:text-teal-300"><Highlight text={n} query={search} /></span>)}
                          {pr.setGroupLabels.length > 3 && <span className="text-[10px] text-muted-foreground">+{pr.setGroupLabels.length - 3}</span>}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 hidden md:table-cell text-xs text-muted-foreground">
                      {pr.itemCount} item{pr.itemCount !== 1 ? "s" : ""}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${st.className}`}>
                        {st.label}
                      </span>
                    </td>
                    {canSeeCost && (
                      <td className="px-4 py-3 hidden lg:table-cell text-right text-xs tabular-nums">
                        {pr.costByCurrency && Object.keys(pr.costByCurrency).length > 0
                          ? Object.entries(pr.costByCurrency).map(([ccy, amt]) => (
                              <div key={ccy}>{ccy === "MYR" ? "RM" : ccy} {amt.toLocaleString("en-MY", { minimumFractionDigits: 2 })}</div>
                            ))
                          : <span className="text-muted-foreground">—</span>}
                        {canSeeProfit && pr.grossProfit != null && (
                          <div className={`mt-0.5 text-[11px] ${pr.grossProfit < 0 ? "text-red-600 dark:text-red-400" : "text-emerald-600 dark:text-emerald-400"}`} title="Expected profit, before SST">
                            {pr.grossProfit < 0 ? "−" : "+"}RM {Math.abs(pr.grossProfit).toLocaleString("en-MY", { minimumFractionDigits: 2 })}
                          </div>
                        )}
                      </td>
                    )}
                    <td className="px-4 py-3 hidden lg:table-cell text-xs text-muted-foreground">
                      {pr.requestedByName ?? "—"}
                    </td>
                    <td className="px-4 py-3 hidden xl:table-cell text-xs text-muted-foreground">
                      {pr.approvedAt ? (
                        <div className="leading-tight">
                          <div>{pr.approvedByName ?? "—"}</div>
                          <div className="text-[10px]">{fmt(pr.approvedAt)}</div>
                        </div>
                      ) : "—"}
                    </td>
                    <td className="px-4 py-3 hidden lg:table-cell text-xs text-muted-foreground">
                      {fmt(pr.createdAt)}
                    </td>
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      {canDelete && pr.status === "draft" && (
                        <button
                          onClick={() => handleDelete(pr.id, pr.prNo)}
                          disabled={deletingId === pr.id}
                          className="text-muted-foreground hover:text-destructive transition-colors disabled:opacity-40"
                        >
                          <TrashIcon className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                  </PrTrailHover>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
