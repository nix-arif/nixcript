"use server";

import { db } from "@/db";
import { catalogueSetting } from "@/db/schema";
import { getCachedSession } from "@/lib/auth/cached-session";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { CATALOGUE_DEFAULT_MAX_ITEMS, CATALOGUE_HARD_MAX_ITEMS } from "@/lib/catalogue-limit";
import { UserError, userMessage } from "@/lib/user-error";
import { eq } from "drizzle-orm";

// Per company: the most items one catalogue may contain. Anyone who can use the generator is held to
// it; changing it needs product:catalogue-limit.

export async function getCatalogueMaxItems(orgId: string): Promise<number> {
  const [row] = await db
    .select({ maxItems: catalogueSetting.maxItems })
    .from(catalogueSetting)
    .where(eq(catalogueSetting.organizationId, orgId))
    .limit(1);
  return row?.maxItems ?? CATALOGUE_DEFAULT_MAX_ITEMS;
}

export async function setCatalogueMaxItems(value: number): Promise<{ maxItems: number } | { error: string }> {
  try {
    const session = await getCachedSession();
    if (!session) throw new UserError("Your session has expired. Please sign in again.");
    const orgId = session.session.activeOrganizationId;
    if (!orgId) throw new UserError("No active company selected");
    const perms = await getUserPermissions(session.user.id, orgId);
    if (!hasAccess(perms, "product:catalogue-limit")) {
      throw new UserError("You don't have permission to change the catalogue item limit");
    }
    if (!Number.isInteger(value) || value < 1) throw new UserError("Enter a whole number of 1 or more");
    if (value > CATALOGUE_HARD_MAX_ITEMS) {
      throw new UserError(`The limit cannot be above ${CATALOGUE_HARD_MAX_ITEMS}; larger catalogues time out`);
    }
    await db
      .insert(catalogueSetting)
      .values({ organizationId: orgId, maxItems: value, updatedBy: session.user.id })
      .onConflictDoUpdate({
        target: catalogueSetting.organizationId,
        set: { maxItems: value, updatedBy: session.user.id, updatedAt: new Date() },
      });
    return { maxItems: value };
  } catch (e) {
    return { error: userMessage(e) };
  }
}
