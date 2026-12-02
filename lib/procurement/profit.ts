// A purchase requisition's expected profit: what its lines sell for on the sales order, less what they cost
// to buy (less the supplier's discounts, converted to MYR at the entered rates) and the miscellaneous expenses.

import { lineCost, pct } from "@/lib/procurement/supplier-discount";

export type Expense = { description: string; amount: string };
export type Rates = Record<string, string>;
export type ProfitLine = {
  rowNo: number;
  qty?: string | number | null;
  cost?: string | number | null; // estimated unit cost (the supplier's list price)
  /** the supplier's discount on this line, in percent */
  discountPct?: string | number | null;
  currency?: string | null;
  /** the sales order's unit price after the line discount; 0: in a set priced as a whole; null: not on the sales order */
  selling: number | null;
};

const num = (v: string | number | null | undefined) => {
  const n = parseFloat(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};

/**
 * discountShare: the sales order's overall discount as a share of its subtotal (0.1: 10%). `profit` is null
 * while a currency on the lines has no rate. `unpriced`: rows not on the sales order, whose selling price is
 * unknown (their cost counts, their selling doesn't).
 */
export function prProfit(lines: ProfitLine[], discountShare: number, expenses: Expense[], rates: Rates, supplierDiscountPct: string | number | null = 0) {
  const used = lines.filter((l) => num(l.qty) > 0);
  const foreign = [...new Set(used.map((l) => (l.currency || "MYR").toUpperCase()).filter((c) => c !== "MYR"))].sort();
  const missingRates = foreign.filter((c) => !(num(rates[c]) > 0) && used.some((l) => (l.currency || "MYR").toUpperCase() === c && num(l.cost) > 0));
  const selling = used.reduce((s, l) => s + (l.selling ?? 0) * num(l.qty), 0) * (1 - Math.min(Math.max(discountShare, 0), 1));
  // what is paid: each line less the supplier's discount on it, then less the supplier's overall discount
  const cost = used.reduce((s, l) => {
    const c = (l.currency || "MYR").toUpperCase();
    return s + lineCost(l.qty, l.cost, l.discountPct) * (c === "MYR" ? 1 : num(rates[c]));
  }, 0) * (1 - pct(supplierDiscountPct) / 100);
  const misc = expenses.reduce((s, e) => s + num(e.amount), 0);
  const profit = missingRates.length ? null : selling - cost - misc;
  return {
    selling, cost: missingRates.length ? null : cost, misc, profit,
    margin: profit !== null && selling > 0 ? (profit / selling) * 100 : null,
    foreign, missingRates,
    unpriced: used.filter((l) => l.selling === null).map((l) => l.rowNo),
    // rows with no cost yet: the profit is overstated until they have one
    uncosted: used.filter((l) => !(num(l.cost) > 0)).map((l) => l.rowNo),
  };
}
