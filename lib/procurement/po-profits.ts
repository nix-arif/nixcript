// The expected profit of a list of supplier POs, worked out the way each PO's own Profit box does
// (lib/procurement/profit.ts): what its lines sell for on the sales order (or, with none, on its customer POs)
// less what the PO costs, at the PO's exchange rates, less its miscellaneous expenses. Server-only (reads the database).

import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { customerPurchaseOrder, purchaseOrderCustomerPo, purchaseOrderItem, salesOrder, salesOrderItem } from "@/db/schema";
import { prProfit, type Expense, type ProfitLine, type Rates } from "@/lib/procurement/profit";
import { customerUnitPrice } from "@/lib/intercompany/customer-price";
import { inheritedExpensesForPos } from "@/lib/procurement/inherited-expenses";

type PoForProfit = {
  id: string;
  status: string;
  salesOrderId: string | null;
  currency: string | null;
  discountPct?: string | null;
  discountAmt?: string | null;
  exchangeRates: unknown;
  miscExpenses: unknown;
  purchaseRequisitionId?: string | null;
};

const norm = (c: string | null | undefined) => (c ?? "").trim().toLowerCase();

/**
 * { poId: profit in MYR, or null when it can't be told } for the issued POs.
 * `mayUseCustomerPos`: the viewer may read customer POs, which a PO with no sales order is priced from.
 */
export async function poGrossProfits(pos: PoForProfit[], mayUseCustomerPos: boolean): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  const live = pos.filter((p) => p.status === "confirmed" || p.status === "fulfilled");
  if (live.length === 0) return out;

  const inherited = await inheritedExpensesForPos(live.map((p) => ({ id: p.id, purchaseRequisitionId: p.purchaseRequisitionId ?? null, salesOrderId: p.salesOrderId, miscExpenses: p.miscExpenses })));
  const soIds = [...new Set(live.map((p) => p.salesOrderId).filter((v): v is string => !!v))];
  const cpoLinkedPoIds = live.filter((p) => !p.salesOrderId).map((p) => p.id);
  const [items, soItems, sos, links] = await Promise.all([
    db.select({
      poId: purchaseOrderItem.purchaseOrderId, rowNo: purchaseOrderItem.rowNo, qty: purchaseOrderItem.qty, cost: purchaseOrderItem.unitPrice, discountPct: purchaseOrderItem.discountPct, discountAmt: purchaseOrderItem.discountAmt,
      currency: purchaseOrderItem.currency, productCode: purchaseOrderItem.productCode, cpoNo: purchaseOrderItem.customerPoNo,
    }).from(purchaseOrderItem).where(inArray(purchaseOrderItem.purchaseOrderId, live.map((p) => p.id))),
    soIds.length > 0
      ? db.select({ soId: salesOrderItem.salesOrderId, productCode: salesOrderItem.productCode, unitPrice: salesOrderItem.unitPrice, discountPct: salesOrderItem.discountPct, sourceCustomerPoNo: salesOrderItem.sourceCustomerPoNo })
          .from(salesOrderItem).where(inArray(salesOrderItem.salesOrderId, soIds))
      : Promise.resolve([]),
    soIds.length > 0
      ? db.select({ id: salesOrder.id, subtotal: salesOrder.subtotal, discount: salesOrder.overallDiscountAmt }).from(salesOrder).where(inArray(salesOrder.id, soIds))
      : Promise.resolve([]),
    mayUseCustomerPos && cpoLinkedPoIds.length > 0
      ? db.select({ poId: purchaseOrderCustomerPo.purchaseOrderId, cpoId: purchaseOrderCustomerPo.customerPoId }).from(purchaseOrderCustomerPo).where(inArray(purchaseOrderCustomerPo.purchaseOrderId, cpoLinkedPoIds))
      : Promise.resolve([]),
  ]);
  const cpoIds = [...new Set(links.map((l) => l.cpoId))];
  const cpos = cpoIds.length > 0
    ? await db.select({ id: customerPurchaseOrder.id, no: customerPurchaseOrder.customerPoNo, currency: customerPurchaseOrder.currency, items: customerPurchaseOrder.items, discount: customerPurchaseOrder.overallDiscountAmt })
        .from(customerPurchaseOrder).where(inArray(customerPurchaseOrder.id, cpoIds))
    : [];

  for (const po of live) {
    const mine = items.filter((i) => i.poId === po.id);
    const poCurrency = po.currency || "MYR";
    let lines: ProfitLine[];
    let discountShare = 0;

    if (po.salesOrderId) {
      const soLines = soItems.filter((i) => i.soId === po.salesOrderId);
      const so = sos.find((s) => s.id === po.salesOrderId);
      const subtotal = Number(so?.subtotal ?? 0);
      discountShare = subtotal > 0 ? (Number(so?.discount ?? 0) || 0) / subtotal : 0;
      lines = mine.map((l) => {
        const code = norm(l.productCode);
        const sold = code ? soLines.filter((i) => norm(i.productCode) === code).sort((a, b) => Number(b.sourceCustomerPoNo === l.cpoNo) - Number(a.sourceCustomerPoNo === l.cpoNo)) : [];
        const priced = sold.find((i) => Number(i.unitPrice) > 0);
        // 0: in a set priced as a whole; null: not on the sales order
        const selling = priced ? Number(priced.unitPrice) * (1 - (Number(priced.discountPct) || 0) / 100) : sold.length > 0 ? 0 : null;
        return { rowNo: l.rowNo, qty: l.qty, cost: l.cost, discountPct: l.discountPct, discountAmt: l.discountAmt, currency: l.currency ?? poCurrency, selling };
      });
    } else {
      // no sales order: priced from its customer POs (a foreign-currency customer price is unknown, not converted)
      const mineCpos = cpos.filter((c) => links.some((l) => l.poId === po.id && l.cpoId === c.id));
      if (mineCpos.length === 0) { out.set(po.id, null); continue; }
      const gross = mineCpos.reduce((s, c) => s + (c.items ?? []).reduce((t, i) => t + (Number(i.totalPrice) || 0), 0), 0);
      const discount = mineCpos.reduce((s, c) => s + (Number(c.discount) || 0), 0);
      discountShare = gross > 0 ? discount / gross : 0;
      lines = mine.map((l) => {
        const code = norm(l.productCode);
        const own = [...mineCpos].sort((a, b) => Number(b.no === l.cpoNo) - Number(a.no === l.cpoNo));
        let selling: number | null = null;
        for (const c of own) {
          const it = (c.items ?? []).find((x) => norm(x.productCode) === code && x.lineType !== "rent");
          const unit = it && !Number((it as { setPrice?: string }).setPrice) ? customerUnitPrice(it) : 0;
          if (unit > 0) { selling = (c.currency || "MYR") === "MYR" ? unit : null; break; }
        }
        return { rowNo: l.rowNo, qty: l.qty, cost: l.cost, discountPct: l.discountPct, discountAmt: l.discountAmt, currency: l.currency ?? poCurrency, selling };
      });
    }

    const expenses = [...(Array.isArray(po.miscExpenses) ? (po.miscExpenses as Expense[]) : []), ...(inherited.get(po.id) ?? [])];
    const rates = (po.exchangeRates && typeof po.exchangeRates === "object" ? po.exchangeRates : {}) as Rates;
    out.set(po.id, prProfit(lines, discountShare, expenses, rates, { pct: po.discountPct, amt: po.discountAmt, currency: poCurrency }).profit);
  }
  return out;
}
