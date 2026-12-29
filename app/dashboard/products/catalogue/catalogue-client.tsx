"use client";

import { useState, useRef } from "react";
import * as XLSX from "xlsx";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  FileSpreadsheetIcon,
  XIcon,
  FileTextIcon,
  InfoIcon,
  CheckCircleIcon,
  DownloadIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/page-header";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CATALOGUE_HARD_MAX_ITEMS } from "@/lib/catalogue-limit";
import { setCatalogueMaxItems } from "@/server/catalogue-settings";

type SpreadsheetRow = {
  no?: string;          // as-is from spreadsheet — may be roman numerals
  sku?: string;
  productCode: string;
  description?: string;
  qty?: string | number;
  uom?: string;
  sellingUnitPrice?: string | number;
  totalPrice?: string | number;
};

function mapSpreadsheetRow(row: Record<string, any>): SpreadsheetRow | null {
  const get = (...keys: string[]) => {
    for (const key of keys) {
      const found = Object.keys(row).find(
        (k) =>
          k.toLowerCase().replace(/[\s_\-]/g, "") ===
          key.toLowerCase().replace(/[\s_\-]/g, ""),
      );
      if (
        found !== undefined &&
        row[found] !== undefined &&
        row[found] !== ""
      ) {
        return String(row[found]).trim();
      }
    }
    return undefined;
  };

  const productCode = get("productcode", "product code", "code", "item code");
  if (!productCode) return null;

  return {
    no: get("no", "number", "#"),   // string — preserves roman numerals
    sku: get("sku", "item sku"),
    productCode,
    description: get("description", "desc", "item name", "name"),
    qty: get("qty", "quantity", "kuantiti"),
    uom: get("uom", "oum", "unit"),
    sellingUnitPrice: get("sellingunitprice", "selling unit price", "unitprice", "unit price", "harga unit"),
    totalPrice: get("totalprice", "total price", "jumlah"),
  };
}

// Turns a failed catalogue response into a sentence the user can act on.
// The API sends short plain-text messages for known problems; hosting errors
// (timeouts, size limits) arrive as HTML or empty bodies, so those go by status.
async function catalogueErrorMessage(res: Response, rowCount: number): Promise<string> {
  const body = (await res.text().catch(() => "")).trim();
  const known = body && body.length < 200 && !body.startsWith("<") ? body : "";
  switch (res.status) {
    case 401:
      return "Your session has expired. Please sign in again, then generate the catalogue.";
    case 403:
      return "You do not have permission to generate catalogues. Ask an administrator for product access.";
    case 400:
      return known || "The catalogue request was not valid. Check the title and the rows, then try again.";
    case 413:
      return `The file is too large to process in one go (${rowCount} rows). Split the spreadsheet into smaller parts and try again.`;
    case 408:
    case 504:
      return `Generating the PDF took too long (${rowCount} rows). Try again with fewer rows, or split the spreadsheet into smaller parts.`;
    default:
      return rowCount > 300
        ? `The catalogue could not be generated. ${rowCount} rows is a lot for one PDF, so try splitting the spreadsheet into smaller parts.`
        : `The catalogue could not be generated (error ${res.status}). Please try again; if it keeps failing, contact support.`;
  }
}

