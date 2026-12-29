import { db } from "@/db";
import { calendarSetting } from "@/db/schema";
import { getOrgGroupIds } from "@/lib/document-number-group";
import { inArray } from "drizzle-orm";

// Which companies' calendars the viewer sees: always their own, plus every other company under the
// same owner that has chosen to share — but only if the viewer's own company shares too (both sides
// opt in). A company with no setting row counts as sharing.
export async function getCalendarVisibleOrgIds(orgId: string): Promise<string[]> {
  const group = await getOrgGroupIds(orgId);
  if (group.length <= 1) return [orgId];
  const rows = await db.select().from(calendarSetting).where(inArray(calendarSetting.organizationId, group));
  const shares = (id: string) => rows.find((r) => r.organizationId === id)?.shareWithGroup ?? true;
  if (!shares(orgId)) return [orgId];
  return group.filter((id) => id === orgId || shares(id));
}
