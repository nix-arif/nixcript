"use server";

import { db } from "@/db";
import {
  leaveType,
  leaveEntitlement,
  leaveApplication,
  leaveCreditRequest,
  leaveDocument,
  member,
  user,
  profile,
  notification,
  noticePeriodPolicy,
  publicHoliday,
} from "@/db/schema";
import { getCachedSession } from "@/lib/auth/cached-session";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { assertSelfActionAllowed } from "@/lib/approvals/guard";
import { lapsedDays, unusedGrants, type Taking } from "@/lib/leave/balance";
import { UserError, userMessage } from "@/lib/user-error";
import { notifyUsersWithPermission } from "@/server/notifications";
import { nanoid } from "nanoid";
import { eq, and, desc, asc, inArray, sql, ne, isNull, isNotNull, gte, lte } from "drizzle-orm";
import { revalidatePath } from "next/cache";

/* =========================
   TYPES
========================= */

export type LeaveTypeRow = typeof leaveType.$inferSelect;
export type LeaveEntitlementRow = typeof leaveEntitlement.$inferSelect;
export type LeaveApplicationRow = typeof leaveApplication.$inferSelect;
export type LeaveCreditRequestRow = typeof leaveCreditRequest.$inferSelect;
export type LeaveDocumentRow = typeof leaveDocument.$inferSelect;

// What the approver needs to judge a request against the applicant's year
// balance for that leave type. `remainingDays` already has this (still
// pending) request deducted; `remainingBefore` is what they had before it.
export type ApplicantLeaveBalance = {
  year: number;
  totalDays: string; // entitlement + carry-forward + opening balance + earned credit
  usedDays: string; // approved (incl. opening used days)
  pendingDays: string; // all pending applications, this one included
  remainingBefore: string;
  remainingDays: string;
};

export type LeaveApplicationWithDetails = LeaveApplicationRow & {
  applicantName: string | null;
  documents: LeaveDocumentRow[];
  // Present on the approvals list; null when the request is for a year other
  // than the current one (balances are only computed for the current year).
  balance?: ApplicantLeaveBalance | null;
};

export type LeaveBalanceBreakdownItem = {
  code: string;
  name: string;
  usedDays: string;
  pendingDays: string;
};

export type MyLeaveBalance = LeaveEntitlementRow & {
  leaveTypeName: string;
  leaveTypeCode: string;
  isPaid: boolean;
  allowHalfDay: boolean;
  emergencyThresholdDays: number | null;
  remainingDays: string;
  openingBalanceSetByName: string | null;
  openingUsedDaysSetByName: string | null;
  // Carried-forward days that expired unused (carryForwardExpiryMonths) —
  // carryForwardDays itself is left as it was; only these come off remainingDays.
  carryForwardExpired: boolean;
  carryForwardLapsed: string;
  carryForwardExpiresOn: string | null;
  // Same idea as carryForwardExpired/Expiresn but for earned (credit-based)
  // leave — computed live from leaveCreditRequest rows, each with its own
  // expiresOn, rather than one shared cutoff. earnedExpired is true once
  // some earned credit has expired (total > available); earnedNextExpiryOn
  // is the soonest still-valid expiry, for a "use it by" nudge.
  earnedExpired: boolean;
  earnedNextExpiryOn: string | null;
  // Splits usedDays/pendingDays by the label actually recorded on each
  // application (leaveApplication.leaveTypeCode/Name) rather than this
  // type's own code — so Annual Leave's card can show how much of its
  // usage was auto-classified as Emergency Leave, even though both draw
  // from this same entitlement. Length 1 (matching the type itself) when
  // nothing has ever split off it.
  breakdown: LeaveBalanceBreakdownItem[];
};

export type ApplyLeaveInput = {
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  isHalfDay: boolean;
  halfDayPeriod?: "AM" | "PM";
  reason?: string;
};

/* =========================
   HELPERS
========================= */

async function getSession() {
  const session = await getCachedSession();
  if (!session) throw new UserError("You must be signed in to continue");
  const orgId = session.session.activeOrganizationId;
  if (!orgId) throw new UserError("No active organization");
  return { session, orgId, userId: session.user.id, userName: session.user.name };
}

async function requireAccess(permission: string) {
  const { session, orgId, userId, userName } = await getSession();
  const perms = await getUserPermissions(userId, orgId);
  if (!hasAccess(perms, permission)) throw new UserError("You don't have permission to do this");
  return { session, orgId, userId, userName };
}

function ymdLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Working days = Monday–Friday that are not on the organisation's public
// holiday calendar (see the Public Holidays page). A holiday is treated like a
// weekend: it isn't counted, so it isn't taken from the leave balance.
function calculateWorkingDays(startDate: string, endDate: string, isHalfDay: boolean, holidays?: ReadonlySet<string>): number {
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (isHalfDay) return holidays?.has(startDate) ? 0 : 0.5;
  const start = new Date(startDate + "T00:00:00");
  const end = new Date(endDate + "T00:00:00");
  if (start > end) return 0;
  let days = 0;
  const cur = new Date(start);
  while (cur <= end) {
    const dow = cur.getDay();
    if (dow !== 0 && dow !== 6 && !holidays?.has(ymd(cur))) days++;
    cur.setDate(cur.getDate() + 1);
  }
  return days;
}

// The organisation's public holiday dates in a range, as "YYYY-MM-DD".
async function holidayDatesBetween(orgId: string, from: string, to: string): Promise<Set<string>> {
  const rows = await db
    .select({ date: publicHoliday.date })
    .from(publicHoliday)
    .where(and(eq(publicHoliday.organizationId, orgId), gte(publicHoliday.date, from), lte(publicHoliday.date, to)));
  return new Set(rows.map((r) => r.date));
}

/** Every public holiday date of the active organisation — lets the apply form show the same day count as the server. */
export async function getOrgHolidayDates(): Promise<string[]> {
  const { orgId } = await getSession();
  const rows = await db.select({ date: publicHoliday.date }).from(publicHoliday).where(eq(publicHoliday.organizationId, orgId));
  return rows.map((r) => r.date);
}

