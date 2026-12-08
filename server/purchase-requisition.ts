"use server";

import { isSelfActionAllowed } from "@/server/approval-settings";
import { isApprovalRequired } from "@/lib/approvals/required";
import { discardDraftPosOfPr, posOfPr } from "@/lib/purchase-order/draft-pos";
import { lastPurchasePrices } from "@/lib/procurement/last-price";
import { cpoCategories, mapCategoriesToOrg, resolveCategories, soCategories } from "@/lib/document-category/inherit";
import { fillPurchaseRequisitionItemCustomers } from "@/lib/trace/item-customer";
import { db } from "@/db";
import {
  purchaseRequisition,
  purchaseRequisitionItem,
  purchaseRequisitionCounter,
  salesOrder,
  salesOrderItem,
  customerPurchaseOrder,
  product,
  supplier,
  user,
  member,
  stockLevel,
  organizationProfile,
  purchaseOrder,
  packingList,
  packingListItem,
  goodsReceipt,
} from "@/db/schema";
import { getCachedSession } from "@/lib/auth/cached-session";
import { newDraftRef, isDraftRef } from "@/lib/draft-ref";
import { prLineQty, soLineSets, soLineQty } from "@/lib/sales-order/set-qty";
import { prCoveredQty, remainingPerLine } from "@/lib/purchase-requisition/coverage";
import { prGrossProfits } from "@/lib/procurement/pr-profits";
import { afterDiscount, amt, lineCost, pct } from "@/lib/procurement/supplier-discount";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { nanoid } from "nanoid";
import { eq, and, desc, asc, inArray, notInArray, isNotNull, isNull, ne, ilike, or } from "drizzle-orm";
import { getNumberingConfig } from "@/server/document-numbering";
import { buildDocumentNo } from "@/lib/document-numbering";
import { assertSelfActionAllowed } from "@/lib/approvals/guard";
import { notifyUsersWithPermission } from "@/server/notifications";
import { revalidatePath } from "next/cache";
import { recordRecall, completeRecall } from "@/lib/amendment/recall";
import { sponsorshipExpensesForPrs } from "@/lib/sponsorship/for-so";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { requireAccess } from "@/lib/auth/require-access";
// Owner org group: a supplier created under a sibling org owned by the same
// person otherwise never shows up here, since supplier.organizationId is
// strictly per-org.
import { getOwnerOrgIds } from "@/lib/org/owner-orgs";
import { assertViewCost, canViewCost, permsAllowCost, withoutDocCost, withoutLineCost } from "@/lib/permissions/view-cost";
const s3 = new S3Client({
  region: "auto",
  endpoint: process.env.R2_ENDPOINT!,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
});
// Isolated bucket for PR/PO item image attachments — never touches the product catalog bucket.
const PROCUREMENT_DOCS_BUCKET = process.env.R2_PROCUREMENT_IMAGES_BUCKET!;

export async function getPrItemImageUploadUrl(
  filename: string
): Promise<{ uploadUrl: string; key: string }> {
  await requireAccess("purchase-requisition:create");
  const key = `pr-item-images/${nanoid()}-${filename}`;
  const cmd = new PutObjectCommand({ Bucket: PROCUREMENT_DOCS_BUCKET, Key: key });
  const uploadUrl = await getSignedUrl(s3, cmd, { expiresIn: 3600 });
  return { uploadUrl, key };
}

export async function getPrItemImageDownloadUrl(key: string): Promise<string> {
  await requireAccess("purchase-requisition:read");
  const cmd = new GetObjectCommand({ Bucket: PROCUREMENT_DOCS_BUCKET, Key: key });
  return getSignedUrl(s3, cmd, { expiresIn: 7200 });
}

export async function deleteProcurementImages(keys: string[]): Promise<void> {
  if (!keys.length) return;
  await requireAccess("purchase-requisition:create");
  await Promise.allSettled(
    keys.map((key) => s3.send(new DeleteObjectCommand({ Bucket: PROCUREMENT_DOCS_BUCKET, Key: key }))),
  );
}




async function generatePrNo(orgId: string): Promise<string> {
  const cfg = await getNumberingConfig(orgId, "pr");
  const year = new Date().getFullYear();
  const existing = await db
    .select()
    .from(purchaseRequisitionCounter)
    .where(eq(purchaseRequisitionCounter.organizationId, orgId))
    .limit(1);
  let nextNo: number;
  if (existing.length === 0) {
    await db.insert(purchaseRequisitionCounter).values({ id: nanoid(), organizationId: orgId, year, lastNumber: 1 });
    nextNo = 1;
  } else {
    const counter = existing[0];
    nextNo = counter.year === year ? counter.lastNumber + 1 : 1;
    await db.update(purchaseRequisitionCounter).set({ year, lastNumber: nextNo }).where(eq(purchaseRequisitionCounter.organizationId, orgId));
  }
  return buildDocumentNo(cfg, year, nextNo);
}

// ── Types ──────────────────────────────────────────────────────────────────

export type PrRow = typeof purchaseRequisition.$inferSelect;
export type PrItemRow = typeof purchaseRequisitionItem.$inferSelect;
export type PrItemRowEnriched = PrItemRow & {
  imageUrl: string | null;
  cpoNo: string | null;
  customerName: string | null;
  customerOrganization: string | null;
  descriptionSource: "so" | "catalog" | "user" | null;
  isAdditional: boolean;
  editedBy: string | null;
};
export type PrWithItems = PrRow & {
  items: PrItemRowEnriched[]; requestedByName: string | null; approvedByName: string | null;
  /** the sponsorships made for its sales order that it takes into its profit (read from them; empty for someone who may not see costs) */
  sponsorshipExpenses: { description: string; amount: string; productCode?: string | null; source?: string | null }[];
  /** false: every cost field is blank (lib/permissions/view-cost.ts) */
  canSeeCost: boolean;
};
// grossProfit: the requisition's expected profit in MYR; null when it can't be told, or the viewer may not see it
export type PrListRow = PrRow & {
  requestedByName: string | null;
  itemCount: number;
  grossProfit: number | null;
  approvedByName: string | null;
  /** lines already on a supplier PO, and those POs' numbers */
  orderedLines: number;
  poNos: string[];
  /** the preferred suppliers named on the lines */
  supplierNames: string[];
  /** the customers the lines are for, and the sets they belong to */
  customers: { name: string | null; organization: string | null }[];
  /** every customer PO number it is for: its own, and those on its lines */
  cpoNos: string[];
  setGroupLabels: string[];
  /** what it costs to buy, per currency, after the supplier's discounts; null when the viewer may not see costs */
  costByCurrency: Record<string, number> | null;
};

const NO_DETAIL = { approvedByName: null, orderedLines: 0, poNos: [] as string[], supplierNames: [] as string[], customers: [] as { name: string | null; organization: string | null }[], setGroupLabels: [] as string[], cpoNos: [] as string[], costByCurrency: null };

export interface PrItemInput {
  rowNo: number;
  productId?: string;
  productCode?: string;
  description?: string;
  qty?: string;
  uom?: string;
  estimatedUnitCost?: string;
  /** the supplier's discount on this line: in percent, or a fixed amount off the line (in its currency) */
  discountPct?: string;
  discountAmt?: string;
  currency?: string;
  preferredSupplierId?: string;
  preferredSupplierName?: string;
  imageKey?: string;
  descriptionSource?: "so" | "catalog" | "user" | null;
  isAdditional?: boolean;
  editedBy?: string | null;
  cpoNo?: string | null;
  customerName?: string | null;
  customerOrganization?: string | null;
  setGroupId?: string | null;
  setGroupLabel?: string | null;
  setQty?: string | null;
}

export interface CreatePrInput {
  salesOrderId?: string;
  salesOrderNo?: string;
  customerPoId?: string;
  customerPoNo?: string;
  notes?: string;
  prType?: "customer_order" | "replenishment" | "sample_demo";
  samplePurpose?: string;
  deliveryDate?: Date;
  deliveryAddress?: string;
  deliveryAddressType?: "customer" | "warehouse" | "custom";
  /** Document categories; undefined: its sales order's / customer PO's (on create) or unchanged (on update) */
  categoryIds?: string[];
  /** Profit calculation; undefined: unchanged (on update) */
  miscExpenses?: { description: string; amount: string; productCode?: string | null }[];
  exchangeRates?: Record<string, string>;
  /** the supplier's discount on the whole requisition: in percent, or a fixed amount (in its currency); undefined: unchanged (on update) */
  discountPct?: string;
  discountAmt?: string;
  items: PrItemInput[];
}

