// The rows of a purchase requisition's spreadsheet download: its lines with what they sell for and cost,
// and (for a user who may see it) the profit calculation. Pure: the page writes them with the xlsx library.

import { prProfit, type Expense, type ProfitLine, type Rates } from "@/lib/procurement/profit";

export type PrSheetLine = {
  rowNo: number;
  productCode?: string | null;
  description?: string | null;
  qty?: string | null;
  uom?: string | null;
  supplier?: string | null;
  customerPoNo?: string | null;
  customer?: string | null;
  currency?: string | null;
  cost?: string | null; // estimated unit cost
  /** unit selling prices, when the user may see them */
  cpo?: { price: string; currency: string } | null;
  so?: { price: string } | null;
};

export type Cell = string | number;
/** `counts`: columns holding row numbers and quantities; every other number is an amount or a rate */
export type Sheet = { name: string; rows: Cell[][]; widths: number[]; counts: number[] };

const num = (v: string | null | undefined) => parseFloat(String(v ?? "").replace(/,/g, "")) || 0;
const money = (n: number) => Math.round(n * 100) / 100;

export function prSheets(input: {
  /** label and value pairs printed above the lines */
  details: [string, string][];
  lines: PrSheetLine[];
  expenses: Expense[];
  rates: Rates;
  notes?: string | null;
  /** absent: the user may not see the profit */
  profit?: { lines: ProfitLine[]; discountShare: number } | null;
}): Sheet[] {
  const { lines } = input;
  const withSelling = lines.some((l) => l.cpo || l.so);

  const header = ["#", "Code", "Description", "Qty", "UOM", "Preferred Supplier", "Customer PO", "Customer"];
  if (withSelling) header.push("CPO Price / Unit", "CPO Currency", "CPO Price x Qty", "SO Price / Unit (MYR)", "SO Price x Qty (MYR)");
  header.push("Cost Currency", "Est. Unit Cost", "Total Cost");

  const totals: Record<string, number> = {};
  const body = lines.map((l) => {
    const qty = num(l.qty) || 1;
    const currency = l.currency || "MYR";
    const total = qty * num(l.cost);
    totals[currency] = (totals[currency] ?? 0) + total;
    const row: Cell[] = [l.rowNo, l.productCode ?? "", l.description ?? "", qty, l.uom ?? "", l.supplier ?? "", l.customerPoNo ?? "", l.customer ?? ""];
    if (withSelling) {
      row.push(
        l.cpo ? num(l.cpo.price) : "", l.cpo?.currency ?? "", l.cpo ? money(num(l.cpo.price) * qty) : "",
        l.so ? num(l.so.price) : "", l.so ? money(num(l.so.price) * qty) : "",
      );
    }
    row.push(currency, num(l.cost), money(total));
    return row;
  });

  const rows: Cell[][] = [["PURCHASE REQUISITION"], [], ...input.details, [], header, ...body, []];
  for (const [currency, total] of Object.entries(totals)) {
    const row: Cell[] = new Array(header.length).fill("");
    row[header.length - 3] = currency;
    row[header.length - 2] = "Total";
    row[header.length - 1] = money(total);
    rows.push(row);
  }
  if (input.notes?.trim()) rows.push([], ["Notes", input.notes.trim()]);
  const widthOf: Record<string, number> = { "#": 14, Code: 22, Description: 50, Qty: 8, UOM: 8, "Preferred Supplier": 34, Customer: 24 };
  const sheets: Sheet[] = [{ name: "Requisition", rows, widths: header.map((h) => widthOf[h] ?? 18), counts: [header.indexOf("#"), header.indexOf("Qty")] }];

  const foreign = Object.keys(totals).filter((c) => c !== "MYR");
  if (!input.profit && input.expenses.length === 0 && foreign.length === 0) return sheets;

  const calc: Cell[][] = [["EXCHANGE RATES"]];
  if (foreign.length === 0) calc.push(["None: every cost is in MYR"]);
  for (const c of foreign) calc.push([`1 ${c} = MYR`, num(input.rates[c]) || "not entered"]);
  calc.push([], ["MISCELLANEOUS EXPENSES (MYR)"]);
  if (input.expenses.length === 0) calc.push(["None"]);
  for (const e of input.expenses) calc.push([e.description || "Expense", num(e.amount)]);

  if (input.profit) {
    const p = prProfit(input.profit.lines, input.profit.discountShare, input.expenses, input.rates);
    calc.push([], ["PROFIT (MYR, before SST)"]);
    calc.push([input.profit.discountShare > 0 ? `Selling (sales order, after its ${money(input.profit.discountShare * 100)}% discount)` : "Selling (sales order)", money(p.selling)]);
    calc.push(["Purchase cost", p.cost === null ? "—" : money(p.cost)]);
    calc.push(["Miscellaneous expenses", money(p.misc)]);
    calc.push(["Profit", p.profit === null ? "—" : money(p.profit)]);
    calc.push(["Margin %", p.margin === null ? "—" : money(p.margin)]);
    if (p.missingRates.length) calc.push([`Enter the exchange rate for ${p.missingRates.join(", ")} to see the profit.`]);
    if (p.uncosted.length) calc.push([`No cost yet on row ${p.uncosted.join(", ")}: the profit is overstated.`]);
    if (p.unpriced.length) calc.push([`Not on the sales order, row ${p.unpriced.join(", ")}: cost counted, no selling price.`]);
  }
  sheets.push({ name: input.profit ? "Profit" : "Costs", rows: calc, widths: [52, 18], counts: [] });
  return sheets;
}
