"use client";

// Under a requisition's items: the exchange rates of its foreign costs, its miscellaneous expenses, and
// (for a user who may see both selling and cost prices) the expected profit.

import { PlusIcon, TrashIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AccountingInput } from "@/components/ui/accounting-input";
import { cn } from "@/lib/utils";
import { prProfit, type Expense, type ProfitLine, type Rates } from "@/lib/procurement/profit";

const show = (n: number) => n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function PrProfit({ lockedExpenses = [], lineChoices, lines, discountShare, canSeeProfit, hasSalesOrder, expenses, rates, onExpenses, onRates, source = "sales order", supplierDiscount }: {
  /** expenses that come from elsewhere (the requisition): counted in the profit and shown, but changed where they come from */
  lockedExpenses?: Expense[];
  /** the lines an expense can be tagged to (by product code); without it expenses are general only */
  lineChoices?: { code: string; label: string }[];
  /** where the selling prices come from */
  source?: "sales order" | "customer PO";
  lines: ProfitLine[];
  discountShare: number;
  canSeeProfit: boolean;
  /** the supplier's discount on the whole document: a percentage or an amount (in `currency`) */
  supplierDiscount?: { pct?: string | null; amt?: string | null; currency?: string | null };
  hasSalesOrder: boolean;
  expenses: Expense[];
  rates: Rates;
  /** absent: read only */
  onExpenses?: (expenses: Expense[]) => void;
  onRates?: (rates: Rates) => void;
}) {
  const p = prProfit(lines, discountShare, [...lockedExpenses, ...expenses], rates, supplierDiscount);
  const edit = (i: number, patch: Partial<Expense>) => onExpenses?.(expenses.map((e, k) => (k === i ? { ...e, ...patch } : e)));
  if (!onExpenses && !canSeeProfit && expenses.length === 0 && lockedExpenses.length === 0 && p.foreign.length === 0) return null;

  return (
    <section aria-label="Profit calculation" className="border border-border rounded-xl bg-background p-5">
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-5">
          {p.foreign.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold mb-2">Exchange rate</h2>
              <div className="space-y-2">
                {p.foreign.map((c) => (
                  <label key={c} className="flex items-center gap-2 text-xs">
                    <span className="w-20 shrink-0">1 {c} = MYR</span>
                    {onRates ? (
                      <Input
                        inputMode="decimal"
                        value={rates[c] ?? ""}
                        placeholder="e.g. 4.70"
                        aria-label={`Exchange rate of ${c}`}
                        onChange={(e) => { if (/^\d*\.?\d*$/.test(e.target.value)) onRates({ ...rates, [c]: e.target.value }); }}
                        className={cn("h-7 w-28 text-right text-xs tabular-nums", p.missingRates.includes(c) && "border-amber-400")}
                      />
                    ) : <span className="font-medium tabular-nums">{rates[c] || "not entered"}</span>}
                  </label>
                ))}
              </div>
            </div>
          )}
          <div>
            <h2 className="text-sm font-semibold mb-2">Miscellaneous expenses <span className="font-normal text-muted-foreground">(MYR)</span></h2>
            {lockedExpenses.length > 0 && (
              <ul className="mb-2 space-y-1.5" aria-label="Expenses from the requisition">
                {lockedExpenses.map((e, i) => (
                  <li key={i} className="flex items-center gap-2 rounded-md bg-muted/40 px-2 py-1.5">
                    <span className="min-w-0 flex-1 break-words text-xs">{e.description || "Expense"}{e.productCode && <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">for {e.productCode}</span>}</span>
                    <span className="text-xs tabular-nums">{show(parseFloat(e.amount) || 0)}</span>
                    <span className="shrink-0 text-[10px] text-muted-foreground" title={e.source ? `Read from ${e.source}: change it there` : "Read from the requisition: change it there and this follows"}>{e.source ? `from ${e.source}` : "from requisition"}</span>
                  </li>
                ))}
              </ul>
            )}
            {expenses.length === 0 && lockedExpenses.length === 0 && <p className="text-xs text-muted-foreground">{onExpenses ? "None. For example freight, duty or handling." : "None."}</p>}
            <ul className="space-y-2">
              {expenses.map((e, i) => (
                <li key={i} className="flex items-center gap-2">
                  {onExpenses ? (
                    <>
                      <Input value={e.description} placeholder="Description" aria-label={`Expense ${i + 1} description`} onChange={(x) => edit(i, { description: x.target.value })} className="h-7 min-w-0 flex-1 text-xs" />
                      {lineChoices && lineChoices.length > 0 && (
                        <select
                          value={e.productCode ?? ""}
                          aria-label={`Expense ${i + 1} is for`}
                          title="Tag the expense to a product: it follows that product onto the supplier PO that orders it"
                          onChange={(x) => edit(i, { productCode: x.target.value || null })}
                          className="h-7 w-36 shrink-0 rounded-md border border-input bg-background px-1.5 text-xs"
                        >
                          <option value="">General</option>
                          {lineChoices.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                          {e.productCode && !lineChoices.some((c) => c.code === e.productCode) && <option value={e.productCode}>{e.productCode}</option>}
                        </select>
                      )}
                      <AccountingInput value={e.amount} aria-label={`Expense ${i + 1} amount`} onValueChange={(amount) => edit(i, { amount })} className="h-7 w-32 shrink-0 text-xs" />
                      <button type="button" aria-label={`Remove expense ${i + 1}`} onClick={() => onExpenses(expenses.filter((_, k) => k !== i))} className="shrink-0 text-muted-foreground hover:text-destructive">
                        <TrashIcon className="h-3.5 w-3.5" />
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 break-words text-xs">{e.description || "Expense"}{e.productCode && <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">for {e.productCode}</span>}</span>
                      <span className="text-xs tabular-nums">{show(parseFloat(e.amount) || 0)}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
            {onExpenses && (
              <Button type="button" variant="ghost" size="sm" className="mt-2 gap-1.5 text-xs" onClick={() => onExpenses([...expenses, { description: "", amount: "" }])}>
                <PlusIcon className="h-3 w-3" /> Add expense
              </Button>
            )}
          </div>
        </div>

        {canSeeProfit && (
          <div className="self-start rounded-lg bg-muted/30 p-4">
            <h2 className="text-sm font-semibold mb-3">Profit <span className="font-normal text-muted-foreground">(MYR, before SST)</span></h2>
            {!hasSalesOrder ? (
              <p className="text-xs text-muted-foreground">Link a {source === "customer PO" ? "sales order or customer PO" : "sales order"} to see the profit.</p>
            ) : (
              <dl className="space-y-1.5 text-sm tabular-nums">
                <Row label={discountShare > 0 ? `Selling (${source}, after its ${show(discountShare * 100)}% discount)` : `Selling (${source})`} value={show(p.selling)} />
                <Row label="Purchase cost" value={p.cost === null ? "—" : `− ${show(p.cost)}`} />
                <Row label="Miscellaneous expenses" value={`− ${show(p.misc)}`} />
                <div className="border-t border-border pt-2">
                  <Row
                    label="Profit" strong
                    value={p.profit === null ? "—" : show(p.profit)}
                    className={p.profit !== null && p.profit < 0 ? "text-red-600 dark:text-red-400" : undefined}
                  />
                  <Row label="Margin" value={p.margin === null ? "—" : `${show(p.margin)}%`} className={p.margin !== null && p.margin < 0 ? "text-red-600 dark:text-red-400" : undefined} />
                </div>
              </dl>
            )}
            {hasSalesOrder && p.missingRates.length > 0 && (
              <p role="alert" className="mt-3 text-xs font-semibold text-amber-700 dark:text-amber-400">Enter the exchange rate for {p.missingRates.join(", ")} to see the profit.</p>
            )}
            {hasSalesOrder && p.uncosted.length > 0 && (
              <p role="alert" className="mt-3 text-xs font-semibold text-amber-700 dark:text-amber-400">
                {p.uncosted.length > 1 ? `${p.uncosted.length} rows have` : `Row ${p.uncosted[0]} has`} no cost yet, so the profit is overstated.
              </p>
            )}
            {hasSalesOrder && p.unpriced.length > 0 && (
              <p role="alert" className="mt-3 text-xs font-semibold text-amber-700 dark:text-amber-400">
                Row{p.unpriced.length > 1 ? "s" : ""} {p.unpriced.join(", ")} {source === "sales order" ? `${p.unpriced.length > 1 ? "are" : "is"} not on the sales order` : `${p.unpriced.length > 1 ? "have" : "has"} no selling price on the customer PO`}: the cost is counted, with no selling price.
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function Row({ label, value, strong, className }: { label: string; value: string; strong?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4", strong && "font-semibold", className)}>
      <dt className={cn(!strong && "text-muted-foreground", className)}>{label}</dt>
      <dd className="shrink-0">{value}</dd>
    </div>
  );
}
