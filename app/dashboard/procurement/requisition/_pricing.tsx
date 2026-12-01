"use client";

// A requisition's pricing on screen. While editing, a line whose code or supplier changes gets its
// estimate filled (lib/procurement/price-fill.ts). A sister company's lines also show how they're priced:
// choosing that supplier puts the intercompany price, with Undo; a saved estimate is otherwise only
// changed with Apply.

import { useCallback, useEffect, useRef, useState } from "react";
import { getPrLinePrices, getPrProfitContext, getPrSellingPrices, getPrSoDetails, type PrPricingLine, type PrSellingLine, type PrSellingPrice, type PrSoDetails, type PrSourceTagInfo, type UnitPrice } from "@/server/pr-pricing";
import { priceToFill, type LineChange, type LinePrice } from "@/lib/procurement/price-fill";
import { cn } from "@/lib/utils";
import { AccountingInput } from "@/components/ui/accounting-input";
import { AlertTriangleIcon, FileTextIcon, LinkIcon, PencilIcon } from "lucide-react";
import { sameText } from "@/lib/sales-order/db-description";
import { overSelling, sellingSides } from "@/lib/procurement/selling-check";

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

/** What each line takes from its sales order line (server/pr-pricing.ts getPrSoDetails), by key. */
export function useSoDetails(salesOrderId: string | null | undefined, lines: PrSellingLine[]) {
  const [details, setDetails] = useState<Record<string, PrSoDetails>>({});
  const query = JSON.stringify(lines.map((l) => [l.key, l.productCode ?? "", l.cpoNo ?? ""]));
  const latest = useRef(lines);
  useEffect(() => { latest.current = lines; });
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      getPrSoDetails(salesOrderId ?? null, latest.current.map(({ key, productCode, cpoNo }) => ({ key, productCode, cpoNo })))
        .then((c) => { if (live) setDetails(c); })
        .catch(() => {});
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [query, salesOrderId]);
  return details;
}

/**
 * For a line still carrying the sales order's description: who edited it there, as the sales order tags it.
 * `editedBy` is what was saved on the requisition line, shown when the sales order line says nothing.
 */
export function InheritedEditTags({ details, editedBy }: { details?: PrSoDetails; editedBy?: string | null }) {
  const tag = "inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md border";
  const amber = "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800";
  const orange = "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-400 dark:border-orange-800";
  if (!details?.cpoEditedBy && !details?.soEditedBy) {
    return editedBy ? <span className={cn(tag, amber)}><PencilIcon className="w-3 h-3 shrink-0" />{editedBy} edited</span> : null;
  }
  return (
    <>
      {details.cpoEditedBy && <span className={cn(tag, amber)}><PencilIcon className="w-3 h-3 shrink-0" />{details.cpoEditedBy} edited CPO</span>}
      {details.soEditedBy && <span className={cn(tag, orange)}><PencilIcon className="w-3 h-3 shrink-0" />{details.soEditedBy} edit SO</span>}
    </>
  );
}

const SOURCE_TAG = "inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md border";

function SourceTags({ info }: { info: PrSourceTagInfo }) {
  const green = "bg-green-50 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-400 dark:border-green-800";
  const amber = "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800";
  const orange = "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-400 dark:border-orange-800";
  return (
    <>
      {info.fromQuotation && <span className={cn(SOURCE_TAG, green)}><LinkIcon className="w-3 h-3 shrink-0" />from quotation</span>}
      {info.fromCpo && <span className={cn(SOURCE_TAG, green)}><FileTextIcon className="w-3 h-3 shrink-0" />from CPO</span>}
      {info.cpoEditedBy && <span className={cn(SOURCE_TAG, amber)}><PencilIcon className="w-3 h-3 shrink-0" />{info.cpoEditedBy} edited CPO</span>}
      {info.soEditedBy && <span className={cn(SOURCE_TAG, orange)}><PencilIcon className="w-3 h-3 shrink-0" />{info.soEditedBy} edit SO</span>}
    </>
  );
}

