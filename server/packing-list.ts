"use server";

import { UserError, userMessage } from "@/lib/user-error";
import { fillPackingListItemCustomers } from "@/lib/trace/item-customer";
import { extOf, mediaKindOf, inspectionMediaFilename, IMAGE_EXTS, VIDEO_EXTS, type InspectionMediaKind } from "@/lib/inspection-media";
import { db } from "@/db";
import { comparePoNo } from "@/lib/po-sort";
import {
  packingList,
  packingListItem,
  packingListCounter,
  purchaseOrder,
  purchaseOrderItem,
  goodsReceipt,
  goodsReceiptItem,
  supplier,
  user,
  member,
  organization,
  organizationProfile,
  inspectionPhoto,
  notification,
  product,
  returnReplacementAttempt,
  packingListAmendment,
  packingListRevision,
  type PackingListRevisionLine,
  purchaseRequisition,
} from "@/db/schema";
import { nanoid } from "nanoid";
import type { LabelItemData } from "@/lib/label-design";
import { buildLotNo, lotProblem } from "@/lib/lot-no";
import { eq, and, or, asc, desc, inArray, like, ne, isNull, sql } from "drizzle-orm";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { getNumberingConfig } from "@/server/document-numbering";
import { buildDocumentNo } from "@/lib/document-numbering";
import { revalidatePath } from "next/cache";
import { settleAttemptsForPackingList, closeReturnIfCovered, autoLinkReplacementsForPackingList, revertAttemptsForLine } from "@/server/replacement-attempts-core";
import { syncPoFulfillmentStatus, retryInsufficientSalesOrders } from "@/server/po-fulfillment-core";
import { createApprovedMovement } from "@/lib/inventory/create-movement";
import { MOVEMENT_TYPE, REF_TYPE } from "@/lib/inventory/constants";
import { createGoodsReceipt, type GoodsReceiptItemInput } from "@/server/goods-receipt";
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { assertSelfActionAllowed } from "@/lib/approvals/guard";
import { isSelfActionAllowed } from "@/server/approval-settings";

import { getSession, requireAccess } from "@/lib/auth/require-access";
import { getOwnerOrgIds } from "@/lib/org/owner-orgs";
const s3 = new S3Client({
  region: "auto",
  endpoint: process.env.R2_ENDPOINT!,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
});
const PROCUREMENT_DOCS_BUCKET = process.env.R2_PROCUREMENT_IMAGES_BUCKET!;
// Separate, dedicated bucket for inspection photos — distinct from the
// packing-list item images carried over from the source PO.
const ITEM_INSPECTIONS_BUCKET = process.env.R2_ITEM_INSPECTIONS_BUCKET!;

// ── Auth helpers ────────────────────────────────────────────────────────────



// For actions restricted to the organization owner regardless of any
// individually granted permission — e.g. hard-deleting a packing list.
async function requireOwner() {
  const { session, orgId, userId } = await getSession();
  const [m] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, orgId)))
    .limit(1);
  if (!m || m.role !== "owner") throw new UserError("Only the organization owner can do this");
  return { session, orgId, userId };
}


// ── Running number ──────────────────────────────────────────────────────────

async function generatePackingListNo(orgId: string): Promise<string> {
  const cfg = await getNumberingConfig(orgId, "pl");
  const year = new Date().getFullYear();
  const existing = await db
    .select()
    .from(packingListCounter)
    .where(eq(packingListCounter.organizationId, orgId))
    .limit(1);
  let nextNo: number;
  if (existing.length === 0) {
    await db.insert(packingListCounter).values({ id: nanoid(), organizationId: orgId, year, lastNumber: 1 });
    nextNo = 1;
  } else {
    const counter = existing[0];
    nextNo = counter.year === year ? counter.lastNumber + 1 : 1;
    await db
      .update(packingListCounter)
      .set({ year, lastNumber: nextNo })
      .where(eq(packingListCounter.organizationId, orgId));
  }
  return buildDocumentNo(cfg, year, nextNo);
}

// Replacement history per packing-list line: which earlier rejected units
// (and from which receipt / packing list) each line was sent to make good.
async function getReplacementsForLines(itemIds: string[]): Promise<Map<string, LineReplacement[]>> {
  const out = new Map<string, LineReplacement[]>();
  if (itemIds.length === 0) return out;
  const rows = await db
    .select({
      attemptId: returnReplacementAttempt.id,
      packingListItemId: returnReplacementAttempt.packingListItemId,
      attemptNo: returnReplacementAttempt.attemptNo,
      qtyAllocated: returnReplacementAttempt.qtyAllocated,
      status: returnReplacementAttempt.status,
      qtyGood: returnReplacementAttempt.qtyGood,
      qtyFailed: returnReplacementAttempt.qtyFailed,
      returnedQty: goodsReceiptItem.qtyReturn,
      returnReason: goodsReceiptItem.returnNotes,
      returnGrId: goodsReceipt.id,
      returnGrNo: goodsReceipt.grNo,
      sourcePackingListId: goodsReceipt.packingListId,
      returnPoNo: purchaseOrder.poNo,
    })
    .from(returnReplacementAttempt)
    .innerJoin(goodsReceiptItem, eq(returnReplacementAttempt.goodsReceiptItemId, goodsReceiptItem.id))
    .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
    .innerJoin(purchaseOrder, eq(goodsReceipt.purchaseOrderId, purchaseOrder.id))
    .where(inArray(returnReplacementAttempt.packingListItemId, itemIds))
    .orderBy(asc(returnReplacementAttempt.attemptNo));
  const srcIds = [...new Set(rows.map((r) => r.sourcePackingListId).filter((v): v is string => !!v))];
  const srcRows = srcIds.length > 0
    ? await db.select({ id: packingList.id, no: packingList.packingListNo }).from(packingList).where(inArray(packingList.id, srcIds))
    : [];
  const srcNo = new Map(srcRows.map((r) => [r.id, r.no]));
  for (const r of rows) {
    const arr = out.get(r.packingListItemId) ?? [];
    arr.push({
      attemptId: r.attemptId,
      attemptNo: r.attemptNo,
      qtyAllocated: parseFloat(r.qtyAllocated) || 0,
      status: r.status,
      qtyGood: r.qtyGood === null ? null : parseFloat(r.qtyGood) || 0,
      qtyFailed: r.qtyFailed === null ? null : parseFloat(r.qtyFailed) || 0,
      returnedQty: parseFloat(r.returnedQty ?? "0") || 0,
      returnReason: r.returnReason,
      returnGrId: r.returnGrId,
      returnGrNo: r.returnGrNo,
      returnPoNo: r.returnPoNo,
      sourcePackingListId: r.sourcePackingListId,
      sourcePackingListNo: r.sourcePackingListId ? (srcNo.get(r.sourcePackingListId) ?? null) : null,
    });
    out.set(r.packingListItemId, arr);
  }
  return out;
}

// ── Types ───────────────────────────────────────────────────────────────────

export type PackingListRow = typeof packingList.$inferSelect;
export type PackingListItemRow = typeof packingListItem.$inferSelect;
export type PackingListItemEnriched = PackingListItemRow & {
  // Line no. of the source PO item (purchase_order_item.row_no). The packing
  // list's own rowNo is only its position across ALL POs on this list, so
  // screens and printouts show this instead to match what the PO says.
  poLineNo: number | null;
  // Receipts of the same PO line outside this packing list
  history: LineReceiptHistory | null;
  imageUrl: string | null;
  draftInspectedByName: string | null;
  draftApprovedByName: string | null;
  photos: InspectionPhoto[];
  // Rejected units this line was sent to make good, with how each attempt turned out
  replacements: LineReplacement[];
  // Corrections made after the inspection was completed, oldest first
  amendments: LineAmendment[];
};

export type LineAmendment = {
  id: string;
  kind: "amend" | "remove";
  status: "pending" | "approved" | "rejected" | "cancelled";
  grNo: string | null;
  oldQtyReceived: number;
  newQtyReceived: number;
  oldQtyReturn: number;
  newQtyReturn: number;
  oldQtyRepair: number;
  newQtyRepair: number;
  stockDelta: number;
  reason: string;
  requestedById: string;
  requestedByName: string | null;
  requestedAt: Date;
  decidedByName: string | null;
  decidedAt: Date | null;
  decisionNotes: string | null;
  // Evidence the requester attached — photos/videos of a problem found
  // after inspection. Joins the line's own evidence once approved.
  photos: InspectionPhoto[];
};

export type LineReceiptHistory = {
  poQty: number;
  // Accepted units of this PO line across the receipts below
  otherAccepted: number;
  receipts: {
    grId: string;
    grNo: string;
    at: Date;
    packingListId: string | null;
    packingListNo: string | null; // null = direct GR, no packing list
    received: number;
    accepted: number;
    returned: number;
    returnReason: string | null;
    returnOpen: boolean;
    returnSentBack: boolean;
    // a replacement attempt points at this delivery's line: it was sent to make good rejected units
    isReplacement: boolean;
  }[];
};

export type LineReplacement = {
  attemptId: string;
  attemptNo: number;
  qtyAllocated: number;
  status: string; // "linked" (awaiting inspection) | "inspected"
  qtyGood: number | null;
  qtyFailed: number | null;
  returnedQty: number;
  returnReason: string | null;
  returnGrId: string;
  returnGrNo: string;
  returnPoNo: string | null;
  sourcePackingListId: string | null;
  sourcePackingListNo: string | null;
};

export interface PackingListItemInput {
  purchaseOrderId: string;
  purchaseOrderItemId: string;
  // The person ticked a line that has nothing left to pack (the "covered" lines
  // on the create page) because the supplier is sending it again. Skips the
  // remaining-qty cap, but only for a line that really has a problem history —
  // verified server-side, never trusted from the client.
  packAgain?: boolean;
  productId?: string;
  productCode?: string;
  description?: string;
  qtyExpected: string;
  uom?: string;
  currency?: string;
  sourcingType?: string;
  designBrandName?: string;
  designBrandCode?: string;
  privateLabelCode?: string;
  imageKey?: string;
  designBrandSource?: string;
  privateLabelSource?: string;
  oemEditedBy?: string;
  descriptionSource?: string;
  isAdditional?: boolean;
  editedBy?: string;
  setGroupId?: string;
  setGroupLabel?: string;
  customerId?: string;
  customerOrganizationId?: string;
  customerName?: string;
  customerOrganization?: string;
  customerPoNo?: string;
}

export interface CreatePackingListInput {
  supplierId: string;
  supplierRefNo?: string;
  expectedDate?: Date;
  notes?: string;
  items: PackingListItemInput[];
}

export type PackingListRevisionView = {
  id: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  add: PackingListRevisionLine[];
  remove: PackingListRevisionLine[];
  removeItemIds: string[];
  reason: string;
  requestedById: string;
  requestedByName: string | null;
  requestedAt: Date;
  decidedByName: string | null;
  decidedAt: Date | null;
  decisionNotes: string | null;
};

export type PackingListWithItems = PackingListRow & {
  items: PackingListItemEnriched[];
  // Add / remove-line requests made while the inspection was still open, newest first
  revisions: PackingListRevisionView[];
  createdByName: string | null;
  goodsReceipts: { id: string; grNo: string; purchaseOrderId: string; poNo: string | null; status: string }[];
  purchaseOrders: { id: string; poNo: string | null; prNo: string | null }[];
};

export type PackingListListRow = PackingListRow & {
  createdByName: string | null;
  supplierName: string | null;
  itemCount: number;
  // Change requests on completed lines still waiting for an approver
  pendingChanges: number;
};
// isOwnOrg: true when this packing list belongs to the caller's own active
// org — the inspect/cancel actions stay available to the same permission
// holders as usual for those; for a sibling org's packing list, the caller
// gets view-only (switching active org and using the regular flow is the
// path to act on it, matching how the app's org-switcher already works).
// How much of what was received was accepted. Completed lists read the
// confirmed goods receipts (so approved amendments count); a list still being
// inspected reads the inspectors' figures on the lines already inspected.
export type PackingListAcceptance = {
  received: number;
  accepted: number;
  returned: number;
  expected: number; // of the lines counted
  linesCounted: number;
  linesTotal: number;
  partial: boolean; // inspection still in progress
};
export type CentralizedPackingList = PackingListListRow & { organizationName: string; isOwnOrg: boolean; canInspect: boolean; acceptance: PackingListAcceptance | null };
export type CentralizedPackingListWithItems = PackingListWithItems & { organizationName: string; isOwnOrg: boolean; businessType: string; canInspect: boolean };

export type PackableSupplier = { id: string; name: string; poCount: number };

// An earlier, COMPLETED packing list that left this PO line short or returned to
// the supplier — so the create page can point at where the problem came from.
// Quantities are capped at what's still remaining on the line.
export type PackableItemPriorIssue = {
  packingListId: string;
  packingListNo: string;
  returnedQty: number;
  shortQty: number;
};

// A line with nothing left to pack that still ties back to an earlier problem
// (units returned/short on a completed packing list) — typically because the
// supplier already made it good, or the units were surplus. Shown on the create
// page as informational (not a problem, not selectable) so the person packing
// can see it was accounted for.
export type PackableItemCovered = {
  priorIssues: PackableItemPriorIssue[]; // uncapped: what actually happened earlier
  pendingPackingLists: { packingListId: string; packingListNo: string; qty: number }[]; // replacement already on an uninspected packing list
  poStatus: string; // a line on a fulfilled PO is only listed because of the above
};

export type PackableItem = {
  purchaseOrderId: string;
  poNo: string | null;
  prNo: string | null;
  purchaseOrderItemId: string;
  // the line's number on its supplier PO (purchase_order_item.row_no): fixed, so a line keeps its number even when
  // earlier lines are already packed and not shown
  poLineNo: number;
  productId: string | null;
  productCode: string | null;
  description: string | null;
  uom: string | null;
  unitPrice: string | null;
  currency: string | null;
  qtyOrdered: string;
  qtyRemaining: number;
  // Units of this PO line already accepted on earlier receipts (recalled GRs excluded)
  qtyAccepted: number;
  sourcingType: string | null;
  designBrandName: string | null;
  designBrandCode: string | null;
  privateLabelCode: string | null;
  imageKey: string | null;
  imageUrl: string | null;
  designBrandSource: string | null;
  privateLabelSource: string | null;
  oemEditedBy: string | null;
  descriptionSource: string | null;
  isAdditional: boolean;
  editedBy: string | null;
  setGroupId: string | null;
  setGroupLabel: string | null;
  customerId: string | null;
  customerOrganizationId: string | null;
  customerName: string | null;
  customerOrganization: string | null;
  customerPoNo: string | null;
  priorIssues: PackableItemPriorIssue[];
  // Set only when qtyRemaining is 0 — see PackableItemCovered
  covered: PackableItemCovered | null;
};

export type PendingPackingListPo = {
  purchaseOrderId: string;
  poNo: string | null;
  prNo: string | null;
  supplierId: string | null;
  supplierName: string | null;
  itemsRemaining: number;
  qtyRemaining: number;
  confirmedAt: Date | null;
};

// ── Queries ─────────────────────────────────────────────────────────────────

