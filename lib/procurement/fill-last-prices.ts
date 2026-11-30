// A new supplier PO's unit prices, filled from what was last paid (lib/procurement/last-price.ts).
//
// A line from a requisition that has an estimated cost keeps that cost and currency: the requisition is
// what was approved, so older purchase prices never replace it, and its currency is the PO's. Any other
// line the user hasn't priced takes this supplier's last price, else keeps its estimate, else takes
// another supplier's last price in the PO's currency, else the catalog cost.

export type LastPrice = { unitPrice: string; currency: string; source: string; poNo?: string | null; supplierName?: string | null; date?: string | null };

export type FillLine = {
  _key: string;
  productCode?: string;
  unitPrice?: string;
  currency?: string;
  _priceTyped?: boolean;
  _priceSource?: string | null;
};

export function fillLastPrices<T extends FillLine>(
  lines: T[],
  prices: Record<string, LastPrice>,
  currency: string,
  /** the requisition's lines, by the key of the PO line made from each */
  requisition: Map<string, { estimatedUnitCost: string; currency: string }>,
): { lines: T[]; currency: string; filled: number } {
  const approved = (l: T) => {
    const r = requisition.get(l._key);
    return r && Number(r.estimatedUnitCost || 0) > 0 ? r : null;
  };
  const fromPr = [...new Set(lines.map((l) => approved(l)?.currency).filter((c): c is string => !!c))];
  // the supplier's prices decide the currency when they agree on one, unless the requisition already has
  const own = [...new Set(Object.values(prices).filter((p) => p.source === "supplier").map((p) => p.currency))];
  const poCurrency = fromPr.length === 1 ? fromPr[0] : fromPr.length === 0 && own.length === 1 ? own[0] : currency;

  let filled = 0;
  const out = lines.map((line) => {
    if (line._priceTyped || approved(line)) return line;
    const p = line.productCode ? prices[line.productCode.trim()] : undefined;
    // an estimate (from the sales order) counts only in the PO's currency: MYR 11.90 must not become USD 11.90
    const estimate = Number(line.unitPrice || 0) > 0 && !line._priceSource && (line.currency ?? currency) === poCurrency;
    const supplierWins = p?.source === "supplier" && (fromPr.length === 0 || p.currency === poCurrency);
    const take = p && (supplierWins || (!estimate && p.currency === poCurrency)) ? p : null;
    if (!take) {
      if (estimate) return { ...line, currency: poCurrency };
      // nothing in this currency: left for the user to price (rather than a number in the wrong currency)
      const wrongCurrency = Number(line.unitPrice || 0) > 0;
      return { ...line, currency: poCurrency, unitPrice: wrongCurrency ? "0" : line.unitPrice, _priceSource: wrongCurrency ? `no ${poCurrency} price yet (it was ${line.currency} ${line.unitPrice})` : line._priceSource };
    }
    filled++;
    return {
      ...line,
      unitPrice: take.unitPrice,
      currency: poCurrency,
      _priceSource: take.source === "catalog" ? "catalog cost" : [take.poNo, take.supplierName, take.date].filter(Boolean).join(" · "),
    };
  });
  return { lines: out, currency: poCurrency, filled };
}
