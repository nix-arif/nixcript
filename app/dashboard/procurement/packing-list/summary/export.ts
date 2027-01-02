import type { Money, SummaryRow } from "@/server/packing-list-summary";

// Excel and PDF of what is on screen. Built in the browser from the rows the server already sent, so the
// money columns are there only for people allowed to see them, and the filters in use apply to the file.

export interface ExportOptions {
  rows: SummaryRow[];
  amounts: boolean;
  central: boolean;
  from: string;
  to: string;
  filters: string; // what the person filtered by, in words
}

const fileBase = (o: ExportOptions) => `packing-list-summary_${o.from}_to_${o.to}`;
const fmtQty = (n: number) => n.toLocaleString("en-MY", { maximumFractionDigits: 2 });
const fmtMoney = (m: Money | undefined) =>
  Object.entries(m ?? {}).map(([c, v]) => `${c} ${v.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(" + ") || "-";
const currencies = (rows: SummaryRow[]) => [...new Set(rows.flatMap((r) => ["accepted", "rejected", "repaired"].flatMap((k) => Object.keys(r.value?.[k as "accepted"] ?? {}))))].sort();

// each supplier PO line once, even when it was split over several packing lists
function distinctOrdered(rows: SummaryRow[]) {
  const seen = new Set<string>();
  let t = 0;
  for (const r of rows) for (const l of r.lines) if (l.poItemId && !seen.has(l.poItemId)) { seen.add(l.poItemId); t += l.ordered; }
  return t;
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export async function downloadSummaryExcel(o: ExportOptions) {
  const XLSX = await import("xlsx");
  const cur = o.amounts ? currencies(o.rows) : [];

  const head = [...(o.central ? ["Company"] : []), "Packing list", "Supplier", "Received", "SPO qty", "Packed", "Accepted", "Accepted % of SPO", "Payable", "Over SPO (not payable)", "Still to come", "Rejected", "Repaired", "Short",
    ...cur.flatMap((c) => [`Payable amount (${c})`, `Rejected value (${c})`, `Repair value (${c})`, `Short value (${c})`])];
  const body = o.rows.map((r) => [...(o.central ? [r.company] : []), r.packingListNo, r.supplier, r.date, r.ordered, r.packed, r.accepted, r.ordered ? r.accepted / r.ordered : "", r.payable, r.overSpo, r.balance, r.rejected, r.repaired, r.short,
    ...cur.flatMap((c) => [r.value?.payable[c] ?? 0, r.value?.rejected[c] ?? 0, r.value?.repaired[c] ?? 0, r.value?.short[c] ?? 0])]);
  const lead = o.central ? 3 : 2; // columns before "Received" (a date, so it has no total)
  const sum = (i: number) => body.reduce((s, row) => s + (Number(row[i]) || 0), 0);
  const pctCol = lead + 4; // "Accepted % of SPO": a share of the totals, not a sum
  const totals = head.map((_, i) => (i === 0 ? "Total" : i <= lead ? "" : i === pctCol ? (sum(lead + 1) ? sum(lead + 3) / sum(lead + 1) : "") : sum(i)));
  const summary = XLSX.utils.aoa_to_sheet([
    [`Packing list summary, ${o.from} to ${o.to}`],
    o.filters ? [`Filters: ${o.filters}`] : [],
    [],
    head, ...body, totals,
  ]);

  const lines = XLSX.utils.aoa_to_sheet([
    [...(o.central ? ["Company"] : []), "Packing list", "Supplier", "PO", "Product code", "Description", "UOM", "SPO qty", "Packed", "Accepted", "Payable", "Over SPO (not payable)", "Accepted to date", "Still to come", "Rejected", "Repaired", "Short", "Short status",
      ...(o.amounts ? ["SPO unit price", "Currency", "Payable amount"] : []), "Rejected remark", "Repair remark"],
    ...o.rows.flatMap((r) => r.lines.map((l) => [...(o.central ? [r.company] : []), r.packingListNo, r.supplier, l.poNo, l.productCode, l.description, l.uom,
      l.ordered, l.packed, l.accepted, l.payable, l.overSpo, l.acceptedToDate, l.balance, l.rejected, l.repaired, l.short, l.short > 0 ? (l.shortClosed === "written_off" ? "Written off" : l.shortClosed === "resolved" ? "Resolved" : "Open") : "", ...(o.amounts ? [l.netUnitPrice ?? "", l.currency, l.netUnitPrice === null ? "" : l.payable * l.netUnitPrice] : []), l.rejectedNotes ?? "", l.repairNotes ?? ""])),
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, summary, "Summary");
  XLSX.utils.book_append_sheet(wb, lines, "Items");
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  save(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${fileBase(o)}.xlsx`);
}

