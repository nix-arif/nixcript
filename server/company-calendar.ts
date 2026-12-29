"use server";

import { db } from "@/db";
import {
  calendarEvent, calendarSetting, notification, department, leaveApplication, member, memberDepartment,
  organization, publicHoliday, travelForm, travelFormStop, user,
} from "@/db/schema";
import { getCachedSession } from "@/lib/auth/cached-session";
import { assertSelfActionAllowed } from "@/lib/approvals/guard";
import { notifyUsersWithPermission } from "@/server/notifications";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { getOrgGroupIds } from "@/lib/document-number-group";
import { getCalendarVisibleOrgIds } from "@/lib/org/calendar-scope";
import { siblingOrgs } from "@/lib/org/sibling-orgs";
import { isEventKind, type EventKind } from "@/lib/calendar-kinds";
import { UserError, userMessage } from "@/lib/user-error";
import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";

// The company calendar: everyone's leave, trips and events in one place, so it is clear who is
// where. Read-only for leave, trips and holidays (they come from their own screens); events are
// added here. Any member can look; what is shown is limited to what people are happy to share
// with colleagues — leave type but never the reason, destination but never purpose or cost.
//
// Companies under the same owner can share their calendars or keep them separate (calendar_setting;
// see lib/org/calendar-scope.ts). Company-calendar admins are the holders of the public-holiday keys,
// which every Management and HR manager already has.

export type EventVisibility = "private" | "pending" | "public" | "rejected";

export type CalendarItemKind = "leave" | "travel" | "event" | "holiday";

export interface CalendarItem {
  id: string;
  kind: CalendarItemKind;
  userId: string | null; // null = the whole company (holiday, company-wide event)
  userName: string | null;
  orgId: string;
  orgName: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;
  label: string;     // leave type, destination, event title, holiday name
  detail: string | null; // half day, location, time
  pending: boolean;  // waiting for approval
  visibility: EventVisibility | null; // events only: who may see it
  reviewNote: string | null;          // why a share request was turned down
  eventKind: EventKind | null;
  startTime: string | null;
  endTime: string | null;
  notes: string | null;
  canEdit: boolean;
  canDelete: boolean;
}

export interface CalendarMember {
  userId: string;
  name: string;
  image: string | null;
  orgIds: string[];
  departments: string[];
}

export interface CompanyCalendar {
  today: string;
  from: string;
  to: string;
  items: CalendarItem[];
  members: CalendarMember[];
  orgs: { id: string; name: string }[];
  activeOrgId: string;
  viewerId: string;
  groupSize: number;       // companies under the same owner (1 = no choice to make)
  sharing: boolean;        // this company's own setting
  canAddForOthers: boolean;
  canManageSharing: boolean;
}

