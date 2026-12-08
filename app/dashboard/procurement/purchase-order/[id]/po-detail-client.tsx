"use client";

import { askRecallReason } from "@/lib/recall-reason";
import { usePoPrDetails, PrCodeTags, PrDescriptionTags, PrQtyTags, PrImageTag } from "../_shared/pr-tags";
import { discountText } from "@/lib/procurement/supplier-discount";
import { reloadIfFailed } from "@/hooks/reload-failed-image";
import { useSellingPrices } from "@/app/dashboard/procurement/requisition/_pricing";
import { useItemViewer, type ViewerTrigger } from "@/components/item-viewer";
import { CostSource, type PriceSource } from "@/components/cost-source";
import { getPoPriceSources } from "@/server/purchase-order";
import { OrderProgressBadge } from "@/components/so-stock-chip";
import { navigateBack, navigateBackAfterDelete } from "@/hooks/use-back";
import { pricingMethodLabel } from "@/lib/intercompany/methods";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { isDraftRef } from "@/lib/draft-ref";
import { AmendmentHistory } from "@/components/amendment-history";
import { DocumentCategoriesCard } from "@/components/document-categories-card";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import {
  recallPurchaseOrder,
  reconfirmPurchaseOrder,
  submitPurchaseOrder,
  fulfillPurchaseOrder,
  cancelPurchaseOrder,
  deletePurchaseOrder,
  updatePurchaseOrderNumber,
  getPoSupplierQuotationUrl,
  getPoSupplierQuotationUploadUrl,
  setPoSupplierQuotation,
  type PurchaseOrderWithItems,
} from "@/server/purchase-order";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import {
  ArrowLeftIcon, BuildingIcon, CalendarIcon, PackageIcon,
  CheckIcon, XIcon, ArchiveIcon, PrinterIcon, RotateCcwIcon,
  ClipboardListIcon, TruckIcon, LinkIcon, ImageIcon, PencilIcon, SendIcon,
  DatabaseIcon, FileSpreadsheetIcon, TagIcon, PlusIcon, Trash2Icon, AlertCircleIcon, DownloadIcon, FileTextIcon, PaperclipIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useCatalogImageSrc } from "../_shared/po-item-fields";
import { PoProfit } from "../_shared/po-profit";
import { PackingListBadges } from "../_shared/packing-list-badges";
import { ReceivedBadge } from "../_shared/received-badge";

// lookupCode is the design code for an OEM item (falls back to productCode)
// — see useCatalogImageSrc in the shared module, which also owns the
// jpg/jpeg/png/webp extension fallback. Both this component and the
// upload-capable PoProductThumbnail on Create/Edit go through that same
// hook so a fix to how the image src is guessed can't land in one and miss
// the other, which is exactly what happened before this was shared.
function ItemImageThumb({ imageUrl, productCode, lookupCode, viewer }: { imageUrl: string | null; productCode?: string | null; lookupCode?: string | null; viewer: ViewerTrigger }) {
  const catalogCode = lookupCode || productCode || "";
  const { src, onImgError, noImage } = useCatalogImageSrc(catalogCode, imageUrl ?? undefined);

  if (noImage) return <button {...viewer.mark} type="button" onClick={(e) => { e.stopPropagation(); viewer.open(); }} title="View item" aria-label="View item (no image)" className="flex h-9 w-9 items-center justify-center rounded text-muted-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">—</button>;

  return (
    <button
      {...viewer.mark}
      type="button"
      // the row under it highlights on click
      onClick={(e) => { e.stopPropagation(); viewer.open(); }}
      className="block w-9 h-9 rounded border border-border overflow-hidden hover:opacity-80 transition-opacity shrink-0"
      title="View item"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={reloadIfFailed} src={src} className="w-full h-full object-cover" alt="" onError={onImgError} />
    </button>
  );
}

