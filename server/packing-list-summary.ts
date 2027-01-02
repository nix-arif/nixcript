"use server";

import { db } from "@/db";
import { goodsReceipt, goodsReceiptItem, organization, packingList, packingListItem, purchaseOrder, purchaseOrderItem } from "@/db/schema";
import { getOwnerOrgIds } from "@/lib/org/owner-orgs";
import { getCachedSession } from "@/lib/auth/cached-session";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { permsAllowCost } from "@/lib/permissions/view-cost";
import { UserError, userMessage } from "@/lib/user-error";
import { and, asc, eq, gte, inArray, lte, ne } from "drizzle-orm";

// What came of each inspected packing list: how much was accepted, sent back as rejected, or kept for
// repair, read from its goods receipts (the record of the inspection). Anyone who can read purchase
// orders can open it; the money columns are removed here on the server unless the person may see
// supplier cost prices (the same permission as on supplier POs), so they never reach the browser.

export type Money = Record<string, number>; // currency → amount

export interface SummaryLine {
  id: string;
  poItemId: string | null; // the supplier PO line this came from
  poNo: string;
  productCode: string;
  description: string;
  uom: string;
  ordered: number;        // what the supplier PO asked for on this line
  packed: number;
  received: number;
  accepted: number;       // accepted on this packing list
  acceptedToDate: number; // accepted on every packing list so far, against the same PO line
  balance: number;        // ordered less accepted to date: still to come (negative = more than ordered)
  rejected: number;
  repaired: number;
  payable: number;        // accepted and payable: accepted, but never more than the SPO quantity in total
  overSpo: number;        // accepted beyond the SPO quantity: not payable
  netUnitPrice: number | null; // SPO unit price after the line discount; null when the viewer may not see prices
  short: number;          // packed but not received on this packing list
  shortClosed: "resolved" | "written_off" | null; // the PO line's shortfall was settled or given up on
  rejectedNotes: string | null;
  repairNotes: string | null;
  unitPrice: number | null; // null when the viewer may not see prices
  currency: string;
}

export interface SummaryRow {
  id: string;
  company: string;
  packingListNo: string;
  supplier: string;
  supplierId: string;
  date: string; // YYYY-MM-DD, when it was received
  ordered: number;        // SPO quantity of the PO lines on this packing list, each counted once
  balance: number;        // still to come on those PO lines
  packed: number;
  received: number;
  accepted: number;
  rejected: number;
  repaired: number;
  short: number;
  payable: number;
  overSpo: number;
  value: { accepted: Money; rejected: Money; repaired: Money; short: Money; payable: Money; overSpo: Money } | null; // null when the viewer may not see prices
  lines: SummaryLine[];
}

