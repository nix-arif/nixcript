"use client";

import { reloadIfFailed } from "@/hooks/reload-failed-image";
import { navigateBack } from "@/hooks/use-back";
import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  completePackingListInspection,
  saveInspectionLineDraft,
  getInspectionLineStates,
  getInspectionPhotoUploadUrl,
  addInspectionPhoto,
  deleteInspectionPhoto,
  approveInspectionLine,
  type PackingListWithItems,
  type InspectionPhoto,
  type InspectionPhotoCategory,
} from "@/server/packing-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/page-header";
import {
  ArrowLeftIcon, ArrowRightIcon, ClipboardCheckIcon, AlertTriangleIcon, XIcon, CheckIcon, LoaderIcon,
  DatabaseIcon, PencilIcon, ClipboardListIcon, PlusIcon, TagIcon, LinkIcon, UserIcon, CameraIcon,
  ShieldCheckIcon, ShieldXIcon, ShieldQuestionIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PoBadge } from "@/components/po-badge";
import { comparePoNo } from "@/lib/po-sort";
import { LineIssueChips } from "@/components/line-issue-chips";
import { ReplacementChips } from "@/components/replacement-chips";
import { ReceiptHistoryChips, PoLineLedger } from "@/components/receipt-history-chips";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getProductImageCandidates } from "@/helper/product-image";
import { INSPECTION_MEDIA_ACCEPT, inspectionMediaProblem, mediaKindOf } from "@/lib/inspection-media";
import { DownloadMediaButton, InspectionMediaThumb, InspectionMediaView } from "@/components/inspection-media";

const AUTOSAVE_DEBOUNCE_MS = 800;
const POLL_INTERVAL_MS = 5000;

const PO_COLORS = [
  { bg: "bg-blue-50/50 dark:bg-blue-950/15", header: "bg-blue-100/70 dark:bg-blue-900/30", border: "border-blue-200 dark:border-blue-800/50", stripe: "bg-blue-100/60 dark:bg-blue-900/25" },
  { bg: "bg-green-50/50 dark:bg-green-950/15", header: "bg-green-100/70 dark:bg-green-900/30", border: "border-green-200 dark:border-green-800/50", stripe: "bg-green-100/60 dark:bg-green-900/25" },
  { bg: "bg-amber-50/50 dark:bg-amber-950/15", header: "bg-amber-100/70 dark:bg-amber-900/30", border: "border-amber-200 dark:border-amber-800/50", stripe: "bg-amber-100/60 dark:bg-amber-900/25" },
  { bg: "bg-purple-50/50 dark:bg-purple-950/15", header: "bg-purple-100/70 dark:bg-purple-900/30", border: "border-purple-200 dark:border-purple-800/50", stripe: "bg-purple-100/60 dark:bg-purple-900/25" },
  { bg: "bg-pink-50/50 dark:bg-pink-950/15", header: "bg-pink-100/70 dark:bg-pink-900/30", border: "border-pink-200 dark:border-pink-800/50", stripe: "bg-pink-100/60 dark:bg-pink-900/25" },
  { bg: "bg-teal-50/50 dark:bg-teal-950/15", header: "bg-teal-100/70 dark:bg-teal-900/30", border: "border-teal-200 dark:border-teal-800/50", stripe: "bg-teal-100/60 dark:bg-teal-900/25" },
] as const;

// Row coloring by inspection/approval state — a strong left-border accent
// (always saturated, unlike the pastel PO-group background above) so it
// reads clearly no matter which PO color the row happens to sit inside.
// Approval status (once set) takes priority over the plain zebra stripe.
const ROW_STATE_STYLES: Record<string, { bg: string; border: string; dot: string }> = {
  pending:  { bg: "bg-amber-50/70 dark:bg-amber-950/25", border: "border-l-amber-400 dark:border-l-amber-600", dot: "bg-amber-400 dark:bg-amber-500" },
  approved: { bg: "bg-green-50/70 dark:bg-green-950/25", border: "border-l-green-400 dark:border-l-green-600", dot: "bg-green-400 dark:bg-green-500" },
  rejected: { bg: "bg-red-50/70 dark:bg-red-950/25", border: "border-l-red-400 dark:border-l-red-600", dot: "bg-red-400 dark:bg-red-500" },
};
const NOT_INSPECTED_DOT = "bg-muted-foreground/30";

function fmtLineTime(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const isToday = d.toDateString() === today.toDateString();
  return isToday
    ? d.toLocaleTimeString("en-MY", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("en-MY", { day: "2-digit", month: "short" }) + " " + d.toLocaleTimeString("en-MY", { hour: "2-digit", minute: "2-digit" });
}

// `flashing` overrides just the border color/width, never adds a box-shadow
// or background on top — box-shadow ("ring") doesn't reliably paint on
// table rows across browsers (tr is an internal table box), and stacking a
// second background class risks losing to the status color on Tailwind's
// generated stylesheet order rather than className order. Swapping which
// single border-color utility gets emitted avoids both problems.
function rowStateClasses(approvalStatus: string | null, zebra: boolean, zebraClass: string, flashing = false, short = false, repair = false): string {
  const state = approvalStatus ? ROW_STATE_STYLES[approvalStatus] : null;
  if (flashing) return cn(state?.bg, "border-l-[6px] border-l-blue-500");
  // A shortage must not be easy to miss: thick red edge on top of whatever the
  // approval state colours the row (tinted red itself when it has none).
  if (short) return cn(state ? state.bg : "bg-red-100/80 dark:bg-red-950/35", "border-l-[6px] border-l-red-600");
  if (repair) return cn(state ? state.bg : "bg-orange-100/80 dark:bg-orange-950/35", "border-l-[6px] border-l-orange-500");
  if (state) return cn(state.bg, "border-l-4", state.border);
  return cn(zebra && zebraClass, "border-l-4 border-l-transparent");
}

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

// Records when this browser last changed a line (see touchedAt below).
function nowMs(): number {
  return Date.now();
}
function touch(map: Record<string, number>, id: string) {
  map[id] = nowMs();
}

// PUT straight to storage with progress — a phone video can take a while,
// so the person sees it moving rather than a spinner that looks stuck.
function putWithProgress(url: string, file: File, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    if (file.type) xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`HTTP ${xhr.status}`)));
    xhr.onerror = () => reject(new Error("Failed to fetch"));
    xhr.send(file);
  });
}

function uploadErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
    return "Could not reach the upload server — check your internet connection, or the upload link may have expired. Try again.";
  }
  if (/HTTP 403/i.test(msg)) return "Upload rejected — the upload link has expired. Refresh the page and try again.";
  if (/HTTP 413/i.test(msg)) return "File too large for the server — use a photo under 5 MB or a shorter video.";
  if (/HTTP 4/.test(msg))    return `Upload rejected by server (${msg}) — try a different file.`;
  return msg;
}