export async function getSuppliersWithConfirmedPos(): Promise<PackableSupplier[]> {
  const { orgId } = await requireAccess("purchase-order:read");

  const pos = await db
    .select({ supplierId: purchaseOrder.supplierId })
    .from(purchaseOrder)
    .where(and(eq(purchaseOrder.organizationId, orgId), eq(purchaseOrder.status, "confirmed")));

  const counts: Record<string, number> = {};
  for (const p of pos) {
    if (!p.supplierId) continue;
    counts[p.supplierId] = (counts[p.supplierId] ?? 0) + 1;
  }
  const supplierIds = Object.keys(counts);
  if (supplierIds.length === 0) return [];

  const suppliers = await db
    .select({ id: supplier.id, name: supplier.name })
    .from(supplier)
    .where(inArray(supplier.id, supplierIds));

  return suppliers
    .map((s) => ({ id: s.id, name: s.name, poCount: counts[s.id] ?? 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getPackableItemsForSupplier(supplierId: string): Promise<PackableItem[]> {
  const { orgId } = await requireAccess("purchase-order:read");
  return withoutPrices(await computePackableItems(orgId, supplierId));
}

// What we pay the supplier stays on the server: no packing list screen shows it, so it is never sent to the
// browser. (The line's price is still stored, taken from the supplier PO.)
const withoutPrices = <T extends { unitPrice: string | null }>(lines: T[]): T[] => lines.map((l) => ({ ...l, unitPrice: null }));

// What can still be packed for a supplier within one org — shared by the
// create page and by change requests on an open packing list (which may
// belong to a sibling org, so the org is passed in, never assumed).
// includeComplete keeps every line, even ones with nothing left to pack.
async function computePackableItems(orgId: string, supplierId: string, opts?: { includeComplete?: boolean }): Promise<PackableItem[]> {

  const pos = await db
    .select()
    .from(purchaseOrder)
    .where(and(
      eq(purchaseOrder.organizationId, orgId),
      eq(purchaseOrder.supplierId, supplierId),
      // "fulfilled" POs are read too, but only so a surplus/already-replaced line
      // can be shown as covered; they have nothing left to pack themselves
      inArray(purchaseOrder.status, ["confirmed", "fulfilled"]),
    ));
  if (pos.length === 0) return [];
  const poIds = pos.map((p) => p.id);
  const poMap = Object.fromEntries(pos.map((p) => [p.id, p]));

  const items = await db
    .select()
    .from(purchaseOrderItem)
    .where(inArray(purchaseOrderItem.purchaseOrderId, poIds))
    .orderBy(asc(purchaseOrderItem.rowNo));
  if (items.length === 0) return [];
  const itemIds = items.map((i) => i.id);

  const [grItems, plItems, priorRows] = await Promise.all([
    // qtyGood, not qtyReceived — an item sent back to the supplier (qtyReturn)
    // was never actually kept, so it must NOT count toward "already fulfilled"
    // or the supplier's replacement shipment would show zero qty remaining to
    // pack. Falls back to qtyReceived for the plain direct-GR flow, which has
    // no inspection split (qtyGood is null there). Recalled GRs are excluded
    // entirely — a reversed receipt shouldn't reserve against the PO either.
    db.select({ purchaseOrderItemId: goodsReceiptItem.purchaseOrderItemId, qtyGood: goodsReceiptItem.qtyGood, qtyReceived: goodsReceiptItem.qtyReceived })
      .from(goodsReceiptItem)
      .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
      .where(and(inArray(goodsReceiptItem.purchaseOrderItemId, itemIds), ne(goodsReceipt.status, "recalled"))),
    db.select({ purchaseOrderItemId: packingListItem.purchaseOrderItemId, qtyExpected: packingListItem.qtyExpected, packingListId: packingList.id, packingListNo: packingList.packingListNo })
      .from(packingListItem)
      .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
      .where(and(inArray(packingListItem.purchaseOrderItemId, itemIds), eq(packingList.status, "pending"), isNull(packingListItem.removedAt))),
    // Lines of already-inspected packing lists that came back short or with a
    // still-open return — the origin of a problem this new packing list may be
    // making good. Recalled receipts are ignored (the inspection was undone).
    db.select({
      purchaseOrderItemId: packingListItem.purchaseOrderItemId,
      packingListId: packingList.id,
      packingListNo: packingList.packingListNo,
      qtyExpected: packingListItem.qtyExpected,
      qtyReceived: goodsReceiptItem.qtyReceived,
      qtyReturn: goodsReceiptItem.qtyReturn,
      returnStatus: goodsReceiptItem.returnStatus,
    })
      .from(packingListItem)
      .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
      .innerJoin(goodsReceiptItem, eq(goodsReceiptItem.packingListItemId, packingListItem.id))
      .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
      .where(and(
        inArray(packingListItem.purchaseOrderItemId, itemIds),
        eq(packingList.status, "completed"),
        ne(goodsReceipt.status, "recalled"),
      ))
      .orderBy(asc(packingList.createdAt)),
  ]);

  const priorByItem: Record<string, { packingListId: string; packingListNo: string; returned: number; short: number }[]> = {};
  for (const r of priorRows) {
    const returned = r.returnStatus === "pending" ? parseFloat(r.qtyReturn ?? "0") || 0 : 0;
    const short = Math.max(0, (parseFloat(r.qtyExpected) || 0) - (parseFloat(r.qtyReceived) || 0));
    if (returned <= 0 && short <= 0) continue;
    (priorByItem[r.purchaseOrderItemId] ??= []).push({ packingListId: r.packingListId, packingListNo: r.packingListNo, returned, short });
  }

  const receivedByItem: Record<string, number> = {};
  for (const gi of grItems) {
    if (!gi.purchaseOrderItemId) continue;
    const accepted = parseFloat(gi.qtyGood ?? gi.qtyReceived ?? "0") || 0;
    receivedByItem[gi.purchaseOrderItemId] = (receivedByItem[gi.purchaseOrderItemId] ?? 0) + accepted;
  }
  const reservedByItem: Record<string, number> = {};
  const pendingPlByItem: Record<string, { packingListId: string; packingListNo: string; qty: number }[]> = {};
  for (const pi of plItems) {
    (pendingPlByItem[pi.purchaseOrderItemId] ??= []).push({ packingListId: pi.packingListId, packingListNo: pi.packingListNo, qty: parseFloat(pi.qtyExpected ?? "0") || 0 });
    reservedByItem[pi.purchaseOrderItemId] = (reservedByItem[pi.purchaseOrderItemId] ?? 0) + (parseFloat(pi.qtyExpected ?? "0") || 0);
  }

  const result = await Promise.all(
    items.map(async (item) => {
      const ordered = parseFloat(item.qty ?? "0") || 0;
      // Written off = the business has stopped chasing this shortfall, so it
      // shouldn't be offered for packing even though qty math alone would
      // still show it as remaining.
      const remaining = item.shortfallClosedStatus ? 0 : ordered - (receivedByItem[item.id] ?? 0) - (reservedByItem[item.id] ?? 0);
      const priors = priorByItem[item.id] ?? [];
      const po = poMap[item.purchaseOrderId];
      let imageUrl: string | null = null;
      if (item.imageKey) {
        try {
          const cmd = new GetObjectCommand({ Bucket: PROCUREMENT_DOCS_BUCKET, Key: item.imageKey });
          imageUrl = await getSignedUrl(s3, cmd, { expiresIn: 7200 });
        } catch {}
      }
      return {
        purchaseOrderId: item.purchaseOrderId,
        poNo: po?.poNo ?? null,
        prNo: po?.prNo ?? null,
        purchaseOrderItemId: item.id,
        poLineNo: item.rowNo,
        productId: item.productId,
        productCode: item.productCode,
        description: item.description,
        uom: item.uom,
        unitPrice: item.unitPrice,
        currency: item.currency,
        qtyOrdered: item.qty,
        qtyRemaining: Math.max(0, remaining),
        qtyAccepted: receivedByItem[item.id] ?? 0,
        sourcingType: item.sourcingType,
        designBrandName: item.designBrandName,
        designBrandCode: item.designBrandCode,
        privateLabelCode: item.privateLabelCode,
        imageKey: item.imageKey,
        imageUrl,
        designBrandSource: item.designBrandSource,
        privateLabelSource: item.privateLabelSource,
        oemEditedBy: item.oemEditedBy,
        descriptionSource: item.descriptionSource,
        isAdditional: item.isAdditional,
        editedBy: item.editedBy,
        setGroupId: item.setGroupId,
        setGroupLabel: item.setGroupLabel,
        customerId: item.customerId,
        customerOrganizationId: item.customerOrganizationId,
        customerName: item.customerName,
        customerOrganization: item.customerOrganization,
        customerPoNo: item.customerPoNo,
        covered: remaining <= 0 && priors.length > 0
          ? {
              priorIssues: priors.map((p) => ({ packingListId: p.packingListId, packingListNo: p.packingListNo, returnedQty: p.returned, shortQty: p.short })),
              pendingPackingLists: pendingPlByItem[item.id] ?? [],
              poStatus: po?.status ?? "confirmed",
            }
          : null,
        priorIssues: priors
          .map((p) => ({
            packingListId: p.packingListId,
            packingListNo: p.packingListNo,
            returnedQty: Math.min(p.returned, Math.max(0, remaining)),
            shortQty: Math.min(p.short, Math.max(0, remaining)),
          }))
          .filter((p) => p.returnedQty > 0 || p.shortQty > 0),
      };
    }),
  );

  // Lines with nothing left to pack are dropped, except ones tied to an earlier problem
  if (opts?.includeComplete) return result;
  return result.filter((i) => i.qtyRemaining > 0 || i.covered !== null);
}

export type SupplierOutstandingIssue = { packingListId: string; packingListNo: string; itemCount: number };

// Prior COMPLETED packing lists for this supplier that had a short-received
// or returned-to-supplier line — surfaced as a banner on the "New Packing
// List" page so it's obvious a new shipment is (at least partly) resolving
// an earlier problem, not just a fresh unexplained order. Doesn't try to
// determine whether a later receipt already fully resolved the shortfall —
// getPackableItemsForSupplier's qtyRemaining is what actually gates whether
// the item can be packed again; this is purely an informational pointer.
export async function getSupplierOutstandingIssues(supplierId: string): Promise<SupplierOutstandingIssue[]> {
  const { orgId } = await requireAccess("purchase-order:read");

  const rows = await db
    .select({
      packingListId: packingList.id,
      packingListNo: packingList.packingListNo,
      qtyExpected: packingListItem.qtyExpected,
      draftQtyReceived: packingListItem.draftQtyReceived,
      draftQtyReturn: packingListItem.draftQtyReturn,
    })
    .from(packingListItem)
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(and(
      eq(packingList.organizationId, orgId),
      eq(packingList.supplierId, supplierId),
      eq(packingList.status, "completed"),
      isNull(packingListItem.removedAt),
    ));

  const byPl = new Map<string, SupplierOutstandingIssue>();
  for (const r of rows) {
    const expected = parseFloat(r.qtyExpected) || 0;
    const received = parseFloat(r.draftQtyReceived ?? r.qtyExpected) || 0;
    const returned = parseFloat(r.draftQtyReturn ?? "0") || 0;
    if (received < expected || returned > 0) {
      const bucket = byPl.get(r.packingListId) ?? { packingListId: r.packingListId, packingListNo: r.packingListNo, itemCount: 0 };
      bucket.itemCount += 1;
      byPl.set(r.packingListId, bucket);
    }
  }

  return [...byPl.values()];
}

export type PendingReturnForSupplier = {
  goodsReceiptItemId: string;
  qty: number;
  uom: string | null;
  productCode: string | null;
  description: string | null;
  grNo: string | null;
  poNo: string | null;
  // Returned qty not yet covered by GOOD replacement units from inspected attempts
  qtyOutstanding: number;
  // Qty already earmarked by attempts on packing lists that haven't been inspected yet
  qtyLinkedPending: number;
  shippedAt: Date | null;
  shipRef: string | null;
  attempts: {
    id: string;
    attemptNo: number;
    packingListId: string;
    packingListNo: string;
    packingListItemId: string;
    status: string; // "linked" | "inspected"
    qtyAllocated: number;
    qtyGood: number | null;
    qtyFailed: number | null;
  }[];
};

// Still-open (returnStatus "pending") return-to-supplier lines for this
// supplier, regardless of which PO or packing list they came from — surfaced
// on the inspect page of a NEW packing list so the person receiving it can
// notice "oh, this is the replacement for that" and link the two in one
// click, instead of only discovering the connection later via the separate
// Outstanding Issues panel (by which point they've forgotten the shipment
// in front of them was the replacement). Unlike getSupplierOutstandingIssues
// above, this checks resolution state directly since it drives an action
// (resolveReceiptItemAction), not just a pointer.
// targetOrgId mirrors getPackingListsForSupplier below — needed when the
// inspect page is the centralized (cross-org) flow, where the packing list
// being inspected belongs to a different org than the caller's active one.
export async function getPendingReturnsForSupplier(supplierId: string, targetOrgId?: string): Promise<PendingReturnForSupplier[]> {
  const { orgId } = await requireAccess("purchase-order:read");
  let scopedOrgId = orgId;
  if (targetOrgId && targetOrgId !== orgId) {
    const ownerOrgIds = await getOwnerOrgIds(orgId);
    if (!ownerOrgIds.includes(targetOrgId)) throw new Error("You don't have permission to view returns for that organization");
    scopedOrgId = targetOrgId;
  }

  const rows = await db
    .select({
      id: goodsReceiptItem.id,
      qtyReturn: goodsReceiptItem.qtyReturn,
      uom: goodsReceiptItem.uom,
      productCode: goodsReceiptItem.productCode,
      description: goodsReceiptItem.description,
      grNo: goodsReceipt.grNo,
      poNo: purchaseOrder.poNo,
      shippedAt: goodsReceiptItem.returnShippedAt,
      shipRef: goodsReceiptItem.returnShipRef,
    })
    .from(goodsReceiptItem)
    .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
    .innerJoin(purchaseOrder, eq(goodsReceipt.purchaseOrderId, purchaseOrder.id))
    .where(and(
      eq(goodsReceipt.organizationId, scopedOrgId),
      eq(purchaseOrder.supplierId, supplierId),
      eq(goodsReceiptItem.returnStatus, "pending"),
      ne(goodsReceipt.status, "recalled"),
    ));

  const attemptRows = rows.length === 0 ? [] : await db
    .select({
      id: returnReplacementAttempt.id,
      goodsReceiptItemId: returnReplacementAttempt.goodsReceiptItemId,
      attemptNo: returnReplacementAttempt.attemptNo,
      packingListItemId: returnReplacementAttempt.packingListItemId,
      packingListId: packingList.id,
      packingListNo: packingList.packingListNo,
      status: returnReplacementAttempt.status,
      qtyAllocated: returnReplacementAttempt.qtyAllocated,
      qtyGood: returnReplacementAttempt.qtyGood,
      qtyFailed: returnReplacementAttempt.qtyFailed,
    })
    .from(returnReplacementAttempt)
    .innerJoin(packingListItem, eq(returnReplacementAttempt.packingListItemId, packingListItem.id))
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(inArray(returnReplacementAttempt.goodsReceiptItemId, rows.map((r) => r.id)))
    .orderBy(asc(returnReplacementAttempt.attemptNo));

  return rows.map((r) => {
    const attempts = attemptRows
      .filter((a) => a.goodsReceiptItemId === r.id)
      .map((a) => ({
        id: a.id,
        attemptNo: a.attemptNo,
        packingListId: a.packingListId,
        packingListNo: a.packingListNo,
        packingListItemId: a.packingListItemId,
        status: a.status,
        qtyAllocated: parseFloat(a.qtyAllocated) || 0,
        qtyGood: a.qtyGood === null ? null : parseFloat(a.qtyGood) || 0,
        qtyFailed: a.qtyFailed === null ? null : parseFloat(a.qtyFailed) || 0,
      }));
    const qty = parseFloat(r.qtyReturn ?? "0") || 0;
    const goodSoFar = attempts.filter((a) => a.status === "inspected").reduce((sum, a) => sum + (a.qtyGood ?? 0), 0);
    const linkedPending = attempts.filter((a) => a.status === "linked").reduce((sum, a) => sum + a.qtyAllocated, 0);
    return {
      goodsReceiptItemId: r.id,
      qty,
      uom: r.uom,
      productCode: r.productCode,
      description: r.description,
      grNo: r.grNo,
      poNo: r.poNo,
      qtyOutstanding: Math.max(0, qty - goodSoFar),
      qtyLinkedPending: linkedPending,
      shippedAt: r.shippedAt,
      shipRef: r.shipRef,
      attempts,
    };
  });
}

// Earmarks part of a line on a (not yet inspected) packing list as the
// replacement for a pending return. This does NOT resolve the return — it is
// closed automatically at inspection time only if the good units across all
// attempts cover what was returned (see settleAttemptsForPackingList), so a
// replacement that is itself defective/short leaves it open as another attempt.
// Linking is per LINE with a qty, so a shipment mixing replacement units with
// fresh PO stock of the same product stays separable.
export async function linkReturnReplacement(goodsReceiptItemId: string, packingListItemId: string, qty: number): Promise<void> {
  const { orgId, userId } = await getSession();
  if (!(qty > 0)) throw new Error("Enter how many units of this line are the replacement");

  const [ret] = await db
    .select({
      id: goodsReceiptItem.id,
      qtyReturn: goodsReceiptItem.qtyReturn,
      returnStatus: goodsReceiptItem.returnStatus,
      productCode: goodsReceiptItem.productCode,
      productId: goodsReceiptItem.productId,
      orgId: goodsReceipt.organizationId,
      grStatus: goodsReceipt.status,
      grPackingListId: goodsReceipt.packingListId,
      supplierId: purchaseOrder.supplierId,
    })
    .from(goodsReceiptItem)
    .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
    .innerJoin(purchaseOrder, eq(goodsReceipt.purchaseOrderId, purchaseOrder.id))
    .where(eq(goodsReceiptItem.id, goodsReceiptItemId));
  if (!ret) throw new Error("Return not found");
  if (ret.returnStatus !== "pending" || ret.grStatus === "recalled") throw new Error("This return is no longer open");

  const [line] = await db
    .select({
      id: packingListItem.id,
      qtyExpected: packingListItem.qtyExpected,
      productCode: packingListItem.productCode,
      productId: packingListItem.productId,
      plId: packingList.id,
      plStatus: packingList.status,
      plOrgId: packingList.organizationId,
      plSupplierId: packingList.supplierId,
    })
    .from(packingListItem)
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(eq(packingListItem.id, packingListItemId));
  if (!line) throw new Error("Packing list line not found");
  await assertCanInspectPackingList(line.plOrgId, orgId, userId);
  if (line.plOrgId !== ret.orgId) throw new Error("This return belongs to a different organization");
  if (ret.grPackingListId === line.plId) throw new Error("A packing list can't replace units it rejected itself");
  if (line.plStatus !== "pending") throw new Error("Replacements can only be linked to a packing list that hasn't been inspected yet");
  if (!ret.supplierId || line.plSupplierId !== ret.supplierId) throw new Error("The replacement must come from the same supplier as the return");
  const sameProduct = ret.productId && line.productId ? ret.productId === line.productId : !!ret.productCode && ret.productCode === line.productCode;
  if (!sameProduct) throw new Error("This line is a different product from the one that was returned");

  const existing = await db.select().from(returnReplacementAttempt).where(eq(returnReplacementAttempt.goodsReceiptItemId, goodsReceiptItemId));
  if (existing.some((a) => a.packingListItemId === packingListItemId)) throw new Error("This line is already linked to that return");

  const returned = parseFloat(ret.qtyReturn ?? "0") || 0;
  const covered = existing.reduce((sum, a) => sum + (a.status === "inspected" ? parseFloat(a.qtyGood ?? "0") || 0 : parseFloat(a.qtyAllocated) || 0), 0);
  if (qty > returned - covered + 1e-9) throw new Error(`Only ${Math.max(0, returned - covered)} unit(s) of this return are still uncovered`);

  const onLine = await db.select({ qty: returnReplacementAttempt.qtyAllocated }).from(returnReplacementAttempt).where(eq(returnReplacementAttempt.packingListItemId, packingListItemId));
  const lineAllocated = onLine.reduce((sum, a) => sum + (parseFloat(a.qty) || 0), 0);
  const lineQty = parseFloat(line.qtyExpected) || 0;
  if (qty > lineQty - lineAllocated + 1e-9) throw new Error(`This line only has ${Math.max(0, lineQty - lineAllocated)} unit(s) left to allocate as replacement`);

  await db.insert(returnReplacementAttempt).values({
    id: nanoid(),
    organizationId: ret.orgId,
    goodsReceiptItemId,
    packingListItemId,
    attemptNo: existing.length + 1,
    qtyAllocated: String(qty),
    createdBy: userId,
  });
  revalidatePath(`/dashboard/procurement/packing-list/${line.plId}`);
}

// Records that the rejected units have physically gone back to the supplier
// (the return itself stays "pending" until it is settled). If replacement
// shipments already covering the returned qty were inspected earlier, this
// is the step that closes the return.
export async function markReturnShipped(goodsReceiptItemId: string, input: { shippedAt?: Date; ref?: string } = {}): Promise<{ shippedAt: Date; shipRef: string | null; closed: boolean }> {
  const { orgId, userId } = await getSession();
  const [row] = await db
    .select({ returnStatus: goodsReceiptItem.returnStatus, orgId: goodsReceipt.organizationId, grStatus: goodsReceipt.status })
    .from(goodsReceiptItem)
    .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
    .where(eq(goodsReceiptItem.id, goodsReceiptItemId));
  if (!row) throw new Error("Return not found");
  await assertCanInspectPackingList(row.orgId, orgId, userId);
  if (row.grStatus === "recalled") throw new Error("This goods receipt has been recalled — nothing to send back");
  if (row.returnStatus !== "pending") throw new Error("This return is already settled");
  const shippedAt = input.shippedAt ?? new Date();
  const shipRef = input.ref?.trim() || null;
  await db
    .update(goodsReceiptItem)
    .set({ returnShippedAt: shippedAt, returnShippedBy: userId, returnShipRef: shipRef })
    .where(eq(goodsReceiptItem.id, goodsReceiptItemId));
  const closed = await closeReturnIfCovered(goodsReceiptItemId, userId);
  revalidatePath("/dashboard/procurement/goods-receipt");
  revalidatePath("/dashboard/procurement/goods-receipt/centralized");
  return { shippedAt, shipRef, closed };
}

// Undo for a mis-click — only while the return is still open.
export async function unmarkReturnShipped(goodsReceiptItemId: string): Promise<void> {
  const { orgId, userId } = await getSession();
  const [row] = await db
    .select({ returnStatus: goodsReceiptItem.returnStatus, orgId: goodsReceipt.organizationId })
    .from(goodsReceiptItem)
    .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
    .where(eq(goodsReceiptItem.id, goodsReceiptItemId));
  if (!row) throw new Error("Return not found");
  await assertCanInspectPackingList(row.orgId, orgId, userId);
  if (row.returnStatus !== "pending") throw new Error("This return is already settled");
  await db
    .update(goodsReceiptItem)
    .set({ returnShippedAt: null, returnShippedBy: null, returnShipRef: null })
    .where(eq(goodsReceiptItem.id, goodsReceiptItemId));
  revalidatePath("/dashboard/procurement/goods-receipt");
  revalidatePath("/dashboard/procurement/goods-receipt/centralized");
}

// Takes back a link made by mistake — only while that packing list is still
// uninspected; once inspected the attempt is part of the audit trail.
export async function unlinkReturnReplacement(attemptId: string): Promise<void> {
  const { orgId, userId } = await getSession();
  const [row] = await db
    .select({ id: returnReplacementAttempt.id, status: returnReplacementAttempt.status, plOrgId: packingList.organizationId, plId: packingList.id })
    .from(returnReplacementAttempt)
    .innerJoin(packingListItem, eq(returnReplacementAttempt.packingListItemId, packingListItem.id))
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(eq(returnReplacementAttempt.id, attemptId));
  if (!row) throw new Error("Link not found");
  await assertCanInspectPackingList(row.plOrgId, orgId, userId);
  if (row.status !== "linked") throw new Error("This attempt has already been inspected and can't be removed");
  await db.delete(returnReplacementAttempt).where(eq(returnReplacementAttempt.id, attemptId));
  revalidatePath(`/dashboard/procurement/packing-list/${row.plId}`);
}

// Confirmed POs that still have items with nothing packed for them yet
// (ordered qty not fully covered by receipts or pending packing lists) — the
// "still needs a packing list" queue, shown on the Packing Lists page above
// the list of packing lists that already exist.
export async function getPurchaseOrdersPendingPacking(): Promise<PendingPackingListPo[]> {
  const { orgId } = await requireAccess("purchase-order:read");

  const pos = await db
    .select()
    .from(purchaseOrder)
    .where(and(eq(purchaseOrder.organizationId, orgId), eq(purchaseOrder.status, "confirmed")));
  if (pos.length === 0) return [];
  const poIds = pos.map((p) => p.id);
  const poMap = Object.fromEntries(pos.map((p) => [p.id, p]));

  const items = await db
    .select()
    .from(purchaseOrderItem)
    .where(inArray(purchaseOrderItem.purchaseOrderId, poIds))
    .orderBy(asc(purchaseOrderItem.rowNo));
  if (items.length === 0) return [];
  const itemIds = items.map((i) => i.id);

  const supplierIds = [...new Set(pos.map((p) => p.supplierId).filter((id): id is string => !!id))];

  const [grItems, plItems, suppliers] = await Promise.all([
    // See getPackableItemsForSupplier above — qtyGood (not qtyReceived) so a
    // returned-to-supplier qty still shows up as remaining to pack, and
    // recalled GRs don't reserve against the PO.
    db.select({ purchaseOrderItemId: goodsReceiptItem.purchaseOrderItemId, qtyGood: goodsReceiptItem.qtyGood, qtyReceived: goodsReceiptItem.qtyReceived })
      .from(goodsReceiptItem)
      .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
      .where(and(inArray(goodsReceiptItem.purchaseOrderItemId, itemIds), ne(goodsReceipt.status, "recalled"))),
    db.select({ purchaseOrderItemId: packingListItem.purchaseOrderItemId, qtyExpected: packingListItem.qtyExpected })
      .from(packingListItem)
      .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
      .where(and(inArray(packingListItem.purchaseOrderItemId, itemIds), eq(packingList.status, "pending"), isNull(packingListItem.removedAt))),
    supplierIds.length > 0
      ? db.select({ id: supplier.id, name: supplier.name }).from(supplier).where(inArray(supplier.id, supplierIds))
      : Promise.resolve([]),
  ]);

  const receivedByItem: Record<string, number> = {};
  for (const gi of grItems) {
    if (!gi.purchaseOrderItemId) continue;
    const accepted = parseFloat(gi.qtyGood ?? gi.qtyReceived ?? "0") || 0;
    receivedByItem[gi.purchaseOrderItemId] = (receivedByItem[gi.purchaseOrderItemId] ?? 0) + accepted;
  }
  const reservedByItem: Record<string, number> = {};
  for (const pi of plItems) {
    reservedByItem[pi.purchaseOrderItemId] = (reservedByItem[pi.purchaseOrderItemId] ?? 0) + (parseFloat(pi.qtyExpected ?? "0") || 0);
  }
  const supplierMap = Object.fromEntries(suppliers.map((s) => [s.id, s.name]));

  const byPo: Record<string, { itemsRemaining: number; qtyRemaining: number }> = {};
  for (const item of items) {
    if (item.shortfallClosedStatus) continue;
    const ordered = parseFloat(item.qty ?? "0") || 0;
    const remaining = ordered - (receivedByItem[item.id] ?? 0) - (reservedByItem[item.id] ?? 0);
    if (remaining > 0) {
      const bucket = (byPo[item.purchaseOrderId] ??= { itemsRemaining: 0, qtyRemaining: 0 });
      bucket.itemsRemaining += 1;
      bucket.qtyRemaining += remaining;
    }
  }

  return Object.entries(byPo)
    .map(([poId, agg]) => {
      const po = poMap[poId];
      return {
        purchaseOrderId: poId,
        poNo: po?.poNo ?? null,
        prNo: po?.prNo ?? null,
        supplierId: po?.supplierId ?? null,
        supplierName: po?.supplierId ? supplierMap[po.supplierId] ?? null : null,
        itemsRemaining: agg.itemsRemaining,
        qtyRemaining: agg.qtyRemaining,
        confirmedAt: po?.createdAt ?? null,
      };
    })
    .sort((a, b) => (a.poNo ?? "").localeCompare(b.poNo ?? ""));
}

export async function getAllPackingLists(): Promise<PackingListListRow[]> {
  const { orgId } = await requireAccess("purchase-order:read");

  const lists = await db
    .select()
    .from(packingList)
    .where(eq(packingList.organizationId, orgId))
    .orderBy(desc(packingList.createdAt));
  if (lists.length === 0) return [];

  const userIds = [...new Set(lists.map((l) => l.createdBy))];
  const listIds = lists.map((l) => l.id);

  const [users, items] = await Promise.all([
    db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, userIds)),
    db.select({ packingListId: packingListItem.packingListId }).from(packingListItem).where(and(inArray(packingListItem.packingListId, listIds), isNull(packingListItem.removedAt))),
  ]);

  const userMap = Object.fromEntries(users.map((u) => [u.id, u.name]));
  const itemCounts: Record<string, number> = {};
  for (const it of items) itemCounts[it.packingListId] = (itemCounts[it.packingListId] ?? 0) + 1;
  const pendingRows = await db
    .select({ packingListId: packingListAmendment.packingListId })
    .from(packingListAmendment)
    .where(and(inArray(packingListAmendment.packingListId, listIds), eq(packingListAmendment.status, "pending")));
  const pendingRevisions = await db
    .select({ packingListId: packingListRevision.packingListId })
    .from(packingListRevision)
    .where(and(inArray(packingListRevision.packingListId, listIds), eq(packingListRevision.status, "pending")));
  const pendingCounts: Record<string, number> = {};
  for (const r of [...pendingRows, ...pendingRevisions]) pendingCounts[r.packingListId] = (pendingCounts[r.packingListId] ?? 0) + 1;

  return lists.map((l) => {
    const snap = l.supplierSnapshot as { name?: string } | null;
    return {
      ...l,
      createdByName: userMap[l.createdBy] ?? null,
      supplierName: snap?.name ?? null,
      itemCount: itemCounts[l.id] ?? 0,
      pendingChanges: pendingCounts[l.id] ?? 0,
    };
  });
}

export async function getPackingListDetail(id: string): Promise<PackingListWithItems | null> {
  const { orgId } = await requireAccess("purchase-order:read");
  const [pl] = await db
    .select()
    .from(packingList)
    .where(and(eq(packingList.id, id), eq(packingList.organizationId, orgId)));
  if (!pl) return null;
  // a completed list shows every accepted line's lot — issue any still missing first (safe to repeat)
  if (pl.status === "completed") await assignLotNumbers(id).catch((e) => console.error("assignLotNumbers failed:", e));

  const [items, userRows, grs] = await Promise.all([
    db.select().from(packingListItem).where(eq(packingListItem.packingListId, id)).orderBy(asc(packingListItem.rowNo)),
    db.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, pl.createdBy)),
    db.select({ id: goodsReceipt.id, grNo: goodsReceipt.grNo, purchaseOrderId: goodsReceipt.purchaseOrderId, status: goodsReceipt.status })
      .from(goodsReceipt)
      .where(eq(goodsReceipt.packingListId, id)),
  ]);

  const poIds = [...new Set([...grs.map((g) => g.purchaseOrderId), ...items.map((i) => i.purchaseOrderId)])];
  const poRows = poIds.length > 0
    ? await db.select({ id: purchaseOrder.id, poNo: purchaseOrder.poNo, prNo: purchaseOrder.prNo }).from(purchaseOrder).where(inArray(purchaseOrder.id, poIds))
    : [];
  const poNoMap = Object.fromEntries(poRows.map((p) => [p.id, p.poNo]));
  const nameMap = await getUserNameMap(items.flatMap((i) => [i.draftInspectedBy, i.draftApprovedBy]));
  const photosByItem = await getPhotosForItems(items.map((i) => i.id));
  const replacementsByItem = await getReplacementsForLines(items.map((i) => i.id));
  const poLineByItem = await getPoLineContext(id, items.map((i) => i.purchaseOrderItemId));
  const amendmentsByItem = await getAmendmentsForLines(id);

  const enrichedItems: PackingListItemEnriched[] = await Promise.all(
    items.map(async (i) => {
      let imageUrl: string | null = null;
      if (i.imageKey) {
        try {
          const cmd = new GetObjectCommand({ Bucket: PROCUREMENT_DOCS_BUCKET, Key: i.imageKey });
          imageUrl = await getSignedUrl(s3, cmd, { expiresIn: 7200 });
        } catch {}
      }
      return {
        ...i,
        imageUrl,
        draftInspectedByName: i.draftInspectedBy ? (nameMap.get(i.draftInspectedBy) ?? null) : null,
        draftApprovedByName: i.draftApprovedBy ? (nameMap.get(i.draftApprovedBy) ?? null) : null,
        photos: photosByItem.get(i.id) ?? [],
        poLineNo: poLineByItem.get(i.purchaseOrderItemId)?.rowNo ?? null,
        history: poLineByItem.get(i.purchaseOrderItemId)?.history ?? null,
        amendments: amendmentsByItem.get(i.id) ?? [],
        replacements: replacementsByItem.get(i.id) ?? [],
      };
    }),
  );

  return {
    ...pl,
    items: withoutPrices(enrichedItems),
    revisions: await getRevisionsForPackingList(pl.id),
    createdByName: userRows[0]?.name ?? null,
    goodsReceipts: grs.map((g) => ({ ...g, poNo: poNoMap[g.purchaseOrderId] ?? null })),
    purchaseOrders: poRows,
  };
}

