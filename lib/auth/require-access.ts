// The session + permission check used by server actions. Unlike
// lib/auth/require-permission.ts (for pages, which redirects), these throw,
// so a failed check surfaces as an error in the calling action.
import { getCachedSession } from "@/lib/auth/cached-session";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { UserError } from "@/lib/user-error";

export async function getSession() {
  const session = await getCachedSession();
  if (!session) throw new UserError("You must be signed in to continue");
  const orgId = session.session.activeOrganizationId;
  if (!orgId) throw new UserError("No active organization");
  return { session, orgId, userId: session.user.id };
}

export async function requireAccess(permission: string) {
  const { session, orgId, userId } = await getSession();
  const perms = await getUserPermissions(userId, orgId);
  if (!hasAccess(perms, permission)) throw new UserError("You don't have permission to do this");
  return { session, orgId, userId };
}
