"use client";

// A requisition's pricing on screen. While editing, a line whose code or supplier changes gets its
// estimate filled (lib/procurement/price-fill.ts). A sister company's lines also show how they're priced:
// choosing that supplier puts the intercompany price, with Undo; a saved estimate is otherwise only
// changed with Apply.

import { useCallback, useEffect, useRef, useState } from "react";
import { getPrLinePrices, getPrSellingPrices, type PrPricingLine, type PrSellingLine, type PrSellingPrice, type UnitPrice } from "@/server/pr-pricing";
import { priceToFill, type LineChange, type LinePrice } from "@/lib/procurement/price-fill";
import { cn } from "@/lib/utils";

type Line = PrPricingLine & {
  cost?: string | null; currency?: string | null;
  /** where a filled-in estimate came from (null: typed or saved) */
  source?: string | null;
  /** the estimate was filled in by itself */
  auto?: boolean;
};
// what an intercompany price replaced, to put back with Undo
type Replaced = { cost: string; currency: string; source: string | null; applied: string };
const same = (a: string | null | undefined, b: string) => Math.abs(parseFloat(a || "0") - parseFloat(b)) < 0.005;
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
  const [replaced, setReplaced] = useState<Record<string, Replaced>>({});
  // each line's code and supplier as last seen: a line seen for the first time was loaded, not changed
  const seen = useRef(new Map<string, { code: string; supplier: string }>());
  const waiting = useRef(new Map<string, LineChange>());
  const latest = useRef({ lines, apply });
  useEffect(() => { latest.current = { lines, apply }; });
  // puts the intercompany price on a line, remembering what it replaces
  const putIntercompany = useCallback((line: Line, price: string, currency: string) => {
    if (!latest.current.apply || (same(line.cost, price) && (line.currency || "MYR") === currency)) return;
    setReplaced((prev) => {
      // already holding an intercompany price: Undo still goes back to what was there before the first
      const first = prev[line.key] && same(line.cost, prev[line.key].applied) ? prev[line.key] : undefined;
      return { ...prev, [line.key]: { cost: first?.cost ?? line.cost ?? "0", currency: first?.currency ?? line.currency ?? "MYR", source: first ? first.source : line.source ?? null, applied: price } };
    });
    latest.current.apply(line.key, price, currency, null);
  }, []);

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
            if (info?.kind === "intercompany" && fill.currency) putIntercompany(line, fill.price, fill.currency);
            else latest.current.apply(key, fill.price, fill.currency, info?.kind === "last" && info.price === fill.price ? info.text : null);
          }
          waiting.current.clear();
        })
        .catch(() => {});
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [query, salesOrderId, putIntercompany]);

  const markTyped = useCallback((key: string) => { typed.current.add(key); }, []);
  const intercompany = (key: string) => { const p = prices[key]; return p?.kind === "intercompany" ? p : undefined; };
  /** where a line's estimate came from, when it's the last paid one */
  const lastPaid = (key: string, cost?: string | null) => {
    const p = prices[key];
    return p?.kind === "last" && Math.abs(parseFloat(cost || "0") - parseFloat(p.price)) < 0.005 ? p.text : null;
  };
  const toApply = lines.filter((l) => { const p = intercompany(l.key); return p && differs(l, p); });
  const applyOne = (key: string) => {
    const line = lines.find((l) => l.key === key), p = intercompany(key);
    if (line && p?.price) putIntercompany(line, p.price, p.currency);
  };
  const applyAll = () => toApply.forEach((l) => applyOne(l.key));
  /** Undo for a line still holding the intercompany price that replaced another; else undefined */
  const undoFor = (key: string) => {
    const was = replaced[key], line = lines.find((l) => l.key === key);
    if (!was || !line || !apply || !intercompany(key) || !same(line.cost, was.applied)) return undefined;
    return {
      to: `${was.currency} ${Number(was.cost || 0).toFixed(2)}`,
      run: () => {
        setReplaced((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key)));
        apply(key, was.cost, was.currency, was.source);
      },
    };
  };
  return { intercompany, lastPaid, markTyped, toApply: toApply.length, applyOne, applyAll, undoFor };
}

export function PrPriceNote({ price, cost, currency, onApply, undo, align }: {
  price: Intercompany; cost?: string | null; currency?: string | null; onApply?: () => void;
  undo?: { to: string; run: () => void }; align?: "right";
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
      {undo && (
        <button type="button" onClick={undo.run} className="font-semibold text-muted-foreground underline underline-offset-2 hover:text-foreground">
          Undo (back to {undo.to})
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

/** The customer PO and the sales order sell the line at different prices (or in different currencies). */
export const sellingDiffers = (p?: PrSellingPrice) =>
  !!p?.cpo && !!p.so && (p.cpo.currency !== p.so.currency || Math.abs(Number(p.cpo.price) - Number(p.so.price)) >= 0.005);

export function SellingPriceWarning({ lines, prices }: { lines: { key: string; rowNo: number; productCode?: string | null }[]; prices: Record<string, PrSellingPrice> }) {
  const bad = lines.filter((l) => sellingDiffers(prices[l.key]));
  if (bad.length === 0) return null;
  return (
    <div role="alert" className="mx-4 mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
      <p className="font-semibold">Customer PO and sales order prices differ on {bad.length} line{bad.length > 1 ? "s" : ""}. Check before ordering.</p>
      <ul className="mt-1 space-y-0.5 tabular-nums">
        {bad.slice(0, 5).map((l) => (
          <li key={l.key}>Row {l.rowNo} · <span className="font-mono">{l.productCode}</span>: customer PO {money(prices[l.key].cpo!)}, sales order {money(prices[l.key].so!)}</li>
        ))}
        {bad.length > 5 && <li>and {bad.length - 5} more, marked in the table.</li>}
      </ul>
    </div>
  );
}

export function SellingPriceCell({ price }: { price?: PrSellingPrice }) {
  const differ = sellingDiffers(price);
  return (
    <><dl className={cn("grid grid-cols-[auto_1fr] gap-x-2 text-[11px] leading-snug tabular-nums whitespace-nowrap", differ && "rounded border border-amber-400 bg-amber-50 px-1 py-0.5 dark:bg-amber-950/40")}>
      <dt className="text-muted-foreground">CPO</dt>
      <dd className="text-right" title={price?.cpo ? `Customer PO ${price.cpo.no}, per unit` : "No priced line on the customer PO"}>{price?.cpo ? money(price.cpo) : "—"}</dd>
      <dt className="text-muted-foreground">SO</dt>
      <dd className="text-right" title={price?.so ? "Sales order, per unit" : "No priced line on the sales order"}>{price?.so ? money(price.so) : "—"}</dd>
    </dl>
      {differ && <p className="mt-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">Prices differ</p>}
    </>
  );
}
