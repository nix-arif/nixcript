// A supplier's discount on a requisition or a supplier PO: on each line, and on the whole. Either a percentage or a
// fixed amount (the amount in the line's / document's currency). The unit cost is the supplier's list price; what is
// paid is that less the line's discount, less the overall discount.

const num = (v: string | number | null | undefined) => {
  const n = parseFloat(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};
/** a percentage kept between 0 and 100 */
export const pct = (v: string | number | null | undefined) => Math.min(Math.max(num(v), 0), 100);
/** an amount that is not negative */
export const amt = (v: string | number | null | undefined) => Math.max(num(v), 0);

/** a discount as entered: a percentage or a fixed amount */
export type Discount = { pct?: string | number | null; amt?: string | number | null };

/** what is left of `total` after the discount (never below 0) */
export const afterDiscount = (total: number, d: Discount) => Math.max(total * (1 - pct(d.pct) / 100) - amt(d.amt), 0);

/** the line's cost after its own discount: unit cost × quantity, less the line discount (a percentage or an amount) */
export const lineCost = (qty: string | number | null | undefined, unitCost: string | number | null | undefined, linePct?: string | number | null, lineAmt?: string | number | null) =>
  afterDiscount(num(qty) * num(unitCost), { pct: linePct, amt: lineAmt });

/** "10%" or "RM 50.00" ("" when there is none) */
export function discountText(d: Discount, currency = "MYR"): string {
  if (amt(d.amt) > 0) return `${currency === "MYR" ? "RM" : currency} ${amt(d.amt).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;
  if (pct(d.pct) > 0) return `${pct(d.pct)}%`;
  return "";
}
