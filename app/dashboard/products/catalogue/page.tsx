import { CatalogueGenerator } from "./catalogue-client";
import { requirePermission } from "@/lib/auth/require-permission";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { getCatalogueMaxItems } from "@/server/catalogue-settings";

export default async function CataloguePage() {
  const session = await requirePermission("product:read");
  const orgId = session.session.activeOrganizationId!;
  const [maxItems, perms] = await Promise.all([
    getCatalogueMaxItems(orgId),
    getUserPermissions(session.user.id, orgId),
  ]);
  return <CatalogueGenerator maxItems={maxItems} canSetLimit={hasAccess(perms, "product:catalogue-limit")} />;
}
