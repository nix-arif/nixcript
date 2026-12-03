"use client";

import { reloadIfFailed } from "@/hooks/reload-failed-image";
import { afterDiscount, lineCost } from "@/lib/procurement/supplier-discount";
import { DiscountInput } from "@/components/discount-input";
import { useItemViewer, type ViewerTrigger } from "@/components/item-viewer";
import { useApprovalRequired } from "@/lib/approvals/use-approval-required";
import { navigateBack } from "@/hooks/use-back";
import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  createPurchaseRequisition,
  updatePurchaseRequisition,
  deletePurchaseRequisition,
  submitPurchaseRequisition,
  searchSuppliersForPr,
  getSoItemsForPr,
  getSoDeliveryInfo,
  searchConfirmedSosForPr,
  getPrItemImageUploadUrl,
  deleteProcurementImages,
  type PrItemInput,
} from "@/server/purchase-requisition";
import { toggleSoItemPrExcluded } from "@/server/sales-order";
import { useAutoSave, useUserInteracted } from "@/lib/use-auto-save";
import { AutoSaveStatus } from "@/components/auto-save-status";
import { useArrowFieldNav } from "@/hooks/use-arrow-field-nav";
import { getProductByCode } from "@/server/products";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePrPricing, PrPriceNote, useSellingPrices, SellingPriceCell, SellingPriceWarning, LineTotal, CostInput, DescriptionNotes, InheritedEditTags, InheritedCodeTags, InheritedQtyTags, useProfitContext, useSoDetails } from "@/app/dashboard/procurement/requisition/_pricing";
import { useCatalogImageSrc } from "@/app/dashboard/procurement/purchase-order/_shared/po-item-fields";
import { PrProfit } from "@/app/dashboard/procurement/requisition/_profit";
import type { Expense, Rates } from "@/lib/procurement/profit";
import { useDbDescriptionLookup } from "@/lib/sales-order/use-db-descriptions";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/page-header";
import { ArrowLeftIcon, PlusIcon, TrashIcon, SearchIcon, XIcon, ChevronDownIcon, ImageIcon, UploadIcon, DatabaseIcon, ShoppingCartIcon, PencilIcon, BanIcon, Loader2Icon, FlaskConicalIcon, LayersIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { uid } from "@/lib/uid";

const CURRENCIES = ["MYR", "USD", "EUR", "SGD", "GBP", "AUD", "JPY", "CNY", "IDR", "THB"];

const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

function validateImageFile(file: File): string | null {
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return "Unsupported format — please use JPG, PNG, WebP, or GIF.";
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return `File too large — maximum is 5 MB (this file is ${(file.size / 1024 / 1024).toFixed(1)} MB).`;
  }
  return null;
}

function uploadErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
    return "Could not reach the upload server — check your internet connection, or the upload link may have expired. Try again.";
  }
  if (/HTTP 403/i.test(msg)) return "Upload rejected — the upload link has expired. Refresh the page and try again.";
  if (/HTTP 413/i.test(msg)) return "File too large for the server — please use an image under 5 MB.";
  if (/HTTP 4/.test(msg))    return `Upload rejected by server (${msg}) — try a different file.`;
  if (/HTTP 5/.test(msg))    return `Server error (${msg}) — please try again in a moment.`;
  return "Upload failed — please try again.";
}

function ProductImageCell({
  productCode,
  overrideUrl,
  onReplace,
  designCode,
  viewer,
}: {
  productCode: string;
  /** an OEM line's design brand code: the picture is that product's */
  designCode?: string;
  overrideUrl?: string;
  onReplace: () => void;
  viewer: ViewerTrigger;
}) {
  const code = designCode || productCode;
  const { src, onImgError, noImage } = useCatalogImageSrc(code, overrideUrl);

  if (noImage) {
    return (
      <button
        {...viewer.mark}
        type="button"
        onClick={onReplace}
        title="Add image"
        className="w-9 h-9 flex items-center justify-center rounded border border-dashed border-border text-muted-foreground hover:border-foreground hover:text-foreground transition-colors"
      >
        <ImageIcon className="w-3.5 h-3.5" />
      </button>
    );
  }

  return (
    <button
      {...viewer.mark}
      type="button"
      onClick={viewer.open}
      title="View item"
      className="block w-9 h-9 rounded border border-border overflow-hidden hover:opacity-80 transition-opacity"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={reloadIfFailed} src={src} className="w-full h-full object-cover" alt="" onError={onImgError} />
    </button>
  );
}

type SoOption = { id: string; soNo: string };

// ── Supplier autocomplete ─────────────────────────────────────────────────────

