"use client";

// A requisition's intercompany pricing on screen: for each line bought from a sister company, how its
// price is worked out. While editing, choosing such a supplier fills the estimate (unless the estimate was
// typed); a saved line's estimate is only changed with Apply.

import { useCallback, useEffect, useRef, useState } from "react";
import { getPrIntercompanyPrices, type PrLinePrice, type PrPricingLine } from "@/server/pr-pricing";
import { cn } from "@/lib/utils";

type Line = PrPricingLine & { cost?: string | null; currency?: string | null };

const differs = (line: Pick<Line, "cost" | "currency">, p: PrLinePrice) =>
  p.price !== null && (Math.abs(parseFloat(line.cost || "0") - parseFloat(p.price)) >= 0.005 || (line.currency || "MYR") !== p.currency);

export function usePrPricing(salesOrderId: string | null | undefined, lines: Line[], apply?: (key: string, price: string, currency: string) => void) {
  const [prices, setPrices] = useState<Record<string, PrLinePrice>>({});
  const typed = useRef(new Set<string>());
  // the supplier each line was last seen with: a line seen for the first time was loaded, not chosen
  const seen = useRef(new Map<string, string>());
  const waiting = useRef(new Set<string>());
  const latest = useRef({ lines, apply });
  useEffect(() => { latest.current = { lines, apply }; });

  const query = JSON.stringify(lines.map((l) => [l.key, l.productCode ?? "", l.supplierId ?? "", l.cpoNo ?? ""]));
  useEffect(() => {
    for (const l of latest.current.lines) {
      const now = l.supplierId ?? "";
      const before = seen.current.get(l.key);
      if (before !== undefined && before !== now) waiting.current.add(l.key);
      seen.current.set(l.key, now);
    }
    let live = true;
    // a short wait, so typing a code doesn't look up every keystroke
    const t = setTimeout(() => {
      const asked = latest.current.lines.map(({ key, productCode, supplierId, cpoNo }) => ({ key, productCode, supplierId, cpoNo }));
      getPrIntercompanyPrices(salesOrderId ?? null, asked)
        .then((result) => {
          if (!live) return;
          setPrices(result);
          for (const key of waiting.current) {
            const p = result[key];
            if (p?.price && !typed.current.has(key)) latest.current.apply?.(key, p.price, p.currency);
          }
          waiting.current.clear();
        })
        .catch(() => {});
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [query, salesOrderId]);

  const markTyped = useCallback((key: string) => { typed.current.add(key); }, []);
  const toApply = lines.filter((l) => prices[l.key] && differs(l, prices[l.key]));
  const applyAll = () => toApply.forEach((l) => apply?.(l.key, prices[l.key].price!, prices[l.key].currency));
  return { prices, markTyped, toApply: toApply.length, applyAll };
}

export function PrPriceNote({ price, cost, currency, onApply, align }: {
  price: PrLinePrice; cost?: string | null; currency?: string | null; onApply?: () => void; align?: "right";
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
