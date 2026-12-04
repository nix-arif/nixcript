// The expected profit of a list of requisitions, worked out the way each requisition's own Profit box does
// (lib/procurement/profit.ts): the sales order's selling prices less what the lines cost to buy, at the entered
// exchange rates, less the miscellaneous expenses. Server-only (reads the database).

import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { purchaseRequisitionItem, salesOrder, salesOrderItem } from "@/db/schema";
import { prProfit, type Expense, type ProfitLine, type Rates } from "@/lib/procurement/profit";
import { sponsorshipExpensesForPrs } from "@/lib/sponsorship/for-so";

type PrForProfit = {
  id: string;
  status: string;
  salesOrderId: string | null;
  exchangeRates: unknown;
  miscExpenses: unknown;
  discountPct?: string | null;
  discountAmt?: string | null;
};

const norm = (c: string | null | undefined) => (c ?? "").trim().toLowerCase();

/** { prId: profit in MYR, or null when it can't be told (no sales order, a currency without a rate) } for the live requisitions */
export async function prGrossProfits(prs: PrForProfit[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  const live = prs.filter((p) => !["draft", "cancelled", "rejected"].includes(p.status));
  if (live.length === 0) return out;

  const sponsored = await sponsorshipExpensesForPrs(live.map((p) => ({ id: p.id, salesOrderId: p.salesOrderId })));
  const soIds = [...new Set(live.map((p) => p.salesOrderId).filter((v): v is string => !!v))];
  const [items, soItems, sos] = await Promise.all([
    db.select({
      prId: purchaseRequisitionItem.purchaseRequisitionId, rowNo: purchaseRequisitionItem.rowNo, qty: purchaseRequisitionItem.qty,
      cost: purchaseRequisitionItem.estimatedUnitCost, discountPct: purchaseRequisitionItem.discountPct, discountAmt: purchaseRequisitionItem.discountAmt, currency: purchaseRequisitionItem.currency,
      productCode: purchaseRequisitionItem.productCode, cpoNo: purchaseRequisitionItem.cpoNo,
    }).from(purchaseRequisitionItem).where(inArray(purchaseRequisitionItem.purchaseRequisitionId, live.map((p) => p.id))),
    soIds.length > 0
      ? db.select({
          soId: salesOrderItem.salesOrderId, productCode: salesOrderItem.productCode, unitPrice: salesOrderItem.unitPrice,
          discountPct: salesOrderItem.discountPct, sourceCustomerPoNo: salesOrderItem.sourceCustomerPoNo,
        }).from(salesOrderItem).where(inArray(salesOrderItem.salesOrderId, soIds))
      : Promise.resolve([]),
    soIds.length > 0
      ? db.select({ id: salesOrder.id, subtotal: salesOrder.subtotal, discount: salesOrder.overallDiscountAmt }).from(salesOrder).where(inArray(salesOrder.id, soIds))
      : Promise.resolve([]),
  ]);

  for (const pr of live) {
    if (!pr.salesOrderId) { out.set(pr.id, null); continue; }
    const mine = soItems.filter((i) => i.soId === pr.salesOrderId);
    const so = sos.find((s) => s.id === pr.salesOrderId);
    const subtotal = Number(so?.subtotal ?? 0);
    const discountShare = subtotal > 0 ? (Number(so?.discount ?? 0) || 0) / subtotal : 0;

    const lines: ProfitLine[] = items.filter((i) => i.prId === pr.id).map((l) => {
      const code = norm(l.productCode);
      // the line's own customer PO first, then any line of the order with that code
      const sold = code
        ? mine.filter((i) => norm(i.productCode) === code).sort((a, b) => Number(b.sourceCustomerPoNo === l.cpoNo) - Number(a.sourceCustomerPoNo === l.cpoNo))
        : [];
      const priced = sold.find((i) => Number(i.unitPrice) > 0);
      // 0: in a set priced as a whole; null: not on the sales order
      const selling = priced ? Number(priced.unitPrice) * (1 - (Number(priced.discountPct) || 0) / 100) : sold.length > 0 ? 0 : null;
      return { rowNo: l.rowNo, qty: l.qty, cost: l.cost, discountPct: l.discountPct, discountAmt: l.discountAmt, currency: l.currency, selling };
    });
    const expenses = [...(Array.isArray(pr.miscExpenses) ? (pr.miscExpenses as Expense[]) : []), ...(sponsored.get(pr.id) ?? [])];
    const rates = (pr.exchangeRates && typeof pr.exchangeRates === "object" ? pr.exchangeRates : {}) as Rates;
    // a whole-requisition amount is in the currency the lines share (MYR when they are mixed)
    const currencies = [...new Set(lines.map((l) => (l.currency || "MYR").toUpperCase()))];
    out.set(pr.id, prProfit(lines, discountShare, expenses, rates, { pct: pr.discountPct, amt: pr.discountAmt, currency: currencies.length === 1 ? currencies[0] : "MYR" }).profit);
  }
  return out;
}