// ── Lot numbers (lib/lot-no.ts) ────────────────────────────────────────────
// The lot of a line is built from the company code, the packing list's number, the PO's number and the PO line.
// It is stored on the line when the goods are received and never changed after; before that it is only worked out.
const acceptedQty = (i: PackingListItemRow) =>
  Math.max(0, (parseFloat(i.draftQtyReceived ?? i.qtyExpected) || 0) - (parseFloat(i.draftQtyReturn ?? "0") || 0));

async function lotNumbersFor(
  pl: { organizationId: string; packingListNo: string },
  items: PackingListItemRow[],
): Promise<{ lots: Map<string, string>; problem: string | null }> {
  const lots = new Map<string, string>();
  if (items.length === 0) return { lots, problem: null };
  const [[profile], poRows, lineRows] = await Promise.all([
    db.select({ code: organizationProfile.companyCode }).from(organizationProfile).where(eq(organizationProfile.organizationId, pl.organizationId)).limit(1),
    db.select({ id: purchaseOrder.id, poNo: purchaseOrder.poNo, prNo: purchaseOrder.prNo }).from(purchaseOrder).where(inArray(purchaseOrder.id, [...new Set(items.map((i) => i.purchaseOrderId))])),
    db.select({ id: purchaseOrderItem.id, rowNo: purchaseOrderItem.rowNo }).from(purchaseOrderItem).where(inArray(purchaseOrderItem.id, [...new Set(items.map((i) => i.purchaseOrderItemId))])),
  ]);
  let problem: string | null = null;
  for (const i of items) {
    if (i.lotNo) { lots.set(i.id, i.lotNo); continue; } // already issued: never recomputed
    const po = poRows.find((p) => p.id === i.purchaseOrderId);
    const parts = {
      companyCode: profile?.code ?? "",
      packingListNo: pl.packingListNo,
      poNo: po?.poNo ?? po?.prNo ?? "",
      poLine: lineRows.find((l) => l.id === i.purchaseOrderItemId)?.rowNo ?? 0,
    };
    const lot = buildLotNo(parts);
    if (lot) lots.set(i.id, lot);
    else problem ??= lotProblem(parts);
  }
  return { lots, problem };
}

// Stores the lot on every received line that has none yet. Safe to run again: lines that have one are left alone.
async function assignLotNumbers(packingListId: string): Promise<{ assigned: number; problem: string | null }> {
  const [pl] = await db.select({ organizationId: packingList.organizationId, packingListNo: packingList.packingListNo }).from(packingList).where(eq(packingList.id, packingListId));
  if (!pl) return { assigned: 0, problem: null };
  const items = (await db.select().from(packingListItem).where(and(eq(packingListItem.packingListId, packingListId), isNull(packingListItem.removedAt))))
    .filter((i) => !i.lotNo && acceptedQty(i) > 0);
  const { lots, problem } = await lotNumbersFor(pl, items);
  for (const [itemId, lot] of lots) {
    await db.update(packingListItem).set({ lotNo: lot }).where(and(eq(packingListItem.id, itemId), isNull(packingListItem.lotNo)));
  }
  return { assigned: lots.size, problem };
}

// ── Lot number export (the "Lot Numbers" Excel on the packing list pages) ──
export type LotNumberRow = {
  lotNo: string;
  company: string;
  packingListId: string;
  packingListNo: string;
  supplierRefNo: string | null;
  plDate: Date;
  supplier: string;
  poNo: string;
  poLine: number | null;
  productCode: string;
  description: string;
  designBrandName: string;
  designBrandCode: string;
  privateLabelCode: string;
  uom: string;
  qtyExpected: number;
  qtyReceived: number;
  qtyRejected: number;
  qtyAccepted: number;
  customerName: string;
  customerOrganization: string;
  customerPoNo: string;
};

// Every lot issued on completed packing lists — one packing list (packingListId), this company's (default), or
// every company the owner holds (centralized). purchaseOrderId (and optionally its purchaseOrderItemIds) keeps only
// that PO's lines, across all its packing lists (Item Tracking). Lots still missing on a completed list are issued
// first (safe to repeat).
export async function getLotNumberRows(opts: {
  packingListId?: string; centralized?: boolean; purchaseOrderId?: string; purchaseOrderItemIds?: string[];
} = {}): Promise<LotNumberRow[]> {
  const { orgId, userId } = await getSession();
  const perms = await getUserPermissions(userId, orgId);
  const canOwn = hasAccess(perms, "purchase-order:read");
  const canCentral = hasAccess(perms, "packing-list:read:centralized") || hasAccess(perms, "purchase-order:read:centralized");
  let orgIds: string[];
  if (opts.centralized || opts.packingListId || opts.purchaseOrderId) {
    orgIds = canCentral ? await getOwnerOrgIds(orgId) : [];
    if (canOwn && !orgIds.includes(orgId)) orgIds.push(orgId);
    if (opts.centralized && !canCentral) throw new Error("You don't have permission to do this");
  } else {
    if (!canOwn) throw new Error("You don't have permission to do this");
    orgIds = [orgId];
  }
  if (orgIds.length === 0) throw new Error("You don't have permission to do this");
  if (opts.purchaseOrderItemIds && opts.purchaseOrderItemIds.length === 0) return [];
  const poScope = and(
    opts.purchaseOrderId ? eq(packingListItem.purchaseOrderId, opts.purchaseOrderId) : undefined,
    opts.purchaseOrderItemIds ? inArray(packingListItem.purchaseOrderItemId, opts.purchaseOrderItemIds) : undefined,
  );

  const lists = await db
    .select({ pl: packingList, company: organization.name })
    .from(packingList)
    .innerJoin(organization, eq(organization.id, packingList.organizationId))
    .where(and(
      inArray(packingList.organizationId, orgIds),
      eq(packingList.status, "completed"),
      opts.packingListId ? eq(packingList.id, opts.packingListId) : undefined,
    ));
  if (lists.length === 0) return [];
  const listIds = lists.map((l) => l.pl.id);

  // issue any lot still missing (only lists that have an accepted line without one)
  const missing = await db
    .select({ id: packingListItem.id, packingListId: packingListItem.packingListId, qtyExpected: packingListItem.qtyExpected, draftQtyReceived: packingListItem.draftQtyReceived, draftQtyReturn: packingListItem.draftQtyReturn })
    .from(packingListItem)
    .where(and(inArray(packingListItem.packingListId, listIds), isNull(packingListItem.removedAt), isNull(packingListItem.lotNo), poScope));
  const needLots = new Set(missing.filter((i) => acceptedQty(i as PackingListItemRow) > 0).map((i) => i.packingListId));
  for (const id of needLots) await assignLotNumbers(id).catch((e) => console.error("assignLotNumbers failed:", e));

  const items = await db
    .select({ item: packingListItem, poNo: purchaseOrder.poNo, prNo: purchaseOrder.prNo, poLine: purchaseOrderItem.rowNo })
    .from(packingListItem)
    .leftJoin(purchaseOrder, eq(purchaseOrder.id, packingListItem.purchaseOrderId))
    .leftJoin(purchaseOrderItem, eq(purchaseOrderItem.id, packingListItem.purchaseOrderItemId))
    .where(and(inArray(packingListItem.packingListId, listIds), isNull(packingListItem.removedAt), sql`${packingListItem.lotNo} is not null`, poScope));

  const byId = new Map(lists.map((l) => [l.pl.id, l]));
  const num = (v: string | null | undefined) => parseFloat(v ?? "") || 0;
  const rows: LotNumberRow[] = items.map(({ item: i, poNo, prNo, poLine }) => {
    const l = byId.get(i.packingListId)!;
    const received = num(i.draftQtyReceived ?? i.qtyExpected);
    const rejected = num(i.draftQtyReturn);
    return {
      lotNo: i.lotNo!,
      company: l.company,
      packingListId: l.pl.id,
      packingListNo: l.pl.packingListNo,
      supplierRefNo: l.pl.supplierRefNo,
      plDate: l.pl.createdAt,
      supplier: l.pl.supplierSnapshot?.name ?? "",
      poNo: poNo ?? prNo ?? "",
      poLine: poLine ?? null,
      productCode: i.productCode ?? "",
      description: i.description ?? "",
      designBrandName: i.designBrandName ?? "",
      designBrandCode: i.designBrandCode ?? "",
      privateLabelCode: i.privateLabelCode ?? "",
      uom: i.uom ?? "",
      qtyExpected: num(i.qtyExpected),
      qtyReceived: received,
      qtyRejected: rejected,
      qtyAccepted: Math.max(0, received - rejected),
      customerName: i.customerName ?? "",
      customerOrganization: i.customerOrganization ?? "",
      customerPoNo: i.customerPoNo ?? "",
    };
  });
  return rows.sort((a, b) => a.company.localeCompare(b.company) || +b.plDate - +a.plDate || a.packingListNo.localeCompare(b.packingListNo) || comparePoNo(a.poNo, b.poNo) || (a.poLine ?? 0) - (b.poLine ?? 0));
}

export type PackingListLabel = {
  itemId: string;
  no: number; // the line number shown on the packing list page
  poLabel: string; // the PO the line is grouped under on the packing list page
  qty: number; // the accepted quantity once the goods are inspected, else the expected quantity
  data: LabelItemData;
};

