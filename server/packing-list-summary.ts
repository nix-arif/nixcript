"use server";

import { db } from "@/db";
import { goodsReceipt, goodsReceiptItem, organization, packingList, packingListItem, purchaseOrder } from "@/db/schema";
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
  poNo: string;
  productCode: string;
  description: string;
  uom: string;
  packed: number;
  received: number;
  accepted: number;
  rejected: number;
  repaired: number;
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
  packed: number;
  received: number;
  accepted: number;
  rejected: number;
  repaired: number;
  value: { accepted: Money; rejected: Money; repaired: Money } | null; // null when the viewer may not see prices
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
        poNo: purchaseOrder.poNo, packed: packingListItem.qtyExpected,
      })
      .from(goodsReceiptItem)
      .innerJoin(goodsReceipt, eq(goodsReceipt.id, goodsReceiptItem.goodsReceiptId))
      .innerJoin(packingList, eq(packingList.id, goodsReceipt.packingListId))
      .leftJoin(purchaseOrder, eq(purchaseOrder.id, goodsReceipt.purchaseOrderId))
      .leftJoin(packingListItem, eq(packingListItem.id, goodsReceiptItem.packingListItemId))
      .where(and(
        inArray(goodsReceipt.organizationId, orgIds),
        ne(goodsReceipt.status, "recalled"), // a recalled receipt was reversed
        gte(goodsReceipt.receivedDate, new Date(`${from}T00:00:00+08:00`)),
        lte(goodsReceipt.receivedDate, new Date(`${to}T23:59:59.999+08:00`)),
      ))
      .orderBy(asc(packingList.packingListNo), asc(goodsReceiptItem.id));

    const byPl = new Map<string, SummaryRow>();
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
          id: r.plId, company: names.get(r.orgId) ?? "", packingListNo: r.plNo, supplier: r.supplierSnapshot?.name ?? "—", supplierId: r.supplierId, date: kl(r.receivedDate),
          packed: 0, received: 0, accepted: 0, rejected: 0, repaired: 0,
          value: canViewAmounts ? { accepted: {}, rejected: {}, repaired: {} } : null, lines: [],
        };
        byPl.set(r.plId, row);
      }
      if (kl(r.receivedDate) > row.date) row.date = kl(r.receivedDate);
      const packed = num(r.packed);
      row.packed += packed; row.received += received; row.accepted += accepted; row.rejected += rejected; row.repaired += repaired;
      if (row.value) {
        add(row.value.accepted, cur, accepted * price);
        add(row.value.rejected, cur, rejected * price);
        add(row.value.repaired, cur, repaired * price);
      }
      row.lines.push({
        id: g.id, poNo: r.poNo ?? "", productCode: g.productCode ?? "", description: g.description ?? "", uom: g.uom ?? "",
        packed, received, accepted, rejected, repaired, rejectedNotes: g.returnNotes ?? null, repairNotes: g.repairNotes ?? null,
        unitPrice: canViewAmounts ? price : null, currency: cur,
      });
    }
    return { rows: [...byPl.values()].sort((a, b) => b.date.localeCompare(a.date) || b.packingListNo.localeCompare(a.packingListNo)), canViewAmounts };
  } catch (e) {
    return { error: userMessage(e) };
  }
}
