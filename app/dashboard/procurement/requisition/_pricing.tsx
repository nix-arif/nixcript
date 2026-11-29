"use client";

// A requisition's pricing on screen. While editing, a line whose code or supplier changes gets its
// estimate filled (lib/procurement/price-fill.ts; a typed one is kept). A sister company's lines also show
// how they're priced; a saved estimate is otherwise only changed with Apply.

import { useCallback, useEffect, useRef, useState } from "react";
import { getPrLinePrices, getPrSellingPrices, type PrPricingLine, type PrSellingLine, type PrSellingPrice, type UnitPrice } from "@/server/pr-pricing";
import { priceToFill, type LineChange, type LinePrice } from "@/lib/procurement/price-fill";
import { cn } from "@/lib/utils";

type Line = PrPricingLine & { cost?: string | null; currency?: string | null; /** the estimate was filled in by itself */ auto?: boolean };
type Intercompany = Extract<LinePrice, { kind: "intercompany" }>;

const differs = (line: Pick<Line, "cost" | "currency">, p: Intercompany) =>
  p.price !== null && (Math.abs(parseFloat(line.cost || "0") - parseFloat(p.price)) >= 0.005 || (line.currency || "MYR") !== p.currency);

export function usePrPricing(
  salesOrderId: string | null | undefined,
  lines: Line[],
  /** editing: puts an estimate on a line; `source` is where it came from (null: intercompany or cleared) */
  apply?: (key: string, price: string, currency: string | null, source: string | null) => void,
) {
  const [prices, setPrices] = useState<Record<string, LinePrice>>({});
  const typed = useRef(new Set<string>());
  const filled = useRef(new Set<string>());
  // each line's code and supplier as last seen: a line seen for the first time was loaded, not changed
  const seen = useRef(new Map<string, { code: string; supplier: string }>());
  const waiting = useRef(new Map<string, LineChange>());
  const latest = useRef({ lines, apply });
  useEffect(() => { latest.current = { lines, apply }; });

  const query = JSON.stringify(lines.map((l) => [l.key, l.productCode ?? "", l.supplierId ?? "", l.cpoNo ?? ""]));
  useEffect(() => {
    for (const l of latest.current.lines) {
      const now = { code: (l.productCode ?? "").trim(), supplier: l.supplierId ?? "" };
      const before = seen.current.get(l.key);
      if (before && (before.code !== now.code || before.supplier !== now.supplier)) {
        const was = waiting.current.get(l.key);
        waiting.current.set(l.key, { code: !!was?.code || before.code !== now.code, supplier: !!was?.supplier || before.supplier !== now.supplier });
      }
      seen.current.set(l.key, now);
    }
    let live = true;
    // a short wait, so typing a code doesn't look up every keystroke
    const t = setTimeout(() => {
      const asked = latest.current.lines.map(({ key, productCode, supplierId, cpoNo }) => ({ key, productCode, supplierId, cpoNo }));
      getPrLinePrices(salesOrderId ?? null, asked)
        .then((result) => {
          if (!live) return;
          setPrices(result);
          for (const [key, change] of waiting.current) {
            const line = latest.current.lines.find((l) => l.key === key);
            if (!line || !latest.current.apply) continue;
            const info = result[key];
            const fill = priceToFill(change, info, { cost: line.cost, typed: typed.current.has(key), auto: !!line.auto || filled.current.has(key) });
            if (!fill) continue;
            filled.current.add(key);
            latest.current.apply(key, fill.price, fill.currency, info?.kind === "last" && info.price === fill.price ? info.text : null);
          }
          waiting.current.clear();
        })
        .catch(() => {});
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [query, salesOrderId]);

  const markTyped = useCallback((key: string) => { typed.current.add(key); }, []);
  const intercompany = (key: string) => { const p = prices[key]; return p?.kind === "intercompany" ? p : undefined; };
  /** where a line's estimate came from, when it's the last paid one */
  const lastPaid = (key: string, cost?: string | null) => {
    const p = prices[key];
    return p?.kind === "last" && Math.abs(parseFloat(cost || "0") - parseFloat(p.price)) < 0.005 ? p.text : null;
  };
  const toApply = lines.filter((l) => { const p = intercompany(l.key); return p && differs(l, p); });
  const applyAll = () => toApply.forEach((l) => { const p = intercompany(l.key)!; apply?.(l.key, p.price!, p.currency, null); });
  return { intercompany, lastPaid, markTyped, toApply: toApply.length, applyAll };
}

export function PrPriceNote({ price, cost, currency, onApply, align }: {
  price: Intercompany; cost?: string | null; currency?: string | null; onApply?: () => void; align?: "right";
}) {
  const other = differs({ cost, currency }, price);
  return (
    <div className={cn("mt-0.5 text-[10px] leading-snug", align === "right" && "text-right")}>
      <p className="text-blue-700 dark:text-blue-300">
        Intercompany · {price.price ? <>{price.text} = <span className="font-semibold">{price.currency} {price.price}</span></> : <>not priced: {price.text}</>}
      </p>
      {other && onApply && (
        <button type="button" onClick={onApply} className="font-semibold text-amber-700 underline underline-offset-2 dark:text-amber-400">
          Apply {price.currency} {price.price}
        </button>
      )}
      {other && !onApply && <p className="text-amber-700 dark:text-amber-400">The estimate differs from this price.</p>}
    </div>
  );
}

/** What each line sells for on its customer PO and sales order, per unit. */
export function useSellingPrices(salesOrderId: string | null | undefined, lines: PrSellingLine[]) {
  const [prices, setPrices] = useState<Record<string, PrSellingPrice>>({});
  const latest = useRef(lines);
  useEffect(() => { latest.current = lines; });
  const query = JSON.stringify(lines.map((l) => [l.key, l.productCode ?? "", l.cpoNo ?? ""]));
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      getPrSellingPrices(salesOrderId ?? null, latest.current.map(({ key, productCode, cpoNo }) => ({ key, productCode, cpoNo })))
        .then((r) => { if (live) setPrices(r); })
        .catch(() => {});
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [query, salesOrderId]);
  return prices;
}

const money = (p: UnitPrice) => `${p.currency} ${Number(p.price).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;

export function SellingPriceCell({ price }: { price?: PrSellingPrice }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-[11px] leading-snug tabular-nums whitespace-nowrap">
      <dt className="text-muted-foreground">CPO</dt>
      <dd className="text-right" title={price?.cpo ? `Customer PO ${price.cpo.no}, per unit` : "No priced line on the customer PO"}>{price?.cpo ? money(price.cpo) : "—"}</dd>
      <dt className="text-muted-foreground">SO</dt>
      <dd className="text-right" title={price?.so ? "Sales order, per unit" : "No priced line on the sales order"}>{price?.so ? money(price.so) : "—"}</dd>
    </dl>
  );
}
