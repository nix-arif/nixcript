import { requirePermission } from "@/lib/auth/require-permission";
import { getPendingApprovals, getPendingLeaveCancellations, getPendingReplacementCredits } from "@/server/leave";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { ApprovalsClient } from "./approvals-client";

export default async function LeaveApprovalsPage() {
  const session = await requirePermission("leave:approve");
  const [applications, creditRequests, cancellations, permissions] = await Promise.all([
    getPendingApprovals(),
    getPendingReplacementCredits(),
    getPendingLeaveCancellations(),
    getUserPermissions(session.user.id, session.session.activeOrganizationId!),
  ]);
  return <ApprovalsClient applications={applications} creditRequests={creditRequests} cancellations={cancellations} permissions={permissions} />;
}
