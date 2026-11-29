// A requisition line's cost against what it sells for: quantity × the unit price on the customer PO and
// on the sales order.

export type Selling = { cpo: { price: string; currency: string } | null; so: { price: string; currency: string } | null };
export type Side = { side: "CPO" | "SO"; currency: string; unit: number; total: number };

const num = (v: string | number | null | undefined) => parseFloat(String(v ?? "")) || 0;

/** Each selling side's price per unit and for the line's quantity. */
export function sellingSides(price: Selling | undefined, qty: string | number | null | undefined): Side[] {
  const q = num(qty) || 1;
  return ([["CPO", price?.cpo], ["SO", price?.so]] as const).flatMap(([side, p]) =>
    p ? [{ side, currency: p.currency, unit: num(p.price), total: num(p.price) * q }] : []);
}

/**
 * The selling totals a line's cost is above (`over`, with the amount it's above the lowest of them), and
 * whether some are in another currency than the cost, so can't be compared.
 */
export function overSelling(cost: number, currency: string, price: Selling | undefined, qty: string | number | null | undefined) {
  const sides = sellingSides(price, qty);
  const comparable = sides.filter((s) => s.currency === currency);
  const over = comparable.filter((s) => cost - s.total >= 0.005);
  return { over, by: over.length ? cost - Math.min(...over.map((s) => s.total)) : 0, otherCurrency: sides.length > 0 && comparable.length === 0 };
}