export interface UpdatePrInput extends CreatePrInput {
  id: string;
}

// ── Queries ────────────────────────────────────────────────────────────────

// Whether the viewer may see a requisition's profit: its selling prices and its costs together (as on the requisition itself)
export async function canSeePrProfit(): Promise<boolean> {
  const { orgId, userId } = await requireAccess("purchase-requisition:read");
  const perms = await getUserPermissions(userId, orgId);
  return hasAccess(perms, "sales-order:read") && permsAllowCost(perms);
}

// What the viewer may see on the list: costs (purchase-order:view-cost), and profit (costs and selling prices together)
export async function prListAccess(): Promise<{ cost: boolean; profit: boolean }> {
  const { orgId, userId } = await requireAccess("purchase-requisition:read");
  const perms = await getUserPermissions(userId, orgId);
  const cost = permsAllowCost(perms);
  return { cost, profit: cost && hasAccess(perms, "sales-order:read") };
}

export async function getPurchaseRequisitions(): Promise<PrListRow[]> {
  const { orgId } = await requireAccess("purchase-requisition:read");
  const rows = await db
    .select()
    .from(purchaseRequisition)
    .where(eq(purchaseRequisition.organizationId, orgId))
    .orderBy(desc(purchaseRequisition.createdAt));

  if (rows.length === 0) return [];

  const userIds = [...new Set(rows.flatMap((r) => [r.requestedBy, ...(r.approvedBy ? [r.approvedBy] : [])]))];
  const users = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, userIds));
  const nameOf = (id: string | null) => (id ? users.find((u) => u.id === id)?.name ?? null : null);

  const prIds = rows.map((r) => r.id);
  const items = await db
    .select({
      prId: purchaseRequisitionItem.purchaseRequisitionId, qty: purchaseRequisitionItem.qty, cost: purchaseRequisitionItem.estimatedUnitCost,
      discountPct: purchaseRequisitionItem.discountPct, discountAmt: purchaseRequisitionItem.discountAmt, currency: purchaseRequisitionItem.currency,
      poId: purchaseRequisitionItem.purchaseOrderId, poNo: purchaseRequisitionItem.purchaseOrderNo, supplier: purchaseRequisitionItem.preferredSupplierName,
      customerName: purchaseRequisitionItem.customerName, customerOrganization: purchaseRequisitionItem.customerOrganization, setLabel: purchaseRequisitionItem.setGroupLabel, cpoNo: purchaseRequisitionItem.cpoNo,
    })
    .from(purchaseRequisitionItem)
    .where(inArray(purchaseRequisitionItem.purchaseRequisitionId, prIds));
  const byPr = new Map<string, typeof items>();
  for (const i of items) byPr.set(i.prId, [...(byPr.get(i.prId) ?? []), i]);

  // costs and profits are worked out only for someone who may see them: the figures never reach anyone else
  const access = await prListAccess();
  const profits = access.profit ? await prGrossProfits(rows) : new Map<string, number | null>();
  const uniq = <T,>(list: (T | null | undefined | "")[]) => [...new Set(list.filter((v): v is T => v != null && v !== ""))];

  return rows.map((r) => {
    const mine = byPr.get(r.id) ?? [];
    const customers = new Map<string, { name: string | null; organization: string | null }>();
    for (const i of mine) {
      const name = i.customerName?.trim() || null, organization = i.customerOrganization?.trim() || null;
      if (name || organization) customers.set(`${name}|${organization}`, { name, organization });
    }
    let costByCurrency: Record<string, number> | null = null;
    if (access.cost) {
      costByCurrency = {};
      for (const i of mine) costByCurrency[i.currency || "MYR"] = (costByCurrency[i.currency || "MYR"] ?? 0) + lineCost(i.qty || "1", i.cost, i.discountPct, i.discountAmt);
      const currencies = Object.keys(costByCurrency);
      // the whole-requisition discount: a percentage of each, or an amount in the one currency they share
      for (const c of currencies) costByCurrency[c] = afterDiscount(costByCurrency[c], { pct: r.discountPct, amt: currencies.length === 1 ? r.discountAmt : 0 });
    }
    return {
      ...(access.cost ? r : withoutDocCost(r)),
      requestedByName: nameOf(r.requestedBy),
      itemCount: mine.length,
      grossProfit: profits.get(r.id) ?? null,
      approvedByName: nameOf(r.approvedBy),
      orderedLines: mine.filter((i) => !!i.poId).length,
      poNos: uniq(mine.map((i) => i.poNo)).sort(),
      supplierNames: uniq(mine.map((i) => i.supplier?.trim())).sort(),
      customers: [...customers.values()],
      cpoNos: uniq([r.customerPoNo?.trim(), ...mine.map((i) => i.cpoNo?.trim())]).sort(),
      setGroupLabels: uniq(mine.map((i) => i.setLabel?.trim())),
      costByCurrency,
    };
  });
}

// ── Hover history (list rows) ───────────────────────────────────────────────

export type PrHistory = {
  pr: { prNo: string; status: string; createdAt: Date; createdByName: string | null; approvedAt: Date | null; approvedByName: string | null; updatedAt: Date };
  cpo: { id: string; customerPoNo: string; receivedDate: Date | null; createdAt: Date } | null;
  so: { soNo: string; status: string; createdAt: Date } | null;
  pos: { poNo: string | null; status: string; createdAt: Date; supplierName: string | null }[];
  packingLists: { packingListNo: string; status: string; createdAt: Date }[];
  goodsReceipts: { grNo: string; status: string; receivedDate: Date }[];
};

// Read-only, scoped to the active company: what has happened to this requisition and what was raised from it.
export async function getPurchaseRequisitionHistory(prId: string): Promise<PrHistory | null> {
  const { orgId } = await requireAccess("purchase-requisition:read");
  const [pr] = await db.select().from(purchaseRequisition).where(and(eq(purchaseRequisition.id, prId), eq(purchaseRequisition.organizationId, orgId)));
  if (!pr) return null;
  const userIds = [pr.requestedBy, ...(pr.approvedBy ? [pr.approvedBy] : [])];
  const [users, cpo, so, pos] = await Promise.all([
    db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, userIds)),
    pr.customerPoId
      ? db.select({ id: customerPurchaseOrder.id, customerPoNo: customerPurchaseOrder.customerPoNo, receivedDate: customerPurchaseOrder.receivedDate, createdAt: customerPurchaseOrder.createdAt })
          .from(customerPurchaseOrder).where(and(eq(customerPurchaseOrder.id, pr.customerPoId), eq(customerPurchaseOrder.organizationId, orgId))).then((r) => r[0] ?? null)
      : Promise.resolve(null),
    pr.salesOrderId
      ? db.select({ soNo: salesOrder.soNo, status: salesOrder.status, createdAt: salesOrder.createdAt })
          .from(salesOrder).where(and(eq(salesOrder.id, pr.salesOrderId), eq(salesOrder.organizationId, orgId))).then((r) => r[0] ?? null)
      : Promise.resolve(null),
    db.select({ id: purchaseOrder.id, poNo: purchaseOrder.poNo, status: purchaseOrder.status, createdAt: purchaseOrder.createdAt, supplier: purchaseOrder.supplierSnapshot })
      .from(purchaseOrder).where(and(eq(purchaseOrder.purchaseRequisitionId, prId), eq(purchaseOrder.organizationId, orgId))).orderBy(asc(purchaseOrder.createdAt)),
  ]);
  const poIds = pos.map((p) => p.id);
  const [pls, grs] = poIds.length > 0
    ? await Promise.all([
        db.selectDistinct({ packingListNo: packingList.packingListNo, status: packingList.status, createdAt: packingList.createdAt })
          .from(packingListItem).innerJoin(packingList, eq(packingList.id, packingListItem.packingListId))
          .where(and(inArray(packingListItem.purchaseOrderId, poIds), eq(packingList.organizationId, orgId))),
        db.select({ grNo: goodsReceipt.grNo, status: goodsReceipt.status, receivedDate: goodsReceipt.receivedDate })
          .from(goodsReceipt).where(and(inArray(goodsReceipt.purchaseOrderId, poIds), eq(goodsReceipt.organizationId, orgId))),
      ])
    : [[], []];
  const nameOf = (id: string | null) => (id ? users.find((u) => u.id === id)?.name ?? null : null);
  return {
    pr: { prNo: pr.prNo, status: pr.status, createdAt: pr.createdAt, createdByName: nameOf(pr.requestedBy), approvedAt: pr.approvedAt, approvedByName: nameOf(pr.approvedBy), updatedAt: pr.updatedAt },
    cpo, so,
    pos: pos.map((p) => ({ poNo: p.poNo, status: p.status, createdAt: p.createdAt, supplierName: (p.supplier as { name?: string } | null)?.name ?? null })),
    packingLists: pls, goodsReceipts: grs,
  };
}