function InspectionPhotoStrip({
  photos, uploading, onUpload, onDelete,
}: {
  photos: InspectionPhoto[];
  uploading: boolean;
  onUpload: (files: FileList) => void;
  onDelete: (photoId: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [lightbox, setLightbox] = useState<InspectionPhoto | null>(null);

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {photos.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => setLightbox(p)}
          className="block w-9 h-9 rounded border border-border overflow-hidden hover:opacity-80 transition-opacity shrink-0"
          title={p.kind === "video" ? "Play video" : "View photo"}
        >
          <InspectionMediaThumb media={p} />
        </button>
      ))}
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={uploading}
        className="flex items-center justify-center w-9 h-9 rounded border border-dashed border-border text-muted-foreground hover:border-foreground/50 hover:text-foreground transition-colors disabled:opacity-40 shrink-0"
        title="Add photo or video"
      >
        {uploading ? <LoaderIcon className="w-3.5 h-3.5 animate-spin" /> : <CameraIcon className="w-3.5 h-3.5" />}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={INSPECTION_MEDIA_ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) onUpload(files);
          e.target.value = "";
        }}
      />
      <Dialog open={!!lightbox} onOpenChange={(o) => !o && setLightbox(null)}>
        <DialogContent className="sm:max-w-lg p-0 overflow-hidden gap-0" showCloseButton={false}>
          <DialogTitle className="sr-only">Inspection {lightbox?.kind === "video" ? "video" : "photo"}</DialogTitle>
          {lightbox && (
            <>
              <div className="relative bg-muted/30">
                <InspectionMediaView media={lightbox} />
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  className="absolute top-2 right-2 w-7 h-7 flex items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/70 transition-colors"
                >
                  <XIcon className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="px-4 py-3 border-t flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground truncate">
                  {lightbox.uploadedByName ? `Added by ${lightbox.uploadedByName}` : ""}
                </p>
                <div className="flex items-center gap-3 shrink-0">
                  <DownloadMediaButton photoId={lightbox.id} />
                  <button
                    type="button"
                    onClick={() => { onDelete(lightbox.id); setLightbox(null); }}
                    className="text-xs text-destructive hover:underline shrink-0"
                  >
                    Delete
                  </button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RejectNoteBox({ onConfirm, onCancel }: { onConfirm: (notes?: string) => void; onCancel: () => void }) {
  const [note, setNote] = useState("");
  return (
    <div className="flex items-center gap-1.5">
      <Input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Reason for rejecting (optional)"
        className="h-6 text-[10px]"
        autoFocus
      />
      <button
        type="button"
        onClick={() => onConfirm(note || undefined)}
        className="text-[9px] px-1.5 py-0.5 rounded-md bg-red-600 text-white hover:bg-red-700 transition-colors shrink-0"
      >
        Confirm
      </button>
      <button type="button" onClick={onCancel} className="text-[9px] text-muted-foreground hover:text-foreground shrink-0">
        Cancel
      </button>
    </div>
  );
}

interface Props {
  packingList: PackingListWithItems;
  businessType?: string;
  submitFn?: typeof completePackingListInspection;
  backHref?: string;
  // Shown when this is the centralized (cross-org) inspect flow, so it's
  // clear which org this packing list actually belongs to.
  organizationName?: string;
  // Whether the current viewer holds packing-list:approve for this packing
  // list's org — gates whether the Approve/Reject controls render at all.
  canApprove?: boolean;
  // The signed-in user's id and whether this org allows self-approval —
  // together these hide Approve/Reject on a line the current user inspected
  // themselves when self-approval isn't allowed, instead of showing buttons
  // that would just error on click.
  currentUserId?: string;
  selfApprovalAllowed?: boolean;
}

type Row = {
  qtyReceived: string;
  qtyReturn: string;
  qtyRepair: string;
  returnNotes: string;
  repairNotes: string;
  acceptNotes: string; // remark on stock that is still accepted
  showAcceptRemark: boolean; // UI only — remark box opened
  inspectedByName: string | null;
  inspectedById: string | null;
  inspectedAt: string | null; // ISO — compared against poll results to avoid clobbering newer local saves
  saving: boolean;
  dirty: boolean; // has local edits not yet persisted
  saveError: string | null; // why the last save didn't go through — shown on the line
  photos: InspectionPhoto[];
  uploadingReturnPhotos: boolean;
  uploadingRepairPhotos: boolean;
  uploadingAcceptPhotos: boolean;
  approvalStatus: string | null; // "pending" | "approved" | "rejected" | null
  approvalNotes: string | null;
  approvedByName: string | null;
  approvedAt: string | null; // ISO
  approving: boolean;
  showRejectNote: boolean;
};

function initialRow(item: PackingListWithItems["items"][number]): Row {
  return {
    qtyReceived: item.draftQtyReceived ?? item.qtyExpected,
    qtyReturn: item.draftQtyReturn ?? "0",
    qtyRepair: item.draftQtyRepair ?? "0",
    returnNotes: item.draftReturnNotes ?? "",
    repairNotes: item.draftRepairNotes ?? "",
    acceptNotes: item.draftAcceptNotes ?? "",
    showAcceptRemark: !!item.draftAcceptNotes || item.photos.some((p) => p.category === "accept"),
    inspectedByName: item.draftInspectedByName,
    inspectedById: item.draftInspectedBy,
    inspectedAt: item.draftInspectedAt ? new Date(item.draftInspectedAt).toISOString() : null,
    saving: false,
    dirty: false,
    saveError: null,
    photos: item.photos,
    uploadingReturnPhotos: false,
    uploadingRepairPhotos: false,
    uploadingAcceptPhotos: false,
    approvalStatus: item.draftApprovalStatus,
    approvalNotes: item.draftApprovalNotes,
    approvedByName: item.draftApprovedByName,
    approvedAt: item.draftApprovedAt ? new Date(item.draftApprovedAt).toISOString() : null,
    approving: false,
    showRejectNote: false,
  };
}

export function InspectPackingListClient({
  packingList: plAll, businessType = "trading",
  submitFn = completePackingListInspection,
  backHref, organizationName, canApprove = false,
  currentUserId = "", selfApprovalAllowed = false,
}: Props) {
  // Lines removed by an approved amendment are not inspected again
  const pl = { ...plAll, items: plAll.items.filter((i) => !i.removedAt) };
  const router = useRouter();
  const backUrl = backHref ?? `/dashboard/procurement/packing-list/${pl.id}`;
  const showSourcing = businessType !== "trading";
  const [receivedDate, setReceivedDate] = useState<string>(new Date().toISOString().split("T")[0]);
  const [notes, setNotes] = useState("");
  const [completing, setCompleting] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewChecked, setReviewChecked] = useState(false);
  const [rows, setRows] = useState<Record<string, Row>>(
    Object.fromEntries(pl.items.map((item) => [item.id, initialRow(item)])),
  );

  // Lines added by an approved line change arrive on refresh — give each one
  // its row state (the initial useState only covered the lines there at mount)
  // (adjusting state while rendering when the line list changes, per React's
  // "storing information from previous renders" pattern — no effect needed)
  const itemIdsKey = pl.items.map((i) => i.id).join(",");
  const [rowsForKey, setRowsForKey] = useState(itemIdsKey);
  if (rowsForKey !== itemIdsKey) {
    setRowsForKey(itemIdsKey);
    const missing = pl.items.filter((i) => !rows[i.id]);
    if (missing.length > 0) setRows({ ...rows, ...Object.fromEntries(missing.map((i) => [i.id, initialRow(i)])) });
  }

  const rowsRef = useRef(rows);
  useEffect(() => { rowsRef.current = rows; }, [rows]);
  const focusedItemIdRef = useRef<string | null>(null);
  const debounceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // Bumped on every local edit: a save only marks the line clean if nothing
  // changed while it was on its way, otherwise it saves again.
  const versions = useRef<Record<string, number>>({});
  const inFlight = useRef<Record<string, Promise<boolean>>>({});
  // When this browser last changed a line (edit, save, approve) — a poll
  // that was already on its way by then carries older data for that line.
  const touchedAt = useRef<Record<string, number>>({});

  // Powers the "Review next pending item" jump — turns the yellow row color
  // from passive status into something an approver can act on directly,
  // instead of having to scroll and hunt across every PO section.
  const rowEls = useRef<Record<string, HTMLTableRowElement | null>>({});
  const reviewCursorRef = useRef<string | null>(null);
  const [flashItemId, setFlashItemId] = useState<string | null>(null);

  function isPendingAndApprovable(itemId: string): boolean {
    const row = rows[itemId];
    if (!row || row.approvalStatus !== "pending") return false;
    if (!canApprove) return false;
    const isOwnInspection = !!row.inspectedById && row.inspectedById === currentUserId;
    return !isOwnInspection || selfApprovalAllowed;
  }

  const pendingApprovableIds = pl.items.map((i) => i.id).filter(isPendingAndApprovable);

  // Scrolls to a line and flashes it — shared by "Review next" and the shortage banner
  const shortCursorRef = useRef<string | null>(null);
  function focusItem(id: string) {
    rowEls.current[id]?.scrollIntoView({ behavior: "smooth", block: "center" });
    setFlashItemId(id);
    setTimeout(() => setFlashItemId((cur) => (cur === id ? null : cur)), 1600);
  }

  function reviewNextPending() {
    if (pendingApprovableIds.length === 0) return;
    const currentIdx = reviewCursorRef.current ? pendingApprovableIds.indexOf(reviewCursorRef.current) : -1;
    const nextId = pendingApprovableIds[(currentIdx + 1) % pendingApprovableIds.length];
    reviewCursorRef.current = nextId;
    rowEls.current[nextId]?.scrollIntoView({ behavior: "smooth", block: "center" });
    setFlashItemId(nextId);
    setTimeout(() => setFlashItemId((cur) => (cur === nextId ? null : cur)), 1600);
  }

  const poLabel = (poId: string) => {
    const po = pl.purchaseOrders.find((p) => p.id === poId);
    return po?.poNo ?? po?.prNo ?? poId;
  };

  function updateRow(itemId: string, patch: Partial<Row>) {
    versions.current[itemId] = (versions.current[itemId] ?? 0) + 1;
    touch(touchedAt.current, itemId);
    setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], ...patch, dirty: true, saveError: null } }));
    if (debounceTimers.current[itemId]) clearTimeout(debounceTimers.current[itemId]);
    debounceTimers.current[itemId] = setTimeout(() => saveRow(itemId), AUTOSAVE_DEBOUNCE_MS);
  }

  // Saves one line. Resolves true once what's on screen is saved, false if
  // it couldn't be (the reason shows on the line). force = save even with no
  // edits — "Mark inspected" on a line that arrived exactly as expected.
  async function saveRow(itemId: string, force = false): Promise<boolean> {
    if (debounceTimers.current[itemId]) { clearTimeout(debounceTimers.current[itemId]); delete debounceTimers.current[itemId]; }
    const running = inFlight.current[itemId];
    if (running) {
      // One save at a time per line; edits made meanwhile are picked up by
      // the re-save at the end of the running one.
      return running;
    }
    const row = rowsRef.current[itemId];
    if (!row || (!row.dirty && !force)) return true;

    const received = parseFloat(row.qtyReceived) || 0;
    const ret = parseFloat(row.qtyReturn) || 0;
    const repair = parseFloat(row.qtyRepair) || 0;
    if (received < 0 || ret + repair > received + 1e-9) {
      const msg = received < 0 ? "Received can't be negative" : "Return + repair can't be more than received";
      toast.error(msg);
      setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], saveError: msg } }));
      return false;
    }

    const version = versions.current[itemId] ?? 0;
    const run = (async (): Promise<boolean> => {
      setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], saving: true } }));
      try {
        const result = await saveInspectionLineDraft(itemId, {
          qtyReceived: row.qtyReceived || "0",
          qtyReturn: row.qtyReturn || "0",
          qtyRepair: row.qtyRepair || "0",
          returnNotes: row.returnNotes || undefined,
          repairNotes: row.repairNotes || undefined,
          acceptNotes: row.acceptNotes || undefined,
        });
        const changedMeanwhile = (versions.current[itemId] ?? 0) !== version;
        touch(touchedAt.current, itemId);
        setRows((prev) => ({
          ...prev,
          [itemId]: {
            ...prev[itemId],
            saving: false,
            dirty: changedMeanwhile,
            saveError: null,
            inspectedByName: result.inspectedByName,
            inspectedById: result.inspectedById,
            inspectedAt: new Date(result.inspectedAt).toISOString(),
            // The server always resets approval to "pending" on any edit —
            // mirror that locally instead of waiting for the next poll.
            approvalStatus: "pending",
            approvalNotes: null,
            approvedByName: null,
            approvedAt: null,
          },
        }));
        return !changedMeanwhile;
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Couldn't save this line";
        toast.error(msg);
        setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], saving: false, saveError: msg } }));
        return false;
      }
    })();
    inFlight.current[itemId] = run;
    const ok = await run;
    delete inFlight.current[itemId];
    // Edited while saving: save again so the newest values are what's stored
    if ((versions.current[itemId] ?? 0) !== version) return saveRow(itemId);
    return ok;
  }

  // Inspector confirms a line as it stands — typically everything arrived as
  // expected, so there's no number to change that would otherwise save it.
  function markInspected(itemId: string) {
    touch(touchedAt.current, itemId);
    void saveRow(itemId, true);
  }

  const untouchedIds = pl.items.map((i) => i.id).filter((id) => {
    const r = rows[id];
    return r && !r.inspectedByName && !r.dirty && !r.saving;
  });
  const [markingAll, setMarkingAll] = useState(false);
  async function markAllUntouched() {
    setMarkingAll(true);
    let failed = 0;
    for (const id of untouchedIds) {
      touch(touchedAt.current, id);
      if (!(await saveRow(id, true))) failed++;
    }
    setMarkingAll(false);
    if (failed) toast.error(`${failed} line${failed > 1 ? "s" : ""} couldn't be saved — see the lines marked "Not saved"`);
    else toast.success("Lines marked as received in full");
  }

  // Saves whatever is still pending; false if any line couldn't be saved.
  async function flushSaves(): Promise<boolean> {
    const ids = Object.keys(rowsRef.current).filter((id) => rowsRef.current[id].dirty || inFlight.current[id]);
    const results = await Promise.all(ids.map((id) => saveRow(id)));
    return results.every(Boolean);
  }

  // Leaving with edits that haven't reached the server yet
  const hasUnsaved = Object.values(rows).some((r) => r.dirty || r.saving);
  useEffect(() => {
    if (!hasUnsaved) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsaved]);

  async function goBack() {
    if (!(await flushSaves()) && !confirm("Some lines aren't saved. Leave anyway?")) return;
    navigateBack(router, backUrl);
  }

  function handleFocusRow(itemId: string) {
    focusedItemIdRef.current = itemId;
  }
  function handleBlurRow(itemId: string) {
    if (focusedItemIdRef.current === itemId) focusedItemIdRef.current = null;
    saveRow(itemId);
  }

  // Poll every few seconds so everyone currently inspecting this packing
  // list sees each other's line-by-line progress. Qty/notes and photos sync
  // independently: qty/notes only apply once strictly newer than what's
  // local and never while the local user is focused in or mid-save on that
  // row; photos are purely additive from other users so they always adopt
  // the server's list except mid-upload, where local optimistic state is
  // briefly ahead of what the poll can see (adding a photo doesn't bump
  // draftInspectedAt, so it can't ride the same newer-than-local timestamp gate).
  useEffect(() => {
    const interval = setInterval(async () => {
      try {
        const startedAt = nowMs();
        const states = await getInspectionLineStates(pl.id);
        setRows((prev) => {
          const next = { ...prev };
          for (const s of states) {
            const local = next[s.packingListItemId];
            if (!local) continue;
            // Changed here after this poll was sent — its data for the line
            // is older than what's on screen; the next poll catches up.
            if ((touchedAt.current[s.packingListItemId] ?? 0) >= startedAt) continue;
            let updated = local;

            if (!local.uploadingReturnPhotos && !local.uploadingRepairPhotos && !local.uploadingAcceptPhotos) {
              updated = { ...updated, photos: s.photos };
            }

            // Approval is a separate action from editing qty/notes — always
            // adopt the server's latest decision so an approve/reject from
            // someone else shows up immediately, even mid-edit on this row.
            if (!local.approving) {
              updated = {
                ...updated,
                approvalStatus: s.approvalStatus,
                approvalNotes: s.approvalNotes,
                approvedByName: s.approvedByName,
                approvedAt: s.approvedAt ? new Date(s.approvedAt).toISOString() : null,
              };
            }

            if (focusedItemIdRef.current !== s.packingListItemId && !local.dirty && !local.saving) {
              const serverAt = s.inspectedAt ? new Date(s.inspectedAt).getTime() : 0;
              const localAt = local.inspectedAt ? new Date(local.inspectedAt).getTime() : 0;
              if (serverAt > localAt) {
                updated = {
                  ...updated,
                  qtyReceived: s.draftQtyReceived ?? updated.qtyReceived,
                  qtyReturn: s.draftQtyReturn ?? "0",
                  qtyRepair: s.draftQtyRepair ?? "0",
                  returnNotes: s.draftReturnNotes ?? "",
                  repairNotes: s.draftRepairNotes ?? "",
                  acceptNotes: s.draftAcceptNotes ?? "",
                  showAcceptRemark: updated.showAcceptRemark || !!s.draftAcceptNotes,
                  inspectedByName: s.inspectedByName,
                  inspectedById: s.inspectedById,
                  inspectedAt: s.inspectedAt ? new Date(s.inspectedAt).toISOString() : updated.inspectedAt,
                };
              }
            }

            if (updated !== local) next[s.packingListItemId] = updated;
          }
          return next;
        });
      } catch {
        // Silent — a missed poll just means we retry in another interval tick.
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [pl.id]);

  async function handleApprove(itemId: string, decision: "approved" | "rejected", notes?: string) {
    setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], approving: true } }));
    try {
      const result = await approveInspectionLine(itemId, decision, notes);
      if (result.error !== undefined) throw new Error(result.error);
      touch(touchedAt.current, itemId);
      setRows((prev) => ({
        ...prev,
        [itemId]: {
          ...prev[itemId],
          approving: false,
          showRejectNote: false,
          approvalStatus: decision,
          approvalNotes: notes || null,
          approvedByName: result.approvedByName,
          approvedAt: new Date(result.approvedAt).toISOString(),
        },
      }));
      toast.success(decision === "approved" ? "Item approved" : "Item rejected");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't record decision");
      setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], approving: false } }));
    }
  }

  async function handlePhotoUpload(itemId: string, category: InspectionPhotoCategory, fileList: FileList) {
    const files = Array.from(fileList);
    const validFiles: File[] = [];
    for (const file of files) {
      const err = inspectionMediaProblem(file);
      if (err) toast.error(`${file.name}: ${err}`);
      else validFiles.push(file);
    }
    if (validFiles.length === 0) return;

    const uploadingKey = category === "return" ? "uploadingReturnPhotos" : category === "repair" ? "uploadingRepairPhotos" : "uploadingAcceptPhotos";
    setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], [uploadingKey]: true } }));
    let failCount = 0;
    for (const file of validFiles) {
      try {
        const { key, uploadUrl } = await getInspectionPhotoUploadUrl(itemId, file.name, category);
        const isVideo = mediaKindOf(file.name) === "video";
        const toastId = isVideo ? toast.loading(`Uploading ${file.name}… 0%`) : undefined;
        try {
          await putWithProgress(uploadUrl, file, (pct) => { if (toastId !== undefined) toast.loading(`Uploading ${file.name}… ${pct}%`, { id: toastId }); });
        } finally {
          if (toastId !== undefined) toast.dismiss(toastId);
        }
        const photo = await addInspectionPhoto(itemId, key, category);
        setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], photos: [...prev[itemId].photos, photo] } }));
      } catch (e) {
        failCount++;
        toast.error(`${file.name}: ${uploadErrorMessage(e)}`);
      }
    }
    setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], [uploadingKey]: false } }));
    if (failCount === 0) {
      const videos = validFiles.filter((f) => mediaKindOf(f.name) === "video").length;
      const photos = validFiles.length - videos;
      const parts = [photos ? `${photos} photo${photos > 1 ? "s" : ""}` : "", videos ? `${videos} video${videos > 1 ? "s" : ""}` : ""].filter(Boolean);
      toast.success(`${parts.join(" and ")} added`);
    }
  }

  async function handlePhotoDelete(itemId: string, photoId: string) {
    setRows((prev) => ({ ...prev, [itemId]: { ...prev[itemId], photos: prev[itemId].photos.filter((p) => p.id !== photoId) } }));
    try {
      await deleteInspectionPhoto(photoId);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't delete it");
    }
  }

  // Step 1 of completing: save every line, then show the review dialog —
  // completing books stock and goods receipts, so the unusual lines get one
  // last look before anything is written.
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (completeBlocker) { toast.error(completeBlocker); return; }

    setCompleting(true);
    // Flush any edits still pending debounce so completion reflects the
    // very latest keystrokes, not a stale autosave from a few hundred ms ago.
    const saved = await flushSaves().catch(() => false);
    setCompleting(false);
    if (!saved) {
      toast.error("Some lines couldn't be saved — fix the lines marked \"Not saved\" first");
      return;
    }
    setReviewChecked(false);
    setReviewOpen(true);
  }

  // Step 2: the user has looked over the review and confirmed
  async function confirmComplete() {
    setCompleting(true);
    try {
      const result = await submitFn(pl.id, {
        receivedDate: new Date(receivedDate),
        notes: notes || undefined,
      });
      if (result.error !== undefined) {
        toast.error(result.error, { duration: 10000 });
        setCompleting(false);
        return;
      }
      toast.success("Inspection recorded");
      router.push(backUrl);
    } catch (e) {
      // The call itself failed: no connection, a timeout, or a page left open across an update
      console.error(e);
      toast.error("Couldn't reach the server. Reload the page and check whether the inspection was completed before trying again.", { duration: 10000 });
      setCompleting(false);
    }
  }

  const byPo = pl.items.reduce<Record<string, typeof pl.items>>((acc, item) => {
    (acc[item.purchaseOrderId] ??= []).push(item);
    return acc;
  }, {});

  // Lines received short of what was expected, in the order they appear on screen
  const shortItems = Object.values(byPo).flat().flatMap((item) => {
    const row = rows[item.id];
    if (!row) return [];
    const shortBy = Math.max(0, (parseFloat(item.qtyExpected) || 0) - (parseFloat(row.qtyReceived) || 0));
    return shortBy > 0 ? [{ id: item.id, label: item.productCode || item.description || "item", shortBy, uom: item.uom || "" }] : [];
  });
  function jumpToNextShort() {
    if (shortItems.length === 0) return;
    const cur = shortCursorRef.current ? shortItems.findIndex((x) => x.id === shortCursorRef.current) : -1;
    const next = shortItems[(cur + 1) % shortItems.length];
    shortCursorRef.current = next.id;
    focusItem(next.id);
  }

  // Mirrors the server's own gate in applyPackingListInspection — every line
  // needs an approval before completion is allowed, so the button reflects
  // that up front instead of only failing after a click.
  const totalItems = pl.items.length;
  const approvedItems = pl.items.filter((i) => rows[i.id]?.approvalStatus === "approved").length;
  const allApproved = approvedItems >= totalItems;
  // An add/remove-lines request waiting for approval blocks completion (the server refuses too)
  const pendingRevision = (plAll.revisions ?? []).find((r) => r.status === "pending");
  const completeBlocker = !allApproved
    ? `${totalItems - approvedItems} of ${totalItems} item${totalItems !== 1 ? "s" : ""} still need approval before the inspection can be completed`
    : pendingRevision
      ? "A change to this packing list's lines is waiting for approval. Approve or reject it first"
      : !receivedDate ? "Received date is required" : null;

  // Lines worth a second look before completing, in on-screen order
  const reviewLines = Object.entries(byPo)
    .sort(([a], [b]) => comparePoNo(poLabel(a), poLabel(b)))
    .flatMap(([poId, items]) => items.flatMap((item) => {
      const row = rows[item.id];
      if (!row) return [];
      const expected = parseFloat(item.qtyExpected) || 0;
      const received = parseFloat(row.qtyReceived) || 0;
      const ret = parseFloat(row.qtyReturn) || 0;
      const repair = parseFloat(row.qtyRepair) || 0;
      const accepted = Math.max(0, received - ret);
      const overPo = item.history ? item.history.otherAccepted + accepted - item.history.poQty : 0;
      const flags: { label: string; tone: "red" | "amber" }[] = [];
      if (received > expected + 1e-9) flags.push({ label: `+${+(received - expected).toFixed(3)} more than expected`, tone: "amber" });
      if (received + 1e-9 < expected) flags.push({ label: `Short ${+(expected - received).toFixed(3)}`, tone: "red" });
      if (overPo > 1e-9) flags.push({ label: `Over PO by ${+overPo.toFixed(3)}`, tone: "amber" });
      if (ret > 0) flags.push({ label: `Return ${ret}`, tone: "red" });
      if (repair > 0) flags.push({ label: `Repair ${repair}`, tone: "amber" });
      if (flags.length === 0) return [];
      return [{ id: item.id, po: poLabel(poId), lineNo: item.poLineNo, code: item.productCode || item.description || "item", uom: item.uom || "", expected, received, ret, repair, flags }];
    }));
  const reviewTotals = pl.items.map((i) => rows[i.id]).filter(Boolean).reduce(
    (t, r) => ({ received: t.received + (parseFloat(r.qtyReceived) || 0), ret: t.ret + (parseFloat(r.qtyReturn) || 0) }),
    { received: 0, ret: 0 },
  );

  return (
    <div className="p-6 space-y-6">
      <PageHeader
        title={`Inspect ${pl.packingListNo}`}
        description={`Mark what actually arrived, in what condition, and where any damaged units go next${organizationName ? ` · ${organizationName}` : ""}`}
        action={
          <Button variant="outline" size="sm" onClick={goBack} className="gap-1.5">
            <ArrowLeftIcon className="w-3.5 h-3.5" /> Back
          </Button>
        }
      />

      <form onSubmit={handleSubmit} className="space-y-5">

        <section className="border border-border rounded-xl p-4 space-y-4 max-w-3xl">
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Receipt Details</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Received Date <span className="text-destructive">*</span></label>
              <Input type="date" value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} className="h-9 text-sm" required />
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium">Notes</label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Inspection remarks…" className="text-sm resize-none" rows={2} />
          </div>
          <p className="text-[11px] text-muted-foreground">
            Each line below saves automatically as you edit it — several people can inspect different lines of this packing list at the same time.
          </p>
        </section>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] border border-border rounded-lg px-3 py-2">
          <span className="font-medium text-foreground">Row color</span>
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className={cn("w-2.5 h-2.5 rounded-sm shrink-0", NOT_INSPECTED_DOT)} />
            Not yet inspected
          </span>
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className={cn("w-2.5 h-2.5 rounded-sm shrink-0", ROW_STATE_STYLES.pending.dot)} />
            Awaiting approval
          </span>
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className={cn("w-2.5 h-2.5 rounded-sm shrink-0", ROW_STATE_STYLES.approved.dot)} />
            Approved
          </span>
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className={cn("w-2.5 h-2.5 rounded-sm shrink-0", ROW_STATE_STYLES.rejected.dot)} />
            Rejected
          </span>
        </div>

        {shortItems.length > 0 && (
          <div className="border-2 border-red-400 dark:border-red-700 bg-red-50 dark:bg-red-950/30 rounded-lg px-4 py-3 space-y-2">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span className="flex items-center gap-2 text-sm font-semibold text-red-700 dark:text-red-400">
                <AlertTriangleIcon className="w-4 h-4 shrink-0" />
                {shortItems.length} item{shortItems.length !== 1 ? "s" : ""} received short of what was expected
              </span>
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs gap-1.5 shrink-0 border-red-300 text-red-700 hover:text-red-700 dark:border-red-700 dark:text-red-400" onClick={jumpToNextShort}>
                Go to next short item <ArrowRightIcon className="w-3 h-3" />
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {shortItems.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  onClick={() => { shortCursorRef.current = x.id; focusItem(x.id); }}
                  className="inline-flex items-center gap-1.5 text-[11px] px-2 py-1 rounded-md bg-white dark:bg-background border border-red-300 dark:border-red-800 hover:bg-red-100 dark:hover:bg-red-950/50 transition-colors"
                >
                  <span className="font-mono font-medium truncate max-w-48">{x.label}</span>
                  <span className="font-bold text-red-600 dark:text-red-400 tabular-nums">short {x.shortBy} {x.uom}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {untouchedIds.length > 0 && (
          <div className="flex items-center justify-between gap-3 border border-border bg-muted/30 rounded-lg px-3 py-2">
            <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <ClipboardCheckIcon className="w-3.5 h-3.5 shrink-0" />
              {untouchedIds.length} line{untouchedIds.length !== 1 ? "s" : ""} not inspected yet. If they arrived exactly as expected, mark them in one go.
            </span>
            <Button type="button" size="sm" variant="outline" className="h-7 text-xs gap-1.5 shrink-0" disabled={markingAll} onClick={markAllUntouched}>
              {markingAll ? <LoaderIcon className="w-3 h-3 animate-spin" /> : <CheckIcon className="w-3 h-3" />}
              Mark all as received in full
            </Button>
          </div>
        )}

        {canApprove && pendingApprovableIds.length > 0 && (
          <div className="flex items-center justify-between gap-3 border border-amber-200 dark:border-amber-800/50 bg-amber-50/50 dark:bg-amber-950/15 rounded-lg px-3 py-2">
            <span className="flex items-center gap-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
              <ShieldQuestionIcon className="w-3.5 h-3.5 shrink-0" />
              {pendingApprovableIds.length} item{pendingApprovableIds.length !== 1 ? "s" : ""} awaiting your approval
            </span>
            <Button type="button" size="sm" variant="outline" className="h-7 text-xs gap-1.5 shrink-0" onClick={reviewNextPending}>
              Review next <ArrowRightIcon className="w-3 h-3" />
            </Button>
          </div>
        )}

        {Object.entries(byPo).sort(([a], [b]) => comparePoNo(poLabel(a), poLabel(b))).map(([poId, items], poIndex) => {
          const color = PO_COLORS[poIndex % PO_COLORS.length];
          return (
          <section key={poId} className={cn("border rounded-xl overflow-hidden", color.border, color.bg)}>
            <div className={cn("px-4 py-2 text-xs font-semibold text-muted-foreground uppercase tracking-wide font-mono", color.header)}>
              {poLabel(poId)}
            </div>
            <div className="overflow-x-auto p-4 pt-3">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="text-right pb-2 pr-2 w-8">#</th>
                    {showSourcing && (
                      <>
                        <th className="text-left pb-2 pr-3 w-24">Design Brand</th>
                        <th className="text-left pb-2 pr-3 w-20">Design Code</th>
                      </>
                    )}
                    <th className="text-left pb-2 pr-3 w-20">Emboss Code</th>
                    <th className="text-left pb-2 pr-3">Description</th>
                    <th className="text-left pb-2 pr-3 w-10">Img</th>
                    <th className="text-left pb-2 pr-3 w-60">Quantities</th>
                    <th className="text-left pb-2 pr-3 w-56 border-l border-border/60 pl-3">Inspection &amp; Approval</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, itemIndex) => {
                    const row = rows[item.id] ?? initialRow(item);
                    const received = parseFloat(row.qtyReceived) || 0;
                    const ret = parseFloat(row.qtyReturn) || 0;
                    const repair = parseFloat(row.qtyRepair) || 0;
                    // In-house repair still counts as accepted stock — only a
                    // return to the supplier actually reduces what's accepted.
                    const accepted = Math.max(0, received - ret);
                    const overCommitted = ret + repair > received + 1e-9;
                    const expected = parseFloat(item.qtyExpected) || 0;
                    const shortfall = Math.max(0, expected - received);
                    const isOwnInspection = !!row.inspectedById && row.inspectedById === currentUserId;
                    const canApproveThisRow = canApprove && (!isOwnInspection || selfApprovalAllowed);
                    return (
                      <tr
                        key={item.id}
                        ref={(el) => { rowEls.current[item.id] = el; }}
                        className={cn(
                          "border-b border-border/40 last:border-b-0 align-top transition-colors duration-300",
                          rowStateClasses(row.approvalStatus, itemIndex % 2 === 1, color.stripe, flashItemId === item.id, shortfall > 0 || ret > 0, repair > 0),
                        )}
                      >
                        <td className="py-2.5 pr-2 text-right text-muted-foreground/70 tabular-nums align-top">{item.poLineNo ?? itemIndex + 1}</td>
                        {showSourcing && (
                          <>
                            <td className="py-2.5 pr-3 align-top">
                              {item.designBrandName?.trim() ? (
                                <div className="flex flex-col gap-0.5">
                                  <span className="text-muted-foreground">{item.designBrandName}</span>
                                  {item.designBrandSource === "catalog" ? (
                                    <span className="inline-flex items-center gap-1 w-fit text-[9px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800">
                                      <DatabaseIcon className="w-2.5 h-2.5 shrink-0" />from catalogue
                                    </span>
                                  ) : item.designBrandSource === "user" && (
                                    <span className="inline-flex items-center gap-1 w-fit text-[9px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                                      <PencilIcon className="w-2.5 h-2.5 shrink-0" />{item.oemEditedBy ? `${item.oemEditedBy} edited SPO` : "edited SPO"}
                                    </span>
                                  )}
                                </div>
                              ) : item.sourcingType === "oem" ? (
                                <span className="text-destructive">missing</span>
                              ) : "—"}
                            </td>
                            <td className="py-2.5 pr-3 align-top">
                              {item.designBrandCode?.trim() ? (
                                <div className="flex flex-col gap-0.5">
                                  <span className="font-mono text-muted-foreground">{item.designBrandCode}</span>
                                  <span className="inline-flex items-center gap-1 w-fit text-[9px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                                    <PencilIcon className="w-2.5 h-2.5 shrink-0" />{item.oemEditedBy ? `${item.oemEditedBy} edited SPO` : "edited SPO"}
                                  </span>
                                </div>
                              ) : item.sourcingType === "oem" ? (
                                <span className="font-sans text-destructive">missing</span>
                              ) : "—"}
                            </td>
                          </>
                        )}
                        <td className="py-2.5 pr-3 align-top">
                          <div className="flex flex-col gap-0.5">
                            <span className="font-mono text-muted-foreground">{item.productCode || "—"}</span>
                            {showSourcing && item.sourcingType && (
                              <span className={cn(
                                "inline-block w-fit text-[9px] px-1.5 py-0.5 rounded-md border font-medium",
                                item.sourcingType === "oem"
                                  ? "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-400 dark:border-purple-800"
                                  : "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800",
                              )}>
                                {item.sourcingType === "oem" ? "OEM" : "Trading"}
                              </span>
                            )}
                            {showSourcing && item.sourcingType === "oem" && (
                              item.privateLabelCode?.trim() && item.privateLabelCode !== item.productCode ? (
                                <div className="flex flex-col gap-0.5">
                                  <span className="font-mono text-[9px] text-muted-foreground">Emboss: {item.privateLabelCode}</span>
                                  {item.privateLabelSource === "catalog" ? (
                                    <span className="inline-flex items-center gap-1 w-fit text-[9px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800">
                                      <DatabaseIcon className="w-2.5 h-2.5 shrink-0" />from catalogue
                                    </span>
                                  ) : item.privateLabelSource === "auto" ? (
                                    <span className="inline-flex items-center gap-1 w-fit text-[9px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800">
                                      <LinkIcon className="w-2.5 h-2.5 shrink-0" />from Code
                                    </span>
                                  ) : item.privateLabelSource === "user" && (
                                    <span className="inline-flex items-center gap-1 w-fit text-[9px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                                      <PencilIcon className="w-2.5 h-2.5 shrink-0" />{item.oemEditedBy ? `${item.oemEditedBy} edited SPO` : "edited SPO"}
                                    </span>
                                  )}
                                </div>
                              ) : !item.privateLabelCode?.trim() ? (
                                <span className="text-[9px] text-destructive">emboss code missing</span>
                              ) : null
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3">
                          {shortfall > 0 && (
                            <span className="inline-flex items-center gap-1 mb-1.5 text-[11px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-md bg-red-600 text-white">
                              <AlertTriangleIcon className="w-3 h-3 shrink-0" /> Short {shortfall} {item.uom || ""}
                            </span>
                          )}
                          {(item.setGroupLabel || item.customerPoNo || item.customerOrganization || item.customerName) && (
                            <div className="flex flex-wrap gap-1 mb-1">
                              {item.setGroupLabel && (
                                <span className="inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded-md bg-teal-50 dark:bg-teal-900/20 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800">
                                  <TagIcon className="w-2.5 h-2.5 shrink-0" />{item.setGroupLabel}
                                </span>
                              )}
                              {item.customerPoNo && (
                                <span className="inline-flex items-center text-[9px] font-mono font-medium px-1.5 py-0.5 rounded-md border bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800">
                                  {item.customerPoNo}
                                </span>
                              )}
                              {item.customerOrganization && (
                                <span className="inline-flex items-center text-[9px] px-1.5 py-0.5 rounded-md bg-violet-50 dark:bg-violet-900/20 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800">
                                  {item.customerOrganization}
                                </span>
                              )}
                              {item.customerName && (
                                <span className="inline-flex items-center text-[9px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">
                                  {item.customerName}
                                </span>
                              )}
                            </div>
                          )}
                          <div className="mb-1 flex flex-wrap items-center gap-1"><PoBadge label={poLabel(poId)} color={color} /><LineIssueChips short={shortfall} ret={ret} repair={repair} /></div>
                          <ReplacementChips replacements={item.replacements ?? []} />
                          <ReceiptHistoryChips history={item.history} thisQty={accepted} received={received} expected={expected} uom={item.uom} />
                          <div>{item.description || "—"}</div>
                          {item.descriptionSource === "product" && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[9px] px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800">
                              <DatabaseIcon className="w-2.5 h-2.5 shrink-0" />from catalogue
                            </span>
                          )}
                          {item.descriptionSource === "pr" && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[9px] px-1.5 py-0.5 rounded-md bg-green-50 text-green-700 border border-green-200 dark:bg-green-950/40 dark:text-green-400 dark:border-green-800">
                              <ClipboardListIcon className="w-2.5 h-2.5 shrink-0" />from purchase requisition
                            </span>
                          )}
                          {item.isAdditional && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[9px] px-1.5 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200 dark:bg-purple-950/40 dark:text-purple-400 dark:border-purple-800">
                              <PlusIcon className="w-2.5 h-2.5 shrink-0" />additional row
                            </span>
                          )}
                          {item.editedBy && (
                            <span className="flex items-center gap-1 w-fit mt-0.5 text-[9px] px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                              <PencilIcon className="w-2.5 h-2.5 shrink-0" />{item.editedBy} edited SPO
                            </span>
                          )}

                          {ret > 0 && (
                            <div className="mt-1.5 flex flex-col gap-1.5 border border-red-200 dark:border-red-800 bg-red-50/50 dark:bg-red-950/20 rounded-md p-2">
                              <div className="flex items-center gap-1 text-[10px] text-red-700 dark:text-red-400 font-medium">
                                <AlertTriangleIcon className="w-3 h-3 shrink-0" /> {ret} {item.uom || ""} return to supplier
                              </div>
                              <Input
                                value={row.returnNotes}
                                onFocus={() => handleFocusRow(item.id)}
                                onChange={(e) => updateRow(item.id, { returnNotes: e.target.value })}
                                onBlur={() => handleBlurRow(item.id)}
                                placeholder="Notes (optional)"
                                className="h-7 text-[11px]"
                              />
                              <InspectionPhotoStrip
                                photos={row.photos.filter((p) => p.category === "return")}
                                uploading={row.uploadingReturnPhotos}
                                onUpload={(files) => handlePhotoUpload(item.id, "return", files)}
                                onDelete={(photoId) => handlePhotoDelete(item.id, photoId)}
                              />
                            </div>
                          )}
                          {repair > 0 && (
                            <div className="mt-1.5 flex flex-col gap-1.5 border border-orange-200 dark:border-orange-800 bg-orange-50/50 dark:bg-orange-950/20 rounded-md p-2">
                              <div className="flex items-center gap-1 text-[10px] text-orange-700 dark:text-orange-400 font-medium">
                                <AlertTriangleIcon className="w-3 h-3 shrink-0" /> {repair} {item.uom || ""} in-house repair
                              </div>
                              <Input
                                value={row.repairNotes}
                                onFocus={() => handleFocusRow(item.id)}
                                onChange={(e) => updateRow(item.id, { repairNotes: e.target.value })}
                                onBlur={() => handleBlurRow(item.id)}
                                placeholder="Notes (optional)"
                                className="h-7 text-[11px]"
                              />
                              <InspectionPhotoStrip
                                photos={row.photos.filter((p) => p.category === "repair")}
                                uploading={row.uploadingRepairPhotos}
                                onUpload={(files) => handlePhotoUpload(item.id, "repair", files)}
                                onDelete={(photoId) => handlePhotoDelete(item.id, photoId)}
                              />
                            </div>
                          )}
                          {row.showAcceptRemark || row.acceptNotes || row.photos.some((p) => p.category === "accept") ? (
                            <div className="mt-1.5 flex flex-col gap-1.5 border border-green-200 dark:border-green-800 bg-green-50/50 dark:bg-green-950/20 rounded-md p-2">
                              <div className="flex items-center gap-1 text-[10px] text-green-700 dark:text-green-400 font-medium">
                                <CheckIcon className="w-3 h-3 shrink-0" /> Accepted with remark
                              </div>
                              <Input
                                value={row.acceptNotes}
                                onFocus={() => handleFocusRow(item.id)}
                                onChange={(e) => updateRow(item.id, { acceptNotes: e.target.value })}
                                onBlur={() => handleBlurRow(item.id)}
                                placeholder="Remark — the item is still accepted"
                                className="h-7 text-[11px]"
                              />
                              <InspectionPhotoStrip
                                photos={row.photos.filter((p) => p.category === "accept")}
                                uploading={row.uploadingAcceptPhotos}
                                onUpload={(files) => handlePhotoUpload(item.id, "accept", files)}
                                onDelete={(photoId) => handlePhotoDelete(item.id, photoId)}
                              />
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setRows((prev) => ({ ...prev, [item.id]: { ...prev[item.id], showAcceptRemark: true } }))}
                              className="mt-1.5 inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground"
                            >
                              <PlusIcon className="w-3 h-3 shrink-0" /> Remark / attach photo or video
                            </button>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          <ItemImageThumb imageUrl={item.imageUrl} productCode={item.productCode} designBrandCode={item.designBrandCode} />
                        </td>
                        <td className="py-2.5 pr-3 align-top w-60">
                          <div className="flex flex-col gap-1">
                            <div className="grid grid-cols-[3.5rem_1fr] gap-x-2 gap-y-1 items-center text-[11px]">
                              {item.history && (
                                <>
                                  <span className="text-muted-foreground" title="Total quantity on the PO line">Ordered</span>
                                  <span className="text-right tabular-nums text-muted-foreground">{item.history.poQty} {item.uom || ""}</span>
                                </>
                              )}
                              <span className="text-muted-foreground" title="Quantity on this packing list">This PL</span>
                              <span className="text-right tabular-nums text-muted-foreground">{item.qtyExpected} {item.uom || ""}</span>

                              <span className="text-muted-foreground">Received</span>
                              <Input
                                type="number" min="0" step="any"
                                value={row.qtyReceived}
                                onFocus={() => handleFocusRow(item.id)}
                                onChange={(e) => updateRow(item.id, { qtyReceived: e.target.value })}
                                onBlur={() => handleBlurRow(item.id)}
                                className={cn("h-6 text-[11px] text-right tabular-nums w-full px-1.5", shortfall > 0 && "border-red-500 bg-red-50 dark:bg-red-950/30 focus-visible:ring-red-500")}
                              />

                              <span className="text-muted-foreground">Return</span>
                              <Input
                                type="number" min="0" step="any"
                                value={row.qtyReturn}
                                onFocus={() => handleFocusRow(item.id)}
                                onChange={(e) => updateRow(item.id, { qtyReturn: e.target.value })}
                                onBlur={() => handleBlurRow(item.id)}
                                className={cn("h-6 text-[11px] text-right tabular-nums w-full px-1.5", overCommitted && "border-destructive focus-visible:ring-destructive")}
                              />

                              <span className="text-muted-foreground">Repair</span>
                              <Input
                                type="number" min="0" step="any"
                                value={row.qtyRepair}
                                onFocus={() => handleFocusRow(item.id)}
                                onChange={(e) => updateRow(item.id, { qtyRepair: e.target.value })}
                                onBlur={() => handleBlurRow(item.id)}
                                className={cn("h-6 text-[11px] text-right tabular-nums w-full px-1.5", overCommitted && "border-destructive focus-visible:ring-destructive")}
                              />
                            </div>

                            {shortfall > 0 && (
                              <p className="text-xs font-bold text-red-600 dark:text-red-400 text-right bg-red-100 dark:bg-red-950/40 rounded px-1.5 py-0.5">
                                SHORT by {shortfall} {item.uom || ""}
                              </p>
                            )}

                            <div className="flex items-center justify-between text-[11px] font-medium text-green-600 dark:text-green-400 border-t border-border/40 pt-1 mt-0.5">
                              <span className="flex items-center gap-1">
                                {accepted > 0 && <CheckIcon className="w-3 h-3 shrink-0" />}
                                Accepted
                              </span>
                              <span className="tabular-nums">{accepted}</span>
                            </div>
                            <PoLineLedger history={item.history} thisQty={accepted} current={{ packingListNo: pl.packingListNo, received, returned: ret }} uom={item.uom} />
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 pl-3 border-l border-border/60 align-top w-56">
                          <div className="flex flex-col gap-1.5 text-[10px]">
                            {row.saving ? (
                              <span className="flex items-center gap-1 text-blue-600 dark:text-blue-400">
                                <LoaderIcon className="w-2.5 h-2.5 shrink-0 animate-spin" />Saving…
                              </span>
                            ) : row.saveError ? (
                              <span className="flex flex-col gap-1 text-red-600 dark:text-red-400">
                                <span className="font-medium">Not saved — {row.saveError}</span>
                                <button type="button" onClick={() => saveRow(item.id, true)} className="w-fit px-1.5 py-0.5 rounded-md border border-red-200 dark:border-red-800 hover:bg-red-50 dark:hover:bg-red-900/20">
                                  Try again
                                </button>
                              </span>
                            ) : row.dirty ? (
                              <span className="text-amber-600 dark:text-amber-400">Unsaved…</span>
                            ) : !row.inspectedByName ? (
                              <span className="flex flex-col gap-1">
                                <span className="inline-flex items-center gap-1 w-fit px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border/60">
                                  Not yet inspected
                                </span>
                                <button
                                  type="button"
                                  onClick={() => markInspected(item.id)}
                                  className="inline-flex items-center gap-1 w-fit px-1.5 py-0.5 rounded-md border border-green-200 dark:border-green-800 text-green-700 dark:text-green-400 hover:bg-green-50 dark:hover:bg-green-900/20 transition-colors"
                                  title="Save this line as it stands — e.g. everything arrived as expected"
                                >
                                  <CheckIcon className="w-3 h-3 shrink-0" /> Mark inspected
                                </button>
                              </span>
                            ) : (
                              <>
                                <div className="flex items-center gap-1 text-muted-foreground">
                                  <UserIcon className="w-3 h-3 shrink-0" />
                                  <span className="font-medium text-foreground">{row.inspectedByName}</span>
                                  {row.inspectedAt && (
                                    <span>· {fmtLineTime(row.inspectedAt)}</span>
                                  )}
                                </div>

                                <div className="flex flex-col gap-1.5 border-t border-border/40 pt-1.5">
                                  {row.approvalStatus === "approved" ? (
                                    <span className="inline-flex items-center gap-1 w-fit font-medium px-1.5 py-0.5 rounded-md bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 border border-green-200 dark:border-green-800">
                                      <ShieldCheckIcon className="w-3 h-3 shrink-0" />
                                      Approved{row.approvedByName ? ` by ${row.approvedByName}` : ""}
                                      {row.approvedAt && ` · ${fmtLineTime(row.approvedAt)}`}
                                    </span>
                                  ) : row.approvalStatus === "rejected" ? (
                                    <span className="inline-flex items-center gap-1 w-fit font-medium px-1.5 py-0.5 rounded-md bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-800">
                                      <ShieldXIcon className="w-3 h-3 shrink-0" />
                                      Rejected{row.approvedByName ? ` by ${row.approvedByName}` : ""}
                                      {row.approvedAt && ` · ${fmtLineTime(row.approvedAt)}`}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 w-fit font-medium px-1.5 py-0.5 rounded-md bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800">
                                      <ShieldQuestionIcon className="w-3 h-3 shrink-0" />
                                      Awaiting approval
                                    </span>
                                  )}
                                  {row.approvalStatus === "rejected" && row.approvalNotes && (
                                    <p className="text-red-700 dark:text-red-400 italic">&ldquo;{row.approvalNotes}&rdquo;</p>
                                  )}

                                  {canApproveThisRow && (
                                    <div className="flex items-center gap-1">
                                      {row.approvalStatus !== "approved" && (
                                        <button
                                          type="button"
                                          disabled={row.approving}
                                          onClick={() => handleApprove(item.id, "approved")}
                                          className="px-1.5 py-0.5 rounded-md border border-green-200 dark:border-green-800 text-green-700 dark:text-green-400 hover:bg-green-50 dark:hover:bg-green-900/20 disabled:opacity-40 transition-colors"
                                        >
                                          {row.approving ? "…" : row.approvalStatus === "rejected" ? "Reverse to approve" : "Approve"}
                                        </button>
                                      )}
                                      {row.approvalStatus !== "rejected" && (
                                        <button
                                          type="button"
                                          disabled={row.approving}
                                          onClick={() => setRows((prev) => ({ ...prev, [item.id]: { ...prev[item.id], showRejectNote: !prev[item.id].showRejectNote } }))}
                                          className="px-1.5 py-0.5 rounded-md border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-40 transition-colors"
                                        >
                                          {row.approvalStatus === "approved" ? "Reverse to reject" : "Reject"}
                                        </button>
                                      )}
                                    </div>
                                  )}
                                  {canApprove && !canApproveThisRow && (
                                    <span className="text-muted-foreground italic">Needs a different approver — you inspected this line</span>
                                  )}

                                  {row.showRejectNote && (
                                    <RejectNoteBox
                                      onConfirm={(notes) => handleApprove(item.id, "rejected", notes)}
                                      onCancel={() => setRows((prev) => ({ ...prev, [item.id]: { ...prev[item.id], showRejectNote: false } }))}
                                    />
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
          );
        })}

        {pendingRevision && (
          <p className="text-[11px] text-amber-700 dark:text-amber-400 flex items-center gap-1">
            <ShieldQuestionIcon className="w-3 h-3 shrink-0" />
            A change to this packing list&apos;s lines ({pendingRevision.remove.length} to remove, {pendingRevision.add.length} to add) is waiting for approval on the packing list page — it must be approved or rejected before inspection can be completed.
          </p>
        )}
        {!allApproved && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
            <ShieldQuestionIcon className="w-3 h-3 shrink-0" />
            {approvedItems} of {totalItems} item{totalItems !== 1 ? "s" : ""} approved — every item needs approval before inspection can be completed.
          </p>
        )}

        <div className="flex gap-3">
          <Button type="submit" disabled={completing} className={cn("gap-1.5", completeBlocker && "opacity-50")} title={completeBlocker ?? undefined}>
            <ClipboardCheckIcon className="w-3.5 h-3.5" />
            {completing ? "Saving…" : "Complete Inspection"}
          </Button>
          <Button type="button" variant="outline" onClick={() => router.push(backUrl)}>
            Cancel
          </Button>
        </div>
      </form>

      <Dialog open={reviewOpen} onOpenChange={(o) => !completing && setReviewOpen(o)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Check before completing {pl.packingListNo}</DialogTitle>
            <DialogDescription>
              Completing books the stock and creates the goods receipts. Fixing a mistake afterwards needs an amendment, so check these numbers now.
            </DialogDescription>
          </DialogHeader>

          <div className="text-xs text-muted-foreground">
            {totalItems} line{totalItems !== 1 ? "s" : ""} · {+reviewTotals.received.toFixed(3)} received · {+reviewTotals.ret.toFixed(3)} to return · received on {receivedDate}
          </div>

          {reviewLines.length === 0 ? (
            <p className="text-sm rounded-md border border-green-300 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-950/30 dark:text-green-300 px-3 py-2">
              Every line was received exactly as expected, with nothing to return or repair.
            </p>
          ) : (
            <div className="max-h-[50vh] overflow-auto border rounded-md">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-background">
                  <tr className="text-muted-foreground border-b">
                    <th className="text-left py-1.5 px-2 font-medium">PO · No</th>
                    <th className="text-left py-1.5 pr-2 font-medium">Item</th>
                    <th className="text-right py-1.5 pr-2 font-medium">Exp.</th>
                    <th className="text-right py-1.5 pr-2 font-medium">Rec.</th>
                    <th className="text-right py-1.5 pr-2 font-medium">Ret.</th>
                    <th className="text-right py-1.5 pr-2 font-medium">Rep.</th>
                    <th className="text-left py-1.5 pr-2 font-medium">Check</th>
                  </tr>
                </thead>
                <tbody>
                  {reviewLines.map((l) => (
                    <tr
                      key={l.id}
                      className="border-b last:border-b-0 align-top cursor-pointer hover:bg-muted/50"
                      title="Close this and go to the line"
                      onClick={() => { setReviewOpen(false); focusItem(l.id); }}
                    >
                      <td className="py-1.5 px-2 font-mono whitespace-nowrap">{l.po}{l.lineNo != null && <> · #{l.lineNo}</>}</td>
                      <td className="py-1.5 pr-2 font-mono">{l.code}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{l.expected}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums font-semibold">{l.received}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{l.ret || "–"}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{l.repair || "–"}</td>
                      <td className="py-1.5 pr-2">
                        <div className="flex flex-wrap gap-1">
                          {l.flags.map((f) => (
                            <span
                              key={f.label}
                              className={cn(
                                "text-[10px] font-semibold px-1.5 py-0.5 rounded-md border whitespace-nowrap",
                                f.tone === "red"
                                  ? "bg-red-50 text-red-700 border-red-300 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800"
                                  : "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800",
                              )}
                            >
                              {f.label}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {reviewLines.length > 0 && (
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <input type="checkbox" checked={reviewChecked} onChange={(e) => setReviewChecked(e.target.checked)} className="mt-0.5 w-3.5 h-3.5" />
              I&apos;ve checked the {reviewLines.length} line{reviewLines.length !== 1 ? "s" : ""} above against what physically arrived.
            </label>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" disabled={completing} onClick={() => setReviewOpen(false)}>
              Back to inspection
            </Button>
            <Button
              type="button"
              size="sm"
              className={cn("gap-1.5", reviewLines.length > 0 && !reviewChecked && "opacity-50")}
              disabled={completing}
              onClick={() => {
                if (reviewLines.length > 0 && !reviewChecked) { toast.error("Tick \"I've checked the lines above\" first"); return; }
                confirmComplete();
              }}
            >
              <ClipboardCheckIcon className="w-3.5 h-3.5" />
              {completing ? "Saving…" : "Confirm & complete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
