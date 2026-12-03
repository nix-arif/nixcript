"use client";

// The supplier PO's profit: the requisition's calculation, on the PO's own lines and prices.

import { useProfitContext, useSellingPrices } from "@/app/dashboard/procurement/requisition/_pricing";
import { PrProfit } from "@/app/dashboard/procurement/requisition/_profit";
import type { Expense, Rates } from "@/lib/procurement/profit";

type ProfitItem = {
  _key: string;
  rowNo: number;
  productCode?: string | null;
  description?: string | null;
  qty?: string | null;
  unitPrice?: string | null;
  discountPct?: string | null;
  discountAmt?: string | null;
  currency?: string | null;
  customerPoNo?: string | null;
};

export function PoProfit({ lockedExpenses, items, currency, salesOrderId, customerPoIds, organizationId, expenses, rates, onExpenses, onRates, supplierDiscount }: {
  items: ProfitItem[];
  currency: string;
  salesOrderId?: string | null;
  customerPoIds: string[];
  organizationId?: string;
  expenses: Expense[];
  rates: Rates;
  /** the supplier's discount on the whole PO: a percentage or an amount (in its currency) */
  supplierDiscount?: { pct?: string | null; amt?: string | null; currency?: string | null };
  /** the requisition's expenses for this PO's products (read from it, not copied) */
  lockedExpenses?: Expense[];
  /** absent: read only (a saved PO) */
  onExpenses?: (expenses: Expense[]) => void;
  onRates?: (rates: Rates) => void;
}) {
  const context = useProfitContext(salesOrderId, customerPoIds, organizationId);
  const selling = useSellingPrices(salesOrderId, items.map((i) => ({ key: i._key, productCode: i.productCode, cpoNo: i.customerPoNo })), customerPoIds, organizationId);
  const fromCpo = !salesOrderId && customerPoIds.length > 0;

  // nothing to show on a saved PO with no customer order behind it and no expenses
  if (!onExpenses && !salesOrderId && !fromCpo && expenses.length === 0 && !(lockedExpenses?.length) && items.every((i) => (i.currency ?? currency) === "MYR")) return null;

  return (
    <PrProfit
      lockedExpenses={lockedExpenses}
      lineChoices={[...new Map(items.filter((l) => l.productCode).map((l) => [l.productCode as string, { code: l.productCode as string, label: l.productCode as string }])).values()]}
      lines={items.filter((i) => i.description || i.productCode).map((i) => {
        const s = selling[i._key];
        // a foreign-currency customer price isn't converted, so it counts as unknown
        const sold = fromCpo
          ? s?.cpo && s.cpo.currency === "MYR" ? Number(s.cpo.price) : null
          : s?.so ? Number(s.so.price) : s?.onSo ? 0 : null;
        return { rowNo: i.rowNo, qty: i.qty, cost: i.unitPrice, discountPct: i.discountPct, discountAmt: i.discountAmt, currency: i.currency ?? currency, selling: sold };
      })}
      source={salesOrderId ? "sales order" : "customer PO"}
      discountShare={context.discountShare} canSeeProfit={context.canSeeProfit} hasSalesOrder={!!salesOrderId || fromCpo}
      expenses={expenses} rates={rates} onExpenses={onExpenses} onRates={onRates} supplierDiscount={supplierDiscount}
    />
  );
}