export async function getPurchaseRequisitionDetail(id: string): Promise<PrWithItems | null> {
  const { orgId, userId: viewerId } = await requireAccess("purchase-requisition:read");
  const [row] = await db
    .select()
    .from(purchaseRequisition)
    .where(and(eq(purchaseRequisition.id, id), eq(purchaseRequisition.organizationId, orgId)));
  if (!row) return null;

  const rawItems = await db
    .select()
    .from(purchaseRequisitionItem)
    .where(eq(purchaseRequisitionItem.purchaseRequisitionId, id))
    .orderBy(asc(purchaseRequisitionItem.rowNo));

  // Resolve presigned image URLs
  const withImages = await Promise.all(
    rawItems.map(async (i) => {
      let imageUrl: string | null = null;
      if (i.imageKey) {
        try {
          const cmd = new GetObjectCommand({ Bucket: PROCUREMENT_DOCS_BUCKET, Key: i.imageKey });
          imageUrl = await getSignedUrl(s3, cmd, { expiresIn: 7200 });
        } catch {}
      }
      return { ...i, imageUrl };
    }),
  );

  // Derive per-item CPO / customer info by matching against the linked SO's CPOs
  type CpoMeta = { cpoNo: string | null; customerName: string | null; customerOrganization: string | null };
  const cpoMetaMap = new Map<string, CpoMeta>(); // keyed by rawItem.id

  if (row.salesOrderId) {
    const cpos = await db
      .select({
        id: customerPurchaseOrder.id,
        customerPoNo: customerPurchaseOrder.customerPoNo,
        customerSnapshot: customerPurchaseOrder.customerSnapshot,
        items: customerPurchaseOrder.items,
      })
      .from(customerPurchaseOrder)
      .where(and(eq(customerPurchaseOrder.salesOrderId, row.salesOrderId), eq(customerPurchaseOrder.organizationId, orgId)));

    for (const ri of rawItems) {
      for (const cpo of cpos) {
        const hit = ((cpo.items ?? []) as { productCode?: string; description?: string }[]).some((ci) =>
          (ri.productCode && ci.productCode && ci.productCode === ri.productCode) ||
          (ri.description && ci.description && ci.description === ri.description),
        );
        if (hit) {
          const snap = cpo.customerSnapshot as { name?: string; organizationName?: string } | null;
          cpoMetaMap.set(ri.id, {
            cpoNo: cpo.customerPoNo,
            customerName: snap?.name ?? null,
            customerOrganization: snap?.organizationName ?? null,
          });
          break;
        }
      }
    }
  }

  const items: PrItemRowEnriched[] = withImages.map((i) => {
    // Use stored values; fall back to dynamically matched CPO meta for old records that predate storage
    const stored = { cpoNo: i.cpoNo ?? null, customerName: i.customerName ?? null, customerOrganization: i.customerOrganization ?? null };
    const hasStored = stored.cpoNo || stored.customerName || stored.customerOrganization;
    const meta = hasStored ? stored : (cpoMetaMap.get(i.id) ?? { cpoNo: null, customerName: null, customerOrganization: null });
    const descriptionSource = (i.descriptionSource as "so" | "catalog" | "user" | null) ?? null;
    return { ...i, ...meta, descriptionSource, isAdditional: i.isAdditional ?? false, editedBy: i.editedBy ?? null };
  });

  const userIds = [row.requestedBy, ...(row.approvedBy ? [row.approvedBy] : [])];
  const users = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, userIds));
  const nameOf = (uid: string | null) => users.find((u) => u.id === uid)?.name ?? null;

  const mayCost = permsAllowCost(await getUserPermissions(viewerId, orgId));
  const sponsorshipExpenses = mayCost ? (await sponsorshipExpensesForPrs([{ id: row.id, salesOrderId: row.salesOrderId }])).get(row.id) ?? [] : [];
  return {
    ...(mayCost ? row : withoutDocCost(row)),
    items: mayCost ? items : items.map(withoutLineCost),
    requestedByName: nameOf(row.requestedBy), approvedByName: nameOf(row.approvedBy), sponsorshipExpenses, canSeeCost: mayCost,
  };
}

export async function getPrsBySoId(soId: string): Promise<PrListRow[]> {
  const { orgId, userId } = await requireAccess("purchase-requisition:read");
  const mayCost = await canViewCost(userId, orgId);
  const rows = await db
    .select()
    .from(purchaseRequisition)
    .where(and(eq(purchaseRequisition.salesOrderId, soId), eq(purchaseRequisition.organizationId, orgId)))
    .orderBy(asc(purchaseRequisition.createdAt));

  if (rows.length === 0) return [];

  const userIds = [...new Set(rows.map((r) => r.requestedBy))];
  const users = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, userIds));
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? null;

  const prIds = rows.map((r) => r.id);
  const allItems = await db
    .select({ purchaseRequisitionId: purchaseRequisitionItem.purchaseRequisitionId })
    .from(purchaseRequisitionItem)
    .where(inArray(purchaseRequisitionItem.purchaseRequisitionId, prIds));
  const countMap = new Map<string, number>();
  for (const i of allItems) {
    countMap.set(i.purchaseRequisitionId, (countMap.get(i.purchaseRequisitionId) ?? 0) + 1);
  }

  return rows.map((r) => ({ ...(mayCost ? r : withoutDocCost(r)), requestedByName: nameOf(r.requestedBy), itemCount: countMap.get(r.id) ?? 0, grossProfit: null, ...NO_DETAIL }));
}

// Whether the sales order still has something to request: a line its active requisitions don't fully ask for.
// The same test the "Raise requisition" form uses to decide which lines to offer.
export async function soHasLinesToRequisition(soId: string): Promise<boolean> {
  const { orgId } = await requireAccess("purchase-requisition:read");
  const items = await db
    .select({ id: salesOrderItem.id, productCode: salesOrderItem.productCode, description: salesOrderItem.description, qty: salesOrderItem.qty, setGroupId: salesOrderItem.setGroupId, setQty: salesOrderItem.setQty, prExcluded: salesOrderItem.prExcluded })
    .from(salesOrderItem)
    .innerJoin(salesOrder, eq(salesOrder.id, salesOrderItem.salesOrderId))
    .where(and(eq(salesOrderItem.salesOrderId, soId), eq(salesOrder.organizationId, orgId)));
  const live = items.filter((i) => !i.prExcluded && (i.description || i.productCode));
  if (live.length === 0) return false;
  const remaining = remainingPerLine(live, (await prCoveredQty(orgId, [soId])).get(soId));
  return live.some((i) => (remaining.get(i.id) ?? 0) > 1e-9);
}

// ── Mutations ──────────────────────────────────────────────────────────────