type Fail = { error: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const kl = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(d);

async function context() {
  const session = await getCachedSession();
  const orgId = session?.session.activeOrganizationId;
  if (!session || !orgId) throw new UserError("You must be signed in to continue");
  const [me] = await db.select({ id: member.id }).from(member)
    .where(and(eq(member.organizationId, orgId), eq(member.userId, session.user.id), isNull(member.deletedAt))).limit(1);
  if (!me) throw new UserError("You are not a member of this company");
  const perms = await getUserPermissions(session.user.id, orgId);
  return { orgId, userId: session.user.id, perms };
}

export async function getCompanyCalendar(from: string, to: string): Promise<CompanyCalendar | Fail> {
  try {
    if (!DATE.test(from) || !DATE.test(to) || to < from) throw new UserError("Choose a valid date range");
    if ((Date.parse(to) - Date.parse(from)) / 86400000 > 70) throw new UserError("That range is too long");
    const { orgId, userId, perms } = await context();
    const visible = await getCalendarVisibleOrgIds(orgId);
    const group = await getOrgGroupIds(orgId);
    const canAdmin = hasAccess(perms, "public-holiday:create");
    const canEditAny = hasAccess(perms, "public-holiday:update");
    const canDeleteAny = hasAccess(perms, "public-holiday:delete");

    const [orgs, leave, trips, events, holidays, people, deptRows, [setting]] = await Promise.all([
      db.select({ id: organization.id, name: organization.name }).from(organization).where(inArray(organization.id, visible)),
      db.select({
        id: leaveApplication.id, userId: leaveApplication.userId, name: user.name, orgId: leaveApplication.organizationId,
        type: leaveApplication.leaveTypeName, start: leaveApplication.startDate, end: leaveApplication.endDate,
        half: leaveApplication.isHalfDay, period: leaveApplication.halfDayPeriod, status: leaveApplication.status,
      })
        .from(leaveApplication)
        .innerJoin(user, eq(user.id, leaveApplication.userId))
        .innerJoin(member, and(eq(member.userId, leaveApplication.userId), eq(member.organizationId, leaveApplication.organizationId), isNull(member.deletedAt)))
        .where(and(inArray(leaveApplication.organizationId, visible), inArray(leaveApplication.status, ["APPROVED", "PENDING"]),
          lte(leaveApplication.startDate, to), gte(leaveApplication.endDate, from))),
      db.select({
        id: travelForm.id, userId: travelForm.userId, name: user.name, orgId: travelForm.organizationId,
        start: travelForm.startDate, end: travelForm.endDate, status: travelForm.status,
      })
        .from(travelForm)
        .innerJoin(user, eq(user.id, travelForm.userId))
        .innerJoin(member, and(eq(member.userId, travelForm.userId), eq(member.organizationId, travelForm.organizationId), isNull(member.deletedAt)))
        .where(and(inArray(travelForm.organizationId, visible), inArray(travelForm.status, ["APPROVED", "PENDING"]),
          lte(travelForm.startDate, to), gte(travelForm.endDate, from))),
      db.select({ e: calendarEvent, name: user.name })
        .from(calendarEvent)
        .leftJoin(user, eq(user.id, calendarEvent.userId))
        .where(and(
          inArray(calendarEvent.organizationId, visible), lte(calendarEvent.startDate, to), gte(calendarEvent.endDate, from),
          // private, waiting and turned-down entries are seen by their owner only
          or(eq(calendarEvent.visibility, "public"), eq(calendarEvent.userId, userId), eq(calendarEvent.createdBy, userId)),
        )),
      db.select().from(publicHoliday).where(and(inArray(publicHoliday.organizationId, visible), gte(publicHoliday.date, from), lte(publicHoliday.date, to))),
      db.select({ userId: member.userId, memberId: member.id, orgId: member.organizationId, role: member.role, name: user.name, image: user.image })
        .from(member).innerJoin(user, eq(user.id, member.userId))
        .where(and(inArray(member.organizationId, visible), isNull(member.deletedAt))),
      db.select({ memberId: memberDepartment.memberId, name: department.name })
        .from(memberDepartment).innerJoin(department, eq(department.id, memberDepartment.departmentId))
        .where(inArray(memberDepartment.organizationId, visible)),
      db.select().from(calendarSetting).where(eq(calendarSetting.organizationId, orgId)).limit(1),
    ]);
    const orgName = new Map(orgs.map((o) => [o.id, o.name]));

    // where each trip is going: the places it stops at, not counting the way back to where it started
    const stops = trips.length
      ? await db.select({ formId: travelFormStop.travelFormId, from: travelFormStop.fromLocation, to: travelFormStop.toLocation })
          .from(travelFormStop).where(inArray(travelFormStop.travelFormId, trips.map((t) => t.id))).orderBy(asc(travelFormStop.sortOrder))
      : [];
    const places = (formId: string) => {
      const legs = stops.filter((s) => s.formId === formId);
      const home = legs[0]?.from?.trim().toLowerCase();
      const out: string[] = [];
      for (const l of legs) {
        const t = l.to?.trim();
        if (t && t.toLowerCase() !== home && !out.includes(t)) out.push(t);
      }
      return out.length ? (out.length > 3 ? `${out.slice(0, 3).join(" → ")} +${out.length - 3}` : out.join(" → ")) : "Travelling";
    };

    const none = { visibility: null, reviewNote: null, eventKind: null, startTime: null, endTime: null, notes: null, canEdit: false, canDelete: false } as const;
    const items: CalendarItem[] = [
      ...leave.map((l): CalendarItem => ({
        ...none, id: `leave:${l.id}`, kind: "leave", userId: l.userId, userName: l.name, orgId: l.orgId, orgName: orgName.get(l.orgId) ?? "",
        startDate: l.start, endDate: l.end, label: l.type ?? "Leave",
        detail: l.half ? `Half day${l.period ? ` (${l.period})` : ""}` : null, pending: l.status === "PENDING",
      })),
      ...trips.map((t): CalendarItem => ({
        ...none, id: `travel:${t.id}`, kind: "travel", userId: t.userId, userName: t.name, orgId: t.orgId, orgName: orgName.get(t.orgId) ?? "",
        startDate: t.start, endDate: t.end, label: places(t.id), detail: null, pending: t.status === "PENDING",
      })),
      ...events.map(({ e, name }): CalendarItem => {
        const mine = e.userId === userId || e.createdBy === userId;
        const own = e.organizationId === orgId;
        return {
          id: `event:${e.id}`, kind: "event", userId: e.userId, userName: name, orgId: e.organizationId, orgName: orgName.get(e.organizationId) ?? "",
          startDate: e.startDate, endDate: e.endDate, label: e.title,
          detail: [e.startTime ? `${e.startTime}${e.endTime ? `–${e.endTime}` : ""}` : null, e.location].filter(Boolean).join(" · ") || null,
          pending: e.visibility === "pending", visibility: asVisibility(e.visibility), reviewNote: e.reviewNote,
          eventKind: isEventKind(e.kind) ? e.kind : "other", startTime: e.startTime, endTime: e.endTime, notes: e.notes,
          canEdit: own && (mine || canEditAny), canDelete: own && (mine || canDeleteAny),
        };
      }),
      ...holidays.map((h): CalendarItem => ({
        ...none, id: `holiday:${h.id}`, kind: "holiday", userId: null, userName: null, orgId: h.organizationId, orgName: orgName.get(h.organizationId) ?? "",
        startDate: h.date, endDate: h.date, label: h.name, detail: null, pending: false,
      })),
    ];

    // people: one row per person even if they belong to several of the companies; leave out
    // stakeholders (read-only outsiders) unless they have something on the calendar
    const withItems = new Set(items.map((i) => i.userId).filter(Boolean));
    const deptByMember = new Map<string, string[]>();
    for (const d of deptRows) deptByMember.set(d.memberId, [...(deptByMember.get(d.memberId) ?? []), d.name]);
    const byUser = new Map<string, CalendarMember>();
    for (const p of people) {
      if (p.role === "stakeholder" && !withItems.has(p.userId)) continue;
      const m = byUser.get(p.userId) ?? { userId: p.userId, name: p.name ?? "—", image: p.image, orgIds: [], departments: [] };
      m.orgIds.push(p.orgId);
      for (const d of deptByMember.get(p.memberId) ?? []) if (!m.departments.includes(d)) m.departments.push(d);
      byUser.set(p.userId, m);
    }

    return {
      today: kl(new Date()), from, to, items,
      members: [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name)),
      orgs: orgs.sort((a, b) => a.name.localeCompare(b.name)), activeOrgId: orgId, viewerId: userId,
      groupSize: group.length, sharing: setting?.shareWithGroup ?? true,
      canAddForOthers: canAdmin, canManageSharing: hasAccess(perms, "public-holiday:update"),
    };
  } catch (e) {
    return { error: userMessage(e) };
  }
}

