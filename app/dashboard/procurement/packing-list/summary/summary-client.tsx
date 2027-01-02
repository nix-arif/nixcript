"use client";

import { Fragment, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ChevronDownIcon, ChevronRightIcon, DownloadIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { PageHeader } from "@/components/page-header";
import { cn } from "@/lib/utils";
import { downloadSummaryExcel, downloadSummaryPdf } from "./export";
import { getPackingListSummary, type Money, type PackingListSummary } from "@/server/packing-list-summary";

const qty = (n: number) => n.toLocaleString("en-MY", { maximumFractionDigits: 2 });
const money = (m: Money | undefined) => {
  const e = Object.entries(m ?? {});
  return e.length ? e.map(([c, v]) => `${c} ${v.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(" + ") : "—";
};
const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");
const field = "h-9 rounded-md border bg-transparent px-2 text-sm";

export function PackingListSummaryClient({ initial, from: f0, to: t0, scope = "own" }: { initial: PackingListSummary | { error: string }; from: string; to: string; scope?: "own" | "centralized" }) {
  const central = scope === "centralized";
  const base = central ? "/dashboard/procurement/packing-list/centralized" : "/dashboard/procurement/packing-list";
  const [data, setData] = useState(initial);
  const [from, setFrom] = useState(f0);
  const [to, setTo] = useState(t0);
  const [supplier, setSupplier] = useState("");
  const [company, setCompany] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();
  const [exporting, setExporting] = useState<"xlsx" | "pdf" | null>(null);

  function load() {
    start(async () => {
      const res = await getPackingListSummary(from, to, scope);
      if ("error" in res) { toast.error(res.error); return; }
      setData(res);
      setOpen(new Set());
    });
  }

  const ok = "rows" in data ? data : null;
  const suppliers = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of ok?.rows ?? []) m.set(r.supplierId, r.supplier);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [ok]);
  const rows = useMemo(() => (ok?.rows ?? []).filter((r) =>
    (!supplier || r.supplierId === supplier) && (!company || r.company === company) &&
    (!q.trim() || `${r.packingListNo} ${r.supplier} ${r.lines.map((l) => `${l.poNo} ${l.productCode} ${l.description}`).join(" ")}`.toLowerCase().includes(q.trim().toLowerCase()))), [ok, supplier, company, q]);
  const companies = useMemo(() => [...new Set((ok?.rows ?? []).map((r) => r.company))].sort(), [ok]);

  const total = useMemo(() => {
    const t = { packed: 0, received: 0, accepted: 0, rejected: 0, repaired: 0, short: 0, payable: 0, overSpo: 0, ordered: 0, pay: {} as Money, a: {} as Money, r: {} as Money, p: {} as Money, s: {} as Money };
    const poLines = new Set<string>(); // a supplier PO line split over several packing lists counts once
    const sum = (into: Money, from?: Money) => { for (const [c, v] of Object.entries(from ?? {})) into[c] = (into[c] ?? 0) + v; };
    for (const r of rows) {
      t.packed += r.packed; t.received += r.received; t.accepted += r.accepted; t.rejected += r.rejected; t.repaired += r.repaired; t.short += r.short; t.payable += r.payable; t.overSpo += r.overSpo;
      for (const l of r.lines) if (l.poItemId && !poLines.has(l.poItemId)) { poLines.add(l.poItemId); t.ordered += l.ordered; }
      sum(t.a, r.value?.accepted); sum(t.r, r.value?.rejected); sum(t.p, r.value?.repaired); sum(t.s, r.value?.short); sum(t.pay, r.value?.payable);
    }
    return t;
  }, [rows]);

  async function exportAs(kind: "xlsx" | "pdf") {
    setExporting(kind);
    try {
      const filters = [
        supplier && `supplier ${suppliers.find(([id]) => id === supplier)?.[1]}`,
        company && `company ${company}`,
        q.trim() && `search "${q.trim()}"`,
      ].filter(Boolean).join(", ");
      const opts = { rows, amounts: ok?.canViewAmounts ?? false, central, from, to, filters };
      if (kind === "xlsx") await downloadSummaryExcel(opts); else await downloadSummaryPdf(opts);
    } catch {
      toast.error("Could not create the file. Please try again.");
    } finally {
      setExporting(null);
    }
  }

  if (!ok) return <div className="p-6"><PageHeader title="Packing list summary" /><p className="text-sm text-destructive">{(data as { error: string }).error}</p></div>;
  const amounts = ok.canViewAmounts;

  const card = (label: string, n: number, m: Money, tone: string, of = "received", base = total.received) => (
    <div className="rounded-xl border p-4">
      <div className={cn("text-xs font-semibold uppercase tracking-wide", tone)}>{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{qty(n)}</div>
      <div className="text-xs text-muted-foreground">{pct(n, base)} of {of}{amounts ? ` · ${money(m)}` : ""}</div>
    </div>
  );

  return (
    <div className="p-6">
      <PageHeader
        title="Packing list summary"
        description={`What came of each inspected packing list${central ? " across your companies" : ""}: accepted, rejected and kept for repair. Counted from its goods receipts.`}
      />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-xs text-muted-foreground">Received from<input type="date" className={cn(field, "block")} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="space-y-1 text-xs text-muted-foreground">to<input type="date" className={cn(field, "block")} value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        <Button size="sm" onClick={load} disabled={pending}>{pending ? <Spinner /> : "Show"}</Button>
        {central && (
          <select className={field} value={company} onChange={(e) => setCompany(e.target.value)}>
            <option value="">All companies</option>
            {companies.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <select className={field} value={supplier} onChange={(e) => setSupplier(e.target.value)}>
          <option value="">All suppliers</option>
          {suppliers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" disabled={!rows.length || exporting !== null} onClick={() => exportAs("xlsx")}>
            {exporting === "xlsx" ? <Spinner /> : <DownloadIcon className="h-3.5 w-3.5" />}Excel
          </Button>
          <Button variant="outline" size="sm" className="gap-1.5" disabled={!rows.length || exporting !== null} onClick={() => exportAs("pdf")}>
            {exporting === "pdf" ? <Spinner /> : <DownloadIcon className="h-3.5 w-3.5" />}PDF
          </Button>
        </div>
        <Input className="h-9 w-56" placeholder="Search packing list, PO, item" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-xl border p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Packing lists</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">{rows.length}</div>
          <div className="text-xs text-muted-foreground">{qty(total.packed)} packed · {qty(total.received)} received</div>
        </div>
        {card("Accepted", total.accepted, total.a, "text-emerald-600", "SPO qty", total.ordered)}
        <div className="rounded-xl border border-emerald-600/40 bg-emerald-600/5 p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Payable to supplier</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">{amounts ? money(total.pay) : qty(total.payable)}</div>
          <div className="text-xs text-muted-foreground">{qty(total.payable)} accepted, within SPO qty{total.overSpo > 0 ? ` · ${qty(total.overSpo)} over SPO, not payable` : ""}</div>
        </div>
        {card("Rejected", total.rejected, total.r, "text-destructive")}
        {card("Repaired", total.repaired, total.p, "text-amber-600")}
        {card("Short", total.short, total.s, "text-orange-600", "packed", total.packed)}
      </div>
      {!amounts && <p className="mb-3 text-xs text-muted-foreground">Amounts are shown to people with the View Supplier Cost Prices permission.</p>}

      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">No inspected packing lists in this period.</div>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr className="text-right">
                <th className="px-3 py-2 text-left font-medium">Packing list</th>
                {central && <th className="px-3 py-2 text-left font-medium">Company</th>}
                <th className="px-3 py-2 text-left font-medium">Supplier</th>
                <th className="px-3 py-2 text-left font-medium">Received</th>
                <th className="px-3 py-2 font-medium">SPO qty</th>
                <th className="px-3 py-2 font-medium">Packed</th>
                <th className="px-3 py-2 font-medium">Accepted</th>
                <th className="px-3 py-2 font-medium">Payable</th>
                <th className="px-3 py-2 font-medium">Still to come</th>
                <th className="px-3 py-2 font-medium">Rejected</th>
                <th className="px-3 py-2 font-medium">Repaired</th>
                <th className="px-3 py-2 font-medium">Short</th>
                {amounts && <th className="px-3 py-2 font-medium">Payable amount</th>}
                {amounts && <th className="px-3 py-2 font-medium">Rejected value</th>}
                {amounts && <th className="px-3 py-2 font-medium">Repair value</th>}
                {amounts && <th className="px-3 py-2 font-medium">Short value</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const isOpen = open.has(r.id);
                return (
                  <Fragment key={r.id}>
                    <tr className="cursor-pointer border-t text-right hover:bg-muted/30" onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })}>
                      <td className="px-3 py-2 text-left font-medium">
                        <span className="inline-flex items-center gap-1">
                          {isOpen ? <ChevronDownIcon className="h-3.5 w-3.5" /> : <ChevronRightIcon className="h-3.5 w-3.5" />}
                          <Link href={`${base}/${r.id}`} className="hover:underline" onClick={(e) => e.stopPropagation()}>{r.packingListNo}</Link>
                        </span>
                      </td>
                      {central && <td className="px-3 py-2 text-left">{r.company}</td>}
                      <td className="px-3 py-2 text-left">{r.supplier}</td>
                      <td className="px-3 py-2 text-left tabular-nums">{r.date}</td>
                      <td className="px-3 py-2 tabular-nums">{qty(r.ordered)}</td>
                      <td className="px-3 py-2 tabular-nums">{qty(r.packed)}</td>
                      <td className="px-3 py-2 tabular-nums text-emerald-600">{qty(r.accepted)}<div className="text-[10px] text-muted-foreground">{pct(r.accepted, r.ordered)} of SPO</div></td>
                      <td className="px-3 py-2 tabular-nums font-medium">{qty(r.payable)}{r.overSpo > 0 && <div className="text-[10px] font-normal text-destructive">{qty(r.overSpo)} over SPO</div>}</td>
                      <td className={cn("px-3 py-2 tabular-nums", r.balance > 0 && "text-amber-600")}>{qty(r.balance)}</td>
                      <td className={cn("px-3 py-2 tabular-nums", r.rejected && "text-destructive")}>{qty(r.rejected)}</td>
                      <td className={cn("px-3 py-2 tabular-nums", r.repaired && "text-amber-600")}>{qty(r.repaired)}</td>
                      <td className={cn("px-3 py-2 tabular-nums", r.short && "text-orange-600")}>{qty(r.short)}</td>
                      {amounts && <td className="px-3 py-2 tabular-nums font-medium">{money(r.value?.payable)}</td>}
                      {amounts && <td className="px-3 py-2 tabular-nums">{money(r.value?.rejected)}</td>}
                      {amounts && <td className="px-3 py-2 tabular-nums">{money(r.value?.repaired)}</td>}
                      {amounts && <td className="px-3 py-2 tabular-nums">{money(r.value?.short)}</td>}
                    </tr>
                    {isOpen && (
                      <tr className="border-t bg-muted/20">
                        <td colSpan={(amounts ? 15 : 11) + (central ? 1 : 0)} className="px-3 py-2">
                          <table className="w-full text-xs">
                            <thead className="text-muted-foreground">
                              <tr className="text-right">
                                <th className="py-1 pr-2 text-left font-medium">PO</th>
                                <th className="py-1 pr-2 text-left font-medium">Item</th>
                                <th className="py-1 pr-2 font-medium">SPO qty</th>
                                <th className="py-1 pr-2 font-medium">Packed</th>
                                <th className="py-1 pr-2 font-medium">Accepted</th>
                                <th className="py-1 pr-2 font-medium">Payable</th>
                                <th className="py-1 pr-2 font-medium">Accepted to date</th>
                                <th className="py-1 pr-2 font-medium">Still to come</th>
                                <th className="py-1 pr-2 font-medium">Rejected</th>
                                <th className="py-1 pr-2 font-medium">Repaired</th>
                                <th className="py-1 pr-2 font-medium">Short</th>
                                {amounts && <th className="py-1 pr-2 font-medium">SPO unit price</th>}
                                {amounts && <th className="py-1 pr-2 font-medium">Total (payable)</th>}
                                <th className="py-1 text-left font-medium">Remarks</th>
                              </tr>
                            </thead>
                            <tbody>
                              {r.lines.map((l) => (
                                <tr key={l.id} className="border-t text-right align-top">
                                  <td className="py-1 pr-2 text-left">{l.poNo}</td>
                                  <td className="py-1 pr-2 text-left"><div className="font-medium">{l.productCode}</div><div className="text-muted-foreground">{l.description}</div></td>
                                  <td className="py-1 pr-2 tabular-nums">{qty(l.ordered)} {l.uom}</td>
                                  <td className="py-1 pr-2 tabular-nums">{qty(l.packed)}</td>
                                  <td className="py-1 pr-2 tabular-nums">{qty(l.accepted)}<div className="text-[10px] text-muted-foreground">{pct(l.accepted, l.ordered)} of SPO</div></td>
                                  <td className="py-1 pr-2 tabular-nums font-medium">{qty(l.payable)}{l.overSpo > 0 && <div className="text-[10px] font-normal text-destructive">{qty(l.overSpo)} over SPO</div>}</td>
                                  <td className="py-1 pr-2 tabular-nums">{qty(l.acceptedToDate)}</td>
                                  <td className={cn("py-1 pr-2 tabular-nums", l.balance > 0 && "text-amber-600")}>{qty(l.balance)}</td>
                                  <td className={cn("py-1 pr-2 tabular-nums", l.rejected && "text-destructive")}>{qty(l.rejected)}</td>
                                  <td className={cn("py-1 pr-2 tabular-nums", l.repaired && "text-amber-600")}>{qty(l.repaired)}</td>
                                  <td className={cn("py-1 pr-2 tabular-nums", l.short && "text-orange-600")}>{qty(l.short)}{l.short > 0 && l.shortClosed && <div className="text-[10px] text-muted-foreground">{l.shortClosed === "written_off" ? "written off" : "resolved"}</div>}</td>
                                  {amounts && <td className="py-1 pr-2 tabular-nums">{l.netUnitPrice === null ? "" : `${l.currency} ${l.netUnitPrice.toLocaleString("en-MY", { minimumFractionDigits: 2 })}`}</td>}
                                  {amounts && <td className="py-1 pr-2 tabular-nums font-medium">{l.netUnitPrice === null ? "" : `${l.currency} ${(l.payable * l.netUnitPrice).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}</td>}
                                  <td className="py-1 text-left text-muted-foreground">{[l.rejectedNotes && `Rejected: ${l.rejectedNotes}`, l.repairNotes && `Repair: ${l.repairNotes}`].filter(Boolean).join(" · ")}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