export async function createPurchaseRequisition(input: CreatePrInput): Promise<PrRow> {
  const { orgId, userId } = await requireAccess("purchase-requisition:create");
  await assertViewCost(userId, orgId);
  // The line keeps the supplier the requester asked for, even if another organization handles it (see Supplier Rules):
  // the PO that is issued from this PR is what gets routed to that organization.
  // the running number comes on approval; until then a draft reference (lib/draft-ref.ts)
  const prNo = newDraftRef();

  // Derive salesOrderNo from salesOrderId if client didn't supply it
  let resolvedSoNo = input.salesOrderNo ?? null;
  if (input.salesOrderId && !resolvedSoNo) {
    const [so] = await db.select({ soNo: salesOrder.soNo }).from(salesOrder).where(eq(salesOrder.id, input.salesOrderId));
    resolvedSoNo = so?.soNo ?? null;
  }

  const categoryIds = await resolveCategories(orgId, input.categoryIds, async () => {
    const fromSo = await soCategories(input.salesOrderId);
    return fromSo.length > 0 ? fromSo : cpoCategories([input.customerPoId]);
  });

  const [row] = await db.insert(purchaseRequisition).values({
    id: nanoid(),
    organizationId: orgId,
    prNo,
    categoryIds,
    salesOrderId:  input.salesOrderId  ?? null,
    salesOrderNo:  resolvedSoNo,
    customerPoId:  input.customerPoId  ?? null,
    customerPoNo:  input.customerPoNo  ?? null,
    notes: input.notes ?? null,
    miscExpenses: input.miscExpenses ?? null,
    exchangeRates: input.exchangeRates ?? null,
    discountPct: String(pct(input.discountPct)),
    discountAmt: String(amt(input.discountAmt)),
    status: "draft",
    prType: input.prType ?? "customer_order",
    samplePurpose: input.samplePurpose ?? null,
    deliveryDate: input.deliveryDate ?? null,
    deliveryAddress: input.deliveryAddress ?? null,
    deliveryAddressType: input.deliveryAddressType ?? null,
    requestedBy: userId,
  }).returning();

  if (input.items.length > 0) {
    await db.insert(purchaseRequisitionItem).values(
      input.items.map((i) => ({
        id: nanoid(),
        purchaseRequisitionId: row.id,
        rowNo: i.rowNo,
        productId: i.productId ?? null,
        productCode: i.productCode ?? null,
        description: i.description ?? null,
        qty: i.qty ?? "1",
        uom: i.uom ?? null,
        estimatedUnitCost: i.estimatedUnitCost ?? "0",
        currency: i.currency ?? "MYR",
        discountPct: String(pct(i.discountPct)),
        discountAmt: String(amt(i.discountAmt)),
        // a PR line is its total; after the supplier's discount on the line (the overall discount comes off the sum)
        totalEstimatedCost: lineCost(prLineQty(i), i.estimatedUnitCost, i.discountPct, i.discountAmt).toFixed(2),
        preferredSupplierId: i.preferredSupplierId ?? null,
        preferredSupplierName: i.preferredSupplierName ?? null,
        imageKey: i.imageKey ?? null,
        descriptionSource: i.descriptionSource ?? null,
        isAdditional: i.isAdditional ?? false,
        editedBy: i.editedBy ?? null,
        cpoNo: i.cpoNo ?? null,
        customerName: i.customerName ?? null,
        customerOrganization: i.customerOrganization ?? null,
        setGroupId: i.setGroupId ?? null,
        setGroupLabel: i.setGroupLabel ?? null,
        setQty: i.setQty ?? null,
      })),
    );
    await fillPurchaseRequisitionItemCustomers(row.id);
  }

  revalidatePath("/dashboard/procurement/requisition");
  return row;
}

// A requisition's miscellaneous expenses can be changed after it is approved (a customer may sponsor something later):
// only the expenses, nothing else. The supplier POs that order a tagged product read the expense from here, so their
// profit follows at once.
export async function updatePurchaseRequisitionExpenses(prId: string, expenses: { description: string; amount: string; productCode?: string | null }[]): Promise<void> {
  const { orgId, userId } = await requireAccess("purchase-requisition:update");
  await assertViewCost(userId, orgId);
  const [pr] = await db.select({ id: purchaseRequisition.id, status: purchaseRequisition.status })
    .from(purchaseRequisition).where(and(eq(purchaseRequisition.id, prId), eq(purchaseRequisition.organizationId, orgId)));
  if (!pr) throw new Error("Purchase requisition not found");
  if (!["approved", "partially_ordered", "ordered"].includes(pr.status)) throw new Error("Only an approved requisition's expenses can be changed this way — a draft is edited normally");
  const clean = expenses
    .map((e) => ({ description: e.description.trim(), amount: e.amount, ...(e.productCode?.trim() ? { productCode: e.productCode.trim() } : {}) }))
    .filter((e) => e.description || (parseFloat(e.amount) || 0) !== 0);
  await db.update(purchaseRequisition).set({ miscExpenses: clean }).where(eq(purchaseRequisition.id, prId));
  revalidatePath("/dashboard/procurement/requisition");
  revalidatePath(`/dashboard/procurement/requisition/${prId}`);
  revalidatePath("/dashboard/procurement/purchase-order");
  revalidatePath("/dashboard/procurement/purchase-order/centralized");
}

export async function updatePurchaseRequisition(input: UpdatePrInput): Promise<PrRow> {
  const { orgId, userId } = await requireAccess("purchase-requisition:update");
  await assertViewCost(userId, orgId);
  const [existing] = await db
    .select()
    .from(purchaseRequisition)
    .where(and(eq(purchaseRequisition.id, input.id), eq(purchaseRequisition.organizationId, orgId)));
  if (!existing) throw new Error("Purchase requisition not found");
  if (existing.requestedBy !== userId) throw new Error("Only the creator can edit this purchase requisition");
  if (!["draft"].includes(existing.status)) throw new Error("Only draft requisitions can be edited");
  // The line keeps the supplier the requester asked for, even if another organization handles it (see Supplier Rules):
  // the PO that is issued from this PR is what gets routed to that organization.

  let resolvedSoNo = input.salesOrderNo ?? null;
  if (input.salesOrderId && !resolvedSoNo) {
    const [so] = await db.select({ soNo: salesOrder.soNo }).from(salesOrder).where(eq(salesOrder.id, input.salesOrderId));
    resolvedSoNo = so?.soNo ?? null;
  }

  // categories: as chosen; else, when it had none yet (or its SO changed), its sales order's; else unchanged
  const oldCategories = (existing.categoryIds ?? []) as string[];
  const soChanged = (input.salesOrderId ?? null) !== existing.salesOrderId;
  const categoryIds = input.categoryIds !== undefined
    ? await mapCategoriesToOrg(input.categoryIds, orgId)
    : oldCategories.length > 0 && !soChanged ? oldCategories
    : await resolveCategories(orgId, undefined, async () => {
        const fromSo = await soCategories(input.salesOrderId);
        return fromSo.length > 0 ? fromSo : cpoCategories([input.customerPoId ?? existing.customerPoId]);
      });

  const [row] = await db.update(purchaseRequisition).set({
    categoryIds,
    salesOrderId: input.salesOrderId ?? null,
    salesOrderNo: resolvedSoNo,
    notes: input.notes ?? null,
    ...(input.prType !== undefined ? { prType: input.prType } : {}),
    ...(input.samplePurpose !== undefined ? { samplePurpose: input.samplePurpose } : {}),
    ...(input.miscExpenses !== undefined ? { miscExpenses: input.miscExpenses } : {}),
    ...(input.exchangeRates !== undefined ? { exchangeRates: input.exchangeRates } : {}),
    ...(input.discountPct !== undefined ? { discountPct: String(pct(input.discountPct)) } : {}),
    ...(input.discountAmt !== undefined ? { discountAmt: String(amt(input.discountAmt)) } : {}),
    // sent by the create form while it auto-saves the draft; the PR page's own edit leaves them
    ...(input.customerPoId !== undefined ? { customerPoId: input.customerPoId, customerPoNo: input.customerPoNo ?? null } : {}),
    ...(input.deliveryDate !== undefined ? { deliveryDate: input.deliveryDate } : {}),
    ...(input.deliveryAddress !== undefined ? { deliveryAddress: input.deliveryAddress, deliveryAddressType: input.deliveryAddressType ?? null } : {}),
  }).where(eq(purchaseRequisition.id, input.id)).returning();

  await db.delete(purchaseRequisitionItem).where(eq(purchaseRequisitionItem.purchaseRequisitionId, input.id));
  if (input.items.length > 0) {
    await db.insert(purchaseRequisitionItem).values(
      input.items.map((i) => ({
        id: nanoid(),
        purchaseRequisitionId: input.id,
        rowNo: i.rowNo,
        productId: i.productId ?? null,
        productCode: i.productCode ?? null,
        description: i.description ?? null,
        qty: i.qty ?? "1",
        uom: i.uom ?? null,
        estimatedUnitCost: i.estimatedUnitCost ?? "0",
        currency: i.currency ?? "MYR",
        discountPct: String(pct(i.discountPct)),
        discountAmt: String(amt(i.discountAmt)),
        // a PR line is its total; after the supplier's discount on the line (the overall discount comes off the sum)
        totalEstimatedCost: lineCost(prLineQty(i), i.estimatedUnitCost, i.discountPct, i.discountAmt).toFixed(2),
        preferredSupplierId: i.preferredSupplierId ?? null,
        preferredSupplierName: i.preferredSupplierName ?? null,
        imageKey: i.imageKey ?? null,
        descriptionSource: i.descriptionSource ?? null,
        isAdditional: i.isAdditional ?? false,
        editedBy: i.editedBy ?? null,
        cpoNo: i.cpoNo ?? null,
        customerName: i.customerName ?? null,
        customerOrganization: i.customerOrganization ?? null,
        setGroupId: i.setGroupId ?? null,
        setGroupLabel: i.setGroupLabel ?? null,
        setQty: i.setQty ?? null,
      })),
    );
    await fillPurchaseRequisitionItemCustomers(input.id);
  }

  revalidatePath("/dashboard/procurement/requisition");
  revalidatePath(`/dashboard/procurement/requisition/${input.id}`);
  return row;
}