// ── Events ──────────────────────────────────────────────────────────────────

export interface EventInput {
  kind: string;
  title: string;
  startDate: string;
  endDate: string;
  startTime?: string | null;
  endTime?: string | null;
  location?: string | null;
  notes?: string | null;
  // for your own entries: keep it to yourself, or ask for everyone to see it (needs approval)
  visibility?: "private" | "public";
}

function asVisibility(v: string): EventVisibility {
  return v === "private" || v === "pending" || v === "rejected" ? v : "public";
}

// What an entry's visibility becomes when its owner asks for `wanted`. Company calendar admins may
// publish at once; anyone else's request waits for an approver.
function visibilityFor(wanted: "private" | "public" | undefined, perms: string[]): EventVisibility {
  if (wanted !== "public") return "private";
  return hasAccess(perms, "public-holiday:create") ? "public" : "pending";
}

function cleanEvent(input: EventInput) {
  const title = input.title?.trim();
  if (!title) throw new UserError("Give the entry a title");
  if (title.length > 120) throw new UserError("The title is too long (120 characters at most)");
  if (!isEventKind(input.kind)) throw new UserError("Choose what kind of entry this is");
  if (!DATE.test(input.startDate) || !DATE.test(input.endDate)) throw new UserError("Choose the dates");
  if (input.endDate < input.startDate) throw new UserError("The end date is before the start date");
  const startTime = input.startTime || null, endTime = input.endTime || null;
  if ((startTime && !TIME.test(startTime)) || (endTime && !TIME.test(endTime))) throw new UserError("Times look like 14:30");
  if (endTime && !startTime) throw new UserError("Add a start time as well");
  if (startTime && endTime && input.startDate === input.endDate && endTime <= startTime) throw new UserError("The end time is before the start time");
  return {
    kind: input.kind, title, startDate: input.startDate, endDate: input.endDate, startTime, endTime,
    location: input.location?.trim() || null, notes: input.notes?.trim() || null,
  };
}

