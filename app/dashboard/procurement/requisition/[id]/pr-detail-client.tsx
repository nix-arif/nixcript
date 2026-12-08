"use client";

import { askRecallReason } from "@/lib/recall-reason";
import { reloadIfFailed } from "@/hooks/reload-failed-image";
import { afterDiscount, discountText, lineCost } from "@/lib/procurement/supplier-discount";
import { DiscountInput } from "@/components/discount-input";
import { useItemViewer, type ViewerTrigger } from "@/components/item-viewer";
import { CostSource, type PriceSource } from "@/components/cost-source";
import { useApprovalRequired } from "@/lib/approvals/use-approval-required";
import { OrderProgressBadge } from "@/components/so-stock-chip";
import { DocRevBadge, AmendedAfterNote, AmendmentHistory } from "@/components/amendment-history";
import { DocumentCategoriesCard } from "@/components/document-categories-card";
import { navigateBack, navigateBackAfterDelete } from "@/hooks/use-back";
import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  submitPurchaseRequisition,
  approvePurchaseRequisition,
  rejectPurchaseRequisition,
  cancelPurchaseRequisition,
  deletePurchaseRequisition,
  recallPurchaseRequisition,
  purchaseRequisitionBlockers,
  getPrPriceSources,
  updatePurchaseRequisition,
  updatePurchaseRequisitionExpenses,
  searchSuppliersForPr,
  type PrWithItems,
  type PrItemInput,
} from "@/server/purchase-requisition";
import { getProductByCode } from "@/server/products";
import { useAutoSave } from "@/lib/use-auto-save";
import { AutoSaveStatus } from "@/components/auto-save-status";
import { hasAccess } from "@/lib/permissions/has-access";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePrPricing, PrPriceNote, useSellingPrices, SellingPriceCell, SellingPriceWarning, LineTotal, CostInput, DescriptionNotes, InheritedEditTags, InheritedCodeTags, InheritedQtyTags, useProfitContext, useSoDetails } from "@/app/dashboard/procurement/requisition/_pricing";
import { useCatalogImageSrc } from "@/app/dashboard/procurement/purchase-order/_shared/po-item-fields";
import { PrProfit } from "@/app/dashboard/procurement/requisition/_profit";
import type { Expense, Rates } from "@/lib/procurement/profit";
import { NO_SUPPLIER, supplierKey } from "@/lib/procurement/pr-supplier";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useDbDescriptionLookup } from "@/lib/sales-order/use-db-descriptions";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/page-header";
import {
  ArrowLeftIcon, PencilIcon, TrashIcon, SendIcon, CheckIcon, XIcon, PlusIcon, LinkIcon, ImageIcon,
  DatabaseIcon, ShoppingCartIcon, LayersIcon, Undo2Icon, FileSpreadsheetIcon, ChevronDownIcon,
} from "lucide-react";
import { useArrowFieldNav } from "@/hooks/use-arrow-field-nav";

const CURRENCIES = ["MYR", "USD", "EUR", "SGD", "GBP", "AUD", "JPY", "CNY", "IDR", "THB"];
import { cn } from "@/lib/utils";
import { uid } from "@/lib/uid";

const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" }) : "—";

const PR_STATUS: Record<string, { label: string; className: string }> = {
  draft:             { label: "Draft",             className: "bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400" },
  submitted:         { label: "Pending Approval",  className: "bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400" },
  approved:          { label: "Approved",          className: "bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400" },
  partially_ordered: { label: "Partially Ordered", className: "bg-cyan-50 dark:bg-cyan-900/20 text-cyan-700 dark:text-cyan-400" },
  ordered:           { label: "Fully Ordered",     className: "bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400" },
  cancelled:         { label: "Cancelled",         className: "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400" },
};

function StatusBadge({ status }: { status: string }) {
  const cfg = PR_STATUS[status] ?? { label: status, className: "bg-muted text-muted-foreground" };
  return <span className={cn("text-[11px] font-medium rounded-full px-2.5 py-0.5", cfg.className)}>{cfg.label}</span>;
}

// ── Supplier autocomplete (same as create form) ───────────────────────────────

