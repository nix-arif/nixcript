"use server";

import { db } from "@/db";
import { supplier, member, organization, organizationProfile } from "@/db/schema";
import { nanoid } from "nanoid";
import { eq, and, ilike, asc, inArray, sql } from "drizzle-orm";
import { assertSupplierAllowed } from "@/server/supplier-restrictions";




import { requireAccess } from "@/lib/auth/require-access";
import { getOwnerOrgIds } from "@/lib/org/owner-orgs";
/** Returns all org IDs owned by the same owner as the given org (includes the org itself). */

export type Supplier = typeof supplier.$inferSelect;

export interface CreateSupplierInput {
  name: string;
  registrationNo?: string;
  address?: string;
  contactPerson?: string;
  contactNo?: string;
  email?: string;
  notes?: string;
  // Marks this supplier as actually being one of the same owner's other
  // organizations — see server/intercompany.ts. Must be one of
  // getOwnerOrgIds(orgId), verified server-side, never trusted as-is.
}

export interface UpdateSupplierInput extends CreateSupplierInput {
  id: string;
}

// Neither the company itself nor a sister company can be added by hand: sister companies are supplied automatically
// by the "Allow intercompany transactions" switch (Organization Profile).
async function assertNotGroupCompany(orgId: string, name: string) {
  const ids = await getOwnerOrgIds(orgId);
  const orgs = await db.select({ id: organization.id, name: organization.name }).from(organization).where(inArray(organization.id, ids));
  const hit = orgs.find((o) => o.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (!hit) return;
  throw new Error(hit.id === orgId
    ? `${hit.name} is your own company — a company can't be its own supplier`
    : `${hit.name} is one of your companies. It is listed as a supplier automatically when "Allow intercompany transactions" is on in Organization Profile`);
}

// A supplier is a sister company when its name is one of the owner's other organizations' names (case/space
// insensitive). There is no manual link: the name decides, and the organization's "intercompany" switch (Organization
// Profile) decides whether a PO to it is allowed.
async function siblingOrgIdByName(orgId: string, name: string): Promise<string | null> {
  const ownerOrgIds = (await getOwnerOrgIds(orgId)).filter((id) => id !== orgId);
  if (ownerOrgIds.length === 0) return null;
  const key = name.trim().toLowerCase();
  const orgs = await db.select({ id: organization.id, name: organization.name }).from(organization).where(inArray(organization.id, ownerOrgIds));
  return orgs.find((o) => o.name.trim().toLowerCase() === key)?.id ?? null;
}

// The owner's other organizations (excludes the caller's own active org) —
// for populating the "link to your organization" picker when creating or
// editing a supplier.
export async function getOwnerOrganizations(): Promise<{ id: string; name: string }[]> {
  const { orgId } = await requireAccess("supplier:read");
  const ownerOrgIds = (await getOwnerOrgIds(orgId)).filter((id) => id !== orgId);
  if (ownerOrgIds.length === 0) return [];
  return db
    .select({ id: organization.id, name: organization.name })
    .from(organization)
    .where(inArray(organization.id, ownerOrgIds))
    .orderBy(asc(organization.name));
}

// Sister companies are suppliers automatically: with "Allow intercompany transactions" on, each sister company that
// also allows it is listed as a supplier (created here the first time it is needed), and none can be added by hand.
// With the switch off, sister-company suppliers are hidden. A company is never its own supplier.
async function ensureSisterSuppliers(orgId: string, userId: string, orgIds: string[]) {
  const siblings = orgIds.filter((id) => id !== orgId);
  const profiles = await db.select({ id: organizationProfile.organizationId, allow: organizationProfile.allowIntercompany })
    .from(organizationProfile).where(inArray(organizationProfile.organizationId, orgIds));
  const allows = (id: string) => profiles.find((p) => p.id === id)?.allow ?? true;
  const visibleSisters = allows(orgId) ? siblings.filter(allows) : [];
  if (visibleSisters.length) {
    const own = await db.select({ linked: supplier.linkedOrganizationId, name: supplier.name }).from(supplier).where(eq(supplier.organizationId, orgId));
    const orgs = await db.select({ id: organization.id, name: organization.name }).from(organization).where(inArray(organization.id, visibleSisters));
    for (const o of orgs) {
      const have = own.some((r) => r.linked === o.id || r.name.trim().toLowerCase() === o.name.trim().toLowerCase());
      if (!have) await db.insert(supplier).values({ id: nanoid(), organizationId: orgId, name: o.name, linkedOrganizationId: o.id, createdBy: userId });
    }
  }
  return { allows, visibleSisters };
}

// One entry per supplier name across the owner's organizations (the same company is stored once per organization),
// preferring the active organization's record.
export async function getSuppliers(search?: string): Promise<Supplier[]> {
  const { orgId, userId } = await requireAccess("supplier:read");
  const orgIds = await getOwnerOrgIds(orgId);
  const { visibleSisters } = await ensureSisterSuppliers(orgId, userId, orgIds);

  const baseFilter = orgIds.length === 1
    ? eq(supplier.organizationId, orgIds[0])
    : inArray(supplier.organizationId, orgIds);

  const all = await db
    .select()
    .from(supplier)
    .where(search ? and(baseFilter, ilike(supplier.name, `%${search}%`)) : baseFilter)
    .orderBy(asc(supplier.name));
  // a record for a sister company shows only while intercompany is allowed on both sides; never for the company itself
  const rows = all.filter((r) => !r.linkedOrganizationId || !orgIds.includes(r.linkedOrganizationId)
    || (r.linkedOrganizationId !== orgId && visibleSisters.includes(r.linkedOrganizationId)));

  const byName = new Map<string, Supplier>();
  for (const r of rows) {
    const key = r.name.trim().toLowerCase();
    const cur = byName.get(key);
    if (!cur || (r.organizationId === orgId && cur.organizationId !== orgId)) byName.set(key, r);
  }
  return [...byName.values()];
}

// A company's supplier names are unique (case-insensitive) within it.
async function assertSupplierNameFree(organizationId: string, name: string, exceptId?: string) {
  const rows = await db.select({ id: supplier.id }).from(supplier)
    .where(and(eq(supplier.organizationId, organizationId), sql`lower(trim(${supplier.name})) = ${name.trim().toLowerCase()}`));
  if (rows.some((r) => r.id !== exceptId)) throw new Error(`A supplier named "${name.trim()}" already exists`);
}

export async function createSupplier(input: CreateSupplierInput): Promise<Supplier> {
  const { orgId, userId } = await requireAccess("supplier:create");
  await assertSupplierAllowed(orgId, input.name);
  await assertNotGroupCompany(orgId, input.name);
  await assertSupplierNameFree(orgId, input.name);
  const linkedOrganizationId = await siblingOrgIdByName(orgId, input.name);

  const [row] = await db
    .insert(supplier)
    .values({
      id: nanoid(),
      organizationId: orgId,
      name: input.name,
      registrationNo: input.registrationNo ?? null,
      address: input.address ?? null,
      contactPerson: input.contactPerson ?? null,
      contactNo: input.contactNo ?? null,
      email: input.email ?? null,
      notes: input.notes ?? null,
      linkedOrganizationId,
      createdBy: userId,
    })
    .returning();

  return row;
}

export async function updateSupplier(input: UpdateSupplierInput): Promise<Supplier> {
  const { orgId } = await requireAccess("supplier:update");
  const orgIds = await getOwnerOrgIds(orgId);
  const baseFilter = orgIds.length === 1
    ? eq(supplier.organizationId, orgIds[0])
    : inArray(supplier.organizationId, orgIds);
  const [check] = await db.select({ id: supplier.id, organizationId: supplier.organizationId }).from(supplier)
    .where(and(eq(supplier.id, input.id), baseFilter));
  if (!check) throw new Error("Supplier not found");
  // Both checks below are relative to the supplier's own org, not the
  // caller's active one — an owner can edit a sibling org's supplier from
  // here too (see baseFilter above), so "own org" must mean the record's.
  await assertSupplierAllowed(check.organizationId, input.name);
  if ((await db.select({ n: supplier.name }).from(supplier).where(eq(supplier.id, input.id)))[0]?.n.trim().toLowerCase() !== input.name.trim().toLowerCase()) await assertNotGroupCompany(check.organizationId, input.name);
  await assertSupplierNameFree(check.organizationId, input.name, input.id);
  const linkedOrganizationId = await siblingOrgIdByName(check.organizationId, input.name);

  const [row] = await db
    .update(supplier)
    .set({
      name: input.name,
      registrationNo: input.registrationNo ?? null,
      address: input.address ?? null,
      contactPerson: input.contactPerson ?? null,
      contactNo: input.contactNo ?? null,
      email: input.email ?? null,
      notes: input.notes ?? null,
      linkedOrganizationId,
    })
    .where(eq(supplier.id, input.id))
    .returning();

  return row;
}

export async function deleteSupplier(id: string): Promise<void> {
  const { orgId } = await requireAccess("supplier:delete");
  const orgIds = await getOwnerOrgIds(orgId);
  const baseFilter = orgIds.length === 1
    ? eq(supplier.organizationId, orgIds[0])
    : inArray(supplier.organizationId, orgIds);
  const [check] = await db.select({ id: supplier.id }).from(supplier)
    .where(and(eq(supplier.id, id), baseFilter));
  if (!check) throw new Error("Supplier not found");
  await db.delete(supplier).where(eq(supplier.id, id));
}

export async function lookupSuppliersByName(
  name: string,
): Promise<Pick<Supplier, "id" | "name" | "contactPerson" | "contactNo" | "email">[]> {
  const { orgId } = await requireAccess("supplier:read");
  const orgIds = await getOwnerOrgIds(orgId);
  const baseFilter = orgIds.length === 1
    ? eq(supplier.organizationId, orgIds[0])
    : inArray(supplier.organizationId, orgIds);

  return db
    .select({
      id: supplier.id,
      name: supplier.name,
      contactPerson: supplier.contactPerson,
      contactNo: supplier.contactNo,
      email: supplier.email,
    })
    .from(supplier)
    .where(and(baseFilter, ilike(supplier.name, `%${name}%`)))
    .orderBy(asc(supplier.name))
    .limit(20);
}
