"use server";

import { db } from "@/db";
import { supplier, member, organization } from "@/db/schema";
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

// A company can't be its own supplier.
async function assertNotOwnOrganization(orgId: string, name: string) {
  const [org] = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, orgId));
  if (org && org.name.trim().toLowerCase() === name.trim().toLowerCase()) {
    throw new Error(`${org.name} is your own company — a company can't be its own supplier`);
  }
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

// `ownOnly: true` lists just the active organization's suppliers (the
// Suppliers page). Otherwise the pickers get one entry per supplier name
// across the owner's organizations — the same company is stored once per
// organization — preferring the active organization's record.
export async function getSuppliers(search?: string, opts?: { ownOnly?: boolean }): Promise<Supplier[]> {
  const { orgId } = await requireAccess("supplier:read");
  const orgIds = opts?.ownOnly ? [orgId] : await getOwnerOrgIds(orgId);

  const baseFilter = orgIds.length === 1
    ? eq(supplier.organizationId, orgIds[0])
    : inArray(supplier.organizationId, orgIds);

  const rows = await db
    .select()
    .from(supplier)
    .where(search ? and(baseFilter, ilike(supplier.name, `%${search}%`)) : baseFilter)
    .orderBy(asc(supplier.name));
  if (opts?.ownOnly) return rows;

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
  await assertNotOwnOrganization(orgId, input.name);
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
  await assertNotOwnOrganization(check.organizationId, input.name);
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