// Calendar days between today and the leave's start date — how much advance
// notice this application actually gives, which is what the Emergency Leave
// classification below is keyed on. Deliberately calendar days (not working
// days, unlike calculateWorkingDays above) and deliberately about how SOON
// the leave starts, not how LONG it runs — a 1-day leave applied for a month
// ahead is properly planned; a 2-week leave applied for tomorrow is not.
// Negative when the start date has already passed (a backdated application)
// — that's even less notice than zero, so it still counts as emergency.
function calculateNoticeDays(startDate: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(startDate + "T00:00:00");
  return Math.round((start.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

// Every calendar date in [dateFrom, dateUntil] inclusive — unlike
// calculateWorkingDays above, weekends are NOT skipped: the entire premise
// of a replacement-credit claim is that the person worked on a day they
// normally wouldn't have (a weekend or public holiday).
//
// Formats each date via local getters (getFullYear/getMonth/getDate), NOT
// toISOString() — that converts to UTC first, which silently shifts the
// date by a day whenever the runtime's timezone offset is nonzero. Since
// the input was parsed from "YYYY-MM-DDT00:00:00" (also local), this
// round-trip is timezone-agnostic and always returns the same date string
// that was input — required so this matches the client's identical
// calcDateRange in my-leave-client.tsx regardless of where either runs.
function calcDateRange(dateFrom: string, dateUntil: string): string[] {
  const start = new Date(dateFrom + "T00:00:00");
  const end = new Date(dateUntil + "T00:00:00");
  if (start > end) return [];
  const dates: string[] = [];
  const cur = new Date(start);
  while (cur <= end) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, "0");
    const d = String(cur.getDate()).padStart(2, "0");
    dates.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

function calcServiceYears(joinDate: Date): number {
  const ms = Date.now() - joinDate.getTime();
  return ms / (1000 * 60 * 60 * 24 * 365.25);
}

function roundToHalfDay(n: number): number {
  return Math.round(n * 2) / 2;
}

// Full-year tier entitlement is only correct for a member who was already
// employed on Jan 1. For the calendar year they actually joined — typically
// still on probation — scale it down. Malaysian Employment Act 1955
// s.60E(1A): an employee who hasn't completed twelve months of continuous
// service in that year is entitled to leave "in direct proportion to the
// number of completed months of service", so proration is by whole
// completed calendar months, not exact days. By default a month only counts
// if they joined on the 1st. HR can be more generous per leave type
// (cutoffDay = latest day of the joining month that still counts it), e.g.
// someone starting on the 2nd because the 1st was a Sunday.
// Every later year gets the full amount.
function prorateForJoinYear(fullDays: number, joinDate: Date, year: number, cutoffDay: number): number {
  if (joinDate.getFullYear() < year) return fullDays;
  if (joinDate.getFullYear() > year) return 0; // hasn't joined as of this year
  const joinMonth = joinDate.getMonth(); // 0-indexed
  const firstCompleteMonth = joinDate.getDate() <= cutoffDay ? joinMonth : joinMonth + 1;
  const completedMonths = Math.max(0, 11 - firstCompleteMonth + 1);
  return roundToHalfDay(fullDays * completedMonths / 12);
}

function getEntitledDays(
  rules: Array<{ minYears: number; maxYears: number | null; days: number }>,
  serviceYears: number,
): number {
  const rule = rules.find(
    (r) => serviceYears >= r.minYears && (r.maxYears === null || serviceYears < r.maxYears),
  );
  return rule?.days ?? 0;
}

// Converts hours worked on one date into a day credit — same tiered-rule
// shape as getEntitledDays above, keyed by hours instead of years. An
// unconfigured type (no rules) falls back to a flat 1 day per date, so
// configuring this is optional, not required for credit-based types to work.
function getCreditDaysForHours(
  rules: Array<{ minHours: number; maxHours: number | null; days: number }>,
  hours: number,
): number {
  if (rules.length === 0) return 1;
  const rule = rules.find(
    (r) => hours >= r.minHours && (r.maxHours === null || hours < r.maxHours),
  );
  return rule?.days ?? 0;
}

// Decimal hours between two "HH:MM" times — same-day only, no handling for
// a shift crossing midnight (not asked for, keeps scope contained).
function calcHoursWorked(timeFrom: string, timeUntil: string): number {
  const [fh, fm] = timeFrom.split(":").map(Number);
  const [uh, um] = timeUntil.split(":").map(Number);
  return (uh * 60 + um - (fh * 60 + fm)) / 60;
}

// The last day of month `expiryMonths` (1-indexed) in `year` — e.g.
// expiryMonths=3 -> 31 March of that year. `new Date(year, expiryMonths, 0)`
// is JS's day-0-of-next-month idiom for "last day of this month".
function carryForwardCutoff(expiryMonths: number, year: number): Date {
  return new Date(year, expiryMonths, 0, 23, 59, 59);
}

// Carried-forward days that were not used by the leave type's cutoff, counted at `asOf`.
// null expiryMonths = never expires. Leave taken before the system has no date, so it
// is taken to have used the carried days first.
function lapsedCarry(
  type: LeaveTypeRow,
  ent: LeaveEntitlementRow,
  takings: Taking[],
  asOf: string,
): number {
  if (!type.carryForwardExpiryMonths) return 0;
  const carry = { days: parseFloat(ent.carryForwardDays), expiresOn: ymdLocal(carryForwardCutoff(type.carryForwardExpiryMonths, ent.year)) };
  const beforeSystem = { days: parseFloat(ent.openingUsedDays), date: `${ent.year}-01-01` };
  return lapsedDays([carry], [beforeSystem, ...takings], asOf);
}

// What can still be taken from an entitlement row. The balance screens and the check
// when applying both use this, so they can't disagree.
function remainingDaysOf(ent: LeaveEntitlementRow, carryLapsed: number, earned: number): number {
  return parseFloat(ent.entitledDays) + parseFloat(ent.carryForwardDays) - carryLapsed
    + parseFloat(ent.openingBalance) + earned
    - parseFloat(ent.openingUsedDays) - parseFloat(ent.usedDays) - parseFloat(ent.pendingDays);
}

// Approved and pending leave of one type in a year
async function takingsOfYear(orgId: string, userId: string, leaveTypeId: string, year: number): Promise<Taking[]> {
  const rows = await db
    .select({ date: leaveApplication.startDate, days: leaveApplication.totalDays })
    .from(leaveApplication)
    .where(
      and(
        eq(leaveApplication.organizationId, orgId),
        eq(leaveApplication.userId, userId),
        eq(leaveApplication.leaveTypeId, leaveTypeId),
        inArray(leaveApplication.status, ["APPROVED", "PENDING"]),
        gte(leaveApplication.startDate, `${year}-01-01`),
        lte(leaveApplication.startDate, `${year}-12-31`),
      ),
    );
  return rows.map((r) => ({ date: r.date, days: parseFloat(r.days) }));
}

// Days brought into `year` from the year before; null when there is nothing to work it out from.
async function carryFromPreviousYear(orgId: string, userId: string, type: LeaveTypeRow, year: number): Promise<number | null> {
  if (!type.carryForwardEnabled) return null;
  const [prev] = await db
    .select()
    .from(leaveEntitlement)
    .where(
      and(
        eq(leaveEntitlement.organizationId, orgId),
        eq(leaveEntitlement.userId, userId),
        eq(leaveEntitlement.leaveTypeId, type.id),
        eq(leaveEntitlement.year, year - 1),
      ),
    )
    .limit(1);
  if (!prev) return null;
  const takings = type.carryForwardExpiryMonths ? await takingsOfYear(orgId, userId, type.id, year - 1) : [];
  const left = Math.max(0, remainingDaysOf(prev, lapsedCarry(type, prev, takings, `${year}-01-01`), 0));
  return type.maxCarryForward !== null ? Math.min(left, type.maxCarryForward) : left;
}

async function generateApplicationNo(orgId: string): Promise<string> {
  const year = new Date().getFullYear();
  const rows = await db
    .select({ applicationNo: leaveApplication.applicationNo })
    .from(leaveApplication)
    .where(
      and(
        eq(leaveApplication.organizationId, orgId),
        sql`${leaveApplication.applicationNo} LIKE ${`LV-${year}-%`}`,
      ),
    )
    .orderBy(desc(leaveApplication.applicationNo));
  let next = 1;
  if (rows.length > 0) {
    const parts = rows[0].applicationNo.split("-");
    const num = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(num)) next = num + 1;
  }
  return `LV-${year}-${String(next).padStart(4, "0")}`;
}

async function notifyUser(
  orgId: string,
  userId: string,
  notifData: { type: string; title: string; body: string; link: string },
) {
  await db.insert(notification).values({
    id: nanoid(),
    organizationId: orgId,
    userId,
    ...notifData,
    isRead: 0,
    createdAt: new Date(),
  });
}

async function ensureEntitlement(
  orgId: string,
  userId: string,
  type: typeof leaveType.$inferSelect,
  year: number,
  // Callers that already loaded this member (computeBalances does, once for
  // all of their leave types) pass it in to skip a query per type.
  knownMember?: typeof member.$inferSelect | null,
): Promise<typeof leaveEntitlement.$inferSelect> {
  const [existing, memberRow] = await Promise.all([
    db
      .select()
      .from(leaveEntitlement)
      .where(
        and(
          eq(leaveEntitlement.organizationId, orgId),
          eq(leaveEntitlement.userId, userId),
          eq(leaveEntitlement.leaveTypeId, type.id),
          eq(leaveEntitlement.year, year),
        ),
      )
      .limit(1),
    knownMember !== undefined
      ? Promise.resolve(knownMember ? [knownMember] : [])
      : db
          .select()
          .from(member)
          .where(and(eq(member.organizationId, orgId), eq(member.userId, userId), isNull(member.deletedAt)))
          .limit(1),
  ]);
  const joinDate = memberRow[0]?.hireDate
    ? new Date(memberRow[0].hireDate + "T00:00:00")
    : (memberRow[0]?.createdAt ?? new Date());
  const serviceYears = calcServiceYears(joinDate);
  const fullEntitledDays = getEntitledDays(type.entitlementRules, serviceYears);
  const entitledDays = type.prorateForNewJoiners
    ? prorateForJoinYear(fullEntitledDays, joinDate, year, type.joinMonthCutoffDay)
    : joinDate.getFullYear() > year
      ? 0 // hasn't joined as of this year
      : fullEntitledDays;

  // Worked out again every time: the year before can still change after this year's
  // row exists (leave for January applied for in December, a cancellation, a late record).
  const carried = await carryFromPreviousYear(orgId, userId, type, year);

  if (existing[0]) {
    // Keep entitledDays in sync with the leave type's current rules, and carry-forward
    // with the year before. usedDays/pendingDays/openingBalance stay untouched.
    const fresh = {
      entitledDays: entitledDays.toString(),
      carryForwardDays: carried === null ? existing[0].carryForwardDays : carried.toString(),
    };
    if (fresh.entitledDays !== existing[0].entitledDays || parseFloat(fresh.carryForwardDays) !== parseFloat(existing[0].carryForwardDays)) {
      await db
        .update(leaveEntitlement)
        .set({ ...fresh, updatedAt: new Date() })
        .where(eq(leaveEntitlement.id, existing[0].id));
      return { ...existing[0], ...fresh };
    }
    return existing[0];
  }

  const carryForwardDays = carried ?? 0;

  const row = {
    id: nanoid(),
    organizationId: orgId,
    userId,
    leaveTypeId: type.id,
    year,
    entitledDays: entitledDays.toString(),
    usedDays: "0",
    pendingDays: "0",
    carryForwardDays: carryForwardDays.toString(),
    earnedDays: "0",
    openingBalance: "0",
    openingBalanceSetBy: null,
    openingBalanceSetAt: null,
    openingUsedDays: "0",
    openingUsedDaysSetBy: null,
    openingUsedDaysSetAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await db.insert(leaveEntitlement).values(row);
  return row;
}

/* =========================
   LEAVE TYPES CRUD
========================= */

export async function getLeaveTypes(): Promise<LeaveTypeRow[]> {
  const { orgId } = await requireAccess("leave:read:own");
  return db
    .select()
    .from(leaveType)
    .where(eq(leaveType.organizationId, orgId))
    .orderBy(asc(leaveType.sortOrder), asc(leaveType.name));
}

export async function getActiveLeaveTypes(): Promise<LeaveTypeRow[]> {
  const { orgId } = await requireAccess("leave:read:own");
  return db
    .select()
    .from(leaveType)
    .where(and(eq(leaveType.organizationId, orgId), eq(leaveType.isActive, true)))
    .orderBy(asc(leaveType.sortOrder), asc(leaveType.name));
}

export async function createLeaveType(data: {
  name: string;
  code: string;
  isPaid: boolean;
  requiresDocument: boolean;
  allowHalfDay: boolean;
  maxDaysPerApplication?: number;
  carryForwardEnabled: boolean;
  maxCarryForward?: number;
  carryForwardExpiryMonths?: number;
  emergencyThresholdDays?: number;
  allowDuringProbation?: boolean;
  blockedDuringNotice?: boolean;
  isCreditBased?: boolean;
  entitlementRules: Array<{ minYears: number; maxYears: number | null; days: number }>;
  creditHourRules?: Array<{ minHours: number; maxHours: number | null; days: number }>;
  creditExpiryDays?: number;
  description?: string;
  sortOrder?: number;
}): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId } = await requireAccess("leave:manage");
    const row = {
      id: nanoid(),
      organizationId: orgId,
      name: data.name.trim(),
      code: data.code.trim().toUpperCase(),
      isPaid: data.isPaid,
      isActive: true,
      requiresDocument: data.requiresDocument,
      allowHalfDay: data.allowHalfDay,
      maxDaysPerApplication: data.maxDaysPerApplication ?? null,
      carryForwardEnabled: data.carryForwardEnabled,
      maxCarryForward: data.maxCarryForward ?? null,
      carryForwardExpiryMonths: data.carryForwardExpiryMonths ?? null,
      emergencyThresholdDays: data.emergencyThresholdDays ?? null,
      allowDuringProbation: data.allowDuringProbation ?? true,
      blockedDuringNotice: data.blockedDuringNotice ?? false,
      isCreditBased: data.isCreditBased ?? false,
      entitlementRules: data.entitlementRules,
      creditHourRules: data.creditHourRules ?? [],
      creditExpiryDays: data.creditExpiryDays ?? null,
      sortOrder: data.sortOrder ?? 0,
      description: data.description?.trim() ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const [taken] = await db.select({ id: leaveType.id }).from(leaveType)
      .where(and(eq(leaveType.organizationId, orgId), eq(leaveType.code, row.code))).limit(1);
    if (taken) throw new UserError(`A leave type with the code ${row.code} already exists`);
    await db.insert(leaveType).values(row);
  });
}

export async function updateLeaveType(
  id: string,
  data: Partial<{
    name: string;
    isPaid: boolean;
    requiresDocument: boolean;
    allowHalfDay: boolean;
    maxDaysPerApplication: number | null;
    carryForwardEnabled: boolean;
    maxCarryForward: number | null;
    carryForwardExpiryMonths: number | null;
    emergencyThresholdDays: number | null;
    allowDuringProbation: boolean;
    blockedDuringNotice: boolean;
    isCreditBased: boolean;
    entitlementRules: Array<{ minYears: number; maxYears: number | null; days: number }>;
    creditHourRules: Array<{ minHours: number; maxHours: number | null; days: number }>;
    creditExpiryDays: number | null;
    description: string;
    isActive: boolean;
    sortOrder: number;
    joinMonthCutoffDay: number;
    prorateForNewJoiners: boolean;
  }>,
): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId } = await requireAccess("leave:manage");
    const cutoff = data.joinMonthCutoffDay;
    if (cutoff !== undefined && !(Number.isInteger(cutoff) && cutoff >= 1 && cutoff <= 31))
      throw new UserError("Enter a day of the month from 1 to 31");
    await db
      .update(leaveType)
      .set({ ...data, updatedAt: new Date() })
      .where(and(eq(leaveType.id, id), eq(leaveType.organizationId, orgId)));
  });
}

export async function deleteLeaveType(id: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId } = await requireAccess("leave:manage");
    const used = await db
      .select({ id: leaveApplication.id })
      .from(leaveApplication)
      .where(and(eq(leaveApplication.leaveTypeId, id), eq(leaveApplication.organizationId, orgId)))
      .limit(1);
    if (used.length > 0)
      throw new UserError("Leave type is used in applications. Deactivate it instead.");
    const [credited] = await db.select({ id: leaveCreditRequest.id }).from(leaveCreditRequest)
      .where(and(eq(leaveCreditRequest.leaveTypeId, id), eq(leaveCreditRequest.organizationId, orgId))).limit(1);
    if (credited) throw new UserError("Leave type is used in replacement credit requests. Deactivate it instead.");
    await db
      .delete(leaveType)
      .where(and(eq(leaveType.id, id), eq(leaveType.organizationId, orgId)));
  });
}