// who the entry is for: yourself (anyone), other people or the whole company (company-calendar admins)
export type EventTarget = { mode: "me" } | { mode: "people"; userIds: string[] } | { mode: "company" };

export async function createCalendarEvent(input: EventInput, target: EventTarget): Promise<{ added: number; visibility: EventVisibility } | Fail> {
  try {
    const { orgId, userId, perms } = await context();
    const v = cleanEvent(input);
    let owners: (string | null)[];
    let visibility: EventVisibility = "public"; // entries an admin adds for others are for everyone to see
    if (target.mode === "me") {
      owners = [userId];
      visibility = visibilityFor(input.visibility, perms);
    } else {
      if (!hasAccess(perms, "public-holiday:create")) throw new UserError("Only company calendar admins can add entries for other people or the whole company");
      if (target.mode === "company") {
        owners = [null];
      } else {
        const ids = [...new Set(target.userIds)];
        if (!ids.length) throw new UserError("Choose at least one person");
        const ok = await db.select({ userId: member.userId }).from(member)
          .where(and(eq(member.organizationId, orgId), inArray(member.userId, ids), isNull(member.deletedAt)));
        if (ok.length !== ids.length) throw new UserError("Some of those people are not members of this company");
        owners = ids;
      }
    }
    await db.insert(calendarEvent).values(owners.map((o) => ({ id: nanoid(), organizationId: orgId, userId: o, createdBy: userId, visibility, ...v })));
    if (visibility === "pending") await askApprovers(orgId, userId, v.title);
    return { added: owners.length, visibility };
  } catch (e) {
    return { error: userMessage(e) };
  }
}

async function ownEvent(id: string, action: "edit" | "delete") {
  const { orgId, userId, perms } = await context();
  const [row] = await db.select().from(calendarEvent).where(and(eq(calendarEvent.id, id), eq(calendarEvent.organizationId, orgId)));
  if (!row) throw new UserError("That entry no longer exists");
  const mine = row.userId === userId || row.createdBy === userId;
  if (!mine && !hasAccess(perms, action === "edit" ? "public-holiday:update" : "public-holiday:delete")) {
    throw new UserError("You can only change your own entries");
  }
  return row;
}

async function askApprovers(orgId: string, userId: string, title: string) {
  const [u] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId));
  await notifyUsersWithPermission(orgId, "calendar:approve", {
    type: "calendar:requested",
    title: `Calendar entry to approve: ${title}`,
    body: `${u?.name ?? "A member"} asked to show "${title}" to everyone on the company calendar.`,
    link: "/dashboard/organization/org-calendar/approvals",
  });
}

export async function updateCalendarEvent(id: string, input: EventInput): Promise<{ ok: true; visibility: EventVisibility } | Fail> {
  try {
    const { userId, perms, orgId } = await context();
    const row = await ownEvent(id, "edit");
    const values: Partial<typeof calendarEvent.$inferInsert> = cleanEvent(input);
    // only the owner decides who sees it; an admin fixing someone else's entry leaves that as it is
    const owner = row.userId === userId || row.createdBy === userId;
    let visibility = asVisibility(row.visibility);
    if (owner && input.visibility) {
      visibility = visibilityFor(input.visibility, perms);
      // an entry that was already shared and is edited goes back for approval, so approved text can't be swapped
      Object.assign(values, { visibility, reviewNote: null, reviewedBy: null, reviewedAt: null });
    }
    await db.update(calendarEvent).set(values).where(eq(calendarEvent.id, id));
    if (visibility === "pending" && row.visibility !== "pending") await askApprovers(orgId, userId, String(values.title));
    return { ok: true, visibility };
  } catch (e) {
    return { error: userMessage(e) };
  }
}

