"use server";

// The price of each requisition line, by its preferred supplier: a sister company's lines by the
// intercompany rule its supplier PO will be priced by (lib/intercompany/pricing.ts); the others by what
// was last paid, to that supplier first (lib/procurement/last-price.ts).

import { db } from "@/db";
import { salesOrder, supplier } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { requireAccess } from "@/lib/auth/require-access";
import { getOwnerOrgIds } from "@/lib/org/owner-orgs";
import { priceIntercompanyLines } from "@/lib/intercompany/pricing";
import { lastPurchasePrices } from "@/lib/procurement/last-price";
import type { LinePrice } from "@/lib/procurement/price-fill";

export type PrPricingLine = { key: string; productCode?: string | null; supplierId?: string | null; cpoNo?: string | null };

export async function getPrLinePrices(salesOrderId: string | null, lines: PrPricingLine[]): Promise<Record<string, LinePrice>> {
  const { orgId } = await requireAccess("purchase-requisition:read");
  const coded = lines.filter((l) => l.productCode?.trim());
  if (coded.length === 0) return {};
  const ownerOrgIds = await getOwnerOrgIds(orgId);
  const suppliers = await db
    .select({ id: supplier.id, name: supplier.name, linked: supplier.linkedOrganizationId })
    .from(supplier)
    .where(inArray(supplier.organizationId, ownerOrgIds));
  const byId = new Map(suppliers.map((s) => [s.id, s]));
  // a sister company: a supplier linked to another company of the same owner
  const sisterOf = (id: string | null | undefined) => {
    const linked = id ? byId.get(id)?.linked : null;
    return linked && linked !== orgId && ownerOrgIds.includes(linked) ? linked : null;
  };

  const out: Record<string, LinePrice> = {};
  const sisterLines = coded.filter((l) => sisterOf(l.supplierId));
  if (sisterLines.length > 0) {
    // the sales order's customer POs (priceIntercompanyLines only reads this company's)
    const [so] = salesOrderId
      ? await db.select({ links: salesOrder.customerPoLinks, one: salesOrder.customerPoId }).from(salesOrder)
          .where(and(eq(salesOrder.id, salesOrderId), eq(salesOrder.organizationId, orgId)))
      : [];
    const cpoIds = [...new Set([...(((so?.links ?? []) as { customerPoId: string }[]).map((l) => l.customerPoId)), so?.one].filter((v): v is string => !!v))];
    for (const supplierId of new Set(sisterLines.map((l) => l.supplierId!))) {
      const mine = sisterLines.filter((l) => l.supplierId === supplierId);
      const priced = await priceIntercompanyLines(
        sisterOf(supplierId)!, orgId,
        mine.map((l) => ({ productCode: l.productCode, customerPoNo: l.cpoNo, qty: "1", unitPrice: null as string | null })),
        undefined, cpoIds,
      );
      mine.forEach((l, i) => {
        const b = priced.basis[i];
        out[l.key] = { kind: "intercompany", price: b.priced ? priced.lines[i].unitPrice ?? null : null, currency: "MYR", text: b.text };
      });
    }
  }

  const rest = coded.filter((l) => !sisterOf(l.supplierId));
  for (const supplierId of new Set(rest.map((l) => l.supplierId ?? ""))) {
    const mine = rest.filter((l) => (l.supplierId ?? "") === supplierId);
    // the same supplier recorded in each company counts as one
    const name = byId.get(supplierId)?.name.trim().toLowerCase();
    const supplierIds = name ? suppliers.filter((s) => s.name.trim().toLowerCase() === name).map((s) => s.id) : [];
    const prices = await lastPurchasePrices(ownerOrgIds, mine.map((l) => l.productCode), { supplierId: supplierId || null, supplierIds });
    for (const l of mine) {
      const p = prices.get(l.productCode!);
      if (!p) continue;
      const text = p.source === "catalog" ? "catalog cost" : [p.poNo, p.supplierName, p.date].filter(Boolean).join(" · ");
      out[l.key] = { kind: "last", price: p.unitPrice, currency: p.currency, text, fromSupplier: p.source === "supplier" };
    }
  }
  return out;
}
