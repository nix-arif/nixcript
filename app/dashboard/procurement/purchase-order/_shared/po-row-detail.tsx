import { cn } from "@/lib/utils";
import { discountText } from "@/lib/procurement/supplier-discount";
import type { PurchaseOrderListRow } from "@/server/purchase-order";

const money = (v: string | number | null | undefined, currency = "MYR") =>
  `${currency} ${Number(v ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;
const day = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" }) : null;
const qty = (n: number) => n.toLocaleString("en-MY", { maximumFractionDigits: 2 });

// The extra detail under a supplier PO row on the lists: the first lines, the dates, the money and the links, so the
// PO needn't be opened to see where it stands.
// showMoney false (the centralized list, for a company's PO the viewer can't open): no prices, totals or profit.
export function PoRowDetail({ o, showMoney = true }: { o: PurchaseOrderListRow; showMoney?: boolean }) {
  const d = o.detail;
  if (!d) return null;
  const currency = o.currency ?? "MYR";
  const discount = discountText({ pct: o.discountPct, amt: o.discountAmt }, currency);
  const open = ["submitted", "confirmed"].includes(o.status);
  const due = o.expectedDeliveryDate ? new Date(o.expectedDeliveryDate) : null;
  const overdue = !!due && open && o.receivedPct < 100 && due.getTime() < new Date().setHours(0, 0, 0, 0);
  const outstanding = Math.max(d.orderedQty - d.receivedQty, 0);
  const chip = "inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md border border-border/60 bg-muted/40 text-muted-foreground";

  return (
    <div className="mt-2 pt-2 border-t border-border/50 space-y-1.5">
      {d.items.length > 0 && (
        <ul className="space-y-0.5">
          {d.items.map((i, n) => (
            <li key={n} className="flex items-baseline gap-2 text-[11px] text-muted-foreground">
              {i.productCode && <span className="font-mono shrink-0 text-foreground/70">{i.productCode}</span>}
              <span className="truncate">{i.description}</span>
              <span className="ml-auto shrink-0 tabular-nums">
                {Number(i.qty).toLocaleString("en-MY", { maximumFractionDigits: 2 })}{i.uom ? ` ${i.uom}` : ""}
                {showMoney && i.unitPrice != null && ` × ${money(i.unitPrice, i.currency ?? currency)}`}
              </span>
            </li>
          ))}
          {d.itemCount > d.items.length && <li className="text-[10px] text-muted-foreground/70">+{d.itemCount - d.items.length} more line{d.itemCount - d.items.length !== 1 ? "s" : ""}</li>}
        </ul>
      )}

      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[10px] text-muted-foreground">
        {o.poDate && <span>PO date {day(o.poDate)}</span>}
        {due && <span className={cn(overdue && "text-red-600 dark:text-red-400 font-medium")}>Expected {day(due)}{overdue && " · overdue"}</span>}
        {d.approvedByName && <span>Approved by {d.approvedByName}{d.approvedAt ? ` · ${day(d.approvedAt)}` : ""}</span>}
        {d.hasQuotation && <span className={chip}>Quotation attached</span>}
      </div>

      {showMoney && <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[10px] tabular-nums text-muted-foreground">
        <span>Subtotal {money(o.subtotal, currency)}</span>
        {discount && <span>Discount {discount}</span>}
        {Number(o.sst) > 0 && <span>SST {money(o.sst, currency)}</span>}
        {o.grossProfit != null && (
          <span className={cn("font-medium", o.grossProfit >= 0 ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400")}>
            Profit {money(o.grossProfit)}
          </span>
        )}
      </div>}

      <div className="flex items-center gap-1.5 flex-wrap">
        {d.intercompanyWith && <span className={cn(chip, "bg-indigo-50 dark:bg-indigo-900/20 text-indigo-700 dark:text-indigo-400 border-indigo-200 dark:border-indigo-800")} title="Supplied by a sister company">Intercompany · {d.intercompanyWith}</span>}
        {d.salesOrderNo && <span className={cn(chip, "font-mono")}>{d.salesOrderNo}</span>}
        {d.orderedQty > 0 && (open || o.status === "fulfilled") && (
          <span className={chip}>Ordered {qty(d.orderedQty)} · Received {qty(d.receivedQty)}{outstanding > 0 && ` · Outstanding ${qty(outstanding)}`}</span>
        )}
        {d.goodsReceiptNos.map((g) => <span key={g} className={cn(chip, "font-mono")}>{g}</span>)}
      </div>
    </div>
  );
}