// One row per packing-list line for the sticker page, with every value a
// label element can show or encode. The emboss code is the line's private-
// label code when it has one, else the plain product code; the MDA
// registration no. lives on the product, so it's looked up from the DB.
export async function getPackingListLabels(id: string): Promise<{ packingListNo: string; labels: PackingListLabel[]; lotProblem: string | null } | null> {
  const { orgId } = await requireAccess("label:read");
  const [pl] = await db
    .select({ id: packingList.id, packingListNo: packingList.packingListNo, supplierSnapshot: packingList.supplierSnapshot, status: packingList.status, organizationId: packingList.organizationId })
    .from(packingList)
    .where(and(eq(packingList.id, id), eq(packingList.organizationId, orgId)));
  if (!pl) return null;
  // a list that was received before lot numbers existed gets its lots the first time the labels are opened
  if (pl.status === "completed") await assignLotNumbers(id).catch((e) => console.error("assignLotNumbers failed:", e));
  const allItems = await db.select().from(packingListItem).where(eq(packingListItem.packingListId, id)).orderBy(asc(packingListItem.rowNo));

  // Same sequence as the packing list page: lines grouped by PO (POs in natural PO-number order),
  // lines in row order inside each PO. Removed lines are left out of the labels but still count in the numbering.
  const poIds = [...new Set(allItems.map((i) => i.purchaseOrderId))];
  const poRows = poIds.length > 0
    ? await db.select({ id: purchaseOrder.id, poNo: purchaseOrder.poNo, prNo: purchaseOrder.prNo }).from(purchaseOrder).where(inArray(purchaseOrder.id, poIds))
    : [];
  const poLabelOf = (poId: string) => {
    const p = poRows.find((x) => x.id === poId);
    return p?.poNo ?? p?.prNo ?? poId;
  };
  const poOrder = [...poIds].sort((a, b) => comparePoNo(poLabelOf(a), poLabelOf(b)));
  const items = poOrder.flatMap((poId) => allItems.filter((i) => i.purchaseOrderId === poId && !i.removedAt));
  const poLineByItem = await getPoLineContext(id, items.map((i) => i.purchaseOrderItemId));
  const { lots, problem: lotIssue } = await lotNumbersFor(pl, items);
  // the number shown on the page: the PO's own line number, else the position inside the PO group
  const lineNo = (i: (typeof allItems)[number]) =>
    poLineByItem.get(i.purchaseOrderItemId)?.rowNo ?? allItems.filter((x) => x.purchaseOrderId === i.purchaseOrderId).findIndex((x) => x.id === i.id) + 1;
  const productIds = [...new Set(items.map((i) => i.productId).filter((v): v is string => !!v))];
  const codes = [...new Set(items.flatMap((i) => [i.productCode, i.privateLabelCode]).filter((v): v is string => !!v))];
  // Match by id first; lines without a productId fall back to the product code
  // (own code or private-label code) within the same org.
  const prods = (productIds.length > 0 || codes.length > 0)
    ? await db
        .select({ id: product.id, code: product.productCode, label: product.privateLabelCode, mda: product.mdaRegistrationNo, brand: product.brand })
        .from(product)
        .where(and(
          eq(product.organizationId, orgId),
          or(
            productIds.length > 0 ? inArray(product.id, productIds) : undefined,
            codes.length > 0 ? inArray(product.productCode, codes) : undefined,
            codes.length > 0 ? inArray(product.privateLabelCode, codes) : undefined,
          ),
        ))
    : [];
  const prodFor = (i: (typeof items)[number]) =>
    prods.find((x) => x.id === i.productId) ??
    prods.find((x) => !!i.productCode && x.code === i.productCode) ??
    prods.find((x) => !!i.privateLabelCode && (x.label === i.privateLabelCode || x.code === i.privateLabelCode));

  const [o] = await db
    .select({
      name: organization.name,
      companyName: organizationProfile.companyName,
      companyAddress: organizationProfile.companyAddress,
      mdaEstablishmentNo: organizationProfile.mdaEstablishmentNo,
    })
    .from(organization)
    .leftJoin(organizationProfile, eq(organizationProfile.organizationId, organization.id))
    .where(eq(organization.id, orgId))
    .limit(1);

  return {
    packingListNo: pl.packingListNo,
    lotProblem: lotIssue,
    labels: items.map((i) => {
      const p = prodFor(i);
      // once inspected, one sticker per accepted piece (a returned piece gets none); before that, the expected quantity
      const inspected = i.draftQtyReceived != null;
      const qty = Math.max(inspected ? 0 : 1, Math.ceil(inspected ? acceptedQty(i) : (parseFloat(i.qtyExpected) || 1)));
      return {
        itemId: i.id,
        no: lineNo(i),
        poLabel: poLabelOf(i.purchaseOrderId),
        qty,
        data: {
          code: i.privateLabelCode || i.productCode || "",
          description: i.description ?? "",
          mda: p?.mda ?? "",
          qty: String(qty),
          lot: lots.get(i.id) ?? "",
          piece: "", // filled in per sticker (001, 002 …) on the labels page
          lotPiece: "",
          uom: i.uom ?? "",
          brand: p?.brand ?? "",
          supplier: pl.supplierSnapshot?.name ?? "",
          plNo: pl.packingListNo,
          // the PO this line is on (each line can come from a different PO)
          poNo: poRows.find((x) => x.id === i.purchaseOrderId)?.poNo ?? poRows.find((x) => x.id === i.purchaseOrderId)?.prNo ?? "",
          company: o?.companyName || o?.name || "",
          address: o?.companyAddress ?? "",
          establishment: o?.mdaEstablishmentNo ?? "",
          date: new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, "."),
        },
      };
    }),
  };
}

// Shared by getPackingListDetail/Centralized to resolve who's currently
// shown as "last inspected by" / "approved by" per line — collected once per
// distinct user across all items rather than N+1 per row.
async function getUserNameMap(userIds: (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter((v): v is string => !!v))];
  if (ids.length === 0) return new Map();
  const rows = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

// Cross-org view for members explicitly granted purchase-order:read:centralized
// (packing list reads already ride on purchase-order:read org-scoped, so
// centralized reads ride on its centralized counterpart too) — every
// packing list recorded under any org the same owner controls.
export async function getPackingListsCentralized(): Promise<CentralizedPackingList[]> {
  const { orgId, userId } = await requireAccess("packing-list:read:centralized");
  const ownerOrgIds = await getOwnerOrgIds(orgId);

  const rows = await db
    .select({ pl: packingList, organizationName: organization.name })
    .from(packingList)
    .innerJoin(organization, eq(organization.id, packingList.organizationId))
    .where(inArray(packingList.organizationId, ownerOrgIds))
    .orderBy(desc(packingList.createdAt));
  if (rows.length === 0) return [];

  const listIds = rows.map((r) => r.pl.id);
  const [users, items] = await Promise.all([
    db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, [...new Set(rows.map((r) => r.pl.createdBy))])),
    db.select({
      id: packingListItem.id,
      packingListId: packingListItem.packingListId,
      qtyExpected: packingListItem.qtyExpected,
      draftQtyReceived: packingListItem.draftQtyReceived,
      draftQtyReturn: packingListItem.draftQtyReturn,
      draftInspectedAt: packingListItem.draftInspectedAt,
    }).from(packingListItem).where(and(inArray(packingListItem.packingListId, listIds), isNull(packingListItem.removedAt))),
  ]);
  const userMap = Object.fromEntries(users.map((u) => [u.id, u.name]));
  const itemCounts: Record<string, number> = {};
  for (const it of items) itemCounts[it.packingListId] = (itemCounts[it.packingListId] ?? 0) + 1;

  // Acceptance per packing list
  const completedIds = new Set(rows.filter((r) => r.pl.status === "completed").map((r) => r.pl.id));
  const completedLineIds = items.filter((i) => completedIds.has(i.packingListId)).map((i) => i.id);
  const grLines = completedLineIds.length === 0 ? [] : await db
    .select({ lineId: goodsReceiptItem.packingListItemId, qtyReceived: goodsReceiptItem.qtyReceived, qtyGood: goodsReceiptItem.qtyGood, qtyReturn: goodsReceiptItem.qtyReturn })
    .from(goodsReceiptItem)
    .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
    .where(and(inArray(goodsReceiptItem.packingListItemId, completedLineIds), eq(goodsReceipt.status, "confirmed")));
  const grByLine = new Map<string, typeof grLines>();
  for (const g of grLines) if (g.lineId) grByLine.set(g.lineId, [...(grByLine.get(g.lineId) ?? []), g]);
  const f = (v: string | null | undefined) => parseFloat(v ?? "0") || 0;
  const acceptance: Record<string, PackingListAcceptance> = {};
  for (const it of items) {
    const a = (acceptance[it.packingListId] ??= { received: 0, accepted: 0, returned: 0, expected: 0, linesCounted: 0, linesTotal: 0, partial: !completedIds.has(it.packingListId) });
    a.linesTotal++;
    if (completedIds.has(it.packingListId)) {
      const gs = grByLine.get(it.id);
      if (!gs?.length) continue;
      for (const g of gs) {
        a.received += f(g.qtyReceived);
        a.accepted += f(g.qtyGood ?? g.qtyReceived);
        a.returned += f(g.qtyReturn);
      }
    } else {
      if (!it.draftInspectedAt) continue;
      const received = f(it.draftQtyReceived ?? it.qtyExpected);
      const ret = f(it.draftQtyReturn);
      a.received += received;
      a.accepted += Math.max(0, received - ret);
      a.returned += ret;
    }
    a.expected += f(it.qtyExpected);
    a.linesCounted++;
  }
  const pendingRows = await db
    .select({ packingListId: packingListAmendment.packingListId })
    .from(packingListAmendment)
    .where(and(inArray(packingListAmendment.packingListId, listIds), eq(packingListAmendment.status, "pending")));
  const pendingRevisions = await db
    .select({ packingListId: packingListRevision.packingListId })
    .from(packingListRevision)
    .where(and(inArray(packingListRevision.packingListId, listIds), eq(packingListRevision.status, "pending")));
  const pendingCounts: Record<string, number> = {};
  for (const r of [...pendingRows, ...pendingRevisions]) pendingCounts[r.packingListId] = (pendingCounts[r.packingListId] ?? 0) + 1;

  // Resolve inspect rights once per distinct org among the results (not once
  // per row) to avoid N+1 permission fetches.
  const callerPerms = await getUserPermissions(userId, orgId);
  const distinctOtherOrgIds = [...new Set(rows.map((r) => r.pl.organizationId))].filter((oid) => oid !== orgId);
  const otherOrgPermsEntries = await Promise.all(
    distinctOtherOrgIds.map(async (oid) => [oid, await getUserPermissions(userId, oid)] as const),
  );
  const orgPermsMap = new Map<string, string[]>([[orgId, callerPerms], ...otherOrgPermsEntries]);
  const hasCentralizedInspect = hasAccess(callerPerms, "packing-list:inspect:centralized");

  return rows.map(({ pl, organizationName }) => {
    const snap = pl.supplierSnapshot as { name?: string } | null;
    return {
      ...pl,
      createdByName: userMap[pl.createdBy] ?? null,
      supplierName: snap?.name ?? null,
      itemCount: itemCounts[pl.id] ?? 0,
      pendingChanges: pendingCounts[pl.id] ?? 0,
      acceptance: pl.status === "cancelled" || !acceptance[pl.id]?.linesCounted ? null : acceptance[pl.id],
      organizationName,
      isOwnOrg: pl.organizationId === orgId,
      canInspect: hasCentralizedInspect || hasAccess(orgPermsMap.get(pl.organizationId) ?? [], "packing-list:inspect"),
    };
  });
}

// Same detail as getPackingListDetail, but resolvable across every org the
// caller's owner controls — for members explicitly granted
// purchase-order:read:centralized. Cancelling still only works when it's the
// caller's own active org (isOwnOrg); inspecting works whenever canInspect is
// true — see CentralizedPackingList.
export async function getPackingListDetailCentralized(id: string): Promise<CentralizedPackingListWithItems | null> {
  const { orgId, userId } = await requireAccess("packing-list:read:centralized");
  const ownerOrgIds = await getOwnerOrgIds(orgId);

  const [row] = await db
    .select({ pl: packingList, organizationName: organization.name, businessType: organizationProfile.businessType })
    .from(packingList)
    .innerJoin(organization, eq(organization.id, packingList.organizationId))
    .leftJoin(organizationProfile, eq(organizationProfile.organizationId, packingList.organizationId))
    .where(and(eq(packingList.id, id), inArray(packingList.organizationId, ownerOrgIds)));
  if (!row) return null;
  const { pl, organizationName, businessType } = row;
  // a completed list shows every accepted line's lot — issue any still missing first (safe to repeat)
  if (pl.status === "completed") await assignLotNumbers(id).catch((e) => console.error("assignLotNumbers failed:", e));

  const [items, userRows, grs] = await Promise.all([
    db.select().from(packingListItem).where(eq(packingListItem.packingListId, id)).orderBy(asc(packingListItem.rowNo)),
    db.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, pl.createdBy)),
    db.select({ id: goodsReceipt.id, grNo: goodsReceipt.grNo, purchaseOrderId: goodsReceipt.purchaseOrderId, status: goodsReceipt.status })
      .from(goodsReceipt)
      .where(eq(goodsReceipt.packingListId, id)),
  ]);

  const poIds = [...new Set([...grs.map((g) => g.purchaseOrderId), ...items.map((i) => i.purchaseOrderId)])];
  const poRows = poIds.length > 0
    ? await db.select({ id: purchaseOrder.id, poNo: purchaseOrder.poNo, prNo: purchaseOrder.prNo }).from(purchaseOrder).where(inArray(purchaseOrder.id, poIds))
    : [];
  const poNoMap = Object.fromEntries(poRows.map((p) => [p.id, p.poNo]));
  const nameMap = await getUserNameMap(items.flatMap((i) => [i.draftInspectedBy, i.draftApprovedBy]));
  const photosByItem = await getPhotosForItems(items.map((i) => i.id));
  const replacementsByItem = await getReplacementsForLines(items.map((i) => i.id));
  const poLineByItem = await getPoLineContext(id, items.map((i) => i.purchaseOrderItemId));
  const amendmentsByItem = await getAmendmentsForLines(id);

  const enrichedItems: PackingListItemEnriched[] = await Promise.all(
    items.map(async (i) => {
      let imageUrl: string | null = null;
      if (i.imageKey) {
        try {
          const cmd = new GetObjectCommand({ Bucket: PROCUREMENT_DOCS_BUCKET, Key: i.imageKey });
          imageUrl = await getSignedUrl(s3, cmd, { expiresIn: 7200 });
        } catch {}
      }
      return {
        ...i,
        imageUrl,
        draftInspectedByName: i.draftInspectedBy ? (nameMap.get(i.draftInspectedBy) ?? null) : null,
        draftApprovedByName: i.draftApprovedBy ? (nameMap.get(i.draftApprovedBy) ?? null) : null,
        photos: photosByItem.get(i.id) ?? [],
        poLineNo: poLineByItem.get(i.purchaseOrderItemId)?.rowNo ?? null,
        history: poLineByItem.get(i.purchaseOrderItemId)?.history ?? null,
        amendments: amendmentsByItem.get(i.id) ?? [],
        replacements: replacementsByItem.get(i.id) ?? [],
      };
    }),
  );

  const callerPerms = await getUserPermissions(userId, orgId);
  const targetPerms = pl.organizationId === orgId ? callerPerms : await getUserPermissions(userId, pl.organizationId);
  const canInspect = hasAccess(callerPerms, "packing-list:inspect:centralized") || hasAccess(targetPerms, "packing-list:inspect");

  return {
    ...pl,
    items: withoutPrices(enrichedItems),
    revisions: await getRevisionsForPackingList(pl.id),
    createdByName: userRows[0]?.name ?? null,
    goodsReceipts: grs.map((g) => ({ ...g, poNo: poNoMap[g.purchaseOrderId] ?? null })),
    purchaseOrders: poRows,
    organizationName,
    isOwnOrg: pl.organizationId === orgId,
    businessType: businessType ?? "trading",
    canInspect,
  };
}

// ── Mutations ───────────────────────────────────────────────────────────────

export async function createPackingList(input: CreatePackingListInput): Promise<PackingListRow> {
  const { orgId, userId } = await requireAccess("packing-list:create");

  if (input.items.length === 0) throw new Error("Add at least one item");

  const [sup] = await db
    .select()
    .from(supplier)
    .where(and(eq(supplier.id, input.supplierId), eq(supplier.organizationId, orgId)));
  if (!sup) throw new Error("Supplier not found");

  // Re-validate remaining quantity server-side rather than trusting the client
  const itemIds = [...new Set(input.items.map((i) => i.purchaseOrderItemId))];
  const poItems = await db.select().from(purchaseOrderItem).where(inArray(purchaseOrderItem.id, itemIds));
  const poItemMap = Object.fromEntries(poItems.map((i) => [i.id, i]));

  const [grItems, plItems] = await Promise.all([
    // qtyGood (not qtyReceived) and recalled GRs excluded — same reasoning as
    // getPackableItemsForSupplier above: a returned-to-supplier qty was never
    // actually kept, so it must still show as remaining, or this exact
    // re-validation rejects the very re-pack it's supposed to allow.
    db.select({ purchaseOrderItemId: goodsReceiptItem.purchaseOrderItemId, qtyGood: goodsReceiptItem.qtyGood, qtyReceived: goodsReceiptItem.qtyReceived })
      .from(goodsReceiptItem)
      .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
      .where(and(inArray(goodsReceiptItem.purchaseOrderItemId, itemIds), ne(goodsReceipt.status, "recalled"))),
    db.select({ purchaseOrderItemId: packingListItem.purchaseOrderItemId, qtyExpected: packingListItem.qtyExpected })
      .from(packingListItem)
      .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
      .where(and(inArray(packingListItem.purchaseOrderItemId, itemIds), eq(packingList.status, "pending"), isNull(packingListItem.removedAt))),
  ]);
  const receivedByItem: Record<string, number> = {};
  for (const gi of grItems) {
    if (!gi.purchaseOrderItemId) continue;
    const accepted = parseFloat(gi.qtyGood ?? gi.qtyReceived ?? "0") || 0;
    receivedByItem[gi.purchaseOrderItemId] = (receivedByItem[gi.purchaseOrderItemId] ?? 0) + accepted;
  }
  const reservedByItem: Record<string, number> = {};
  for (const pi of plItems) {
    reservedByItem[pi.purchaseOrderItemId] = (reservedByItem[pi.purchaseOrderItemId] ?? 0) + (parseFloat(pi.qtyExpected ?? "0") || 0);
  }

  // Lines flagged packAgain must have a returned/short history on a completed
  // packing list (receipt not recalled), same test the create page uses to list them.
  const againIds = [...new Set(input.items.filter((i) => i.packAgain).map((i) => i.purchaseOrderItemId))];
  const withHistory = new Set<string>();
  if (againIds.length > 0) {
    const hist = await db
      .select({
        purchaseOrderItemId: packingListItem.purchaseOrderItemId,
        qtyExpected: packingListItem.qtyExpected,
        qtyReceived: goodsReceiptItem.qtyReceived,
        qtyReturn: goodsReceiptItem.qtyReturn,
        returnStatus: goodsReceiptItem.returnStatus,
      })
      .from(packingListItem)
      .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
      .innerJoin(goodsReceiptItem, eq(goodsReceiptItem.packingListItemId, packingListItem.id))
      .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
      .where(and(
        inArray(packingListItem.purchaseOrderItemId, againIds),
        eq(packingList.status, "completed"),
        ne(goodsReceipt.status, "recalled"),
      ));
    for (const h of hist) {
      const returned = h.returnStatus === "pending" ? parseFloat(h.qtyReturn ?? "0") || 0 : 0;
      const short = (parseFloat(h.qtyExpected) || 0) - (parseFloat(h.qtyReceived) || 0);
      if (returned > 0 || short > 0) withHistory.add(h.purchaseOrderItemId);
    }
  }

  for (const item of input.items) {
    const poItem = poItemMap[item.purchaseOrderItemId];
    if (!poItem) throw new Error("One of the selected items no longer exists");
    if (item.packAgain) {
      if (!withHistory.has(item.purchaseOrderItemId)) {
        throw new Error(`${poItem.productCode ?? "An item"} has no earlier return or shortage, so it can't be packed beyond what's remaining`);
      }
      if (!((parseFloat(item.qtyExpected) || 0) > 0)) throw new Error(`Quantity for ${poItem.productCode ?? "an item"} must be greater than 0`);
      continue;
    }
    const ordered = parseFloat(poItem.qty ?? "0") || 0;
    const remaining = poItem.shortfallClosedStatus ? 0 : ordered - (receivedByItem[item.purchaseOrderItemId] ?? 0) - (reservedByItem[item.purchaseOrderItemId] ?? 0);
    const qty = parseFloat(item.qtyExpected) || 0;
    if (qty <= 0) throw new Error(`Quantity for ${poItem.productCode ?? "an item"} must be greater than 0`);
    if (qty > remaining + 1e-9) {
      throw new Error(`Quantity for ${poItem.productCode ?? "an item"} exceeds what's remaining to pack (${remaining})`);
    }
  }

  const packingListNo = await generatePackingListNo(orgId);

  const [pl] = await db
    .insert(packingList)
    .values({
      id: nanoid(),
      organizationId: orgId,
      packingListNo,
      supplierId: input.supplierId,
      supplierSnapshot: { name: sup.name, address: sup.address ?? undefined, contactPerson: sup.contactPerson ?? undefined, contactNo: sup.contactNo ?? undefined, email: sup.email ?? undefined },
      supplierRefNo: input.supplierRefNo ?? null,
      expectedDate: input.expectedDate ?? null,
      notes: input.notes ?? null,
      createdBy: userId,
    })
    .returning();

  await db.insert(packingListItem).values(
    input.items.map((item, rowNo) => ({
      id: nanoid(),
      packingListId: pl.id,
      rowNo,
      purchaseOrderId: item.purchaseOrderId,
      purchaseOrderItemId: item.purchaseOrderItemId,
      productId: item.productId ?? null,
      productCode: item.productCode ?? null,
      description: item.description ?? null,
      qtyExpected: item.qtyExpected,
      uom: item.uom ?? null,
      // the supplier PO's own price, not one sent by the page
      unitPrice: poItemMap[item.purchaseOrderItemId].unitPrice ?? "0",
      currency: poItemMap[item.purchaseOrderItemId].currency ?? item.currency ?? "MYR",
      sourcingType: item.sourcingType ?? null,
      designBrandName: item.designBrandName ?? null,
      designBrandCode: item.designBrandCode ?? null,
      privateLabelCode: item.privateLabelCode ?? null,
      imageKey: item.imageKey ?? null,
      designBrandSource: item.designBrandSource ?? null,
      privateLabelSource: item.privateLabelSource ?? null,
      oemEditedBy: item.oemEditedBy ?? null,
      descriptionSource: item.descriptionSource ?? null,
      isAdditional: item.isAdditional ?? false,
      editedBy: item.editedBy ?? null,
      setGroupId: item.setGroupId ?? null,
      setGroupLabel: item.setGroupLabel ?? null,
      customerId: item.customerId ?? null,
      customerOrganizationId: item.customerOrganizationId ?? null,
      customerName: item.customerName ?? null,
      customerOrganization: item.customerOrganization ?? null,
      customerPoNo: item.customerPoNo ?? null,
    })),
  );
  await fillPackingListItemCustomers(pl.id);

  await autoLinkReplacementsForPackingList(pl.id, orgId, userId);

  revalidatePath("/dashboard/procurement/packing-list");
  return pl;
}

