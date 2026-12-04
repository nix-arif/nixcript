// Recalling a confirmed sales order, supplier PO or purchase requisition to correct it makes a new revision (Rev N, in the
// same series as amendments — see lib/amendment/customer-po.ts): the version as it was is kept when it is recalled, with
// the reason; what changed is worked out when it is approved again. Until then the revision is "recalled".

import { and, asc, desc, eq, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/db";
import { customerPurchaseOrder, documentAmendment, purchaseOrder, purchaseOrderItem, purchaseRequisition, purchaseRequisitionItem, salesOrder, salesOrderItem } from "@/db/schema";
import type { DocSnapshot } from "@/lib/amendment/customer-po";

type RecallDoc = "so" | "po" | "pr" | "cpo";
type Row = Record<string, unknown>;

const num = (v: unknown) => parseFloat(String(v ?? "")) || 0;
const money = (n: number) => `RM ${n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plain = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

// A requisition's lines carry estimated costs: shown under the same names as the other documents' prices
const prLine = (i: Row): Row => ({ ...i, unitPrice: i.estimatedUnitCost, totalPrice: i.totalEstimatedCost });

/** The live document as a snapshot: its header and its lines. */
export async function liveSnapshot(docType: RecallDoc, docId: string): Promise<{ orgId: string; docNo: string | null; snap: DocSnapshot } | null> {
  if (docType === "cpo") {
    const [d] = await db.select().from(customerPurchaseOrder).where(eq(customerPurchaseOrder.id, docId));
    if (!d) return null;
    const { items, ...doc } = d;
    return { orgId: d.organizationId, docNo: d.customerPoNo, snap: plain({ doc, items: items ?? [] }) };
  }
  if (docType === "so") {
    const [d] = await db.select().from(salesOrder).where(eq(salesOrder.id, docId));
    if (!d) return null;
    const items = await db.select().from(salesOrderItem).where(eq(salesOrderItem.salesOrderId, docId)).orderBy(asc(salesOrderItem.rowNo));
    return { orgId: d.organizationId, docNo: d.soNo, snap: plain({ doc: d, items }) };
  }
  if (docType === "po") {
    const [d] = await db.select().from(purchaseOrder).where(eq(purchaseOrder.id, docId));
    if (!d) return null;
    const items = await db.select().from(purchaseOrderItem).where(eq(purchaseOrderItem.purchaseOrderId, docId)).orderBy(asc(purchaseOrderItem.rowNo));
    return { orgId: d.organizationId, docNo: d.poNo, snap: plain({ doc: d, items }) };
  }
  const [d] = await db.select().from(purchaseRequisition).where(eq(purchaseRequisition.id, docId));
  if (!d) return null;
  const items = await db.select().from(purchaseRequisitionItem).where(eq(purchaseRequisitionItem.purchaseRequisitionId, docId)).orderBy(asc(purchaseRequisitionItem.rowNo));
  return { orgId: d.organizationId, docNo: d.prNo, snap: plain({ doc: d, items: items.map((i) => prLine(i as unknown as Row)) }) };
}

const lineKey = (l: Row) => String(l.productCode ?? "").trim().toLowerCase() || `d:${String(l.description ?? "").trim().toLowerCase()}`;

/** What changed between two versions of a document, in words. */
export function describeChanges(before: DocSnapshot, after: DocSnapshot, docType: RecallDoc): string[] {
  const out: string[] = [];
  const key = docType === "cpo" ? "amount" : "grandTotal";
  const b = before.items, a = after.items;
  const used = new Set<number>();
  for (const l of b) {
    const j = a.findIndex((x, k) => !used.has(k) && lineKey(x) === lineKey(l));
    const label = String(l.productCode ?? l.description ?? "line");
    if (j < 0) { out.push(`${label}: removed`); continue; }
    used.add(j);
    const n = a[j];
    if (num(l.qty) !== num(n.qty)) out.push(`${label}: quantity ${num(l.qty)} → ${num(n.qty)}`);
    if (num(l.unitPrice) !== num(n.unitPrice)) out.push(`${label}: price ${money(num(l.unitPrice))} → ${money(num(n.unitPrice))}`);
  }
  a.forEach((n, k) => { if (!used.has(k)) out.push(`${String(n.productCode ?? n.description ?? "line")}: added`); });
  if (docType === "pr") {
    const sum = (rows: Row[]) => rows.reduce((s, r) => s + num(r.totalPrice), 0);
    if (Math.abs(sum(b) - sum(a)) > 0.005) out.push(`Estimated total ${money(sum(b))} → ${money(sum(a))}`);
  } else if (Math.abs(num(before.doc[key]) - num(after.doc[key])) > 0.005) {
    out.push(`Total ${money(num(before.doc[key]))} → ${money(num(after.doc[key]))}`);
  }
  if (String(before.doc.notes ?? "") !== String(after.doc.notes ?? "")) out.push("Notes changed");
  return out;
}

/** Called as the document is recalled (before its status changes): keeps the version as it is, and why it is being recalled. */
export async function recordRecall(docType: RecallDoc, docId: string, userId: string, reason: string): Promise<void> {
  const live = await liveSnapshot(docType, docId);
  if (!live) return;
  const [r] = await db.select({ n: sql<number>`coalesce(max(${documentAmendment.revision}), 0)::int` }).from(documentAmendment)
    .where(and(eq(documentAmendment.docType, docType), eq(documentAmendment.docId, docId)));
  await db.insert(documentAmendment).values({
    id: nanoid(), organizationId: live.orgId, docType, docId, docNo: live.docNo,
    revision: (r?.n ?? 0) + 1, reason: reason.trim(), sourceAmendmentId: null,
    changes: { summary: [], before: live.snap, kind: "recall", pending: true },
    createdBy: userId,
  });
}

/** Called when the document is approved again: works out what changed since the recalled version. A no-op when it wasn't recalled. */
export async function completeRecall(docType: RecallDoc, docId: string): Promise<void> {
  try {
    const [row] = await db.select().from(documentAmendment)
      .where(and(eq(documentAmendment.docType, docType), eq(documentAmendment.docId, docId), sql`(${documentAmendment.changes}->>'pending') = 'true'`))
      .orderBy(desc(documentAmendment.revision)).limit(1);
    if (!row?.changes.before) return;
    const live = await liveSnapshot(docType, docId);
    if (!live) return;
    const summary = describeChanges(row.changes.before, live.snap, docType);
    await db.update(documentAmendment).set({ changes: { ...row.changes, summary: summary.length ? summary : ["No changes to the lines or totals"], pending: false } }).where(eq(documentAmendment.id, row.id));
  } catch (e) {
    console.error("completeRecall failed", e); // never blocks an approval
  }
}

/** The document's recall that is waiting for its new version (null: it isn't recalled). */
export async function pendingRecall(docType: RecallDoc, docId: string): Promise<{ id: string; revision: number; reason: string } | null> {
  try {
    const [row] = await db.select({ id: documentAmendment.id, revision: documentAmendment.revision, reason: documentAmendment.reason }).from(documentAmendment)
      .where(and(eq(documentAmendment.docType, docType), eq(documentAmendment.docId, docId), sql`(${documentAmendment.changes}->>'pending') = 'true'`))
      .orderBy(desc(documentAmendment.revision)).limit(1);
    return row ?? null;
  } catch {
    return null;
  }
}
