// What the customer pays for one unit of a customer PO line, after the line's own discount. A line in a
// set has its quantity for ONE set while its total is for all the sets, so the unit price is the source;
// the total is only used when there is no unit price, divided by quantity × sets.

type CpoLine = {
  qty?: string | number | null; unitPrice?: string | number | null; discountPct?: string | number | null;
  totalPrice?: string | number | null; setGroupId?: string | null; setQty?: string | number | null;
};

const num = (v: string | number | null | undefined) => {
  const n = parseFloat(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};

export function customerUnitPrice(i: CpoLine): number {
  const unit = num(i.unitPrice);
  if (unit > 0) return unit * (1 - num(i.discountPct) / 100);
  const sets = i.setGroupId ? num(i.setQty) || 1 : 1;
  const qty = num(i.qty) * sets;
  return qty > 0 ? num(i.totalPrice) / qty : 0;
}