export async function downloadSummaryPdf(o: ExportOptions) {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 841.89, H = 595.28, M = 30; // A4 landscape
  const clean = (t: string) => t.replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
  const fit = (t: string, f: typeof font, size: number, max: number) => {
    let s = clean(t);
    if (f.widthOfTextAtSize(s, size) <= max) return s;
    while (s.length > 1 && f.widthOfTextAtSize(s + "...", size) > max) s = s.slice(0, -1);
    return s + "...";
  };

  let page = doc.addPage([W, H]);
  let y = H - M;
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const text = (t: string, x: number, size = 8, f = font, right = 0, color = rgb(0.1, 0.1, 0.1)) => {
    const s = clean(t);
    page.drawText(s, { x: right ? x + right - f.widthOfTextAtSize(s, size) : x, y, size, font: f, color });
  };

  text(`Packing list summary${o.central ? " (all companies)" : ""}`, M, 15, bold); y -= 16;
  text(`Received ${o.from} to ${o.to}${o.filters ? `  |  ${o.filters}` : ""}`, M, 9); y -= 12;
  const tot = o.rows.reduce((t, r) => ({ p: t.p + r.packed, a: t.a + r.accepted, j: t.j + r.rejected, r: t.r + r.repaired }), { p: 0, a: 0, j: 0, r: 0 });
  text(`${o.rows.length} packing lists  |  SPO qty ${fmtQty(distinctOrdered(o.rows))}  |  packed ${fmtQty(tot.p)}  |  accepted ${fmtQty(tot.a)}  |  rejected ${fmtQty(tot.j)}  |  repaired ${fmtQty(tot.r)}  |  short ${fmtQty(o.rows.reduce((t, r) => t + r.short, 0))}`, M, 9, bold); y -= 18;

  // columns: x, width, right-aligned?
  // with the money columns there are 14 columns, so the table is set a little smaller
  const TS = o.amounts ? 7 : 8, GAP = o.amounts ? 4 : 6;
  const cols = o.amounts
    ? [["Packing list", 110], ["Supplier", o.central ? 60 : 80], ...(o.central ? [["Company", 60]] : []), ["Received", 46], ["SPO qty", 34, 1], ["Packed", 34, 1], ["Accepted", 38, 1], ["Payable", 38, 1], ["To come", 34, 1], ["Rejected", 36, 1], ["Repaired", 36, 1], ["Short", 28, 1], ["Payable amount", 72, 1], ["Rejected value", 72, 1], ["Repair value", 72, 1], ["Short value", 72, 1]]
    : [["Packing list", 150], ["Supplier", 230], ...(o.central ? [["Company", 130]] : []), ["Received", 70], ["SPO qty", 55, 1], ["Packed", 55, 1], ["Accepted", 50, 1], ["Payable", 50, 1], ["To come", 50, 1], ["Rejected", 55, 1], ["Repaired", 55, 1], ["Short", 55, 1]];
  const widths = (cols as [string, number, number?][]);
  // shrink every column together if the row would run off the page
  const avail = W - 2 * M - GAP * (widths.length - 1);
  const want = widths.reduce((t, [, w]) => t + w, 0);
  if (want > avail) for (const c of widths) c[1] = (c[1] * avail) / want;
  const xs: number[] = []; let x = M;
  for (const [, w] of widths) { xs.push(x); x += w + GAP; }
  const header = () => {
    page.drawRectangle({ x: M - 2, y: y - 4, width: W - 2 * M + 4, height: 14, color: rgb(0.93, 0.95, 0.94) });
    widths.forEach(([label, w, r], i) => text(label, xs[i], TS, bold, r ? w : 0));
    y -= 16;
  };
  header();
  const rowCells = (r: SummaryRow) => {
    const base = [r.packingListNo, r.supplier, ...(o.central ? [r.company] : []), r.date, fmtQty(r.ordered), fmtQty(r.packed), fmtQty(r.accepted), fmtQty(r.payable), fmtQty(r.balance), fmtQty(r.rejected), fmtQty(r.repaired), fmtQty(r.short)];
    return o.amounts ? [...base, fmtMoney(r.value?.payable), fmtMoney(r.value?.rejected), fmtMoney(r.value?.repaired), fmtMoney(r.value?.short)] : base;
  };
  for (const r of o.rows) {
    if (y < M + 20) { newPage(); header(); }
    rowCells(r).forEach((c, i) => text(fit(c, font, TS, widths[i][1]), xs[i], TS, font, widths[i][2] ? widths[i][1] : 0));
    y -= 13;
  }

  // the items that went wrong: what was rejected or kept for repair, with the inspector's remarks
  const bad = o.rows.flatMap((r) => r.lines.filter((l) => l.rejected || l.repaired || l.short).map((l) => ({ r, l })));
  if (bad.length) {
    if (y < M + 60) newPage(); else y -= 14;
    text("Rejected, repaired and short items", M, 11, bold); y -= 16;
    const c2: [string, number, number?][] = [["Packing list", 105], ["PO", 80], ["Item", 230], ["Rejected", 50, 1], ["Repaired", 50, 1], ["Short", 50, 1], ["Remarks", 0]];
    c2[6][1] = W - 2 * M - (105 + 80 + 230 + 50 + 50 + 50 + 6 * 6);
    const xs2: number[] = []; x = M;
    for (const [, w] of c2) { xs2.push(x); x += w + 6; }
    const header2 = () => {
      page.drawRectangle({ x: M - 2, y: y - 4, width: W - 2 * M + 4, height: 14, color: rgb(0.93, 0.95, 0.94) });
      c2.forEach(([label, w, r], i) => text(label, xs2[i], 8, bold, r ? w : 0));
      y -= 16;
    };
    header2();
    for (const { r, l } of bad) {
      if (y < M + 20) { newPage(); header2(); }
      const cells = [r.packingListNo, l.poNo, `${l.productCode} ${l.description}`, fmtQty(l.rejected), fmtQty(l.repaired), fmtQty(l.short),
        [l.rejectedNotes && `Rejected: ${l.rejectedNotes}`, l.repairNotes && `Repair: ${l.repairNotes}`].filter(Boolean).join("  ")];
      cells.forEach((c, i) => text(fit(c, font, 8, c2[i][1]), xs2[i], 8, font, c2[i][2] ? c2[i][1] : 0));
      y -= 13;
    }
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(`Page ${i + 1} of ${pages.length}`, { x: W - M - 50, y: 14, size: 7, font, color: rgb(0.5, 0.5, 0.5) }));
  const bytes = await doc.save();
  save(new Blob([bytes as BlobPart], { type: "application/pdf" }), `${fileBase(o)}.pdf`);
}
