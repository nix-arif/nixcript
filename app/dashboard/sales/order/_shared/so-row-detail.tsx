import { cn } from "@/lib/utils";
import type { SalesOrderListRow } from "@/server/sales-order";

const money = (v: string | number | null | undefined) => `RM ${Number(v ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;
const day = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" }) : null;
const qty = (n: number) => n.toLocaleString("en-MY", { maximumFractionDigits: 2 });

const chip = "inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md border";
const tone = {
  neutral: "border-border/60 bg-muted/40 text-muted-foreground",
  good: "border-green-200 dark:border-green-800 bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400",
  warn: "border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400",
  info: "border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300",
};
const prTone = (s: string) => (s === "ordered" ? tone.good : s === "approved" || s === "partially_ordered" ? tone.info : tone.neutral);
const poTone = (s: string) => (s === "fulfilled" ? tone.good : s === "confirmed" ? tone.info : tone.neutral);
const invTone = (s: string) => (s === "paid" ? tone.good : tone.warn);
const label = (s: string) => s.replace(/_/g, " ");

// The extra detail under a sales order row on the lists: the first lines, delivery and invoices, what was raised from it
// for suppliers, the money, and who submitted and approved it, so the order needn't be opened to see where it stands.
// showMoney false: no prices, totals or profit.
export function SoRowDetail({ o, showMoney = true }: { o: SalesOrderListRow; showMoney?: boolean }) {
  const d = o.detail;
  if (!d) return null;
  const open = ["confirmed", "fulfilled"].includes(o.status);
  const due = o.deliveryDate ? new Date(o.deliveryDate) : o.cpoCustomers.map((c) => c.deliveryDate).filter(Boolean).map((x) => new Date(x as Date)).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  const remaining = Math.max(d.orderedQty - d.deliveredQty, 0);
  const overdue = !!due && o.status === "confirmed" && remaining > 0 && due.getTime() < new Date().setHours(0, 0, 0, 0);
  const discount = Number(o.overallDiscountAmt) > 0 ? money(o.overallDiscountAmt) : Number(o.overallDiscountPct) > 0 ? `${Number(o.overallDiscountPct)}%` : "";

  return (
    <div className="mt-2 pt-2 border-t border-border/50 space-y-1.5">
      {d.items.length > 0 && (
        <ul className="space-y-0.5">
          {d.items.map((i, n) => (
            <li key={n} className="flex items-baseline gap-2 text-[11px] text-muted-foreground">
              {i.productCode && <span className="font-mono shrink-0 text-foreground/70">{i.productCode}</span>}
              <span className="truncate">{i.description}</span>
              <span className="ml-auto shrink-0 tabular-nums">
                {qty(Number(i.qty))}{i.uom ? ` ${i.uom}` : ""}{showMoney && i.unitPrice != null && Number(i.unitPrice) > 0 && ` × ${money(i.unitPrice)}`}
              </span>
            </li>
          ))}
          {d.itemCount > d.items.length && <li className="text-[10px] text-muted-foreground/70">+{d.itemCount - d.items.length} more line{d.itemCount - d.items.length !== 1 ? "s" : ""}</li>}
        </ul>
      )}

      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[10px] text-muted-foreground tabular-nums">
        {showMoney && (
          <>
            <span>Subtotal {money(o.subtotal)}</span>
            {discount && <span>Discount {discount}</span>}
            {Number(o.sst) > 0 && <span>SST {money(o.sst)}</span>}
            {d.sponsored != null && <span title="Approved sponsorships made for this order">Sponsored {money(d.sponsored)}</span>}
            {d.profit != null && (
              <span className={cn("font-medium", d.profit >= 0 ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400")} title="Profit on the lines already ordered from suppliers">
                Profit on ordered lines {money(d.profit)}
              </span>
            )}
          </>
        )}
        {due && <span className={cn(overdue && "text-red-600 dark:text-red-400 font-medium")}>Delivery by {day(due)}{overdue && " · overdue"}</span>}
        {d.submittedByName && <span>Submitted by {d.submittedByName}{o.submittedAt ? ` · ${day(o.submittedAt)}` : ""}</span>}
        {d.approvedByName && <span>Approved by {d.approvedByName}{o.approvedAt ? ` · ${day(o.approvedAt)}` : ""}</span>}
      </div>

      {(d.deliveryOrders.length > 0 || d.invoices.length > 0 || d.requisitions.length > 0 || d.supplierPos.length > 0 || (open && d.orderedQty > 0)) && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {open && d.orderedQty > 0 && (
            <span className={cn(chip, remaining === 0 ? tone.good : d.deliveredQty > 0 ? tone.warn : tone.neutral)} title="Delivered quantity of the ordered quantity">
              Delivered {qty(d.deliveredQty)} of {qty(d.orderedQty)}
            </span>
          )}
          {d.deliveryOrders.map((x) => <span key={x.id} className={cn(chip, "font-mono", tone.neutral)} title={`Delivery order · ${label(x.status)}`}>{x.doNo}</span>)}
          {d.invoices.map((x) => <span key={x.id} className={cn(chip, "font-mono", invTone(x.status))} title={`Invoice · ${label(x.status)}`}>{x.invoiceNo} · {label(x.status)}</span>)}
          {d.requisitions.map((x) => <span key={x.id} className={cn(chip, "font-mono", prTone(x.status))} title={`Requisition · ${label(x.status)}`}>{x.prNo} · {label(x.status)}</span>)}
          {d.supplierPos.map((x) => <span key={x.id} className={cn(chip, "font-mono", poTone(x.status))} title={`Supplier PO · ${label(x.status)}`}>{x.poNo} · {label(x.status)}</span>)}
        </div>
      )}
    </div>
  );
}