export async function seedDefaultLeaveTypes(): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId } = await requireAccess("leave:manage");
    const existing = await db
      .select({ id: leaveType.id })
      .from(leaveType)
      .where(eq(leaveType.organizationId, orgId))
      .limit(1);
    if (existing.length > 0)
      throw new UserError("Leave types already exist. Delete existing ones to re-seed.");

    const defaults = [
      {
        name: "Annual Leave",
        code: "AL",
        isPaid: true,
        requiresDocument: false,
        allowHalfDay: true,
        carryForwardEnabled: true,
        maxCarryForward: 8,
        // Applications giving 2 days' notice or less (i.e. applied for the
        // leave's own start date within 2 days) are auto-labeled Emergency
        // Leave — still drawn from this same Annual Leave balance, not a
        // separate pool. Adjust per org via Leave Types settings.
        emergencyThresholdDays: 2,
        // Common Malaysian SME practice: new hires accrue Annual Leave from
        // day one, but can't actually apply for it until confirmed permanent;
        // it's also the type most commonly restricted during a resignation
        // notice period. Other types below are left unaffected (defaults).
        allowDuringProbation: false,
        blockedDuringNotice: true,
        prorateForNewJoiners: true,
        sortOrder: 1,
        description: "Paid annual leave per Employment Act 1955",
        entitlementRules: [
          { minYears: 0, maxYears: 2, days: 8 },
          { minYears: 2, maxYears: 5, days: 12 },
          { minYears: 5, maxYears: null, days: 16 },
        ],
      },
      {
        name: "Medical/Sick Leave",
        code: "ML",
        isPaid: true,
        requiresDocument: true,
        allowHalfDay: false,
        carryForwardEnabled: false,
        maxCarryForward: null,
        sortOrder: 2,
        description: "Sick leave per Employment Act 1955. MC required.",
        entitlementRules: [
          { minYears: 0, maxYears: 2, days: 14 },
          { minYears: 2, maxYears: 5, days: 18 },
          { minYears: 5, maxYears: null, days: 22 },
        ],
      },
      {
        name: "Hospitalisation Leave",
        code: "HL",
        isPaid: true,
        requiresDocument: true,
        allowHalfDay: false,
        carryForwardEnabled: false,
        maxCarryForward: null,
        sortOrder: 3,
        description: "Hospitalisation leave — total including ML capped at 60 days.",
        entitlementRules: [{ minYears: 0, maxYears: null, days: 60 }],
      },
      {
        name: "Maternity Leave",
        code: "MAT",
        isPaid: true,
        requiresDocument: true,
        allowHalfDay: false,
        carryForwardEnabled: false,
        maxCarryForward: null,
        sortOrder: 4,
        description: "98 days paid maternity leave per Employment Act 1955 (2022 amendment).",
        entitlementRules: [{ minYears: 0, maxYears: null, days: 98 }],
      },
      {
        name: "Paternity Leave",
        code: "PAT",
        isPaid: true,
        requiresDocument: true,
        allowHalfDay: false,
        carryForwardEnabled: false,
        maxCarryForward: null,
        sortOrder: 5,
        description: "7 days paid paternity leave per Employment Act 1955 (2022 amendment).",
        entitlementRules: [{ minYears: 0, maxYears: null, days: 7 }],
      },
      {
        name: "Bereavement Leave",
        code: "BER",
        isPaid: true,
        requiresDocument: false,
        allowHalfDay: false,
        carryForwardEnabled: false,
        maxCarryForward: null,
        maxDaysPerApplication: 3,
        sortOrder: 6,
        description: "3 days paid compassionate/bereavement leave per incident.",
        entitlementRules: [{ minYears: 0, maxYears: null, days: 3 }],
      },
      {
        name: "Replacement Leave",
        code: "REPL",
        isPaid: true,
        requiresDocument: false,
        allowHalfDay: true,
        carryForwardEnabled: false,
        maxCarryForward: null,
        // No application-level cap — a credit request can span a date range,
        // and each date's own contribution is already bounded by the hour
        // tiers below.
        isCreditBased: true,
        sortOrder: 7,
        description: "A day off in exchange for working an off-day or public holiday. Request credit via 'Request Replacement Credit'; once approved, apply for it here like any other leave.",
        // Starts at 0 — balance only grows as leaveCreditRequest rows get
        // approved (leaveEntitlement.earnedDays), not from a tenure tier.
        entitlementRules: [{ minYears: 0, maxYears: null, days: 0 }],
        // Starter thresholds matching common practice: under 4h worked earns
        // nothing, 4-8h counts as half a day, a full 8h+ shift earns a full day.
        creditHourRules: [
          { minHours: 0, maxHours: 4, days: 0 },
          { minHours: 4, maxHours: 8, days: 0.5 },
          { minHours: 8, maxHours: null, days: 1 },
        ],
      },
      {
        name: "Unpaid Leave",
        code: "UPL",
        isPaid: false,
        requiresDocument: false,
        allowHalfDay: false,
        carryForwardEnabled: false,
        maxCarryForward: null,
        sortOrder: 8,
        description: "Unpaid leave at employer discretion.",
        entitlementRules: [{ minYears: 0, maxYears: null, days: 999 }],
      },
    ];

    const rows = defaults.map((d) => ({
      id: nanoid(),
      organizationId: orgId,
      name: d.name,
      code: d.code,
      isPaid: d.isPaid,
      isActive: true,
      requiresDocument: d.requiresDocument,
      allowHalfDay: d.allowHalfDay,
      maxDaysPerApplication: (d as { maxDaysPerApplication?: number }).maxDaysPerApplication ?? null,
      carryForwardEnabled: d.carryForwardEnabled,
      maxCarryForward: d.maxCarryForward ?? null,
      carryForwardExpiryMonths: (d as { carryForwardExpiryMonths?: number }).carryForwardExpiryMonths ?? null,
      emergencyThresholdDays: (d as { emergencyThresholdDays?: number }).emergencyThresholdDays ?? null,
      allowDuringProbation: (d as { allowDuringProbation?: boolean }).allowDuringProbation ?? true,
      blockedDuringNotice: (d as { blockedDuringNotice?: boolean }).blockedDuringNotice ?? false,
      isCreditBased: (d as { isCreditBased?: boolean }).isCreditBased ?? false,
      entitlementRules: d.entitlementRules,
      creditHourRules: (d as { creditHourRules?: Array<{ minHours: number; maxHours: number | null; days: number }> }).creditHourRules ?? [],
      creditExpiryDays: (d as { creditExpiryDays?: number }).creditExpiryDays ?? null,
      sortOrder: d.sortOrder,
      description: d.description,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    await db.insert(leaveType).values(rows);
  });
}

/* =========================
   LEAVE BALANCES
========================= */

// "YYYY-MM-DD" for right now, in local time — same reasoning as every other
// local-date formatter this session: never toISOString(), which converts to
// UTC first and silently shifts the date in any nonzero-offset timezone.
function todayLocalDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Earned-credit balance is computed live from approved leaveCreditRequest
// rows rather than a stored running total — each approval has its own
// expiresOn (set at approval time from the type's creditExpiryDays). Leave
// taken from a credit before it expired stays taken from it; only what was
// left unused lapses. Credits are not tied to a year, so leave of other years
// than `year` (which that year's row doesn't count) comes off `total` here.
async function getEarnedAvailableByType(
  orgId: string,
  userId: string,
  { leaveTypeId, year, asOf }: { leaveTypeId?: string; year: number; asOf: string },
): Promise<Record<string, { total: number; available: number; nextExpiryOn: string | null }>> {
  const rows = await db
    .select({
      leaveTypeId: leaveCreditRequest.leaveTypeId,
      totalDays: leaveCreditRequest.totalDays,
      expiresOn: leaveCreditRequest.expiresOn,
    })
    .from(leaveCreditRequest)
    .where(
      and(
        eq(leaveCreditRequest.organizationId, orgId),
        eq(leaveCreditRequest.userId, userId),
        eq(leaveCreditRequest.status, "APPROVED"),
        leaveTypeId ? eq(leaveCreditRequest.leaveTypeId, leaveTypeId) : undefined,
      ),
    );
  if (rows.length === 0) return {};

  const apps = await db
    .select({ leaveTypeId: leaveApplication.leaveTypeId, date: leaveApplication.startDate, days: leaveApplication.totalDays })
    .from(leaveApplication)
    .where(
      and(
        eq(leaveApplication.organizationId, orgId),
        eq(leaveApplication.userId, userId),
        inArray(leaveApplication.status, ["APPROVED", "PENDING"]),
        inArray(leaveApplication.leaveTypeId, [...new Set(rows.map((r) => r.leaveTypeId))]),
      ),
    );

  const today = todayLocalDate();
  const result: Record<string, { total: number; available: number; nextExpiryOn: string | null }> = {};
  for (const typeId of new Set(rows.map((r) => r.leaveTypeId))) {
    const grants = rows.filter((r) => r.leaveTypeId === typeId).map((r) => ({ days: parseFloat(r.totalDays), expiresOn: r.expiresOn }));
    const takings = apps.filter((a) => a.leaveTypeId === typeId).map((a) => ({ date: a.date, days: parseFloat(a.days) }));
    const otherYears = takings.filter((t) => !t.date.startsWith(`${year}-`)).reduce((sum, t) => sum + t.days, 0);
    const total = grants.reduce((sum, g) => sum + g.days, 0) - otherYears;
    result[typeId] = {
      total,
      available: total - lapsedDays(grants, takings, asOf),
      nextExpiryOn: unusedGrants(grants, takings).find((g) => g.days > 0 && g.expiresOn >= today)?.expiresOn ?? null,
    };
  }
  return result;
}

// Runs fn over items with at most `limit` in flight — many members at once
// without opening hundreds of simultaneous database requests.
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function computeBalances(orgId: string, userId: string): Promise<MyLeaveBalance[]> {
  const year = new Date().getFullYear();
  // These lookups don't depend on each other, so they go out together — each
  // one is a separate network round trip to the database.
  const [types, memberRows] = await Promise.all([
    db
      .select()
      .from(leaveType)
      .where(and(eq(leaveType.organizationId, orgId), eq(leaveType.isActive, true)))
      .orderBy(asc(leaveType.sortOrder)),
    db
      .select()
      .from(member)
      .where(and(eq(member.organizationId, orgId), eq(member.userId, userId), isNull(member.deletedAt)))
      .limit(1),
  ]);

  // Split each type's used/pending by the label actually recorded on each
  // application — a type with emergencyThresholdDays set (normally Annual
  // Leave) draws from one pool but some applications are labeled Emergency
  // Leave, and that split should still be visible per-type.
  const appsQuery = db
    .select({
      leaveTypeId: leaveApplication.leaveTypeId,
      code: leaveApplication.leaveTypeCode,
      name: leaveApplication.leaveTypeName,
      status: leaveApplication.status,
      startDate: leaveApplication.startDate,
      totalDays: leaveApplication.totalDays,
    })
    .from(leaveApplication)
    .where(
      and(
        eq(leaveApplication.organizationId, orgId),
        eq(leaveApplication.userId, userId),
        inArray(leaveApplication.status, ["APPROVED", "PENDING"]),
        gte(leaveApplication.startDate, `${year}-01-01`),
        lte(leaveApplication.startDate, `${year}-12-31`),
      ),
    );

  const [ents, earnedByType, apps] = await Promise.all([
    Promise.all(types.map((type) => ensureEntitlement(orgId, userId, type, year, memberRows[0] ?? null))),
    getEarnedAvailableByType(orgId, userId, { year, asOf: todayLocalDate() }),
    appsQuery,
  ]);

  const setByIds = [...new Set([
    ...ents.map((e) => e.openingBalanceSetBy),
    ...ents.map((e) => e.openingUsedDaysSetBy),
  ].filter((id): id is string => !!id))];
  const nameMap: Record<string, string | null> = {};
  if (setByIds.length > 0) {
    const users = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, setByIds));
    for (const u of users) nameMap[u.id] = u.name;
  }

  const breakdownByType = new Map<string, Map<string, LeaveBalanceBreakdownItem>>();
  for (const a of apps) {
    if (!breakdownByType.has(a.leaveTypeId)) breakdownByType.set(a.leaveTypeId, new Map());
    const byLabel = breakdownByType.get(a.leaveTypeId)!;
    if (!byLabel.has(a.code)) byLabel.set(a.code, { code: a.code, name: a.name, usedDays: "0", pendingDays: "0" });
    const item = byLabel.get(a.code)!;
    if (a.status === "APPROVED") item.usedDays = (parseFloat(item.usedDays) + parseFloat(a.totalDays)).toFixed(2);
    else item.pendingDays = (parseFloat(item.pendingDays) + parseFloat(a.totalDays)).toFixed(2);
  }

  const today = todayLocalDate();
  return types.map((type, i) => {
    const ent = ents[i];
    const takings = apps.filter((a) => a.leaveTypeId === type.id).map((a) => ({ date: a.startDate, days: parseFloat(a.totalDays) }));
    const carryLapsed = lapsedCarry(type, ent, takings, today);
    const earnedInfo = earnedByType[type.id];
    const remaining = remainingDaysOf(ent, carryLapsed, earnedInfo?.available ?? 0);
    const byLabel = breakdownByType.get(type.id);
    const breakdown = byLabel && byLabel.size > 0
      ? [...byLabel.values()].sort((a, b) => (a.code === type.code ? -1 : b.code === type.code ? 1 : 0))
      : [{ code: type.code, name: type.name, usedDays: ent.usedDays, pendingDays: ent.pendingDays }];
    const cutoff = type.carryForwardExpiryMonths ? carryForwardCutoff(type.carryForwardExpiryMonths, ent.year) : null;
    return {
      ...ent,
      leaveTypeName: type.name,
      leaveTypeCode: type.code,
      isPaid: type.isPaid,
      allowHalfDay: type.allowHalfDay,
      emergencyThresholdDays: type.emergencyThresholdDays,
      remainingDays: remaining.toFixed(1),
      earnedDays: (earnedInfo?.total ?? 0).toFixed(2),
      openingBalanceSetByName: ent.openingBalanceSetBy ? nameMap[ent.openingBalanceSetBy] ?? null : null,
      openingUsedDaysSetByName: ent.openingUsedDaysSetBy ? nameMap[ent.openingUsedDaysSetBy] ?? null : null,
      carryForwardExpired: carryLapsed > 0,
      carryForwardLapsed: carryLapsed.toFixed(2),
      carryForwardExpiresOn: cutoff && ymdLocal(cutoff) >= today ? ymdLocal(cutoff) : null,
      earnedExpired: (earnedInfo?.total ?? 0) > (earnedInfo?.available ?? 0),
      earnedNextExpiryOn: earnedInfo?.nextExpiryOn ?? null,
      breakdown,
    };
  });
}

export async function getMyLeaveBalances(): Promise<MyLeaveBalance[]> {
  const { orgId, userId } = await requireAccess("leave:read:own");
  return computeBalances(orgId, userId);
}

export async function getMemberLeaveBalances(userId: string): Promise<MyLeaveBalance[]> {
  const { orgId } = await requireAccess("leave:manage");
  return computeBalances(orgId, userId);
}

