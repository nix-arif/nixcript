"use client";

// The supplier PO's profit: the requisition's calculation, on the PO's own lines and prices.

import { useProfitContext, useSellingPrices } from "@/app/dashboard/procurement/requisition/_pricing";
import { PrProfit } from "@/app/dashboard/procurement/requisition/_profit";
import type { Expense, Rates } from "@/lib/procurement/profit";
import type { LineItem } from "./po-item-fields";

export function PoProfit({ items, currency, salesOrderId, customerPoIds, organizationId, expenses, rates, onExpenses, onRates }: {
  items: LineItem[];
  currency: string;
  salesOrderId?: string | null;
  customerPoIds: string[];
  organizationId?: string;
  expenses: Expense[];
  rates: Rates;
  onExpenses: (expenses: Expense[]) => void;
  onRates: (rates: Rates) => void;
}) {
  const context = useProfitContext(salesOrderId, customerPoIds, organizationId);
  const selling = useSellingPrices(salesOrderId, items.map((i) => ({ key: i._key, productCode: i.productCode, cpoNo: i.customerPoNo })), customerPoIds, organizationId);
  const fromCpo = !salesOrderId && customerPoIds.length > 0;

  return (
    <PrProfit
      lines={items.filter((i) => i.description || i.productCode).map((i) => {
        const s = selling[i._key];
        // a foreign-currency customer price isn't converted, so it counts as unknown
        const sold = fromCpo
          ? s?.cpo && s.cpo.currency === "MYR" ? Number(s.cpo.price) : null
          : s?.so ? Number(s.so.price) : s?.onSo ? 0 : null;
        return { rowNo: i.rowNo, qty: i.qty, cost: i.unitPrice, currency: i.currency ?? currency, selling: sold };
      })}
      source={salesOrderId ? "sales order" : "customer PO"}
      discountShare={context.discountShare} canSeeProfit={context.canSeeProfit} hasSalesOrder={!!salesOrderId || fromCpo}
      expenses={expenses} rates={rates} onExpenses={onExpenses} onRates={onRates}
    />
  );
}
