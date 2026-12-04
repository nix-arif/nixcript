import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { member, salesOrder } from "@/db/schema";
import { getCachedSession } from "@/lib/auth/cached-session";

// A sales order that isn't in the active company isn't necessarily deleted: the login session holds ONE active company
// for all tabs (lib/tab-org.ts), so another tab may have switched it. This says whether the order belongs to another
// company the user is a member of — then the page is "not found" (and the tab puts its own company back and retries),
// not "gone".
export async function salesOrderInAnotherOfMyCompanies(id: string): Promise<boolean> {
  const session = await getCachedSession();
  if (!session) return false;
  const [row] = await db
    .select({ id: salesOrder.id })
    .from(salesOrder)
    .innerJoin(member, and(eq(member.organizationId, salesOrder.organizationId), eq(member.userId, session.user.id), isNull(member.deletedAt)))
    .where(eq(salesOrder.id, id))
    .limit(1);
  return !!row;
}