type ActionResult = { ok: true } | { ok: false; error: string };

// POs raised from this PR — every one (includeCancelled) or only live ones.

// Why each action can't be taken on this PR, or null when it can. Status
// rules first, then what was raised from it. Shared by the actions below and
// the fulfilment trail, so the two never disagree.
export async function purchaseRequisitionBlockers(prId: string): Promise<{ recall: string | null; cancel: string | null; delete: string | null; drafts: string[] } | null> {
  const { orgId, userId } = await requireAccess("purchase-requisition:read");
  const [pr] = await db
    .select({ prNo: purchaseRequisition.prNo, status: purchaseRequisition.status, requestedBy: purchaseRequisition.requestedBy })
    .from(purchaseRequisition)
    .where(and(eq(purchaseRequisition.id, prId), eq(purchaseRequisition.organizationId, orgId)));
  if (!pr) return null;
  const b = await prBlockers(orgId, prId, pr);
  // the person who raised it can't recall it while self-approval is off (Approvals page)
  if (!b.recall && pr.requestedBy === userId && !(await isSelfActionAllowed(orgId, "purchase-requisition:approve")))
    b.recall = "you can't recall your own requisition (self-approval is off on the Approvals page)";
  return b;
}

async function prBlockers(orgId: string, prId: string, pr: { prNo: string; status: string }) {
  // only an issued supplier PO holds the PR: a draft (auto-saved, never sent) is discarded with it
  const { drafts, issued, cancelled } = await posOfPr(orgId, prId);
  const live = issued.map((p) => `PO ${p.poNo ?? "(unnumbered)"}`);
  const any = [...issued, ...cancelled, ...drafts].map((p) => `PO ${p.poNo ?? "(unnumbered)"}${p.status === "cancelled" ? " (cancelled)" : ""}`);
  const liveMsg = (verb: string) => `Can't ${verb} ${pr.prNo} — supplier POs issued from it are still active: ${live.join(", ")}. Cancel those first.`;
  return {
    recall: (pr.status !== "approved" ? `Only an approved requisition can be recalled (this one is ${pr.status})`
      : live.length > 0 ? liveMsg("recall") : null) as string | null,
    cancel: pr.status === "cancelled" ? `${pr.prNo} is already cancelled`
      : live.length > 0 ? liveMsg("cancel") : null,
    delete: pr.status !== "draft" ? `Only a draft requisition can be deleted (this one is ${pr.status}) — cancel it instead`
      : any.length > 0 ? `Can't delete ${pr.prNo} — POs were raised from it (${any.join(", ")}). Cancel it instead.` : null,
    /** the draft supplier POs that recalling or cancelling discards */
    drafts: drafts.map((d) => d.poNo ?? d.id),
  };
}

async function loadPr(orgId: string, id: string) {
  const [pr] = await db
    .select()
    .from(purchaseRequisition)
    .where(and(eq(purchaseRequisition.id, id), eq(purchaseRequisition.organizationId, orgId)));
  return pr ?? null;
}

// Problems come back as a readable message, not a thrown error (those are
// hidden in production). Callers navigate away themselves after a delete.
export async function deletePurchaseRequisition(id: string): Promise<ActionResult> {
  const { orgId } = await requireAccess("purchase-requisition:delete");
  const pr = await loadPr(orgId, id);
  if (!pr) return { ok: false, error: "Purchase requisition not found" };
  const blocked = (await prBlockers(orgId, id, pr)).delete;
  if (blocked) return { ok: false, error: blocked };
  await db.delete(purchaseRequisition).where(eq(purchaseRequisition.id, id));
  // No revalidatePath here: a revalidating action makes the router re-render
  // the page it was called from — this deleted document's own page — which
  // then 404s and strands the user. The caller refreshes or navigates instead
  // (navigateBackAfterDelete refreshes the page it lands on).
  return { ok: true };
}

// Approved → back to draft for changes, while no live PO has been raised
// from it. Same approver permission and self-action rule as approving.
export async function recallPurchaseRequisition(id: string, reason: string): Promise<ActionResult> {
  const { orgId, userId } = await requireAccess("purchase-requisition:approve");
  if (!reason?.trim()) return { ok: false, error: "Say why it is being recalled" };
  const pr = await loadPr(orgId, id);
  if (!pr) return { ok: false, error: "Purchase requisition not found" };
  const blocked = (await prBlockers(orgId, id, pr)).recall;
  if (blocked) return { ok: false, error: blocked };
  try {
    await assertSelfActionAllowed(orgId, "purchase-requisition:approve", pr.requestedBy, userId, "recall");
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "You can't recall this requisition" };
  }
  await recordRecall("pr", id, userId, reason); // the version as it was, and why (a new revision)
  // the draft supplier POs were made from it as it was: discarded (a new one is made after it's approved again)
  await discardDraftPosOfPr(orgId, id);
  await db.update(purchaseRequisition).set({ status: "draft", approvedBy: null, approvedAt: null }).where(eq(purchaseRequisition.id, id));
  revalidatePath(`/dashboard/procurement/requisition/${id}`);
  revalidatePath("/dashboard/procurement/requisition");
  revalidatePath("/dashboard/procurement/purchase-order");
  return { ok: true };
}

export async function submitPurchaseRequisition(id: string): Promise<void> {
  const { orgId, userId } = await requireAccess("purchase-requisition:create");
  const [existing] = await db
    .select()
    .from(purchaseRequisition)
    .where(and(eq(purchaseRequisition.id, id), eq(purchaseRequisition.organizationId, orgId)));
  if (!existing) throw new Error("Purchase requisition not found");
  if (existing.status !== "draft") throw new Error("Only draft requisitions can be submitted");
  // the company doesn't need PRs approved (Approvals page): submitting approves it, as the submitter
  if (!(await isApprovalRequired(orgId, "purchase-requisition:approve"))) {
    const prNo = isDraftRef(existing.prNo) ? await generatePrNo(orgId) : existing.prNo;
    await db.update(purchaseRequisition).set({ status: "approved", approvedBy: userId, approvedAt: new Date(), prNo }).where(eq(purchaseRequisition.id, id));
    await completeRecall("pr", id); // approved again after a recall: what changed
    revalidatePath(`/dashboard/procurement/requisition/${id}`);
    revalidatePath("/dashboard/procurement/requisition");
    revalidatePath("/dashboard/procurement/purchase-order"); // the PRs ready for a supplier PO
    return;
  }
  await db.update(purchaseRequisition).set({ status: "submitted" }).where(eq(purchaseRequisition.id, id));
  await notifyUsersWithPermission(orgId, "purchase-requisition:approve", {
    type: "purchase-requisition:submitted",
    title: `Purchase Requisition Pending Approval`,
    body: `Requisition ${existing.prNo} needs review`,
    link: `/dashboard/procurement/requisition/${id}`,
  });
  revalidatePath(`/dashboard/procurement/requisition/${id}`);
  revalidatePath("/dashboard/procurement/requisition");
}

