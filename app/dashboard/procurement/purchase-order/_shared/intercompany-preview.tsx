"use client";

// A supplier PO to a sister company is priced by the intercompany rule when it's saved. This shows those
// prices while editing and puts them on the lines. They replace typed prices on save, so a priced line is
// locked; "Use manual prices" switches the whole PO to manual and puts the earlier prices back.

import { useEffect, useRef, useState } from "react";
import { getPoIntercompanyPreview, type PoPreview, type PoPreviewInput } from "@/server/pr-pricing";
import type { PricingPick } from "@/components/purchase-order/intercompany-pricing-picker";

export function useIntercompanyPreview({ input, prices, apply, onManual, enabled }: {
  input: PoPreviewInput;
  /** each line's current unit price, by key */
  prices: Record<string, string>;
  apply: (changes: Record<string, string>) => void;
  onManual: (pick: PricingPick) => void;
  /** false: show only (a saved draft just opened) */
  enabled: boolean;
}) {
  const [result, setResult] = useState<{ supplierId: string; data: PoPreview } | null>(null);
  // the prices the rule replaced, to put back, and what it put there
  const replaced = useRef<Record<string, { before: string; applied: string }>>({});
  const latest = useRef({ input, prices, apply });
  useEffect(() => { latest.current = { input, prices, apply }; });

  const query = JSON.stringify(input);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      const asked = latest.current.input;
      getPoIntercompanyPreview(asked).then((data) => { if (live) setResult({ supplierId: asked.supplierId, data }); }).catch(() => {});
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [query]);

  // never show another supplier's prices while the new one's are on the way
  const preview = result && result.supplierId === input.supplierId ? result.data : null;

  /** Put back what the rule replaced, on lines that still carry its price. */
  function restore(keys: string[]) {
    const back: Record<string, string> = {};
    for (const key of keys) {
      const r = replaced.current[key];
      if (!r) continue;
      if (latest.current.prices[key] === r.applied) back[key] = r.before;
      delete replaced.current[key];
    }
    if (Object.keys(back).length > 0) latest.current.apply(back);
  }

  const current = JSON.stringify(prices);
  useEffect(() => {
    if (!result || result.supplierId !== latest.current.input.supplierId || !enabled) return;
    // lines the rule no longer prices (another supplier, or an unpriceable line) get their price back
    restore(Object.keys(replaced.current).filter((key) => !result.data?.prices[key]?.price));
    const changes: Record<string, string> = {};
    for (const [key, p] of Object.entries(result.data?.prices ?? {})) {
      const now = latest.current.prices[key];
      if (p.price === null || now === undefined || Math.abs(parseFloat(now || "0") - parseFloat(p.price)) < 0.005) continue;
      replaced.current[key] = { before: replaced.current[key]?.before ?? now, applied: p.price };
      changes[key] = p.price;
    }
    if (Object.keys(changes).length > 0) latest.current.apply(changes);
  }, [result, current, enabled]);

  function switchToManual() {
    restore(Object.keys(replaced.current));
    setResult(null);
    onManual({ method: "manual", marginPct: "" });
  }

  return { preview, switchToManual };
}
