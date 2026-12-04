"use client";

// On a sales order's page: how far it has got — delivered vs ordered, what was invoiced and paid, what was bought for it
// from suppliers (and the profit on that), in one place.

import { useRouter } from "next/navigation";
import { CheckCircle2Icon, ReceiptIcon, TruckIcon, ShoppingBagIcon, HeartHandshakeIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { soLineQty } from "@/lib/sales-order/set-qty";
import type { SoFulfilment, SalesOrderWithItems } from "@/server/sales-order";

const money = (v: string | number | null | undefined, cur = "RM") => `${cur} ${Number(v ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (n: number) => n.toLocaleString("en-MY", { maximumFractionDigits: 2 });
const day = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" }) : "");
const label = (s: string) => s.replace(/_/g, " ");

const poTone = (s: string) => (s === "fulfilled" ? "bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-400" : s === "confirmed" ? "bg-blue-50 text-blue-700 dark:bg-blue-900/20 dark:text-blue-400" : "bg-muted text-muted-foreground");
const invTone = (s: string) => (s === "paid" ? "bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-400" : "bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400");

function Bar({ value, total }: { value: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;
  return (
    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn("h-full rounded-full", pct >= 100 ? "bg-green-500" : "bg-blue-500")} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function SoFulfilmentSections({ order, itemDeliveredQtys, doCount, fulfilment }: {
  order: SalesOrderWithItems;
  itemDeliveredQtys: Record<string, number>;
  doCount: number;
  fulfilment: SoFulfilment | null;
}) {
  const router = useRouter();
  if (!["confirmed", "fulfilled"].includes(order.status) && !(fulfilment && (fulfilment.invoices.length || fulfilment.supplierPos.length || fulfilment.sponsorships?.length))) return null;

  const ordered = order.items.reduce((n, i) => n + soLineQty(i), 0);
  const delivered = order.items.reduce((n, i) => n + Math.min(itemDeliveredQtys[i.id] ?? 0, soLineQty(i)), 0);
  const invoiced = (fulfilment?.invoices ?? []).reduce((n, i) => n + (parseFloat(i.grandTotal) || 0), 0);
  const paid = (fulfilment?.invoices ?? []).reduce((n, i) => n + (i.status === "paid" ? parseFloat(i.paidAmount ?? i.grandTotal) || 0 : parseFloat(i.paidAmount ?? "0") || 0), 0);
  const total = parseFloat(order.grandTotal ?? "0") || 0;

  return (
    <>
      <section className="border border-border rounded-xl p-4 space-y-3">
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><CheckCircle2Icon className="w-3.5 h-3.5" /> Fulfilment progress</h2>
        <div className="grid gap-4 sm:grid-cols-3 text-xs">
          <div className="space-y-1">
            <div className="flex justify-between"><span className="text-muted-foreground">Delivered</span><span className="tabular-nums font-medium">{qty(delivered)} of {qty(ordered)}</span></div>
            <Bar value={delivered} total={ordered} />
            <p className="text-[10px] text-muted-foreground">{doCount} delivery order{doCount !== 1 ? "s" : ""}{ordered - delivered > 0 && ` · ${qty(ordered - delivered)} still to deliver`}</p>
          </div>
          <div className="space-y-1">
            <div className="flex justify-between"><span className="text-muted-foreground">Invoiced</span><span className="tabular-nums font-medium">{money(invoiced)} of {money(total)}</span></div>
            <Bar value={invoiced} total={total} />
            <p className="text-[10px] text-muted-foreground">{fulfilment?.invoices.length ?? 0} invoice{(fulfilment?.invoices.length ?? 0) !== 1 ? "s" : ""}</p>
          </div>
          <div className="space-y-1">
            <div className="flex justify-between"><span className="text-muted-foreground">Paid</span><span className="tabular-nums font-medium">{money(paid)} of {money(invoiced)}</span></div>
            <Bar value={paid} total={invoiced} />
            <p className="text-[10px] text-muted-foreground">{invoiced - paid > 0.005 ? `${money(invoiced - paid)} outstanding` : invoiced > 0 ? "Nothing outstanding" : "Nothing invoiced yet"}</p>
          </div>
        </div>
      </section>

      {fulfilment && fulfilment.invoices.length > 0 && (
        <section className="border border-border rounded-xl p-4 space-y-2">
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><ReceiptIcon className="w-3.5 h-3.5" /> Invoices</h2>
          <ul className="divide-y divide-border/60">
            {fulfilment.invoices.map((i) => (
              <li key={i.id}>
                <button type="button" onClick={() => router.push(`/dashboard/fulfillment/invoice/${i.id}`)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2 text-left text-xs hover:bg-muted/30">
                  <span className="font-mono font-medium text-blue-600 dark:text-blue-400">{i.invoiceNo}</span>
                  <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium capitalize", invTone(i.status))}>{label(i.status)}</span>
                  {i.invoiceDate && <span className="text-muted-foreground">{day(i.invoiceDate)}</span>}
                  {i.dueDate && i.status !== "paid" && <span className="text-muted-foreground">due {day(i.dueDate)}</span>}
                  <span className="ml-auto tabular-nums font-medium">{money(i.grandTotal)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {fulfilment?.sponsorships && fulfilment.sponsorships.length > 0 && (
        <section className="border border-border rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><HeartHandshakeIcon className="w-3.5 h-3.5" /> Sponsorships</h2>
            <span className="text-[11px] tabular-nums text-muted-foreground" title="Counted in the profit once approved">
              Counted {money(fulfilment.sponsorships.reduce((n, x) => n + (x.cost ?? 0), 0))}
            </span>
          </div>
          <ul className="divide-y divide-border/60">
            {fulfilment.sponsorships.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => router.push(`/dashboard/sponsorship/${x.id}`)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2 text-left text-xs hover:bg-muted/30">
                  <span className="font-mono font-medium text-blue-600 dark:text-blue-400">{x.sponsorshipNo}</span>
                  <span className="truncate">{x.title}</span>
                  <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-muted text-muted-foreground capitalize">{label(x.status.toLowerCase())}</span>
                  {x.productCode && <span className="font-mono text-[10px] text-muted-foreground">for {x.productCode}</span>}
                  <span className="ml-auto tabular-nums font-medium">{x.cost != null ? money(x.cost) : <span className="font-normal text-muted-foreground">{money(x.requested)} requested · not counted yet</span>}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {fulfilment && fulfilment.supplierPos.length > 0 && (
        <section className="border border-border rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><ShoppingBagIcon className="w-3.5 h-3.5" /> Supplier POs</h2>
            <div className="flex items-center gap-3 text-[11px] tabular-nums text-muted-foreground">
              {fulfilment.orderedCost && fulfilment.orderedCost.length > 0 && <span>Cost {fulfilment.orderedCost.map((c) => money(c.amount, c.currency)).join(" + ")}</span>}
              {fulfilment.profit != null && (
                <span className={cn("font-medium", fulfilment.profit >= 0 ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400")} title="Profit on the lines already ordered from suppliers">
                  Profit on ordered lines {money(fulfilment.profit)}
                </span>
              )}
            </div>
          </div>
          <ul className="divide-y divide-border/60">
            {fulfilment.supplierPos.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => router.push(`/dashboard/procurement/purchase-order/${p.id}`)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2 text-left text-xs hover:bg-muted/30">
                  <TruckIcon className="w-3 h-3 text-muted-foreground shrink-0" />
                  <span className="font-mono font-medium text-blue-600 dark:text-blue-400">{p.poNo}</span>
                  <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium capitalize", poTone(p.status))}>{label(p.status)}</span>
                  {p.supplierName && <span className="text-muted-foreground">{p.supplierName}</span>}
                  <span className="text-muted-foreground">{p.lines} line{p.lines !== 1 ? "s" : ""}</span>
                  {p.expectedDeliveryDate && <span className="text-muted-foreground">expected {day(p.expectedDeliveryDate)}</span>}
                  {p.grandTotal != null && <span className="ml-auto tabular-nums font-medium">{money(p.grandTotal, p.currency ?? "MYR")}</span>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