export async function approvePurchaseRequisition(id: string): Promise<void> {
  const { orgId, userId } = await requireAccess("purchase-requisition:approve");
  const [existing] = await db
    .select()
    .from(purchaseRequisition)
    .where(and(eq(purchaseRequisition.id, id), eq(purchaseRequisition.organizationId, orgId)));
  if (!existing) throw new Error("Purchase requisition not found");
  if (existing.status !== "submitted") throw new Error("Only submitted requisitions can be approved");
  await assertSelfActionAllowed(orgId, "purchase-requisition:approve", existing.requestedBy, userId, "approve");
  // a PR gets its running number when it is approved (lib/draft-ref.ts)
  const prNo = isDraftRef(existing.prNo) ? await generatePrNo(orgId) : existing.prNo;
  await db.update(purchaseRequisition).set({ status: "approved", approvedBy: userId, approvedAt: new Date(), prNo }).where(eq(purchaseRequisition.id, id));
  await completeRecall("pr", id); // approved again after a recall: what changed
  revalidatePath(`/dashboard/procurement/requisition/${id}`);
  revalidatePath("/dashboard/procurement/requisition");
}

export async function rejectPurchaseRequisition(id: string): Promise<void> {
  const { orgId, userId } = await requireAccess("purchase-requisition:approve");
  const [existing] = await db
    .select()
    .from(purchaseRequisition)
    .where(and(eq(purchaseRequisition.id, id), eq(purchaseRequisition.organizationId, orgId)));
  if (!existing) throw new Error("Purchase requisition not found");
  if (existing.status !== "submitted") throw new Error("Only submitted requisitions can be rejected");
  await assertSelfActionAllowed(orgId, "purchase-requisition:approve", existing.requestedBy, userId, "reject");
  await db.update(purchaseRequisition).set({ status: "draft" }).where(eq(purchaseRequisition.id, id));
  revalidatePath(`/dashboard/procurement/requisition/${id}`);
  revalidatePath("/dashboard/procurement/requisition");
}

// Blocked while any live PO was raised from it — including a partly ordered
// one, which used to be cancellable underneath a live PO.
export async function cancelPurchaseRequisition(id: string): Promise<ActionResult> {
  const { orgId } = await requireAccess("purchase-requisition:update");
  const pr = await loadPr(orgId, id);
  if (!pr) return { ok: false, error: "Purchase requisition not found" };
  const blocked = (await prBlockers(orgId, id, pr)).cancel;
  if (blocked) return { ok: false, error: blocked };
  await discardDraftPosOfPr(orgId, id); // its draft supplier POs go too
  await db.update(purchaseRequisition).set({ status: "cancelled" }).where(eq(purchaseRequisition.id, id));
  revalidatePath("/dashboard/procurement/purchase-order");
  revalidatePath(`/dashboard/procurement/requisition/${id}`);
  revalidatePath("/dashboard/procurement/requisition");
  return { ok: true };
}

// ── Helpers for create form ────────────────────────────────────────────────

// One entry per supplier name: the same sister company is stored once per company (each has its own record), so a plain
// search would list it twice. The active company's own record is the one kept; the company itself is never offered.
export async function searchSuppliersForPr(query: string) {
  if (!query.trim()) return [];
  const { orgId } = await requireAccess("purchase-requisition:read");
  const orgIds = await getOwnerOrgIds(orgId);
  const orgFilter = orgIds.length === 1 ? eq(supplier.organizationId, orgIds[0]) : inArray(supplier.organizationId, orgIds);
  const rows = await db
    .select({ id: supplier.id, name: supplier.name, organizationId: supplier.organizationId, linked: supplier.linkedOrganizationId })
    .from(supplier)
    .where(and(orgFilter, ilike(supplier.name, `%${query}%`)))
    .orderBy(asc(supplier.name))
    .limit(60);
  const byName = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (r.linked === orgId) continue; // the company itself
    const key = r.name.trim().toLowerCase();
    const cur = byName.get(key);
    if (!cur || (r.organizationId === orgId && cur.organizationId !== orgId)) byName.set(key, r);
  }
  return [...byName.values()].slice(0, 20).map(({ id, name }) => ({ id, name }));
}

export type CpoLineItem = {
  rowNo: number;
  productCode: string;
  description: string;
  qty: string;
  uom: string;
  unitPrice: string;
  discountPct: string;
  totalPrice: string;
  lineType: string;
};

export async function getCposForSo(soId: string): Promise<{
  id: string;
  customerPoNo: string;
  amount: string;
  currency: string;
  items: CpoLineItem[] | null;
}[]> {
  const { orgId } = await requireAccess("purchase-requisition:read");
  return db
    .select({
      id: customerPurchaseOrder.id,
      customerPoNo: customerPurchaseOrder.customerPoNo,
      amount: customerPurchaseOrder.amount,
      currency: customerPurchaseOrder.currency,
      items: customerPurchaseOrder.items,
    })
    .from(customerPurchaseOrder)
    .where(and(eq(customerPurchaseOrder.salesOrderId, soId), eq(customerPurchaseOrder.organizationId, orgId)))
    .orderBy(asc(customerPurchaseOrder.createdAt));
}

/**
 * Where a PR's estimated costs come from, for its page: per product code, what was last paid for it
 * (lib/procurement/last-price.ts — the newest issued supplier PO of any of the owner's companies, else
 * the catalog cost). The page compares it with each line's estimate (the same: filled in from it).
 */
export async function getPrPriceSources(prId: string): Promise<Record<string, { unitPrice: string; currency: string; label: string }>> {
  const { orgId, userId } = await requireAccess("purchase-requisition:read");
  if (!(await canViewCost(userId, orgId))) return {};
  const items = await db
    .select({ code: purchaseRequisitionItem.productCode })
    .from(purchaseRequisitionItem)
    .innerJoin(purchaseRequisition, eq(purchaseRequisition.id, purchaseRequisitionItem.purchaseRequisitionId))
    .where(and(eq(purchaseRequisition.id, prId), eq(purchaseRequisition.organizationId, orgId)));
  const prices = await lastPurchasePrices(await getOwnerOrgIds(orgId), items.map((i) => i.code));
  return Object.fromEntries([...prices].map(([code, p]) => [code, {
    unitPrice: p.unitPrice,
    currency: p.currency,
    label: p.source === "catalog" ? "catalog cost" : [p.poNo, p.supplierName, p.date].filter(Boolean).join(" · "),
  }]));
}