// The unused Annual Leave balance that a resigning member's remaining
// notice can be offset against: they stop attending work once this balance
// runs out the tail end of their notice period, even though their official
// last day of employment (computeLastWorkingDay) is later. Identified by
// code "AL" or a name containing "annual" — deliberately NOT by
// blockedDuringNotice, since that flag only governs whether new leave can
// still be *applied for* during notice (a per-member, often-negotiated
// override — see member.leaveBlockedOnNotice) and isn't a reliable stand-in
// for "which type is Annual Leave" (an org may well leave it false while
// still wanting the standard AL-offsets-notice calculation shown here).
// Probationary members return 0 — this org's Annual Leave type may allow
// probationers to apply for it, but the standard "runs out the last few
// days of notice automatically" treatment only makes sense once confirmed.
export async function getAnnualLeaveBalanceForNoticeCalc(userId: string): Promise<number> {
  const { orgId } = await requireAccess("leave:manage");
  const [profileRow] = await db.select({ employmentStatus: profile.employmentStatus })
    .from(profile).where(eq(profile.userId, userId)).limit(1);
  if (profileRow?.employmentStatus === "probation") return 0;
  const balances = await computeBalances(orgId, userId);
  const annualLeave = balances.find((b) =>
    b.leaveTypeCode.toUpperCase() === "AL" || b.leaveTypeName.toLowerCase().includes("annual"),
  );
  if (!annualLeave) return 0;
  return Math.max(0, parseFloat(annualLeave.remainingDays));
}

export async function setOpeningBalance(
  userId: string,
  leaveTypeId: string,
  year: number,
  days: number,
): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId: actorId } = await requireAccess("leave:manage");
    if (!Number.isFinite(days) || days < 0) throw new UserError("Opening balance must be a non-negative number");

    const [type] = await db
      .select()
      .from(leaveType)
      .where(and(eq(leaveType.id, leaveTypeId), eq(leaveType.organizationId, orgId)))
      .limit(1);
    if (!type) throw new UserError("Leave type not found");

    const ent = await ensureEntitlement(orgId, userId, type, year);
    await db
      .update(leaveEntitlement)
      .set({
        openingBalance: days.toFixed(1),
        openingBalanceSetBy: actorId,
        openingBalanceSetAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(leaveEntitlement.id, ent.id));
  });
}

// Days already taken before this system was adopted (e.g. tracked manually
// on paper/Excel for a company rolling this out mid-year) — subtracts from
// remaining, unlike setOpeningBalance above which adds.
export async function setOpeningUsedDays(
  userId: string,
  leaveTypeId: string,
  year: number,
  days: number,
): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId: actorId } = await requireAccess("leave:manage");
    if (!Number.isFinite(days) || days < 0) throw new UserError("Opening used days must be a non-negative number");

    const [type] = await db
      .select()
      .from(leaveType)
      .where(and(eq(leaveType.id, leaveTypeId), eq(leaveType.organizationId, orgId)))
      .limit(1);
    if (!type) throw new UserError("Leave type not found");

    const ent = await ensureEntitlement(orgId, userId, type, year);
    await db
      .update(leaveEntitlement)
      .set({
        openingUsedDays: days.toFixed(1),
        openingUsedDaysSetBy: actorId,
        openingUsedDaysSetAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(leaveEntitlement.id, ent.id));
  });
}

// HR-only — never exposed on the member's own profile page. Drives service-
// years and join-year proration in ensureEntitlement(); pass null to clear
// back to the createdAt fallback.
export async function setMemberHireDate(userId: string, hireDate: string | null): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId } = await requireAccess("leave:manage");
    if (hireDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(hireDate)) {
      throw new UserError("Invalid hire date");
    }
    await db
      .update(member)
      .set({ hireDate })
      .where(
        and(
          eq(member.organizationId, orgId),
          eq(member.userId, userId),
          isNull(member.deletedAt),
        ),
      );
  });
}

// HR-only — pairs with profile.employmentStatus ("resigned"), which HR sets
// separately via setMemberEmploymentStatus. leaveBlockedOnNotice governs
// whether leave types flagged blockedDuringNotice (normally Annual Leave)
// can still be applied for during this specific member's notice period —
// decided case-by-case per resignation, not a blanket org policy.
export async function setMemberNoticeDate(
  userId: string,
  noticeDate: string | null,
  leaveBlockedOnNotice: boolean,
): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId } = await requireAccess("leave:manage");
    if (noticeDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(noticeDate)) {
      throw new UserError("Invalid notice date");
    }
    await db
      .update(member)
      .set({ noticeDate, leaveBlockedOnNotice })
      .where(
        and(
          eq(member.organizationId, orgId),
          eq(member.userId, userId),
          isNull(member.deletedAt),
        ),
      );
  });
}

/* =========================
   NOTICE PERIOD POLICY
   HR-defined notice-period length (days), by employment status x department
   role. Drives the auto-calculated last working day shown against a
   resigning member's notice date (noticeDate + policy days). A missing row
   for a status/role combo means HR hasn't set one yet, not zero days.
========================= */

export type NoticePeriodPolicyRow = typeof noticePeriodPolicy.$inferSelect;

// Readable by anyone who can see the org's members (the computed last
// working day is shown alongside notice date wherever that already is);
// only leave:manage can change the policy itself.
export async function getNoticePeriodPolicies(): Promise<NoticePeriodPolicyRow[]> {
  const { orgId } = await requireAccess("member:read");
  return db
    .select()
    .from(noticePeriodPolicy)
    .where(eq(noticePeriodPolicy.organizationId, orgId));
}

export async function setNoticePeriodPolicy(
  employmentStatus: "probation" | "permanent",
  departmentRole: "member" | "manager",
  noticePeriodDays: number,
): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId } = await requireAccess("leave:manage");
    if (!Number.isFinite(noticePeriodDays) || noticePeriodDays < 0) {
      throw new UserError("Enter a valid, non-negative number of days");
    }
    const [existing] = await db
      .select({ id: noticePeriodPolicy.id })
      .from(noticePeriodPolicy)
      .where(
        and(
          eq(noticePeriodPolicy.organizationId, orgId),
          eq(noticePeriodPolicy.employmentStatus, employmentStatus),
          eq(noticePeriodPolicy.departmentRole, departmentRole),
        ),
      )
      .limit(1);

    if (existing) {
      await db
        .update(noticePeriodPolicy)
        .set({ noticePeriodDays, updatedAt: new Date() })
        .where(eq(noticePeriodPolicy.id, existing.id));
    } else {
      await db.insert(noticePeriodPolicy).values({
        id: nanoid(),
        organizationId: orgId,
        employmentStatus,
        departmentRole,
        noticePeriodDays,
      });
    }
  });
}

/* =========================
   LEAVE APPLICATIONS
========================= */

export async function getMyLeaveApplications(): Promise<LeaveApplicationWithDetails[]> {
  const { orgId, userId } = await requireAccess("leave:read:own");
  const apps = await db
    .select()
    .from(leaveApplication)
    .where(
      and(eq(leaveApplication.organizationId, orgId), eq(leaveApplication.userId, userId)),
    )
    .orderBy(desc(leaveApplication.createdAt));

  if (apps.length === 0) return [];
  const appIds = apps.map((a) => a.id);
  const docs = await db
    .select()
    .from(leaveDocument)
    .where(inArray(leaveDocument.applicationId, appIds));
  const docMap: Record<string, LeaveDocumentRow[]> = {};
  for (const doc of docs) {
    if (!docMap[doc.applicationId]) docMap[doc.applicationId] = [];
    docMap[doc.applicationId].push(doc);
  }

  const userRow = await db
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  const applicantName = userRow[0]?.name ?? null;

  return apps.map((a) => ({
    ...a,
    applicantName,
    documents: docMap[a.id] ?? [],
  }));
}

export async function getPendingApprovals(): Promise<LeaveApplicationWithDetails[]> {
  const { orgId } = await requireAccess("leave:approve");
  const apps = await db
    .select({ app: leaveApplication, applicantName: user.name })
    .from(leaveApplication)
    .leftJoin(user, eq(leaveApplication.userId, user.id))
    .where(
      and(eq(leaveApplication.organizationId, orgId), eq(leaveApplication.status, "PENDING")),
    )
    .orderBy(asc(leaveApplication.startDate));

  if (apps.length === 0) return [];
  const appIds = apps.map((a) => a.app.id);
  const docs = await db
    .select()
    .from(leaveDocument)
    .where(inArray(leaveDocument.applicationId, appIds));
  const docMap: Record<string, LeaveDocumentRow[]> = {};
  for (const doc of docs) {
    if (!docMap[doc.applicationId]) docMap[doc.applicationId] = [];
    docMap[doc.applicationId].push(doc);
  }

  const year = new Date().getFullYear();
  const applicantIds = [...new Set(apps.map((a) => a.app.userId))];
  const balancesByUser = new Map<string, MyLeaveBalance[]>(
    await mapLimit(applicantIds, 4, async (uid) => [uid, await computeBalances(orgId, uid)] as [string, MyLeaveBalance[]]),
  );

  return apps.map(({ app, applicantName }) => {
    const b = app.startDate.slice(0, 4) === String(year)
      ? balancesByUser.get(app.userId)?.find((x) => x.leaveTypeId === app.leaveTypeId)
      : undefined;
    const remaining = b ? parseFloat(b.remainingDays) : 0;
    const used = b ? parseFloat(b.usedDays) + parseFloat(b.openingUsedDays) : 0;
    const pending = b ? parseFloat(b.pendingDays) : 0;
    const balance: ApplicantLeaveBalance | null = b
      ? {
          year,
          totalDays: (remaining + used + pending).toFixed(1),
          usedDays: used.toFixed(1),
          pendingDays: pending.toFixed(1),
          remainingBefore: (remaining + parseFloat(app.totalDays)).toFixed(1),
          remainingDays: remaining.toFixed(1),
        }
      : null;
    return { ...app, applicantName: applicantName ?? null, documents: docMap[app.id] ?? [], balance };
  });
}

/* =========================
   REPORT
========================= */


export type LeaveReportColumn = {
  code: string;
  name: string;
  // Kept for the PDF export's signature; always unset now — emergency leave is
  // counted inside its own type (see LeaveReportRow.emergency), not a column.
  parentCode?: string;
};
export type LeaveReportRow = {
  userId: string;
  memberName: string;
  // type code -> approved days taken in the year (emergency leave included in its type)
  totals: Record<string, string>;
  // type code -> of which recorded as emergency leave (short-notice label)
  emergency: Record<string, string>;
  // type code -> days the member had for the year (entitlement + carry-forward + opening balance)
  entitled: Record<string, string>;
  // approved days per month, by the month the leave starts
  byMonth: number[];
  grandTotal: string;
};

// Leave taken in a year: one row per current member, one column per leave
// type, counting APPROVED applications only. Emergency Leave is a
// short-notice label on another type (normally Annual Leave) drawing on the
// same balance, so it is counted inside that type and shown as "of which
// emergency" — not as a separate column. Each cell can be read against what
// the member had for that type, and the same data is given per month.
export async function getLeaveReport(year?: number): Promise<{
  year: number;
  columns: LeaveReportColumn[];
  rows: LeaveReportRow[];
}> {
  const { orgId } = await requireAccess("leave:read:all");
  const y = year ?? new Date().getFullYear();

  const [types, apps, members, ents] = await Promise.all([
    db
      .select({ id: leaveType.id, code: leaveType.code, name: leaveType.name })
      .from(leaveType)
      .where(and(eq(leaveType.organizationId, orgId), eq(leaveType.isActive, true)))
      .orderBy(asc(leaveType.sortOrder)),
    db
      .select({
        userId: leaveApplication.userId,
        leaveTypeId: leaveApplication.leaveTypeId,
        code: leaveApplication.leaveTypeCode,
        name: leaveApplication.leaveTypeName,
        startDate: leaveApplication.startDate,
        totalDays: leaveApplication.totalDays,
      })
      .from(leaveApplication)
      .where(
        and(
          eq(leaveApplication.organizationId, orgId),
          eq(leaveApplication.status, "APPROVED"),
          gte(leaveApplication.startDate, `${y}-01-01`),
          lte(leaveApplication.startDate, `${y}-12-31`),
        ),
      ),
    db
      .select({ userId: member.userId, name: user.name })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, orgId), isNull(member.deletedAt))),
    db
      .select({
        userId: leaveEntitlement.userId, leaveTypeId: leaveEntitlement.leaveTypeId,
        entitledDays: leaveEntitlement.entitledDays, carryForwardDays: leaveEntitlement.carryForwardDays, openingBalance: leaveEntitlement.openingBalance,
      })
      .from(leaveEntitlement)
      .where(and(eq(leaveEntitlement.organizationId, orgId), eq(leaveEntitlement.year, y))),
  ]);

  // One column per active type; an application whose type has since been
  // deactivated gets a trailing column of its own
  const columns: LeaveReportColumn[] = types.map((t) => ({ code: t.code, name: t.name }));
  const codeOfType = new Map(types.map((t) => [t.id, t.code]));
  for (const a of apps) {
    if (codeOfType.has(a.leaveTypeId)) continue;
    codeOfType.set(a.leaveTypeId, a.code);
    if (!columns.some((c) => c.code === a.code)) columns.push({ code: a.code, name: a.name });
  }

  const rowMap = new Map<string, LeaveReportRow>();
  for (const m of members) {
    rowMap.set(m.userId, { userId: m.userId, memberName: m.name ?? "—", totals: {}, emergency: {}, entitled: {}, byMonth: Array(12).fill(0), grandTotal: "0" });
  }
  const add = (rec: Record<string, string>, k: string, v: number) => { rec[k] = (parseFloat(rec[k] ?? "0") + v).toFixed(2); };
  for (const a of apps) {
    const row = rowMap.get(a.userId);
    if (!row) continue; // a member who has since left
    const code = codeOfType.get(a.leaveTypeId)!;
    const d = parseFloat(a.totalDays);
    add(row.totals, code, d);
    if (a.code !== code) add(row.emergency, code, d); // recorded under a short-notice label of this type
    row.byMonth[parseInt(a.startDate.slice(5, 7), 10) - 1] += d;
  }
  for (const e of ents) {
    const row = rowMap.get(e.userId);
    const code = codeOfType.get(e.leaveTypeId);
    if (!row || !code) continue;
    row.entitled[code] = (parseFloat(e.entitledDays) + parseFloat(e.carryForwardDays) + parseFloat(e.openingBalance)).toFixed(2);
  }
  for (const row of rowMap.values()) {
    row.grandTotal = Object.values(row.totals).reduce((s, v) => s + parseFloat(v), 0).toFixed(2);
  }

  const rows = [...rowMap.values()].sort((a, b) => a.memberName.localeCompare(b.memberName));
  return { year: y, columns, rows };
}