export interface CompleteInspectionInput {
  receivedDate: Date;
  notes?: string;
}

// Shared by every entry point below that touches an in-progress inspection —
// resolves whether the caller may inspect a packing list belonging to
// plOrgId, given their own active org. Own-org just needs packing-list:inspect;
// cross-org needs either the dedicated packing-list:inspect:centralized
// grant, or packing-list:inspect evaluated specifically in the packing
// list's own org (which itself falls back to sibling-org role resolution,
// same mechanism as canEditPoAcrossOrgs in server/purchase-order.ts).
async function assertCanInspectPackingList(plOrgId: string, callerOrgId: string, userId: string): Promise<void> {
  if (plOrgId === callerOrgId) {
    const perms = await getUserPermissions(userId, callerOrgId);
    if (!hasAccess(perms, "packing-list:inspect")) throw new UserError("You don't have permission to do this");
    return;
  }
  const ownerOrgIds = await getOwnerOrgIds(callerOrgId);
  if (!ownerOrgIds.includes(plOrgId)) throw new UserError("You don't have permission to do this");
  const callerPerms = await getUserPermissions(userId, callerOrgId);
  const targetPerms = await getUserPermissions(userId, plOrgId);
  if (!hasAccess(callerPerms, "packing-list:inspect:centralized") && !hasAccess(targetPerms, "packing-list:inspect")) {
    throw new UserError("You don't have permission to do this");
  }
}

// Same shape again, for asking to change a completed packing list. Own-org
// needs packing-list:amend; a sibling org's packing list needs the dedicated
// packing-list:amend:centralized grant, or packing-list:amend evaluated in
// that packing list's own org.
async function assertCanAmendPackingList(plOrgId: string, callerOrgId: string, userId: string): Promise<void> {
  if (plOrgId === callerOrgId) {
    const perms = await getUserPermissions(userId, callerOrgId);
    if (!hasAccess(perms, "packing-list:amend")) throw new Error("You don't have permission to do this");
    return;
  }
  const ownerOrgIds = await getOwnerOrgIds(callerOrgId);
  if (!ownerOrgIds.includes(plOrgId)) throw new Error("You don't have permission to do this");
  const callerPerms = await getUserPermissions(userId, callerOrgId);
  const targetPerms = await getUserPermissions(userId, plOrgId);
  if (!hasAccess(callerPerms, "packing-list:amend:centralized") && !hasAccess(targetPerms, "packing-list:amend")) {
    throw new Error("You don't have permission to do this");
  }
}

// For the interim discrepancy report: while inspection is still open its
// figures are drafts, shown only to people who could be inspecting it.
export async function canInspectPackingList(plOrganizationId: string): Promise<boolean> {
  const { orgId, userId } = await getSession();
  try {
    await assertCanInspectPackingList(plOrganizationId, orgId, userId);
    return true;
  } catch {
    return false;
  }
}

// For the detail pages: may the viewer ask for changes on this packing list?
export async function canAmendPackingList(plOrganizationId: string): Promise<boolean> {
  const { orgId, userId } = await getSession();
  try {
    await assertCanAmendPackingList(plOrganizationId, orgId, userId);
    return true;
  } catch {
    return false;
  }
}

// Same shape as assertCanInspectPackingList above, but for the approval
// stage. Own-org just needs packing-list:approve (the Org-Approvals-managed
// key, with its self-action-allowed setting); cross-org needs either the
// dedicated packing-list:approve:centralized grant (a plain permission,
// managed at /dashboard/admin/permissions like inspect:centralized — not
// part of the Org Approvals self-action system), or packing-list:approve
// evaluated specifically in the packing list's own org.
async function assertCanApprovePackingList(plOrgId: string, callerOrgId: string, userId: string): Promise<void> {
  if (plOrgId === callerOrgId) {
    const perms = await getUserPermissions(userId, callerOrgId);
    if (!hasAccess(perms, "packing-list:approve")) throw new UserError("You don't have permission to do this");
    return;
  }
  const ownerOrgIds = await getOwnerOrgIds(callerOrgId);
  if (!ownerOrgIds.includes(plOrgId)) throw new UserError("You don't have permission to do this");
  const callerPerms = await getUserPermissions(userId, callerOrgId);
  const targetPerms = await getUserPermissions(userId, plOrgId);
  if (!hasAccess(callerPerms, "packing-list:approve:centralized") && !hasAccess(targetPerms, "packing-list:approve")) {
    throw new UserError("You don't have permission to do this");
  }
}

export type InspectionPhotoCategory = "return" | "repair" | "accept";

export type InspectionPhoto = {
  id: string;
  imageKey: string;
  url: string;
  category: InspectionPhotoCategory;
  // photo or video — follows from the file's extension (lib/inspection-media)
  kind: InspectionMediaKind;
  uploadedByName: string | null;
  createdAt: Date;
  // Set when it came in with a change request after inspection was
  // completed (see LineAmendment.photos) — only approved ones reach a line.
  amendmentId: string | null;
};

// A presigned link to a photo or video. A .mov from an iPhone is H.264 inside
// a QuickTime box: served as video/mp4 it plays in Chrome and Edge too, not
// only Safari.
function inspectionMediaUrl(key: string): Promise<string> {
  const mov = extOf(key) === "mov";
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: ITEM_INSPECTIONS_BUCKET, Key: key, ...(mov && { ResponseContentType: "video/mp4" }) }), { expiresIn: 7200 });
}

// Shared by every read path that shows inspection photos (own-org detail,
// centralized detail, the inspect page's poll) — one batched query + one
// batch of presigned URLs per call, not N+1 per item.
// packing_list_item id → its post-completion amendment requests, oldest first
async function getAmendmentsForLines(packingListId: string): Promise<Map<string, LineAmendment[]>> {
  const rows = await db
    .select()
    .from(packingListAmendment)
    .where(eq(packingListAmendment.packingListId, packingListId))
    .orderBy(asc(packingListAmendment.requestedAt));
  const names = await getUserNameMap(rows.flatMap((r) => [r.requestedBy, r.decidedBy]));
  const photoRows = rows.length > 0
    ? await db.select().from(inspectionPhoto)
      .where(inArray(inspectionPhoto.amendmentId, rows.map((r) => r.id)))
      .orderBy(asc(inspectionPhoto.createdAt))
    : [];
  const uploaderNames = await getUserNameMap(photoRows.map((p) => p.uploadedBy));
  const photosByAmendment = new Map<string, InspectionPhoto[]>();
  await Promise.all(photoRows.map(async (p) => {
    const url = await inspectionMediaUrl(p.imageKey);
    const arr = photosByAmendment.get(p.amendmentId!) ?? [];
    arr.push({ id: p.id, imageKey: p.imageKey, url, category: p.category as InspectionPhotoCategory, kind: mediaKindOf(p.imageKey), uploadedByName: uploaderNames.get(p.uploadedBy) ?? null, createdAt: p.createdAt, amendmentId: p.amendmentId });
    photosByAmendment.set(p.amendmentId!, arr);
  }));
  for (const arr of photosByAmendment.values()) arr.sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
  const out = new Map<string, LineAmendment[]>();
  const n = (v: string) => parseFloat(v) || 0;
  for (const a of rows) {
    const arr = out.get(a.packingListItemId) ?? [];
    arr.push({
      id: a.id,
      kind: a.kind as LineAmendment["kind"],
      status: a.status as LineAmendment["status"],
      grNo: a.grNo,
      oldQtyReceived: n(a.oldQtyReceived), newQtyReceived: n(a.newQtyReceived),
      oldQtyReturn: n(a.oldQtyReturn), newQtyReturn: n(a.newQtyReturn),
      oldQtyRepair: n(a.oldQtyRepair), newQtyRepair: n(a.newQtyRepair),
      stockDelta: n(a.stockDelta),
      reason: a.reason,
      requestedById: a.requestedBy,
      requestedByName: names.get(a.requestedBy) ?? null,
      requestedAt: a.requestedAt,
      decidedByName: a.decidedBy ? (names.get(a.decidedBy) ?? null) : null,
      decidedAt: a.decidedAt,
      decisionNotes: a.decisionNotes,
      photos: photosByAmendment.get(a.id) ?? [],
    });
    out.set(a.packingListItemId, arr);
  }
  return out;
}

// purchase_order_item id → its line no. and qty on the PO, plus every receipt
// of that PO line made OUTSIDE this packing list (earlier/later packing lists
// and direct GRs; recalled GRs left out) — so a line can say "already
// received N× before" and warn when this delivery takes the PO line over.
async function getPoLineContext(
  packingListId: string,
  poItemIds: string[],
): Promise<Map<string, { rowNo: number; history: LineReceiptHistory }>> {
  const ids = [...new Set(poItemIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  const [lines, receipts, replacementLines] = await Promise.all([
    db
      .select({ id: purchaseOrderItem.id, rowNo: purchaseOrderItem.rowNo, qty: purchaseOrderItem.qty })
      .from(purchaseOrderItem)
      .where(inArray(purchaseOrderItem.id, ids)),
    db
      .select({
        purchaseOrderItemId: goodsReceiptItem.purchaseOrderItemId,
        qtyReceived: goodsReceiptItem.qtyReceived,
        qtyGood: goodsReceiptItem.qtyGood,
        qtyReturn: goodsReceiptItem.qtyReturn,
        returnStatus: goodsReceiptItem.returnStatus,
        returnNotes: goodsReceiptItem.returnNotes,
        returnShippedAt: goodsReceiptItem.returnShippedAt,
        grId: goodsReceipt.id,
        grNo: goodsReceipt.grNo,
        at: goodsReceipt.createdAt,
        packingListId: goodsReceipt.packingListId,
        packingListNo: packingList.packingListNo,
      })
      .from(goodsReceiptItem)
      .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
      .leftJoin(packingList, eq(goodsReceipt.packingListId, packingList.id))
      .where(and(
        inArray(goodsReceiptItem.purchaseOrderItemId, ids),
        ne(goodsReceipt.status, "recalled"),
        or(isNull(goodsReceipt.packingListId), ne(goodsReceipt.packingListId, packingListId)),
      ))
      .orderBy(asc(goodsReceipt.createdAt)),
    db
      .select({ packingListId: packingListItem.packingListId, purchaseOrderItemId: packingListItem.purchaseOrderItemId })
      .from(returnReplacementAttempt)
      .innerJoin(packingListItem, eq(returnReplacementAttempt.packingListItemId, packingListItem.id))
      .where(inArray(packingListItem.purchaseOrderItemId, ids)),
  ]);
  const replacementKeys = new Set(replacementLines.map((r) => `${r.packingListId}|${r.purchaseOrderItemId}`));

  const out = new Map<string, { rowNo: number; history: LineReceiptHistory }>();
  for (const l of lines) {
    out.set(l.id, { rowNo: l.rowNo, history: { poQty: parseFloat(l.qty) || 0, otherAccepted: 0, receipts: [] } });
  }
  for (const r of receipts) {
    const entry = r.purchaseOrderItemId ? out.get(r.purchaseOrderItemId) : undefined;
    if (!entry) continue;
    const received = parseFloat(r.qtyReceived) || 0;
    // Same rule as getPackableItemsForSupplier: qtyGood when inspected,
    // qtyReceived for a plain direct GR with no inspection split
    const accepted = parseFloat(r.qtyGood ?? r.qtyReceived) || 0;
    const returned = parseFloat(r.qtyReturn ?? "0") || 0;
    entry.history.otherAccepted += accepted;
    entry.history.receipts.push({
      grId: r.grId,
      grNo: r.grNo,
      at: r.at,
      packingListId: r.packingListId,
      packingListNo: r.packingListNo,
      received,
      accepted,
      returned,
      returnReason: returned > 0 ? r.returnNotes : null,
      returnOpen: returned > 0 && r.returnStatus === "pending",
      returnSentBack: returned > 0 && !!r.returnShippedAt,
      isReplacement: !!r.packingListId && replacementKeys.has(`${r.packingListId}|${r.purchaseOrderItemId}`),
    });
  }
  return out;
}

async function getPhotosForItems(itemIds: string[]): Promise<Map<string, InspectionPhoto[]>> {
  const map = new Map<string, InspectionPhoto[]>();
  if (itemIds.length === 0) return map;

  // A photo attached to a change request only becomes the line's evidence
  // once that request is approved; until then it lives on the request.
  const rows = (await db
    .select({ photo: inspectionPhoto })
    .from(inspectionPhoto)
    .leftJoin(packingListAmendment, eq(inspectionPhoto.amendmentId, packingListAmendment.id))
    .where(and(
      inArray(inspectionPhoto.packingListItemId, itemIds),
      or(isNull(inspectionPhoto.amendmentId), eq(packingListAmendment.status, "approved")),
    ))
    .orderBy(asc(inspectionPhoto.createdAt))).map((r) => r.photo);
  if (rows.length === 0) return map;

  const uploaderIds = [...new Set(rows.map((r) => r.uploadedBy))];
  const uploaders = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, uploaderIds));
  const nameOf = (id: string) => uploaders.find((u) => u.id === id)?.name ?? null;

  await Promise.all(
    rows.map(async (r) => {
      const url = await inspectionMediaUrl(r.imageKey);
      const arr = map.get(r.packingListItemId) ?? [];
      arr.push({ id: r.id, imageKey: r.imageKey, url, category: r.category as InspectionPhotoCategory, kind: mediaKindOf(r.imageKey), uploadedByName: nameOf(r.uploadedBy), createdAt: r.createdAt, amendmentId: r.amendmentId });
      map.set(r.packingListItemId, arr);
    }),
  );
  return map;
}

// Requested per packingListItemId (not just a bare "any inspector" check) so
// the upload URL is scoped to a specific packing list's own authorization —
// the same rules as saveInspectionLineDraft. category groups the photo under
// the matching Return, Repair or Accepted-remark box on the inspect form — a line split
// across both needs its evidence kept straight about which is which.
export async function getInspectionPhotoUploadUrl(packingListItemId: string, filename: string, category: InspectionPhotoCategory): Promise<{ key: string; uploadUrl: string }> {
  const { orgId, userId } = await getSession();
  const [row] = await db
    .select({ pl: packingList })
    .from(packingListItem)
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(eq(packingListItem.id, packingListItemId));
  if (!row) throw new UserError("Item not found");
  if (row.pl.status !== "pending") throw new UserError("This packing list has already been inspected or cancelled");
  await assertCanInspectPackingList(row.pl.organizationId, orgId, userId);
  const ext = extOf(filename);
  if (![...IMAGE_EXTS, ...VIDEO_EXTS].includes(ext)) throw new UserError("Only photos (JPG, PNG, WebP, GIF) and videos (MP4, MOV, WebM, 3GP) can be attached");

  const safeName = filename.replace(/[^\w.-]+/g, "_").slice(-80);
  const key = `item-inspections/${packingListItemId}/${category}/${nanoid()}-${safeName}`;
  const cmd = new PutObjectCommand({ Bucket: ITEM_INSPECTIONS_BUCKET, Key: key });
  const uploadUrl = await getSignedUrl(s3, cmd, { expiresIn: 3600 });
  return { key, uploadUrl };
}

// Persists the DB row once the client has successfully PUT the file to R2.
export async function addInspectionPhoto(packingListItemId: string, imageKey: string, category: InspectionPhotoCategory): Promise<InspectionPhoto> {
  const { orgId, userId } = await getSession();
  const [row] = await db
    .select({ pl: packingList })
    .from(packingListItem)
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(eq(packingListItem.id, packingListItemId));
  if (!row) throw new UserError("Item not found");
  if (row.pl.status !== "pending") throw new UserError("This packing list has already been inspected or cancelled");
  await assertCanInspectPackingList(row.pl.organizationId, orgId, userId);
  if (!imageKey.startsWith(`item-inspections/${packingListItemId}/`)) throw new UserError("That file doesn't belong to this item");

  const [photo] = await db.insert(inspectionPhoto).values({ id: nanoid(), packingListItemId, imageKey, category, uploadedBy: userId }).returning();
  const [u] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId));
  const url = await inspectionMediaUrl(imageKey);
  return { id: photo.id, imageKey: photo.imageKey, url, category: photo.category as InspectionPhotoCategory, kind: mediaKindOf(imageKey), uploadedByName: u?.name ?? null, createdAt: photo.createdAt, amendmentId: null };
}

// A short-lived link that DOWNLOADS (not plays) one photo or video, under the
// same name the discrepancy report prints for it. Anyone who can read the
// packing list — own org via purchase-order:read, or any owned org via
// packing-list:read:centralized — can fetch its evidence. Used by the
// Download buttons and, through /api/packing-list/media/<id>, by the links
// printed in the discrepancy report PDF (a presigned URL would expire inside
// a saved PDF; this route hands out a fresh one on every click).
export async function getInspectionMediaDownload(photoId: string): Promise<{ url: string; filename: string }> {
  const { orgId, userId } = await getSession();
  const [row] = await db
    .select({ photo: inspectionPhoto, item: packingListItem, pl: packingList })
    .from(inspectionPhoto)
    .innerJoin(packingListItem, eq(inspectionPhoto.packingListItemId, packingListItem.id))
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(eq(inspectionPhoto.id, photoId));
  if (!row) throw new UserError("File not found");

  const perms = await getUserPermissions(userId, orgId);
  const ownOrg = row.pl.organizationId === orgId && hasAccess(perms, "purchase-order:read");
  const centralized = !ownOrg && hasAccess(perms, "packing-list:read:centralized") && (await getOwnerOrgIds(orgId)).includes(row.pl.organizationId);
  if (!ownOrg && !centralized) throw new UserError("You don't have permission to do this");

  // n = position among this line's evidence of the same category and kind
  const sameKind = (await db
    .select({ id: inspectionPhoto.id, imageKey: inspectionPhoto.imageKey })
    .from(inspectionPhoto)
    .where(and(eq(inspectionPhoto.packingListItemId, row.item.id), eq(inspectionPhoto.category, row.photo.category)))
    .orderBy(asc(inspectionPhoto.createdAt)))
    .filter((p) => mediaKindOf(p.imageKey) === mediaKindOf(row.photo.imageKey));
  const n = Math.max(1, sameKind.findIndex((p) => p.id === photoId) + 1);
  const filename = inspectionMediaFilename(row.pl.packingListNo, row.item.rowNo, row.photo.category, n, row.photo.imageKey);

  const mov = extOf(row.photo.imageKey) === "mov";
  const url = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: ITEM_INSPECTIONS_BUCKET,
      Key: row.photo.imageKey,
      ResponseContentDisposition: `attachment; filename="${filename}"`,
      ...(mov && { ResponseContentType: "video/mp4" }),
    }),
    { expiresIn: 600 },
  );
  return { url, filename };
}

// Anyone who can inspect this packing list can remove any photo on it, not
// just their own upload — same shared-editing model as the qty/notes fields.
export async function deleteInspectionPhoto(photoId: string): Promise<void> {
  const { orgId, userId } = await getSession();
  const [row] = await db
    .select({ photo: inspectionPhoto, pl: packingList })
    .from(inspectionPhoto)
    .innerJoin(packingListItem, eq(inspectionPhoto.packingListItemId, packingListItem.id))
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(eq(inspectionPhoto.id, photoId));
  if (!row) throw new UserError("Photo not found");
  if (row.pl.status !== "pending") throw new UserError("This packing list has already been inspected or cancelled");
  await assertCanInspectPackingList(row.pl.organizationId, orgId, userId);

  await db.delete(inspectionPhoto).where(eq(inspectionPhoto.id, photoId));
  await s3.send(new DeleteObjectCommand({ Bucket: ITEM_INSPECTIONS_BUCKET, Key: row.photo.imageKey })).catch(() => {});
}

