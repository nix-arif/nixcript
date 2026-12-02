"use client";

// A supplier's discount as typed: a number with a small switch between a percentage and a fixed amount (in the given
// currency). It keeps the two fields apart: choosing one clears the other, so a line or a document has one or the other.

import { useState } from "react";
import { cn } from "@/lib/utils";

export type DiscountValue = { pct: string; amt: string };

const isSet = (v: string | null | undefined) => !!v && v !== "0" && Number(v) > 0;

export function DiscountInput({
  pct, amt, currency = "MYR", onChange, label, className, inputClassName,
}: {
  pct?: string | null;
  amt?: string | null;
  /** the currency a fixed amount is in */
  currency?: string;
  onChange: (value: DiscountValue) => void;
  /** for assistive technology, e.g. "Supplier discount on row 3" */
  label: string;
  className?: string;
  inputClassName?: string;
}) {
  const [mode, setMode] = useState<"pct" | "amt">(isSet(amt) ? "amt" : "pct");
  const value = (mode === "pct" ? pct : amt) ?? "";
  const shown = isSet(value) ? value : "";
  const put = (m: "pct" | "amt", v: string): DiscountValue => (m === "pct" ? { pct: v || "0", amt: "0" } : { pct: "0", amt: v || "0" });
  const unit = currency === "MYR" ? "RM" : currency;

  return (
    <div className={cn("flex h-7 items-stretch rounded-md border border-input bg-background focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50", className)}>
      <input
        value={shown}
        onChange={(e) => onChange(put(mode, e.target.value.replace(/[^\d.]/g, "")))}
        inputMode="decimal"
        placeholder="0"
        aria-label={`${label}, in ${mode === "pct" ? "percent" : unit}`}
        className={cn("min-w-0 flex-1 bg-transparent px-2 text-right text-xs outline-none", inputClassName)}
      />
      <select
        value={mode}
        onChange={(e) => { const m = e.target.value as "pct" | "amt"; setMode(m); onChange(put(m, shown)); }}
        aria-label={`${label}: percentage or amount`}
        className="shrink-0 rounded-r-md border-l border-input bg-muted/60 px-1 text-[11px] font-medium outline-none"
      >
        <option value="pct">%</option>
        <option value="amt">{unit}</option>
      </select>
    </div>
  );
}
