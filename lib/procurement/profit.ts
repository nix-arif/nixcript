// A purchase requisition's expected profit: what its lines sell for on the sales order, less what they cost
// to buy (less the supplier's discounts, converted to MYR at the entered rates) and the miscellaneous expenses.

import { amt, lineCost, pct, type Discount } from "@/lib/procurement/supplier-discount";

/** productCode: the product (line) the expense is for; carried onto the supplier PO that orders that product. Absent: a general expense. */
export type Expense = { description: string; amount: string; productCode?: string | null; /** where it comes from, when not typed on the document ("sponsorship SP-2026-0004") */ source?: string | null };
export type Rates = Record<string, string>;
export type ProfitLine = {
  rowNo: number;
  qty?: string | number | null;
  cost?: string | number | null; // estimated unit cost (the supplier's list price)
  /** the supplier's discount on this line, in percent */
  discountPct?: string | number | null;
  /** or a fixed amount off the line, in its currency */
  discountAmt?: string | number | null;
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
export function prProfit(lines: ProfitLine[], discountShare: number, expenses: Expense[], rates: Rates, supplierDiscount: Discount & { currency?: string | null } = {}) {
  const used = lines.filter((l) => num(l.qty) > 0);
  const foreign = [...new Set(used.map((l) => (l.currency || "MYR").toUpperCase()).filter((c) => c !== "MYR"))].sort();
  const missingRates = foreign.filter((c) => !(num(rates[c]) > 0) && used.some((l) => (l.currency || "MYR").toUpperCase() === c && num(l.cost) > 0));
  const selling = used.reduce((s, l) => s + (l.selling ?? 0) * num(l.qty), 0) * (1 - Math.min(Math.max(discountShare, 0), 1));
  // what is paid: each line less the supplier's discount on it, then less the supplier's overall discount
  const costBeforeOverall = used.reduce((s, l) => {
    const c = (l.currency || "MYR").toUpperCase();
    return s + lineCost(l.qty, l.cost, l.discountPct, l.discountAmt) * (c === "MYR" ? 1 : num(rates[c]));
  }, 0);
  // the whole document's discount: a percentage, or an amount in the currency it was entered in
  const dc = (supplierDiscount.currency || "MYR").toUpperCase();
  const cost = Math.max(costBeforeOverall * (1 - pct(supplierDiscount.pct) / 100) - amt(supplierDiscount.amt) * (dc === "MYR" ? 1 : num(rates[dc])), 0);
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