export interface InspectionLineDraftInput {
  qtyReceived: string;
  qtyReturn: string;
  qtyRepair: string;
  returnNotes?: string;
  repairNotes?: string;
  /** Remark on stock that is still accepted */
  acceptNotes?: string;
}

// Autosaved as soon as someone edits a line on the inspect form — this IS
// the draft, there's no separate submit-a-whole-form step. Independent
// per-line saves are what let several people inspect different lines of the
// same packing list at the same time without stepping on each other; two
// people editing the exact same line still just resolve last-write-wins,
// same as any other field in this app.
export async function saveInspectionLineDraft(packingListItemId: string, input: InspectionLineDraftInput): Promise<{ inspectedByName: string | null; inspectedById: string; inspectedAt: Date }> {
  const { orgId, userId } = await getSession();

  const [row] = await db
    .select({ item: packingListItem, pl: packingList })
    .from(packingListItem)
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(eq(packingListItem.id, packingListItemId));
  if (!row) throw new UserError("Item not found");
  if (row.pl.status !== "pending") throw new UserError("This packing list has already been inspected or cancelled");
  if (row.item.removedAt) throw new UserError("This line was removed from the packing list");

  await assertCanInspectPackingList(row.pl.organizationId, orgId, userId);

  const received = parseFloat(input.qtyReceived) || 0;
  const ret = parseFloat(input.qtyReturn) || 0;
  const repair = parseFloat(input.qtyRepair) || 0;
  if (received < 0) throw new UserError("Received quantity can't be negative");
  if (ret + repair > received + 1e-9) throw new UserError("Return + repair quantity can't exceed received quantity");

  const inspectedAt = new Date();
  await db
    .update(packingListItem)
    .set({
      draftQtyReceived: input.qtyReceived,
      draftQtyReturn: input.qtyReturn,
      draftQtyRepair: input.qtyRepair,
      draftReturnNotes: input.returnNotes || null,
      draftRepairNotes: input.repairNotes || null,
      draftAcceptNotes: input.acceptNotes || null,
      draftInspectedBy: userId,
      draftInspectedAt: inspectedAt,
      // Any edit invalidates a prior approval/rejection — the numbers being
      // signed off on just changed, so this line needs review again.
      draftApprovalStatus: "pending",
      draftApprovalNotes: null,
      draftApprovedBy: null,
      draftApprovedAt: null,
    })
    .where(eq(packingListItem.id, packingListItemId));

  const [u] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId));
  return { inspectedByName: u?.name ?? null, inspectedById: userId, inspectedAt };
}

// The approval stage that gates completePackingListInspection — a second
// person (packing-list:approve) reviews each inspected line's numbers before
// they can be locked into a Goods Receipt. Self-approval is blocked/allowed
// per-org via Org Approvals (see lib/approvals/constants.ts), same mechanism
// as every other approve workflow in this app.
export async function approveInspectionLine(
  packingListItemId: string,
  decision: "approved" | "rejected",
  notes?: string,
): Promise<{ approvedByName: string | null; approvedAt: Date; error?: undefined } | { error: string }> {
  try {
    return await decideInspectionLine(packingListItemId, decision, notes);
  } catch (e) {
    return { error: userMessage(e) };
  }
}

async function decideInspectionLine(
  packingListItemId: string,
  decision: "approved" | "rejected",
  notes?: string,
): Promise<{ approvedByName: string | null; approvedAt: Date }> {
  const { orgId, userId } = await getSession();

  const [row] = await db
    .select({ item: packingListItem, pl: packingList })
    .from(packingListItem)
    .innerJoin(packingList, eq(packingListItem.packingListId, packingList.id))
    .where(eq(packingListItem.id, packingListItemId));
  if (!row) throw new UserError("Item not found");
  if (row.pl.status !== "pending") throw new UserError("This packing list has already been inspected or cancelled");
  if (row.item.removedAt) throw new UserError("This line was removed from the packing list");

  await assertCanApprovePackingList(row.pl.organizationId, orgId, userId);
  // Self-action-allowed is a setting of the org the packing list actually
  // belongs to, not the caller's currently-active org. A line nobody has
  // touched yet has no "owner" to self-check against — falls through to the
  // normal approve path, since approving its untouched default (fully
  // accepted, qtyExpected) is a legitimate outcome, not a rubber-stamp of
  // someone else's numbers.
  //
  // Cross-org approval (the caller's active org differs from the packing
  // list's own org — i.e. they got here via packing-list:approve:centralized
  // or an owner's sibling-org membership) gets its own, separately
  // configurable self-action rule rather than sharing the local one — see
  // DEFAULT_SELF_ACTION_ALLOWED in lib/approvals/constants.ts.
  if (row.item.draftInspectedBy) {
    const selfActionKey = orgId === row.pl.organizationId ? "packing-list:approve" : "packing-list:approve:centralized";
    await assertSelfActionAllowed(row.pl.organizationId, selfActionKey, row.item.draftInspectedBy, userId, decision === "approved" ? "approve" : "reject");
  }

  const approvedAt = new Date();
  await db
    .update(packingListItem)
    .set({
      draftApprovalStatus: decision,
      draftApprovalNotes: notes || null,
      draftApprovedBy: userId,
      draftApprovedAt: approvedAt,
    })
    .where(eq(packingListItem.id, packingListItemId));

  const [u] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId));
  revalidatePath(`/dashboard/procurement/packing-list/${row.pl.id}/inspect`);
  revalidatePath(`/dashboard/procurement/packing-list/centralized/${row.pl.id}/inspect`);
  return { approvedByName: u?.name ?? null, approvedAt };
}

// Lets the inspect page decide whether to render approve/reject controls at
// all, without throwing — most people viewing this page only have
// packing-list:inspect, not packing-list:approve. Takes the packing list's
// own org (not necessarily the caller's active org) so this works correctly
// from the centralized cross-org inspect page too.
//
// Also returns what the page needs to hide the buttons on a *specific* line
// rather than just the whole page: currentUserId (to compare against each
// line's draftInspectedBy) and selfApprovalAllowed (the org's setting for
// whether that comparison even matters) — mirrors the selfActionKey branch
// in approveInspectionLine so the button's visibility never promises an
// action the server would then reject.
export async function canApprovePackingListInspection(plOrganizationId: string): Promise<{
  canApprove: boolean;
  currentUserId: string;
  selfApprovalAllowed: boolean;
}> {
  const { orgId, userId } = await getSession();
  let canApprove = true;
  try {
    await assertCanApprovePackingList(plOrganizationId, orgId, userId);
  } catch {
    canApprove = false;
  }
  const selfActionKey = orgId === plOrganizationId ? "packing-list:approve" : "packing-list:approve:centralized";
  const selfApprovalAllowed = await isSelfActionAllowed(plOrganizationId, selfActionKey);
  return { canApprove, currentUserId: userId, selfApprovalAllowed };
}

export type InspectionLineState = {
  packingListItemId: string;
  draftQtyReceived: string | null;
  draftQtyReturn: string | null;
  draftQtyRepair: string | null;
  draftReturnNotes: string | null;
  draftRepairNotes: string | null;
  draftAcceptNotes: string | null;
  inspectedByName: string | null;
  inspectedById: string | null;
  inspectedAt: Date | null;
  approvalStatus: string | null;
  approvalNotes: string | null;
  approvedByName: string | null;
  approvedAt: Date | null;
  photos: InspectionPhoto[];
};

// Polled periodically by the inspect form so everyone currently inspecting
// this packing list sees each other's line-by-line progress — including
// newly attached photos and approval decisions — without a full-page reload.
export async function getInspectionLineStates(packingListId: string): Promise<InspectionLineState[]> {
  const { orgId, userId } = await getSession();

  const [pl] = await db.select().from(packingList).where(eq(packingList.id, packingListId));
  if (!pl) throw new Error("Packing list not found");
  await assertCanInspectPackingList(pl.organizationId, orgId, userId);

  const rows = await db.select().from(packingListItem).where(eq(packingListItem.packingListId, packingListId)).orderBy(asc(packingListItem.rowNo));
  const nameMap = await getUserNameMap(rows.flatMap((r) => [r.draftInspectedBy, r.draftApprovedBy]));
  const nameOf = (id: string | null) => (id ? (nameMap.get(id) ?? null) : null);
  const photosByItem = await getPhotosForItems(rows.map((r) => r.id));

  return rows.map((r) => ({
    packingListItemId: r.id,
    draftQtyReceived: r.draftQtyReceived,
    draftQtyReturn: r.draftQtyReturn,
    draftQtyRepair: r.draftQtyRepair,
    draftReturnNotes: r.draftReturnNotes,
    draftRepairNotes: r.draftRepairNotes,
    draftAcceptNotes: r.draftAcceptNotes,
    inspectedByName: nameOf(r.draftInspectedBy),
    inspectedById: r.draftInspectedBy,
    inspectedAt: r.draftInspectedAt,
    approvalStatus: r.draftApprovalStatus,
    approvalNotes: r.draftApprovalNotes,
    approvedByName: nameOf(r.draftApprovedBy),
    approvedAt: r.draftApprovedAt,
    photos: photosByItem.get(r.id) ?? [],
  }));
}

// Shared by both the own-org and centralized (cross-org) inspection entry
// points below, once each has independently authorized the call and
// resolved which org the resulting Goods Receipt(s) belong to. targetOrgId
// is only passed for the cross-org case (undefined = caller's own org).
// Reads whatever's currently saved in each line's draft columns rather than
// taking a bulk submission — completing inspection just locks in the
// current draft state; untouched lines fall back to fully-received/accepted.
async function applyPackingListInspection(
  pl: PackingListRow,
  userId: string,
  input: CompleteInspectionInput,
  targetOrgId?: string,
): Promise<{ goodsReceiptIds: string[] }> {
  const id = pl.id;
  if (pl.status !== "pending") throw new UserError("This packing list has already been inspected or cancelled");

  // An add/remove-lines request still waiting would change what's on the
  // packing list — decide it first, so the receipts match the final list
  const [openRevision] = await db
    .select({ id: packingListRevision.id })
    .from(packingListRevision)
    .where(and(eq(packingListRevision.packingListId, id), eq(packingListRevision.status, "pending")));
  if (openRevision) throw new UserError("A change to this packing list's lines is waiting for approval — approve or reject it before completing the inspection");

  // Lines removed by an approved amendment are never booked again
  const plItems = await db.select().from(packingListItem).where(and(eq(packingListItem.packingListId, id), isNull(packingListItem.removedAt))).orderBy(asc(packingListItem.rowNo));
  if (plItems.length === 0) throw new UserError("This packing list has no items");

  // Every line needs a sign-off from packing-list:approve before the numbers
  // get locked into a Goods Receipt — an inspector's own entry isn't enough
  // on its own. Rejected lines block the same way: they need to be
  // re-inspected (which resets them to "pending") and re-approved.
  const notApproved = plItems.filter((i) => i.draftApprovalStatus !== "approved");
  if (notApproved.length > 0) {
    throw new UserError(
      `${notApproved.length} of ${plItems.length} item${plItems.length !== 1 ? "s" : ""} still need${notApproved.length === 1 ? "s" : ""} approval before this packing list can be completed`,
    );
  }

  // Group lines by their source PO — one Goods Receipt gets created per
  // distinct PO, all sharing this packingListId.
  const byPo = new Map<string, PackingListItemRow[]>();
  for (const plItem of plItems) {
    const arr = byPo.get(plItem.purchaseOrderId) ?? [];
    arr.push(plItem);
    byPo.set(plItem.purchaseOrderId, arr);
  }

  await autoLinkReplacementsForPackingList(id, pl.organizationId, userId);

  // Receipts are created one PO at a time, so a failure part-way (e.g. a PO
  // that can't be received) leaves the earlier POs already booked while the
  // packing list stays pending. Retrying must resume, not book them twice.
  const existingGrs = await db
    .select({ id: goodsReceipt.id, purchaseOrderId: goodsReceipt.purchaseOrderId })
    .from(goodsReceipt)
    .where(and(eq(goodsReceipt.packingListId, id), ne(goodsReceipt.status, "recalled")));
  const grByPo = new Map(existingGrs.map((g) => [g.purchaseOrderId, g.id]));

  let anyReceived = false;
  const goodsReceiptIds: string[] = [];
  for (const [purchaseOrderId, lines] of byPo) {
    const items: GoodsReceiptItemInput[] = lines.map((plItem) => {
      const received = parseFloat(plItem.draftQtyReceived ?? plItem.qtyExpected) || 0;
      const ret = parseFloat(plItem.draftQtyReturn ?? "0") || 0;
      const repair = parseFloat(plItem.draftQtyRepair ?? "0") || 0;
      // In-house repair still counts as accepted stock — only a return to
      // the supplier actually reduces what's accepted/fed into inventory.
      const good = Math.max(0, received - ret);
      if (received > 0) anyReceived = true;
      return {
        purchaseOrderItemId: plItem.purchaseOrderItemId,
        packingListItemId: plItem.id,
        productId: plItem.productId ?? undefined,
        productCode: plItem.productCode ?? undefined,
        description: plItem.description ?? undefined,
        qtyOrdered: plItem.qtyExpected,
        qtyReceived: String(received),
        qtyGood: String(good),
        qtyReturn: ret > 0 ? String(ret) : undefined,
        qtyRepair: repair > 0 ? String(repair) : undefined,
        returnStatus: ret > 0 ? "pending" : undefined,
        returnNotes: plItem.draftReturnNotes || undefined,
        repairStatus: repair > 0 ? "pending" : undefined,
        repairNotes: plItem.draftRepairNotes || undefined,
        acceptNotes: plItem.draftAcceptNotes || undefined,
        uom: plItem.uom ?? undefined,
        unitPrice: plItem.unitPrice ?? undefined,
        currency: plItem.currency ?? undefined,
      };
    });

    const alreadyBooked = grByPo.get(purchaseOrderId);
    if (alreadyBooked) {
      goodsReceiptIds.push(alreadyBooked);
      continue;
    }

    const gr = await createGoodsReceipt({
      purchaseOrderId,
      packingListId: id,
      receivedDate: input.receivedDate,
      notes: input.notes,
      items,
      inspectedBy: userId,
      ...(targetOrgId ? { targetOrgId } : {}),
    });
    goodsReceiptIds.push(gr.id);
  }

  if (!anyReceived) throw new UserError("At least one item must have a quantity received greater than 0");

  await db.update(packingList).set({ status: "completed" }).where(eq(packingList.id, id));
  // the goods are in: issue the lot numbers (a problem, e.g. no company code yet, must not undo the receipt)
  try { await assignLotNumbers(id); } catch (e) { console.error("assignLotNumbers failed:", e); }

  // Score any replacement attempts linked to this packing list's lines and close
  // the returns they fully cover.
  await settleAttemptsForPackingList(id, userId);

  revalidatePath(`/dashboard/procurement/packing-list/${id}`);
  revalidatePath("/dashboard/procurement/packing-list");

  return { goodsReceiptIds };
}

// Returns the reason instead of throwing: a thrown message is hidden on the live site
export type CompleteInspectionResult = { goodsReceiptIds: string[]; error?: undefined } | { error: string };

export async function completePackingListInspection(id: string, input: CompleteInspectionInput): Promise<CompleteInspectionResult> {
  try {
    return await completeOwnInspection(id, input);
  } catch (e) {
    return { error: userMessage(e) };
  }
}

async function completeOwnInspection(id: string, input: CompleteInspectionInput): Promise<{ goodsReceiptIds: string[] }> {
  const { orgId, userId } = await requireAccess("packing-list:inspect");

  const [pl] = await db
    .select()
    .from(packingList)
    .where(and(eq(packingList.id, id), eq(packingList.organizationId, orgId)));
  if (!pl) throw new UserError("Packing list not found");

  return applyPackingListInspection(pl, userId, input);
}

// Cross-org counterpart for members explicitly granted
// packing-list:read:centralized who can also inspect the packing list's own
// org — see assertCanInspectPackingList above.
export async function completePackingListInspectionCentralized(id: string, input: CompleteInspectionInput): Promise<CompleteInspectionResult> {
  try {
    return await completeCrossOrgInspection(id, input);
  } catch (e) {
    return { error: userMessage(e) };
  }
}

async function completeCrossOrgInspection(id: string, input: CompleteInspectionInput): Promise<{ goodsReceiptIds: string[] }> {
  const { orgId, userId } = await requireAccess("packing-list:read:centralized");
  const ownerOrgIds = await getOwnerOrgIds(orgId);

  const [pl] = await db
    .select()
    .from(packingList)
    .where(and(eq(packingList.id, id), inArray(packingList.organizationId, ownerOrgIds)));
  if (!pl) throw new UserError("Packing list not found");

  await assertCanInspectPackingList(pl.organizationId, orgId, userId);

  return applyPackingListInspection(pl, userId, input, pl.organizationId);
}

export async function cancelPackingList(id: string): Promise<void> {
  const { orgId } = await requireAccess("packing-list:create");
  const [pl] = await db
    .select()
    .from(packingList)
    .where(and(eq(packingList.id, id), eq(packingList.organizationId, orgId)));
  if (!pl) throw new Error("Packing list not found");
  if (pl.status !== "pending") throw new Error("Only a pending packing list can be cancelled");

  await db.update(packingList).set({ status: "cancelled" }).where(eq(packingList.id, id));
  revalidatePath("/dashboard/procurement/packing-list");
  revalidatePath(`/dashboard/procurement/packing-list/${id}`);
}

// Hard delete — permanently removes the record, unlike cancelPackingList
// which just flips status and keeps it as an audit trail. Restricted to the
// organization owner. Blocked once any Goods Receipt has been recorded
// against it (goodsReceipt.packingListId has no cascade — the DB itself
// would refuse the delete — but checking first gives a clear error instead
// of a raw constraint violation).
// Failures come back as `{ error }` because production hides the text of thrown errors. The caller
// navigates away on `{ ok: true }` (no server redirect: it reached the browser as a NEXT_REDIRECT error).
export async function deletePackingList(id: string): Promise<{ ok: true } | { error: string }> {
  try {
    await removePackingList(id);
  } catch (e) {
    return { error: userMessage(e) };
  }
  // No revalidatePath here on purpose: from a Server Action it makes Next re-render the page the user is
  // still on, and that page's record is now gone (it would answer "not found" before the navigation to the
  // list). Pages are not cached between visits, so the list loads fresh when the caller navigates to it.
  return { ok: true };
}

async function removePackingList(id: string): Promise<void> {
  const { orgId } = await requireOwner();

  const [pl] = await db
    .select()
    .from(packingList)
    .where(and(eq(packingList.id, id), eq(packingList.organizationId, orgId)));
  if (!pl) throw new UserError("Packing list not found");

  const [linkedGr] = await db
    .select({ id: goodsReceipt.id })
    .from(goodsReceipt)
    .where(eq(goodsReceipt.packingListId, id))
    .limit(1);
  if (linkedGr) throw new UserError("This packing list already has goods receipts recorded against it and can't be deleted");

  // Inspection photos and videos (including the evidence filed with change requests) live in storage,
  // keyed per line. The rows go with the packing list, so take their file names first.
  const photos = await db
    .select({ key: inspectionPhoto.imageKey })
    .from(inspectionPhoto)
    .innerJoin(packingListItem, eq(inspectionPhoto.packingListItemId, packingListItem.id))
    .where(eq(packingListItem.packingListId, id));

  await db.delete(packingList).where(eq(packingList.id, id));

  // If this was the most recently numbered packing list, hand its number back so the next one reuses it
  // instead of leaving a gap. The update only applies while the counter still stands at this number, so
  // if someone created another packing list in the meantime the counter is left alone.
  const issued = Number(/(\d+)$/.exec(pl.packingListNo)?.[1]);
  if (Number.isInteger(issued) && issued > 0) {
    await db
      .update(packingListCounter)
      .set({ lastNumber: issued - 1 })
      .where(and(
        eq(packingListCounter.organizationId, pl.organizationId),
        eq(packingListCounter.year, pl.createdAt.getFullYear()),
        eq(packingListCounter.lastNumber, issued),
      ));
  }

  // Anything already sent that links to this packing list would now open "not found".
  await db.delete(notification).where(like(notification.link, `%/packing-list/%${id}%`));

  // Storage clean-up comes after the database delete and is best effort: a file that can't be removed
  // is only wasted space, and must not make a deleted packing list look as if the delete failed.
  const keys = [...new Set(photos.map((x) => x.key).filter(Boolean))];
  for (let i = 0; i < keys.length; i += 1000) {
    await s3
      .send(new DeleteObjectsCommand({
        Bucket: ITEM_INSPECTIONS_BUCKET,
        Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
      }))
      .catch(() => {});
  }
}

