// The Excel download of a purchase requisition or a supplier PO. Trading lines and OEM lines have their own columns, so a
// requisition with both gets a sheet for each; every sheet ends with its total cost. Pure: the route
// (app/api/purchase-requisition/[id]/spreadsheet) fetches the data and the pictures.

import ExcelJS from "exceljs";
import { prProfit, type Expense, type ProfitLine, type Rates } from "@/lib/procurement/profit";
import { afterDiscount, discountText, lineCost, type Discount } from "@/lib/procurement/supplier-discount";

export type PrSheetImage = { buffer: Uint8Array; extension: "jpeg" | "png" | "gif"; width: number; height: number };

export type PrSheetLine = {
  /** the number in the "No" column */
  no: number;
  /** a supplier PO line made from a requisition: its number there, in a "PR No" column */
  prNo?: number | null;
  oem?: { brandName?: string | null; brandCode?: string | null; embossCode?: string | null } | null;
  productCode?: string | null;
  description?: string | null;
  qty?: string | null;
  uom?: string | null;
  cost?: string | null; // estimated unit cost
  /** the supplier's discount on the line: a percentage or an amount */
  discountPct?: string | null;
  discountAmt?: string | null;
  currency?: string | null;
  image?: PrSheetImage | null;
  /** a picture that exists but can't be put in the sheet: linked instead */
  imageUrl?: string | null;
};

const num = (v: string | null | undefined) => parseFloat(String(v ?? "").replace(/,/g, "")) || 0;
const money = (n: number) => Math.round(n * 100) / 100;
// the picture's box, the column and row around it, and how Excel measures them (Calibri 11 at 96 dpi)
const IMAGE_PX = 152;
const IMAGE_COL_WIDTH = 24; // characters
const IMAGE_ROW_HEIGHT = 122; // points
const COL_PX = IMAGE_COL_WIDTH * 7 + 5;
const ROW_PX = (IMAGE_ROW_HEIGHT * 96) / 72;
const EMU = 9525; // per pixel
const THIN: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFBFBFBF" } }, bottom: { style: "thin", color: { argb: "FFBFBFBF" } },
  left: { style: "thin", color: { argb: "FFBFBFBF" } }, right: { style: "thin", color: { argb: "FFBFBFBF" } },
};
const amountFormat = (currency: string) => `"${currency.replace(/"/g, "")}" #,##0.00`;

type Column = { header: string; width: number; value: (l: PrSheetLine) => string | number };

const NO: Column = { header: "No", width: 6, value: (l) => l.no };
const shared = (cost: string, discounted: boolean): Column[] => [
  { header: "Description", width: 52, value: (l) => l.description ?? "" },
  { header: "Product Image", width: IMAGE_COL_WIDTH, value: () => "" },
  { header: "Qty", width: 8, value: (l) => num(l.qty) || 1 },
  { header: "UOM", width: 8, value: (l) => l.uom ?? "" },
  { header: cost, width: 18, value: (l) => num(l.cost) },
  ...(discounted ? [{ header: "Discount", width: 12, value: (l: PrSheetLine) => discountText({ pct: l.discountPct, amt: l.discountAmt }, l.currency || "MYR") }] : []),
  { header: "Total Cost", width: 18, value: (l) => money(lineCost(l.qty || "1", l.cost, l.discountPct, l.discountAmt)) },
];
const tradingColumns = (cost: string, discounted: boolean): Column[] => [NO, { header: "Code", width: 18, value: (l) => l.productCode ?? "" }, ...shared(cost, discounted)];
const oemColumns = (cost: string, discounted: boolean): Column[] => [
  NO,
  { header: "Design Brand Name", width: 20, value: (l) => l.oem?.brandName ?? "" },
  { header: "Design Brand Code", width: 20, value: (l) => l.oem?.brandCode ?? "" },
  { header: "Emboss Code", width: 18, value: (l) => l.oem?.embossCode || l.productCode || "" },
  ...shared(cost, discounted),
];

type Heading = { title: string; details: [string, string][]; costHeader: string; notes?: string | null; /** adds SST and a grand total under each sheet's total */ sstPct?: number; /** the supplier's discount on the whole document */ discount?: Discount };

