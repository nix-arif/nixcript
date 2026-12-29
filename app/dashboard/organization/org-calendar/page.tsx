import { redirect } from "next/navigation";
import { getCachedSession } from "@/lib/auth/cached-session";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { getCompanyCalendar } from "@/server/company-calendar";
import { getPublicHolidays, getCalendarSiblingOrgs } from "@/server/public-holiday";
import { CompanyCalendarClient } from "./company-calendar-client";
import { PublicHolidaysClient } from "./public-holidays-client";
import { db } from "@/db";
import { organization } from "@/db/schema";
import { eq } from "drizzle-orm";

const pad = (n: number) => String(n).padStart(2, "0");
const toYmd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

// Every member of the company can open the calendar (who is away, travelling or busy).
// Managing public holidays stays with the holiday permissions and sits in its own tab.
export default async function CompanyCalendarPage() {
  const session = await getCachedSession();
  const orgId = session?.session.activeOrganizationId;
  if (!session || !orgId) redirect("/auth/login");

  // the first view: this month in Malaysia time, as a six-week grid starting on a Monday
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(new Date());
  const first = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  const start = new Date(first); start.setUTCDate(1 - ((first.getUTCDay() + 6) % 7));
  const end = new Date(start); end.setUTCDate(start.getUTCDate() + 41);
  const initial = await getCompanyCalendar(toYmd(start), toYmd(end));
  if ("error" in initial) {
    return <div className="p-6 text-sm text-muted-foreground">{initial.error}</div>;
  }

  // the holidays tab only for people allowed to see holidays
  const perms = await getUserPermissions(session.user.id, orgId);
  let holidaysPanel: React.ReactNode = null;
  if (hasAccess(perms, "public-holiday:read")) {
    const [holidays, siblings, [org]] = await Promise.all([
      getPublicHolidays(),
      getCalendarSiblingOrgs(),
      db.select({ name: organization.name }).from(organization).where(eq(organization.id, orgId)).limit(1),
    ]);
    holidaysPanel = (
      <PublicHolidaysClient
        embedded
        orgName={org?.name ?? ""}
        siblingOrgs={siblings}
        holidays={holidays}
        canCreate={hasAccess(perms, "public-holiday:create")}
        canUpdate={hasAccess(perms, "public-holiday:update")}
        canDelete={hasAccess(perms, "public-holiday:delete")}
      />
    );
  }

  return <CompanyCalendarClient initial={initial} holidaysPanel={holidaysPanel} />;
}