export interface PackingListSummary {
  rows: SummaryRow[];
  canViewAmounts: boolean;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const num = (v: string | null | undefined) => parseFloat(v ?? "") || 0;
const kl = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(d);
const add = (m: Money, cur: string, amount: number) => { if (amount) m[cur] = (m[cur] ?? 0) + amount; };

// scope "centralized" covers every company under the same owner (needs the centralized packing-list key)
export async function getPackingListSummary(from: string, to: string, scope: "own" | "centralized" = "own"): Promise<PackingListSummary | { error: string }> {
  try {
    if (!DATE.test(from) || !DATE.test(to) || to < from) throw new UserError("Choose a valid date range");
    const session = await getCachedSession();
    const orgId = session?.session.activeOrganizationId;
    if (!session || !orgId) throw new UserError("You must be signed in to continue");
    const perms = await getUserPermissions(session.user.id, orgId);
    if (!hasAccess(perms, scope === "centralized" ? "packing-list:read:centralized" : "purchase-order:read")) {
      throw new UserError("You don't have permission to see packing list summaries");
    }
    const orgIds = scope === "centralized" ? await getOwnerOrgIds(orgId) : [orgId];
    const names = new Map((await db.select({ id: organization.id, name: organization.name }).from(organization).where(inArray(organization.id, orgIds))).map((o) => [o.id, o.name]));
    const canViewAmounts = permsAllowCost(perms);

    const rows = await db
      .select({
        gri: goodsReceiptItem, receivedDate: goodsReceipt.receivedDate, orgId: goodsReceipt.organizationId,
        plId: packingList.id, plNo: packingList.packingListNo, supplierId: packingList.supplierId, supplierSnapshot: packingList.supplierSnapshot,
        poNo: purchaseOrder.poNo, packed: packingListItem.qtyExpected, ordered: purchaseOrderItem.qty, shortClosed: purchaseOrderItem.shortfallClosedStatus,
      })
      .from(goodsReceiptItem)
      .innerJoin(goodsReceipt, eq(goodsReceipt.id, goodsReceiptItem.goodsReceiptId))
      .innerJoin(packingList, eq(packingList.id, goodsReceipt.packingListId))
      .leftJoin(purchaseOrder, eq(purchaseOrder.id, goodsReceipt.purchaseOrderId))
      .leftJoin(packingListItem, eq(packingListItem.id, goodsReceiptItem.packingListItemId))
      .leftJoin(purchaseOrderItem, eq(purchaseOrderItem.id, goodsReceiptItem.purchaseOrderItemId))
      .where(and(
        inArray(goodsReceipt.organizationId, orgIds),
        ne(goodsReceipt.status, "recalled"), // a recalled receipt was reversed
        gte(goodsReceipt.receivedDate, new Date(`${from}T00:00:00+08:00`)),
        lte(goodsReceipt.receivedDate, new Date(`${to}T23:59:59.999+08:00`)),
      ))
      .orderBy(asc(packingList.packingListNo), asc(goodsReceiptItem.id));

    // Accepted so far against each supplier PO line, over all packing lists and dates (not just the period
    // shown), so the balance still to come is the real one. Rejected and repair stock is not accepted.
    const poItemIds = [...new Set(rows.map((r) => r.gri.purchaseOrderItemId).filter((v): v is string => !!v))];
    const toDate = new Map<string, number>();
    // What may be paid: accepted goods, but never more than the supplier PO asked for on that line. Receipts
    // are taken in the order they came in, so the packing list that pushes a line past its SPO quantity is
    // the one whose extra is not payable.
    const payableBy = new Map<string, number>(); // goods receipt line → payable qty
    const netUnit = new Map<string, number>();   // PO line → unit price after the line's own discount
    for (let i = 0; i < poItemIds.length; i += 1000) {
      const chunk = await db
        .select({
          id: goodsReceiptItem.purchaseOrderItemId, griId: goodsReceiptItem.id, at: goodsReceipt.receivedDate,
          received: goodsReceiptItem.qtyReceived, good: goodsReceiptItem.qtyGood, ret: goodsReceiptItem.qtyReturn, rep: goodsReceiptItem.qtyRepair,
          spoQty: purchaseOrderItem.qty, spoTotal: purchaseOrderItem.totalPrice, spoPrice: purchaseOrderItem.unitPrice,
        })
        .from(goodsReceiptItem)
        .innerJoin(goodsReceipt, eq(goodsReceipt.id, goodsReceiptItem.goodsReceiptId))
        .innerJoin(purchaseOrderItem, eq(purchaseOrderItem.id, goodsReceiptItem.purchaseOrderItemId))
        .where(and(inArray(goodsReceiptItem.purchaseOrderItemId, poItemIds.slice(i, i + 1000)), ne(goodsReceipt.status, "recalled")))
        .orderBy(asc(goodsReceipt.receivedDate), asc(goodsReceiptItem.id));
      for (const c of chunk) {
        const acc = c.good === null ? Math.max(0, num(c.received) - num(c.ret) - num(c.rep)) : num(c.good);
        const before = toDate.get(c.id!) ?? 0;
        toDate.set(c.id!, before + acc);
        const cap = num(c.spoQty);
        const payableSoFar = Math.min(before + acc, cap);
        payableBy.set(c.griId, payableSoFar - Math.min(before, cap));
        // the line total already has the line discount taken off; fall back to the list price
        netUnit.set(c.id!, cap > 0 && num(c.spoTotal) > 0 ? num(c.spoTotal) / cap : num(c.spoPrice));
      }
    }

    const byPl = new Map<string, SummaryRow>();
    const counted = new Map<string, Set<string>>(); // packing list → PO lines already counted in its "ordered"
    for (const r of rows) {
      const g = r.gri;
      const received = num(g.qtyReceived);
      const rejected = num(g.qtyReturn);
      const repaired = num(g.qtyRepair);
      // older receipts have no inspection split: everything received was accepted
      const accepted = g.qtyGood === null ? Math.max(0, received - rejected - repaired) : num(g.qtyGood);
      const cur = g.currency ?? "MYR";
      const price = num(g.unitPrice);
      let row = byPl.get(r.plId);
      if (!row) {
        row = {
          id: r.plId, ordered: 0, balance: 0, company: names.get(r.orgId) ?? "", packingListNo: r.plNo, supplier: r.supplierSnapshot?.name ?? "—", supplierId: r.supplierId, date: kl(r.receivedDate),
          packed: 0, received: 0, accepted: 0, rejected: 0, repaired: 0, short: 0, payable: 0, overSpo: 0,
          value: canViewAmounts ? { accepted: {}, rejected: {}, repaired: {}, short: {}, payable: {}, overSpo: {} } : null, lines: [],
        };
        byPl.set(r.plId, row);
      }
      if (kl(r.receivedDate) > row.date) row.date = kl(r.receivedDate);
      const packed = num(r.packed);
      // short = packed but never received (same rule as the "short" flag when packing again)
      const short = Math.max(0, packed - received);
      row.short += short;
      const poLineId = g.purchaseOrderItemId ?? null;
      // a line with no supplier PO behind it has no cap to apply
      const payable = poLineId ? payableBy.get(g.id) ?? 0 : accepted;
      const overSpo = Math.max(0, accepted - payable);
      const net = poLineId ? netUnit.get(poLineId) ?? price : price;
      row.payable += payable; row.overSpo += overSpo;
      row.packed += packed; row.received += received; row.accepted += accepted; row.rejected += rejected; row.repaired += repaired;
      if (row.value) {
        add(row.value.accepted, cur, accepted * price);
        add(row.value.rejected, cur, rejected * price);
        add(row.value.repaired, cur, repaired * price);
        add(row.value.short, cur, short * price);
        add(row.value.payable, cur, payable * net);
        add(row.value.overSpo, cur, overSpo * net);
      }
      const poItemId = g.purchaseOrderItemId ?? null;
      const ordered = num(r.ordered);
      const acceptedToDate = poItemId ? toDate.get(poItemId) ?? 0 : accepted;
      const seen = counted.get(r.plId) ?? new Set<string>();
      counted.set(r.plId, seen);
      if (poItemId && !seen.has(poItemId)) {
        seen.add(poItemId);
        row.ordered += ordered;
        row.balance += ordered - acceptedToDate;
      }
      row.lines.push({
        id: g.id, poItemId, ordered, acceptedToDate, balance: ordered - acceptedToDate, poNo: r.poNo ?? "", productCode: g.productCode ?? "", description: g.description ?? "", uom: g.uom ?? "",
        packed, received, accepted, rejected, repaired, short, payable, overSpo, netUnitPrice: canViewAmounts ? net : null,
        shortClosed: r.shortClosed === "resolved" || r.shortClosed === "written_off" ? r.shortClosed : null, rejectedNotes: g.returnNotes ?? null, repairNotes: g.repairNotes ?? null,
        unitPrice: canViewAmounts ? price : null, currency: cur,
      });
    }
    return { rows: [...byPl.values()].sort((a, b) => b.date.localeCompare(a.date) || b.packingListNo.localeCompare(a.packingListNo)), canViewAmounts };
  } catch (e) {
    return { error: userMessage(e) };
  }
}