function addLines(workbook: ExcelJS.Workbook, name: string, base: Column[], heading: Heading, lines: PrSheetLine[]) {
  const columns = lines.some((l) => l.prNo != null)
    ? [base[0], { header: "PR No", width: 8, value: (l: PrSheetLine) => l.prNo ?? "" }, ...base.slice(1)]
    : base;
  const { details, notes } = heading;
  const sheet = workbook.addWorksheet(name, { pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
  sheet.columns = columns.map((c) => ({ width: c.width }));
  sheet.addRow([heading.title]).font = { bold: true, size: 14 };
  for (const [label, value] of details) {
    const row = sheet.addRow([]);
    row.getCell(1).value = label;
    row.getCell(1).font = { bold: true };
    // beside the first two columns, so a long value isn't cut off by the narrow "No" column
    row.getCell(3).value = value;
    sheet.mergeCells(row.number, 1, row.number, 2);
  }
  sheet.addRow([]);

  const at = (header: string) => columns.findIndex((c) => c.header === header) + 1;
  const head = sheet.addRow(columns.map((c) => c.header));
  head.eachCell((cell) => {
    cell.font = { bold: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8E8E8" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = THIN;
  });
  sheet.views = [{ state: "frozen", ySplit: head.number }];

  const letter = (column: number) => sheet.getColumn(column).letter;
  const qty = at("Qty"), cost = at(heading.costHeader), total = at("Total Cost"), picture = at("Product Image");
  const totals: Record<string, number> = {};
  lines.forEach((line) => {
    const row = sheet.addRow(columns.map((c) => c.value(line)));
    const currency = line.currency || "MYR";
    const amount = money(lineCost(line.qty || "1", line.cost, line.discountPct, line.discountAmt));
    const discountedLine = discountText({ pct: line.discountPct, amt: line.discountAmt }) !== "";
    totals[currency] = (totals[currency] ?? 0) + amount;
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.border = THIN;
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    });
    row.getCell(cost).numFmt = amountFormat(currency);
    row.getCell(total).numFmt = amountFormat(currency);
    // a line with a discount is a figure; one without is qty × price, live
    row.getCell(total).value = discountedLine ? amount : { formula: `${letter(qty)}${row.number}*${letter(cost)}${row.number}`, result: amount };
    if (line.image) {
      const { buffer, extension, width, height } = line.image;
      const scale = Math.min(IMAGE_PX / width, IMAGE_PX / height);
      // exceljs's Buffer type doesn't line up with Node's
      const id = workbook.addImage({ buffer: buffer as unknown as ExcelJS.Buffer, extension });
      const w = Math.round(width * scale), h = Math.round(height * scale);
      // centred across and down: the corner is placed by its exact offset inside the cell
      const corner = { nativeCol: picture - 1, nativeColOff: Math.round(((COL_PX - w) / 2) * EMU), nativeRow: row.number - 1, nativeRowOff: Math.round(((ROW_PX - h) / 2) * EMU) };
      sheet.addImage(id, { tl: corner as unknown as ExcelJS.Anchor, ext: { width: w, height: h } });
      row.height = IMAGE_ROW_HEIGHT;
    } else if (line.imageUrl) {
      row.getCell(picture).value = { text: "View image", hyperlink: line.imageUrl };
      row.getCell(picture).font = { color: { argb: "FF1D4ED8" }, underline: true };
    }
  });

  const first = head.number + 1, last = head.number + lines.length;
  const currencies = Object.keys(totals);
  const overall = heading.discount ?? {};
  const hasOverall = discountText(overall) !== "";
  const labelled = (label: string, value: number | { formula: string; result: number }, currency: string) => {
    const row = sheet.addRow([]);
    row.getCell(cost).value = label;
    row.getCell(cost).alignment = { horizontal: "right" };
    row.getCell(total).value = value;
    row.getCell(total).numFmt = amountFormat(currency);
    for (const c of [cost, total]) { row.getCell(c).font = { bold: true }; row.getCell(c).border = THIN; }
  };
  // what each currency comes to after the whole-document discount (an amount only when there is one currency)
  const net: Record<string, number> = {};
  for (const currency of currencies) {
    const row = sheet.addRow([]);
    row.getCell(cost).value = currencies.length > 1 ? `Total ${currency}` : "Total";
    row.getCell(cost).alignment = { horizontal: "right" };
    // one currency: a live sum; several can't be added together, so each gets its own figure
    row.getCell(total).value = currencies.length === 1
      ? { formula: `SUM(${letter(total)}${first}:${letter(total)}${last})`, result: money(totals[currency]) }
      : money(totals[currency]);
    row.getCell(total).numFmt = amountFormat(currency);
    for (const c of [cost, total]) {
      row.getCell(c).font = { bold: true };
      row.getCell(c).border = THIN;
    }
    net[currency] = hasOverall ? money(afterDiscount(totals[currency], { pct: overall.pct, amt: currencies.length === 1 ? overall.amt : 0 })) : totals[currency];
    if (hasOverall) {
      labelled(`Supplier discount (${discountText({ pct: overall.pct, amt: currencies.length === 1 ? overall.amt : 0 }, currency)})`, -money(totals[currency] - net[currency]), currency);
      labelled(currencies.length > 1 ? `Net ${currency}` : "Subtotal", net[currency], currency);
    }
  }
  // a supplier PO's SST (one currency): worked out from the subtotal above
  if (heading.sstPct && heading.sstPct > 0 && currencies.length === 1) {
    const [currency] = currencies;
    const subtotal = sheet.rowCount;
    const sst = money((net[currency] * heading.sstPct) / 100);
    labelled(`SST ${heading.sstPct}%`, { formula: `ROUND(${letter(total)}${subtotal}*${heading.sstPct}/100,2)`, result: sst }, currency);
    labelled("Grand Total", { formula: `${letter(total)}${subtotal}+${letter(total)}${subtotal + 1}`, result: money(net[currency] + sst) }, currency);
  }
  if (notes?.trim()) {
    sheet.addRow([]);
    const row = sheet.addRow(["Notes"]);
    row.font = { bold: true };
    sheet.addRow([notes.trim()]);
  }
}

export function prWorkbook(input: {
  /** the heading, its sheet's name and the unit cost column's header (a requisition's unless given) */
  title?: string;
  sheetName?: string;
  costHeader?: string;
  sstPct?: number;
  /** the supplier's discount on the whole document */
  discount?: Discount;
  /** label and value pairs printed above the lines */
  details: [string, string][];
  lines: PrSheetLine[];
  notes?: string | null;
  /** the internal calculation; left out of a file meant for one supplier */
  costs?: {
    expenses: Expense[];
    rates: Rates;
    /** absent: the user may not see the profit */
    profit?: { lines: ProfitLine[]; discountShare: number } | null;
  } | null;
}): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  // the totals are formulas: have Excel work them out as the file opens
  workbook.calcProperties.fullCalcOnLoad = true;
  const trading = input.lines.filter((l) => !l.oem);
  const oem = input.lines.filter((l) => l.oem);
  const single = input.sheetName ?? "Requisition";
  const layout: Heading = { title: input.title ?? "PURCHASE REQUISITION", details: input.details, costHeader: input.costHeader ?? "Est Unit Cost", notes: input.notes, sstPct: input.sstPct, discount: input.discount };
  const discounted = input.lines.some((l) => discountText({ pct: l.discountPct, amt: l.discountAmt }) !== "");
  if (trading.length > 0 || oem.length === 0) addLines(workbook, oem.length ? "Trading" : single, tradingColumns(layout.costHeader, discounted), layout, trading);
  if (oem.length > 0) addLines(workbook, trading.length ? "OEM" : single, oemColumns(layout.costHeader, discounted), layout, oem);
  if (!input.costs) return workbook;

  const { expenses, rates, profit } = input.costs;
  const foreign = [...new Set(input.lines.map((l) => l.currency || "MYR").filter((c) => c !== "MYR"))];
  if (!profit && expenses.length === 0 && foreign.length === 0) return workbook;

  const sheet = workbook.addWorksheet(profit ? "Profit" : "Costs");
  sheet.columns = [{ width: 56 }, { width: 18 }];
  const heading = (text: string) => { sheet.addRow([text]).font = { bold: true }; };
  const line = (label: string, value: string | number) => {
    const row = sheet.addRow([label, value]);
    row.getCell(2).alignment = { horizontal: "right" };
    if (typeof value === "number") row.getCell(2).numFmt = "#,##0.00##";
  };
  heading("EXCHANGE RATES");
  if (foreign.length === 0) sheet.addRow(["None: every cost is in MYR"]);
  for (const c of foreign) line(`1 ${c} = MYR`, num(rates[c]) || "not entered");
  sheet.addRow([]);
  heading("MISCELLANEOUS EXPENSES (MYR)");
  if (expenses.length === 0) sheet.addRow(["None"]);
  for (const e of expenses) line(e.description || "Expense", num(e.amount));
  if (profit) {
    const p = prProfit(profit.lines, profit.discountShare, expenses, rates, input.discount ? { ...input.discount, currency: [...new Set(input.lines.map((l) => l.currency || "MYR"))].length === 1 ? (input.lines[0]?.currency || "MYR") : "MYR" } : {});
    sheet.addRow([]);
    heading("PROFIT (MYR, before SST)");
    line(profit.discountShare > 0 ? `Selling (sales order, after its ${money(profit.discountShare * 100)}% discount)` : "Selling (sales order)", money(p.selling));
    line("Purchase cost", p.cost === null ? "—" : money(p.cost));
    line("Miscellaneous expenses", money(p.misc));
    line("Profit", p.profit === null ? "—" : money(p.profit));
    line("Margin %", p.margin === null ? "—" : money(p.margin));
    if (p.missingRates.length) sheet.addRow([`Enter the exchange rate for ${p.missingRates.join(", ")} to see the profit.`]);
    if (p.uncosted.length) sheet.addRow([`No cost yet on row ${p.uncosted.join(", ")}: the profit is overstated.`]);
    if (p.unpriced.length) sheet.addRow([`Not on the sales order, row ${p.unpriced.join(", ")}: cost counted, no selling price.`]);
  }
  return workbook;
}