export async function deleteCalendarEvent(id: string): Promise<{ ok: true } | Fail> {
  try {
    await ownEvent(id, "delete");
    await db.delete(calendarEvent).where(eq(calendarEvent.id, id));
    return { ok: true };
  } catch (e) {
    return { error: userMessage(e) };
  }
}

// ── Sharing ─────────────────────────────────────────────────────────────────

// Share this company's calendar with the other companies under the same owner, or keep it separate.
// applyToAll also sets every other company the caller may manage.
export async function setCalendarSharing(share: boolean, applyToAll: boolean): Promise<{ updated: number } | Fail> {
  try {
    const { orgId, userId, perms } = await context();
    if (!hasAccess(perms, "public-holiday:update")) throw new UserError("You don't have permission to change the calendar settings");
    const targets = [orgId, ...(applyToAll ? (await siblingOrgs(orgId, userId, "public-holiday:update")).map((o) => o.id) : [])];
    for (const id of targets) {
      await db.insert(calendarSetting).values({ organizationId: id, shareWithGroup: share, updatedBy: userId })
        .onConflictDoUpdate({ target: calendarSetting.organizationId, set: { shareWithGroup: share, updatedBy: userId } });
    }
    return { updated: targets.length };
  } catch (e) {
    return { error: userMessage(e) };
  }
}

// ── Approving entries people want everyone to see ───────────────────────────

export interface CalendarRequest {
  id: string;
  title: string;
  kind: EventKind;
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  notes: string | null;
  requestedBy: string;
  requestedAt: string;
}

export async function getCalendarRequests(): Promise<CalendarRequest[]> {
  const { orgId, perms } = await context();
  if (!hasAccess(perms, "calendar:approve")) return [];
  const rows = await db.select({ e: calendarEvent, name: user.name })
    .from(calendarEvent)
    .leftJoin(user, eq(user.id, sql`coalesce(${calendarEvent.createdBy}, ${calendarEvent.userId})`))
    .where(and(eq(calendarEvent.organizationId, orgId), eq(calendarEvent.visibility, "pending")))
    .orderBy(asc(calendarEvent.createdAt));
  return rows.map(({ e, name }) => ({
    id: e.id, title: e.title, kind: isEventKind(e.kind) ? e.kind : "other", startDate: e.startDate, endDate: e.endDate,
    startTime: e.startTime, endTime: e.endTime, location: e.location, notes: e.notes,
    requestedBy: name ?? "—", requestedAt: e.createdAt.toISOString(),
  }));
}

export async function decideCalendarRequest(id: string, approve: boolean, note?: string): Promise<{ ok: true } | Fail> {
  try {
    const { orgId, userId, perms } = await context();
    if (!hasAccess(perms, "calendar:approve")) throw new UserError("You don't have permission to approve calendar entries");
    const [row] = await db.select().from(calendarEvent).where(and(eq(calendarEvent.id, id), eq(calendarEvent.organizationId, orgId)));
    if (!row) throw new UserError("That entry no longer exists");
    if (row.visibility !== "pending") throw new UserError("This request was already dealt with");
    const reason = note?.trim() || null;
    if (!approve && !reason) throw new UserError("Say why it is not approved, so the member knows");
    const owner = row.createdBy ?? row.userId;
    if (owner) await assertSelfActionAllowed(orgId, "calendar:approve", owner, userId, approve ? "approve" : "reject");
    await db.update(calendarEvent)
      .set({ visibility: approve ? "public" : "rejected", reviewNote: reason, reviewedBy: userId, reviewedAt: new Date() })
      .where(eq(calendarEvent.id, id));
    if (owner) {
      await db.insert(notification).values({
        id: nanoid(), organizationId: orgId, userId: owner,
        type: approve ? "calendar:approved" : "calendar:rejected",
        title: approve ? `Calendar entry shared: ${row.title}` : `Calendar entry not shared: ${row.title}`,
        body: approve ? "Everyone can now see it on the company calendar." : `It stays private to you.${reason ? ` Reason: ${reason}` : ""}`,
        link: "/dashboard/organization/org-calendar", isRead: 0, createdAt: new Date(),
      });
    }
    return { ok: true };
  } catch (e) {
    return { error: userMessage(e) };
  }
}
