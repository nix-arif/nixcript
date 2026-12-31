"use client";

import { reloadIfFailed } from "@/hooks/reload-failed-image";
import { navigateBack } from "@/hooks/use-back";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { recallPackingListInspection } from "@/server/goods-receipt";
import { cancelPackingList, deletePackingList, getInspectionLineStates, type InspectionLineState, type PackingListWithItems } from "@/server/packing-list";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  ArrowLeftIcon, BuildingIcon, CalendarIcon, ClipboardCheckIcon,
  XIcon, TruckIcon, LinkIcon, DatabaseIcon, PencilIcon, ClipboardListIcon, PlusIcon, TagIcon, Trash2Icon,
  AlertTriangleIcon, CheckIcon, UserIcon, FileWarningIcon, ShieldCheckIcon, ShieldXIcon, ShieldQuestionIcon,
  ChevronDownIcon, FileTextIcon, FileSpreadsheetIcon, DownloadIcon, RotateCcwIcon, LoaderIcon, PrinterIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { LotNumbersExcelButton } from "@/components/lot-numbers-excel-button";
import { PoBadge } from "@/components/po-badge";
import { comparePoNo } from "@/lib/po-sort";
import { LineIssueChips } from "@/components/line-issue-chips";
import { ReplacementChips } from "@/components/replacement-chips";
import { ReceiptHistoryChips, PoLineLedger } from "@/components/receipt-history-chips";
import { RequestAmendButton, AmendmentPanel, type AmendApproval } from "./amend-line";
import { AmendmentLog } from "./amendment-log";
import { RequestRevisionButton, RevisionPanel } from "./revision-panel";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { getProductImageCandidates } from "@/helper/product-image";
import { InspectionMediaStrip as PhotoThumbnails } from "@/components/inspection-media";

const PO_COLORS = [
  { bg: "bg-blue-50/50 dark:bg-blue-950/15", header: "bg-blue-100/70 dark:bg-blue-900/30", border: "border-blue-200 dark:border-blue-800/50", stripe: "bg-blue-100/60 dark:bg-blue-900/25" },
  { bg: "bg-green-50/50 dark:bg-green-950/15", header: "bg-green-100/70 dark:bg-green-900/30", border: "border-green-200 dark:border-green-800/50", stripe: "bg-green-100/60 dark:bg-green-900/25" },
  { bg: "bg-amber-50/50 dark:bg-amber-950/15", header: "bg-amber-100/70 dark:bg-amber-900/30", border: "border-amber-200 dark:border-amber-800/50", stripe: "bg-amber-100/60 dark:bg-amber-900/25" },
  { bg: "bg-purple-50/50 dark:bg-purple-950/15", header: "bg-purple-100/70 dark:bg-purple-900/30", border: "border-purple-200 dark:border-purple-800/50", stripe: "bg-purple-100/60 dark:bg-purple-900/25" },
  { bg: "bg-pink-50/50 dark:bg-pink-950/15", header: "bg-pink-100/70 dark:bg-pink-900/30", border: "border-pink-200 dark:border-pink-800/50", stripe: "bg-pink-100/60 dark:bg-pink-900/25" },
  { bg: "bg-teal-50/50 dark:bg-teal-950/15", header: "bg-teal-100/70 dark:bg-teal-900/30", border: "border-teal-200 dark:border-teal-800/50", stripe: "bg-teal-100/60 dark:bg-teal-900/25" },
] as const;

// Matches the inspect form's own polling cadence — this view piggybacks on
// the exact same live-state endpoint, so keeping them in sync means an
// inspector's edit shows up here roughly as fast as it does on their own screen.
const POLL_INTERVAL_MS = 5000;