export async function getSoItemsForPr(soId: string) {
  const { orgId, userId } = await requireAccess("purchase-requisition:read");
  await assertViewCost(userId, orgId);
  const [so] = await db
    .select({ id: salesOrder.id, soNo: salesOrder.soNo, customerPoLinks: salesOrder.customerPoLinks })
    .from(salesOrder)
    .where(and(eq(salesOrder.id, soId), eq(salesOrder.organizationId, orgId)));
  if (!so) return null;

  // Collect CPO IDs from the SO's customerPoLinks JSON (authoritative source)
  type CpoLink = { customerPoId: string; customerPoNo: string };
  const linkedCpoIds = [
    ...new Set(
      ((so.customerPoLinks as CpoLink[] | null) ?? []).map((l) => l.customerPoId).filter(Boolean),
    ),
  ];

  const [items, cpos] = await Promise.all([
    db
      .select({
        id: salesOrderItem.id,
        productId: salesOrderItem.productId,
        productCode: salesOrderItem.productCode,
        description: salesOrderItem.description,
        qty: salesOrderItem.qty,
        uom: salesOrderItem.uom,
        sourceCustomerPoId: salesOrderItem.sourceCustomerPoId,
        sourceCustomerPoNo: salesOrderItem.sourceCustomerPoNo,
      customerName: salesOrderItem.customerName,
      customerOrganization: salesOrderItem.customerOrganization,
        isAdditional: salesOrderItem.isAdditional,
        editedBy: salesOrderItem.editedBy,
        prExcluded: salesOrderItem.prExcluded,
        setGroupId: salesOrderItem.setGroupId,
        setGroupLabel: salesOrderItem.setGroupLabel,
        setQty: salesOrderItem.setQty,
      })
      .from(salesOrderItem)
      .where(eq(salesOrderItem.salesOrderId, soId))
      .orderBy(asc(salesOrderItem.rowNo)),

    linkedCpoIds.length > 0
      ? db
          .select({
            id: customerPurchaseOrder.id,
            customerPoNo: customerPurchaseOrder.customerPoNo,
            customerSnapshot: customerPurchaseOrder.customerSnapshot,
            items: customerPurchaseOrder.items,
          })
          .from(customerPurchaseOrder)
          .where(and(
            eq(customerPurchaseOrder.organizationId, orgId),
            inArray(customerPurchaseOrder.id, linkedCpoIds),
          ))
      : Promise.resolve([]),
  ]);

  // Build direct CPO lookup by ID (primary) and fuzzy match (fallback for legacy items)
  const cpoMap = new Map(cpos.map((c) => [c.id, c]));

  function resolveCpo(sourceCustomerPoId: string | null, productCode: string | null, description: string | null) {
    // Prefer direct link from SO item
    if (sourceCustomerPoId) {
      const cpo = cpoMap.get(sourceCustomerPoId);
      if (cpo) {
        const snap = cpo.customerSnapshot as { title?: string; name?: string; organizationName?: string } | null;
        const name = [snap?.title, snap?.name].filter(Boolean).join(" ") || null;
        return { cpoId: cpo.id, cpoNo: cpo.customerPoNo, customerName: name, customerOrganization: snap?.organizationName ?? null };
      }
    }
    // Fallback: fuzzy match via CPO items array
    for (const cpo of cpos) {
      const hit = (cpo.items ?? []).some((ci: any) =>
        (productCode && ci.productCode && ci.productCode === productCode) ||
        (description && ci.description && ci.description === description)
      );
      if (hit) {
        const snap = cpo.customerSnapshot as { title?: string; name?: string; organizationName?: string } | null;
        const name = [snap?.title, snap?.name].filter(Boolean).join(" ") || null;
        return { cpoId: cpo.id, cpoNo: cpo.customerPoNo, customerName: name, customerOrganization: snap?.organizationName ?? null };
      }
    }
    return null;
  }

  // Each line's estimated cost: what we last paid for it (lib/procurement/last-price.ts: the newest
  // issued supplier PO of any of the owner's companies, else the catalog cost), in that price's currency
  const prices = await lastPurchasePrices(await getOwnerOrgIds(orgId), items.map((i) => i.productCode));

  // What the SO's active PRs already ask for (per product): only the rest is offered,
  // so a quantity raised by an amendment can still be requested
  const live = items.filter((i) => !i.prExcluded && (i.description || i.productCode));
  const remaining = remainingPerLine(live, (await prCoveredQty(orgId, [soId])).get(soId));
  const filteredItems = live
    .filter((i) => (remaining.get(i.id) ?? 0) > 1e-9)
    // what is still to request, as a total (a line partly covered: the rest)
    .map((i) => ({ ...i, _total: remaining.get(i.id)! }));

  return {
    soNo: so.soNo,
    items: filteredItems.map((i, idx) => {
      const cpoMatch = resolveCpo(i.sourceCustomerPoId ?? null, i.productCode, i.description);
      return {
        soItemId:             i.id,
        rowNo: idx + 1,
        productId: i.productId ?? undefined,
        productCode: i.productCode ?? "",
        description: i.description ?? "",
        // the total to buy: SO and PR lines are totals (lib/sales-order/set-qty.ts)
        qty: Number.isInteger(i._total) ? String(i._total) : String(Number(i._total.toFixed(4))),
        uom: i.uom ?? "",
        estimatedUnitCost: (i.productCode && prices.get(i.productCode)?.unitPrice) || "0",
        currency:          (i.productCode && prices.get(i.productCode)?.currency) || "MYR",
        // where the estimate came from, e.g. "PO/065-26 · Minaro Surgical · 2026-03-02"
        priceSource:       (() => { const p = i.productCode ? prices.get(i.productCode) : undefined; return !p ? null : p.source === "catalog" ? "catalog cost" : [p.poNo, p.supplierName, p.date].filter(Boolean).join(" · "); })(),
        cpoId:                cpoMatch?.cpoId                 ?? null,
        cpoNo:                cpoMatch?.cpoNo ?? i.sourceCustomerPoNo ?? null,
        // the customer saved on the sales order line (a CPO can combine several contacts); else the CPO's own customer
        customerName:         i.customerName         ?? cpoMatch?.customerName          ?? null,
        customerOrganization: i.customerOrganization ?? cpoMatch?.customerOrganization  ?? null,
        isAdditional:         i.isAdditional ?? false,
        editedBy:             i.editedBy ?? null,
        setGroupId:           i.setGroupId ?? null,
        setGroupLabel:        i.setGroupLabel ?? null,
        setQty:               i.setGroupId ? String(soLineSets(i)) : null, // the SO's sets, shown only ("2 sets")
      };
    }),
  };
}

export async function searchConfirmedSosForPr(query: string) {
  const { orgId } = await requireAccess("purchase-requisition:read");
  return db
    .select({ id: salesOrder.id, soNo: salesOrder.soNo })
    .from(salesOrder)
    .where(and(
      eq(salesOrder.organizationId, orgId),
      inArray(salesOrder.status, ["confirmed", "fulfilled"]),
      or(ilike(salesOrder.soNo, `%${query}%`)),
    ))
    .orderBy(desc(salesOrder.createdAt))
    .limit(20);
}

export async function getOrgDeliveryAddresses(): Promise<{
  companyAddress: string | null;
  warehouseAddresses: { label: string; address: string }[];
}> {
  const { orgId } = await requireAccess("purchase-requisition:read");
  const [profile] = await db
    .select({ companyAddress: organizationProfile.companyAddress, warehouseAddresses: organizationProfile.warehouseAddresses })
    .from(organizationProfile)
    .where(eq(organizationProfile.organizationId, orgId));
  return {
    companyAddress: profile?.companyAddress ?? null,
    warehouseAddresses: (profile?.warehouseAddresses as { label: string; address: string }[] | null) ?? [],
  };
}

export async function getSoDeliveryInfo(soId: string): Promise<{
  deliveryAddress: string | null;
  customerOrganizationAddress: string | null;
} | null> {
  const { orgId } = await requireAccess("purchase-requisition:read");
  const [so] = await db
    .select({ deliveryAddress: salesOrder.deliveryAddress, customerSnapshot: salesOrder.customerSnapshot })
    .from(salesOrder)
    .where(and(eq(salesOrder.id, soId), eq(salesOrder.organizationId, orgId)));
  if (!so) return null;
  const snap = so.customerSnapshot as { organizationAddress?: string } | null;
  return {
    deliveryAddress: so.deliveryAddress ?? null,
    customerOrganizationAddress: snap?.organizationAddress ?? null,
  };
}

export async function getOpenSosForPr() {
  const { orgId } = await requireAccess("purchase-requisition:read");
  return db
    .select({ id: salesOrder.id, soNo: salesOrder.soNo })
    .from(salesOrder)
    .where(and(
      eq(salesOrder.organizationId, orgId),
      inArray(salesOrder.status, ["confirmed", "fulfilled"]),
    ))
    .orderBy(desc(salesOrder.createdAt))
    .limit(30);
}

export type PendingSoForPrRow = {
  id: string;
  soNo: string;
  customers: { name: string; organizationName: string | null }[];
  customerPoNos: string[];
  grandTotal: string;
  createdAt: Date;
};

