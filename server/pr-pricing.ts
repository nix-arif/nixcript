"use server";

// The intercompany price of requisition lines whose preferred supplier is a sister company: the same rule
// its supplier PO will be priced by (lib/intercompany/pricing.ts), shown on the requisition.

import { db } from "@/db";
import { salesOrder, supplier } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { requireAccess } from "@/lib/auth/require-access";
import { getOwnerOrgIds } from "@/lib/org/owner-orgs";
import { priceIntercompanyLines } from "@/lib/intercompany/pricing";

export type PrPricingLine = { key: string; productCode?: string | null; supplierId?: string | null; cpoNo?: string | null };
/** price: null when the rule can't price the line; text says how it was priced, or why not */
export type PrLinePrice = { supplierName: string; price: string | null; currency: string; text: string };

export async function getPrIntercompanyPrices(salesOrderId: string | null, lines: PrPricingLine[]): Promise<Record<string, PrLinePrice>> {
  const { orgId } = await requireAccess("purchase-requisition:read");
  const supplierIds = [...new Set(lines.map((l) => l.supplierId).filter((v): v is string => !!v))];
  if (supplierIds.length === 0) return {};
  const ownerOrgIds = await getOwnerOrgIds(orgId);
  // a sister company: a supplier linked to another company of the same owner
  const sisters = (await db
    .select({ id: supplier.id, name: supplier.name, linked: supplier.linkedOrganizationId })
    .from(supplier)
    .where(and(inArray(supplier.id, supplierIds), inArray(supplier.organizationId, ownerOrgIds))))
    .filter((s) => s.linked && s.linked !== orgId && ownerOrgIds.includes(s.linked));
  if (sisters.length === 0) return {};

  // the sales order's customer POs (priceIntercompanyLines only reads this company's)
  const [so] = salesOrderId
    ? await db.select({ links: salesOrder.customerPoLinks, one: salesOrder.customerPoId }).from(salesOrder)
        .where(and(eq(salesOrder.id, salesOrderId), eq(salesOrder.organizationId, orgId)))
    : [];
  const cpoIds = [...new Set([...(((so?.links ?? []) as { customerPoId: string }[]).map((l) => l.customerPoId)), so?.one].filter((v): v is string => !!v))];

  const out: Record<string, PrLinePrice> = {};
  for (const sister of sisters) {
    const mine = lines.filter((l) => l.supplierId === sister.id);
    const priced = await priceIntercompanyLines(
      sister.linked!, orgId,
      mine.map((l) => ({ productCode: l.productCode, customerPoNo: l.cpoNo, qty: "1", unitPrice: null as string | null })),
      undefined, cpoIds,
    );
    mine.forEach((l, i) => {
      const b = priced.basis[i];
      out[l.key] = { supplierName: sister.name, price: b.priced ? priced.lines[i].unitPrice ?? null : null, currency: "MYR", text: b.text };
    });
  }
  return out;
}
