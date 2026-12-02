// A supplier's discount on a requisition: a percentage on each line and one on the whole. The line's unit cost is the
// supplier's list price; what is paid is that less the line's discount, less the overall discount.

const num = (v: string | number | null | undefined) => {
  const n = parseFloat(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};
/** a percentage kept between 0 and 100 */
export const pct = (v: string | number | null | undefined) => Math.min(Math.max(num(v), 0), 100);

/** the line's cost after its own discount (unit cost × quantity, less the line discount) */
export const lineCost = (qty: string | number | null | undefined, unitCost: string | number | null | undefined, linePct?: string | number | null) =>
  num(qty) * num(unitCost) * (1 - pct(linePct) / 100);

/** the unit price actually paid: the unit cost less the line's discount and the overall discount, to the cent */
export const netUnitCost = (unitCost: string | number | null | undefined, linePct?: string | number | null, overallPct?: string | number | null) =>
  Math.round(num(unitCost) * (1 - pct(linePct) / 100) * (1 - pct(overallPct) / 100) * 100) / 100;