export async function getAllLeaveApplications(filters?: {
  status?: string;
  leaveTypeId?: string;
}): Promise<LeaveApplicationWithDetails[]> {
  const { orgId } = await requireAccess("leave:read:all");
  let query = db
    .select({ app: leaveApplication, applicantName: user.name })
    .from(leaveApplication)
    .leftJoin(user, eq(leaveApplication.userId, user.id))
    .where(eq(leaveApplication.organizationId, orgId))
    .$dynamic();

  if (filters?.status && filters.status !== "ALL") {
    query = query.where(
      and(
        eq(leaveApplication.organizationId, orgId),
        eq(leaveApplication.status, filters.status),
      ),
    );
  }
  const apps = await query.orderBy(desc(leaveApplication.createdAt));
  const appIds = apps.map((a) => a.app.id);
  if (appIds.length === 0) return [];
  const docs = await db
    .select()
    .from(leaveDocument)
    .where(inArray(leaveDocument.applicationId, appIds));
  const docMap: Record<string, LeaveDocumentRow[]> = {};
  for (const doc of docs) {
    if (!docMap[doc.applicationId]) docMap[doc.applicationId] = [];
    docMap[doc.applicationId].push(doc);
  }
  return apps.map(({ app, applicantName }) => ({
    ...app,
    applicantName: applicantName ?? null,
    documents: docMap[app.id] ?? [],
  }));
}

/* =========================
   APPLY / APPROVE / REJECT / CANCEL
========================= */

// Returned (not thrown): production masks the message of an error thrown from a
// server action, so the form couldn't tell the user why a submit was refused.
export type LeaveSubmitResult = { ok: true; id: string } | { ok: false; title: string };

export async function applyForLeave(data: ApplyLeaveInput): Promise<LeaveSubmitResult> {
  try {
    const { orgId, userId, userName } = await requireAccess("leave:apply");
    const id = await createLeaveApplication({ orgId, applicantId: userId, applicantName: userName, data });
    return { ok: true, id };
  } catch (e) {
    return { ok: false, title: userMessage(e) };
  }
}

// What leave starting on `startDate` can draw on: that year's balance, without
// carried or earned days that will have expired unused by then.
async function availableFor(orgId: string, userId: string, type: LeaveTypeRow, startDate: string) {
  const year = parseInt(startDate.slice(0, 4), 10);
  const today = todayLocalDate();
  const asOf = startDate > today ? startDate : today;
  const ent = await ensureEntitlement(orgId, userId, type, year);
  const [takings, earned] = await Promise.all([
    takingsOfYear(orgId, userId, type.id, year),
    getEarnedAvailableByType(orgId, userId, { leaveTypeId: type.id, year, asOf }),
  ]);
  const available = remainingDaysOf(ent, lapsedCarry(type, ent, takings, asOf), earned[type.id]?.available ?? 0);
  return { ent, available };
}

/** Days available for leave starting on a date — for the apply and record forms. null = can't tell. */
export async function getLeaveAvailableOn(leaveTypeId: string, startDate: string, forUserId?: string): Promise<number | null> {
  const session = await getSession();
  const { orgId } = session;
  const userId = forUserId ?? session.userId;
  await requireAccess(userId === session.userId ? "leave:apply" : "leave:record");
  // a half-typed year must not create a balance row
  const year = parseInt(startDate.slice(0, 4), 10);
  const thisYear = new Date().getFullYear();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || year < thisYear - 1 || year > thisYear + 1) return null;
  const [[type], [m]] = await Promise.all([
    db.select().from(leaveType).where(and(eq(leaveType.id, leaveTypeId), eq(leaveType.organizationId, orgId))).limit(1),
    db.select({ id: member.id }).from(member).where(and(eq(member.organizationId, orgId), eq(member.userId, userId), isNull(member.deletedAt))).limit(1),
  ]);
  if (!type || !m) return null;
  return (await availableFor(orgId, userId, type, startDate)).available;
}

/**
 * The one way a leave application comes into being — applied for by the
 * member (PENDING, approvers notified) or recorded for them by an approver
 * (APPROVED on the spot, `recordedBy` set, the member notified). Same rules
 * either way: probation / notice-period / half-day limits, no overlap, and
 * enough balance (leave beyond it is recorded as Unpaid Leave instead).
 */
async function createLeaveApplication(p: {
  orgId: string; applicantId: string; applicantName: string; data: ApplyLeaveInput;
  recordedBy?: { userId: string; name: string };
}): Promise<string> {
  const { orgId, data } = p;
  // The year the leave falls in, not the year it is applied for: approving,
  // rejecting and cancelling find the balance by the same date.
  const year = parseInt(data.startDate.slice(0, 4), 10);
  const userId = p.applicantId;
  const own = !p.recordedBy;
  const who = own ? "you" : p.applicantName;

  const type = await db
    .select()
    .from(leaveType)
    .where(and(eq(leaveType.id, data.leaveTypeId), eq(leaveType.organizationId, orgId)))
    .limit(1);
  if (!type[0] || !type[0].isActive) throw new UserError("Leave type not found or inactive");
  const lt = type[0];

  if (!lt.allowDuringProbation) {
    const [profileRow] = await db
      .select({ employmentStatus: profile.employmentStatus })
      .from(profile)
      .where(eq(profile.userId, userId))
      .limit(1);
    if (profileRow?.employmentStatus === "probation") {
      throw new UserError(`${lt.name} cannot be ${own ? "applied for" : "recorded"} while ${own ? "still" : `${who} is`} on probation`);
    }
  }

  if (lt.blockedDuringNotice) {
    const [memberRow] = await db
      .select({ noticeDate: member.noticeDate, leaveBlockedOnNotice: member.leaveBlockedOnNotice })
      .from(member)
      .where(and(eq(member.organizationId, orgId), eq(member.userId, userId), isNull(member.deletedAt)))
      .limit(1);
    if (memberRow?.noticeDate && memberRow.leaveBlockedOnNotice) {
      throw new UserError(`${lt.name} cannot be ${own ? "applied for during your" : `recorded during ${who}'s`} notice period`);
    }
  }

  if (data.isHalfDay && !lt.allowHalfDay)
    throw new UserError("This leave type does not allow half-day applications");

  const holidays = await holidayDatesBetween(orgId, data.startDate, data.endDate);
  const totalDays = calculateWorkingDays(data.startDate, data.endDate, data.isHalfDay, holidays);
  if (totalDays <= 0) throw new UserError("Selected dates have no working days (weekends and public holidays aren't counted)");

  if (lt.maxDaysPerApplication && totalDays > lt.maxDaysPerApplication) {
    throw new UserError(
      `Maximum ${lt.maxDaysPerApplication} days allowed per application for ${lt.name}`,
    );
  }

  const overlapping = await db
    .select({ id: leaveApplication.id })
    .from(leaveApplication)
    .where(
      and(
        eq(leaveApplication.userId, userId),
        eq(leaveApplication.organizationId, orgId),
        ne(leaveApplication.status, "CANCELLED"),
        ne(leaveApplication.status, "REJECTED"),
        sql`${leaveApplication.startDate} <= ${data.endDate}`,
        sql`${leaveApplication.endDate} >= ${data.startDate}`,
      ),
    )
    .limit(1);
  if (overlapping.length > 0)
    throw new UserError(own ? "You have an existing leave application overlapping these dates" : `${who} already has leave overlapping these dates`);

  const { ent, available } = await availableFor(orgId, userId, lt, data.startDate);
  const used = parseFloat(ent.usedDays);
  const pending = parseFloat(ent.pendingDays);

  if (totalDays > available) {
    throw new UserError(
      `Insufficient ${lt.name} balance. Available: ${available.toFixed(1)} days, Requested: ${totalDays} days${own ? "" : " — record the rest as Unpaid Leave"}`,
    );
  }

  // Emergency Leave isn't a separate balance — it's a short-notice label on
  // whichever type has emergencyThresholdDays set (normally Annual Leave),
  // based on how soon the leave starts relative to today, not how long it
  // runs. leaveTypeId keeps pointing at the real type (lt) so the
  // entitlement above is still what gets debited; only the display
  // name/code recorded on the application changes.
  const noticeDays = calculateNoticeDays(data.startDate);
  const isEmergency = lt.emergencyThresholdDays != null && noticeDays <= lt.emergencyThresholdDays;
  const appliedName = isEmergency ? "Emergency Leave" : lt.name;
  const appliedCode = isEmergency ? "EMERG" : lt.code;

  const applicationNo = await generateApplicationNo(orgId);
  const appId = nanoid();
  const now = new Date();

  // neon-http driver has no transaction support — insert then update
  // sequentially, matching the pattern already used in ledger.ts.
  await db.insert(leaveApplication).values({
    id: appId,
    organizationId: orgId,
    applicationNo,
    userId,
    leaveTypeId: data.leaveTypeId,
    leaveTypeName: appliedName,
    leaveTypeCode: appliedCode,
    startDate: data.startDate,
    endDate: data.endDate,
    totalDays: totalDays.toString(),
    isHalfDay: data.isHalfDay,
    halfDayPeriod: data.halfDayPeriod ?? null,
    reason: data.reason?.trim() ?? null,
    // Recorded by an approver: approved on the spot, by them
    status: own ? "PENDING" : "APPROVED",
    ...(own ? {} : { recordedBy: p.recordedBy!.userId, reviewedBy: p.recordedBy!.userId, reviewedAt: now, reviewComment: "Recorded by HR for the member" }),
    createdAt: now,
    updatedAt: now,
  });
  await db
    .update(leaveEntitlement)
    .set(own
      ? { pendingDays: (pending + totalDays).toFixed(2), updatedAt: now }
      : { usedDays: (used + totalDays).toFixed(2), updatedAt: now })
    .where(eq(leaveEntitlement.id, ent.id));

  const span = `${data.startDate} to ${data.endDate} (${totalDays} day${totalDays !== 1 ? "s" : ""})`;
  if (own) {
    await notifyUsersWithPermission(orgId, "leave:approve", {
      type: "leave:submitted",
      title: `Leave Application: ${appliedName}`,
      body: `${p.applicantName} applied for ${appliedName} from ${span}`,
      link: `/dashboard/human-resources/leave/approvals`,
    });
  } else {
    await notifyUser(orgId, userId, {
      type: "leave:recorded",
      title: `Leave recorded for you: ${appliedName}`,
      body: `${p.recordedBy!.name} recorded ${appliedName} for you from ${span}. Reason: ${data.reason?.trim() ?? "—"}. Contact HR if this is not right.`,
      link: `/dashboard/human-resources/leave`,
    });
  }

  return appId;
}

/**
 * Leave a member took but never applied for in the system (e.g. an MC sent
 * by email) — recorded for them by someone who can approve leave, with the
 * reason. Approved on recording; shows as "Recorded by HR"; the member is
 * notified. Nobody records leave for themselves this way.
 */
export async function recordLeaveForMember(input: ApplyLeaveInput & { userId: string }): Promise<LeaveSubmitResult> {
  try {
    return { ok: true, id: await recordLeaveForMemberOrThrow(input) };
  } catch (e) {
    return { ok: false, title: userMessage(e) };
  }
}

async function recordLeaveForMemberOrThrow(input: ApplyLeaveInput & { userId: string }): Promise<string> {
  const { orgId, userId: actorId, userName } = await requireAccess("leave:record");
  if (input.userId === actorId) throw new UserError("You can't record leave for yourself — apply for it in My Leave");
  if (!input.reason?.trim() || input.reason.trim().length < 5) throw new UserError("Give the reason for recording this leave (e.g. MC sent by email, member did not apply)");
  const [m] = await db.select({ name: user.name }).from(member).innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, orgId), eq(member.userId, input.userId), isNull(member.deletedAt))).limit(1);
  if (!m) throw new UserError("That person isn't a member of this company");
  return createLeaveApplication({
    orgId, applicantId: input.userId, applicantName: m.name ?? "The member", data: input,
    recordedBy: { userId: actorId, name: userName ?? "HR" },
  });
}