export function CatalogueGenerator({ maxItems: initialMax, canSetLimit }: { maxItems: number; canSetLimit: boolean }) {
  const [maxItems, setMaxItems] = useState(initialMax);
  const [limitOpen, setLimitOpen] = useState(false);
  const [limitDraft, setLimitDraft] = useState(String(initialMax));
  const [savingLimit, setSavingLimit] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<SpreadsheetRow[]>([]);
  const [title, setTitle] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [showCompany, setShowCompany] = useState(true);
  const [showSku, setShowSku] = useState(true);
  const [showProductCode, setShowProductCode] = useState(true);
  const [includeMdaCerts, setIncludeMdaCerts] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [drag, setDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFile = async (f: File) => {
    setFile(f);
    setRows([]);
    try {
      const buf = await f.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array" });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const raw = XLSX.utils.sheet_to_json(ws, { defval: "" }) as Record<
        string,
        any
      >[];
      const mapped = raw
        .map(mapSpreadsheetRow)
        .filter(Boolean) as SpreadsheetRow[];
      setRows(mapped);
      if (mapped.length > maxItems) {
        toast.error(
          `This file has ${mapped.length} items but a catalogue can hold at most ${maxItems}. Split the spreadsheet into smaller parts${canSetLimit ? ", or raise the limit" : ", or ask an administrator to raise the limit"}.`,
        );
        setFile(null);
        return;
      }
      if (!mapped.length) {
        toast.error("No usable rows found. Each row needs a product code or description; download the template to see the expected columns.");
        setFile(null);
        return;
      }
      toast.success(`${mapped.length} rows loaded`);
    } catch {
      toast.error("Could not read this file. Use an Excel (.xlsx/.xls) or CSV file, or download the template to see the expected columns.");
      setFile(null);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDrag(false);
    const f = e.dataTransfer.files[0];
    if (f) handleFile(f);
  };

  const hasSku = rows.some((r) => r.sku);

  const handleGenerate = async () => {
    if (!rows.length) return toast.error("No rows to generate");
    if (!title.trim()) return toast.error("Please enter a catalogue title");
    if (rows.length > maxItems) {
      return toast.error(`This catalogue has ${rows.length} items but the limit is ${maxItems}. Remove some rows or split the spreadsheet.`);
    }

    setGenerating(true);
    try {
      const res = await fetch("/api/products/catalogue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: rows.map((r, i) => ({
            no: r.no ?? String(i + 1),   // use spreadsheet value; fallback to 1-based index
            productCode: r.productCode,
            sku: r.sku,
            description: r.description,
            qty: r.qty != null ? String(r.qty) : undefined,
            uom: r.uom,
          })),
          title: title.trim(),
          subtitle: subtitle.trim() || undefined,
          companyName: companyName.trim() || undefined,
          options: {
            showSku: showSku && hasSku,
            showProductCode,
            showRegNo: includeMdaCerts,
            showValidity: includeMdaCerts,
            showCompany,   // controls whether any company name appears
          },
        }),
      });

      if (!res.ok) {
        throw new Error(await catalogueErrorMessage(res, rows.length));
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `catalogue_${Date.now()}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      toast.success("PDF generated successfully");
    } catch (e: any) {
      // fetch itself rejects (TypeError) when the network is down or the connection drops
      toast.error(
        e instanceof TypeError
          ? "Could not reach the server. Check your internet connection and try again."
          : e.message || "The catalogue could not be generated. Please try again.",
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleExportTemplate = () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["No", "Product Code", "SKU", "Description", "Qty", "UOM"],
      ["1", "BMS-001", "SKU-001", "Blood Pressure Monitor Wrist", "1", "PCS"],
      ["2", "BMS-002", "SKU-002", "Digital Thermometer", "2", "PCS"],
      ["3", "BMS-003", "", "Pulse Oximeter Fingertip", "1", "PCS"],
    ]);
    ws["!cols"] = [{ wch: 6 }, { wch: 20 }, { wch: 14 }, { wch: 36 }, { wch: 8 }, { wch: 8 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Catalogue");
    XLSX.writeFile(wb, "catalogue-template.xlsx");
    toast.success("Template downloaded");
  };

  const reset = () => {
    setFile(null);
    setRows([]);
    if (inputRef.current) inputRef.current.value = "";
  };

  const canGenerate = rows.length > 0 && title.trim().length > 0;

  return (
    <div className="p-6">
      <PageHeader
        title="Catalogue generator"
        description={`Upload a product spreadsheet and export a formatted PDF catalogue (up to ${maxItems} items)`}
        action={
          canSetLimit ? (
            <Button variant="outline" size="sm" onClick={() => { setLimitDraft(String(maxItems)); setLimitOpen(true); }}>
              Item limit
            </Button>
          ) : undefined
        }
      />

      <Dialog open={limitOpen} onOpenChange={setLimitOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Catalogue item limit</DialogTitle>
            <DialogDescription>
              The most items one catalogue may contain, for everyone in this company. The highest you can set is {CATALOGUE_HARD_MAX_ITEMS}; bigger catalogues take too long to build.
            </DialogDescription>
          </DialogHeader>
          <Input
            type="number"
            min={1}
            max={CATALOGUE_HARD_MAX_ITEMS}
            value={limitDraft}
            onChange={(e) => setLimitDraft(e.target.value)}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setLimitOpen(false)}>Cancel</Button>
            <Button
              disabled={savingLimit}
              onClick={async () => {
                setSavingLimit(true);
                const res = await setCatalogueMaxItems(Number(limitDraft));
                setSavingLimit(false);
                if ("error" in res) return toast.error(res.error);
                setMaxItems(res.maxItems);
                setLimitOpen(false);
                toast.success(`Catalogue limit set to ${res.maxItems} items`);
              }}
            >
              {savingLimit ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Template guide ── */}
      {!file && (
        <div className="border border-border rounded-xl overflow-hidden mb-5">
          <div className="flex items-center justify-between px-4 py-3 bg-muted/30 border-b border-border">
            <div>
              <div className="text-sm font-semibold">Step 1 — Download the template</div>
              <div className="text-xs text-muted-foreground mt-0.5">Fill in your product list, then upload the file in the panel below.</div>
            </div>
            <Button size="sm" className="gap-1.5 shrink-0" onClick={handleExportTemplate}>
              <DownloadIcon className="w-3.5 h-3.5" /> Download Template (.xlsx)
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-muted/20 border-b border-border">
                  {[
                    { label: "No", note: "optional" },
                    { label: "Product Code", note: "required" },
                    { label: "SKU", note: "optional" },
                    { label: "Description", note: "optional — falls back to DB" },
                    { label: "Qty", note: "optional" },
                    { label: "UOM", note: "optional" },
                  ].map(({ label, note }) => (
                    <th key={label} className="px-4 py-2 text-left font-semibold text-foreground whitespace-nowrap">
                      {label} <span className="font-normal text-muted-foreground/60">({note})</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {[
                  { no: "1", code: "BMS-001", sku: "SKU-001", desc: "Blood Pressure Monitor Wrist", qty: "1", uom: "PCS" },
                  { no: "2", code: "BMS-002", sku: "SKU-002", desc: "Digital Thermometer",          qty: "2", uom: "PCS" },
                  { no: "3", code: "BMS-003", sku: "",         desc: "",                             qty: "1", uom: "PCS" },
                ].map((row, i) => (
                  <tr key={i} className="text-muted-foreground">
                    <td className="px-4 py-2 tabular-nums">{row.no}</td>
                    <td className="px-4 py-2 font-mono">{row.code}</td>
                    <td className="px-4 py-2 font-mono">{row.sku || <span className="italic text-muted-foreground/40">blank</span>}</td>
                    <td className="px-4 py-2">{row.desc || <span className="italic text-muted-foreground/40">blank → uses DB</span>}</td>
                    <td className="px-4 py-2 tabular-nums">{row.qty}</td>
                    <td className="px-4 py-2">{row.uom}</td>
                  </tr>
                ))}
                <tr className="text-muted-foreground/40 italic">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <td key={i} className="px-4 py-2">…</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <div className="px-4 py-2.5 border-t border-border bg-muted/10 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1"><InfoIcon className="w-3 h-3 shrink-0" /><strong className="text-foreground">Product Code</strong> — the only required column; must match the system exactly</span>
            <span><strong className="text-foreground">Description</strong> — leave blank to auto-fill from the product database</span>
            <span><strong className="text-foreground">SKU</strong> — if present, a SKU column can be toggled on/off in the PDF</span>
            <span><strong className="text-foreground">No</strong> — supports roman numerals (e.g. i, ii, iii)</span>
          </div>
        </div>
      )}

      <div className="grid grid-cols-[280px_1fr] gap-5 items-start">
        {/* Config panel */}
        <div className="bg-background border border-border rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-border bg-muted/30">
            <div className="text-sm font-medium">Configuration</div>
          </div>

          <div className="p-4 space-y-4">
            {/* File upload */}
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                Spreadsheet
              </div>
              {!file ? (
                <div
                  onClick={() => inputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDrag(true);
                  }}
                  onDragLeave={() => setDrag(false)}
                  onDrop={handleDrop}
                  className={cn(
                    "border-2 border-dashed rounded-lg p-4 text-center cursor-pointer transition-all",
                    drag
                      ? "border-primary bg-primary/5"
                      : "border-border hover:border-primary/40 hover:bg-muted/20",
                  )}
                >
                  <input
                    ref={inputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv,.ods"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleFile(f);
                    }}
                  />
                  <FileSpreadsheetIcon className="w-6 h-6 mx-auto mb-2 text-muted-foreground/50" />
                  <div className="text-xs font-medium">
                    Click or drag & drop
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    .xlsx · .xls · .csv · .ods
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2 p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg">
                  <CheckCircleIcon className="w-4 h-4 text-green-600 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-medium truncate">
                      {file.name}
                    </div>
                    <div className="text-xs text-green-600 dark:text-green-400">
                      {rows.length} rows loaded
                    </div>
                  </div>
                  <button
                    onClick={reset}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <XIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {/* Title */}
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                Catalogue title <span className="text-destructive">*</span>
              </div>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Medical Device Catalogue 2025"
                className="h-9 text-sm"
              />
            </div>

            {/* Subtitle */}
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                Subtitle{" "}
                <span className="text-muted-foreground/50 normal-case font-normal">
                  (optional)
                </span>
              </div>
              <Input
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="e.g. Surgical Instruments Division"
                className="h-9 text-sm"
              />
            </div>

            {/* Company name */}
            <div>
              <div className="flex items-center gap-2 mb-2">
                <Checkbox
                  id="showCompany"
                  checked={showCompany}
                  onCheckedChange={(v) => setShowCompany(v as boolean)}
                />
                <label
                  htmlFor="showCompany"
                  className="text-xs font-medium text-muted-foreground uppercase tracking-wider cursor-pointer"
                >
                  Show company name
                </label>
              </div>
              {showCompany && (
                <Input
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="e.g. Bio Mech Supply Sdn. Bhd."
                  className="h-9 text-sm"
                />
              )}
            </div>

            {/* Display */}
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                Display
              </p>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { id: "code",  label: "Product code",     value: showProductCode, set: setShowProductCode },
                  { id: "certs", label: "MDA certificates", value: includeMdaCerts, set: setIncludeMdaCerts },
                ].map((opt) => (
                  <div key={opt.id} className="flex items-center gap-2.5 p-3 border border-border rounded-lg">
                    <input
                      type="checkbox"
                      id={opt.id}
                      checked={opt.value}
                      onChange={(e) => opt.set(e.target.checked)}
                      className="w-4 h-4"
                    />
                    <label htmlFor={opt.id} className="text-sm cursor-pointer">{opt.label}</label>
                  </div>
                ))}
              </div>
            </div>

            {/* Optional columns */}
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
                Optional columns
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="sku"
                  checked={showSku && hasSku}
                  disabled={!hasSku}
                  onCheckedChange={(v) => setShowSku(v as boolean)}
                />
                <label
                  htmlFor="sku"
                  className={cn(
                    "text-sm cursor-pointer select-none",
                    !hasSku && "text-muted-foreground/40",
                  )}
                >
                  SKU
                </label>
                {!hasSku && (
                  <span className="text-xs text-muted-foreground/50">No SKU in file</span>
                )}
              </div>
            </div>

            {/* Generate button */}
            <Button
              onClick={handleGenerate}
              disabled={!canGenerate || generating}
              className="w-full gap-2"
            >
              {generating ? (
                <>
                  <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                  Generating…
                </>
              ) : (
                <>
                  <FileTextIcon className="w-4 h-4" />
                  Generate PDF
                </>
              )}
            </Button>
          </div>
        </div>

        {/* Preview panel */}
        <div className="bg-background border border-border rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-border bg-muted/30 flex items-center justify-between">
            <div className="text-sm font-medium">Data preview</div>
            {rows.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {rows.length} rows · first 5 shown
              </span>
            )}
          </div>

          {rows.length === 0 ? (
            <div className="py-20 text-center text-muted-foreground">
              <FileSpreadsheetIcon className="w-8 h-8 mx-auto mb-3 opacity-20" />
              <div className="text-sm">
                Upload a spreadsheet to preview rows
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-muted/30">
                    <th className="px-3 py-2 text-left font-medium text-muted-foreground border-b border-border w-8">
                      No
                    </th>
                    {hasSku && showSku && (
                      <th className="px-3 py-2 text-left font-medium text-muted-foreground border-b border-border">
                        SKU
                      </th>
                    )}
                    {showProductCode && (
                      <th className="px-3 py-2 text-left font-medium text-muted-foreground border-b border-border">
                        Product code
                      </th>
                    )}
                    <th className="px-3 py-2 text-left font-medium text-muted-foreground border-b border-border">
                      Description
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-muted-foreground border-b border-border w-12">
                      Qty
                    </th>
                    <th className="px-3 py-2 text-left font-medium text-muted-foreground border-b border-border w-12">
                      UOM
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 5).map((row, i) => (
                    <tr
                      key={i}
                      className={i < 4 ? "border-b border-border" : ""}
                    >
                      <td className="px-3 py-2 text-muted-foreground">
                        {row.no ?? i + 1}
                      </td>
                      {hasSku && showSku && (
                        <td className="px-3 py-2 font-mono">
                          {row.sku || "—"}
                        </td>
                      )}
                      {showProductCode && (
                        <td className="px-3 py-2 font-mono text-blue-600 dark:text-blue-400">
                          {row.productCode}
                        </td>
                      )}
                      <td className="px-3 py-2 max-w-xs overflow-hidden text-ellipsis whitespace-nowrap">
                        {row.description || (
                          <span className="text-muted-foreground/50 italic">
                            from DB
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">{row.qty || "—"}</td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {row.uom || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Info note */}
          <div className="px-4 py-3 border-t border-border bg-muted/10 flex items-start gap-2">
            <InfoIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
            <p className="text-xs text-muted-foreground">
              Empty description cells will use the value from the product
              database. Product images are fetched from R2 automatically.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