/** Under a line's code: the tags the sales order shows there. */
export function InheritedCodeTags({ details, hideSourcing }: { details?: PrSoDetails; hideSourcing?: boolean }) {
  const code = details?.code;
  if (!code) return null;
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-1 font-sans empty:hidden">
      {code.substitutedFromCode && <span className={cn(SOURCE_TAG, "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300")}>in place of {code.substitutedFromCode}</span>}
      <SourceTags info={code} />
      {!hideSourcing && code.sourcingType && (
        <span className={cn(SOURCE_TAG, "font-medium", code.sourcingType === "oem"
          ? "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-400 dark:border-purple-800"
          : "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800")}>
          {code.sourcingType === "oem" ? "OEM" : "Trading"}
        </span>
      )}
    </div>
  );
}

/** Under a line's quantity: the tags the sales order shows there. */
export function InheritedQtyTags({ details }: { details?: PrSoDetails }) {
  if (!details) return null;
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-1 font-sans empty:hidden">
      <SourceTags info={details.qty} />
    </div>
  );
}

/** What each line sells for on its customer PO and sales order, per unit. */
export function useSellingPrices(salesOrderId: string | null | undefined, lines: PrSellingLine[], customerPoIds: string[] = [], organizationId?: string) {
  const [prices, setPrices] = useState<Record<string, PrSellingPrice>>({});
  const latest = useRef(lines);
  useEffect(() => { latest.current = lines; });
  const cpos = customerPoIds.join(",");
  const query = JSON.stringify(lines.map((l) => [l.key, l.productCode ?? "", l.cpoNo ?? ""]));
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      getPrSellingPrices(salesOrderId ?? null, latest.current.map(({ key, productCode, cpoNo }) => ({ key, productCode, cpoNo })), cpos ? cpos.split(",") : [], organizationId)
        .then((r) => { if (live) setPrices(r); })
        .catch(() => {});
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [query, salesOrderId, cpos, organizationId]);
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

/** Selling prices: per unit, and for the line's quantity underneath. */
export function SellingPriceCell({ price, qty }: { price?: PrSellingPrice; qty?: string | null }) {
  const differ = sellingDiffers(price);
  const sides = sellingSides(price, qty);
  const amount = (currency: string, n: number) => money({ currency, price: String(n) });

  return (
    <>
      <dl className={cn("space-y-1 text-[11px] leading-snug tabular-nums whitespace-nowrap", differ && "rounded border border-amber-400 bg-amber-50 px-1 py-0.5 dark:bg-amber-950/40")}>
        {(["CPO", "SO"] as const).map((side) => {
          const s = sides.find((x) => x.side === side);
          return (
            <div key={side} className="flex gap-2">
              <dt className="w-7 shrink-0 text-muted-foreground">{side}</dt>
              <dd title={s ? undefined : `No priced line on the ${side === "CPO" ? "customer PO" : "sales order"}`}>
                {s ? (
                  <>
                    <span>{amount(s.currency, s.unit)}<span className="text-muted-foreground"> / unit</span></span>
                    <span className="block text-muted-foreground">× {Number(qty) || 1} = <span className="font-medium text-foreground">{amount(s.currency, s.total)}</span></span>
                  </>
                ) : "—"}
              </dd>
            </div>
          );
        })}
      </dl>
      {differ && <p className="mt-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">Prices differ</p>}
    </>
  );
}

