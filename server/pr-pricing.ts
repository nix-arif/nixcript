"use server";

// The price of each requisition line, by its preferred supplier: a sister company's lines by the
// intercompany rule its supplier PO will be priced by (lib/intercompany/pricing.ts); the others by what
// was last paid, to that supplier first (lib/procurement/last-price.ts).

import { db } from "@/db";
import { oemDetails, soLineFor } from "@/lib/procurement/so-oem";
import { customerPurchaseOrder, organization, organizationProfile, salesOrder, salesOrderItem, supplier, purchaseRequisition, purchaseRequisitionItem, user } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { requireAccess } from "@/lib/auth/require-access";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { customerUnitPrice } from "@/lib/intercompany/customer-price";
import { getOwnerOrgIds } from "@/lib/org/owner-orgs";
import { priceIntercompanyLines } from "@/lib/intercompany/pricing";
import { routeRestrictedSupplier } from "@/lib/org/supplier-routing";
import { lastPurchasePrices } from "@/lib/procurement/last-price";
import type { LinePrice } from "@/lib/procurement/price-fill";
import { canViewCost, permsAllowCost } from "@/lib/permissions/view-cost";

/** Whoever works on a requisition or a supplier PO may look at these figures. */
async function requireBuying(readers = false) {
  // `readers`: for figures shown on a saved PO, which are further limited by what the caller may see
  for (const permission of ["purchase-requisition:read", "purchase-order:create", ...(readers ? ["purchase-order:read"] : [])]) {
    try { return await requireAccess(permission); } catch { /* try the next */ }
  }
  return requireAccess("purchase-order:update");
}

/**
 * The company being bought for: the active one, or (editing a supplier PO from the centralized view) another
 * of the owner's companies.
 */
async function buyingFor(organizationId?: string | null, readers = false) {
  if (!organizationId) return { ...(await requireBuying(readers)), buyerId: null };
  const active = await requireBuying(readers).catch(() => null);
  if (active && active.orgId === organizationId) return { ...active, buyerId: organizationId };
  const central = await requireAccess("purchase-order:read:centralized");
  if (!(await getOwnerOrgIds(central.orgId)).includes(organizationId)) throw new Error("You don't have permission to do this");
  return { ...central, buyerId: organizationId };
}

export type PrPricingLine = { key: string; productCode?: string | null; supplierId?: string | null; cpoNo?: string | null };