// Shows as a plain search input until a supplier is picked, then collapses
// to a compact badge (matching create-pr-client.tsx's SupplierCell) —
// clicking the badge (or clicking away without picking anything new) toggles
// back to editing.
function SupplierCell({
  value,
  onSelect,
  onClear,
  disabled,
}: {
  value: string;
  onSelect: (id: string, name: string) => void;
  onClear: () => void;
  disabled?: boolean;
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

  if (disabled) return <span className="text-xs text-muted-foreground">{value || "—"}</span>;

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

// ── Read-only image thumbnail ─────────────────────────────────────────────────

function ItemImageThumb({ imageUrl, productCode, designCode, viewer }: { imageUrl: string | null; productCode?: string | null; designCode?: string; viewer: ViewerTrigger }) {
  // Custom uploaded image takes priority; otherwise the catalog picture, an OEM line's by its design brand code.
  const code = designCode || productCode || "";
  const { src, onImgError, noImage } = useCatalogImageSrc(code, imageUrl ?? undefined);

  if (noImage) {
    return <button {...viewer.mark} type="button" onClick={viewer.open} title="View item" aria-label="View item (no image)" className="flex h-9 w-9 items-center justify-center rounded text-muted-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">—</button>;
  }

  return (
    <button
      {...viewer.mark}
      type="button"
      onClick={viewer.open}
      className="block w-9 h-9 rounded border border-border overflow-hidden hover:opacity-80 transition-opacity shrink-0"
      title="View item"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={reloadIfFailed} src={src} className="w-full h-full object-cover" alt="" onError={onImgError} />
    </button>
  );
}

// ── Edit state ────────────────────────────────────────────────────────────────

interface EditLine extends PrItemInput {
  _key: string;
  _supplierId?: string;
  _supplierName?: string;
  _imageUrl?: string | null;
  _imageKey?: string | null;
  _cpoNo?: string | null;
  _customerName?: string | null;
  _customerOrganization?: string | null;
  _descriptionSource?: "so" | "catalog" | "user" | null;
  _isAdditional?: boolean;
  _editedBy?: string | null;
  _setGroupId?: string | null;
  _setGroupLabel?: string | null;
  _setQty?: string | null;
}

// a PR line is the total to buy (its set's count is only shown: lib/sales-order/set-qty.ts prLineQty)
function calcTotal(item: EditLine): number {
  // after the supplier's discount on the line
  return lineCost(parseFloat(item.qty || "1") || 1, item.estimatedUnitCost || "0", item.discountPct, item.discountAmt);
}

function toEditLine(item: PrWithItems["items"][number]): EditLine {
  return {
    _key: uid(),
    rowNo: item.rowNo,
    productId: item.productId ?? undefined,
    productCode: item.productCode ?? "",
    description: item.description ?? "",
    qty: item.qty ?? "1",
    uom: item.uom ?? "",
    estimatedUnitCost: item.estimatedUnitCost ?? "0",
    discountPct: item.discountPct ?? "0",
    discountAmt: item.discountAmt ?? "0",
    currency: item.currency ?? "MYR",
    _supplierId: item.preferredSupplierId ?? undefined,
    _supplierName: item.preferredSupplierName ?? undefined,
    _imageUrl: item.imageUrl,
    _imageKey: item.imageKey,
    _cpoNo: item.cpoNo,
    _customerName: item.customerName,
    _customerOrganization: item.customerOrganization,
    _descriptionSource: item.descriptionSource as "so" | "catalog" | "user" | null,
    _isAdditional: item.isAdditional ?? false,
    _editedBy: item.editedBy ?? null,
    _setGroupId: (item as any).setGroupId ?? null,
    _setGroupLabel: (item as any).setGroupLabel ?? null,
    _setQty: (item as any).setQty ?? null,
  };
}

// ── Main component ────────────────────────────────────────────────────────────

interface Props {
  pr: PrWithItems;
  permissions: string[];
  currentUserId: string;
  currentUserName: string;
}

export function PrDetailClient({ pr, permissions, currentUserId, currentUserName }: Props) {
  const router = useRouter();
  const [actioning, setActioning] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [lines, setLines] = useState<EditLine[]>(pr.items.map(toEditLine));
  const linesRef = useRef(lines);
  useEffect(() => { linesRef.current = lines; }, [lines]);
  const [notes, setNotes] = useState(pr.notes ?? "");
  const [expenses, setExpenses] = useState<Expense[]>(pr.miscExpenses ?? []);
  const [rates, setRates] = useState<Rates>(pr.exchangeRates ?? {});
  // the supplier's discount on the whole requisition, in percent (on top of the lines' own)
  const [discountPct, setDiscountPct] = useState(pr.discountPct ?? "0");
  const [discountAmt, setDiscountAmt] = useState(pr.discountAmt ?? "0");
  const formRef = useRef<HTMLDivElement>(null);
  const handleFieldNavKeyDown = useArrowFieldNav(formRef);

  const can = (p: string) => hasAccess(permissions, p);
  // where each estimated cost came from (shown under it)
  const [priceSources, setPriceSources] = useState<Record<string, PriceSource> | null>(null);
  useEffect(() => {
    let live = true;
    getPrPriceSources(pr.id).then((r) => { if (live) setPriceSources(r); }).catch(() => {});
    return () => { live = false; };
  }, [pr.id]);
  const isOwner = pr.requestedBy === currentUserId;
  // without the cost permission the server sends no prices: nothing priced is shown, and nothing can be edited
  const showCost = pr.canSeeCost;
  const canEdit = showCost && can("purchase-requisition:update") && pr.status === "draft";
  // after approval only the expenses can change (a customer may sponsor something later); the supplier POs follow
  const canEditExpenses = showCost && can("purchase-requisition:update") && ["approved", "partially_ordered", "ordered"].includes(pr.status);
  const [editingExpenses, setEditingExpenses] = useState(false);
  const [expensesDraft, setExpensesDraft] = useState<Expense[]>(pr.miscExpenses ?? []);
  const [savingExpenses, setSavingExpenses] = useState(false);
  async function saveExpenses() {
    setSavingExpenses(true);
    try {
      await updatePurchaseRequisitionExpenses(pr.id, expensesDraft);
      toast.success("Expenses saved: the supplier POs that order these products follow");
      setEditingExpenses(false);
      router.refresh();
    } catch (e: any) { toast.error(e.message); } finally { setSavingExpenses(false); }
  }
  const canSubmit = can("purchase-requisition:create") && pr.status === "draft" && (isOwner || can("purchase-requisition:update"));
  const canApprove = can("purchase-requisition:approve") && pr.status === "submitted";
  const canCancel = can("purchase-requisition:update") && !["draft", "ordered", "cancelled"].includes(pr.status);
  const canDelete = can("purchase-requisition:delete") && pr.status === "draft";
  // Recall: an approved PR back to draft to change it (approved again after), while no supplier PO has
  // been issued from it; its draft supplier POs are discarded (server/purchase-requisition.ts)
  const canRecall = can("purchase-requisition:approve") && pr.status === "approved";
  const [blockers, setBlockers] = useState<Awaited<ReturnType<typeof purchaseRequisitionBlockers>>>(null);
  useEffect(() => {
    if (!canRecall && !canCancel) return;
    let live = true;
    purchaseRequisitionBlockers(pr.id).then((b) => { if (live) setBlockers(b); }).catch(() => {});
    return () => { live = false; };
  }, [pr.id, pr.status, canRecall, canCancel]);
  const draftNote = (verb: string) => blockers?.drafts.length
    ? `\n\nIts draft supplier PO${blockers.drafts.length > 1 ? "s" : ""} (${blockers.drafts.join(", ")}) will be ${verb}: ${blockers.drafts.length > 1 ? "they were" : "it was"} made from the PR as it is now.`
    : "";

  async function act(key: string, fn: () => Promise<void>) {
    setActioning(key);
    try { await fn(); router.refresh(); } catch (e: any) { toast.error(e.message); } finally { setActioning(null); }
  }

  // the company may not need PRs approved (Approvals page): Submit then approves it
  const prNeedsApproval = useApprovalRequired("purchase-requisition:approve");

  async function handleSubmit() {
    await act("submit", async () => {
      await submitPurchaseRequisition(pr.id);
      toast.success(prNeedsApproval ? "Submitted for approval" : "Submitted and approved: supplier POs can be raised from it");
    });
  }

  async function handleApprove() {
    await act("approve", async () => {
      await approvePurchaseRequisition(pr.id);
      toast.success("Requisition approved");
    });
  }

  async function handleReject() {
    if (!confirm("Return this requisition to draft? The requester will need to revise and re-submit.")) return;
    await act("reject", async () => {
      await rejectPurchaseRequisition(pr.id);
      toast.success("Requisition returned for revision");
    });
  }

  async function handleRecall() {
    if (blockers?.recall) { toast.error(blockers.recall, { duration: 8000 }); return; }
    const reason = askRecallReason(pr.prNo, `Recall ${pr.prNo} to draft so it can be changed?\n\nIt keeps its number, lines and links, and needs to be submitted and approved again. It becomes a new revision.${draftNote("deleted")}`);
    if (!reason) return;
    await act("recall", async () => {
      const res = await recallPurchaseRequisition(pr.id, reason);
      if (!res.ok) throw new Error(res.error);
      toast.success(`${pr.prNo} is a draft again: edit it, then submit it for approval.`, { duration: 8000 });
    });
  }

  async function handleCancel() {
    if (!confirm(`Cancel this requisition? It can't be used again: to change it, Recall it instead.${draftNote("deleted too")}`)) return;
    await act("cancel", async () => {
      const res = await cancelPurchaseRequisition(pr.id);
      if (!res.ok) throw new Error(res.error);
      toast.success("Requisition cancelled");
    });
  }

  async function handleDelete() {
    if (!confirm(`Delete ${pr.prNo}? This cannot be undone.`)) return;
    setActioning("delete");
    try {
      await autoSave.stop(); // no save may run alongside the delete, or after it
      const res = await deletePurchaseRequisition(pr.id);
      if (!res.ok) {
        toast.error(res.error);
        setActioning(null);
        autoSave.resume();
        return;
      }
      toast.success("Requisition deleted");
      // back to wherever we came from — not to a page of this PR, which no longer exists
      navigateBackAfterDelete(router, "/dashboard/procurement/requisition", window.location.pathname);
    } catch (e: any) {
      toast.error(e.message);
      setActioning(null);
      autoSave.resume();
    }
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

  // The PR as it would be saved, or why it can't be yet
  function buildEditInput(): { input: Parameters<typeof updatePurchaseRequisition>[0]; error?: undefined } | { input?: undefined; error: string } {
    const validLines = lines.filter((l) => l.description || l.productCode);
    if (validLines.length === 0) return { error: "Add at least one item" };
    return { input: {
      id: pr.id,
      salesOrderId: pr.salesOrderId ?? undefined,
      salesOrderNo: pr.salesOrderNo ?? undefined,
      notes: notes.trim() || undefined,
      miscExpenses: expenses,
      exchangeRates: rates,
      discountPct,
      discountAmt,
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

  // A draft being edited saves itself a moment after each change (lib/use-auto-save.ts)
  const editInput = editing ? buildEditInput() : null;
  const autoSave = useAutoSave({
    value: editInput?.input ?? null,
    enabled: editing && actioning === null,
    save: async (input) => { await updatePurchaseRequisition(input); },
  });

  // "Done": save what's left and leave edit mode
  async function handleSaveEdit() {
    const r = buildEditInput();
    if (r.error !== undefined) { toast.error(r.error); return; }
    await act("save", async () => {
      await autoSave.flush();
      await updatePurchaseRequisition(r.input);
      autoSave.markSaved();
      toast.success("Requisition saved");
      setEditing(false);
    });
  }

  function setLine(key: string, patch: Partial<EditLine>) {
    setLines((prev) => prev.map((l) => l._key === key ? { ...l, ...patch } : l));
  }

  function addLine() {
    setLines((prev) => [...prev, {
      _key: uid(), rowNo: prev.length + 1,
      productCode: "", description: "", qty: "1", uom: "", estimatedUnitCost: "0", currency: "MYR",
    }]);
  }

  function removeLine(key: string) {
    setLines((prev) => prev.filter((l) => l._key !== key).map((l, i) => ({ ...l, rowNo: i + 1 })));
  }

  const profit = useProfitContext(pr.salesOrderId);

  // the product database's descriptions, to warn about a line whose wording differs
  const dbDescriptions = useDbDescriptionLookup((editing ? lines : pr.items).map((l) => l.productCode ?? ""));
  const dbDescriptionOf = (code?: string | null) => dbDescriptions.get((code ?? "").trim().toLowerCase());

  // an OEM line's picture comes from its design brand code
  const soDetails = useSoDetails(
    pr.salesOrderId,
    editing
      ? lines.map((l) => ({ key: l._key, productCode: l.productCode, cpoNo: l._cpoNo }))
      : pr.items.map((i) => ({ key: i.id, productCode: i.productCode, cpoNo: i.cpoNo })),
  );

  const selling = useSellingPrices(
    pr.salesOrderId,
    editing
      ? lines.map((l) => ({ key: l._key, productCode: l.productCode, cpoNo: l._cpoNo }))
      : pr.items.map((i) => ({ key: i.id, productCode: i.productCode, cpoNo: i.cpoNo })),
  );

  // estimates follow the code and supplier while editing; a sister company's lines use the intercompany rule
  const pricing = usePrPricing(
    pr.salesOrderId,
    editing
      ? lines.map((l) => ({ key: l._key, productCode: l.productCode, supplierId: l._supplierId, cpoNo: l._cpoNo, cost: l.estimatedUnitCost, currency: l.currency }))
      : pr.items.map((i) => ({ key: i.id, productCode: i.productCode, supplierId: i.preferredSupplierId, cpoNo: i.cpoNo, cost: i.estimatedUnitCost, currency: i.currency })),
    editing ? (key, price, currency) => setLine(key, { estimatedUnitCost: price, ...(currency ? { currency } : {}) }) : undefined,
  );

  // the currency of a whole-requisition amount: the one the lines share, MYR when they differ
  const lineCurrencies = [...new Set(lines.filter((l) => l.description || l.productCode).map((l) => l.currency ?? "MYR"))];
  const overallCurrency = lineCurrencies.length === 1 ? lineCurrencies[0] : "MYR";
  const totalsByCurrency = lines
    .filter((l) => l.description || l.productCode)
    .reduce<Record<string, number>>((acc, l) => {
      const ccy = l.currency ?? "MYR";
      acc[ccy] = (acc[ccy] ?? 0) + calcTotal(l);
      return acc;
    }, {});

  const totalBySupplier = lines
    .filter((l) => l._supplierName)
    .reduce<Record<string, { name: string; currency: string; total: number }>>((acc, l) => {
      const ccy = l.currency ?? "MYR";
      const key = `${l._supplierId ?? l._supplierName ?? "unknown"}::${ccy}`;
      if (!acc[key]) acc[key] = { name: l._supplierName!, currency: ccy, total: 0 };
      acc[key].total += calcTotal(l);
      return acc;
    }, {});

  // a supplier discount on any line shows its column when reading
  const hasDiscount = pr.items.some((i) => discountText({ pct: i.discountPct, amt: i.discountAmt }) !== "");
  const displayItems = editing ? lines : pr.items;

  const [downloading, setDownloading] = useState(false);
  // the saved requisition's preferred suppliers, each downloadable on its own
  const suppliers = [...pr.items.reduce((found, i) => {
    const key = supplierKey(i);
    const entry = found.get(key) ?? { key, name: key === NO_SUPPLIER ? "No preferred supplier" : i.preferredSupplierName ?? "Supplier", count: 0 };
    entry.count += 1;
    return found.set(key, entry);
  }, new Map<string, { key: string; name: string; count: number }>()).values()];

  async function downloadSpreadsheet(supplier?: string) {
    setDownloading(true);
    try {
      const res = await fetch(`/api/purchase-requisition/${pr.id}/spreadsheet${supplier ? `?supplier=${encodeURIComponent(supplier)}` : ""}`);
      if (!res.ok) throw new Error(await res.text() || "Couldn't make the spreadsheet");
      const named = res.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await res.blob());
      link.download = named ? decodeURIComponent(named) : `${pr.prNo}.xlsx`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't make the spreadsheet");
    } finally {
      setDownloading(false);
    }
  }

  // clicking a line's picture shows the line (the arrow keys go through the lines)
  const viewed = (key: string, line: { rowNo: number | null; productCode?: string | null; description?: string | null; qty?: string | null; uom?: string | null }, imageUrl?: string | null) => ({
    key, no: line.rowNo, productCode: line.productCode, description: line.description, qty: line.qty, uom: line.uom,
    designBrandName: soDetails[key]?.brandName, designCode: soDetails[key]?.brandCode, embossCode: soDetails[key]?.embossCode,
    cpoDescription: selling[key]?.cpoDescription,
    embossImageCode: soDetails[key]?.embossCode,
    imageCode: soDetails[key]?.brandCode || line.productCode, imageUrl,
  });
  const viewer = useItemViewer(editing
    ? lines.map((l) => viewed(l._key, l, l._imageUrl))
    : pr.items.map((i) => viewed(i.id, i, i.imageUrl)));

  return (
    <div className="p-6 space-y-6" ref={formRef} onKeyDown={handleFieldNavKeyDown}>
      <PageHeader
        title={pr.prNo}
        description={`Purchase Requisition · ${fmtDate(pr.createdAt)}`}
        action={
          <div className="flex items-center gap-2 flex-wrap">
            <DocRevBadge docType="pr" docId={pr.id} />
            <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => navigateBack(router, "/dashboard/procurement/requisition")}>
              <ArrowLeftIcon className="w-3.5 h-3.5" /> Back
            </Button>
            {showCost && !editing && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5" disabled={downloading}>
                    <FileSpreadsheetIcon className="w-3.5 h-3.5" /> {downloading ? "Preparing…" : "Spreadsheet"}
                    <ChevronDownIcon className="w-3.5 h-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-80">
                  <DropdownMenuItem onSelect={() => downloadSpreadsheet()}>All items ({pr.items.length})</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">By preferred supplier</DropdownMenuLabel>
                  {suppliers.map((s) => (
                    <DropdownMenuItem key={s.key} onSelect={() => downloadSpreadsheet(s.key)} className="items-start justify-between gap-3">
                      <span className="min-w-0 break-words">{s.name}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">{s.count}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {canEdit && !editing && (
              <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setEditing(true)}>
                <PencilIcon className="w-3.5 h-3.5" /> Edit
              </Button>
            )}
            {editing && (
              <>
                {/* changes save themselves, so there's nothing to cancel: Done saves the rest */}
                <AutoSaveStatus status={autoSave.status} savedAt={autoSave.savedAt} error={autoSave.error} />
                <Button size="sm" onClick={handleSaveEdit} disabled={actioning === "save"}>
                  {actioning === "save" ? "Saving…" : "Done"}
                </Button>
              </>
            )}
            {canSubmit && !editing && (
              <Button size="sm" className="gap-1.5" onClick={handleSubmit} disabled={actioning === "submit"}>
                <SendIcon className="w-3.5 h-3.5" /> {actioning === "submit" ? "Submitting…" : prNeedsApproval ? "Submit for Approval" : "Submit"}
              </Button>
            )}
            {canApprove && !editing && (
              <>
                <Button size="sm" variant="outline" className="gap-1.5 text-green-700 border-green-300 hover:bg-green-50 dark:text-green-400 dark:border-green-800 dark:hover:bg-green-900/20" onClick={handleApprove} disabled={!!actioning}>
                  <CheckIcon className="w-3.5 h-3.5" /> {actioning === "approve" ? "Approving…" : "Approve"}
                </Button>
                <Button size="sm" variant="outline" className="gap-1.5 text-amber-700 border-amber-300 hover:bg-amber-50 dark:text-amber-400 dark:border-amber-800 dark:hover:bg-amber-900/20" onClick={handleReject} disabled={!!actioning}>
                  <XIcon className="w-3.5 h-3.5" /> {actioning === "reject" ? "Returning…" : "Return for Revision"}
                </Button>
              </>
            )}
            {/* only when recalling would work (checked: issued supplier POs, the self-approval rule) */}
            {canRecall && !editing && blockers && !blockers.recall && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={handleRecall} disabled={!!actioning}
                title="Back to draft to change it; it is approved again after">
                <Undo2Icon className="w-3.5 h-3.5" /> {actioning === "recall" ? "Recalling…" : "Recall to edit"}
              </Button>
            )}
            {canRecall && !editing && blockers?.recall && (
              <span className="max-w-xs text-[11px] leading-snug text-muted-foreground">Can&apos;t recall: {blockers.recall}.</span>
            )}
            {canCancel && !editing && (
              <Button size="sm" variant="ghost" className="gap-1.5 text-destructive hover:text-destructive" onClick={handleCancel} disabled={!!actioning}>
                <XIcon className="w-3.5 h-3.5" /> Cancel PR
              </Button>
            )}
            {canDelete && !editing && (
              <Button size="sm" variant="ghost" className="gap-1.5 text-destructive hover:text-destructive" onClick={handleDelete} disabled={actioning === "delete"}>
                <TrashIcon className="w-3.5 h-3.5" /> Delete
              </Button>
            )}
          </div>
        }
      />

      <AmendedAfterNote soId={pr.salesOrderId} soNo={pr.salesOrderNo} since={pr.createdAt} />
      {/* every recall (and the amendments) as a revision: why, when, and what changed */}
      <AmendmentHistory docType="pr" docId={pr.id} refreshKey={pr.status} />
      <DocumentCategoriesCard kind="pr" docId={pr.id} />

      {/* Header info */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 rounded-xl border border-border bg-background p-5">
        <div>
          <p className="text-xs text-muted-foreground mb-0.5">Status</p>
          <StatusBadge status={pr.status} />
          <OrderProgressBadge soId={pr.salesOrderId} className="ml-1.5" />
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-0.5">Requested By</p>
          <p className="text-sm font-medium">{pr.requestedByName ?? "—"}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground mb-0.5">Created</p>
          <p className="text-sm">{fmtDate(pr.createdAt)}</p>
        </div>
        {pr.approvedBy && (
          <div>
            <p className="text-xs text-muted-foreground mb-0.5">Approved By</p>
            <p className="text-sm font-medium">{pr.approvedByName ?? "—"}</p>
            <p className="text-xs text-muted-foreground">{fmtDate(pr.approvedAt)}</p>
          </div>
        )}
        {pr.salesOrderNo && (
          <div className="col-span-2">
            <p className="text-xs text-muted-foreground mb-0.5">Linked Sales Order</p>
            <button
              className="flex items-center gap-1 text-sm text-blue-600 dark:text-blue-400 hover:underline"
              onClick={() => router.push(`/dashboard/sales/order/${pr.salesOrderId}`)}
            >
              <LinkIcon className="w-3 h-3" /> {pr.salesOrderNo}
            </button>
            <DocRevBadge docType="so" docId={pr.salesOrderId} />
          </div>
        )}
      </div>

      {/* Supplier summary */}
      {showCost && Object.keys(totalBySupplier).length > 0 && (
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

      {/* Items table */}
      <div className="rounded-xl border border-border bg-background overflow-hidden">
        <div className="px-5 py-3 border-b border-border bg-muted/20 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Items</h2>
          <span className="text-[10px] font-medium tabular-nums px-2 py-0.5 rounded-full bg-muted text-muted-foreground">{pr.items.length}</span>
        </div>
        <SellingPriceWarning
          lines={editing ? lines.map((l) => ({ key: l._key, rowNo: l.rowNo, productCode: l.productCode })) : pr.items.map((i) => ({ key: i.id, rowNo: i.rowNo, productCode: i.productCode }))}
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
                {showCost && <th className="text-right py-1.5 pr-3 min-w-44 text-[10px] tracking-wider font-medium uppercase">Est. Unit Cost</th>}
                {showCost && (editing || hasDiscount) && <th className="text-right py-1.5 pr-3 min-w-24 text-[10px] tracking-wider font-medium uppercase" title="The supplier's discount on this line: a percentage or an amount">Discount</th>}
                {showCost && <th className="text-right py-1.5 pr-3 min-w-22 text-[10px] tracking-wider font-medium uppercase">Total</th>}
                <th className="text-left py-1.5 pr-3 min-w-32 text-[10px] tracking-wider font-medium uppercase">Preferred Supplier</th>
                {editing && <th className="w-8" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {(() => {
                const COL_COUNT = editing ? 11 : showCost ? 10 : 8;
                const sourceItems = editing ? lines : pr.items;
                const getGroupId = (x: typeof sourceItems[0]) => editing ? (x as EditLine)._setGroupId : (x as any).setGroupId;
                const getGroupLabel = (x: typeof sourceItems[0]) => editing ? (x as EditLine)._setGroupLabel : (x as any).setGroupLabel;
                const getGroupQty = (x: typeof sourceItems[0]) => editing ? (x as EditLine)._setQty : (x as any).setQty;

                const seenGroupIds = new Set<string>();
                const groupOrder: string[] = [];
                for (const item of sourceItems) {
                  const gid = getGroupId(item);
                  if (gid && !seenGroupIds.has(gid)) { seenGroupIds.add(gid); groupOrder.push(gid); }
                }

                const renderEditRow = (line: EditLine) => (
                  <tr key={line._key} className="group align-top hover:bg-muted/20 transition-colors">
                    <td className="px-3 py-2 text-muted-foreground">{line.rowNo}</td>
                    <td data-label="Code" className="px-2 py-1.5">
                      <Input value={line.productCode ?? ""} onChange={(e) => setLine(line._key, { productCode: e.target.value })} onBlur={(e) => handleProductCodeBlur(line._key, e.target.value)} className="h-7 text-xs" placeholder="Code" />
                      {(line._descriptionSource === "so" || line._cpoNo) && <InheritedCodeTags details={soDetails[line._key]} />}
                    </td>
                    <td data-label="Description" data-wide className="px-2 py-1.5">
                      {(line._cpoNo || line._customerName || line._customerOrganization) && (
                        <div className="flex flex-wrap gap-1 mb-1">
                          {line._cpoNo && <span className="inline-flex items-center text-[10px] font-mono font-medium px-1.5 py-0.5 rounded-md border bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800">{line._cpoNo}</span>}
                          {line._customerOrganization && <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-violet-50 dark:bg-violet-900/20 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800">{line._customerOrganization}</span>}
                          {line._customerName && <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">{line._customerName}</span>}
                        </div>
                      )}
                      <Input value={line.description ?? ""} onChange={(e) => setLine(line._key, { description: e.target.value, _descriptionSource: "user" })} className="h-7 text-xs" placeholder="Description" />
                      {line._descriptionSource === "catalog" && <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800"><DatabaseIcon className="w-3 h-3 shrink-0" />auto-filled from catalog</span>}
                      {line._descriptionSource === "so" && <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-green-50 text-green-700 border border-green-200 dark:bg-green-950/40 dark:text-green-400 dark:border-green-800"><ShoppingCartIcon className="w-3 h-3 shrink-0" />from sales order</span>}
                      {line._descriptionSource === "user" && <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800"><PencilIcon className="w-3 h-3 shrink-0" />{currentUserName} edited</span>}
                      {line._isAdditional && <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 dark:bg-purple-950/40 dark:text-purple-400 dark:border-purple-800"><PlusIcon className="w-3 h-3 shrink-0" />additional row</span>}
                      {line._descriptionSource === "so" && <InheritedEditTags details={soDetails[line._key]} editedBy={line._editedBy} />}
                      <DescriptionNotes
                        rowNo={line.rowNo} description={line.description} db={dbDescriptionOf(line.productCode)} cpo={selling[line._key]?.cpoDescription}
                        onUseDb={(db) => setLine(line._key, { description: db, _descriptionSource: "catalog" })}
                      />
                    </td>
                    <td data-label="Image" className="px-3 py-2">
                      <div className="flex flex-col gap-0.5 items-start">
                        <ItemImageThumb imageUrl={line._imageUrl ?? null} productCode={line.productCode} designCode={soDetails[line._key]?.brandCode ?? undefined} viewer={viewer.trigger(line._key)} />
                        {line._imageUrl ? (
                          <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                            <ImageIcon className="w-3 h-3 shrink-0" />uploaded
                          </span>
                        ) : line.productCode ? (
                          <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">
                            <DatabaseIcon className="w-3 h-3 shrink-0" />from catalog
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td data-label="Qty" className="px-2 py-1.5">
                      <Input type="number" value={line.qty ?? "1"} onChange={(e) => setLine(line._key, { qty: e.target.value })} className="h-7 text-xs" />
                      {(line._descriptionSource === "so" || line._cpoNo) && <InheritedQtyTags details={soDetails[line._key]} />}
                    </td>
                    <td data-label="UOM" className="px-2 py-1.5"><Input value={line.uom ?? ""} onChange={(e) => setLine(line._key, { uom: e.target.value })} className="h-7 text-xs" /></td>
                    <td data-label="Selling price (CPO / SO)" className="px-2 py-2 align-top"><SellingPriceCell price={selling[line._key]} qty={line.qty} /></td>
                    <td data-label="Est. unit cost" className="px-2 py-1.5">
                      <CostInput
                        rowNo={line.rowNo} currencies={CURRENCIES}
                        currency={line.currency ?? "MYR"} onCurrency={(currency) => setLine(line._key, { currency })}
                        value={line.estimatedUnitCost ?? "0"} onValue={(raw) => { pricing.markTyped(line._key); setLine(line._key, { estimatedUnitCost: raw }); }}
                      />
                      {pricing.intercompany(line._key) ? (
                        <PrPriceNote price={pricing.intercompany(line._key)!} cost={line.estimatedUnitCost} currency={line.currency}
                          onApply={() => pricing.applyOne(line._key)} undo={pricing.undoFor(line._key)} />
                      ) : pricing.lastPaid(line._key, line.estimatedUnitCost) ? (
                        <p className="mt-0.5 whitespace-normal break-words text-[10px] leading-snug text-muted-foreground" title={pricing.lastPaid(line._key, line.estimatedUnitCost)!}>{pricing.lastPaid(line._key, line.estimatedUnitCost) === "catalog cost" ? "catalog cost" : `last paid · ${pricing.lastPaid(line._key, line.estimatedUnitCost)}`}</p>
                      ) : (
                        <CostSource code={line.productCode} cost={line.estimatedUnitCost} currency={line.currency} sources={priceSources} />
                      )}
                    </td>
                    <td data-label="Discount" className="px-2 py-1.5 text-right">
                      <DiscountInput
                        pct={line.discountPct} amt={line.discountAmt} currency={line.currency ?? "MYR"}
                        onChange={(d) => setLine(line._key, { discountPct: d.pct, discountAmt: d.amt })}
                        label={`Supplier discount on row ${line.rowNo}`}
                        className="w-24 ml-auto"
                      />
                    </td>
                    <td data-label="Total" className="px-3 py-2 text-right tabular-nums font-medium">
                      <LineTotal total={calcTotal(line)} currency={line.currency ?? "MYR"} qty={line.qty} price={selling[line._key]} />
                    </td>
                    <td data-label="Preferred supplier" className="px-2 py-1.5"><SupplierCell value={line._supplierName ?? ""} onSelect={(id, name) => setLine(line._key, { _supplierId: id, _supplierName: name })} onClear={() => setLine(line._key, { _supplierId: undefined, _supplierName: undefined })} /></td>
                    <td className="px-2 py-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button onClick={() => removeLine(line._key)} className="text-muted-foreground hover:text-destructive"><TrashIcon className="w-3.5 h-3.5" /></button>
                    </td>
                  </tr>
                );

                const renderReadRow = (item: PrWithItems["items"][number]) => {
                  const total = lineCost(parseFloat(item.qty ?? "1") || 1, item.estimatedUnitCost ?? "0", item.discountPct, item.discountAmt);
                  return (
                    <tr key={item.id} className="align-top hover:bg-muted/20 transition-colors">
                      <td className="px-3 py-2.5 text-muted-foreground">{item.rowNo}</td>
                      <td data-label="Code" className="px-3 py-2.5 font-mono text-muted-foreground">
                        {item.productCode || "—"}
                        {(item.descriptionSource === "so" || item.cpoNo) && <InheritedCodeTags details={soDetails[item.id]} />}
                      </td>
                      <td data-label="Description" data-wide className="px-3 py-2.5">
                        {(item.cpoNo || item.customerName || item.customerOrganization) && (
                          <div className="flex flex-wrap gap-1 mb-1">
                            {item.cpoNo && <span className="inline-flex items-center text-[10px] font-mono font-medium px-1.5 py-0.5 rounded-md border bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800">{item.cpoNo}</span>}
                            {item.customerOrganization && <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-violet-50 dark:bg-violet-900/20 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800">{item.customerOrganization}</span>}
                            {item.customerName && <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">{item.customerName}</span>}
                          </div>
                        )}
                        <div>{item.description || "—"}</div>
                        <div className="flex flex-wrap items-center gap-1">
                          {item.descriptionSource === "catalog" && <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800"><DatabaseIcon className="w-3 h-3 shrink-0" />auto-filled from catalog</span>}
                          {item.descriptionSource === "so" && <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-green-50 text-green-700 border border-green-200 dark:bg-green-950/40 dark:text-green-400 dark:border-green-800"><ShoppingCartIcon className="w-3 h-3 shrink-0" />from sales order</span>}
                          {item.descriptionSource === "user" && <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800"><PencilIcon className="w-3 h-3 shrink-0" />{pr.requestedByName ?? "user"} edited</span>}
                          {item.isAdditional && <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] px-1.5 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 dark:bg-purple-950/40 dark:text-purple-400 dark:border-purple-800"><PlusIcon className="w-3 h-3 shrink-0" />additional row</span>}
                          {item.descriptionSource === "so" && <InheritedEditTags details={soDetails[item.id]} editedBy={item.editedBy} />}
                        </div>
                        <DescriptionNotes rowNo={item.rowNo} description={item.description} db={dbDescriptionOf(item.productCode)} cpo={selling[item.id]?.cpoDescription} />
                      </td>
                      <td data-label="Image" className="px-3 py-2.5">
                        <div className="flex flex-col gap-0.5 items-start">
                          <ItemImageThumb imageUrl={item.imageUrl} productCode={item.productCode} designCode={soDetails[item.id]?.brandCode ?? undefined} viewer={viewer.trigger(item.id)} />
                          {item.imageUrl ? (
                            <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800"><ImageIcon className="w-3 h-3 shrink-0" />uploaded</span>
                          ) : item.productCode ? (
                            <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60"><DatabaseIcon className="w-3 h-3 shrink-0" />from catalog</span>
                          ) : null}
                        </div>
                      </td>
                      <td data-label="Qty" className="px-3 py-2.5 tabular-nums">
                        {item.qty}
                        {(item.descriptionSource === "so" || item.cpoNo) && <InheritedQtyTags details={soDetails[item.id]} />}
                      </td>
                      <td data-label="UOM" className="px-3 py-2.5 text-muted-foreground">{item.uom || "—"}</td>
                      <td data-label="Selling price (CPO / SO)" className="px-3 py-2.5 align-top"><SellingPriceCell price={selling[item.id]} qty={item.qty} /></td>
                      {showCost && (<>
                      <td data-label="Est. unit cost" className="px-3 py-2.5 text-right tabular-nums">
                        <span className="text-[10px] text-muted-foreground mr-1">{item.currency ?? "MYR"}</span>
                        {parseFloat(item.estimatedUnitCost ?? "0").toLocaleString("en-MY", { minimumFractionDigits: 2 })}
                        {pricing.intercompany(item.id) ? (
                          <PrPriceNote price={pricing.intercompany(item.id)!} cost={item.estimatedUnitCost} currency={item.currency} align="right" />
                        ) : (
                          <CostSource code={item.productCode} cost={item.estimatedUnitCost} currency={item.currency} sources={priceSources} align="right" />
                        )}
                      </td>
                      {hasDiscount && (
                        <td data-label="Discount" className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{discountText({ pct: item.discountPct, amt: item.discountAmt }, item.currency ?? "MYR") || "—"}</td>
                      )}
                      <td data-label="Total" className="px-3 py-2.5 text-right tabular-nums font-medium">
                        <LineTotal total={total} currency={item.currency ?? "MYR"} qty={item.qty} price={selling[item.id]} />
                      </td>
                      </>)}
                      <td data-label="Preferred supplier" className="px-3 py-2.5">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-xs">{item.preferredSupplierName || "—"}</span>
                          {item.purchaseOrderNo && <span className="text-[10px] text-green-600 dark:text-green-400 font-medium">PO: {item.purchaseOrderNo}</span>}
                        </div>
                      </td>
                    </tr>
                  );
                };

                const renderGroupHeader = (gid: string) => {
                  const first = sourceItems.find((x) => getGroupId(x) === gid)!;
                  const label = getGroupLabel(first) ?? "";
                  const qty = getGroupQty(first) ?? "1";
                  return (
                    <tr key={`hdr-${gid}`} className="bg-blue-50/60 dark:bg-blue-900/10 border-b border-blue-200/60 dark:border-blue-800/40">
                      <td colSpan={COL_COUNT} className="px-3 py-1.5">
                        <div className="flex items-center gap-2">
                          <LayersIcon className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                          {editing ? (
                            <>
                              <input
                                value={label}
                                onChange={(e) => { const v = e.target.value; setLines((prev) => prev.map((l) => l._setGroupId === gid ? { ...l, _setGroupLabel: v } : l)); }}
                                placeholder="Set name"
                                className="h-6 border border-blue-200 dark:border-blue-700 rounded px-2 text-xs bg-background outline-none focus:ring-1 focus:ring-blue-400 font-medium text-blue-700 dark:text-blue-300 w-40"
                              />
                              <span className="text-[10px] px-1.5 py-0.5 rounded border font-mono text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-700 bg-white/40 dark:bg-black/20" title="The sales order's number of sets. Each line below is the total to buy for all of them.">({qty} set{qty === "1" ? "" : "s"})</span>
                              <span className="text-[10px] text-muted-foreground">quantities are totals</span>
                            </>
                          ) : (
                            <>
                              <span className="text-[11px] font-semibold text-blue-700 dark:text-blue-300">{label || "Set"}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded border font-mono text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-700 bg-white/40 dark:bg-black/20" title="The sales order's number of sets. Each line below is the total to buy for all of them.">({qty} set{qty === "1" ? "" : "s"})</span>
                              <span className="text-[10px] text-muted-foreground">quantities are totals</span>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                };

                const rows: React.ReactNode[] = [];
                for (const gid of groupOrder) {
                  rows.push(renderGroupHeader(gid));
                  sourceItems.filter((x) => getGroupId(x) === gid).forEach((x) =>
                    rows.push(editing ? renderEditRow(x as EditLine) : renderReadRow(x as PrWithItems["items"][number]))
                  );
                }
                sourceItems.filter((x) => !getGroupId(x)).forEach((x) =>
                  rows.push(editing ? renderEditRow(x as EditLine) : renderReadRow(x as PrWithItems["items"][number]))
                );
                return rows;
              })()}
            </tbody>
          </table>
        </div>
        {editing && (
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
        )}
        {showCost && !editing && (
          <div className="px-4 py-3 border-t border-border flex justify-end">
            <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
              {(() => {
                const totals = pr.items.reduce<Record<string, number>>((acc, i) => {
                  const ccy = i.currency ?? "MYR";
                  acc[ccy] = (acc[ccy] ?? 0) + lineCost(parseFloat(i.qty ?? "1") || 1, i.estimatedUnitCost ?? "0", i.discountPct, i.discountAmt);
                  return acc;
                }, {});
                const overallText = discountText({ pct: pr.discountPct, amt: pr.discountAmt }, [...new Set(pr.items.map((i) => i.currency ?? "MYR"))].length === 1 ? (pr.items[0]?.currency ?? "MYR") : "MYR");
                const single = Object.keys(totals).length === 1;
                return Object.entries(totals).map(([ccy, amt]) => (
                  <span key={ccy}>
                    {overallText && <span className="mr-1">after {overallText} supplier discount</span>}
                    <span className="font-medium text-foreground">{ccy}</span>{" "}
                    <span className="font-semibold text-foreground">{afterDiscount(amt, { pct: pr.discountPct, amt: single || ccy === "MYR" ? pr.discountAmt : "0" }).toLocaleString("en-MY", { minimumFractionDigits: 2 })}</span>
                  </span>
                ));
              })()}
            </div>
          </div>
        )}
      </div>

      {showCost && (
      <PrProfit
        lockedExpenses={pr.sponsorshipExpenses}
        lineChoices={[...new Map((editing ? lines : pr.items).filter((l) => l.productCode).map((l) => [l.productCode as string, { code: l.productCode as string, label: l.productCode as string }])).values()]}
        lines={(editing ? lines.filter((l) => l.description || l.productCode).map((l) => ({ key: l._key, rowNo: l.rowNo, qty: l.qty, cost: l.estimatedUnitCost, discountPct: l.discountPct, discountAmt: l.discountAmt, currency: l.currency }))
          : pr.items.map((i) => ({ key: i.id, rowNo: i.rowNo, qty: i.qty, cost: i.estimatedUnitCost, discountPct: i.discountPct, discountAmt: i.discountAmt, currency: i.currency })))
          .map(({ key, ...l }) => ({ ...l, selling: selling[key]?.so ? Number(selling[key].so!.price) : selling[key]?.onSo ? 0 : null }))}
        discountShare={profit.discountShare} canSeeProfit={profit.canSeeProfit} hasSalesOrder={!!pr.salesOrderId}
        expenses={editing ? expenses : editingExpenses ? expensesDraft : pr.miscExpenses ?? []} rates={editing ? rates : pr.exchangeRates ?? {}}
        onExpenses={editing ? setExpenses : editingExpenses ? setExpensesDraft : undefined} onRates={editing ? setRates : undefined}
        supplierDiscount={editing ? { pct: discountPct, amt: discountAmt, currency: overallCurrency } : { pct: pr.discountPct, amt: pr.discountAmt, currency: [...new Set(pr.items.map((i) => i.currency ?? "MYR"))].length === 1 ? (pr.items[0]?.currency ?? "MYR") : "MYR" }}
      />
      )}
      {canEditExpenses && !editing && (
        <div className="-mt-3 flex items-center gap-2">
          {editingExpenses ? (
            <>
              <Button size="sm" onClick={saveExpenses} disabled={savingExpenses}>{savingExpenses ? "Saving…" : "Save expenses"}</Button>
              <Button size="sm" variant="outline" disabled={savingExpenses} onClick={() => { setExpensesDraft(pr.miscExpenses ?? []); setEditingExpenses(false); }}>Cancel</Button>
              <span className="text-xs text-muted-foreground">Supplier POs that order a tagged product read it from here.</span>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={() => { setExpensesDraft(pr.miscExpenses ?? []); setEditingExpenses(true); }}>Edit expenses</Button>
          )}
        </div>
      )}

      {/* Notes */}
      {(pr.notes || editing) && (
        <div className="rounded-xl border border-border bg-background p-5 space-y-2">
          <h2 className="text-sm font-semibold">Notes</h2>
          {editing ? (
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Reason for purchase, urgency, special requirements…"
              rows={3}
              className="text-sm resize-none"
            />
          ) : (
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{pr.notes}</p>
          )}
        </div>
      )}

      {/* Convert to PO (when approved) */}
      {showCost && pr.status === "approved" && can("purchase-order:create") && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 p-5 space-y-2">
          <h2 className="text-sm font-semibold text-blue-800 dark:text-blue-300">Ready to Convert to Supplier PO</h2>
          <p className="text-xs text-blue-700 dark:text-blue-400">
            This requisition has been approved. The procurement team can now create Supplier POs per supplier.
          </p>
          <Button
            size="sm"
            onClick={() => router.push(`/dashboard/procurement/purchase-order/create?prId=${pr.id}&from=${encodeURIComponent(`/dashboard/procurement/requisition/${pr.id}`)}`)}
          >
            Create Supplier PO
          </Button>
        </div>
      )}
      {viewer.dialog}
    </div>
  );
}