export interface ReturnResolutionInput {
  type: "replacement" | "credited" | "written_off" | "other";
  // Required (and only meaningful) when type is "replacement" — the packing
  // list carrying the make-good shipment. The supplier may send that
  // shipment before or after the physical return actually goes back, so
  // this is always a manual pick, never inferred.
  packingListId?: string;
  notes?: string;
}

// A line can need both a return AND a repair at once (split across the
// damaged quantity), so each is resolved independently by actionType.
// Only "return" takes a resolution — it's the only side with an external
// counterparty (the supplier) whose settlement is worth recording; a repair
// is done in-house, so "resolved" already fully describes it.
export async function resolveReceiptItemAction(
  goodsReceiptItemId: string,
  actionType: "return" | "repair",
  resolution?: ReturnResolutionInput,
): Promise<{ resolvedByName: string | null; resolvedAt: Date; resolutionType: string | null; resolutionPackingListNo: string | null }> {
  const { orgId, userId } = await getSession();

  const [row] = await db
    .select({ id: goodsReceiptItem.id, orgId: goodsReceipt.organizationId, grStatus: goodsReceipt.status, purchaseOrderItemId: goodsReceiptItem.purchaseOrderItemId })
    .from(goodsReceiptItem)
    .innerJoin(goodsReceipt, eq(goodsReceiptItem.goodsReceiptId, goodsReceipt.id))
    .where(eq(goodsReceiptItem.id, goodsReceiptItemId));
  if (!row) throw new Error("Item not found");
  await assertCanInspectPackingList(row.orgId, orgId, userId);
  if (row.grStatus === "recalled") throw new Error("This goods receipt has been recalled — nothing to resolve");

  const resolvedAt = new Date();
  let resolutionPackingListNo: string | null = null;

  if (actionType === "return") {
    if (!resolution) throw new Error("Specify how this return was resolved");
    if (resolution.type === "replacement") {
      if (!resolution.packingListId) throw new Error("Select the packing list carrying the replacement");
      const [pl] = await db
        .select({ id: packingList.id, packingListNo: packingList.packingListNo, organizationId: packingList.organizationId })
        .from(packingList)
        .where(eq(packingList.id, resolution.packingListId));
      if (!pl || pl.organizationId !== row.orgId) throw new Error("Packing list not found");
      resolutionPackingListNo = pl.packingListNo;
    }
    await db
      .update(goodsReceiptItem)
      .set({
        returnStatus: "resolved",
        returnResolvedBy: userId,
        returnResolvedAt: resolvedAt,
        returnResolutionType: resolution.type,
        returnResolutionPackingListId: resolution.type === "replacement" ? resolution.packingListId : null,
        returnResolutionNotes: resolution.notes || null,
      })
      .where(and(eq(goodsReceiptItem.id, goodsReceiptItemId), eq(goodsReceiptItem.returnStatus, "pending")));

    // "written_off" on a return means no replacement is ever coming for
    // those units — so the PO item's own shortfall (the ordered-qty gap
    // those units represent) shouldn't keep sitting open on Outstanding
    // Issues or being offered as remaining-to-pack once that's decided.
    // Only fills in an untouched (null) shortfall — never overwrites one
    // someone already closed a different way, and never touches an already
    // written-off one (nothing to update).
    if (resolution.type === "written_off" && row.purchaseOrderItemId) {
      await db
        .update(purchaseOrderItem)
        .set({ shortfallClosedStatus: "written_off", shortfallClosedBy: userId, shortfallClosedAt: resolvedAt })
        .where(and(eq(purchaseOrderItem.id, row.purchaseOrderItemId), isNull(purchaseOrderItem.shortfallClosedStatus)));
    }
  } else {
    await db
      .update(goodsReceiptItem)
      .set({ repairStatus: "resolved", repairResolvedBy: userId, repairResolvedAt: resolvedAt })
      .where(and(eq(goodsReceiptItem.id, goodsReceiptItemId), eq(goodsReceiptItem.repairStatus, "pending")));
  }
  revalidatePath("/dashboard/procurement/purchase-order");
  // Resolving a return also changes whether the same line now counts as a
  // genuine shortfall on the Goods Receipts page's outstanding-issues panel
  // (see getPendingReturnsAndRepairs in server/goods-receipt.ts) — without
  // this, that panel would keep serving a stale cached read.
  revalidatePath("/dashboard/procurement/goods-receipt");
  revalidatePath("/dashboard/procurement/goods-receipt/centralized");

  const [u] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId));
  return {
    resolvedByName: u?.name ?? null,
    resolvedAt,
    resolutionType: actionType === "return" ? resolution!.type : null,
    resolutionPackingListNo,
  };
}

// Feeds the "replacement received" picker when resolving a return — every
// packing list recorded for this supplier, regardless of its own status,
// since the replacement shipment may still be mid-inspection (or not even
// started) at the moment the return itself gets marked resolved.
// targetOrgId lets the centralized Outstanding Issues panel resolve a
// return that belongs to a DIFFERENT org than the caller's active one —
// without it, this would silently query the wrong org's packing lists and
// the picker would just show nothing. Only allowed when the caller actually
// owns that org (same check as every other cross-org read in this file).
export async function getPackingListsForSupplier(supplierId: string, targetOrgId?: string): Promise<{ id: string; packingListNo: string; status: string; createdAt: Date }[]> {
  const { orgId } = await requireAccess("purchase-order:read");
  let scopedOrgId = orgId;
  if (targetOrgId && targetOrgId !== orgId) {
    const ownerOrgIds = await getOwnerOrgIds(orgId);
    if (!ownerOrgIds.includes(targetOrgId)) throw new Error("You don't have permission to view packing lists for that organization");
    scopedOrgId = targetOrgId;
  }
  return db
    .select({ id: packingList.id, packingListNo: packingList.packingListNo, status: packingList.status, createdAt: packingList.createdAt })
    .from(packingList)
    .where(and(eq(packingList.organizationId, scopedOrgId), eq(packingList.supplierId, supplierId)))
    .orderBy(desc(packingList.createdAt));
}


// ── Amend / remove a line after inspection (maker-checker) ──────────────────
//
// A completed inspection is corrected one line at a time, in two steps:
//   1. requestPackingListAmendment — someone with packing-list:amend asks for
//      new received / return / repair figures ("amend") or for the line to
//      come off the packing list ("remove"), with a reason. Nothing changes yet.
//   2. decidePackingListAmendment — an approver (packing-list:approve, same
//      people who sign off inspection lines, same self-approval setting)
//      approves or rejects it. Only an approval touches stock, the goods
//      receipt line and the packing list line.
// Every request, approved or not, stays in packing_list_amendment.
//
// Refused, rather than guessed at, when the change would contradict
// something that already happened downstream: stock already used, a return
// already sent back / settled, a replacement already linked to the units this
// line returned, or a repair already closed. Expected qty and adding lines
// aren't amendments — those still need a recall or a new packing list.

export interface RequestPackingListAmendmentInput {
  kind: "amend" | "remove";
  // ignored for "remove" (everything goes to 0)
  qtyReceived?: number;
  qtyReturn?: number;
  qtyRepair?: number;
  returnNotes?: string;
  repairNotes?: string;
  reason: string;
  // Evidence already uploaded via getAmendmentPhotoUploadUrl
  photos?: { key: string; category: InspectionPhotoCategory }[];
}

const amendNum = (v: string | null | undefined) => parseFloat(v ?? "0") || 0;
const amendSame = (a: number, b: number) => Math.abs(a - b) < 1e-9;

// The line, its packing list and the live goods-receipt line it was booked on
// Open pages refresh off change counters bumped by DB triggers on the
// packing_list header — line-level tables don't have one — so every change
// request / decision touches the header.
async function touchPackingList(packingListId: string) {
  await db.update(packingList).set({ updatedAt: new Date() }).where(eq(packingList.id, packingListId));
}

// Not scoped to the caller's org — a sibling org's packing list can be
// changed from the centralized pages — so every caller checks permission
// against pl.organizationId (assertCanAmendPackingList / assertCanApprovePackingList).
async function loadBookedLine(packingListItemId: string) {
  const [row] = await db
    .select({ pli: packingListItem, pl: packingList })
    .from(packingListItem)
    .innerJoin(packingList, eq(packingList.id, packingListItem.packingListId))
    .where(eq(packingListItem.id, packingListItemId));
  if (!row) throw new Error("Packing list line not found");
  const { pli, pl } = row;
  if (pl.status !== "completed") throw new Error("Only a completed inspection can be amended — this packing list is still open, edit it on the inspect page");
  if (pli.removedAt) throw new Error("This line was already removed from the packing list");
  const [booked] = await db
    .select({ gri: goodsReceiptItem, gr: goodsReceipt })
    .from(goodsReceiptItem)
    .innerJoin(goodsReceipt, eq(goodsReceipt.id, goodsReceiptItem.goodsReceiptId))
    .where(and(eq(goodsReceiptItem.packingListItemId, pli.id), ne(goodsReceipt.status, "recalled")));
  if (!booked) throw new Error("This line has no goods receipt to amend");
  const { gri, gr } = booked;
  const received = amendNum(gri.qtyReceived);
  const ret = amendNum(gri.qtyReturn);
  const repair = amendNum(gri.qtyRepair);
  const good = gri.qtyGood !== null ? amendNum(gri.qtyGood) : received;
  return { pli, pl, gri, gr, cur: { received, ret, repair, good } };
}
type BookedLine = Awaited<ReturnType<typeof loadBookedLine>>;

// Downstream facts the change would contradict — checked when the request is
// made AND again on approval (they may have changed in between)
async function assertAmendmentAllowed(line: BookedLine, next: { ret: number; repair: number }) {
  const { gri, cur } = line;
  if (!amendSame(next.ret, cur.ret)) {
    if (gri.returnShippedAt) throw new Error("The returned units were already marked as sent back to the supplier — undo that first");
    if (gri.returnStatus === "resolved") throw new Error("The return on this line was already settled — it can't be changed any more");
    const linked = await db
      .select({ plNo: packingList.packingListNo })
      .from(returnReplacementAttempt)
      .innerJoin(packingListItem, eq(packingListItem.id, returnReplacementAttempt.packingListItemId))
      .innerJoin(packingList, eq(packingList.id, packingListItem.packingListId))
      .where(eq(returnReplacementAttempt.goodsReceiptItemId, gri.id));
    if (linked.length > 0) {
      throw new Error(`A replacement for this line's returned units is already linked on ${[...new Set(linked.map((l) => l.plNo))].join(", ")} — unlink it first`);
    }
  }
  if (!amendSame(next.repair, cur.repair) && gri.repairStatus === "resolved") {
    throw new Error("The repair on this line was already closed — it can't be changed any more");
  }
}

const MAX_AMENDMENT_PHOTOS = 20;
const INSPECTION_PHOTO_CATEGORIES: InspectionPhotoCategory[] = ["return", "repair", "accept"];

// Upload link for evidence of a problem found AFTER inspection was completed
// — attached to a change request (requestPackingListAmendment), not straight
// to the line. Same R2 bucket and key layout as inspection photos, with an
// "amend-" prefix the request checks for.
export async function getAmendmentPhotoUploadUrl(
  packingListItemId: string,
  filename: string,
  category: InspectionPhotoCategory,
): Promise<{ key: string; uploadUrl: string }> {
  const { orgId, userId } = await getSession();
  if (!INSPECTION_PHOTO_CATEGORIES.includes(category)) throw new Error("Unknown photo category");
  const { pli, pl } = await loadBookedLine(packingListItemId);
  await assertCanAmendPackingList(pl.organizationId, orgId, userId);
  const ext = extOf(filename);
  if (![...IMAGE_EXTS, ...VIDEO_EXTS].includes(ext)) throw new Error("Only photos (JPG, PNG, WebP, GIF) and videos (MP4, MOV, WebM, 3GP) can be attached");
  const safeName = filename.replace(/[^\w.-]+/g, "_").slice(-80);
  const key = `item-inspections/${pli.id}/${category}/amend-${nanoid()}-${safeName}`;
  const uploadUrl = await getSignedUrl(s3, new PutObjectCommand({ Bucket: ITEM_INSPECTIONS_BUCKET, Key: key }), { expiresIn: 3600 });
  return { key, uploadUrl };
}

export async function requestPackingListAmendment(
  packingListItemId: string,
  input: RequestPackingListAmendmentInput,
): Promise<{ id: string }> {
  const { orgId, userId } = await getSession();
  const reason = input.reason?.trim() ?? "";
  if (!reason) throw new Error("Say why this line is being changed");
  const kind = input.kind === "remove" ? "remove" : "amend";

  const line = await loadBookedLine(packingListItemId);
  const { pli, pl, gri, gr, cur } = line;
  await assertCanAmendPackingList(pl.organizationId, orgId, userId);

  const [open] = await db
    .select({ id: packingListAmendment.id })
    .from(packingListAmendment)
    .where(and(eq(packingListAmendment.packingListItemId, pli.id), eq(packingListAmendment.status, "pending")));
  if (open) throw new Error("This line already has a change waiting for approval — cancel it or wait for the decision");

  let received = 0, ret = 0, repair = 0;
  let returnNotes: string | null = null, repairNotes: string | null = null;
  if (kind === "amend") {
    received = Number(input.qtyReceived);
    ret = Number(input.qtyReturn);
    repair = Number(input.qtyRepair);
    if (![received, ret, repair].every((v) => Number.isFinite(v) && v >= 0)) throw new Error("Quantities must be 0 or more");
    if (ret + repair > received + 1e-9) throw new Error("Return + repair can't be more than received");
    returnNotes = ret > 0 ? (input.returnNotes?.trim() || null) : null;
    repairNotes = repair > 0 ? (input.repairNotes?.trim() || null) : null;
    const notesChanged = (ret > 0 && returnNotes !== (gri.returnNotes ?? null)) || (repair > 0 && repairNotes !== (gri.repairNotes ?? null));
    if (amendSame(received, cur.received) && amendSame(ret, cur.ret) && amendSame(repair, cur.repair) && !notesChanged) {
      throw new Error("Nothing changed");
    }
  }
  await assertAmendmentAllowed(line, { ret, repair });

  // Only files uploaded for THIS line through getAmendmentPhotoUploadUrl
  const photos = (input.photos ?? []).slice(0, MAX_AMENDMENT_PHOTOS);
  for (const ph of photos) {
    if (!INSPECTION_PHOTO_CATEGORIES.includes(ph.category)) throw new Error("Unknown photo category");
    if (!ph.key.startsWith(`item-inspections/${pli.id}/${ph.category}/amend-`)) throw new Error("A photo doesn't belong to this line");
  }

  const id = nanoid();
  await db.insert(packingListAmendment).values({
    id,
    organizationId: pl.organizationId, // the packing list's own org, not the requester's
    packingListId: pl.id,
    packingListItemId: pli.id,
    goodsReceiptItemId: gri.id,
    grNo: gr.grNo,
    kind,
    status: "pending",
    oldQtyReceived: String(cur.received),
    oldQtyReturn: String(cur.ret),
    oldQtyRepair: String(cur.repair),
    newQtyReceived: String(received),
    newQtyReturn: String(ret),
    newQtyRepair: String(repair),
    newReturnNotes: returnNotes,
    newRepairNotes: repairNotes,
    stockDelta: String(Math.max(0, received - ret) - cur.good),
    reason,
    requestedBy: userId,
  });

  if (photos.length > 0) {
    await db.insert(inspectionPhoto).values(photos.map((ph) => ({
      id: nanoid(), packingListItemId: pli.id, imageKey: ph.key, category: ph.category, uploadedBy: userId, amendmentId: id,
    })));
  }

  await touchPackingList(pl.id);
  revalidatePath(`/dashboard/procurement/packing-list/${pl.id}`);
  revalidatePath(`/dashboard/procurement/packing-list/centralized/${pl.id}`);
  return { id };
}

// The requester withdraws their own still-pending request
export async function cancelPackingListAmendment(amendmentId: string): Promise<void> {
  const { userId } = await getSession();
  const [a] = await db
    .select()
    .from(packingListAmendment)
    .where(eq(packingListAmendment.id, amendmentId));
  if (!a) throw new Error("Request not found");
  if (a.status !== "pending") throw new Error("This request was already decided");
  if (a.requestedBy !== userId) throw new Error("Only the person who asked for this change can cancel it");
  await db
    .update(packingListAmendment)
    .set({ status: "cancelled", decidedBy: userId, decidedAt: new Date() })
    .where(and(eq(packingListAmendment.id, amendmentId), eq(packingListAmendment.status, "pending")));
  await touchPackingList(a.packingListId);
  revalidatePath(`/dashboard/procurement/packing-list/${a.packingListId}`);
  revalidatePath(`/dashboard/procurement/packing-list/centralized/${a.packingListId}`);
}