export async function getPrLinePrices(salesOrderId: string | null, lines: PrPricingLine[]): Promise<Record<string, LinePrice>> {
  const { orgId, userId } = await requireAccess("purchase-requisition:read");
  if (!(await canViewCost(userId, orgId))) return {};
  const coded = lines.filter((l) => l.productCode?.trim());
  if (coded.length === 0) return {};
  const ownerOrgIds = await getOwnerOrgIds(orgId);
  const suppliers = await db
    .select({ id: supplier.id, name: supplier.name, linked: supplier.linkedOrganizationId })
    .from(supplier)
    .where(inArray(supplier.organizationId, ownerOrgIds));
  const byId = new Map(suppliers.map((s) => [s.id, s]));
  // Who each chosen supplier's order really goes to, decided as the supplier PO decides it: a supplier
  // that a sister company handles (supplier rules) goes to that company; else a supplier linked to one.
  const sellers = new Map<string, { orgId: string; /** the supplier picked, when routed to a sister */ via?: { original: string; to: string } }>();
  for (const id of new Set(coded.map((l) => l.supplierId).filter((v): v is string => !!v))) {
    const s = byId.get(id);
    if (!s) continue;
    const route = await routeRestrictedSupplier(orgId, s.name, userId, { dryRun: true });
    if (route) sellers.set(id, { orgId: route.designatedOrgId, via: { original: route.originalName, to: route.designatedOrgName } });
    else if (s.linked && s.linked !== orgId && ownerOrgIds.includes(s.linked)) sellers.set(id, { orgId: s.linked });
  }
  const sisterOf = (id: string | null | undefined) => (id ? sellers.get(id) : undefined);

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
      const seller = sisterOf(supplierId)!;
      const priced = await priceIntercompanyLines(
        seller.orgId, orgId,
        mine.map((l) => ({ productCode: l.productCode, customerPoNo: l.cpoNo, qty: "1", unitPrice: null as string | null })),
        undefined, cpoIds, seller.via?.original, // the original supplier's name: a pricing rule may except it
      );
      const routed = seller.via ? `${seller.via.original} is handled by ${seller.via.to}. ` : "";
      mine.forEach((l, i) => {
        const b = priced.basis[i];
        out[l.key] = { kind: "intercompany", price: b.priced ? priced.lines[i].unitPrice ?? null : null, currency: "MYR", text: `${routed}${b.text}` };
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

export type PrSellingLine = { key: string; productCode?: string | null; cpoNo?: string | null };
export type UnitPrice = { price: string; currency: string };
export type PrSellingPrice = {
  cpo: (UnitPrice & { no: string }) | null; so: UnitPrice | null;
  /** the line is on the sales order (with no `so` price: in a set priced as a whole) */
  onSo: boolean;
  /** what the customer PO calls the item (for a user who may read it) */
  cpoDescription: string | null;
};

/**
 * What each requisition line sells for, per unit after its line discount: on the sales order's customer PO
 * and on the sales order. Each side only for a user who may read that document.
 */
export async function getPrSellingPrices(salesOrderId: string | null, lines: PrSellingLine[], linkedCpoIds: string[] = [], organizationId?: string | null): Promise<Record<string, PrSellingPrice>> {
  const { orgId: activeOrgId, userId, buyerId } = await buyingFor(organizationId, true);
  const orgId = buyerId ?? activeOrgId;
  // a supplier PO may have customer POs and no sales order
  if ((!salesOrderId && linkedCpoIds.length === 0) || lines.length === 0) return {};
  const perms = await getUserPermissions(userId, activeOrgId);
  const seeCpo = hasAccess(perms, "customer-po:read");
  const seeSo = hasAccess(perms, "sales-order:read");
  if (!seeCpo && !seeSo) return {};

  const [so] = salesOrderId
    ? await db.select({ id: salesOrder.id, links: salesOrder.customerPoLinks, one: salesOrder.customerPoId }).from(salesOrder)
        .where(and(eq(salesOrder.id, salesOrderId), eq(salesOrder.organizationId, orgId)))
    : [];
  const cpoIds = [...new Set([...(((so?.links ?? []) as { customerPoId: string }[]).map((l) => l.customerPoId)), so?.one, ...linkedCpoIds].filter((v): v is string => !!v))];
  const [soItems, cpos] = await Promise.all([
    so ? db.select().from(salesOrderItem).where(eq(salesOrderItem.salesOrderId, so.id)) : Promise.resolve([]),
    seeCpo && cpoIds.length > 0
      ? db.select({ no: customerPurchaseOrder.customerPoNo, currency: customerPurchaseOrder.currency, items: customerPurchaseOrder.items })
          .from(customerPurchaseOrder)
          .where(and(eq(customerPurchaseOrder.organizationId, orgId), inArray(customerPurchaseOrder.id, cpoIds)))
      : Promise.resolve([]),
  ]);

  const norm = (c: string | null | undefined) => (c ?? "").trim().toLowerCase();
  // the line's own customer PO first
  const own = <T,>(list: T[], no: (t: T) => string | null | undefined, wanted: string | null | undefined) =>
    [...list].sort((a, b) => Number(no(b) === wanted) - Number(no(a) === wanted));

  const out: Record<string, PrSellingPrice> = {};
  for (const l of lines) {
    const code = norm(l.productCode);
    if (!code) continue;
    const sold = own(soItems.filter((i) => norm(i.productCode) === code), (i) => i.sourceCustomerPoNo, l.cpoNo);
    // the sales order line carrying the price (a set priced as a whole has it on one line only)
    const soLine = sold.find((i) => Number(i.unitPrice) > 0);
    // a substituted product is on the customer PO under the code it replaced
    const cpoCode = norm(sold[0]?.substitutedFromCode) || code;
    let cpo: PrSellingPrice["cpo"] = null;
    // the customer PO's wording: kept on the sales order line, else on the customer PO itself
    let cpoDescription = (seeCpo && sold.find((i) => i.cpoDescription?.trim())?.cpoDescription?.trim()) || null;
    for (const c of own(cpos, (c) => c.no, l.cpoNo)) {
      const it = (c.items ?? []).find((x) => norm(x.productCode) === cpoCode && x.lineType !== "rent");
      cpoDescription ??= it?.description?.trim() || null;
      // a set priced as a whole has no price per item
      const unit = it && !Number((it as { setPrice?: string }).setPrice) ? customerUnitPrice(it) : 0;
      if (unit > 0) { cpo = { price: unit.toFixed(2), currency: c.currency || "MYR", no: c.no }; break; }
    }
    out[l.key] = {
      cpo,
      onSo: seeSo && sold.length > 0,
      cpoDescription,
      so: seeSo && soLine ? { price: (Number(soLine.unitPrice) * (1 - (Number(soLine.discountPct) || 0) / 100)).toFixed(2), currency: "MYR" } : null,
    };
  }
  return out;
}

/**
 * Whether the user may see a requisition's profit (selling prices and supplier costs together), and the
 * sales order's overall discount as a share of its subtotal.
 */
export async function getPrProfitContext(salesOrderId: string | null, customerPoIds: string[] = [], organizationId?: string | null): Promise<{ canSeeProfit: boolean; discountShare: number }> {
  const { orgId: activeOrgId, userId, buyerId } = await buyingFor(organizationId, true);
  const orgId = buyerId ?? activeOrgId;
  const perms = await getUserPermissions(userId, activeOrgId);
  // selling comes from the sales order, else (a supplier PO with none) from its customer POs
  const fromCpos = !salesOrderId && customerPoIds.length > 0;
  const canSeeProfit = hasAccess(perms, "sales-order:read") && permsAllowCost(perms) && (!fromCpos || hasAccess(perms, "customer-po:read"));
  if (canSeeProfit && fromCpos) {
    const cpos = await db.select({ items: customerPurchaseOrder.items, discount: customerPurchaseOrder.overallDiscountAmt }).from(customerPurchaseOrder)
      .where(and(eq(customerPurchaseOrder.organizationId, orgId), inArray(customerPurchaseOrder.id, customerPoIds)));
    const gross = cpos.reduce((s, c) => s + (c.items ?? []).reduce((t, i) => t + (Number(i.totalPrice) || 0), 0), 0);
    const discount = cpos.reduce((s, c) => s + (Number(c.discount) || 0), 0);
    return { canSeeProfit, discountShare: gross > 0 ? discount / gross : 0 };
  }
  if (!canSeeProfit || !salesOrderId) return { canSeeProfit, discountShare: 0 };
  const [so] = await db.select({ subtotal: salesOrder.subtotal, discount: salesOrder.overallDiscountAmt }).from(salesOrder)
    .where(and(eq(salesOrder.id, salesOrderId), eq(salesOrder.organizationId, orgId)));
  const subtotal = Number(so?.subtotal ?? 0);
  return { canSeeProfit, discountShare: subtotal > 0 ? (Number(so?.discount ?? 0) || 0) / subtotal : 0 };
}

export type PoPreviewInput = {
  supplierId: string;
  /** the PO's own company, when it may not be the active one */
  organizationId?: string | null;
  /** an edited PO keeping its supplier: saving doesn't route it elsewhere */
  keepSupplier?: boolean;
  /** a saved PO already routed: the supplier it was really for */
  originalSupplier?: string | null;
  poDate?: string;
  method?: string;
  marginPct?: string;
  customerPoIds: string[];
  lines: { key: string; productCode?: string | null; customerPoNo?: string | null; currency?: string | null }[];
};
/** null: not a sister company's PO, or priced manually — the typed prices stay */
export type PoPreview = { sellerName: string; prices: Record<string, { price: string | null; text: string }> } | null;

/**
 * What saving a supplier PO to a sister company will price each line at: the same supplier routing and
 * pricing rule the save applies (server/purchase-order.ts).
 */
export async function getPoIntercompanyPreview(input: PoPreviewInput): Promise<PoPreview> {
  const { orgId: activeOrgId, userId, buyerId } = await buyingFor(input.organizationId);
  const orgId = buyerId ?? activeOrgId;
  if (!input.supplierId || !(await canViewCost(userId, activeOrgId))) return null;
  const ownerOrgIds = await getOwnerOrgIds(orgId);
  const [sup] = await db.select({ name: supplier.name, linked: supplier.linkedOrganizationId }).from(supplier)
    .where(and(eq(supplier.id, input.supplierId), inArray(supplier.organizationId, ownerOrgIds)));
  if (!sup) return null;
  let sellerId = sup.linked && sup.linked !== orgId && ownerOrgIds.includes(sup.linked) ? sup.linked : null;
  let original = sellerId ? input.originalSupplier?.trim() || null : null;
  const route = input.keepSupplier ? null : await routeRestrictedSupplier(orgId, sup.name, userId, { dryRun: true, asOf: input.poDate });
  if (route) { sellerId = route.designatedOrgId; original = route.originalName; }
  if (!sellerId) return null;
  const priced = await priceIntercompanyLines(
    sellerId, orgId,
    input.lines.map((l) => ({ productCode: l.productCode, customerPoNo: l.customerPoNo, currency: l.currency, qty: "1", unitPrice: null as string | null })),
    { method: input.method, marginPct: input.marginPct }, input.customerPoIds, original,
  );
  if (priced.method === "manual") return null;
  const [seller] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, sellerId));
  return {
    sellerName: seller?.name ?? "the sister company",
    prices: Object.fromEntries(input.lines.map((l, i) => {
      const b = priced.basis[i];
      return [l.key, { price: b.priced ? priced.lines[i].unitPrice ?? null : null, text: b.text }];
    })),
  };
}

/** Where the sales order says one of a line's values came from, and who changed it. */
export type PrSourceTagInfo = { fromQuotation: boolean; fromCpo: boolean; cpoEditedBy: string | null; soEditedBy: string | null };

export type PrSoDetails = {
  /** the design details of an OEM line; null on a trading line. The picture is that of the design brand code's product */
  brandName: string | null; brandCode: string | null; embossCode: string | null;
  /** who changed the description on the customer PO, and on the sales order */
  cpoEditedBy: string | null; soEditedBy: string | null;
  /** the tags the sales order shows under the code */
  code: PrSourceTagInfo & { substitutedFromCode: string | null; sourcingType: "trading" | "oem" | null };
  /** the tags it shows under the quantity */
  qty: PrSourceTagInfo;
};

/** What each line takes from its sales order line, by key: OEM design details and the tags on its code and description. */
export async function getPrSoDetails(salesOrderId: string | null, lines: PrSellingLine[]): Promise<Record<string, PrSoDetails>> {
  const { orgId } = await requireBuying(true);
  if (!salesOrderId || lines.length === 0) return {};
  return soDetails(orgId, salesOrderId, lines);
}

async function soDetails(orgId: string, salesOrderId: string, lines: PrSellingLine[]): Promise<Record<string, PrSoDetails>> {
  const soLines = await db.select({
    productCode: salesOrderItem.productCode, sourceCustomerPoNo: salesOrderItem.sourceCustomerPoNo, sourcingType: salesOrderItem.sourcingType, designBrandCode: salesOrderItem.designBrandCode,
    designBrandName: salesOrderItem.designBrandName, privateLabelCode: salesOrderItem.privateLabelCode,
    descriptionSource: salesOrderItem.descriptionSource, editedBy: salesOrderItem.editedBy, soEditedBy: salesOrderItem.soEditedBy,
    codeSource: salesOrderItem.codeSource, qtySource: salesOrderItem.qtySource, substitutedFromCode: salesOrderItem.substitutedFromCode,
  }).from(salesOrderItem)
    .innerJoin(salesOrder, eq(salesOrder.id, salesOrderItem.salesOrderId))
    .where(and(eq(salesOrder.id, salesOrderId), eq(salesOrder.organizationId, orgId)));
  // a trading company's sales orders show no sourcing
  const [profile] = await db.select({ businessType: organizationProfile.businessType }).from(organizationProfile).where(eq(organizationProfile.organizationId, orgId));
  const showSourcing = (profile?.businessType ?? "trading") !== "trading";
  // a line marked as edited on the order without the editor's name: the order's creator is the nearest answer
  const [creator] = await db.select({ name: user.name }).from(salesOrder).innerJoin(user, eq(user.id, salesOrder.createdBy)).where(eq(salesOrder.id, salesOrderId));
  const soEditor = (line: { soEditedBy: string | null }) => line.soEditedBy || creator?.name || "user";
  const out: Record<string, PrSoDetails> = {};
  for (const l of lines) {
    const line = soLineFor(soLines, l.productCode, l.cpoNo);
    if (!line) continue;
    const oem = oemDetails(soLines, l.productCode, l.cpoNo);
    const sources = (line.descriptionSource as string[] | null) ?? [];
    const tagInfo = (source: unknown): PrSourceTagInfo => {
      const from = (source as string[] | null) ?? [];
      return {
        fromQuotation: from.includes("quotation"),
        fromCpo: from.includes("cpo"),
        cpoEditedBy: from.includes("user") ? line.editedBy || "?" : null,
        soEditedBy: from.includes("so") ? soEditor(line) : null,
      };
    };
    out[l.key] = {
      qty: tagInfo(line.qtySource),
      code: {
        ...tagInfo(line.codeSource),
        substitutedFromCode: line.substitutedFromCode || null,
        sourcingType: showSourcing ? (line.sourcingType as "trading" | "oem" | null) : null,
      },
      brandName: oem?.brandName ?? null, brandCode: oem?.brandCode ?? null, embossCode: oem?.embossCode ?? null,
      cpoEditedBy: sources.includes("user") ? line.editedBy || "?" : null,
      soEditedBy: sources.includes("so") ? soEditor(line) : null,
    };
  }
  return out;
}

/** What a supplier PO line takes from its requisition line. */
export type PoPrDetails = {
  descriptionSource: "so" | "catalog" | "user" | null; editedBy: string | null; requestedByName: string | null;
  /** the requisition line's own sales order tags */
  so?: PrSoDetails;
};

export type PoPrLine = PrSellingLine & { prRowNo?: number | null };

/**
 * The requisition line behind each supplier PO line, by key: the one with its line number there (and its
 * code), else, for a PO saved before that number was kept, one with its code (its customer PO's first).
 */
export async function getPoPrDetails(requisitionId: string, lines: PoPrLine[], organizationId?: string | null): Promise<Record<string, PoPrDetails>> {
  const { orgId: activeOrgId, buyerId } = await buyingFor(organizationId, true);
  const orgId = buyerId ?? activeOrgId;
  if (lines.length === 0) return {};
  const [pr] = await db.select({ salesOrderId: purchaseRequisition.salesOrderId, requestedByName: user.name })
    .from(purchaseRequisition)
    .leftJoin(user, eq(user.id, purchaseRequisition.requestedBy))
    .where(and(eq(purchaseRequisition.id, requisitionId), eq(purchaseRequisition.organizationId, orgId)));
  if (!pr) return {};
  const items = await db.select().from(purchaseRequisitionItem).where(eq(purchaseRequisitionItem.purchaseRequisitionId, requisitionId));
  const norm = (c: string | null | undefined) => (c ?? "").trim().toLowerCase();
  const matched = lines.flatMap((l) => {
    const same = items.filter((i) => norm(i.productCode) === norm(l.productCode));
    const item = l.prRowNo != null
      ? same.find((i) => i.rowNo === l.prRowNo)
      : norm(l.productCode) ? same.find((i) => i.cpoNo === l.cpoNo) ?? same[0] : undefined;
    return item ? [{ key: l.key, item }] : [];
  });
  // as on the requisition: only a line taken from the sales order carries its tags
  const fromSo = matched.filter(({ item }) => item.descriptionSource === "so" || item.cpoNo);
  const so = pr.salesOrderId
    ? await soDetails(orgId, pr.salesOrderId, fromSo.map(({ key, item }) => ({ key, productCode: item.productCode, cpoNo: item.cpoNo })))
    : {};
  return Object.fromEntries(matched.map(({ key, item }) => [key, {
    descriptionSource: item.descriptionSource as PoPrDetails["descriptionSource"],
    editedBy: item.editedBy, requestedByName: pr.requestedByName, so: so[key],
  }]));
}