/** Members leave can be recorded for, and their balances — for the Record leave form. */
export async function getRecordLeaveOptions(memberId?: string) {
  const { orgId, userId } = await requireAccess("leave:record");
  const [members, types] = await Promise.all([
    db.select({ id: member.userId, name: user.name }).from(member).innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, orgId), isNull(member.deletedAt), ne(member.userId, userId))).orderBy(asc(user.name)),
    db.select({ id: leaveType.id, name: leaveType.name, allowHalfDay: leaveType.allowHalfDay, requiresDocument: leaveType.requiresDocument })
      .from(leaveType).where(and(eq(leaveType.organizationId, orgId), eq(leaveType.isActive, true))).orderBy(asc(leaveType.sortOrder)),
  ]);
  const balances = memberId && memberId !== userId && members.some((x) => x.id === memberId)
    ? (await computeBalances(orgId, memberId)).map((b) => ({ leaveTypeId: b.leaveTypeId, remaining: parseFloat(b.remainingDays) }))
    : [];
  return { members: members.map((x) => ({ id: x.id, name: x.name ?? x.id })), types, balances };
}

export async function approveLeave(appId: string, comment?: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId } = await requireAccess("leave:approve");
    const app = await db
      .select()
      .from(leaveApplication)
      .where(and(eq(leaveApplication.id, appId), eq(leaveApplication.organizationId, orgId)))
      .limit(1);
    if (!app[0]) throw new UserError("Application not found");
    if (app[0].status !== "PENDING") throw new UserError("Only pending applications can be approved");
    await assertSelfActionAllowed(orgId, "leave:approve", app[0].userId, userId, "approve");

    const totalDays = parseFloat(app[0].totalDays);
    const year = new Date(app[0].startDate).getFullYear();

    const ent = await db
      .select()
      .from(leaveEntitlement)
      .where(
        and(
          eq(leaveEntitlement.organizationId, orgId),
          eq(leaveEntitlement.userId, app[0].userId),
          eq(leaveEntitlement.leaveTypeId, app[0].leaveTypeId),
          eq(leaveEntitlement.year, year),
        ),
      )
      .limit(1);
    if (!ent[0]) throw new UserError("Entitlement record not found");

    // neon-http driver has no transaction support — update sequentially.
    await db
      .update(leaveApplication)
      .set({
        status: "APPROVED",
        reviewedBy: userId,
        reviewedAt: new Date(),
        reviewComment: comment?.trim() ?? null,
        updatedAt: new Date(),
      })
      .where(eq(leaveApplication.id, appId));

    const newUsed = parseFloat(ent[0].usedDays) + totalDays;
    const newPending = Math.max(0, parseFloat(ent[0].pendingDays) - totalDays);
    await db
      .update(leaveEntitlement)
      .set({
        usedDays: newUsed.toFixed(2),
        pendingDays: newPending.toFixed(2),
        updatedAt: new Date(),
      })
      .where(eq(leaveEntitlement.id, ent[0].id));

    await notifyUser(orgId, app[0].userId, {
      type: "leave:approved",
      title: `Leave Approved: ${app[0].leaveTypeName}`,
      body: `Your ${app[0].leaveTypeName} from ${app[0].startDate} to ${app[0].endDate} has been approved.${comment ? ` Comment: ${comment}` : ""}`,
      link: `/dashboard/human-resources/leave`,
    });
  });
}

export async function rejectLeave(appId: string, reason: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId } = await requireAccess("leave:approve");
    if (!reason.trim()) throw new UserError("Rejection reason is required");
    const app = await db
      .select()
      .from(leaveApplication)
      .where(and(eq(leaveApplication.id, appId), eq(leaveApplication.organizationId, orgId)))
      .limit(1);
    if (!app[0]) throw new UserError("Application not found");
    if (app[0].status !== "PENDING") throw new UserError("Only pending applications can be rejected");
    await assertSelfActionAllowed(orgId, "leave:approve", app[0].userId, userId, "reject");

    const totalDays = parseFloat(app[0].totalDays);
    const year = new Date(app[0].startDate).getFullYear();
    const ent = await db
      .select()
      .from(leaveEntitlement)
      .where(
        and(
          eq(leaveEntitlement.organizationId, orgId),
          eq(leaveEntitlement.userId, app[0].userId),
          eq(leaveEntitlement.leaveTypeId, app[0].leaveTypeId),
          eq(leaveEntitlement.year, year),
        ),
      )
      .limit(1);

    // neon-http driver has no transaction support — update sequentially.
    await db
      .update(leaveApplication)
      .set({
        status: "REJECTED",
        reviewedBy: userId,
        reviewedAt: new Date(),
        reviewComment: reason.trim(),
        updatedAt: new Date(),
      })
      .where(eq(leaveApplication.id, appId));

    if (ent[0]) {
      const newPending = Math.max(0, parseFloat(ent[0].pendingDays) - totalDays);
      await db
        .update(leaveEntitlement)
        .set({
          pendingDays: newPending.toFixed(2),
          updatedAt: new Date(),
        })
        .where(eq(leaveEntitlement.id, ent[0].id));
    }

    await notifyUser(orgId, app[0].userId, {
      type: "leave:rejected",
      title: `Leave Rejected: ${app[0].leaveTypeName}`,
      body: `Your ${app[0].leaveTypeName} from ${app[0].startDate} to ${app[0].endDate} was rejected. Reason: ${reason}`,
      link: `/dashboard/human-resources/leave`,
    });
  });
}

// Withdraws a PENDING application. Approved leave is not cancelled here: that goes
// through requestLeaveCancellation and an approver.
export async function cancelLeave(appId: string, reason?: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId } = await requireAccess("leave:apply");
    const app = await findApplication(orgId, appId);
    const perms = await getUserPermissions(userId, orgId);
    if (app.userId !== userId && !hasAccess(perms, "leave:approve"))
      throw new UserError("You can only cancel your own applications");
    if (app.status !== "PENDING")
      throw new UserError(app.status === "APPROVED" ? "This leave is already approved — request its cancellation instead" : "Only pending applications can be cancelled");

    const ent = await findEntitlementOf(app);

    // neon-http driver has no transaction support — update sequentially.
    await db
      .update(leaveApplication)
      .set({
        status: "CANCELLED",
        cancelledBy: userId,
        cancelledAt: new Date(),
        cancelReason: reason?.trim() ?? null,
        updatedAt: new Date(),
      })
      .where(eq(leaveApplication.id, appId));

    if (ent) {
      await db
        .update(leaveEntitlement)
        .set({ pendingDays: Math.max(0, parseFloat(ent.pendingDays) - parseFloat(app.totalDays)).toFixed(2), updatedAt: new Date() })
        .where(eq(leaveEntitlement.id, ent.id));
    }
  });
}

async function findApplication(orgId: string, appId: string): Promise<LeaveApplicationRow> {
  const [app] = await db
    .select()
    .from(leaveApplication)
    .where(and(eq(leaveApplication.id, appId), eq(leaveApplication.organizationId, orgId)))
    .limit(1);
  if (!app) throw new UserError("Application not found");
  return app;
}

async function findEntitlementOf(app: LeaveApplicationRow): Promise<LeaveEntitlementRow | undefined> {
  const [ent] = await db
    .select()
    .from(leaveEntitlement)
    .where(
      and(
        eq(leaveEntitlement.organizationId, app.organizationId),
        eq(leaveEntitlement.userId, app.userId),
        eq(leaveEntitlement.leaveTypeId, app.leaveTypeId),
        eq(leaveEntitlement.year, new Date(app.startDate).getFullYear()),
      ),
    )
    .limit(1);
  return ent;
}

/* =========================
   CANCELLING APPROVED LEAVE (request → approver)
========================= */

export type LeaveActionResult = { ok: true } | { ok: false; title: string };

// Errors are returned, not thrown: a thrown server-action message is hidden in production
async function actionResult(run: () => Promise<void>): Promise<LeaveActionResult> {
  try {
    await run();
    revalidatePath("/dashboard/human-resources/leave");
    revalidatePath("/dashboard/human-resources/leave/approvals");
    return { ok: true };
  } catch (e) {
    return { ok: false, title: userMessage(e) };
  }
}

const spanOf = (a: LeaveApplicationRow) => `${a.startDate}${a.startDate !== a.endDate ? ` to ${a.endDate}` : ""}`;

export async function requestLeaveCancellation(appId: string, reason: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId, userName } = await requireAccess("leave:apply");
    if (reason.trim().length < 5) throw new UserError("Give the reason for cancelling this leave");
    const app = await findApplication(orgId, appId);
    if (app.userId !== userId) throw new UserError("You can only cancel your own leave");
    if (app.status !== "APPROVED") throw new UserError("Only approved leave needs a cancellation request");
    if (app.cancelRequestStatus === "PENDING") throw new UserError("A cancellation request is already waiting for approval");

    await db
      .update(leaveApplication)
      .set({
        cancelRequestStatus: "PENDING", cancelRequestedAt: new Date(), cancelReason: reason.trim(),
        cancelReviewedBy: null, cancelReviewedAt: null, cancelReviewComment: null, updatedAt: new Date(),
      })
      .where(eq(leaveApplication.id, appId));

    await notifyUsersWithPermission(orgId, "leave:approve", {
      type: "leave:cancel-requested",
      title: `Leave cancellation request: ${app.leaveTypeName}`,
      body: `${userName} asks to cancel ${app.leaveTypeName} (${app.applicationNo}) ${spanOf(app)}. Reason: ${reason.trim()}`,
      link: `/dashboard/human-resources/leave/approvals`,
    });
  });
}

export async function withdrawLeaveCancellation(appId: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId } = await requireAccess("leave:apply");
    const app = await findApplication(orgId, appId);
    if (app.userId !== userId) throw new UserError("You can only withdraw your own request");
    if (app.cancelRequestStatus !== "PENDING") throw new UserError("There is no cancellation request to withdraw");
    await db
      .update(leaveApplication)
      .set({ cancelRequestStatus: null, cancelRequestedAt: null, cancelReason: null, updatedAt: new Date() })
      .where(and(eq(leaveApplication.id, appId), eq(leaveApplication.cancelRequestStatus, "PENDING")));
  });
}

export async function approveLeaveCancellation(appId: string, comment?: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId } = await requireAccess("leave:approve");
    const app = await findApplication(orgId, appId);
    if (app.status !== "APPROVED" || app.cancelRequestStatus !== "PENDING") throw new UserError("This cancellation request is no longer pending");
    await assertSelfActionAllowed(orgId, "leave:approve", app.userId, userId, "approve");
    const ent = await findEntitlementOf(app);
    const now = new Date();

    // Only the call that flips the request gives the days back
    const done = await db
      .update(leaveApplication)
      .set({
        status: "CANCELLED", cancelRequestStatus: "APPROVED", cancelledBy: app.userId, cancelledAt: now,
        cancelReviewedBy: userId, cancelReviewedAt: now, cancelReviewComment: comment?.trim() || null, updatedAt: now,
      })
      .where(and(eq(leaveApplication.id, appId), eq(leaveApplication.cancelRequestStatus, "PENDING")))
      .returning({ id: leaveApplication.id });
    if (done.length === 0) throw new UserError("This cancellation request is no longer pending");

    if (ent) {
      await db
        .update(leaveEntitlement)
        .set({ usedDays: Math.max(0, parseFloat(ent.usedDays) - parseFloat(app.totalDays)).toFixed(2), updatedAt: now })
        .where(eq(leaveEntitlement.id, ent.id));
    }

    await notifyUser(orgId, app.userId, {
      type: "leave:cancelled",
      title: `Leave cancelled: ${app.leaveTypeName}`,
      body: `Your cancellation of ${app.leaveTypeName} ${spanOf(app)} was approved; the days are back in your balance.${comment?.trim() ? ` Comment: ${comment.trim()}` : ""}`,
      link: `/dashboard/human-resources/leave`,
    });
  });
}

