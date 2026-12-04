// A requisition's miscellaneous expenses that are tagged to a product follow that product onto the supplier PO that
// orders it — read live from the requisition, never copied, so editing the requisition's expense changes the PO's
// profit too. When several POs of one requisition carry the same product, the first issued one takes the expense
// (the earliest created among issued POs; else among drafts), so it is never counted twice. Server-only.

import { and, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { purchaseOrder, purchaseOrderItem, purchaseRequisition } from "@/db/schema";
import type { Expense } from "@/lib/procurement/profit";
import { sponsorshipExpensesForPos } from "@/lib/sponsorship/for-so";

const norm = (c: string | null | undefined) => (c ?? "").trim().toLowerCase();

/** The product-tagged expenses of a requisition, as stored. */
export const taggedExpenses = (misc: unknown): (Expense & { productCode: string })[] =>
  (Array.isArray(misc) ? (misc as Expense[]) : []).filter((e): e is Expense & { productCode: string } => !!e.productCode?.trim());

/** { poId: the expenses it takes from its requisition } for the given POs (those without a requisition get none). */
export async function inheritedExpensesForPos(pos: { id: string; purchaseRequisitionId: string | null; salesOrderId?: string | null; miscExpenses?: unknown }[]): Promise<Map<string, Expense[]>> {
  const out = new Map<string, Expense[]>();
  // the sponsorships made for the order the PO is for (read from them; see lib/sponsorship/for-so.ts)
  const sponsored = await sponsorshipExpensesForPos(pos.map((p) => ({ id: p.id, salesOrderId: p.salesOrderId ?? null })));
  for (const p of pos) { const e = sponsored.get(p.id); if (e?.length) out.set(p.id, [...e]); }
  const prIds = [...new Set(pos.map((p) => p.purchaseRequisitionId).filter((v): v is string => !!v))];
  if (prIds.length === 0) return out;

  const prs = await db.select({ id: purchaseRequisition.id, misc: purchaseRequisition.miscExpenses }).from(purchaseRequisition).where(inArray(purchaseRequisition.id, prIds));
  const tagged = new Map(prs.map((r) => [r.id, taggedExpenses(r.misc)]).filter(([, t]) => (t as unknown[]).length > 0) as [string, (Expense & { productCode: string })[]][]);
  if (tagged.size === 0) return out;

  const livePos = await db.select({ id: purchaseOrder.id, prId: purchaseOrder.purchaseRequisitionId, status: purchaseOrder.status, createdAt: purchaseOrder.createdAt })
    .from(purchaseOrder).where(and(inArray(purchaseOrder.purchaseRequisitionId, [...tagged.keys()]), ne(purchaseOrder.status, "cancelled")));
  const items = livePos.length
    ? await db.select({ poId: purchaseOrderItem.purchaseOrderId, code: purchaseOrderItem.productCode }).from(purchaseOrderItem).where(inArray(purchaseOrderItem.purchaseOrderId, livePos.map((p) => p.id)))
    : [];
  const codesOf = new Map<string, Set<string>>();
  for (const i of items) { const s = codesOf.get(i.poId) ?? new Set(); s.add(norm(i.code)); codesOf.set(i.poId, s); }

  for (const [prId, expenses] of tagged) {
    const mine = livePos.filter((p) => p.prId === prId);
    for (const e of expenses) {
      const has = mine.filter((p) => codesOf.get(p.id)?.has(norm(e.productCode)));
      const byDate = (a: typeof has[number], b: typeof has[number]) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
      const taker = [...has.filter((p) => p.status !== "draft")].sort(byDate)[0] ?? [...has].sort(byDate)[0];
      if (!taker) continue;
      // a PO saved while expenses were still copied onto it already holds this one: not counted twice
      const own = pos.find((p) => p.id === taker.id)?.miscExpenses;
      if (Array.isArray(own) && (own as Expense[]).some((o) => norm(o.productCode) === norm(e.productCode) && o.description === e.description && o.amount === e.amount)) continue;
      out.set(taker.id, [...(out.get(taker.id) ?? []), { ...e }]);
    }
  }
  return out;
}

/** The tagged expenses of a requisition no issued PO has taken yet: what a new PO for the product would inherit. */
export async function untakenTaggedExpenses(prId: string, misc: unknown): Promise<(Expense & { productCode: string })[]> {
  const tagged = taggedExpenses(misc);
  if (tagged.length === 0) return [];
  const issued = await db.select({ id: purchaseOrder.id }).from(purchaseOrder)
    .where(and(inArray(purchaseOrder.purchaseRequisitionId, [prId]), inArray(purchaseOrder.status, ["submitted", "confirmed", "fulfilled"])));
  const taken = new Set<string>();
  if (issued.length) {
    const rows = await db.select({ code: purchaseOrderItem.productCode }).from(purchaseOrderItem).where(inArray(purchaseOrderItem.purchaseOrderId, issued.map((p) => p.id)));
    rows.forEach((r) => taken.add(norm(r.code)));
  }
  return tagged.filter((e) => !taken.has(norm(e.productCode)));
}