// Shows as a plain search input until a supplier is picked, then collapses
// to a compact badge (matching CustomerPickerCell's chip convention in
// app/dashboard/procurement/purchase-order/_shared/po-item-fields.tsx) —
// clicking the badge (or clicking away without picking anything new) toggles
// back to editing, so the row doesn't stay a wide always-open input once a
// value is set.
function SupplierCell({
  value,
  onSelect,
  onClear,
}: {
  value: string;
  onSelect: (id: string, name: string) => void;
  onClear: () => void;
}) {
  const [editing, setEditing] = useState(!value);
  const [query, setQuery]   = useState(value);
  const [results, setResults] = useState<{ id: string; name: string }[]>([]);
  const [open, setOpen]     = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => { if (!editing) setQuery(value); }, [value, editing]);

  useEffect(() => {
    if (!editing || !query.trim() || query === value) { setResults([]); return; }
    const t = setTimeout(async () => {
      const r = await searchSuppliersForPr(query);
      setResults(r);
      setOpen(r.length > 0);
    }, 250);
    return () => clearTimeout(t);
  }, [query, value, editing]);

  useEffect(() => {
    function close(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        if (value) { setQuery(value); setEditing(false); }
      }
    }
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [value]);

  if (!editing && value) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        title="Click to change supplier"
        className="inline-flex items-center gap-1 max-w-full text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60 hover:bg-muted/70 transition-colors"
      >
        <span className="min-w-0 whitespace-normal break-words text-left">{value}</span>
        <span
          role="button"
          tabIndex={-1}
          onClick={(e) => { e.stopPropagation(); onClear(); setQuery(""); setEditing(true); }}
          className="hover:text-foreground shrink-0"
        >
          <XIcon className="w-2.5 h-2.5" />
        </span>
      </button>
    );
  }

  return (
    <div ref={ref} className="relative">
      <div className="flex items-center gap-1">
        <Input
          autoFocus={!!value}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search supplier…"
          className="h-7 text-xs"
        />
        {value && (
          <button onClick={() => { onClear(); setQuery(""); }} className="text-muted-foreground hover:text-foreground">
            <XIcon className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {open && (
        <div className="absolute z-50 left-0 top-full mt-1 bg-popover border border-border rounded-lg shadow-lg text-xs w-56 max-h-48 overflow-y-auto">
          {results.map((r) => (
            <button
              key={r.id}
              className="w-full text-left px-3 py-2 hover:bg-muted/50 transition-colors"
              onClick={() => { onSelect(r.id, r.name); setQuery(r.name); setOpen(false); setEditing(false); }}
            >
              {r.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Line item ─────────────────────────────────────────────────────────────────

interface LineItem extends PrItemInput {
  _key: string;
  _supplierId?: string;
  _supplierName?: string;
  _cpoId?:                string | null;
  _cpoNo?:                string | null;
  _customerName?:         string | null;
  _customerOrganization?: string | null;
  _imageKey?:        string | null;
  _imagePresignedUrl?: string | null;
  _imageUploading?:  boolean;
  _descriptionSource?: "so" | "catalog" | "user";
  /** where the estimated cost was filled in from ("PO/065-26 · Minaro Surgical · 2026-03-02", "catalog cost"); null once typed */
  _priceSource?: string | null;
  _isAdditional?: boolean;
  _editedBy?: string | null;
  _soItemId?: string | null;
  _setGroupId?: string | null;
  _setGroupLabel?: string | null;
  _setQty?: string | null;
}

const newLine = (rowNo: number): LineItem => ({
  _key: uid(),
  rowNo,
  productCode: "",
  description: "",
  qty: "1",
  uom: "",
  estimatedUnitCost: "0",
  currency: "MYR",
  _imageKey: null,
  _imagePresignedUrl: null,
  _imageUploading: false,
});

// a PR line is the total to buy (its set's count is only shown: lib/sales-order/set-qty.ts prLineQty)
function calcTotal(item: LineItem) {
  // after the supplier's discount on the line
  return lineCost(parseFloat(item.qty || "1") || 1, item.estimatedUnitCost || "0", item.discountPct, item.discountAmt).toFixed(2);
}

// ── Main form ─────────────────────────────────────────────────────────────────

interface Props {
  initialSoId?: string;
  openSos: SoOption[];
  currentUserName: string;
  orgAddresses: { companyAddress: string | null; warehouseAddresses: { label: string; address: string }[] };
}

export function CreatePrClient({ initialSoId, openSos, currentUserName, orgAddresses }: Props) {
  const router = useRouter();
  const [lines, setLines]         = useState<LineItem[]>([newLine(1)]);
  const [notes, setNotes]         = useState("");
  const [expenses, setExpenses]   = useState<Expense[]>([]);
  // the supplier's discount on the whole requisition, in percent (on top of the lines' own)
  const [discountPct, setDiscountPct] = useState("0");
  const [discountAmt, setDiscountAmt] = useState("0");
  const [rates, setRates]         = useState<Rates>({});
  const [linkedSoId, setLinkedSoId] = useState<string | undefined>(initialSoId);
  const [linkedSoNo, setLinkedSoNo] = useState<string | undefined>();
  const [savingMode, setSavingMode] = useState<"draft" | "submit" | "discard" | null>(null);
  // the company may not need PRs approved (Approvals page): submitting then approves it
  const prNeedsApproval = useApprovalRequired("purchase-requisition:approve");
  const [loadingSo, setLoadingSo] = useState(false);
  const [togglingExclude, setTogglingExclude] = useState<string | null>(null);
  const [prType, setPrType]       = useState<"customer_order" | "sample_demo">("customer_order");
  const [samplePurpose, setSamplePurpose] = useState("");
  const [deliveryDate, setDeliveryDate] = useState(new Date().toISOString().split("T")[0]);
  const [deliveryAddressType, setDeliveryAddressType] = useState<"customer" | "warehouse" | "custom">("warehouse");
  const [deliveryAddress, setDeliveryAddress] = useState(
    orgAddresses.warehouseAddresses[0]?.address ?? orgAddresses.companyAddress ?? ""
  );
  const [soCustomerAddress, setSoCustomerAddress] = useState<string | null>(null);

  const fileInputRef      = useRef<HTMLInputElement>(null);
  const formRef           = useRef<HTMLDivElement>(null);
  const handleFieldNavKeyDown = useArrowFieldNav(formRef);
  const uploadTargetKey   = useRef<string | null>(null);
  const committedRef      = useRef(false);
  const interacted        = useUserInteracted();
  const linesRef          = useRef(lines);
  useEffect(() => { linesRef.current = lines; }, [lines]);
  useEffect(() => {
    return () => {
      if (committedRef.current) return;
      const keys = linesRef.current.flatMap((l) => l._imageKey ? [l._imageKey] : []);
      if (keys.length) deleteProcurementImages(keys).catch(() => {});
    };
  }, []);

  function triggerImageUpload(lineKey: string) {
    uploadTargetKey.current = lineKey;
    fileInputRef.current?.click();
  }

  async function handleImageFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !uploadTargetKey.current) return;
    const key = uploadTargetKey.current;
    e.target.value = "";

    const err = validateImageFile(file);
    if (err) { toast.error(err); return; }

    setLine(key, { _imageUploading: true });
    try {
      const oldKey = linesRef.current.find((l) => l._key === key)?._imageKey;
      const { uploadUrl, key: r2Key } = await getPrItemImageUploadUrl(file.name);
      const res = await fetch(uploadUrl, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (oldKey) deleteProcurementImages([oldKey]).catch(() => {});
      const previewUrl = URL.createObjectURL(file);
      setLine(key, { _imageKey: r2Key, _imagePresignedUrl: previewUrl, _imageUploading: false });
    } catch (err) {
      toast.error(uploadErrorMessage(err));
      setLine(key, { _imageUploading: false });
    }
  }

  const [soDropdownOpen, setSoDropdownOpen] = useState(false);
  const [soSearch, setSoSearch]             = useState("");
  const [soResults, setSoResults]           = useState<SoOption[]>([]);
  const [soHighlight, setSoHighlight]       = useState(-1);
  const [soSearching, setSoSearching]       = useState(false);
  const soTimer       = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function close(e: MouseEvent) {
      if (soDropdownRef.current && !soDropdownRef.current.contains(e.target as Node))
        setSoDropdownOpen(false);
    }
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  useEffect(() => {
    if (!initialSoId) return;
    const existing = openSos.find((s) => s.id === initialSoId);
    importSo(existing?.id ?? initialSoId, existing?.soNo ?? "");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSoSearch = useCallback((val: string) => {
    setSoSearch(val);
    setSoHighlight(-1);
    if (val.length < 2) { setSoResults([]); return; }
    if (soTimer.current) clearTimeout(soTimer.current);
    soTimer.current = setTimeout(async () => {
      setSoSearching(true);
      try { const r = await searchConfirmedSosForPr(val); setSoResults(r); setSoHighlight(-1); }
      finally { setSoSearching(false); }
    }, 300);
  }, []);

  function handleSoKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const rows = soSearch.length >= 2 ? soResults : openSos.filter((s) => s.id !== linkedSoId);
    if (!rows.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setSoHighlight((i) => Math.min(i + 1, rows.length - 1)); return; }
    if (e.key === "ArrowUp")   { e.preventDefault(); setSoHighlight((i) => Math.max(i - 1, 0)); return; }
    if (e.key === "Enter")     { e.preventDefault(); const r = rows[soHighlight] ?? rows[0]; if (r) selectSo(r); return; }
    if (e.key === "Escape")    { setSoDropdownOpen(false); setSoSearch(""); setSoResults([]); }
  }

  async function importSo(soId: string, soNo: string) {
    setLoadingSo(true);
    try {
      const result = await getSoItemsForPr(soId);
      if (!result) { toast.error("SO not found"); return; }
      setLinkedSoId(soId);
      setLinkedSoNo(result.soNo);
      setLines(result.items.map((i) => ({
        _key: uid(),
        rowNo: i.rowNo,
        productId: i.productId,
        productCode: i.productCode,
        description: i.description,
        qty: i.qty,
        uom: i.uom,
        estimatedUnitCost: String(i.estimatedUnitCost ?? "0"),
        currency: i.currency ?? "MYR",
        _priceSource: i.priceSource ?? null,
        _supplierId: undefined,
        _supplierName: undefined,
        _cpoId:                i.cpoId,
        _cpoNo:                i.cpoNo,
        _customerName:         i.customerName,
        _customerOrganization: i.customerOrganization,
        _imageKey:          null,
        _imagePresignedUrl: null,
        _imageUploading:    false,
        _descriptionSource: i.description ? "so" : undefined,
        _isAdditional:      i.isAdditional ?? false,
        _editedBy:          i.editedBy ?? null,
        _soItemId:          i.soItemId ?? null,
        _setGroupId:        i.setGroupId ?? null,
        _setGroupLabel:     i.setGroupLabel ?? null,
        _setQty:            i.setQty ?? null,
      })));
      if (result.items.length > 0) toast.success(`Imported ${result.items.length} items from ${result.soNo}`);
      // Fetch SO delivery address for customer address option
      const deliveryInfo = await getSoDeliveryInfo(soId).catch(() => null);
      const custAddr = deliveryInfo?.deliveryAddress ?? deliveryInfo?.customerOrganizationAddress ?? null;
      setSoCustomerAddress(custAddr);
      if (deliveryAddressType === "customer" && custAddr) setDeliveryAddress(custAddr);
    } catch {
      toast.error("Failed to load SO items");
    } finally {
      setLoadingSo(false);
    }
  }

  async function handleExcludeFromPr(key: string, soItemId: string) {
    setTogglingExclude(key);
    try {
      await toggleSoItemPrExcluded(soItemId, true);
      setLines((prev) => prev.filter((l) => l._key !== key));
      toast.success("Item excluded from PR");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setTogglingExclude(null);
    }
  }

  function selectSo(so: SoOption) {
    setSoDropdownOpen(false); setSoSearch(""); setSoResults([]); setSoHighlight(-1);
    if (so.id === linkedSoId) return;
    if (linkedSoId) {
      toast.error("SO is already linked. Remove all items first to change it.");
      return;
    }
    importSo(so.id, so.soNo);
  }

  function unlinkSo() {
    if (lines.length > 0) {
      toast.error("Remove all items before unlinking the SO.");
      return;
    }
    setLinkedSoId(undefined);
    setLinkedSoNo(undefined);
  }

  async function handleProductCodeBlur(key: string, code: string) {
    if (!code.trim()) return;
    const line = linesRef.current.find((l) => l._key === key);
    if (!line || line.description) return;
    const prod = await getProductByCode(code).catch(() => null);
    if (!prod) return;
    setLines((prev) => prev.map((l) =>
      l._key === key && !l.description
        ? { ...l, description: prod.description ?? "", _descriptionSource: "catalog" }
        : l,
    ));
  }

  function setLine(key: string, patch: Partial<LineItem>) {
    setLines((prev) => prev.map((l) => l._key === key ? { ...l, ...patch } : l));
  }

  function addLine() {
    setLines((prev) => [...prev, newLine(prev.length + 1)]);
  }

  const profit = useProfitContext(prType === "customer_order" ? linkedSoId : null);

  // the product database's descriptions, to warn about a line whose wording differs
  const dbDescriptions = useDbDescriptionLookup(lines.map((l) => l.productCode ?? ""));
  const dbDescriptionOf = (code?: string | null) => dbDescriptions.get((code ?? "").trim().toLowerCase());

  // an OEM line's picture comes from its design brand code
  const soDetails = useSoDetails(
    prType === "customer_order" ? linkedSoId : null,
    lines.map((l) => ({ key: l._key, productCode: l.productCode, cpoNo: l._cpoNo })),
  );

  const selling = useSellingPrices(
    prType === "customer_order" ? linkedSoId : null,
    lines.map((l) => ({ key: l._key, productCode: l.productCode, cpoNo: l._cpoNo })),
  );

  // estimates follow the code and supplier; a sister company's lines use the intercompany rule
  const pricing = usePrPricing(
    prType === "customer_order" ? linkedSoId : null,
    lines.map((l) => ({ key: l._key, productCode: l.productCode, supplierId: l._supplierId, cpoNo: l._cpoNo, cost: l.estimatedUnitCost, currency: l.currency, source: l._priceSource, auto: !!l._priceSource })),
    (key, price, currency, source) => setLine(key, { estimatedUnitCost: price, ...(currency ? { currency } : {}), _priceSource: source }),
  );

  function removeLine(key: string) {
    const removedKey = linesRef.current.find((l) => l._key === key)?._imageKey;
    if (removedKey) deleteProcurementImages([removedKey]).catch(() => {});
    setLines((prev) => prev.filter((l) => l._key !== key).map((l, i) => ({ ...l, rowNo: i + 1 })));
  }

  // the currency of a whole-requisition amount: the one the lines share, MYR when they differ
  const lineCurrencies = [...new Set(lines.filter((l) => l.description || l.productCode).map((l) => l.currency ?? "MYR"))];
  const overallCurrency = lineCurrencies.length === 1 ? lineCurrencies[0] : "MYR";
  const totalsByCurrency = lines
    .filter((l) => l.description || l.productCode)
    .reduce<Record<string, number>>((acc, l) => {
      const ccy = l.currency ?? "MYR";
      acc[ccy] = (acc[ccy] ?? 0) + parseFloat(calcTotal(l));
      return acc;
    }, {});

  const totalBySupplier = lines
    .filter((l) => l._supplierName)
    .reduce<Record<string, { name: string; currency: string; total: number }>>((acc, l) => {
      const ccy = l.currency ?? "MYR";
      const key = `${l._supplierId ?? l._supplierName}::${ccy}`;
      if (!acc[key]) acc[key] = { name: l._supplierName!, currency: ccy, total: 0 };
      acc[key].total += parseFloat(calcTotal(l));
      return acc;
    }, {});

  // The PR as it would be saved, or why it can't be yet
  function buildPrInput(): { input: Parameters<typeof createPurchaseRequisition>[0]; error?: undefined } | { input?: undefined; error: string } {
    const validLines = lines.filter((l) => l.description || l.productCode);
    if (!validLines.length) return { error: "Add at least one item" };

    // Auto-derive PR-level CPO: use it only if every filled item shares the same CPO
    const cpoIds = [...new Set(validLines.map((l) => l._cpoId).filter(Boolean))];
    const cpoId  = cpoIds.length === 1 ? cpoIds[0]! : undefined;
    const cpoNo  = cpoId ? validLines.find((l) => l._cpoId === cpoId)?._cpoNo ?? undefined : undefined;

    return { input: {
      salesOrderId: prType === "customer_order" ? linkedSoId : undefined,
      salesOrderNo: prType === "customer_order" ? linkedSoNo : undefined,
      customerPoId: prType === "customer_order" ? cpoId : undefined,
      customerPoNo: prType === "customer_order" ? cpoNo : undefined,
      notes: notes.trim() || undefined,
      miscExpenses: expenses,
      exchangeRates: rates,
      discountPct,
      discountAmt,
      prType,
      samplePurpose: prType === "sample_demo" ? (samplePurpose.trim() || undefined) : undefined,
      deliveryDate: deliveryDate ? new Date(deliveryDate) : undefined,
      deliveryAddress: deliveryAddress.trim() || undefined,
      deliveryAddressType: deliveryAddress.trim() ? deliveryAddressType : undefined,
      items: validLines.map((l) => ({
        rowNo: l.rowNo,
        productId: l.productId,
        productCode: l.productCode,
        description: l.description,
        qty: l.qty,
        uom: l.uom,
        estimatedUnitCost: l.estimatedUnitCost,
        discountPct: l.discountPct && l.discountPct !== "" ? l.discountPct : "0",
        discountAmt: l.discountAmt && l.discountAmt !== "" ? l.discountAmt : "0",
        currency: l.currency,
        preferredSupplierId: l._supplierId,
        preferredSupplierName: l._supplierName,
        imageKey: l._imageKey ?? undefined,
        descriptionSource: l._descriptionSource ?? null,
        isAdditional: l._isAdditional ?? false,
        editedBy: l._editedBy ?? null,
        cpoNo: l._cpoNo ?? null,
        customerName: l._customerName ?? null,
        customerOrganization: l._customerOrganization ?? null,
        setGroupId: l._setGroupId ?? null,
        setGroupLabel: l._setGroupLabel ?? null,
        setQty: l._setQty ?? null,
      })),
    } };
  }

  // ── Auto-save: the draft is created the first time the form can be saved, then kept up to date ──
  const draftRef = useRef<{ id: string; prNo: string } | null>(null);
  const [draft, setDraft] = useState<{ id: string; prNo: string } | null>(null);
  async function saveDraft(input: Parameters<typeof createPurchaseRequisition>[0]): Promise<{ id: string; prNo: string }> {
    if (draftRef.current) {
      await updatePurchaseRequisition({ ...input, id: draftRef.current.id });
    } else {
      const pr = await createPurchaseRequisition(input);
      draftRef.current = { id: pr.id, prNo: pr.prNo };
      setDraft(draftRef.current);
    }
    committedRef.current = true; // the line images belong to the draft now
    return draftRef.current;
  }
  const autoInput = buildPrInput();
  const autoSave = useAutoSave({
    value: autoInput.input ?? null,
    enabled: interacted && savingMode === null,
    loadedSaved: false,
    save: async (input) => { await saveDraft(input); },
  });

  // Cancel (nothing saved yet) and Discard: leave without keeping a draft
  async function handleDiscardDraft() {
    const shown = draftRef.current;
    if (shown && !confirm(`Discard the draft ${shown.prNo}? It will be deleted.`)) return;
    setSavingMode("discard");
    // before anything: leaving the form would otherwise save it, and a save in flight could outlive the delete
    await autoSave.stop();
    const stay = (message: string) => {
      toast.error(message);
      setSavingMode(null);
      autoSave.resume();
    };
    // read again: the first save may have made the draft while it was being waited for
    const d = draftRef.current;
    try {
      if (d) {
        const res = await deletePurchaseRequisition(d.id);
        if (!res.ok) return stay(res.error);
        committedRef.current = false; // its images go with it
        toast.success("Draft discarded");
      }
      // replace: Back mustn't return to the form of a deleted draft
      if (d) router.replace("/dashboard/procurement/requisition");
      else router.back();
    } catch (e) {
      stay(e instanceof Error ? e.message : "Couldn't discard the draft");
    }
  }

  async function handleSave(submit: boolean) {
    const r = buildPrInput();
    if (r.error !== undefined) { toast.error(r.error); return; }
    setSavingMode(submit ? "submit" : "draft");
    try {
      await autoSave.flush(); // nothing in flight: no second draft
      const pr = await saveDraft(r.input);
      autoSave.markSaved();
      if (submit) {
        await submitPurchaseRequisition(pr.id);
      }
      committedRef.current = true;
      toast.success(submit ? (prNeedsApproval ? "Purchase requisition submitted for approval" : "Purchase requisition submitted and approved") : "Purchase requisition saved as draft");
      // the saved PR's own page (where a draft is edited); replaces the create
      // step so Back doesn't return to an empty form
      router.replace(`/dashboard/procurement/requisition/${pr.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setSavingMode(null);
    }
  }

  const defaultSoRows = openSos.filter((s) => s.id !== linkedSoId);
  const dropdownRows  = soSearch.length >= 2 ? soResults : defaultSoRows;

  // clicking a line's picture shows the line (the arrow keys go through the lines)
  const viewer = useItemViewer(lines.map((l) => ({
    key: l._key, no: l.rowNo, productCode: l.productCode, description: l.description, qty: l.qty, uom: l.uom,
    designBrandName: soDetails[l._key]?.brandName, designCode: soDetails[l._key]?.brandCode, embossCode: soDetails[l._key]?.embossCode,
    cpoDescription: selling[l._key]?.cpoDescription,
    embossImageCode: soDetails[l._key]?.embossCode,
    imageCode: soDetails[l._key]?.brandCode || l.productCode, imageUrl: l._imagePresignedUrl,
    onReplace: () => triggerImageUpload(l._key),
  })));

  return (
    <div className="p-6 space-y-6" ref={formRef} onKeyDown={handleFieldNavKeyDown}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleImageFileChange}
      />
      {/* the draft's save status, in view wherever the form is scrolled to */}
      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-30 flex justify-center px-3">
        <div className="max-w-full rounded-full border border-border bg-background/95 px-3.5 py-1.5 shadow-md">
          <AutoSaveStatus
            status={autoSave.status} savedAt={autoSave.savedAt} error={autoSave.error} docNo={draft?.prNo}
            waiting={interacted ? autoInput.error : null}
            dirty={interacted && autoSave.dirty}
            idle="Not saved yet: the draft saves itself as you fill it in."
          />
        </div>
      </div>

      <PageHeader
        title="New Purchase Requisition"
        action={
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => navigateBack(router, "/dashboard/procurement/requisition")}>
              <ArrowLeftIcon className="w-3.5 h-3.5" /> Back
            </Button>
            <Button variant="outline" size="sm" onClick={() => handleSave(false)} disabled={savingMode !== null}>
              {savingMode === "draft" ? "Saving…" : "Save as Draft"}
            </Button>
            <Button size="sm" onClick={() => handleSave(true)} disabled={savingMode !== null}>
              {savingMode === "submit" ? "Submitting…" : prNeedsApproval ? "Submit for Approval" : "Submit"}
            </Button>
          </div>
        }
      />

      {/* ── PR Type ── */}
      <section className="border border-border rounded-xl p-5 space-y-3">
        <Label className="text-sm font-semibold">Requisition Type</Label>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => setPrType("customer_order")}
            className={`flex-1 flex flex-col gap-0.5 rounded-lg border px-4 py-3 text-left transition-colors ${prType === "customer_order" ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border hover:border-border/80"}`}
          >
            <span className="text-sm font-semibold">Customer Order</span>
            <span className="text-[11px] text-muted-foreground">Items ordered to fulfil a sales order. Linked to an SO.</span>
          </button>
          <button
            type="button"
            onClick={() => setPrType("sample_demo")}
            className={`flex-1 flex flex-col gap-0.5 rounded-lg border px-4 py-3 text-left transition-colors ${prType === "sample_demo" ? "border-teal-500 bg-teal-50/50 dark:bg-teal-900/10 ring-1 ring-teal-500" : "border-border hover:border-border/80"}`}
          >
            <span className="flex items-center gap-1.5 text-sm font-semibold">
              <FlaskConicalIcon className="w-3.5 h-3.5 text-teal-600" /> Sample / Demo
            </span>
            <span className="text-[11px] text-muted-foreground">Demo units, loaners, or supplier samples. Tracked in separate Demo stock.</span>
          </button>
        </div>
        {prType === "sample_demo" && (
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Purpose (optional)</Label>
            <Input
              value={samplePurpose}
              onChange={(e) => setSamplePurpose(e.target.value)}
              placeholder="e.g. Customer demo for Acme Corp, Trade show loaner stock…"
              className="h-8 text-sm"
            />
          </div>
        )}
      </section>

      {/* ── Sales Order ── */}
      {prType === "customer_order" && (
      <section className="border border-border rounded-xl p-5 space-y-1.5">
        <Label className="text-sm font-semibold">Sales Order</Label>
        <p className="text-[11px] text-muted-foreground pb-1">
          Linking an SO imports all items with their Customer PO tags. Delete any lines you don&apos;t want in this PR.
        </p>

        <div className="relative" ref={soDropdownRef}>
          <div
            className={`min-h-9 flex flex-wrap gap-1.5 items-center px-3 py-2 rounded-md border cursor-pointer transition-colors ${soDropdownOpen ? "border-ring ring-1 ring-ring" : "border-border hover:border-ring/50"}`}
            onClick={() => { if (!linkedSoId && !loadingSo) setSoDropdownOpen((o) => !o); }}
          >
            {linkedSoId ? (
              <span className="flex items-center gap-1.5 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-md px-2 py-0.5 text-xs font-mono text-blue-700 dark:text-blue-300 leading-5">
                {loadingSo ? "Loading…" : linkedSoNo}
                <button className="text-blue-400 hover:text-blue-700 dark:hover:text-blue-200 -mr-0.5" onClick={(e) => { e.stopPropagation(); unlinkSo(); }}>
                  <XIcon className="w-3 h-3" />
                </button>
              </span>
            ) : (
              <span className="text-sm text-muted-foreground flex-1 select-none">Select sales order…</span>
            )}
            <ChevronDownIcon className={`w-3.5 h-3.5 text-muted-foreground ml-auto shrink-0 transition-transform duration-150 ${soDropdownOpen ? "rotate-180" : ""}`} />
          </div>

          {soDropdownOpen && (
            <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-background border border-border rounded-lg shadow-lg overflow-hidden">
              <div className="p-2 border-b border-border/60">
                <div className="relative">
                  <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
                  <Input value={soSearch} onChange={(e) => handleSoSearch(e.target.value)} onKeyDown={handleSoKeyDown} placeholder="Search SO number…" className="pl-8 h-8 text-sm" autoFocus />
                  {soSearching && <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">Searching…</span>}
                </div>
              </div>
              <div className="max-h-64 overflow-y-auto">
                {dropdownRows.length === 0 ? (
                  <p className="px-3 py-5 text-sm text-muted-foreground text-center">
                    {soSearch.length >= 2 ? "No results" : openSos.length > 0 ? "All confirmed SOs selected" : "No confirmed SOs — search above"}
                  </p>
                ) : (
                  dropdownRows.map((s, idx) => {
                    const isSelected = s.id === linkedSoId;
                    return (
                      <button
                        key={s.id}
                        disabled={isSelected}
                        className={`w-full text-left px-3 py-2.5 transition-colors border-b border-border/30 last:border-0 disabled:opacity-40 ${idx === soHighlight ? "bg-muted" : "hover:bg-muted/50"}`}
                        onClick={() => { if (!isSelected) selectSo(s); }}
                      >
                        <span className="text-sm font-mono font-medium">{s.soNo}</span>
                        {isSelected && <span className="text-[10px] text-muted-foreground ml-2">selected</span>}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </section>
      )}

      {/* ── Supplier summary ── */}
      {Object.keys(totalBySupplier).length > 0 && (
        <div className="rounded-xl border border-border bg-background p-5 space-y-3">
          <h2 className="text-sm font-semibold">Supplier Summary</h2>
          <div className="space-y-1.5">
            {Object.values(totalBySupplier).map((s, i) => (
              <div key={i} className="flex justify-between text-sm">
                <span className="text-muted-foreground">{s.name}</span>
                <span className="font-medium tabular-nums">
                  <span className="text-xs text-muted-foreground mr-1">{s.currency}</span>
                  {s.total.toLocaleString("en-MY", { minimumFractionDigits: 2 })}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── PR line items ── */}
      <div className="rounded-xl border border-border bg-background overflow-hidden">
        <div className="px-5 py-3 border-b border-border bg-muted/20 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">Items</h2>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Delete rows you don&apos;t need for this PR. CPO and customer tags are for reference only.
            </p>
          </div>
          {loadingSo && <span className="text-xs text-muted-foreground animate-pulse">Loading…</span>}
        </div>
        <SellingPriceWarning
          lines={lines.map((l) => ({ key: l._key, rowNo: l.rowNo, productCode: l.productCode }))}
          prices={selling}
        />
        <div className="pr-items-wrap overflow-x-auto">
          <table className="pr-items w-full text-xs">
            <thead>
              <tr className="bg-muted/40 border-y border-border/60 text-muted-foreground">
                <th className="text-left py-1.5 pl-3 pr-3 w-8 text-[10px] tracking-wider font-medium uppercase">#</th>
                <th className="text-left py-1.5 pr-3 min-w-26 text-[10px] tracking-wider font-medium uppercase">Code</th>
                <th className="text-left py-1.5 min-w-36 pr-3 text-[10px] tracking-wider font-medium uppercase">Description</th>
                <th className="text-left py-1.5 pr-3 w-14 text-[10px] tracking-wider font-medium uppercase">Image</th>
                <th className="text-left py-1.5 pr-3 min-w-16 text-[10px] tracking-wider font-medium uppercase">Qty</th>
                <th className="text-left py-1.5 pr-3 min-w-16 text-[10px] tracking-wider font-medium uppercase">UOM</th>
                <th className="text-left py-1.5 pr-3 min-w-30 text-[10px] tracking-wider font-medium uppercase">Selling price (CPO / SO)</th>
                <th className="text-left py-1.5 pr-3 min-w-44 text-[10px] tracking-wider font-medium uppercase">Est. Unit Cost</th>
                <th className="text-left py-1.5 pr-3 min-w-24 text-[10px] tracking-wider font-medium uppercase" title="The supplier's discount on this line: a percentage or an amount">Discount</th>
                <th className="text-right py-1.5 pr-3 min-w-22 text-[10px] tracking-wider font-medium uppercase">Total</th>
                <th className="text-left py-1.5 pr-3 min-w-32 text-[10px] tracking-wider font-medium uppercase">Preferred Supplier</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {(() => {
                const COL_COUNT = 11;
                const seenGroupIds = new Set<string>();
                const groupOrder: string[] = [];
                for (const l of lines) {
                  if (l._setGroupId && !seenGroupIds.has(l._setGroupId)) {
                    seenGroupIds.add(l._setGroupId);
                    groupOrder.push(l._setGroupId);
                  }
                }

                const renderLineRow = (line: LineItem) => (
                  <tr key={line._key} className="group align-top hover:bg-muted/20 transition-colors">
                    <td className="px-3 py-2.5 text-muted-foreground">{line.rowNo}</td>
                    <td data-label="Code" className="px-2 py-1.5">
                      <Input
                        value={line.productCode ?? ""}
                        onChange={(e) => setLine(line._key, { productCode: e.target.value })}
                        onBlur={(e) => handleProductCodeBlur(line._key, e.target.value)}
                        className="h-7 text-xs"
                        placeholder="Code"
                      />
                      {(line._descriptionSource === "so" || line._cpoNo) && <InheritedCodeTags details={soDetails[line._key]} />}
                    </td>
                    <td data-label="Description" data-wide className="px-2 py-1.5">
                      {(line._cpoNo || line._customerName || line._customerOrganization) && (
                        <div className="flex flex-wrap gap-1 mb-1">
                          {line._cpoNo && (
                            <span className="inline-flex items-center text-[10px] font-mono font-medium px-1.5 py-0.5 rounded-md border bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800">
                              {line._cpoNo}
                            </span>
                          )}
                          {line._customerOrganization && (
                            <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-violet-50 dark:bg-violet-900/20 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800">
                              {line._customerOrganization}
                            </span>
                          )}
                          {line._customerName && (
                            <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">
                              {line._customerName}
                            </span>
                          )}
                        </div>
                      )}
                      <Input
                        value={line.description ?? ""}
                        onChange={(e) => setLine(line._key, { description: e.target.value, _descriptionSource: "user" })}
                        className="h-7 text-xs"
                        placeholder="Description"
                      />
                      {line._descriptionSource === "catalog" && (
                        <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800">
                          <DatabaseIcon className="w-3 h-3 shrink-0" />auto-filled from catalog
                        </span>
                      )}
                      {line._descriptionSource === "so" && (
                        <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-green-50 text-green-700 border border-green-200 dark:bg-green-950/40 dark:text-green-400 dark:border-green-800">
                          <ShoppingCartIcon className="w-3 h-3 shrink-0" />from sales order
                        </span>
                      )}
                      {line._descriptionSource === "user" && (
                        <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                          <PencilIcon className="w-3 h-3 shrink-0" />{currentUserName} edited
                        </span>
                      )}
                      {line._isAdditional && (
                        <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 dark:bg-purple-950/40 dark:text-purple-400 dark:border-purple-800">
                          <PlusIcon className="w-3 h-3 shrink-0" />additional row
                        </span>
                      )}
                      {line._descriptionSource === "so" && <InheritedEditTags details={soDetails[line._key]} editedBy={line._editedBy} />}
                      <DescriptionNotes
                        rowNo={line.rowNo} description={line.description} db={dbDescriptionOf(line.productCode)} cpo={selling[line._key]?.cpoDescription}
                        onUseDb={(db) => setLine(line._key, { description: db, _descriptionSource: "catalog" })}
                      />
                    </td>
                    <td data-label="Image" className="px-2 py-1.5">
                      <div className="flex flex-col gap-0.5 items-start">
                        {line._imageUploading ? (
                          <div className="w-9 h-9 flex items-center justify-center rounded border border-border">
                            <span className="text-[10px] text-muted-foreground animate-pulse">…</span>
                          </div>
                        ) : (
                          <ProductImageCell
                            designCode={soDetails[line._key]?.brandCode ?? undefined}
                            viewer={viewer.trigger(line._key)}
                            productCode={line.productCode ?? ""}
                            overrideUrl={line._imagePresignedUrl ?? undefined}
                            onReplace={() => triggerImageUpload(line._key)}
                          />
                        )}
                        {!line._imageUploading && (
                          line._imagePresignedUrl ? (
                            <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                              <UploadIcon className="w-3 h-3 shrink-0" />uploaded
                            </span>
                          ) : line.productCode ? (
                            <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">
                              <DatabaseIcon className="w-3 h-3 shrink-0" />from catalog
                            </span>
                          ) : null
                        )}
                      </div>
                    </td>
                    <td data-label="Qty" className="px-2 py-1.5">
                      <Input type="number" value={line.qty ?? "1"} onChange={(e) => setLine(line._key, { qty: e.target.value })} className="h-7 text-xs text-center" />
                      {(line._descriptionSource === "so" || line._cpoNo) && <InheritedQtyTags details={soDetails[line._key]} />}
                    </td>
                    <td data-label="UOM" className="px-2 py-1.5">
                      <Input value={line.uom ?? ""} onChange={(e) => setLine(line._key, { uom: e.target.value })} className="h-7 text-xs" placeholder="UOM" />
                    </td>
                    <td data-label="Selling price (CPO / SO)" className="px-2 py-2 align-top"><SellingPriceCell price={selling[line._key]} qty={line.qty} /></td>
                    <td data-label="Est. unit cost" className="px-2 py-1.5">
                      <CostInput
                        rowNo={line.rowNo} currencies={CURRENCIES}
                        currency={line.currency ?? "MYR"} onCurrency={(currency) => setLine(line._key, { currency })}
                        value={line.estimatedUnitCost ?? "0"} onValue={(raw) => { pricing.markTyped(line._key); setLine(line._key, { estimatedUnitCost: raw, _priceSource: null }); }}
                      />
                      {pricing.intercompany(line._key) && (
                        <PrPriceNote price={pricing.intercompany(line._key)!} cost={line.estimatedUnitCost} currency={line.currency}
                          onApply={() => pricing.applyOne(line._key)} undo={pricing.undoFor(line._key)} />
                      )}
                      {!pricing.intercompany(line._key) && line._priceSource && (
                        <p className="mt-0.5 whitespace-normal break-words text-[10px] leading-snug text-muted-foreground" title={line._priceSource === "catalog cost" ? "From the product's catalog cost price" : `What we last paid: ${line._priceSource}`}>{line._priceSource === "catalog cost" ? "catalog cost" : `last paid · ${line._priceSource}`}</p>
                      )}
                    </td>
                    <td data-label="Discount" className="px-2 py-1.5">
                      <DiscountInput
                        pct={line.discountPct} amt={line.discountAmt} currency={line.currency ?? "MYR"}
                        onChange={(d) => setLine(line._key, { discountPct: d.pct, discountAmt: d.amt })}
                        label={`Supplier discount on row ${line.rowNo}`}
                        className="w-24"
                      />
                    </td>
                    <td data-label="Total" className="px-3 py-2.5 text-right tabular-nums font-medium">
                      <LineTotal total={parseFloat(calcTotal(line))} currency={line.currency ?? "MYR"} qty={line.qty} price={selling[line._key]} />
                    </td>
                    <td data-label="Preferred supplier" className="px-2 py-1.5">
                      <SupplierCell
                        value={line._supplierName ?? ""}
                        onSelect={(id, name) => setLine(line._key, { _supplierId: id, _supplierName: name })}
                        onClear={() => setLine(line._key, { _supplierId: undefined, _supplierName: undefined })}
                      />
                    </td>
                    <td className="px-2 py-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
                      <div className="flex items-center gap-1">
                        {line._soItemId && (
                          <button
                            title="Exclude from all future PRs"
                            disabled={togglingExclude === line._key}
                            onClick={() => handleExcludeFromPr(line._key, line._soItemId!)}
                            className="text-muted-foreground hover:text-red-500 dark:hover:text-red-400 transition-colors"
                          >
                            {togglingExclude === line._key
                              ? <Loader2Icon className="w-3.5 h-3.5 animate-spin" />
                              : <BanIcon className="w-3.5 h-3.5" />}
                          </button>
                        )}
                        <button onClick={() => removeLine(line._key)} className="text-muted-foreground hover:text-destructive">
                          <TrashIcon className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );

                const rows: React.ReactNode[] = [];

                for (const gid of groupOrder) {
                  const groupLines = lines.filter((l) => l._setGroupId === gid);
                  const first = groupLines[0];
                  rows.push(
                    <tr key={`hdr-${gid}`} className="bg-blue-50/60 dark:bg-blue-900/10 border-b border-blue-200/60 dark:border-blue-800/40">
                      <td colSpan={COL_COUNT} className="px-3 py-1.5">
                        <div className="flex items-center gap-2">
                          <LayersIcon className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                          <input
                            value={first._setGroupLabel ?? ""}
                            onChange={(e) => {
                              const v = e.target.value;
                              setLines((prev) => prev.map((l) => l._setGroupId === gid ? { ...l, _setGroupLabel: v } : l));
                            }}
                            placeholder="Set name"
                            className="h-6 border border-blue-200 dark:border-blue-700 rounded px-2 text-xs bg-background outline-none focus:ring-1 focus:ring-blue-400 font-medium text-blue-700 dark:text-blue-300 w-40"
                          />
                          {(() => { const qty = first._setQty ?? "1"; return (<>
                          <span className="text-[10px] px-1.5 py-0.5 rounded border font-mono text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-700 bg-white/40 dark:bg-black/20" title="The sales order's number of sets. Each line below is the total to buy for all of them.">({qty} set{qty === "1" ? "" : "s"})</span>
                          <span className="text-[10px] text-muted-foreground">quantities are totals</span>
                          </>); })()}
                        </div>
                      </td>
                    </tr>,
                  );
                  groupLines.forEach((l) => rows.push(renderLineRow(l)));
                }

                lines.filter((l) => !l._setGroupId).forEach((l) => rows.push(renderLineRow(l)));

                return rows;
              })()}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-3 border-t border-border flex items-center justify-between">
          <Button variant="ghost" size="sm" className="gap-1.5 text-xs" onClick={addLine}>
            <PlusIcon className="w-3 h-3" /> Add Item
          </Button>
          {pricing.toApply > 0 && (
            <button type="button" onClick={pricing.applyAll} className="mr-auto ml-3 text-xs font-semibold text-amber-700 underline underline-offset-2 dark:text-amber-400">
              Apply intercompany prices to {pricing.toApply} line{pricing.toApply > 1 ? "s" : ""}
            </button>
          )}
          <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
            <label className="flex items-center gap-1.5" title="The supplier's discount on the whole requisition, after the lines' own. An amount is in the currency of the lines (MYR when they differ).">
              Supplier discount
              <DiscountInput
                pct={discountPct} amt={discountAmt} currency={overallCurrency}
                onChange={(d) => { setDiscountPct(d.pct); setDiscountAmt(d.amt); }}
                label="Supplier discount on the whole requisition"
                className="w-28"
              />
            </label>
            {Object.entries(totalsByCurrency).map(([ccy, amt]) => (
              <span key={ccy}>
                <span className="font-medium text-foreground">{ccy}</span>{" "}
                <span className="font-semibold text-foreground">{afterDiscount(amt, { pct: discountPct, amt: ccy === overallCurrency ? discountAmt : "0" }).toLocaleString("en-MY", { minimumFractionDigits: 2 })}</span>
              </span>
            ))}
          </div>
        </div>
      </div>

      <PrProfit
        lineChoices={[...new Map(lines.filter((l) => l.productCode).map((l) => [l.productCode as string, { code: l.productCode as string, label: l.productCode as string }])).values()]}
        lines={lines.filter((l) => l.description || l.productCode).map((l) => ({
          rowNo: l.rowNo, qty: l.qty, cost: l.estimatedUnitCost, discountPct: l.discountPct, discountAmt: l.discountAmt, currency: l.currency,
          selling: selling[l._key]?.so ? Number(selling[l._key].so!.price) : selling[l._key]?.onSo ? 0 : null,
        }))}
        discountShare={profit.discountShare} canSeeProfit={profit.canSeeProfit} hasSalesOrder={prType === "customer_order" && !!linkedSoId}
        expenses={expenses} rates={rates} onExpenses={setExpenses} onRates={setRates} supplierDiscount={{ pct: discountPct, amt: discountAmt, currency: overallCurrency }}
      />

      {/* ── Notes ── */}
      <div className="rounded-xl border border-border bg-background p-5 space-y-2">
        <Label className="text-sm font-semibold">Notes / Justification</Label>
        <Textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Reason for purchase, urgency, special requirements…"
          rows={3}
          className="text-sm resize-none"
        />
      </div>

      {/* ── Delivery details ── */}
      <div className="rounded-xl border border-border bg-background p-5 space-y-4">
        <h2 className="text-sm font-semibold">Delivery Details</h2>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Delivery date</Label>
            <Input
              type="date"
              value={deliveryDate}
              onChange={(e) => setDeliveryDate(e.target.value)}
              className="text-sm"
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label className="text-xs text-muted-foreground">Deliver to</Label>
          <div className="flex gap-2">
            {(["warehouse", "customer", "custom"] as const).map((t) => {
              const disabled = t === "customer" && !soCustomerAddress;
              return (
                <button
                  key={t}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled) return;
                    setDeliveryAddressType(t);
                    if (t === "customer") {
                      setDeliveryAddress(soCustomerAddress ?? "");
                    } else if (t === "warehouse") {
                      const first = orgAddresses.warehouseAddresses[0]?.address ?? orgAddresses.companyAddress ?? "";
                      setDeliveryAddress(first);
                    } else {
                      setDeliveryAddress("");
                    }
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                    disabled
                      ? "border-border text-muted-foreground/40 cursor-not-allowed opacity-50"
                      : deliveryAddressType === t
                        ? "bg-foreground text-background border-foreground"
                        : "border-border text-muted-foreground hover:border-foreground/40"
                  }`}
                >
                  {t === "warehouse" ? "Warehouse" : t === "customer" ? "Customer" : "Custom"}
                </button>
              );
            })}
            {!soCustomerAddress && (
              <span className="text-[10px] text-muted-foreground self-center">Link an SO to enable customer address</span>
            )}
          </div>

          {/* Warehouse address picker */}
          {deliveryAddressType === "warehouse" && (orgAddresses.warehouseAddresses.length > 0 || orgAddresses.companyAddress) && (
            <div className="flex flex-wrap gap-2 pt-1">
              {orgAddresses.companyAddress && (
                <button
                  type="button"
                  onClick={() => setDeliveryAddress(orgAddresses.companyAddress!)}
                  className={`px-2.5 py-1 rounded-md text-xs border transition-colors ${
                    deliveryAddress === orgAddresses.companyAddress
                      ? "bg-primary/10 border-primary text-primary"
                      : "border-border text-muted-foreground hover:border-foreground/40"
                  }`}
                >
                  HQ
                </button>
              )}
              {orgAddresses.warehouseAddresses.map((w) => (
                <button
                  key={w.label}
                  type="button"
                  onClick={() => setDeliveryAddress(w.address)}
                  className={`px-2.5 py-1 rounded-md text-xs border transition-colors ${
                    deliveryAddress === w.address
                      ? "bg-primary/10 border-primary text-primary"
                      : "border-border text-muted-foreground hover:border-foreground/40"
                  }`}
                >
                  {w.label}
                </button>
              ))}
            </div>
          )}

          <Textarea
            value={deliveryAddress}
            onChange={(e) => setDeliveryAddress(e.target.value)}
            placeholder="Delivery address…"
            rows={3}
            className="text-sm resize-none"
          />
        </div>
      </div>

      <div className="flex justify-end gap-2 pb-6">
        {draft
          ? <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={handleDiscardDraft} disabled={savingMode !== null}>{savingMode === "discard" ? "Discarding…" : "Discard draft"}</Button>
          : <Button variant="ghost" size="sm" onClick={handleDiscardDraft} disabled={savingMode !== null}>{savingMode === "discard" ? "Cancelling…" : "Cancel"}</Button>}
        <Button variant="outline" size="sm" onClick={() => handleSave(false)} disabled={savingMode !== null}>
          {savingMode === "draft" ? "Saving…" : "Save as Draft"}
        </Button>
        <Button size="sm" onClick={() => handleSave(true)} disabled={savingMode !== null}>
          {savingMode === "submit" ? "Submitting…" : prNeedsApproval ? "Submit for Approval" : "Submit"}
        </Button>
      </div>
      {viewer.dialog}
    </div>
  );
}
