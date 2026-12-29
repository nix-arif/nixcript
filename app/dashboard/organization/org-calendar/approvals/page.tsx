import { requirePermission } from "@/lib/auth/require-permission";
import { getCalendarRequests } from "@/server/company-calendar";
import { CalendarApprovalsClient } from "./approvals-client";

export default async function CalendarApprovalsPage() {
  await requirePermission("calendar:approve");
  return <CalendarApprovalsClient requests={await getCalendarRequests()} />;
}