// Catalogue images can be filed under either code (see getDesignCodeImageUploadUrl
// in server/products.ts) — an OEM line's design code is often known before any
// matching catalogue product row (and its own product-code image) exists, so
// design code is tried first, falling back to product code, with a genuine
// uploaded packing-list photo always taking priority over either guess.
function ItemImageThumb({ imageUrl, productCode, designBrandCode }: { imageUrl: string | null; productCode?: string | null; designBrandCode?: string | null }) {
  const [open, setOpen] = useState(false);
  const [idx, setIdx] = useState(0);

  const candidates = [
    imageUrl,
    ...getProductImageCandidates(designBrandCode),
    ...getProductImageCandidates(productCode),
  ].filter(Boolean) as string[];
  const src = candidates[idx];

  if (!src) return <span className="text-muted-foreground">—</span>;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="block w-9 h-9 rounded border border-border overflow-hidden hover:opacity-80 transition-opacity shrink-0"
        title="View image"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={reloadIfFailed} src={src} className="w-full h-full object-cover" alt="" onError={() => setIdx((i) => i + 1)} />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg p-0 overflow-hidden gap-0" showCloseButton={false}>
          <DialogTitle className="sr-only">{productCode ?? "Image"}</DialogTitle>
          <div className="relative bg-muted/30">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              className="w-full object-contain max-h-[65vh]"
              alt={productCode ?? ""}
              onError={() => { setIdx((i) => i + 1); setOpen(false); }}
            />
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="absolute top-2 right-2 w-7 h-7 flex items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/70 transition-colors"
            >
              <XIcon className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="px-4 py-3 border-t">
            <p className="text-xs text-muted-foreground font-mono truncate">{productCode ?? ""}</p>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" }) : "—";

// Full date + time, unlike fmtDate — this is a permanent record viewed long
// after the fact, so a bare time (as the inspect form shows while it's live)
// would be ambiguous about which day it happened.
const fmtDateTime = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString("en-MY", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

const STATUS: Record<string, { label: string; className: string }> = {
  pending:   { label: "Pending Inspection", className: "bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400" },
  completed: { label: "Completed",          className: "bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400" },
  cancelled: { label: "Cancelled",          className: "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400" },
};

interface Props {
  packingList: PackingListWithItems;
  permissions: string[];
  businessType?: string;
  backHref?: string;
  // Shown alongside the packing list when viewed from the centralized
  // (cross-org) list, so it's clear which org this record actually belongs to.
  organizationName?: string;
  // Overrides where "Start Inspection" goes — the centralized detail page
  // points this at its own cross-org inspect route instead of the plain one.
  inspectHref?: string;
  // Whether the viewer may approve packing-list changes, and the org's
  // self-approval setting — for the Approve / Reject on change requests
  approval?: AmendApproval;
  // May the viewer ask for changes to completed lines (own org: packing-list:amend;
  // a sibling org's packing list: packing-list:amend:centralized) — worked out server-side
  canRequestChange?: boolean;
}

export function PackingListDetailClient({
  packingList: pl, permissions, businessType = "trading",
  backHref = "/dashboard/procurement/packing-list",
  organizationName,
  inspectHref,
  approval,
  canRequestChange = false,
}: Props) {
  const router = useRouter();
  const [cancelling, setCancelling] = useState(false);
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
  const [deleting, setDeleting] = useState(false);
  const [downloadingReport, setDownloadingReport] = useState<"pdf" | "xlsx" | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [recallOpen, setRecallOpen] = useState(false);
  const [recallDeleteGrs, setRecallDeleteGrs] = useState(true);
  const [recalling, setRecalling] = useState(false);
  const can = (p: string) => permissions.includes("*") || permissions.includes(p);
  const isOwner = permissions.includes("*");
  const showSourcing = businessType !== "trading";
  const status = STATUS[pl.status] ?? { label: pl.status, className: "bg-muted text-muted-foreground" };
  const snap = pl.supplierSnapshot as { name?: string; address?: string; contactPerson?: string; contactNo?: string; email?: string } | null;
  const isPending = pl.status === "pending";
  // getInspectionLineStates requires packing-list:inspect on this PL's own
  // org — only someone who could plausibly be the one inspecting (or
  // approving) it live is worth polling for; a pure read-only viewer can't
  // call it anyway, and while still pending there's nothing finalized yet to
  // show them regardless.
  const isInspector = can("packing-list:inspect");
  const showInspectionResults = !isPending || isInspector;

  // Live per-item inspection state — polled while inspection is in progress
  // so someone viewing this detail page sees an inspector's line-by-line
  // qty/approval/photo updates without needing to reload, the same way the
  // inspect form itself shows other inspectors' progress live.
  const [liveStates, setLiveStates] = useState<Record<string, InspectionLineState>>({});
  useEffect(() => {
    if (!isPending || !isInspector) return;
    let cancelled = false;
    async function poll() {
      try {
        const states = await getInspectionLineStates(pl.id);
        if (cancelled) return;
        setLiveStates(Object.fromEntries(states.map((s) => [s.packingListItemId, s])));
      } catch {
        // Silent — a missed poll just means we retry on the next tick.
      }
    }
    poll();
    const interval = setInterval(poll, POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(interval); };
  }, [pl.id, isPending, isInspector]);

  const items = pl.items.map((item) => {
    const live = liveStates[item.id];
    if (!live) return item;
    return {
      ...item,
      draftQtyReceived: live.draftQtyReceived,
      draftQtyReturn: live.draftQtyReturn,
      draftQtyRepair: live.draftQtyRepair,
      draftReturnNotes: live.draftReturnNotes,
      draftRepairNotes: live.draftRepairNotes,
      draftAcceptNotes: live.draftAcceptNotes,
      draftInspectedByName: live.inspectedByName,
      draftInspectedAt: live.inspectedAt,
      draftApprovalStatus: live.approvalStatus,
      draftApprovedByName: live.approvedByName,
      draftApprovedAt: live.approvedAt,
      photos: live.photos,
    };
  });
  // Lines taken off the packing list by an approved removal don't count anywhere
  // An approved change after inspection that touched received / return /
  // repair — reported as a CORRECTION on the one discrepancy report.
  const hasChangesAfterInspection = !isPending && items.some((item) => (item.amendments ?? []).some((a) =>
    a.status === "approved" && a.kind === "amend"
    && (a.oldQtyReceived !== a.newQtyReceived || a.oldQtyReturn !== a.newQtyReturn || a.oldQtyRepair !== a.newQtyRepair)));
  const hasDiscrepancies = items.some((item) => {
    if (item.removedAt) return false;
    const expected = parseFloat(item.qtyExpected) || 0;
    const received = parseFloat(item.draftQtyReceived ?? item.qtyExpected) || 0;
    const returned = parseFloat(item.draftQtyReturn ?? "0") || 0;
    const repaired = parseFloat(item.draftQtyRepair ?? "0") || 0;
    return received < expected || returned > 0 || repaired > 0;
  });

  const byPo = items.reduce<Record<string, typeof items>>((acc, item) => {
    (acc[item.purchaseOrderId] ??= []).push(item);
    return acc;
  }, {});
  // Lines received short of what was expected (only meaningful once inspected),
  // in on-screen order — emphasised so a shortage can't be missed
  const [flashId, setFlashId] = useState<string | null>(null);
  const shortItems = showInspectionResults
    ? Object.values(byPo).flat().flatMap((item) => {
        if (item.removedAt) return [];
        const shortBy = Math.max(0, (parseFloat(item.qtyExpected) || 0) - (parseFloat(item.draftQtyReceived ?? item.qtyExpected) || 0));
        return shortBy > 0 ? [{ id: item.id, label: item.productCode || item.description || "item", shortBy, uom: item.uom || "" }] : [];
      })
    : [];
  function scrollToItem(id: string) {
    document.getElementById(`pl-item-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    setFlashId(id);
    setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 1600);
  }

  const poLabel = (poId: string) => {
    const po = pl.purchaseOrders.find((p) => p.id === poId);
    return po?.poNo ?? po?.prNo ?? poId;
  };

  async function handleCancel() {
    if (!confirm("Cancel this packing list? This can't be undone.")) return;
    setCancelling(true);
    try {
      await cancelPackingList(pl.id);
      toast.success("Packing list cancelled");
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setCancelling(false);
    }
  }

  // Owner-only, own org: undo the whole completed inspection in one go
  // (recall every goods receipt of this packing list, reopen it for
  // correction, optionally delete the recalled receipts).
  const activeGrs = pl.goodsReceipts.filter((g) => g.status !== "recalled");
  const canRecallInspection = isOwner && !organizationName && pl.status === "completed" && activeGrs.length > 0;
  // Correct one line of a completed inspection without recalling all of it
  const canAmend = canRequestChange && pl.status === "completed" && activeGrs.length > 0;
  // An add/remove-lines request on the open packing list still waiting for an approver
  const pendingRevision = (pl.revisions ?? []).find((r) => r.status === "pending");
  const pendingRemoval = new Set(pendingRevision?.removeItemIds ?? []);

  async function handleRecallInspection() {
    setRecalling(true);
    try {
      const r = await recallPackingListInspection(pl.id, { deleteReceipts: recallDeleteGrs });
      toast.success(
        `Inspection recalled — ${r.recalled} goods receipt${r.recalled !== 1 ? "s" : ""} recalled${r.deleted ? ` and ${r.deleted} deleted` : ""}. The packing list is open for correction.`,
      );
      setRecallOpen(false);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't recall the inspection");
    } finally {
      setRecalling(false);
    }
  }

  async function handleDelete() {
    if (!confirm(`Permanently delete ${pl.packingListNo}? This removes the record entirely and can't be undone.`)) return;
    setDeleting(true);
    try {
      // on success the server redirects to the list, so there is nothing to do after the call
      const res = await deletePackingList(pl.id, backHref);
      if (res && "error" in res) {
        toast.error(res.error);
        setDeleting(false);
        return;
      }
      toast.success("Packing list deleted");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong");
      setDeleting(false);
    }
  }

  // A plain <a href download> can't tell the difference between a real file
  // and an error response — when the server rejects the request (still
  // pending, no discrepancies, no permission), the browser just tries to
  // save that error text as a file, which is what showed up as a broken
  // "discrepancy-report.txt" download with no explanation. Fetching first
  // and only triggering a save on a real 200 (matching the pattern already
  // used in app/dashboard/products/picture-ref) surfaces the actual reason
  // as a toast instead.
  async function handleDownloadReport(format: "pdf" | "xlsx") {
    setDownloadingReport(format);
    try {
      const qs = new URLSearchParams();
      if (format === "xlsx") qs.set("format", "xlsx");
      const url = `/api/packing-list/${pl.id}/discrepancy-report${qs.size ? `?${qs}` : ""}`;
      const res = await fetch(url);
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || `Couldn't generate the report (HTTP ${res.status})`);
      }
      const disposition = res.headers.get("content-disposition") ?? "";
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `discrepancy_report.${format}`;
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(objectUrl);
      toast.success("Report downloaded");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't download the report");
    } finally {
      setDownloadingReport(null);
    }
  }

  // The packing list itself, with each item's picture — same fetch-then-save
  // pattern as the report, so an error shows as a toast, not a broken file.
  async function handleDownloadPdf() {
    setDownloadingPdf(true);
    try {
      const res = await fetch(`/api/packing-list/${pl.id}/pdf`);
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || `Couldn't generate the PDF (HTTP ${res.status})`);
      }
      const disposition = res.headers.get("content-disposition") ?? "";
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `${pl.packingListNo}.pdf`;
      const objectUrl = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(objectUrl);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't download the PDF");
    } finally {
      setDownloadingPdf(false);
    }
  }

  return (
    <div className="p-4 sm:p-6 space-y-6">
      <PageHeader
        title={pl.packingListNo}
        description={`Packing List${organizationName ? ` · ${organizationName}` : ""} · ${fmtDate(pl.createdAt)}`}
        action={
          <div className="flex items-center gap-2 flex-wrap justify-end">
            <Button variant="outline" size="sm" onClick={() => navigateBack(router, backHref)} className="gap-1.5">
              <ArrowLeftIcon className="w-3.5 h-3.5" /> Back
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5" disabled={downloadingPdf} onClick={handleDownloadPdf}>
              <DownloadIcon className="w-3.5 h-3.5" /> {downloadingPdf ? "Generating…" : "Download PDF"}
            </Button>
            {pl.status === "completed" && (
              <LotNumbersExcelButton packingListId={pl.id} fileName={`${pl.packingListNo.replace(/[\\/:*?"<>|]/g, "-")} lot numbers`} />
            )}
            {can("label:read") && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => router.push(`/dashboard/procurement/packing-list/${pl.id}/labels`)}>
                <PrinterIcon className="w-3.5 h-3.5" /> Labels
              </Button>
            )}
            {isPending && can("packing-list:inspect") && (
              <Button size="sm" className="gap-1.5" onClick={() => router.push(inspectHref ?? `/dashboard/procurement/packing-list/${pl.id}/inspect`)}>
                <ClipboardCheckIcon className="w-3.5 h-3.5" /> Start Inspection
              </Button>
            )}
            {canRecallInspection && (
              <Button size="sm" variant="outline" className="gap-1.5 text-destructive hover:text-destructive" onClick={() => setRecallOpen(true)}>
                <RotateCcwIcon className="w-3.5 h-3.5" /> Recall inspection
              </Button>
            )}
            {isPending && canRequestChange && !pendingRevision && (
              <RequestRevisionButton pl={pl} poLabel={poLabel} />
            )}
            {isPending && can("packing-list:create") && (
              <Button size="sm" variant="outline" className="gap-1.5 text-destructive hover:text-destructive" disabled={cancelling} onClick={handleCancel}>
                <XIcon className="w-3.5 h-3.5" /> Cancel
              </Button>
            )}
            {showInspectionResults && (hasDiscrepancies || hasChangesAfterInspection) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" className="gap-1.5">
                    <FileWarningIcon className="w-3.5 h-3.5" /> {isPending ? "Interim Report" : "Download Report"}
                    <ChevronDownIcon className="w-3 h-3 opacity-60" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {isPending && (
                    <p className="px-2 py-1.5 text-[11px] text-amber-700 dark:text-amber-400 max-w-60">
                      Inspection is still in progress. The report marks each line as done or in progress, and figures may still change.
                    </p>
                  )}
                  <DropdownMenuItem
                    disabled={downloadingReport !== null}
                    onClick={() => handleDownloadReport("pdf")}
                    className="flex items-center gap-2 cursor-pointer"
                  >
                    <FileTextIcon className="w-3.5 h-3.5 shrink-0" />
                    {downloadingReport === "pdf" ? "Generating…" : "Download as PDF"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={downloadingReport !== null}
                    onClick={() => handleDownloadReport("xlsx")}
                    className="flex items-center gap-2 cursor-pointer"
                  >
                    <FileSpreadsheetIcon className="w-3.5 h-3.5 shrink-0" />
                    {downloadingReport === "xlsx" ? "Generating…" : "Download as Spreadsheet"}
                  </DropdownMenuItem>
                  {hasChangesAfterInspection && (
                    <p className="px-2 pt-2 pb-1 text-[11px] text-violet-700 dark:text-violet-400 max-w-64">
                      Includes the corrections made after inspection, marked CORRECTION, with their new evidence.
                    </p>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {isOwner && pl.status !== "completed" && (
              <Button size="sm" variant="outline" className="gap-1.5 text-destructive hover:text-destructive" disabled={deleting} onClick={handleDelete}>
                <Trash2Icon className="w-3.5 h-3.5" /> Delete
              </Button>
            )}
            <span className={cn("text-[11px] font-medium rounded px-2 py-0.5", status.className)}>{status.label}</span>
          </div>
        }
      />

      <RevisionPanel revisions={pl.revisions ?? []} approval={approval} />

      <section className="border border-border rounded-xl p-4">
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
          Expected Items <span className="font-normal">({pl.items.length})</span>
        </h2>
        {shortItems.length > 0 && (
          <div className="border-2 border-red-400 dark:border-red-700 bg-red-50 dark:bg-red-950/30 rounded-lg px-4 py-3 space-y-2 mb-4">
            <span className="flex items-center gap-2 text-sm font-semibold text-red-700 dark:text-red-400">
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
              {shortItems.length} item{shortItems.length !== 1 ? "s" : ""} received short of what was expected
            </span>
            <div className="flex flex-wrap gap-1.5">
              {shortItems.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  onClick={() => scrollToItem(x.id)}
                  className="inline-flex items-center gap-1.5 text-[11px] px-2 py-1 rounded-md bg-white dark:bg-background border border-red-300 dark:border-red-800 hover:bg-red-100 dark:hover:bg-red-950/50 transition-colors"
                >
                  <span className="font-mono font-medium truncate max-w-48">{x.label}</span>
                  <span className="font-bold text-red-600 dark:text-red-400 tabular-nums">short {x.shortBy} {x.uom}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {pl.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No items</p>
        ) : (
          <div className="space-y-4">
            {Object.entries(byPo).sort(([a], [b]) => comparePoNo(poLabel(a), poLabel(b))).map(([poId, items], poIndex) => {
              const color = PO_COLORS[poIndex % PO_COLORS.length];
              return (
              <div key={poId} className={cn("border rounded-lg overflow-hidden", color.border, color.bg)}>
                <button
                  className={cn("w-full text-left px-3 py-1.5 text-[11px] font-mono font-medium text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1", color.header)}
                  onClick={() => router.push(`/dashboard/procurement/purchase-order/${poId}`)}
                >
                  {poLabel(poId)} <LinkIcon className="w-2.5 h-2.5 shrink-0" />
                </button>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-t border-border/40 text-muted-foreground">
                        <th className="text-right py-1.5 pl-3 pr-2 font-medium w-8">#</th>
                        {showSourcing && (
                          <>
                            <th className="text-left py-1.5 pr-3 font-medium w-28">Design Brand</th>
                            <th className="text-left py-1.5 pr-3 font-medium w-24">Design Code</th>
                          </>
                        )}
                        <th className="text-left py-1.5 pr-3 font-medium w-24">Emboss Code</th>
                        <th className="text-left py-1.5 pr-3 font-medium">Description</th>
                        <th className="text-left py-1.5 pr-3 font-medium w-10">Img</th>
                        <th className="text-left py-1.5 pr-3 font-medium w-60">Quantities</th>
                        <th className="text-left py-1.5 pr-3 font-medium w-12">UOM</th>
                        {showInspectionResults && (
                          <th className="text-left py-1.5 pr-3 font-medium w-56 border-l border-border/60 pl-3">Inspection &amp; Approval</th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, itemIndex) => {
                        const received = item.draftQtyReceived ?? item.qtyExpected;
                        const ret = parseFloat(item.draftQtyReturn ?? "0") || 0;
                        const repair = parseFloat(item.draftQtyRepair ?? "0") || 0;
                        const accepted = Math.max(0, (parseFloat(received) || 0) - ret);
                        const removed = !!item.removedAt;
                        // a removed line raises no short / return / repair flags
                        const showIssues = showInspectionResults && !removed;
                        const shortBy = showIssues ? Math.max(0, (parseFloat(item.qtyExpected) || 0) - (parseFloat(received) || 0)) : 0;
                        const retShown = showIssues ? ret : 0;
                        const repairShown = showIssues ? repair : 0;
                        const pendingChange = item.amendments?.some((a) => a.status === "pending") ?? false;
                        return (
                        <tr
                          key={item.id}
                          id={`pl-item-${item.id}`}
                          onClick={() => toggleHighlight(item.id)}
                          className={cn(
                            "border-t border-border/40 align-top cursor-pointer transition-colors duration-300",
                            itemIndex % 2 === 1 && color.stripe,
                            (shortBy > 0 || retShown > 0) && "bg-red-100/80 dark:bg-red-950/35 border-l-[6px] border-l-red-600",
                            !(shortBy > 0 || retShown > 0) && repairShown > 0 && "bg-orange-100/80 dark:bg-orange-950/35 border-l-[6px] border-l-orange-500",
                            highlightedItemIds.has(item.id) && "bg-blue-100! dark:bg-blue-900/40!",
                            flashId === item.id && "border-l-blue-500",
                            removed && "opacity-60 bg-muted/40! border-l-0!",
                          )}
                        >
                          <td className="py-2 pl-3 pr-2 text-right text-muted-foreground/70 tabular-nums align-top">{item.poLineNo ?? itemIndex + 1}</td>
                          {showSourcing && (
                            <>
                              <td className="py-2 pl-3 pr-3 align-top">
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
                                ) : "—"}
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
                              {item.lotNo ? (
                                <span
                                  className="inline-flex w-fit items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                                  title="Lot number of this line's accepted units. Each piece's sticker adds -001, -002 … after it."
                                >
                                  <span className="font-sans font-semibold">Lot</span> {item.lotNo}
                                </span>
                              ) : pl.status === "completed" && !item.removedAt ? (
                                // only lines with accepted units get a lot (it goes on the stock's sticker)
                                <span className="text-[10px] italic text-muted-foreground" title="A lot is given only to accepted units — nothing on this line was accepted (not received, or all rejected).">
                                  No lot · nothing accepted
                                </span>
                              ) : null}
                              {showSourcing && item.sourcingType === "oem" && (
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
                            {shortBy > 0 && (
                              <span className="inline-flex items-center gap-1 mb-1.5 text-[11px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-md bg-red-600 text-white">
                                <AlertTriangleIcon className="w-3 h-3 shrink-0" /> Short {shortBy} {item.uom || ""}
                              </span>
                            )}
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
                            <div className="mb-1 flex flex-wrap items-center gap-1"><PoBadge label={poLabel(poId)} color={color} /><LineIssueChips short={shortBy} ret={retShown} repair={repairShown} /></div>
                            {removed && (
                              <span className="inline-flex mb-1 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-md bg-muted-foreground text-background" title={item.removedReason ?? undefined}>
                                Removed from this packing list{item.removedReason ? ` — ${item.removedReason}` : ""}
                              </span>
                            )}
                            {!removed && pendingRemoval.has(item.id) && (
                              <span className="inline-flex mb-1 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-md bg-amber-500 text-white">
                                Removal awaiting approval
                              </span>
                            )}
                            <ReplacementChips replacements={item.replacements ?? []} />
                            <ReceiptHistoryChips
                              history={item.history}
                              thisQty={accepted}
                              received={showInspectionResults ? parseFloat(received) || 0 : undefined}
                              expected={showInspectionResults ? parseFloat(item.qtyExpected) || 0 : undefined}
                              uom={item.uom}
                            />
                            {item.description || "—"}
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
                            {item.isAdditional && (
                              <span className="flex items-center gap-1 w-fit mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 dark:bg-purple-950/40 dark:text-purple-400 dark:border-purple-800">
                                <PlusIcon className="w-3 h-3 shrink-0" />additional row
                              </span>
                            )}
                            {item.editedBy && (
                              <span className="flex items-center gap-1 w-fit mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                                <PencilIcon className="w-3 h-3 shrink-0" />{item.editedBy} edited SPO
                              </span>
                            )}

                            {showInspectionResults && ret > 0 && (
                              <div className="mt-1.5 flex flex-col gap-1 border border-red-200 dark:border-red-800 bg-red-50/50 dark:bg-red-950/20 rounded-md p-2">
                                <div className="flex items-center gap-1 text-[10px] text-red-700 dark:text-red-400 font-medium">
                                  <AlertTriangleIcon className="w-3 h-3 shrink-0" /> {ret} {item.uom || ""} returned to supplier
                                </div>
                                {item.draftReturnNotes && <p className="text-[10px] text-muted-foreground">{item.draftReturnNotes}</p>}
                                <PhotoThumbnails photos={item.photos.filter((p) => p.category === "return")} />
                              </div>
                            )}
                            {showInspectionResults && repair > 0 && (
                              <div className="mt-1.5 flex flex-col gap-1 border border-orange-200 dark:border-orange-800 bg-orange-50/50 dark:bg-orange-950/20 rounded-md p-2">
                                <div className="flex items-center gap-1 text-[10px] text-orange-700 dark:text-orange-400 font-medium">
                                  <AlertTriangleIcon className="w-3 h-3 shrink-0" /> {repair} {item.uom || ""} in-house repair
                                </div>
                                {item.draftRepairNotes && <p className="text-[10px] text-muted-foreground">{item.draftRepairNotes}</p>}
                                <PhotoThumbnails photos={item.photos.filter((p) => p.category === "repair")} />
                              </div>
                            )}
                            {showInspectionResults && (item.draftAcceptNotes || item.photos.some((p) => p.category === "accept")) && (
                              <div className="mt-1.5 flex flex-col gap-1 border border-green-200 dark:border-green-800 bg-green-50/50 dark:bg-green-950/20 rounded-md p-2">
                                <div className="flex items-center gap-1 text-[10px] text-green-700 dark:text-green-400 font-medium">
                                  <CheckIcon className="w-3 h-3 shrink-0" /> Accepted with remark
                                </div>
                                {item.draftAcceptNotes && <p className="text-[10px] text-muted-foreground">{item.draftAcceptNotes}</p>}
                                <PhotoThumbnails photos={item.photos.filter((p) => p.category === "accept")} />
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-3 align-top">
                            <ItemImageThumb imageUrl={item.imageUrl} productCode={item.productCode} designBrandCode={item.designBrandCode} />
                          </td>
                          <td className="py-2 pr-3 align-top w-60">
                            <div className="flex flex-col gap-1">
                              <div className="grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-1 items-center">
                                {item.history && (
                                  <>
                                    <span className="text-muted-foreground" title="Total quantity on the PO line">Ordered</span>
                                    <span className="text-right tabular-nums">{item.history.poQty}</span>
                                  </>
                                )}
                                <span className="text-muted-foreground" title="Quantity on this packing list">This PL</span>
                                <span className="text-right tabular-nums">{item.qtyExpected}</span>
                                {showInspectionResults && (
                                  <>
                                    <span className="text-muted-foreground">Received</span>
                                    <span className="text-right tabular-nums">
                                      {parseFloat(received) < (parseFloat(item.qtyExpected) || 0) ? (
                                        <span className="font-bold text-red-600 dark:text-red-400 bg-red-100 dark:bg-red-950/40 rounded px-1.5 py-0.5" title={`Short by ${(parseFloat(item.qtyExpected) || 0) - parseFloat(received)}`}>
                                          {received} · short {(parseFloat(item.qtyExpected) || 0) - parseFloat(received)}
                                        </span>
                                      ) : (
                                        <span className="text-muted-foreground">{received}</span>
                                      )}
                                    </span>
                                    <span className="text-muted-foreground">Return</span>
                                    <span className="text-right tabular-nums">
                                      {ret > 0 ? <span className="text-red-600 dark:text-red-400 font-medium">{ret}</span> : <span className="text-muted-foreground">—</span>}
                                    </span>
                                    <span className="text-muted-foreground">Repair</span>
                                    <span className="text-right tabular-nums">
                                      {repair > 0 ? <span className="text-orange-600 dark:text-orange-400 font-medium">{repair}</span> : <span className="text-muted-foreground">—</span>}
                                    </span>
                                  </>
                                )}
                              </div>
                              {showInspectionResults && (
                                <div className="flex items-center justify-between font-medium text-green-600 dark:text-green-400 border-t border-border/40 pt-1 mt-0.5">
                                  <span className="flex items-center gap-1">
                                    {accepted > 0 && <CheckIcon className="w-3 h-3 shrink-0" />}
                                    Accepted
                                  </span>
                                  <span className="tabular-nums">{accepted}</span>
                                </div>
                              )}
                              <PoLineLedger history={item.history} thisQty={accepted} current={{ packingListNo: pl.packingListNo, received: parseFloat(received) || 0, returned: ret }} uom={item.uom} />
                              {canAmend && !removed && !pendingChange && <RequestAmendButton item={item} poLabel={poLabel(poId)} />}
                              <AmendmentPanel amendments={item.amendments ?? []} approval={approval} />
                            </div>
                          </td>
                          <td className="py-2 pr-3 align-top text-muted-foreground">{item.uom || "—"}</td>
                          {showInspectionResults && (
                            <td className="py-2 pr-3 pl-3 border-l border-border/60 align-top w-56">
                              <div className="flex flex-col gap-1.5 text-[10px]">
                                {item.draftInspectedByName ? (
                                  <div className="flex items-start gap-1 text-muted-foreground">
                                    <UserIcon className="w-3 h-3 shrink-0 mt-0.5" />
                                    <div>
                                      <div className="font-medium text-foreground">{item.draftInspectedByName}</div>
                                      {item.draftInspectedAt && <div>{fmtDateTime(item.draftInspectedAt)}</div>}
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-muted-foreground/50">Not inspected</span>
                                )}

                                <div className="flex flex-col gap-1 border-t border-border/40 pt-1.5">
                                  {item.draftApprovalStatus === "approved" ? (
                                    <span className="inline-flex flex-col items-start gap-0.5 w-fit font-medium px-1.5 py-1 rounded-md bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 border border-green-200 dark:border-green-800">
                                      <span className="flex items-center gap-1">
                                        <ShieldCheckIcon className="w-3 h-3 shrink-0" />
                                        Approved{item.draftApprovedByName ? ` by ${item.draftApprovedByName}` : ""}
                                      </span>
                                      {item.draftApprovedAt && <span className="opacity-80">{fmtDateTime(item.draftApprovedAt)}</span>}
                                    </span>
                                  ) : item.draftApprovalStatus === "rejected" ? (
                                    <span className="inline-flex flex-col items-start gap-0.5 w-fit font-medium px-1.5 py-1 rounded-md bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-800">
                                      <span className="flex items-center gap-1">
                                        <ShieldXIcon className="w-3 h-3 shrink-0" />
                                        Rejected{item.draftApprovedByName ? ` by ${item.draftApprovedByName}` : ""}
                                      </span>
                                      {item.draftApprovedAt && <span className="opacity-80">{fmtDateTime(item.draftApprovedAt)}</span>}
                                    </span>
                                  ) : item.draftApprovalStatus === "pending" ? (
                                    <span className="inline-flex items-center gap-1 w-fit font-medium px-1.5 py-0.5 rounded-md bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800">
                                      <ShieldQuestionIcon className="w-3 h-3 shrink-0" />
                                      Awaiting approval
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground/50">Not yet approved</span>
                                  )}
                                </div>
                              </div>
                            </td>
                          )}
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </section>

      {/* every change made after the inspection was completed, in one place */}
      <AmendmentLog items={items} poLabel={poLabel} />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-5">
          {pl.notes && (
            <section className="border border-border rounded-xl p-4">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Notes</h2>
              <p className="text-sm text-muted-foreground whitespace-pre-wrap">{pl.notes}</p>
            </section>
          )}

          {pl.goodsReceipts.length > 0 && (
            <section className="border border-border rounded-xl p-4">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
                Goods Receipts <span className="font-normal">({pl.goodsReceipts.length})</span>
              </h2>
              <div className="space-y-2">
                {pl.goodsReceipts.map((gr) => (
                  <button
                    key={gr.id}
                    className="w-full flex items-center gap-2 border border-border/60 rounded-lg px-3 py-2 text-xs hover:bg-muted/20 transition-colors text-left"
                    onClick={() => router.push(`/dashboard/procurement/goods-receipt/${gr.id}`)}
                  >
                    <TruckIcon className="w-3.5 h-3.5 text-green-600 dark:text-green-400 shrink-0" />
                    <span className="font-mono font-medium">{gr.grNo}</span>
                    <span className="text-muted-foreground">against {gr.poNo ?? gr.purchaseOrderId}</span>
                    {gr.status === "recalled" && (
                      <span className="text-[10px] font-medium rounded px-1.5 py-0.5 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400">
                        Recalled
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          )}

          <Dialog open={recallOpen} onOpenChange={(o) => !recalling && setRecallOpen(o)}>
            <DialogContent className="sm:max-w-md">
              <DialogTitle>Recall inspection of {pl.packingListNo}?</DialogTitle>
              <div className="space-y-3 text-sm">
                <p className="text-muted-foreground">
                  This recalls <strong>all {activeGrs.length} goods receipt{activeGrs.length !== 1 ? "s" : ""}</strong> from this
                  packing list in one go, takes the stock they added back out, and reopens the packing list so the inspection can be
                  corrected and completed again. The numbers, remarks and photos on each line are kept.
                </p>
                <ul className="border border-border/60 rounded-lg divide-y divide-border/40 text-xs">
                  {activeGrs.map((g) => (
                    <li key={g.id} className="flex items-center gap-2 px-3 py-1.5">
                      <TruckIcon className="w-3 h-3 text-green-600 dark:text-green-400 shrink-0" />
                      <span className="font-mono font-medium">{g.grNo}</span>
                      <span className="text-muted-foreground">against {g.poNo ?? g.purchaseOrderId}</span>
                    </li>
                  ))}
                </ul>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input type="checkbox" checked={recallDeleteGrs} onChange={(e) => setRecallDeleteGrs(e.target.checked)} className="mt-0.5 w-3.5 h-3.5" />
                  <span className="text-xs">
                    Also delete the recalled goods receipts <span className="text-muted-foreground">(removes the records permanently; their GR numbers aren&apos;t reused)</span>
                  </span>
                </label>
                <p className="text-[11px] text-muted-foreground">
                  If any of this stock has already been used or delivered, nothing is changed and you&apos;ll be told which items.
                </p>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="outline" size="sm" disabled={recalling} onClick={() => setRecallOpen(false)}>Keep as is</Button>
                <Button size="sm" variant="destructive" disabled={recalling} onClick={handleRecallInspection} className="gap-1.5">
                  {recalling ? <LoaderIcon className="w-3.5 h-3.5 animate-spin" /> : <RotateCcwIcon className="w-3.5 h-3.5" />}
                  {recalling ? "Recalling…" : "Recall inspection"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>

        <div className="space-y-5">
          <section className="border border-border rounded-xl p-4 space-y-3">
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Details</h2>
            <div className="flex items-start gap-2">
              <BuildingIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
              <div>
                <p className="text-[10px] text-muted-foreground">Supplier</p>
                <p className="text-xs font-medium">{snap?.name ?? "—"}</p>
                {snap?.contactPerson && <p className="text-xs text-muted-foreground">{snap.contactPerson}</p>}
              </div>
            </div>
            {pl.supplierRefNo && (
              <div className="flex items-start gap-2">
                <ClipboardCheckIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">Supplier&apos;s Ref No.</p>
                  <p className="text-xs font-mono">{pl.supplierRefNo}</p>
                </div>
              </div>
            )}
            {pl.expectedDate && (
              <div className="flex items-start gap-2">
                <CalendarIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">Expected Date</p>
                  <p className="text-xs">{fmtDate(pl.expectedDate)}</p>
                </div>
              </div>
            )}
            {pl.createdByName && (
              <div className="flex items-start gap-2">
                <BuildingIcon className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                  <p className="text-[10px] text-muted-foreground">Created by</p>
                  <p className="text-xs">{pl.createdByName}</p>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