export async function rejectLeaveCancellation(appId: string, reason: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId } = await requireAccess("leave:approve");
    if (!reason.trim()) throw new UserError("Rejection reason is required");
    const app = await findApplication(orgId, appId);
    if (app.cancelRequestStatus !== "PENDING") throw new UserError("This cancellation request is no longer pending");
    await assertSelfActionAllowed(orgId, "leave:approve", app.userId, userId, "reject");
    await db
      .update(leaveApplication)
      .set({ cancelRequestStatus: "REJECTED", cancelReviewedBy: userId, cancelReviewedAt: new Date(), cancelReviewComment: reason.trim(), updatedAt: new Date() })
      .where(and(eq(leaveApplication.id, appId), eq(leaveApplication.cancelRequestStatus, "PENDING")));

    await notifyUser(orgId, app.userId, {
      type: "leave:cancel-rejected",
      title: `Leave cancellation rejected: ${app.leaveTypeName}`,
      body: `Your ${app.leaveTypeName} ${spanOf(app)} stays approved. Reason: ${reason.trim()}`,
      link: `/dashboard/human-resources/leave`,
    });
  });
}

export type LeaveCancellationRequest = LeaveApplicationRow & { applicantName: string | null };

export async function getPendingLeaveCancellations(): Promise<LeaveCancellationRequest[]> {
  const { orgId } = await requireAccess("leave:approve");
  const rows = await db
    .select({ app: leaveApplication, applicantName: user.name })
    .from(leaveApplication)
    .leftJoin(user, eq(leaveApplication.userId, user.id))
    .where(and(eq(leaveApplication.organizationId, orgId), eq(leaveApplication.status, "APPROVED"), eq(leaveApplication.cancelRequestStatus, "PENDING")))
    .orderBy(asc(leaveApplication.startDate));
  return rows.map((r) => ({ ...r.app, applicantName: r.applicantName ?? null }));
}

/* =========================
   REPLACEMENT CREDIT (earn side of credit-based leave types)
========================= */

export type LeaveCreditRequestWithDetails = LeaveCreditRequestRow & {
  applicantName: string | null;
};

async function generateCreditRequestNo(orgId: string): Promise<string> {
  const year = new Date().getFullYear();
  const rows = await db
    .select({ requestNo: leaveCreditRequest.requestNo })
    .from(leaveCreditRequest)
    .where(
      and(
        eq(leaveCreditRequest.organizationId, orgId),
        sql`${leaveCreditRequest.requestNo} LIKE ${`RC-${year}-%`}`,
      ),
    )
    .orderBy(desc(leaveCreditRequest.requestNo));
  let next = 1;
  if (rows.length > 0) {
    const parts = rows[0].requestNo.split("-");
    const num = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(num)) next = num + 1;
  }
  return `RC-${year}-${String(next).padStart(4, "0")}`;
}

export type ReplacementCreditLine = {
  date: string;
  timeFrom: string;
  timeUntil: string;
  reason: string;
};

export type ApplyReplacementCreditInput = {
  leaveTypeId: string;
  dateFrom: string;
  dateUntil: string;
  lines: ReplacementCreditLine[];
};

export async function applyForReplacementCredit(data: ApplyReplacementCreditInput): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId, userName } = await requireAccess("leave:apply");

    const [lt] = await db
      .select()
      .from(leaveType)
      .where(and(eq(leaveType.id, data.leaveTypeId), eq(leaveType.organizationId, orgId)))
      .limit(1);
    if (!lt || !lt.isActive) throw new UserError("Leave type not found or inactive");
    if (!lt.isCreditBased) throw new UserError(`${lt.name} does not accept replacement-credit requests`);

    if (!data.dateFrom || !data.dateUntil) throw new UserError("The dates you worked are required");
    if (new Date(data.dateFrom + "T00:00:00") > new Date(data.dateUntil + "T00:00:00"))
      throw new UserError("The 'from' date must be on or before the 'until' date");
    if (new Date(data.dateUntil + "T00:00:00") > new Date())
      throw new UserError("The worked dates can't be in the future");

    // Server derives the expected date set itself rather than trusting the
    // client's line count — same principle applyForLeave follows for
    // totalDays from startDate/endDate.
    const expectedDates = calcDateRange(data.dateFrom, data.dateUntil);
    const lineDates = data.lines.map((l) => l.date);
    const lineSet = new Set(lineDates);
    if (
      lineDates.length !== expectedDates.length ||
      lineSet.size !== lineDates.length ||
      !expectedDates.every((d) => lineSet.has(d))
    ) {
      throw new UserError("Every date from the worked range must have exactly one entry");
    }

    for (const line of data.lines) {
      if (!line.timeFrom || !line.timeUntil) throw new UserError(`Time in/out is required for ${line.date}`);
      if (line.timeUntil <= line.timeFrom) throw new UserError(`Time until must be after time from for ${line.date}`);
      if (!line.reason?.trim()) throw new UserError(`A reason is required for ${line.date}`);
    }

    // Each date's day-credit is computed here, server-side, from the hours
    // worked against the type's creditHourRules — the client never sends a
    // days value, same principle as totalDays itself.
    const computedLines = data.lines.map((line) => {
      const hours = calcHoursWorked(line.timeFrom, line.timeUntil);
      return { ...line, days: getCreditDaysForHours(lt.creditHourRules, hours) };
    });
    const totalDays = computedLines.reduce((sum, l) => sum + l.days, 0);
    if (lt.maxDaysPerApplication && totalDays > lt.maxDaysPerApplication) {
      throw new UserError(`Maximum ${lt.maxDaysPerApplication} days allowed per credit request for ${lt.name}`);
    }

    // No individual date already backing another non-cancelled/rejected claim.
    const existing = await db
      .select({ workLines: leaveCreditRequest.workLines })
      .from(leaveCreditRequest)
      .where(
        and(
          eq(leaveCreditRequest.userId, userId),
          eq(leaveCreditRequest.organizationId, orgId),
          eq(leaveCreditRequest.leaveTypeId, data.leaveTypeId),
          ne(leaveCreditRequest.status, "CANCELLED"),
          ne(leaveCreditRequest.status, "REJECTED"),
        ),
      );
    const claimedDates = new Set(existing.flatMap((r) => r.workLines.map((l) => l.date)));
    const conflicts = expectedDates.filter((d) => claimedDates.has(d));
    if (conflicts.length > 0) {
      throw new UserError(`You've already claimed replacement credit for: ${conflicts.join(", ")}`);
    }

    const requestNo = await generateCreditRequestNo(orgId);
    const id = nanoid();
    const sortedLines = [...computedLines].sort((a, b) => a.date.localeCompare(b.date));
    await db.insert(leaveCreditRequest).values({
      id,
      organizationId: orgId,
      requestNo,
      userId,
      leaveTypeId: lt.id,
      leaveTypeName: lt.name,
      leaveTypeCode: lt.code,
      dateFrom: data.dateFrom,
      dateUntil: data.dateUntil,
      totalDays: totalDays.toFixed(2),
      workLines: sortedLines.map((l) => ({
        date: l.date,
        timeFrom: l.timeFrom,
        timeUntil: l.timeUntil,
        reason: l.reason.trim(),
        days: l.days,
      })),
      status: "PENDING",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const period = data.dateFrom === data.dateUntil ? data.dateFrom : `${data.dateFrom} to ${data.dateUntil}`;
    await notifyUsersWithPermission(orgId, "leave:approve", {
      type: "leave:credit:submitted",
      title: `Replacement Credit Request: ${lt.name}`,
      body: `${userName} claimed ${totalDays} day(s) of ${lt.name} for working ${period}`,
      link: `/dashboard/human-resources/leave/approvals`,
    });
  });
}

export async function approveReplacementCredit(id: string, comment?: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId } = await requireAccess("leave:approve");
    const [req] = await db
      .select()
      .from(leaveCreditRequest)
      .where(and(eq(leaveCreditRequest.id, id), eq(leaveCreditRequest.organizationId, orgId)))
      .limit(1);
    if (!req) throw new UserError("Request not found");
    if (req.status !== "PENDING") throw new UserError("Only pending requests can be approved");
    await assertSelfActionAllowed(orgId, "leave:approve", req.userId, userId, "approve");

    const [lt] = await db.select().from(leaveType).where(eq(leaveType.id, req.leaveTypeId)).limit(1);
    if (!lt) throw new UserError("Leave type not found");

    // Snapshotted at approval time, not recomputed later — editing the
    // type's creditExpiryDays afterward shouldn't retroactively change
    // already-approved requests. Earned balance is derived live from these
    // per-request expiries (getEarnedAvailableByType), not a pooled counter.
    let expiresOn: string | null = null;
    if (lt.creditExpiryDays != null) {
      const d = new Date();
      d.setDate(d.getDate() + lt.creditExpiryDays);
      expiresOn = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }

    await db
      .update(leaveCreditRequest)
      .set({
        status: "APPROVED",
        reviewedBy: userId,
        reviewedAt: new Date(),
        reviewComment: comment?.trim() ?? null,
        expiresOn,
        updatedAt: new Date(),
      })
      .where(eq(leaveCreditRequest.id, id));

    const period = req.dateFrom === req.dateUntil ? req.dateFrom : `${req.dateFrom} to ${req.dateUntil}`;
    await notifyUser(orgId, req.userId, {
      type: "leave:credit:approved",
      title: `Replacement Credit Approved: ${req.leaveTypeName}`,
      body: `Your claim for ${req.totalDays} day(s) worked ${period} has been approved — your ${req.leaveTypeName} balance has increased.`,
      link: `/dashboard/human-resources/leave`,
    });
  });
}

export async function rejectReplacementCredit(id: string, reason: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId } = await requireAccess("leave:approve");
    if (!reason.trim()) throw new UserError("Rejection reason is required");
    const [req] = await db
      .select()
      .from(leaveCreditRequest)
      .where(and(eq(leaveCreditRequest.id, id), eq(leaveCreditRequest.organizationId, orgId)))
      .limit(1);
    if (!req) throw new UserError("Request not found");
    if (req.status !== "PENDING") throw new UserError("Only pending requests can be rejected");
    await assertSelfActionAllowed(orgId, "leave:approve", req.userId, userId, "reject");

    await db
      .update(leaveCreditRequest)
      .set({
        status: "REJECTED",
        reviewedBy: userId,
        reviewedAt: new Date(),
        reviewComment: reason.trim(),
        updatedAt: new Date(),
      })
      .where(eq(leaveCreditRequest.id, id));

    await notifyUser(orgId, req.userId, {
      type: "leave:credit:rejected",
      title: `Replacement Credit Rejected: ${req.leaveTypeName}`,
      body: `Your claim for ${req.totalDays} day(s) worked ${req.dateFrom === req.dateUntil ? req.dateFrom : `${req.dateFrom} to ${req.dateUntil}`} was rejected. Reason: ${reason.trim()}`,
      link: `/dashboard/human-resources/leave`,
    });
  });
}

// Only while PENDING — nothing's been credited yet, so there's no
// leaveEntitlement effect to undo (unlike cancelLeave, which can reverse an
// APPROVED application). Withdrawing an already-approved credit is a manual
// HR adjustment via Leave Balances, out of scope here.
export async function cancelReplacementCredit(id: string): Promise<LeaveActionResult> {
  return actionResult(async () => {
    const { orgId, userId } = await requireAccess("leave:apply");
    const [req] = await db
      .select()
      .from(leaveCreditRequest)
      .where(and(eq(leaveCreditRequest.id, id), eq(leaveCreditRequest.organizationId, orgId)))
      .limit(1);
    if (!req) throw new UserError("Request not found");
    const perms = await getUserPermissions(userId, orgId);
    if (req.userId !== userId && !hasAccess(perms, "leave:approve"))
      throw new UserError("You can only cancel your own requests");
    if (req.status !== "PENDING") throw new UserError("Only pending requests can be cancelled");

    await db
      .update(leaveCreditRequest)
      .set({ status: "CANCELLED", updatedAt: new Date() })
      .where(eq(leaveCreditRequest.id, id));
  });
}

export async function getMyReplacementCredits(): Promise<LeaveCreditRequestWithDetails[]> {
  const { orgId, userId } = await requireAccess("leave:read:own");
  const reqs = await db
    .select()
    .from(leaveCreditRequest)
    .where(and(eq(leaveCreditRequest.organizationId, orgId), eq(leaveCreditRequest.userId, userId)))
    .orderBy(desc(leaveCreditRequest.createdAt));

  const userRow = await db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1);
  const applicantName = userRow[0]?.name ?? null;
  return reqs.map((r) => ({ ...r, applicantName }));
}