/** A line's total cost, in red with the reason when it's above quantity × the CPO or SO price. */
export function LineTotal({ total, currency, qty, price }: { total: number; currency: string; qty?: string | null; price?: PrSellingPrice }) {
  const { over, by, otherCurrency } = overSelling(total, currency, price, qty);
  const show = (n: number) => n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (
    <div>
      <span className={cn(over.length > 0 && "text-red-600 dark:text-red-400 font-semibold")}>
        <span className={cn("text-[10px] mr-0.5", over.length === 0 && "text-muted-foreground")}>{currency}</span>
        {show(total)}
      </span>
      {over.length > 0 && (
        <p role="alert" className="mt-0.5 text-[10px] font-semibold leading-snug text-red-600 dark:text-red-400">
          Above {over.map((s) => `${s.side} ${show(s.total)}`).join(" and ")} (by {show(by)})
        </p>
      )}
      {otherCurrency && total > 0 && (
        <p className="mt-0.5 text-[10px] font-normal leading-snug text-muted-foreground">Not compared: selling price is in another currency</p>
      )}
    </div>
  );
}

/** The estimated unit cost with its currency in the same box: the currency first, then the amount. */
export function CostInput({ rowNo, currency, currencies, value, onCurrency, onValue }: {
  rowNo: number;
  currency: string;
  currencies: readonly string[];
  value: string;
  onCurrency: (currency: string) => void;
  onValue: (raw: string) => void;
}) {
  return (
    <div className="flex h-7 items-stretch rounded-md border border-input bg-background transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
      <select
        value={currency}
        onChange={(e) => onCurrency(e.target.value)}
        aria-label={`Currency of row ${rowNo}`}
        className="shrink-0 cursor-pointer rounded-l-md border-r border-input bg-muted/60 pl-1.5 pr-0.5 text-[11px] font-medium outline-none hover:bg-muted"
      >
        {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      <AccountingInput
        value={value}
        onValueChange={onValue}
        aria-label={`Estimated unit cost of row ${rowNo}`}
        className="h-full min-w-0 flex-1 rounded-l-none border-0 bg-transparent px-2 text-xs shadow-none focus-visible:ring-0"
      />
    </div>
  );
}

/**
 * Under a line's description: a loud warning when it isn't the product database's text (with that text, and
 * a button to use it while editing), and what the customer PO calls the item.
 */
export function DescriptionNotes({ rowNo, description, db, cpo, onUseDb }: {
  rowNo: number;
  description?: string | null;
  /** the product database's description, when it has one */
  db?: string | null;
  cpo?: string | null;
  onUseDb?: (db: string) => void;
}) {
  const differs = !!db && !!description?.trim() && !sameText(description, db);
  return (
    <>
      {differs && (
        <div role="alert" className="mt-1.5 rounded-md border-2 border-red-500 bg-red-50 px-2 py-1.5 text-[11px] leading-snug text-red-800 dark:bg-red-950/50 dark:text-red-200">
          <p className="flex items-center gap-1 font-bold uppercase tracking-wide">
            <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" /> Differs from the product database
          </p>
          <p className="mt-0.5 whitespace-pre-line">{db}</p>
          {onUseDb && (
            <button type="button" onClick={() => onUseDb(db!)} aria-label={`Use the database description on row ${rowNo}`} className="mt-1 font-semibold underline underline-offset-2">
              Use this description
            </button>
          )}
        </div>
      )}
      {cpo && (
        <div className="mt-1.5 rounded-md bg-muted/50 px-2 py-1.5 text-[11px] leading-snug text-muted-foreground whitespace-pre-line">
          <span className="font-medium text-foreground/70">CPO description: </span>
          {cpo}
        </div>
      )}
    </>
  );
}

export function useProfitContext(salesOrderId: string | null | undefined, customerPoIds: string[] = [], organizationId?: string) {
  const cpos = customerPoIds.join(",");
  const [context, setContext] = useState({ canSeeProfit: false, discountShare: 0 });
  useEffect(() => {
    let live = true;
    getPrProfitContext(salesOrderId ?? null, cpos ? cpos.split(",") : [], organizationId).then((c) => { if (live) setContext(c); }).catch(() => {});
    return () => { live = false; };
  }, [salesOrderId, cpos, organizationId]);
  return context;
}
