// A sponsorship made for a sales order (and optionally one product on it) costs that order: once it is approved, its
// best known amount counts in the profit of the order's requisition and supplier POs — read live from the sponsorship,
// never copied. The same sponsorship is taken by one requisition and one supplier PO (the first), so it is never
// counted twice. Server-only.

import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { purchaseOrder, purchaseOrderItem, purchaseRequisition, purchaseRequisitionItem, sponsorship } from "@/db/schema";
import type { Expense } from "@/lib/procurement/profit";

const norm = (c: string | null | undefined) => (c ?? "").trim().toLowerCase();
const num = (v: unknown) => parseFloat(String(v ?? "")) || 0;

type Row = typeof sponsorship.$inferSelect;

/** What a sponsorship costs, by its best known amount: the paid amount, else the approved one. null: it doesn't count (yet). */
export function sponsorshipCost(s: Pick<Row, "status" | "actualAmount" | "approvedAmount" | "totalRequested">): number | null {
  if (s.status !== "APPROVED" && s.status !== "CLOSED") return null;
  const v = s.actualAmount != null && s.actualAmount !== "" ? num(s.actualAmount) : s.approvedAmount != null && s.approvedAmount !== "" ? num(s.approvedAmount) : num(s.totalRequested);
  return v > 0 ? v : null;
}

const asExpense = (s: Row, cost: number): Expense => ({
  description: `${s.sponsorshipNo} · ${s.title || s.recipientName}`,
  amount: cost.toFixed(2),
  productCode: s.productCode,
  source: `sponsorship ${s.sponsorshipNo}`,
});

/** The sponsorships made for these sales orders that count (approved or closed), with what each costs. */
export async function countedSponsorships(soIds: string[]): Promise<{ row: Row; cost: number }[]> {
  if (soIds.length === 0) return [];
  const rows = await db.select().from(sponsorship).where(inArray(sponsorship.salesOrderId, soIds)).orderBy(asc(sponsorship.createdAt));
  return rows.flatMap((row) => { const cost = sponsorshipCost(row); return cost ? [{ row, cost }] : []; });
}

/** { poId: the sponsorship expenses it takes } for supplier POs of sales orders. */
export async function sponsorshipExpensesForPos(pos: { id: string; salesOrderId: string | null }[]): Promise<Map<string, Expense[]>> {
  const out = new Map<string, Expense[]>();
  const soIds = [...new Set(pos.map((p) => p.salesOrderId).filter((v): v is string => !!v))];
  const counted = await countedSponsorships(soIds);
  if (counted.length === 0) return out;
  const live = await db.select({ id: purchaseOrder.id, soId: purchaseOrder.salesOrderId, status: purchaseOrder.status, createdAt: purchaseOrder.createdAt }).from(purchaseOrder)
    .where(and(inArray(purchaseOrder.salesOrderId, soIds), ne(purchaseOrder.status, "cancelled")));
  const items = live.length ? await db.select({ poId: purchaseOrderItem.purchaseOrderId, code: purchaseOrderItem.productCode }).from(purchaseOrderItem).where(inArray(purchaseOrderItem.purchaseOrderId, live.map((p) => p.id))) : [];
  const codes = new Map<string, Set<string>>();
  for (const i of items) { const s = codes.get(i.poId) ?? new Set(); s.add(norm(i.code)); codes.set(i.poId, s); }
  const byDate = (a: (typeof live)[number], b: (typeof live)[number]) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
  for (const { row, cost } of counted) {
    const mine = live.filter((p) => p.soId === row.salesOrderId && (!row.productCode || codes.get(p.id)?.has(norm(row.productCode))));
    const taker = mine.filter((p) => p.status !== "draft").sort(byDate)[0] ?? [...mine].sort(byDate)[0];
    if (taker) out.set(taker.id, [...(out.get(taker.id) ?? []), asExpense(row, cost)]);
  }
  return out;
}

/** { prId: the sponsorship expenses it takes } for requisitions of sales orders. */
export async function sponsorshipExpensesForPrs(prs: { id: string; salesOrderId: string | null }[]): Promise<Map<string, Expense[]>> {
  const out = new Map<string, Expense[]>();
  const soIds = [...new Set(prs.map((p) => p.salesOrderId).filter((v): v is string => !!v))];
  const counted = await countedSponsorships(soIds);
  if (counted.length === 0) return out;
  const live = await db.select({ id: purchaseRequisition.id, soId: purchaseRequisition.salesOrderId, createdAt: purchaseRequisition.createdAt }).from(purchaseRequisition)
    .where(and(inArray(purchaseRequisition.salesOrderId, soIds), ne(purchaseRequisition.status, "cancelled")));
  const items = live.length ? await db.select({ prId: purchaseRequisitionItem.purchaseRequisitionId, code: purchaseRequisitionItem.productCode }).from(purchaseRequisitionItem).where(inArray(purchaseRequisitionItem.purchaseRequisitionId, live.map((p) => p.id))) : [];
  const codes = new Map<string, Set<string>>();
  for (const i of items) { const s = codes.get(i.prId) ?? new Set(); s.add(norm(i.code)); codes.set(i.prId, s); }
  for (const { row, cost } of counted) {
    const mine = live.filter((p) => p.soId === row.salesOrderId && (!row.productCode || codes.get(p.id)?.has(norm(row.productCode))))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    if (mine[0]) out.set(mine[0].id, [...(out.get(mine[0].id) ?? []), asExpense(row, cost)]);
  }
  return out;
}