export async function getPendingReplacementCredits(): Promise<LeaveCreditRequestWithDetails[]> {
  const { orgId } = await requireAccess("leave:approve");
  const reqs = await db
    .select({ req: leaveCreditRequest, applicantName: user.name })
    .from(leaveCreditRequest)
    .leftJoin(user, eq(leaveCreditRequest.userId, user.id))
    .where(and(eq(leaveCreditRequest.organizationId, orgId), eq(leaveCreditRequest.status, "PENDING")))
    .orderBy(asc(leaveCreditRequest.dateFrom));

  return reqs.map(({ req, applicantName }) => ({ ...req, applicantName: applicantName ?? null }));
}

/* =========================
   DOCUMENT MANAGEMENT
========================= */

export async function createLeaveDocumentRecord(data: {
  applicationId: string;
  fileName: string;
  fileKey: string;
  fileSize: number;
  mimeType: string;
}): Promise<LeaveDocumentRow> {
  const { orgId, userId } = await getSession();
  const perms = await getUserPermissions(userId, orgId);
  // the member's own documents, or HR attaching one (e.g. the MC for leave they recorded)
  if (!hasAccess(perms, "leave:apply") && !hasAccess(perms, "leave:approve") && !hasAccess(perms, "leave:record")) throw new UserError("You don't have permission to do this");
  const app = await db
    .select()
    .from(leaveApplication)
    .where(
      and(eq(leaveApplication.id, data.applicationId), eq(leaveApplication.organizationId, orgId)),
    )
    .limit(1);
  if (!app[0]) throw new UserError("Application not found");
  const row = {
    id: nanoid(),
    applicationId: data.applicationId,
    organizationId: orgId,
    fileName: data.fileName,
    fileKey: data.fileKey,
    fileSize: data.fileSize,
    mimeType: data.mimeType,
    uploadedBy: userId,
    uploadedAt: new Date(),
  };
  await db.insert(leaveDocument).values(row);
  return row;
}

export async function deleteLeaveDocument(id: string): Promise<string> {
  const { orgId, userId } = await requireAccess("leave:apply");
  const doc = await db
    .select()
    .from(leaveDocument)
    .where(and(eq(leaveDocument.id, id), eq(leaveDocument.organizationId, orgId)))
    .limit(1);
  if (!doc[0]) throw new UserError("Document not found");
  const perms = await getUserPermissions(userId, orgId);
  if (doc[0].uploadedBy !== userId && !hasAccess(perms, "leave:approve"))
    throw new UserError("You don't have permission to do this");
  await db.delete(leaveDocument).where(eq(leaveDocument.id, id));
  return doc[0].fileKey;
}

export async function calculateLeaveDays(
  startDate: string,
  endDate: string,
  isHalfDay: boolean,
): Promise<number> {
  const { orgId } = await getSession();
  return calculateWorkingDays(startDate, endDate, isHalfDay, await holidayDatesBetween(orgId, startDate, endDate));
}

/* =========================
   LEAVE SUMMARY (all members)
========================= */

// One page to review everyone's leave for the current year: each member's
// balance per type (same computation as their own My Leave cards), what
// they took / have pending, their applications, and a few patterns worth a
// look (days per month, leave next to a weekend, emergency leave, short
// notice). Leave reasons stay on the applications themselves.

export type LeaveSummaryApp = {
  id: string; applicationNo: string; leaveTypeName: string; leaveTypeCode: string;
  startDate: string; endDate: string; totalDays: string; isHalfDay: boolean; status: string;
  appliedOn: string; noticeDays: number;
  recordedByHr: boolean; // recorded for the member by an approver, not applied for by them
  acknowledgedAt: string | null; // when the member acknowledged it (recorded leave only)
};

// A replacement-leave claim, as the summary lists it
export type LeaveSummaryCredit = {
  id: string;
  requestNo: string;
  dateFrom: string;
  dateUntil: string;
  totalDays: string;
  reasons: { date: string; reason: string }[];
  status: string;
  appliedOn: string;
  reviewedByName: string | null;
  reviewedOn: string | null;
  reviewComment: string | null;
  expiresOn: string | null;
};

export type LeaveSummaryMember = {
  userId: string;
  name: string;
  balances: { leaveTypeId: string; code: string; name: string; entitled: number; carryForward: number; earned: number; opening: number; used: number; pending: number; remaining: number }[];
  takenDays: number;
  pendingDays: number;
  applications: LeaveSummaryApp[];
  credits: LeaveSummaryCredit[]; // worked this year, still waiting, or still usable
  nextLeave: { startDate: string; endDate: string; leaveTypeName: string } | null;
  byMonth: number[];          // approved days per month (by start date)
  nextToWeekend: number;      // approved applications starting on a Monday or ending on a Friday
  emergency: number;          // approved applications recorded as emergency leave
  shortNotice: number;        // applications made less than 3 days before the leave starts
};

// A moment as its calendar date in Malaysia (YYYY-MM-DD), whatever the server's timezone
const myDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(d);

export async function getLeaveSummary(): Promise<{ year: number; types: { code: string; name: string }[]; members: LeaveSummaryMember[] }> {
  const { orgId } = await requireAccess("leave:summary");
  const year = new Date().getFullYear();
  const today = todayLocalDate();

  const [members, types, apps, credits] = await Promise.all([
    db.select({ userId: member.userId, name: user.name }).from(member).innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, orgId), isNull(member.deletedAt))).orderBy(asc(user.name)),
    db.select({ code: leaveType.code, name: leaveType.name }).from(leaveType)
      .where(and(eq(leaveType.organizationId, orgId), eq(leaveType.isActive, true))).orderBy(asc(leaveType.sortOrder)),
    db.select().from(leaveApplication).where(and(
      eq(leaveApplication.organizationId, orgId),
      gte(leaveApplication.startDate, `${year}-01-01`), lte(leaveApplication.startDate, `${year}-12-31`),
    )).orderBy(asc(leaveApplication.startDate)),
    db.select({ credit: leaveCreditRequest, reviewedByName: user.name }).from(leaveCreditRequest)
      .leftJoin(user, eq(user.id, leaveCreditRequest.reviewedBy))
      .where(eq(leaveCreditRequest.organizationId, orgId)).orderBy(asc(leaveCreditRequest.dateFrom)),
  ]);
  // credits are not tied to a year: also keep older ones that can still be used or are waiting
  const listed = credits.filter(({ credit: c }) =>
    c.dateUntil >= `${year}-01-01` || c.status === "PENDING" || (c.status === "APPROVED" && (c.expiresOn === null || c.expiresOn >= today)));

  const dayOf = (ymd: string) => new Date(`${ymd}T00:00:00`).getDay();
  // Balances for every member, a few at a time instead of one after another
  const balByUser = new Map<string, MyLeaveBalance[]>(
    await mapLimit(members, 4, async (m) => [m.userId, await computeBalances(orgId, m.userId)] as [string, MyLeaveBalance[]]),
  );
  const out: LeaveSummaryMember[] = [];
  for (const m of members) {
    const bal = balByUser.get(m.userId)!;
    const mine = apps.filter((a) => a.userId === m.userId);
    const approved = mine.filter((a) => a.status === "APPROVED");
    const byMonth = Array.from({ length: 12 }, () => 0);
    for (const a of approved) byMonth[parseInt(a.startDate.slice(5, 7), 10) - 1] += parseFloat(a.totalDays);
    const next = approved.find((a) => a.endDate >= today);
    const applications: LeaveSummaryApp[] = mine.map((a) => {
      const applied = myDate(a.createdAt);
      const notice = Math.round((new Date(`${a.startDate}T00:00:00`).getTime() - new Date(`${applied}T00:00:00`).getTime()) / 86_400_000);
      return {
        id: a.id, applicationNo: a.applicationNo, leaveTypeName: a.leaveTypeName, leaveTypeCode: a.leaveTypeCode,
        startDate: a.startDate, endDate: a.endDate, totalDays: a.totalDays, isHalfDay: a.isHalfDay, status: a.status,
        appliedOn: applied, noticeDays: notice, recordedByHr: !!a.recordedBy,
        acknowledgedAt: a.recordedAcknowledgedAt ? myDate(a.recordedAcknowledgedAt) : null,
      };
    });
    out.push({
      userId: m.userId,
      name: m.name ?? m.userId,
      balances: bal.map((b) => ({
        leaveTypeId: b.leaveTypeId, code: b.leaveTypeCode, name: b.leaveTypeName,
        entitled: parseFloat(b.entitledDays), carryForward: parseFloat(b.carryForwardDays) - parseFloat(b.carryForwardLapsed),
        earned: parseFloat((b as { earnedDays?: string }).earnedDays ?? "0"), opening: parseFloat(b.openingBalance) - parseFloat(b.openingUsedDays),
        used: parseFloat(b.usedDays), pending: parseFloat(b.pendingDays), remaining: parseFloat(b.remainingDays),
      })),
      takenDays: approved.reduce((s, a) => s + parseFloat(a.totalDays), 0),
      pendingDays: mine.filter((a) => a.status === "PENDING").reduce((s, a) => s + parseFloat(a.totalDays), 0),
      applications,
      credits: listed.filter(({ credit }) => credit.userId === m.userId).map(({ credit: c, reviewedByName }) => ({
        id: c.id, requestNo: c.requestNo, dateFrom: c.dateFrom, dateUntil: c.dateUntil, totalDays: c.totalDays,
        reasons: c.workLines.map((l) => ({ date: l.date, reason: l.reason })), status: c.status, appliedOn: myDate(c.createdAt),
        reviewedByName, reviewedOn: c.reviewedAt ? myDate(c.reviewedAt) : null, reviewComment: c.reviewComment, expiresOn: c.expiresOn,
      })),
      nextLeave: next ? { startDate: next.startDate, endDate: next.endDate, leaveTypeName: next.leaveTypeName } : null,
      byMonth,
      nextToWeekend: approved.filter((a) => dayOf(a.startDate) === 1 || dayOf(a.endDate) === 5).length,
      emergency: approved.filter((a) => /emergency/i.test(a.leaveTypeName)).length,
      shortNotice: applications.filter((a) => a.status !== "CANCELLED" && !a.recordedByHr && a.noticeDays < 3).length,
    });
  }
  return { year, types, members: out };
}

/* =========================
   RECORDED LEAVE — member acknowledgement
========================= */

export type RecordedLeaveNotice = {
  id: string; applicationNo: string; leaveTypeName: string; startDate: string; endDate: string;
  totalDays: string; isHalfDay: boolean; reason: string | null; recordedByName: string | null; recordedAt: Date;
};

/** Leave HR recorded for the signed-in member that they haven't acknowledged yet — shown on their dashboard. */
export async function getMyRecordedLeaveNotices(): Promise<RecordedLeaveNotice[]> {
  const { orgId, userId } = await getSession();
  const rows = await db.select({ a: leaveApplication, recorder: user.name }).from(leaveApplication)
    .leftJoin(user, eq(user.id, leaveApplication.recordedBy))
    .where(and(eq(leaveApplication.organizationId, orgId), eq(leaveApplication.userId, userId), eq(leaveApplication.status, "APPROVED"),
      isNotNull(leaveApplication.recordedBy), isNull(leaveApplication.recordedAcknowledgedAt)))
    .orderBy(desc(leaveApplication.createdAt));
  return rows.map(({ a, recorder }) => ({
    id: a.id, applicationNo: a.applicationNo, leaveTypeName: a.leaveTypeName, startDate: a.startDate, endDate: a.endDate,
    totalDays: a.totalDays, isHalfDay: a.isHalfDay, reason: a.reason, recordedByName: recorder, recordedAt: a.createdAt,
  }));
}

/** The member confirms they've seen leave recorded for them ("OK, noted") — HR sees when. */
export async function acknowledgeRecordedLeave(appId: string): Promise<{ ok: true } | { ok: false; title: string }> {
  const { orgId, userId } = await getSession();
  const [a] = await db.select({ userId: leaveApplication.userId, recordedBy: leaveApplication.recordedBy, ack: leaveApplication.recordedAcknowledgedAt })
    .from(leaveApplication).where(and(eq(leaveApplication.id, appId), eq(leaveApplication.organizationId, orgId))).limit(1);
  if (!a || a.userId !== userId || !a.recordedBy) return { ok: false, title: "This isn't leave recorded for you" };
  if (!a.ack) await db.update(leaveApplication).set({ recordedAcknowledgedAt: new Date() }).where(eq(leaveApplication.id, appId));
  revalidatePath("/dashboard");
  return { ok: true };
}