export async function getPendingSosForPr(): Promise<PendingSoForPrRow[]> {
  const { orgId } = await requireAccess("purchase-requisition:read");

  // Fetch all confirmed SOs
  const rows = await db
    .select({
      id: salesOrder.id,
      soNo: salesOrder.soNo,
      customerPoId: salesOrder.customerPoId,
      customerPoNo: salesOrder.customerPoNo,
      customerPoLinks: salesOrder.customerPoLinks,
      grandTotal: salesOrder.grandTotal,
      createdAt: salesOrder.createdAt,
    })
    .from(salesOrder)
    .where(and(
      eq(salesOrder.organizationId, orgId),
      eq(salesOrder.status, "confirmed"),
      or(isNull(salesOrder.stockReservationStatus), ne(salesOrder.stockReservationStatus, "reserved")),
    ))
    .orderBy(desc(salesOrder.createdAt));

  if (rows.length === 0) return [];

  const soIds = rows.map((r) => r.id);

  // Keep only SOs that still have something to request: a line its active PRs don't fully ask for
  // (per product — an amendment can raise a quantity already on a PR)
  const covered = await prCoveredQty(orgId, soIds);
  const soItemRows = await db
    .select({ id: salesOrderItem.id, salesOrderId: salesOrderItem.salesOrderId, productCode: salesOrderItem.productCode, qty: salesOrderItem.qty, setGroupId: salesOrderItem.setGroupId, setQty: salesOrderItem.setQty })
    .from(salesOrderItem)
    .where(and(
      inArray(salesOrderItem.salesOrderId, soIds),
      ne(salesOrderItem.prExcluded, true),
    ));
  const pendingRows = rows.filter((r) => {
    const lines = soItemRows.filter((i) => i.salesOrderId === r.id && i.productCode);
    if (lines.length === 0) return true;
    const left = remainingPerLine(lines, covered.get(r.id));
    return lines.some((l) => (left.get(l.id) ?? 0) > 1e-9);
  });

  if (pendingRows.length === 0) return [];

  // Collect all CPO IDs referenced by these SOs, then fetch their customer snapshots in one query
  type CpoLink = { customerPoId: string; customerPoNo: string };
  const allCpoIds = [
    ...new Set(
      pendingRows.flatMap((r) => {
        const links = (r.customerPoLinks as CpoLink[] | null) ?? [];
        return links.length > 0
          ? links.map((l) => l.customerPoId)
          : r.customerPoId ? [r.customerPoId] : [];
      }),
    ),
  ];

  const cpoSnapshotMap = new Map<string, { name?: string; organizationName?: string }>();
  if (allCpoIds.length > 0) {
    const cpos = await db
      .select({ id: customerPurchaseOrder.id, customerSnapshot: customerPurchaseOrder.customerSnapshot })
      .from(customerPurchaseOrder)
      .where(inArray(customerPurchaseOrder.id, allCpoIds));
    for (const cpo of cpos) {
      if (cpo.customerSnapshot) cpoSnapshotMap.set(cpo.id, cpo.customerSnapshot as { name?: string; organizationName?: string });
    }
  }

  return pendingRows.map((r) => {
    const links = (r.customerPoLinks as CpoLink[] | null) ?? [];
    const cpoIds = links.length > 0
      ? links.map((l) => l.customerPoId)
      : r.customerPoId ? [r.customerPoId] : [];

    const customerPoNos = links.length > 0
      ? [...new Set(links.map((l) => l.customerPoNo).filter(Boolean))]
      : r.customerPoNo ? [r.customerPoNo] : [];

    // Build deduped customers from CPO snapshots
    const seen = new Set<string>();
    const customers: { name: string; organizationName: string | null }[] = [];
    for (const cpoId of cpoIds) {
      const s = cpoSnapshotMap.get(cpoId);
      const name = s?.name?.trim();
      if (!name) continue;
      const orgName = s?.organizationName?.trim() || null;
      const key = `${name}||${orgName ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      customers.push({ name, organizationName: orgName });
    }

    return {
      id: r.id,
      soNo: r.soNo,
      customers,
      customerPoNos,
      grandTotal: r.grandTotal,
      createdAt: r.createdAt,
    };
  });
}

// ── Replenishment trigger ──────────────────────────────────────────────────
// Called automatically after SO approval. Creates a draft replenishment PR
// for any product whose available stock falls at or below its reorder point,
// provided no pending replenishment PR already covers that product.

export async function checkAndTriggerReplenishment(
  orgId: string,
  userId: string,
  productIds: string[],
): Promise<void> {
  const session = await getCachedSession();
  if (!session) throw new Error("Unauthorized");
  if (session.session.activeOrganizationId !== orgId) throw new Error("Unauthorized");

  const unique = [...new Set(productIds.filter(Boolean))];
  if (unique.length === 0) return;

  const levels = await db
    .select()
    .from(stockLevel)
    .where(
      and(
        eq(stockLevel.organizationId, orgId),
        eq(stockLevel.warehouseLabel, "Default"),
        inArray(stockLevel.productId, unique),
      ),
    );

  const triggered = levels.filter((lvl) => {
    if (!lvl.reorderPoint) return false;
    const available = parseFloat(lvl.quantity ?? "0") - parseFloat(lvl.reservedQty ?? "0");
    return available <= parseFloat(lvl.reorderPoint);
  });

  if (triggered.length === 0) return;

  const triggeredIds = triggered.map((l) => l.productId);

  // Check for already-pending replenishment PRs for these products
  const existing = await db
    .select({ productId: purchaseRequisitionItem.productId })
    .from(purchaseRequisitionItem)
    .innerJoin(purchaseRequisition, eq(purchaseRequisitionItem.purchaseRequisitionId, purchaseRequisition.id))
    .where(
      and(
        eq(purchaseRequisition.organizationId, orgId),
        eq(purchaseRequisition.prType, "replenishment"),
        inArray(purchaseRequisition.status, ["draft", "submitted", "approved"]),
        inArray(purchaseRequisitionItem.productId, triggeredIds),
      ),
    );

  const alreadyPending = new Set(existing.map((e) => e.productId).filter(Boolean));

  const toCreate = triggered.filter((lvl) => !alreadyPending.has(lvl.productId));
  if (toCreate.length === 0) return;

  // Fetch product details for all products to create PRs for
  const prods = await db
    .select({ id: product.id, productCode: product.productCode, description: product.description, uom: product.uom, costUnitPrice: product.costUnitPrice, costPriceCurrency: product.costPriceCurrency })
    .from(product)
    .where(inArray(product.id, toCreate.map((l) => l.productId)));

  const prodMap = new Map(prods.map((p) => [p.id, p]));

  for (const lvl of toCreate) {
    const prod = prodMap.get(lvl.productId);
    const available = parseFloat(lvl.quantity ?? "0") - parseFloat(lvl.reservedQty ?? "0");
    const reorderQty = lvl.maxStock
      ? Math.max(1, parseFloat(lvl.maxStock) - available)
      : parseFloat(lvl.reorderPoint!);

    const prNo = newDraftRef(); // numbered on approval
    const [row] = await db.insert(purchaseRequisition).values({
      id: nanoid(),
      organizationId: orgId,
      prNo,
      status: "draft",
      prType: "replenishment",
      notes: `Auto-generated: stock fell to or below reorder point (${lvl.reorderPoint} ${prod?.uom ?? "units"})`,
      requestedBy: userId,
    }).returning();

    await db.insert(purchaseRequisitionItem).values({
      id: nanoid(),
      purchaseRequisitionId: row.id,
      rowNo: 1,
      productId: lvl.productId,
      productCode: prod?.productCode ?? null,
      description: prod?.description ?? null,
      qty: String(Math.ceil(reorderQty)),
      uom: prod?.uom ?? null,
      estimatedUnitCost: prod?.costUnitPrice ?? "0",
      currency: prod?.costPriceCurrency ?? "MYR",
      totalEstimatedCost: (Math.ceil(reorderQty) * parseFloat(prod?.costUnitPrice ?? "0")).toFixed(2),
      isAdditional: false,
    });
  }

  revalidatePath("/dashboard/procurement/requisition");
}