export async function decidePackingListAmendment(
  amendmentId: string,
  decision: "approved" | "rejected",
  notes?: string,
): Promise<{ stockDelta: number }> {
  const { orgId, userId } = await getSession();
  const [a] = await db
    .select()
    .from(packingListAmendment)
    .where(eq(packingListAmendment.id, amendmentId));
  if (!a) throw new Error("Request not found");
  if (a.status !== "pending") throw new Error("This request was already decided");

  // Own org: packing-list:approve. A sibling org's packing list:
  // packing-list:approve:centralized, or packing-list:approve in that org —
  // with the matching self-approval setting, same as inspection approval.
  await assertCanApprovePackingList(a.organizationId, orgId, userId);
  const selfActionKey = orgId === a.organizationId ? "packing-list:approve" : "packing-list:approve:centralized";
  await assertSelfActionAllowed(a.organizationId, selfActionKey, a.requestedBy, userId, decision === "approved" ? "approve" : "reject");

  const decided = { decidedBy: userId, decidedAt: new Date(), decisionNotes: notes?.trim() || null };
  if (decision === "rejected") {
    await db.update(packingListAmendment).set({ status: "rejected", ...decided })
      .where(and(eq(packingListAmendment.id, a.id), eq(packingListAmendment.status, "pending")));
    await touchPackingList(a.packingListId);
    revalidatePath(`/dashboard/procurement/packing-list/${a.packingListId}`);
    revalidatePath(`/dashboard/procurement/packing-list/centralized/${a.packingListId}`);
    return { stockDelta: 0 };
  }

  // ── approve: re-check everything against the line as it is NOW ──────────
  const line = await loadBookedLine(a.packingListItemId);
  const { pli, pl, gri, gr, cur } = line;
  if (gri.id !== a.goodsReceiptItemId
    || !amendSame(cur.received, amendNum(a.oldQtyReceived))
    || !amendSame(cur.ret, amendNum(a.oldQtyReturn))
    || !amendSame(cur.repair, amendNum(a.oldQtyRepair))) {
    throw new Error("This line changed after the request was made — reject this request and ask for a new one");
  }
  const remove = a.kind === "remove";
  const received = amendNum(a.newQtyReceived);
  const ret = amendNum(a.newQtyReturn);
  const repair = amendNum(a.newQtyRepair);
  await assertAmendmentAllowed(line, { ret, repair });

  // ── stock: move only the change in accepted units ───────────────────────
  // First, because it's the step that can fail (stock already used or
  // delivered) — and then nothing else has been written yet.
  const newGood = Math.max(0, received - ret);
  const stockDelta = newGood - cur.good;
  let warehouseLabel = "Default";
  if (gri.productId && !amendSame(stockDelta, 0)) {
    const [po] = await db.select().from(purchaseOrder).where(eq(purchaseOrder.id, gr.purchaseOrderId));
    if (po?.purchaseRequisitionId) {
      const [pr] = await db.select({ prType: purchaseRequisition.prType }).from(purchaseRequisition).where(eq(purchaseRequisition.id, po.purchaseRequisitionId));
      if (pr?.prType === "sample_demo") warehouseLabel = "Demo";
    }
    const poRef = po?.poNo ?? po?.prNo ?? gr.purchaseOrderId;
    try {
      await createApprovedMovement({
        orgId: a.organizationId,
        userId,
        productId: gri.productId,
        warehouseLabel,
        movementType: stockDelta > 0 ? MOVEMENT_TYPE.STOCK_IN : MOVEMENT_TYPE.STOCK_OUT,
        quantity: Math.abs(stockDelta),
        ...(stockDelta > 0 && gri.unitPrice ? { unitCost: gri.unitPrice } : {}),
        referenceType: REF_TYPE.PURCHASE_ORDER,
        referenceId: gr.id,
        referenceNo: gr.grNo,
        notes: `${remove ? "Line removed from" : "Amend"} ${gr.grNo} · ${pl.packingListNo} · PO ${poRef}: ${gri.productCode ?? ""} accepted ${cur.good} → ${newGood} (${a.reason})`,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.startsWith("Insufficient stock")) {
        throw new Error(`Can't approve — ${Math.abs(stockDelta)} ${gri.uom ?? "unit(s)"} of ${gri.productCode ?? "this item"} would have to come back out of stock, but some of it has already been used or delivered. Nothing was changed.`);
      }
      throw e;
    }
  }

  if (remove) {
    // If this line was a replacement shipment, its attempts go away and the
    // return it was making good reopens
    await revertAttemptsForLine(pli.id, pl.id);
    await db.delete(returnReplacementAttempt).where(eq(returnReplacementAttempt.packingListItemId, pli.id));
    await db.delete(goodsReceiptItem).where(eq(goodsReceiptItem.id, gri.id));
    const [left] = await db.select({ id: goodsReceiptItem.id }).from(goodsReceiptItem).where(eq(goodsReceiptItem.goodsReceiptId, gr.id)).limit(1);
    if (!left) await db.update(goodsReceipt).set({ status: "recalled" }).where(eq(goodsReceipt.id, gr.id));
    await db
      .update(packingListItem)
      .set({ removedAt: decided.decidedAt, removedBy: a.requestedBy, removedReason: a.reason })
      .where(eq(packingListItem.id, pli.id));
  } else {
    await db
      .update(goodsReceiptItem)
      .set({
        qtyReceived: String(received),
        qtyGood: String(newGood),
        qtyReturn: ret > 0 ? String(ret) : null,
        returnStatus: ret > 0 ? (gri.returnStatus ?? "pending") : null,
        returnNotes: ret > 0 ? a.newReturnNotes : null,
        qtyRepair: repair > 0 ? String(repair) : null,
        repairStatus: repair > 0 ? (gri.repairStatus ?? "pending") : null,
        repairNotes: repair > 0 ? a.newRepairNotes : null,
      })
      .where(eq(goodsReceiptItem.id, gri.id));
    await db
      .update(packingListItem)
      .set({
        draftQtyReceived: String(received),
        draftQtyReturn: String(ret),
        draftQtyRepair: String(repair),
        draftReturnNotes: ret > 0 ? a.newReturnNotes : null,
        draftRepairNotes: repair > 0 ? a.newRepairNotes : null,
      })
      .where(eq(packingListItem.id, pli.id));
    // A replacement shipment line: re-score it against the corrected good qty
    if (await revertAttemptsForLine(pli.id, pl.id)) await settleAttemptsForPackingList(pl.id, userId);
  }

  await db.update(packingListAmendment).set({ status: "approved", stockDelta: String(stockDelta), ...decided })
    .where(eq(packingListAmendment.id, a.id));
  await syncPoFulfillmentStatus(gr.purchaseOrderId, a.organizationId);
  // Same as a receipt: more stock in may now cover SOs that were short of it
  if (gri.productId && stockDelta > 1e-9 && warehouseLabel === "Default") {
    await retryInsufficientSalesOrders(a.organizationId, userId, [gri.productId]);
  }
  // The goods receipt itself changed — bump its header so open pages refresh
  await db.update(goodsReceipt).set({ updatedAt: new Date() }).where(eq(goodsReceipt.id, gr.id));
  await touchPackingList(pl.id);

  revalidatePath(`/dashboard/procurement/packing-list/${pl.id}`);
  revalidatePath(`/dashboard/procurement/packing-list/centralized/${pl.id}`);
  revalidatePath("/dashboard/procurement/packing-list");
  revalidatePath("/dashboard/procurement/packing-list/centralized");
  revalidatePath(`/dashboard/procurement/goods-receipt/${gr.id}`);
  revalidatePath(`/dashboard/procurement/goods-receipt/centralized/${gr.id}`);
  revalidatePath(`/dashboard/procurement/purchase-order/${gr.purchaseOrderId}`);
  revalidatePath("/dashboard/inventory");
  revalidatePath("/dashboard/inventory/movements");
  return { stockDelta };
}

// ── Add / remove lines while the inspection is still open (maker-checker) ───
//
// requestPackingListRevision — someone with packing-list:amend (or its
// :centralized grant for a sibling org's packing list) asks to take lines off
// and/or add PO lines — any number, so a whole PO can come on in one go —
// with a reason. decidePackingListRevision — an approver (packing-list:approve,
// same self-approval setting as inspection) approves or rejects it. Only an
// approval changes the packing list. While a request is waiting the
// inspection can't be completed, so the two never cross.
//
// Added lines follow the same rules as the create page: same supplier,
// confirmed PO, no more than what's still left to pack — re-checked on
// approval, since other packing lists may have taken some in between.
// Removed lines are kept (photos, any inspection already typed in) but marked
// removedAt, which everything else ignores.

export interface RequestPackingListRevisionInput {
  // complete: a PO line with nothing left to pack (picked by SPO number) —
  // any quantity is allowed, on top of what was ordered
  add: { purchaseOrderItemId: string; qty: number; complete?: boolean }[];
  remove: string[]; // packing_list_item ids on this packing list
  reason: string;
}

async function getRevisionsForPackingList(packingListId: string): Promise<PackingListRevisionView[]> {
  const rows = await db
    .select()
    .from(packingListRevision)
    .where(eq(packingListRevision.packingListId, packingListId))
    .orderBy(desc(packingListRevision.requestedAt));
  const names = await getUserNameMap(rows.flatMap((r) => [r.requestedBy, r.decidedBy]));
  return rows.map((r) => ({
    id: r.id,
    status: r.status as PackingListRevisionView["status"],
    add: r.summary.add,
    remove: r.summary.remove,
    removeItemIds: r.removeItemIds,
    reason: r.reason,
    requestedById: r.requestedBy,
    requestedByName: names.get(r.requestedBy) ?? null,
    requestedAt: r.requestedAt,
    decidedByName: r.decidedBy ? (names.get(r.decidedBy) ?? null) : null,
    decidedAt: r.decidedAt,
    decisionNotes: r.decisionNotes,
  }));
}

async function loadOpenPackingList(packingListId: string) {
  const [pl] = await db.select().from(packingList).where(eq(packingList.id, packingListId));
  if (!pl) throw new Error("Packing list not found");
  if (pl.status !== "pending") throw new Error("Lines can only be added or removed while the inspection is still open — for a completed packing list, request a change on the line instead");
  return pl;
}

// PO lines of this packing list's supplier (in the packing list's own org)
// that can still be added: something left to pack, and not already on it
export async function getAddableLinesForPackingList(packingListId: string): Promise<PackableItem[]> {
  const { orgId, userId } = await getSession();
  const pl = await loadOpenPackingList(packingListId);
  await assertCanAmendPackingList(pl.organizationId, orgId, userId);
  const onList = await db
    .select({ id: packingListItem.purchaseOrderItemId })
    .from(packingListItem)
    .where(and(eq(packingListItem.packingListId, pl.id), isNull(packingListItem.removedAt)));
  const taken = new Set(onList.map((r) => r.id));
  const packable = await computePackableItems(pl.organizationId, pl.supplierId);
  return withoutPrices(packable.filter((i) => i.qtyRemaining > 0 && !taken.has(i.purchaseOrderItemId)));
}

// "Complete items" tab: lines of this supplier's SPOs whose number matches
// the query and that have nothing left to pack — fully received, or already
// sitting on other open packing lists — and aren't on this packing list.
// Adding one brings in units over what was ordered (e.g. the supplier sent extra).
export async function getCompleteLinesForPackingList(packingListId: string, spoQuery: string): Promise<PackableItem[]> {
  const { orgId, userId } = await getSession();
  const pl = await loadOpenPackingList(packingListId);
  await assertCanAmendPackingList(pl.organizationId, orgId, userId);
  const q = spoQuery.trim().toLowerCase();
  if (q.length < 2) return [];
  const onList = await db
    .select({ id: packingListItem.purchaseOrderItemId })
    .from(packingListItem)
    .where(and(eq(packingListItem.packingListId, pl.id), isNull(packingListItem.removedAt)));
  const taken = new Set(onList.map((r) => r.id));
  const all = await computePackableItems(pl.organizationId, pl.supplierId, { includeComplete: true });
  return withoutPrices(all.filter((i) =>
    i.qtyRemaining <= 1e-9 &&
    !taken.has(i.purchaseOrderItemId) &&
    [i.poNo, i.prNo].some((no) => no?.toLowerCase().includes(q)),
  ));
}

// Checks a requested change against the packing list as it is now. Used when
// the request is made and again on approval. Returns what to apply plus the
// summary the approver reads.
async function validateRevision(pl: PackingListRow, input: { add: { purchaseOrderItemId: string; qty: number; complete?: boolean }[]; remove: string[] }) {
  const removeIds = [...new Set(input.remove)];
  const lines = await db
    .select()
    .from(packingListItem)
    .where(and(eq(packingListItem.packingListId, pl.id), isNull(packingListItem.removedAt)));
  const lineById = new Map(lines.map((l) => [l.id, l]));
  for (const id of removeIds) if (!lineById.has(id)) throw new Error("One of the lines to remove is no longer on this packing list");
  if (removeIds.length > 0 && removeIds.length >= lines.length && input.add.length === 0) {
    throw new Error("That would leave the packing list empty — cancel the packing list instead");
  }

  const seen = new Set<string>();
  for (const a of input.add) {
    if (seen.has(a.purchaseOrderItemId)) throw new Error("The same PO line was added twice");
    seen.add(a.purchaseOrderItemId);
  }
  const staying = new Set(lines.filter((l) => !removeIds.includes(l.id)).map((l) => l.purchaseOrderItemId));
  const packable = input.add.length > 0
    ? await computePackableItems(pl.organizationId, pl.supplierId, { includeComplete: input.add.some((a) => a.complete) })
    : [];
  const packableById = new Map(packable.map((p) => [p.purchaseOrderItemId, p]));
  const adds = input.add.map((a) => {
    const p = packableById.get(a.purchaseOrderItemId);
    const complete = !!a.complete;
    if (!p) throw new Error("One of the PO lines to add is no longer on a confirmed PO of this supplier");
    if (!complete && p.qtyRemaining <= 0) throw new Error("One of the PO lines to add has nothing left to pack any more");
    if (staying.has(a.purchaseOrderItemId)) throw new Error(`${p.productCode ?? "A PO line"} is already on this packing list`);
    const qty = Number(a.qty);
    if (!(Number.isFinite(qty) && qty > 0)) throw new Error(`Quantity for ${p.productCode ?? "an item"} must be greater than 0`);
    // a complete line has nothing left by definition — what's added is over the PO
    if (!complete && qty > p.qtyRemaining + 1e-9) throw new Error(`Quantity for ${p.productCode ?? "an item"} exceeds what's left to pack (${p.qtyRemaining})`);
    return { item: p, qty, complete };
  });

  const poNoById = new Map<string, string | null>();
  const poIds = [...new Set(removeIds.map((id) => lineById.get(id)!.purchaseOrderId))];
  const poLineIds = removeIds.map((id) => lineById.get(id)!.purchaseOrderItemId);
  const [pos, poLines] = await Promise.all([
    poIds.length ? db.select({ id: purchaseOrder.id, poNo: purchaseOrder.poNo, prNo: purchaseOrder.prNo }).from(purchaseOrder).where(inArray(purchaseOrder.id, poIds)) : [],
    poLineIds.length ? db.select({ id: purchaseOrderItem.id, rowNo: purchaseOrderItem.rowNo }).from(purchaseOrderItem).where(inArray(purchaseOrderItem.id, poLineIds)) : [],
  ]);
  for (const p of pos) poNoById.set(p.id, p.poNo ?? p.prNo);
  const rowNoById = new Map(poLines.map((r) => [r.id, r.rowNo]));
  const addRowNos = adds.length
    ? new Map((await db.select({ id: purchaseOrderItem.id, rowNo: purchaseOrderItem.rowNo }).from(purchaseOrderItem).where(inArray(purchaseOrderItem.id, adds.map((a) => a.item.purchaseOrderItemId)))).map((r) => [r.id, r.rowNo]))
    : new Map<string, number>();

  const summary = {
    add: adds.map(({ item, qty, complete }) => ({ poNo: item.poNo ?? item.prNo, lineNo: addRowNos.get(item.purchaseOrderItemId) ?? null, code: item.productCode, description: item.description, qty, uom: item.uom, ...(complete ? { complete: true } : {}) })),
    remove: removeIds.map((id) => {
      const l = lineById.get(id)!;
      return { poNo: poNoById.get(l.purchaseOrderId) ?? null, lineNo: rowNoById.get(l.purchaseOrderItemId) ?? null, code: l.productCode, description: l.description, qty: parseFloat(l.qtyExpected) || 0, uom: l.uom };
    }),
  };
  return { removeIds, adds, lines, summary };
}

export async function requestPackingListRevision(packingListId: string, input: RequestPackingListRevisionInput): Promise<{ id: string }> {
  const { orgId, userId } = await getSession();
  const reason = input.reason?.trim() ?? "";
  if (!reason) throw new Error("Say why the packing list is being changed");
  if ((input.add?.length ?? 0) === 0 && (input.remove?.length ?? 0) === 0) throw new Error("Pick at least one line to add or remove");

  const pl = await loadOpenPackingList(packingListId);
  await assertCanAmendPackingList(pl.organizationId, orgId, userId);
  const [open] = await db
    .select({ id: packingListRevision.id })
    .from(packingListRevision)
    .where(and(eq(packingListRevision.packingListId, pl.id), eq(packingListRevision.status, "pending")));
  if (open) throw new Error("This packing list already has a change waiting for approval — cancel it or wait for the decision");

  const v = await validateRevision(pl, { add: input.add ?? [], remove: input.remove ?? [] });
  const id = nanoid();
  await db.insert(packingListRevision).values({
    id,
    organizationId: pl.organizationId,
    packingListId: pl.id,
    status: "pending",
    addItems: v.adds.map((a) => ({ purchaseOrderItemId: a.item.purchaseOrderItemId, qty: a.qty, ...(a.complete ? { complete: true } : {}) })),
    removeItemIds: v.removeIds,
    summary: v.summary,
    reason,
    requestedBy: userId,
  });
  await touchPackingList(pl.id);
  revalidatePath(`/dashboard/procurement/packing-list/${pl.id}`);
  revalidatePath(`/dashboard/procurement/packing-list/centralized/${pl.id}`);
  return { id };
}

export async function cancelPackingListRevision(revisionId: string): Promise<void> {
  const { userId } = await getSession();
  const [r] = await db.select().from(packingListRevision).where(eq(packingListRevision.id, revisionId));
  if (!r) throw new Error("Request not found");
  if (r.status !== "pending") throw new Error("This request was already decided");
  if (r.requestedBy !== userId) throw new Error("Only the person who asked for this change can cancel it");
  await db.update(packingListRevision).set({ status: "cancelled", decidedBy: userId, decidedAt: new Date() })
    .where(and(eq(packingListRevision.id, revisionId), eq(packingListRevision.status, "pending")));
  await touchPackingList(r.packingListId);
  revalidatePath(`/dashboard/procurement/packing-list/${r.packingListId}`);
  revalidatePath(`/dashboard/procurement/packing-list/centralized/${r.packingListId}`);
}

export async function decidePackingListRevision(revisionId: string, decision: "approved" | "rejected", notes?: string): Promise<void> {
  const { orgId, userId } = await getSession();
  const [r] = await db.select().from(packingListRevision).where(eq(packingListRevision.id, revisionId));
  if (!r) throw new Error("Request not found");
  if (r.status !== "pending") throw new Error("This request was already decided");

  await assertCanApprovePackingList(r.organizationId, orgId, userId);
  const selfActionKey = orgId === r.organizationId ? "packing-list:approve" : "packing-list:approve:centralized";
  await assertSelfActionAllowed(r.organizationId, selfActionKey, r.requestedBy, userId, decision === "approved" ? "approve" : "reject");

  const decided = { decidedBy: userId, decidedAt: new Date(), decisionNotes: notes?.trim() || null };
  const revalidate = async () => {
    await touchPackingList(r.packingListId);
    revalidatePath(`/dashboard/procurement/packing-list/${r.packingListId}`);
    revalidatePath(`/dashboard/procurement/packing-list/centralized/${r.packingListId}`);
    revalidatePath(`/dashboard/procurement/packing-list/${r.packingListId}/inspect`);
    revalidatePath(`/dashboard/procurement/packing-list/centralized/${r.packingListId}/inspect`);
    revalidatePath("/dashboard/procurement/packing-list");
    revalidatePath("/dashboard/procurement/packing-list/centralized");
  };
  if (decision === "rejected") {
    await db.update(packingListRevision).set({ status: "rejected", ...decided })
      .where(and(eq(packingListRevision.id, r.id), eq(packingListRevision.status, "pending")));
    await revalidate();
    return;
  }

  const pl = await loadOpenPackingList(r.packingListId);
  const v = await validateRevision(pl, { add: r.addItems, remove: r.removeItemIds });

  if (v.removeIds.length > 0) {
    // Links that made these lines a replacement shipment go too (not yet
    // inspected, so nothing was scored against them)
    await db.delete(returnReplacementAttempt).where(inArray(returnReplacementAttempt.packingListItemId, v.removeIds));
    await db
      .update(packingListItem)
      .set({ removedAt: decided.decidedAt, removedBy: r.requestedBy, removedReason: r.reason })
      .where(inArray(packingListItem.id, v.removeIds));
  }
  if (v.adds.length > 0) {
    const [{ maxRow }] = await db
      .select({ maxRow: sql<number | null>`max(${packingListItem.rowNo})` })
      .from(packingListItem)
      .where(eq(packingListItem.packingListId, pl.id));
    const start = (maxRow ?? -1) + 1;
    await db.insert(packingListItem).values(
      v.adds.map(({ item, qty }, i) => ({
        id: nanoid(),
        packingListId: pl.id,
        rowNo: start + i,
        purchaseOrderId: item.purchaseOrderId,
        purchaseOrderItemId: item.purchaseOrderItemId,
        productId: item.productId,
        productCode: item.productCode,
        description: item.description,
        qtyExpected: String(qty),
        uom: item.uom,
        unitPrice: item.unitPrice ?? "0",
        currency: item.currency ?? "MYR",
        sourcingType: item.sourcingType,
        designBrandName: item.designBrandName,
        designBrandCode: item.designBrandCode,
        privateLabelCode: item.privateLabelCode,
        imageKey: item.imageKey,
        designBrandSource: item.designBrandSource,
        privateLabelSource: item.privateLabelSource,
        oemEditedBy: item.oemEditedBy,
        descriptionSource: item.descriptionSource,
        isAdditional: item.isAdditional,
        editedBy: item.editedBy,
        setGroupId: item.setGroupId,
        setGroupLabel: item.setGroupLabel,
        customerId: item.customerId,
        customerOrganizationId: item.customerOrganizationId,
        customerName: item.customerName,
        customerOrganization: item.customerOrganization,
        customerPoNo: item.customerPoNo,
      })),
    );
    await fillPackingListItemCustomers(pl.id);
    // A newly added line may be the make-good for an earlier return
    await autoLinkReplacementsForPackingList(pl.id, pl.organizationId, userId);
  }

  await db.update(packingListRevision).set({ status: "approved", ...decided }).where(eq(packingListRevision.id, r.id));
  await revalidate();
}