const fmt = (v: string | number | null | undefined, currency = "MYR") =>
  `${currency} ${Number(v ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;

const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" }) : "—";

const PO_STATUS: Record<string, { label: string; className: string }> = {
  draft:     { label: "Draft",     className: "bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400" },
  submitted: { label: "Submitted", className: "bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400" },
  confirmed: { label: "Confirmed", className: "bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400" },
  fulfilled: { label: "Fulfilled",  className: "bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400" },
  cancelled: { label: "Cancelled",  className: "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400" },
};

function StatusBadge({ status }: { status: string }) {
  const cfg = PO_STATUS[status] ?? { label: status, className: "bg-muted text-muted-foreground" };
  return <span className={cn("text-[11px] font-medium rounded px-2 py-0.5", cfg.className)}>{cfg.label}</span>;
}

// How much of each line has actually been accepted via a goods receipt
// (qtyGood, not just qtyReceived — see getAcceptedQtyByPoItem in
// server/purchase-order.ts) — a per-row background heatmap so a shortfall or
// a fully-accepted line is visible at a glance without reading every number.
const ACCEPTANCE_BANDS = [
  { min: 0, max: 0, label: "Not yet received", swatch: "bg-transparent border border-border", row: "" },
  { min: 0, max: 50, label: "< 50% accepted", swatch: "bg-red-100 dark:bg-red-900/40", row: "bg-red-50/70 dark:bg-red-950/20" },
  { min: 50, max: 80, label: "50–79% accepted", swatch: "bg-amber-100 dark:bg-amber-900/40", row: "bg-amber-50/70 dark:bg-amber-950/20" },
  { min: 80, max: 100, label: "80–99% accepted", swatch: "bg-lime-100 dark:bg-lime-900/40", row: "bg-lime-50/70 dark:bg-lime-950/20" },
  { min: 100, max: 100, label: "100% accepted", swatch: "bg-green-100 dark:bg-green-900/40", row: "bg-green-50/70 dark:bg-green-900/20" },
] as const;

function acceptancePct(acceptedQty: number, orderedQty: number): number {
  if (orderedQty <= 0) return 0;
  return Math.min(100, (acceptedQty / orderedQty) * 100);
}

function acceptanceRowClass(pct: number): string {
  if (pct <= 0) return "";
  if (pct < 50) return ACCEPTANCE_BANDS[1].row;
  if (pct < 80) return ACCEPTANCE_BANDS[2].row;
  if (pct < 100) return ACCEPTANCE_BANDS[3].row;
  return ACCEPTANCE_BANDS[4].row;
}

// Overrides the acceptance-percentage color above — once a shortfall is
// written off, the business has stopped chasing it, so the row shouldn't
// keep reading as an open red/amber problem just because the percentage
// accepted happens to be low. Neutral, not part of the percentage ramp.
// Two shades by degree: some of the line still came in fine before the rest
// was given up on (lighter — a mixed outcome, not a total loss) vs nothing
// ever arrived at all (darker — the whole line is a write-off).
const WRITTEN_OFF_PARTIAL_ROW_CLASS = "bg-zinc-100/70 dark:bg-zinc-800/30";
const WRITTEN_OFF_PARTIAL_SWATCH = "bg-zinc-200 dark:bg-zinc-700";
const WRITTEN_OFF_FULL_ROW_CLASS = "bg-zinc-300/60 dark:bg-zinc-700/50";
const WRITTEN_OFF_FULL_SWATCH = "bg-zinc-400 dark:bg-zinc-500";

function AcceptanceLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] border border-border rounded-lg px-3 py-2 mb-3">
      <span className="font-medium text-foreground">Row color</span>
      {ACCEPTANCE_BANDS.map((band) => (
        <span key={band.label} className="flex items-center gap-1.5 text-muted-foreground">
          <span className={cn("w-2.5 h-2.5 rounded-sm shrink-0", band.swatch)} />
          {band.label}
        </span>
      ))}
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <span className={cn("w-2.5 h-2.5 rounded-sm shrink-0", WRITTEN_OFF_PARTIAL_SWATCH)} />
        Partially written off
      </span>
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <span className={cn("w-2.5 h-2.5 rounded-sm shrink-0", WRITTEN_OFF_FULL_SWATCH)} />
        Completely written off
      </span>
    </div>
  );
}

// "Fulfilled" only means everything was physically received (see
// maybeAutoFulfill in server/goods-receipt.ts) — it says nothing about
// whether it was actually accepted. This flags the gap: received quantity
// still sitting unresolved in "return to supplier" or "in-house repair".
function PendingActionBadge({ pendingReturnQty, pendingRepairQty }: { pendingReturnQty: number; pendingRepairQty: number }) {
  if (pendingReturnQty <= 0 && pendingRepairQty <= 0) return null;
  const parts: string[] = [];
  if (pendingReturnQty > 0) parts.push(`${pendingReturnQty} pending return`);
  if (pendingRepairQty > 0) parts.push(`${pendingRepairQty} pending repair`);
  return (
    <span
      className="flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-800"
      title={parts.join(", ")}
    >
      <AlertCircleIcon className="w-3 h-3 shrink-0" />
      {parts.join(" · ")}
    </span>
  );
}

// Owner-only inline edit — uniqueness (per org) is enforced server-side by
// updatePurchaseOrderNumber, which checks the same constraint the DB itself
// enforces (purchase_order_no_org_uidx) and returns a clean error on a
// collision instead of a raw constraint violation. Anyone else just sees the
// plain PO number, no edit affordance.
function PoNumberField({
  poId,
  poNo,
  isOwner,
  onUpdated,
}: {
  poId: string;
  poNo: string;
  isOwner: boolean;
  onUpdated: (next: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(poNo);
  const [saving, setSaving] = useState(false);

  useEffect(() => { setValue(poNo); }, [poNo]);

  async function commit() {
    const trimmed = value.trim();
    if (!trimmed || trimmed === poNo) {
      setValue(poNo);
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await updatePurchaseOrderNumber(poId, trimmed);
      onUpdated(trimmed);
      toast.success("PO number updated");
      setEditing(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't update PO number");
      setValue(poNo);
    } finally {
      setSaving(false);
    }
  }

  if (!isOwner) return <p className="text-xs font-mono">{poNo}</p>;

  if (editing) {
    return (
      <input
        autoFocus
        value={value}
        disabled={saving}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") { setValue(poNo); setEditing(false); }
        }}
        className="h-6 w-36 text-xs font-mono border border-input rounded px-1.5 bg-background disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-ring"
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      title="Click to edit (owner only)"
      className="flex items-center gap-1 text-xs font-mono hover:text-foreground text-left group"
    >
      {poNo}
      <PencilIcon className="w-2.5 h-2.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
    </button>
  );
}

export function PurchaseOrderDetailClient({
  order,
  permissions,
  currentUserId,
  businessType = "trading",
  backHref = "/dashboard/procurement/purchase-order",
  organizationName,
  editHref,
  hidePricing: hideForViewer = false,
  canEditPoNumber,
  recallBlockers = [],
  deleteBlocker = null,
  cancelBlocker = null,
}: {
  // Why Cancel isn't offered (its own live documents, or a sibling SO already
  // acted on) — a sibling SO nobody has touched is cancelled with the PO instead.
  cancelBlocker?: string | null;
  // Active documents raised from this PO — Recall is hidden while any exist.
  recallBlockers?: string[];
  // Why this PO can't be deleted (linked documents) — Delete is hidden when set.
  deleteBlocker?: string | null;
  order: PurchaseOrderWithItems;
  permissions: string[];
  currentUserId: string;
  businessType?: string;
  backHref?: string;
  // Shown alongside the supplier when viewing this PO from the centralized
  // (cross-org) list, so it's clear which org this record actually belongs to.
  organizationName?: string;
  // When provided, overrides both the Edit destination and whether the Edit
  // button shows at all — used by the centralized view, whose edit rights
  // are resolved server-side (creator, org-scoped update, or the centralized
  // update permission) rather than the plain `permissions` array here.
  editHref?: string;
  // Centralized viewers who can't edit this PO see everything except money.
  hidePricing?: boolean;
  // Overrides whether the PO number is editable — used by the centralized
  // view, which always passes an empty `permissions` array (to keep every
  // other owner-only action, like Delete, correctly own-org-only) but still
  // needs to reflect the caller's real owner status just for this one field,
  // since updatePurchaseOrderNumber supports editing across every org the
  // caller's owner controls. Defaults to `isOwner` (the plain-permissions
  // check) when not provided, preserving the regular per-org page's behavior.
  canEditPoNumber?: boolean;
}) {
  const showSourcing = businessType !== "trading";
  const router = useRouter();
  // without the cost permission the server sends no prices at all
  const hidePricing = hideForViewer || !order.canSeeCost;
  // where each unit price compares: what was last paid for the product (shown under it)
  const [priceSources, setPriceSources] = useState<Record<string, PriceSource> | null>(null);
  useEffect(() => {
    let live = true;
    getPoPriceSources(order.id).then((r) => { if (live) setPriceSources(r); }).catch(() => {});
    return () => { live = false; };
  }, [order.id]);
  const [status, setStatus] = useState(order.status ?? "confirmed");
  const [poNo, setPoNo] = useState(order.poNo);
  const [actioning, setActioning] = useState<string | null>(null);
  const [pdfWithImages, setPdfWithImages] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [downloadingQuotation, setDownloadingQuotation] = useState(false);
  const [quotationBusy, setQuotationBusy] = useState(false);
  const quotationInput = useRef<HTMLInputElement>(null);
  const quotationName = order.supplierQuotationKey?.split("/").pop()?.replace(/^[A-Za-z0-9_-]{21}-/, "") ?? "Supplier quotation.pdf";
  // whoever may update POs can attach, replace or remove it, on the company's own PO (not the centralized view)
  const canManageQuotation = (permissions.includes("*") || permissions.includes("purchase-order:update")) && !organizationName && order.status !== "cancelled";
  async function attachQuotation(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // the same file can be picked again
    if (!file) return;
    if (file.type !== "application/pdf") { toast.error("Only PDF files are allowed"); return; }
    setQuotationBusy(true);
    try {
      const { key, uploadUrl } = await getPoSupplierQuotationUploadUrl(file.name);
      const up = await fetch(uploadUrl, { method: "PUT", body: file, headers: { "Content-Type": "application/pdf" } });
      if (!up.ok) throw new Error(`HTTP ${up.status}`);
      const res = await setPoSupplierQuotation(order.id, key);
      if (!res.ok) { toast.error(res.error); return; }
      toast.success(order.supplierQuotationKey ? "Supplier quotation replaced" : "Supplier quotation attached");
      router.refresh();
    } catch {
      toast.error("Could not upload the PDF. Please try again.");
    } finally {
      setQuotationBusy(false);
    }
  }
  async function removeQuotation() {
    if (!confirm("Remove the supplier quotation from this PO? The file is deleted.")) return;
    setQuotationBusy(true);
    try {
      const res = await setPoSupplierQuotation(order.id, null);
      if (!res.ok) { toast.error(res.error); return; }
      toast.success("Supplier quotation removed");
      router.refresh();
    } finally {
      setQuotationBusy(false);
    }
  }
  async function downloadQuotation() {
    setDownloadingQuotation(true);
    try {
      const file = await getPoSupplierQuotationUrl(order.id);
      if (!file) { toast.error("The supplier quotation could not be found"); return; }
      window.location.href = file.url; // the link downloads the file under its own name; the page stays
    } catch {
      toast.error("Could not prepare the download. Please try again.");
    } finally {
      setDownloadingQuotation(false);
    }
  }
  // a supplier discount on any line shows its column
  // ordered and accepted-so-far quantities across the lines (a line never counts more received than ordered)
  const totalOrdered = order.items.reduce((n, i) => n + (parseFloat(i.qty ?? "0") || 0), 0);
  const totalReceived = order.items.reduce((n, i) => n + Math.min(i.acceptedQty, parseFloat(i.qty ?? "0") || 0), 0);
  const hasDiscount = order.items.some((i) => discountText({ pct: i.discountPct, amt: i.discountAmt }) !== "");
  // Click-to-highlight on an item row — each row toggles independently, so
  // any number can be highlighted at once. Purely a viewing aid, kept in
  // local state only (not persisted anywhere), so it resets on every refresh.
  const [highlightedItemIds, setHighlightedItemIds] = useState<Set<string>>(new Set());
  const toggleHighlight = (id: string) =>
    setHighlightedItemIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  useEffect(() => { setStatus(order.status ?? "confirmed"); }, [order.status]);
  useEffect(() => { setPoNo(order.poNo); }, [order.poNo]);

  // window.open(apiUrl) used to navigate a new tab straight to the route —
  // on failure (e.g. opening the PDF from the centralized view while a
  // different org is active, so the PO isn't found under that org) that tab
  // just showed the raw "Not Found"/"Forbidden" text response instead of a
  // proper in-app error. Fetching it ourselves lets a failure surface as a
  // toast instead — the blank tab is opened synchronously first (so popup
  // blockers still allow it, since it happens within the click handler) and
  // is only pointed at the PDF once the fetch actually succeeds; on failure
  // it's closed instead of left showing an error page.
  async function handleDownloadPdf() {
    const newTab = window.open("", "_blank");
    setDownloadingPdf(true);
    try {
      const res = await fetch(`/api/purchase-order/${order.id}/pdf${pdfWithImages ? "?withImages=1" : ""}`);
      if (!res.ok) {
        const text = (await res.text().catch(() => "")).trim();
        throw new Error(text || `Failed to download PDF (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (newTab) newTab.location.href = url;
      else window.open(url, "_blank");
    } catch (err) {
      newTab?.close();
      toast.error(err instanceof Error ? err.message : "Failed to download PDF");
    } finally {
      setDownloadingPdf(false);
    }
  }

  const can = (p: string) => permissions.includes("*") || permissions.includes(p);
  const isOwner = permissions.includes("*");
  const snap = order.supplierSnapshot as any;

  async function handleDelete() {
    if (!confirm(`Permanently delete ${order.poNo ?? order.prNo ?? "this supplier PO"}? This removes the record entirely and can't be undone.`)) return;
    setDeleting(true);
    try {
      const res = await deletePurchaseOrder(order.id);
      if (!res.ok) {
        toast.error(res.error);
        setDeleting(false);
        return;
      }
      toast.success("Purchase order deleted");
      // back to wherever we came from — not to a page of this PO, which no longer exists
      navigateBackAfterDelete(router, backHref, window.location.pathname);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong");
      setDeleting(false);
    }
  }

  async function act(key: string, fn: () => Promise<void>, next: string, successMsg: string) {
    setActioning(key);
    try {
      await fn();
      setStatus(next);
      toast.success(successMsg);
      router.refresh();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setActioning(null);
    }
  }

  const isDraft = status === "draft";
  const isConfirmed = status === "confirmed";
  const isFulfilled = status === "fulfilled";

  // Packing list: a logistics document for the supplier's warehouse to pack
  // against and countersign — deliberately excludes pricing (unlike the PO
  // PDF/Excel itself) and adds a blank "Qty Packed" column for them to fill
  // in by hand, since that reconciliation is the whole point of the document.
  function handleDownloadPackingList() {
    const hasGroups = order.items.some((i) => i.setGroupLabel);
    const rows: (string | number)[][] = [];

    rows.push(["PACKING LIST"]);
    rows.push([]);
    rows.push(["PO No", order.poNo ?? "—", "Date", fmtDate(order.createdAt)]);
    rows.push(["Supplier", snap?.name ?? "—"]);
    if (snap?.address) rows.push(["Supplier Address", snap.address]);
    if (order.deliveryAddress) rows.push(["Ship To", order.deliveryAddress]);
    if (order.expectedDeliveryDate) rows.push(["Expected Delivery", fmtDate(order.expectedDeliveryDate)]);
    rows.push([]);

    const header = ["#"];
    if (hasGroups) header.push("Set");
    if (showSourcing) header.push("Design Brand", "Design Code", "Emboss Code");
    header.push("Code", "Description", "Ordered Qty", "UOM", "Qty Packed", "Remarks");
    rows.push(header);

    let totalQty = 0;
    for (const item of order.items) {
      const qty = Number(item.qty ?? 0);
      totalQty += qty;
      const row: (string | number)[] = [item.rowNo];
      if (hasGroups) row.push(item.setGroupLabel ?? "");
      if (showSourcing) row.push(item.designBrandName ?? "", item.designBrandCode ?? "", item.privateLabelCode ?? "");
      row.push(item.productCode ?? "", item.description ?? "", qty, item.uom ?? "", "", "");
      rows.push(row);
    }

    rows.push([]);
    const qtyColIdx = header.indexOf("Ordered Qty");
    const totalRow = new Array(header.length).fill("");
    totalRow[qtyColIdx - 1] = "Total";
    totalRow[qtyColIdx] = totalQty;
    rows.push(totalRow);
    rows.push([]);
    rows.push(["Packed By:", "", "", "Date:"]);
    rows.push(["Checked By:", "", "", "Date:"]);

    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws["!cols"] = header.map((h) => ({ wch: h === "Description" ? 40 : 16 }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Packing List");
    XLSX.writeFile(wb, `Packing List - ${order.poNo ?? order.prNo ?? order.id}.xlsx`);
  }

  // a line made from a requisition carries the requisition line's tags
  const prDetails = usePoPrDetails(order.purchaseRequisitionId, order.items.map((i) => ({ key: i.id, productCode: i.productCode, cpoNo: i.customerPoNo, prRowNo: i.prRowNo })), order.organizationId);

  // clicking a line's picture shows the line (the arrow keys go through the lines)
  const selling = useSellingPrices(order.salesOrderId, order.items.map((i) => ({ key: i.id, productCode: i.productCode, cpoNo: i.customerPoNo })), order.customerPos.map((c) => c.customerPoId), order.organizationId);
  const viewer = useItemViewer(order.items.map((i) => ({
    key: i.id, no: i.rowNo, subNo: i.prRowNo != null ? `PR #${i.prRowNo}` : null, productCode: i.productCode, qty: i.qty, uom: i.uom,
    designBrandName: i.designBrandName, designCode: i.designBrandCode, embossCode: i.privateLabelCode,
    description: i.description, cpoDescription: selling[i.id]?.cpoDescription,
    embossImageCode: i.sourcingType === "oem" ? i.privateLabelCode : null,
    imageCode: (i.sourcingType === "oem" ? i.designBrandCode?.trim() : null) || i.productCode, imageUrl: i.imageUrl,
  })), { showDesign: showSourcing });
  return (
    <div className="p-6 space-y-6">
      <PageHeader
        title={order.poNo ?? order.prNo ?? order.id}
        description={`Supplier PO${organizationName ? ` · ${organizationName}` : ""} · ${fmtDate(order.createdAt)}`}
        action={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => navigateBack(router, backHref)} className="gap-1.5">
              <ArrowLeftIcon className="w-3.5 h-3.5" /> Back
            </Button>
            {isDraft && order.canSeeCost && (editHref ? true : can("purchase-order:update")) && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => router.push(editHref ?? `/dashboard/procurement/purchase-order/${order.id}/edit`)}>
                <PencilIcon className="w-3.5 h-3.5" /> Edit
              </Button>
            )}
            {(isOwner || (isDraft && order.createdBy === currentUserId && isDraftRef(order.poNo))) && !order.approvedAt && (status === "draft" || status === "cancelled") && !deleteBlocker && (
              <Button size="sm" variant="outline" className="gap-1.5 text-destructive hover:text-destructive" disabled={deleting} onClick={handleDelete}>
                <Trash2Icon className="w-3.5 h-3.5" /> Delete
              </Button>
            )}
            {isConfirmed && !hidePricing && (
              <div className="flex items-center rounded-md border border-border overflow-hidden">
                <button
                  type="button"
                  disabled={downloadingPdf}
                  onClick={handleDownloadPdf}
                  className="flex items-center gap-1.5 px-3 h-8 text-xs font-medium hover:bg-muted transition-colors disabled:opacity-50"
                >
                  <PrinterIcon className="w-3.5 h-3.5" /> {downloadingPdf ? "Generating…" : "PDF"}
                </button>
                <div className="w-px h-5 bg-border" />
                <button
                  type="button"
                  onClick={() => setPdfWithImages((v) => !v)}
                  title={pdfWithImages ? "Images ON — click to exclude" : "Images OFF — click to include"}
                  className={cn(
                    "flex items-center gap-1 px-2 h-8 text-xs transition-colors",
                    pdfWithImages
                      ? "bg-blue-50 text-blue-600 hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-400"
                      : "text-muted-foreground hover:bg-muted",
                  )}
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>{pdfWithImages ? "with images" : "no images"}</span>
                </button>
              </div>
            )}
            {!hidePricing && (
              <Button asChild variant="outline" size="sm" className="gap-1.5">
                <a href={`/api/purchase-order/${order.id}/spreadsheet`} download>
                  <FileSpreadsheetIcon className="w-3.5 h-3.5" /> Spreadsheet
                </a>
              </Button>
            )}
            {(isConfirmed || isFulfilled) && (
              <Button variant="outline" size="sm" className="gap-1.5" onClick={handleDownloadPackingList}>
                <FileSpreadsheetIcon className="w-3.5 h-3.5" /> Packing List
              </Button>
            )}
            <StatusBadge status={status} />
            <OrderProgressBadge soId={order.salesOrderId} />
            <PendingActionBadge pendingReturnQty={order.pendingReturnQty} pendingRepairQty={order.pendingRepairQty} />
          </div>
        }
      />

      {/* PR → PO trail */}
      {order.prNo && order.poNo && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground border border-border rounded-lg px-4 py-2.5 bg-muted/20">
          <ClipboardListIcon className="w-3.5 h-3.5 shrink-0" />
          <span className="text-[10px] text-muted-foreground">Source Requisition</span>
          {order.purchaseRequisitionId ? (
            <button
              className="font-mono font-medium text-blue-600 dark:text-blue-400 hover:underline"
              onClick={() => router.push(`/dashboard/procurement/requisition/${order.purchaseRequisitionId}`)}
            >
              {order.prNo}
            </button>
          ) : (
            <span className="font-mono font-medium text-foreground">{order.prNo}</span>
          )}
          <span className="text-muted-foreground/40 mx-1">→</span>
          <TruckIcon className="w-3.5 h-3.5 shrink-0" />
          <span className="font-mono font-medium text-foreground">{order.poNo}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left — supplier + items + GR */}
        <div className="lg:col-span-2 space-y-5">
          <AmendmentHistory docType="po" docId={order.id} refreshKey={order.status} />
          <DocumentCategoriesCard kind="po" docId={order.id} />
          {/* the supplier's own quotation: downloaded, replaced or removed here (an issued PO isn't editable, its quotation can still be put right) */}
          {(order.supplierQuotationKey || canManageQuotation) && !hidePricing && (
            <section className="border border-border rounded-xl p-4">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Supplier quotation</h2>
              <div className="flex flex-wrap items-center gap-3">
                <FileTextIcon className="w-4 h-4 text-muted-foreground shrink-0" />
                {order.supplierQuotationKey ? (
                  <span className="min-w-0 flex-1 truncate text-sm" title={quotationName}>{quotationName}</span>
                ) : (
                  <span className="min-w-0 flex-1 text-sm text-muted-foreground">No quotation attached</span>
                )}
                {order.supplierQuotationKey && (
                  <Button size="sm" variant="outline" className="gap-1.5 h-7 text-xs" disabled={downloadingQuotation} onClick={downloadQuotation}>
                    <DownloadIcon className="w-3.5 h-3.5" /> {downloadingQuotation ? "Preparing…" : "Download"}
                  </Button>
                )}
                {canManageQuotation && (
                  <>
                    <Button size="sm" variant="outline" className="gap-1.5 h-7 text-xs" disabled={quotationBusy} onClick={() => quotationInput.current?.click()}>
                      <PaperclipIcon className="w-3.5 h-3.5" /> {quotationBusy ? "Uploading…" : order.supplierQuotationKey ? "Replace" : "Attach"}
                    </Button>
                    {order.supplierQuotationKey && (
                      <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground hover:text-destructive" disabled={quotationBusy} onClick={removeQuotation}>
                        Remove
                      </Button>
                    )}
                    <input ref={quotationInput} type="file" accept="application/pdf" className="hidden" onChange={attachQuotation} />
                  </>
                )}
              </div>
            </section>
          )}
          {snap && (
            <section className="border border-border rounded-xl p-4">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Supplier</h2>
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <BuildingIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                  <span className="text-sm font-medium">{snap.name}</span>
                </div>
                {snap.registrationNo && <p className="text-xs text-muted-foreground pl-5">Reg: {snap.registrationNo}</p>}
                {snap.contactPerson && <p className="text-xs text-muted-foreground pl-5">{snap.contactPerson}</p>}
                {snap.email && <p className="text-xs text-muted-foreground pl-5">{snap.email}</p>}
                {snap.contactNo && <p className="text-xs text-muted-foreground pl-5">{snap.contactNo}</p>}
                {snap.address && <p className="text-xs text-muted-foreground pl-5 whitespace-pre-wrap">{snap.address}</p>}
                <p className="text-xs pl-5 pt-1 text-muted-foreground">
                  PO date: <span className="font-medium text-foreground">{new Date(`${order.poDate ?? new Date(order.createdAt).toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" })}T00:00:00`).toLocaleDateString("en-MY", { day: "numeric", month: "short", year: "numeric" })}</span>
                  {order.poDate && order.poDate !== new Date(order.createdAt).toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" }) && <span className="ml-1.5 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-400">Backdated</span>}
                </p>
                {order.originalSupplierName && (
                  <p className="text-xs pl-5 pt-1 text-muted-foreground">
                    For supplier: <span className="font-medium text-foreground">{order.originalSupplierName}</span>
                  </p>
                )}
                {!hidePricing && order.pricingMethod && order.pricingMethod !== "manual" && (
                  <p className="text-xs pl-5 pt-1 text-muted-foreground">
                    Intercompany pricing: <span className="font-medium text-foreground">{pricingMethodLabel(order.pricingMethod, order.pricingMarginPct)}</span>
                  </p>
                )}
              </div>
            </section>
          )}

          <section className="border border-border rounded-xl p-4">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
              Items <span className="font-normal">({order.items.length})</span>
            </h2>
            {order.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">No items</p>
            ) : (
              <div className="overflow-x-auto">
                <AcceptanceLegend />
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-muted-foreground">
                      <th className="text-left pb-2 pr-3 w-6">#</th>
                      {showSourcing && (
                        <>
                          <th className="text-left pb-2 pr-3 w-28">Design Brand</th>
                          <th className="text-left pb-2 pr-3 w-24">Design Code</th>
                        </>
                      )}
                      <th className="text-left pb-2 pr-3 w-24">Code</th>
                      <th className="text-left pb-2 pr-3">Description</th>
                      <th className="text-left pb-2 pr-3 w-10">Img</th>
                      <th className="text-right pb-2 pr-3 w-12">Qty</th>
                      <th className="text-left pb-2 pr-3 w-12">UOM</th>
                      {!hidePricing && (
                        <>
                          <th className="text-left pb-2 pr-3 w-12">Ccy</th>
                          <th className="text-right pb-2 pr-3 w-24">Unit Price</th>
                          {hasDiscount && <th className="text-right pb-2 pr-3 w-20" title="The supplier's discount on the line">Discount</th>}
                          <th className="text-right pb-2 w-24">Total</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {order.items.map((item) => {
                      const ordered = parseFloat(item.qty ?? "0") || 0;
                      const pct = acceptancePct(item.acceptedQty, ordered);
                      // Only "written_off" is a genuine loss — writeOffShortfall
                      // closes out whatever was still remaining at that moment
                      // (ordered minus what had already been accepted), so
                      // there's no separately-tracked write-off quantity to
                      // read back; it's derived the same way reopening it would
                      // recompute the gap. "resolved" isn't a loss (the
                      // shortfall was settled some other way), so it's excluded.
                      const writtenOffQty = item.shortfallClosedStatus === "written_off" ? Math.max(0, ordered - item.acceptedQty) : 0;
                      // Fully written off: nothing of the line ever arrived —
                      // a total loss. Partially: some was accepted before the
                      // rest was given up on — a mixed outcome, milder shade.
                      const isFullyWrittenOff = item.shortfallClosedStatus === "written_off" && item.acceptedQty <= 0;
                      const isPartiallyWrittenOff = item.shortfallClosedStatus === "written_off" && item.acceptedQty > 0;
                      const isHighlighted = highlightedItemIds.has(item.id);
                      return (
                      <tr
                        key={item.id}
                        onClick={() => toggleHighlight(item.id)}
                        className={cn(
                          "border-b border-border/40 last:border-0 cursor-pointer transition-colors",
                          isHighlighted
                            ? "bg-blue-100! dark:bg-blue-900/40!"
                            : isFullyWrittenOff ? WRITTEN_OFF_FULL_ROW_CLASS
                              : isPartiallyWrittenOff ? WRITTEN_OFF_PARTIAL_ROW_CLASS
                              : acceptanceRowClass(pct),
                        )}
                      >
                        <td className="py-2 pr-3 align-top text-muted-foreground">
                          {item.rowNo}
                          {item.prRowNo != null && <span className="mt-0.5 block whitespace-nowrap text-[10px]" title="Line number on the requisition">PR #{item.prRowNo}</span>}
                        </td>
                        {showSourcing && (
                          <>
                            <td className="py-2 pr-3 align-top">
                              {item.designBrandName?.trim() ? (
                                <div className="flex flex-col gap-0.5">
                                  <span className="text-muted-foreground">{item.designBrandName}</span>
                                  {item.designBrandSource === "catalog" ? (
                                    <span className="inline-flex items-center gap-1 w-fit text-[10px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800">
                                      <DatabaseIcon className="w-3 h-3 shrink-0" />from catalogue
                                    </span>
                                  ) : item.designBrandSource === "user" && (
                                    <span className="inline-flex items-center gap-1 w-fit text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                                      <PencilIcon className="w-3 h-3 shrink-0" />{item.oemEditedBy ? `${item.oemEditedBy} edited SPO` : "edited SPO"}
                                    </span>
                                  )}
                                </div>
                              ) : item.sourcingType === "oem" ? (
                                <span className="text-destructive">missing</span>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="py-2 pr-3 align-top">
                              {item.designBrandCode?.trim() ? (
                                <div className="flex flex-col gap-0.5">
                                  <span className="font-mono text-muted-foreground">{item.designBrandCode}</span>
                                  <span className="inline-flex items-center gap-1 w-fit text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                                    <PencilIcon className="w-3 h-3 shrink-0" />{item.oemEditedBy ? `${item.oemEditedBy} edited SPO` : "edited SPO"}
                                  </span>
                                </div>
                              ) : item.sourcingType === "oem" ? (
                                <span className="font-sans text-destructive">missing</span>
                              ) : "—"}
                            </td>
                          </>
                        )}
                        <td className="py-2 pr-3 align-top">
                          <div className="flex flex-col gap-0.5">
                            <span className="font-mono text-muted-foreground">{item.productCode || "—"}</span>
                            <PrCodeTags details={prDetails[item.id]} />
                            {showSourcing && item.sourcingType && (
                              <span className={cn(
                                "inline-block w-fit text-[10px] px-1.5 py-0.5 rounded-md border font-medium",
                                item.sourcingType === "oem"
                                  ? "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-400 dark:border-purple-800"
                                  : "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800",
                              )}>
                                {item.sourcingType === "oem" ? "OEM" : "Trading"}
                              </span>
                            )}
                            {item.sourcingType === "oem" && (
                              item.privateLabelCode?.trim() && item.privateLabelCode !== item.productCode ? (
                                <div className="flex flex-col gap-0.5">
                                  <span className="font-mono text-[10px] text-muted-foreground">Emboss: {item.privateLabelCode}</span>
                                  {item.privateLabelSource === "catalog" ? (
                                    <span className="inline-flex items-center gap-1 w-fit text-[10px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800">
                                      <DatabaseIcon className="w-3 h-3 shrink-0" />from catalogue
                                    </span>
                                  ) : item.privateLabelSource === "auto" ? (
                                    <span className="inline-flex items-center gap-1 w-fit text-[10px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800">
                                      <LinkIcon className="w-3 h-3 shrink-0" />from Code
                                    </span>
                                  ) : item.privateLabelSource === "user" && (
                                    <span className="inline-flex items-center gap-1 w-fit text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                                      <PencilIcon className="w-3 h-3 shrink-0" />{item.oemEditedBy ? `${item.oemEditedBy} edited SPO` : "edited SPO"}
                                    </span>
                                  )}
                                </div>
                              ) : !item.privateLabelCode?.trim() ? (
                                <span className="text-[10px] text-destructive">emboss code missing</span>
                              ) : null
                            )}
                          </div>
                        </td>
                        <td className="py-2 pr-3 align-top">
                          {(item.setGroupLabel || item.customerPoNo || item.customerOrganization || item.customerName) && (
                            <div className="flex flex-wrap gap-1 mb-1">
                              {item.setGroupLabel && (
                                <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-teal-50 dark:bg-teal-900/20 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800">
                                  <TagIcon className="w-2.5 h-2.5 shrink-0" />{item.setGroupLabel}
                                </span>
                              )}
                              {item.customerPoNo && (
                                <span className="inline-flex items-center text-[10px] font-mono font-medium px-1.5 py-0.5 rounded-md border bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800">
                                  {item.customerPoNo}
                                </span>
                              )}
                              {item.customerOrganization && (
                                <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-violet-50 dark:bg-violet-900/20 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800">
                                  {item.customerOrganization}
                                </span>
                              )}
                              {item.customerName && (
                                <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">
                                  {item.customerName}
                                </span>
                              )}
                            </div>
                          )}
                          {item.description || "—"}
                          {isFullyWrittenOff && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-zinc-200 text-zinc-800 border border-zinc-400 dark:bg-zinc-700/60 dark:text-zinc-200 dark:border-zinc-600">
                              <XIcon className="w-3 h-3 shrink-0" />
                              Completely written off
                            </span>
                          )}
                          {isPartiallyWrittenOff && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-zinc-100 text-zinc-700 border border-zinc-300 dark:bg-zinc-800/60 dark:text-zinc-300 dark:border-zinc-700">
                              <XIcon className="w-3 h-3 shrink-0" />
                              Partially written off — {writtenOffQty} {item.uom || ""}
                            </span>
                          )}
                          {item.descriptionSource === "product" && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800">
                              <DatabaseIcon className="w-3 h-3 shrink-0" />from catalogue
                            </span>
                          )}
                          {item.descriptionSource === "pr" && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-green-50 text-green-700 border border-green-200 dark:bg-green-950/40 dark:text-green-400 dark:border-green-800">
                              <ClipboardListIcon className="w-3 h-3 shrink-0" />from purchase requisition
                            </span>
                          )}
                          {item.descriptionSource === "pr" && <PrDescriptionTags details={prDetails[item.id]} />}
                          {item.isAdditional && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 dark:bg-purple-950/40 dark:text-purple-400 dark:border-purple-800">
                              <PlusIcon className="w-3 h-3 shrink-0" />additional row
                            </span>
                          )}
                          {item.editedBy && item.descriptionSource !== "pr" && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                              <PencilIcon className="w-3 h-3 shrink-0" />{item.editedBy} edited SPO
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3 align-top">
                          <ItemImageThumb
                            imageUrl={item.imageUrl}
                            productCode={item.productCode}
                            lookupCode={item.sourcingType === "oem" ? item.designBrandCode?.trim() || undefined : undefined}
                            viewer={viewer.trigger(item.id)}
                          />
                          <div><PrImageTag details={prDetails[item.id]} uploaded={!!item.imageUrl} productCode={item.productCode} /></div>
                        </td>
                        <td className="py-2 pr-3 align-top text-right tabular-nums">
                          {item.qty}
                          {item.acceptedQty > 0 && (
                            <div className="text-[10px] text-muted-foreground font-normal">
                              {item.acceptedQty} accepted ({Math.round(pct)}%)
                            </div>
                          )}
                          <div className="flex justify-end text-left"><PrQtyTags details={prDetails[item.id]} /></div>
                        </td>
                        <td className="py-2 pr-3 align-top text-muted-foreground">{item.uom || "—"}</td>
                        {!hidePricing && (
                          <>
                            <td className="py-2 pr-3 align-top font-mono text-muted-foreground">{item.currency || "MYR"}</td>
                            <td className="py-2 pr-3 align-top text-right tabular-nums">
                              {Number(item.unitPrice ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}
                              <CostSource code={item.productCode} cost={item.unitPrice} currency={item.currency ?? order.currency} sources={priceSources} align="right" />
                            </td>
                            {hasDiscount && <td className="py-2 pr-3 align-top text-right tabular-nums text-muted-foreground">{discountText({ pct: item.discountPct, amt: item.discountAmt }, item.currency ?? order.currency) || "—"}</td>}
                            <td className="py-2 align-top text-right tabular-nums font-medium">{Number(item.totalPrice ?? 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}</td>
                          </>
                        )}
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {order.notes && (
            <section className="border border-border rounded-xl p-4">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Notes</h2>
              <p className="text-sm text-muted-foreground whitespace-pre-wrap">{order.notes}</p>
            </section>
          )}

          {!hidePricing && (
            <PoProfit
              items={order.items.map((i) => ({ ...i, _key: i.id }))}
              currency={order.currency}
              salesOrderId={order.salesOrderId}
              customerPoIds={order.customerPos.map((c) => c.customerPoId)}
              organizationId={order.organizationId}
              expenses={order.miscExpenses ?? []}
              lockedExpenses={order.inheritedExpenses}
              rates={order.exchangeRates ?? {}}
              supplierDiscount={{ pct: order.discountPct, amt: order.discountAmt, currency: order.currency }}
            />
          )}

          <section className="border border-border rounded-xl p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Goods Receipts</h2>
              <div className="flex items-center gap-2">
                {isConfirmed && can("packing-list:create") && order.supplierId && (
                  <Button
                    size="sm" variant="outline" className="h-7 text-xs gap-1.5"
                    onClick={() => router.push(`/dashboard/procurement/packing-list/create?supplierId=${order.supplierId}`)}
                  >
                    <ClipboardListIcon className="w-3 h-3" /> Create Packing List
                  </Button>
                )}
                {isConfirmed && can("goods-receipt:create") && (
                  <Button
                    size="sm" variant="outline" className="h-7 text-xs gap-1.5"
                    onClick={() => router.push(`/dashboard/procurement/purchase-order/${order.id}/goods-receipt/create`)}
                  >
                    <TruckIcon className="w-3 h-3" /> Record Receipt
                  </Button>
                )}
              </div>
            </div>
            {order.goodsReceipts.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {isFulfilled ? "No formal goods receipts recorded." : "No goods receipts yet."}
              </p>
            ) : (
              <div className="space-y-1.5">
                {order.goodsReceipts.map((gr) => (
                  <button
                    key={gr.id}
                    onClick={() => router.push(`/dashboard/procurement/goods-receipt/${gr.id}`)}
                    className="w-full flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted/30 transition-colors text-left"
                  >
                    <div className="flex items-center gap-2">
                      <TruckIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      <span className="font-mono text-xs font-medium">{gr.grNo}</span>
                      {gr.status === "recalled" && (
                        <span className="text-[10px] font-medium rounded px-1.5 py-0.5 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400">
                          Recalled
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-muted-foreground">{fmtDate(gr.receivedDate)}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right — actions + pricing + details */}
        <div className="space-y-5">
          {isDraft && (
            <section className="border border-amber-200 dark:border-amber-800/50 rounded-xl p-4 bg-amber-50/30 dark:bg-amber-950/10">
              <h2 className="text-xs font-semibold text-amber-700 dark:text-amber-400 uppercase tracking-wide mb-3">Draft — Recalled PO</h2>
              <div className="flex flex-col gap-2">
                {order.canSeeCost && (editHref ? true : can("purchase-order:update")) && (
                  <Button
                    size="sm" variant="outline" className="w-full gap-1.5 h-8 text-xs" disabled={!!actioning}
                    onClick={() => router.push(editHref ?? `/dashboard/procurement/purchase-order/${order.id}/edit`)}
                  >
                    <PencilIcon className="w-3.5 h-3.5" /> Edit PO
                  </Button>
                )}
                {can("purchase-order:update") && (
                  <Button
                    size="sm" variant="outline" className="w-full gap-1.5 h-8 text-xs" disabled={!!actioning}
                    onClick={() => act("submit", () => submitPurchaseOrder(order.id), "submitted", "PO submitted for approval")}
                  >
                    <SendIcon className="w-3.5 h-3.5" />
                    {actioning === "submit" ? "Submitting…" : "Submit for Approval"}
                  </Button>
                )}
                {can("purchase-order:approve") && (
                  <Button
                    size="sm" className="w-full gap-1.5 h-8 text-xs" disabled={!!actioning}
                    onClick={() => act("reconfirm", () => reconfirmPurchaseOrder(order.id), "confirmed", "Purchase order re-confirmed")}
                  >
                    <CheckIcon className="w-3.5 h-3.5" />
                    {actioning === "reconfirm" ? "Re-confirming…" : "Re-confirm PO"}
                  </Button>
                )}
              </div>
            </section>
          )}

          {isConfirmed && (
            <section className="border border-border rounded-xl p-4">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Actions</h2>
              <div className="flex flex-col gap-2">
                {can("goods-receipt:create") && (
                  <Button
                    size="sm" className="w-full gap-1.5 h-8 text-xs" disabled={!!actioning}
                    onClick={() => router.push(`/dashboard/procurement/purchase-order/${order.id}/goods-receipt/create`)}
                  >
                    <TruckIcon className="w-3.5 h-3.5" /> Record Goods Receipt
                  </Button>
                )}
                {can("purchase-order:update") && (
                  <Button
                    size="sm" variant="outline" className="w-full gap-1.5 h-8 text-xs" disabled={!!actioning}
                    onClick={() => act("fulfill", () => fulfillPurchaseOrder(order.id), "fulfilled", "Purchase order closed")}
                  >
                    <ArchiveIcon className="w-3.5 h-3.5" />
                    {actioning === "fulfill" ? "Closing…" : "Close PO (no GR)"}
                  </Button>
                )}
                {can("purchase-order:approve") && recallBlockers.length === 0 && (
                  <Button
                    size="sm" variant="outline" className="w-full gap-1.5 h-8 text-xs" disabled={!!actioning}
                    onClick={() => {
                      const reason = askRecallReason(order.poNo ?? order.prNo ?? "this PO", "Recall this PO to draft so it can be changed? It keeps its number and becomes a new revision.");
                      if (!reason) return;
                      act("recall", async () => {
                        const res = await recallPurchaseOrder(order.id, reason);
                        if (!res.ok) throw new Error(res.error);
                      }, "draft", "Purchase order recalled");
                    }}
                  >
                    <RotateCcwIcon className="w-3.5 h-3.5" />
                    {actioning === "recall" ? "Recalling…" : "Recall PO"}
                  </Button>
                )}
                {can("purchase-order:approve") && recallBlockers.length > 0 && (
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    Can&apos;t recall — active documents raised from this PO: {recallBlockers.join(", ")}.
                  </p>
                )}
                {can("purchase-order:approve") && cancelBlocker && (
                  <p className="text-[11px] text-muted-foreground leading-snug">{cancelBlocker}</p>
                )}
                {can("purchase-order:approve") && !cancelBlocker && (
                  <Button
                    size="sm" variant="outline"
                    className="w-full gap-1.5 h-8 text-xs text-destructive hover:text-destructive border-destructive/30"
                    disabled={!!actioning}
                    onClick={() => {
                      if (!confirm(`Cancel ${order.poNo ?? order.prNo ?? "this PO"}? If it was issued to one of your other companies, the sales order they got from it is cancelled too.`)) return;
                      act("cancel", async () => {
                        const res = await cancelPurchaseOrder(order.id);
                        if (!res.ok) throw new Error(res.error);
                      }, "cancelled", "Purchase order cancelled");
                    }}
                  >
                    <XIcon className="w-3.5 h-3.5" />
                    {actioning === "cancel" ? "Cancelling…" : "Cancel PO"}
                  </Button>
                )}
              </div>
            </section>
          )}

          {!hidePricing && (
            <section className="border border-border rounded-xl p-4">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Pricing</h2>
              <div className="space-y-1.5 text-sm">
                {discountText({ pct: order.discountPct, amt: order.discountAmt }) !== "" && (
                  <>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Items total</span>
                      <span className="tabular-nums">{fmt(String(order.items.reduce((s, i) => s + (parseFloat(i.totalPrice ?? "0") || 0), 0)), order.currency)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Supplier discount ({discountText({ pct: order.discountPct, amt: order.discountAmt }, order.currency)})</span>
                      <span className="tabular-nums">−{fmt(String(order.items.reduce((s, i) => s + (parseFloat(i.totalPrice ?? "0") || 0), 0) - parseFloat(order.subtotal ?? "0")), order.currency)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="tabular-nums">{fmt(order.subtotal, order.currency)}</span>
                </div>
                {parseFloat(order.sstPct ?? "0") > 0 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">SST ({order.sstPct}%)</span>
                    <span className="tabular-nums">{fmt(order.sst, order.currency)}</span>
                  </div>
                )}
                <div className="flex justify-between font-semibold border-t border-border pt-2 mt-2">
                  <span>Grand Total</span>
                  <span className="tabular-nums">{fmt(order.grandTotal, order.currency)}</span>
                </div>
              </div>
            </section>
          )}

          <section className="border border-border rounded-xl p-4 space-y-2.5">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Details</h2>

            {poNo && (
              <div className="flex items-start gap-2">
                <TruckIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">PO Number</p>
                  <PoNumberField poId={order.id} poNo={poNo} isOwner={canEditPoNumber ?? isOwner} onUpdated={(next) => { setPoNo(next); router.refresh(); }} />
                </div>
              </div>
            )}
            {order.prNo && (
              <div className="flex items-start gap-2">
                <ClipboardListIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">Source Requisition</p>
                  {order.purchaseRequisitionId ? (
                    <button
                      className="text-xs font-mono text-blue-600 dark:text-blue-400 hover:underline"
                      onClick={() => router.push(`/dashboard/procurement/requisition/${order.purchaseRequisitionId}`)}
                    >
                      {order.prNo}
                    </button>
                  ) : (
                    <p className="text-xs font-mono">{order.prNo}</p>
                  )}
                </div>
              </div>
            )}
            <div className="flex items-start gap-2">
              <PackageIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
              <div>
                <p className="text-[10px] text-muted-foreground">Items</p>
                <p className="text-xs">{order.items.length} line{order.items.length !== 1 ? "s" : ""} · {totalOrdered.toLocaleString("en-MY", { maximumFractionDigits: 2 })} ordered</p>
              </div>
            </div>
            {["submitted", "confirmed", "fulfilled"].includes(order.status) && totalOrdered > 0 && (
              <div className="flex items-start gap-2">
                <TruckIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-[10px] text-muted-foreground">Received</p>
                  <ReceivedBadge status={order.status} pct={Math.round((totalReceived / totalOrdered) * 100)} />
                  <p className="text-xs tabular-nums">
                    {totalReceived.toLocaleString("en-MY", { maximumFractionDigits: 2 })} of {totalOrdered.toLocaleString("en-MY", { maximumFractionDigits: 2 })}
                    {totalOrdered - totalReceived > 0 && <span className="text-muted-foreground"> · {(totalOrdered - totalReceived).toLocaleString("en-MY", { maximumFractionDigits: 2 })} outstanding</span>}
                  </p>
                </div>
              </div>
            )}
            {order.packingLists.length > 0 && (
              <div className="flex items-start gap-2">
                <PackageIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">Packing lists</p>
                  <div className="flex flex-wrap gap-1 mt-0.5">
                    <PackingListBadges lists={order.packingLists} basePath={organizationName ? "/dashboard/procurement/packing-list/centralized" : "/dashboard/procurement/packing-list"} />
                  </div>
                </div>
              </div>
            )}
            {order.deliveryAddress && (
              <div className="flex items-start gap-2">
                <BuildingIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-[10px] text-muted-foreground">Ship to</p>
                  <p className="text-xs whitespace-pre-wrap">{order.deliveryAddress}</p>
                </div>
              </div>
            )}
            {order.salesOrderNo && (
              <div className="flex items-start gap-2">
                <LinkIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">Linked SO</p>
                  <button
                    className="text-xs font-mono text-blue-600 dark:text-blue-400 hover:underline"
                    onClick={() => router.push(`/dashboard/sales/order/${order.salesOrderId}`)}
                  >
                    {order.salesOrderNo}
                  </button>
                </div>
              </div>
            )}
            {order.intercompany && (
              <div className="flex items-start gap-2">
                <BuildingIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-[10px] text-muted-foreground">Intercompany</p>
                  <p className="text-xs">
                    <span className="font-medium">{order.intercompany.issuedBy}</span>
                    <span className="text-muted-foreground"> → </span>
                    <span className="font-medium">{order.intercompany.suppliedBy}</span>
                  </p>
                  {order.intercompany.customers.length > 0 && (
                    <ul className="mt-1 space-y-1">
                      {order.intercompany.customers.map((c, i) => (
                        <li key={i} className="text-xs">
                          <span className="text-muted-foreground">Customer: </span>
                          <span className="font-medium">{c.name ?? "—"}</span>
                          {c.organization && <span className="text-muted-foreground"> · {c.organization}</span>}
                          {c.customerPoNos.length > 0 && <span className="ml-1 font-mono text-[11px] text-muted-foreground">({c.customerPoNos.join(", ")})</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
            {order.customerPos.length > 0 && (
              <div className="flex items-start gap-2">
                <PackageIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">Customer POs</p>
                  <div className="flex flex-wrap gap-1 mt-0.5">
                    {order.customerPos.map((cpo) => (
                      <span key={cpo.id} className="text-xs font-mono bg-muted/50 rounded px-1.5 py-0.5">{cpo.customerPoNo}</span>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {order.expectedDeliveryDate && (
              <div className="flex items-start gap-2">
                <CalendarIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">Expected Delivery</p>
                  <p className="text-xs">{fmtDate(order.expectedDeliveryDate)}</p>
                </div>
              </div>
            )}

            <div className="border-t border-border/50 pt-2.5 space-y-2">
              <div className="flex items-start gap-2">
                <CalendarIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">Created</p>
                  <p className="text-xs">{fmtDate(order.createdAt)}</p>
                </div>
              </div>
              {order.createdByName && (
                <div className="flex items-start gap-2">
                  <BuildingIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                  <div>
                    <p className="text-[10px] text-muted-foreground">Prepared by</p>
                    <p className="text-xs">{order.createdByName}</p>
                  </div>
                </div>
              )}
              {order.approvedAt && (
                <div className="flex items-start gap-2">
                  <CheckIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                  <div>
                    <p className="text-[10px] text-muted-foreground">Approved</p>
                    <p className="text-xs">{fmtDate(order.approvedAt)}{order.approvedByName && ` · ${order.approvedByName}`}</p>
                  </div>
                </div>
              )}
              {order.updatedAt && new Date(order.updatedAt).getTime() - new Date(order.createdAt).getTime() > 60_000 && (
                <div className="flex items-start gap-2">
                  <CalendarIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                  <div>
                    <p className="text-[10px] text-muted-foreground">Last updated</p>
                    <p className="text-xs">{fmtDate(order.updatedAt)}</p>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
      {viewer.dialog}
    </div>
  );
}
