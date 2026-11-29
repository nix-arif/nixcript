// When a requisition line's estimate is filled in by itself (pure rules, used by the requisition forms).

export type LinePrice =
  // bought from a sister company: the intercompany rule (price null: it can't price the line, text says why)
  | { kind: "intercompany"; price: string | null; currency: string; text: string }
  // what was last paid (or the catalog cost); fromSupplier: paid to the line's chosen supplier
  | { kind: "last"; price: string; currency: string; text: string; fromSupplier: boolean };

export type LineChange = { code: boolean; supplier: boolean };

/**
 * The estimate to put on a line after its code or supplier changed, or null to leave it. Choosing a sister
 * company always puts the intercompany price (the form offers Undo). Otherwise `typed`: the estimate was
 * typed, and stays. `auto`: it was filled in by itself, so a new code may replace it.
 */
export function priceToFill(
  change: LineChange,
  info: LinePrice | undefined,
  line: { cost?: string | null; typed: boolean; auto: boolean },
): { price: string; currency: string | null } | null {
  if (!change.code && !change.supplier) return null;
  const price = info?.price ? { price: info.price, currency: info.currency } : null;
  if (change.supplier && info?.kind === "intercompany" && price) return price;
  if (line.typed) return null;
  const empty = !(parseFloat(line.cost || "0") > 0);
  if (change.supplier && info?.kind === "last" && info.fromSupplier) return price;
  if (change.code) {
    // a price someone saved stays; an empty or self-filled one follows the code
    if (!empty && !line.auto) return null;
    if (price) return price;
    return empty ? null : { price: "0", currency: null }; // the old code's price doesn't belong to the new one
  }
  // a new supplier never paid before: the estimate stays, unless there's none yet
  return empty ? price : null;
}
