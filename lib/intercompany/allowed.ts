import { db } from "@/db";
import { organization, organizationProfile } from "@/db/schema";
import { eq, inArray } from "drizzle-orm";

// A company with no profile row yet has intercompany on (the default).
export async function isIntercompanyAllowed(orgId: string): Promise<boolean> {
  const [row] = await db.select({ allow: organizationProfile.allowIntercompany }).from(organizationProfile).where(eq(organizationProfile.organizationId, orgId));
  return row?.allow ?? true;
}

// Both sides must allow it: the buying company raising the PO and the sister company that would supply it.
export async function assertIntercompanyAllowed(buyerOrgId: string, sellerOrgId: string): Promise<void> {
  const rows = await db.select({ id: organizationProfile.organizationId, allow: organizationProfile.allowIntercompany })
    .from(organizationProfile).where(inArray(organizationProfile.organizationId, [buyerOrgId, sellerOrgId]));
  const off = rows.filter((r) => !r.allow).map((r) => r.id);
  if (off.length === 0) return;
  const names = await db.select({ id: organization.id, name: organization.name }).from(organization).where(inArray(organization.id, off));
  throw new Error(`Intercompany transactions are turned off for ${names.map((n) => n.name).join(" and ")}. Turn it on in Organization Profile, or use a different supplier.`);
}
