"use client";

import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { ChevronLeftIcon, ChevronRightIcon, PencilIcon, PlusIcon, SettingsIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PageHeader } from "@/components/page-header";
import { cn } from "@/lib/utils";
import { EVENT_KINDS, EVENT_KIND_KEYS, type EventKind } from "@/lib/calendar-kinds";
import {
  createCalendarEvent, deleteCalendarEvent, getCompanyCalendar, setCalendarSharing, updateCalendarEvent,
  type CalendarItem, type CalendarMember, type CompanyCalendar, type EventInput,
} from "@/server/company-calendar";

// ── dates (all "YYYY-MM-DD" text, worked out in UTC so the browser's time zone never shifts a day) ──
const pad = (n: number) => String(n).padStart(2, "0");
const toYmd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const fromYmd = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const addDays = (s: string, n: number) => { const d = fromYmd(s); d.setUTCDate(d.getUTCDate() + n); return toYmd(d); };
const addMonths = (ym: string, n: number) => { const [y, m] = ym.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };
const daysInMonth = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const gridStart = (ym: string) => { const d = fromYmd(`${ym}-01`); return addDays(toYmd(d), -((d.getUTCDay() + 6) % 7)); }; // Monday on or before the 1st
const gridRange = (ym: string) => ({ from: gridStart(ym), to: addDays(gridStart(ym), 41) });
const isWeekend = (s: string) => { const w = fromYmd(s).getUTCDay(); return w === 0 || w === 6; };
const monthLabel = (ym: string) => fromYmd(`${ym}-01`).toLocaleDateString("en-MY", { month: "long", year: "numeric", timeZone: "UTC" });
const dayLabel = (s: string) => fromYmd(s).toLocaleDateString("en-MY", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const covers = (i: CalendarItem, day: string) => i.startDate <= day && i.endDate >= day;

// ── what each thing looks like ──
type Look = "holiday" | "leave" | "travel" | "away" | "wfh" | "info";
const LOOK: Record<Look, { label: string; short: string; chip: string; solid: string; text: string; rank: number }> = {
  holiday: { label: "Public holiday",         short: "H", rank: 0, chip: "bg-rose-100 text-rose-900 dark:bg-rose-950/60 dark:text-rose-200",     solid: "bg-rose-500 text-white",    text: "text-rose-600 dark:text-rose-400" },
  leave:   { label: "On leave",               short: "L", rank: 1, chip: "bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200",  solid: "bg-amber-500 text-white",   text: "text-amber-600 dark:text-amber-400" },
  travel:  { label: "Travelling",             short: "T", rank: 2, chip: "bg-sky-100 text-sky-900 dark:bg-sky-950/60 dark:text-sky-200",          solid: "bg-sky-500 text-white",     text: "text-sky-600 dark:text-sky-400" },
  away:    { label: "Away (event / visit)",   short: "E", rank: 3, chip: "bg-violet-100 text-violet-900 dark:bg-violet-950/60 dark:text-violet-200", solid: "bg-violet-500 text-white", text: "text-violet-600 dark:text-violet-400" },
  wfh:     { label: "Working from home",      short: "W", rank: 4, chip: "bg-teal-100 text-teal-900 dark:bg-teal-950/60 dark:text-teal-200",      solid: "bg-teal-500 text-white",    text: "text-teal-600 dark:text-teal-400" },
  info:    { label: "Meeting / other",        short: "•", rank: 5, chip: "bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200",         solid: "bg-zinc-400 text-white",    text: "text-zinc-500" },
};
function lookOf(i: CalendarItem): Look {
  if (i.kind === "holiday") return "holiday";
  if (i.kind === "leave") return "leave";
  if (i.kind === "travel") return "travel";
  if (i.eventKind === "wfh") return "wfh";
  if (i.eventKind && EVENT_KINDS[i.eventKind].away) return "away";
  return "info";
}
const firstName = (n: string | null) => (n ?? "").split(" ")[0] || "—";
const initials = (n: string) => n.split(" ").filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join("");
const field = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus:ring-1 focus:ring-ring";

type Filters = { org: string; dept: string; q: string; kinds: Record<"leave" | "travel" | "event" | "holiday", boolean>; pending: boolean };

export function CompanyCalendarClient({ initial, holidaysPanel }: { initial: CompanyCalendar; holidaysPanel: React.ReactNode | null }) {
  const [data, setData] = useState(initial);
  const [ym, setYm] = useState(initial.today.slice(0, 7));
  const [busy, startLoad] = useTransition();
  const [filters, setFilters] = useState<Filters>({ org: "", dept: "", q: "", kinds: { leave: true, travel: true, event: true, holiday: true }, pending: true });
  const [dayOpen, setDayOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ item: CalendarItem | null; day: string } | null>(null);
  const [sharingOpen, setSharingOpen] = useState(false);
  const [tab, setTab] = useState("calendar");

  const multiOrg = data.orgs.length > 1;

  function load(next: string) {
    setYm(next);
    startLoad(async () => {
      const { from, to } = gridRange(next);
      const res = await getCompanyCalendar(from, to);
      if ("error" in res) toast.error(res.error); else setData(res);
    });
  }
  const reload = () => load(ym);

  // ── who is shown and what is shown ──
  const departments = useMemo(() => [...new Set(data.members.flatMap((m) => m.departments))].sort(), [data.members]);
  const shownMembers = useMemo(() => data.members.filter((m) =>
    (!filters.org || m.orgIds.includes(filters.org)) &&
    (!filters.dept || m.departments.includes(filters.dept)) &&
    (!filters.q || m.name.toLowerCase().includes(filters.q.toLowerCase()))), [data.members, filters.org, filters.dept, filters.q]);
  const shownIds = useMemo(() => new Set(shownMembers.map((m) => m.userId)), [shownMembers]);
  const personFilter = !!(filters.dept || filters.q);

  const items = useMemo(() => data.items.filter((i) =>
    filters.kinds[i.kind] && (filters.pending || !i.pending) &&
    (!filters.org || i.orgId === filters.org) &&
    (i.userId ? shownIds.has(i.userId) : !personFilter)), [data.items, filters, shownIds, personFilter]);

  // everything that touches one person on one day: their own entries, company-wide events and holidays of their company
  const forMember = (m: CalendarMember, day: string) =>
    items.filter((i) => covers(i, day) && (i.userId === m.userId || (i.userId === null && m.orgIds.includes(i.orgId))))
      .sort((a, b) => LOOK[lookOf(a)].rank - LOOK[lookOf(b)].rank);

  const today = data.today;
  const inRange = today >= data.from && today <= data.to;

  return (
    <div className="p-4 sm:p-6 space-y-5">
      <PageHeader
        title="Company Calendar"
        description="Who is on leave, travelling or away, and what is on — across the company."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!data.canManageSharing || data.groupSize < 2}
              onClick={() => setSharingOpen(true)}
              className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors", data.canManageSharing && data.groupSize > 1 ? "hover:bg-muted" : "cursor-default")}
              title={data.groupSize < 2 ? "This company has no sister companies" : data.canManageSharing ? "Change sharing" : "Only a company calendar admin can change this"}
            >
              <UsersIcon className="h-3.5 w-3.5" />
              {data.groupSize < 2 ? "This company only" : multiOrg ? `Shared across ${data.orgs.length} companies` : "This company only"}
              {data.canManageSharing && data.groupSize > 1 && <SettingsIcon className="h-3 w-3 text-muted-foreground" />}
            </button>
            <Button size="sm" className="gap-1.5" onClick={() => setEditing({ item: null, day: inRange ? today : `${ym}-01` })}>
              <PlusIcon className="h-4 w-4" /> Add entry
            </Button>
          </div>
        }
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="calendar">Calendar</TabsTrigger>
          <TabsTrigger value="board">Team board</TabsTrigger>
          {holidaysPanel && <TabsTrigger value="holidays">Public holidays</TabsTrigger>}
        </TabsList>

        {/* month navigation and filters sit above the two calendar views */}
        {tab !== "holidays" && <>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" className="h-9 w-9" onClick={() => load(addMonths(ym, -1))} aria-label="Previous month"><ChevronLeftIcon className="h-4 w-4" /></Button>
            <div className="min-w-36 text-center text-sm font-semibold">{monthLabel(ym)}</div>
            <Button variant="outline" size="icon" className="h-9 w-9" onClick={() => load(addMonths(ym, 1))} aria-label="Next month"><ChevronRightIcon className="h-4 w-4" /></Button>
            <Button variant="outline" size="sm" className="h-9 ml-1" onClick={() => load(today.slice(0, 7))}>Today</Button>
            {busy && <Spinner className="ml-2 h-4 w-4" />}
          </div>
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <Input value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} placeholder="Find a person" className="h-9 w-40" />
            {multiOrg && (
              <select className={cn(field, "w-auto")} value={filters.org} onChange={(e) => setFilters({ ...filters, org: e.target.value })}>
                <option value="">All companies</option>
                {data.orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            )}
            {departments.length > 0 && (
              <select className={cn(field, "w-auto")} value={filters.dept} onChange={(e) => setFilters({ ...filters, dept: e.target.value })}>
                <option value="">All departments</option>
                {departments.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          {(["leave", "travel", "event", "holiday"] as const).map((k) => (
            <label key={k} className="inline-flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={filters.kinds[k]} onChange={(e) => setFilters({ ...filters, kinds: { ...filters.kinds, [k]: e.target.checked } })} />
              {{ leave: "Leave", travel: "Travel", event: "Events", holiday: "Holidays" }[k]}
            </label>
          ))}
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-muted-foreground">
            <input type="checkbox" checked={filters.pending} onChange={(e) => setFilters({ ...filters, pending: e.target.checked })} />
            Include waiting for approval (dashed)
          </label>
        </div>

        {inRange && <TodayStrip members={shownMembers} forMember={forMember} today={today} onOpen={() => setDayOpen(today)} />}
        </>}

        <TabsContent value="calendar" className={cn(busy && "opacity-60 transition-opacity")}>
          <MonthGrid ym={ym} items={items} today={today} onOpen={setDayOpen} />
        </TabsContent>
        <TabsContent value="board" className={cn(busy && "opacity-60 transition-opacity")}>
          <TeamBoard ym={ym} members={shownMembers} forMember={forMember} today={today} onOpen={setDayOpen} />
        </TabsContent>
        {holidaysPanel && <TabsContent value="holidays">{holidaysPanel}</TabsContent>}
      </Tabs>

      <Legend />

      <DayDialog
        day={dayOpen} items={items} multiOrg={multiOrg} onClose={() => setDayOpen(null)}
        onAdd={(d) => { setDayOpen(null); setEditing({ item: null, day: d }); }}
        onEdit={(i) => { setDayOpen(null); setEditing({ item: i, day: i.startDate }); }}
        onDelete={async (i) => {
          if (!confirm(`Delete "${i.label}"?`)) return;
          const res = await deleteCalendarEvent(i.id.replace("event:", ""));
          if ("error" in res) toast.error(res.error); else { toast.success("Entry deleted"); reload(); }
        }}
      />
      {editing && (
        <EventDialog
          key={editing.item?.id ?? `new-${editing.day}`}
          data={data} item={editing.item} day={editing.day}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }}
        />
      )}
      {sharingOpen && (
        <SharingDialog data={data} onClose={() => setSharingOpen(false)} onSaved={() => { setSharingOpen(false); reload(); }} />
      )}
    </div>
  );
}

// ── today at a glance ──
function TodayStrip({ members, forMember, today, onOpen }: {
  members: CalendarMember[]; forMember: (m: CalendarMember, d: string) => CalendarItem[]; today: string; onOpen: () => void;
}) {
  const rows = members.map((m) => {
    const list = forMember(m, today);
    const main = list.find((i) => lookOf(i) !== "info") ?? null;
    return { m, main, look: main ? lookOf(main) : null };
  });
  const out = rows.filter((r) => r.main && r.look !== "holiday");
  const count = (l: Look) => rows.filter((r) => r.look === l).length;
  const holiday = rows.some((r) => r.look === "holiday");
  const here = rows.length - rows.filter((r) => r.look && r.look !== "info").length;
  return (
    <div className="rounded-xl border bg-card/60 p-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <button type="button" onClick={onOpen} className="text-sm font-semibold hover:underline">Today · {dayLabel(today)}</button>
        {holiday ? (
          <span className="text-xs text-rose-600 dark:text-rose-400">Public holiday</span>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <Stat label="At work" n={here} cls="text-emerald-600 dark:text-emerald-400" />
            <Stat label="On leave" n={count("leave")} cls={LOOK.leave.text} />
            <Stat label="Travelling" n={count("travel")} cls={LOOK.travel.text} />
            <Stat label="Away" n={count("away")} cls={LOOK.away.text} />
            <Stat label="Work from home" n={count("wfh")} cls={LOOK.wfh.text} />
          </div>
        )}
      </div>
      {!holiday && out.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {out.map(({ m, main, look }) => (
            <span key={m.userId} className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs", LOOK[look!].chip, main!.pending && "border border-dashed border-current")}>
              <span className="font-medium">{firstName(m.name)}</span>
              <span className="opacity-80">{main!.label}{main!.detail && look === "leave" ? ` · ${main!.detail}` : ""}</span>
            </span>
          ))}
        </div>
      )}
      {!holiday && out.length === 0 && members.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Everyone shown is at work today.</p>}
    </div>
  );
}
const Stat = ({ label, n, cls }: { label: string; n: number; cls: string }) => (
  <span className="inline-flex items-baseline gap-1"><b className={cn("text-base tabular-nums", cls)}>{n}</b><span className="text-muted-foreground">{label}</span></span>
);

// ── month ──
function MonthGrid({ ym, items, today, onOpen }: { ym: string; items: CalendarItem[]; today: string; onOpen: (d: string) => void }) {
  const start = gridStart(ym);
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const rows = days[35].slice(0, 7) === ym ? 6 : 5; // the sixth week only when it still has days of this month
  return (
    <div className="overflow-hidden rounded-xl border bg-card/60">
      <div className="grid grid-cols-7 border-b bg-muted/40 text-center text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {WEEKDAYS.map((w) => <div key={w} className="py-2">{w}</div>)}
      </div>
      <div className="grid grid-cols-7">
        {days.slice(0, rows * 7).map((d) => {
          const inMonth = d.slice(0, 7) === ym;
          // holidays first, then the rest; the same holiday from several companies is shown once
          const list = items.filter((i) => covers(i, d))
            .sort((a, b) => LOOK[lookOf(a)].rank - LOOK[lookOf(b)].rank)
            .filter((i, idx, arr) => i.kind !== "holiday" || arr.findIndex((x) => x.kind === "holiday" && x.label === i.label) === idx);
          const shown = list.slice(0, 3);
          return (
            <button
              key={d} type="button" onClick={() => onOpen(d)}
              className={cn("min-h-24 border-b border-r p-1.5 text-left align-top transition-colors hover:bg-muted/50 [&:nth-child(7n)]:border-r-0",
                !inMonth && "bg-muted/30 text-muted-foreground/60", isWeekend(d) && inMonth && "bg-muted/20")}
            >
              <div className={cn("mb-1 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs", d === today && "bg-primary font-semibold text-primary-foreground")}>
                {Number(d.slice(8))}
              </div>
              <div className="space-y-0.5">
                {shown.map((i) => (
                  <div key={i.id} className={cn("truncate rounded px-1.5 py-0.5 text-[11px] leading-4", LOOK[lookOf(i)].chip, i.pending && "border border-dashed border-current")}>
                    {i.userId ? <b className="font-semibold">{firstName(i.userName)} </b> : null}{i.label}
                  </div>
                ))}
                {list.length > shown.length && <div className="px-1.5 text-[11px] text-muted-foreground">+{list.length - shown.length} more</div>}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── every member, every day of the month ──
function TeamBoard({ ym, members, forMember, today, onOpen }: {
  ym: string; members: CalendarMember[]; forMember: (m: CalendarMember, d: string) => CalendarItem[]; today: string; onOpen: (d: string) => void;
}) {
  const days = Array.from({ length: daysInMonth(ym) }, (_, i) => `${ym}-${pad(i + 1)}`);
  if (members.length === 0) return <p className="rounded-xl border p-8 text-center text-sm text-muted-foreground">No one matches these filters.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border bg-card/60">
      <table className="w-max min-w-full border-collapse text-xs">
        <thead>
          <tr>
            <th className="sticky left-0 z-10 min-w-44 border-b border-r bg-card px-3 py-2 text-left font-medium text-muted-foreground">Member</th>
            {days.map((d) => (
              <th key={d} className={cn("w-8 min-w-8 border-b px-0 py-1 text-center font-normal", isWeekend(d) && "bg-muted/40", d === today && "bg-primary/10")}>
                <div className="text-[10px] text-muted-foreground">{WEEKDAYS[(fromYmd(d).getUTCDay() + 6) % 7][0]}</div>
                <div className={cn("tabular-nums", d === today && "font-bold text-primary")}>{Number(d.slice(8))}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.userId} className="group">
              <td className="sticky left-0 z-10 border-b border-r bg-card px-3 py-1.5 group-hover:bg-muted">
                <div className="flex items-center gap-2">
                  <Avatar className="h-6 w-6">{m.image && <AvatarImage src={m.image} alt="" />}<AvatarFallback className="text-[10px]">{initials(m.name)}</AvatarFallback></Avatar>
                  <div className="min-w-0"><div className="truncate font-medium">{m.name}</div>{m.departments[0] && <div className="truncate text-[10px] text-muted-foreground">{m.departments.join(", ")}</div>}</div>
                </div>
              </td>
              {days.map((d) => {
                const list = forMember(m, d);
                const main = list[0];
                const look = main ? lookOf(main) : null;
                return (
                  <td key={d} className={cn("border-b p-0.5 text-center", isWeekend(d) && "bg-muted/40", d === today && "bg-primary/10")}>
                    {main && (
                      <button
                        type="button" onClick={() => onOpen(d)}
                        title={list.map((i) => `${LOOK[lookOf(i)].label}: ${i.label}${i.detail ? ` (${i.detail})` : ""}${i.pending ? " — waiting for approval" : ""}`).join("\n")}
                        className={cn("flex h-6 w-full items-center justify-center rounded text-[10px] font-bold",
                          main.pending ? cn("border border-dashed border-current bg-transparent", LOOK[look!].text) : LOOK[look!].solid)}
                      >
                        {LOOK[look!].short}
                      </button>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
      {(Object.keys(LOOK) as Look[]).map((k) => (
        <span key={k} className="inline-flex items-center gap-1.5">
          <span className={cn("inline-flex h-4 w-4 items-center justify-center rounded text-[9px] font-bold", LOOK[k].solid)}>{LOOK[k].short}</span>{LOOK[k].label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5"><span className="inline-block h-4 w-4 rounded border border-dashed border-muted-foreground" />Waiting for approval</span>
    </div>
  );
}

// ── one day, in full ──
function DayDialog({ day, items, multiOrg, onClose, onAdd, onEdit, onDelete }: {
  day: string | null; items: CalendarItem[]; multiOrg: boolean; onClose: () => void;
  onAdd: (d: string) => void; onEdit: (i: CalendarItem) => void; onDelete: (i: CalendarItem) => void;
}) {
  const list = day ? items.filter((i) => covers(i, day)) : [];
  const groups = (Object.keys(LOOK) as Look[]).map((k) => ({ k, rows: list.filter((i) => lookOf(i) === k) })).filter((g) => g.rows.length);
  return (
    <Dialog open={!!day} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{day ? dayLabel(day) : ""}</DialogTitle>
          <DialogDescription>{list.length ? `${list.length} item${list.length === 1 ? "" : "s"}` : "Nothing on this day."}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
          {groups.map(({ k, rows }) => (
            <div key={k}>
              <div className={cn("mb-1.5 text-xs font-semibold uppercase tracking-wide", LOOK[k].text)}>{LOOK[k].label} · {rows.length}</div>
              <ul className="space-y-1">
                {rows.map((i) => (
                  <li key={i.id} className="flex items-start justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium">{i.userName ?? (i.kind === "holiday" ? i.label : `${i.orgName} (everyone)`)}{i.pending && <span className="ml-2 rounded border border-dashed px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">{i.kind === "event" ? "private until approved" : "waiting for approval"}</span>}{i.visibility === "private" && <span className="ml-2 rounded border px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">only you</span>}{i.visibility === "rejected" && <span className="ml-2 rounded border border-destructive/50 px-1.5 py-0.5 text-[10px] font-normal text-destructive">not shared{i.reviewNote ? `: ${i.reviewNote}` : ""}</span>}</div>
                      {(i.userName || i.kind === "event") && <div className="text-xs text-muted-foreground">{i.kind === "event" ? (i.eventKind ? EVENT_KINDS[i.eventKind].label + " · " : "") : ""}{i.label}{i.detail ? ` · ${i.detail}` : ""}</div>}
                      {i.kind === "event" && i.notes && <div className="mt-0.5 text-xs text-muted-foreground">{i.notes}</div>}
                      {i.startDate !== i.endDate && <div className="text-[11px] text-muted-foreground">{fromYmd(i.startDate).toLocaleDateString("en-MY", { day: "numeric", month: "short", timeZone: "UTC" })} – {fromYmd(i.endDate).toLocaleDateString("en-MY", { day: "numeric", month: "short", timeZone: "UTC" })}</div>}
                      {multiOrg && i.kind !== "holiday" && <div className="text-[11px] text-muted-foreground">{i.orgName}</div>}
                    </div>
                    {(i.canEdit || i.canDelete) && (
                      <div className="flex shrink-0 gap-1">
                        {i.canEdit && <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => onEdit(i)} aria-label="Edit"><PencilIcon className="h-3.5 w-3.5" /></Button>}
                        {i.canDelete && <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => onDelete(i)} aria-label="Delete"><Trash2Icon className="h-3.5 w-3.5" /></Button>}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button className="gap-1.5" onClick={() => day && onAdd(day)}><PlusIcon className="h-4 w-4" />Add entry</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── add or edit an entry ──
function EventDialog({ data, item, day, onClose, onSaved }: {
  data: CompanyCalendar; item: CalendarItem | null; day: string; onClose: () => void; onSaved: () => void;
}) {
  const edit = !!item;
  const [f, setF] = useState({
    kind: (item?.eventKind ?? "outstation") as EventKind, title: item?.label ?? "", startDate: item?.startDate ?? day, endDate: item?.endDate ?? day,
    startTime: item?.startTime ?? "", endTime: item?.endTime ?? "", location: "", notes: item?.notes ?? "",
  });
  const [who, setWho] = useState<"me" | "people" | "company">("me");
  const [share, setShare] = useState<"private" | "public">(item && (item.visibility === "public" || item.visibility === "pending") ? "public" : "private");
  // the owner chooses who sees their own entry; an admin editing someone else's leaves it alone
  const ownEntry = edit ? item!.userId === data.viewerId : who === "me";
  const [picked, setPicked] = useState<string[]>([]);
  const [find, setFind] = useState("");
  const [saving, setSaving] = useState(false);
  const mine = data.members.filter((m) => m.orgIds.includes(data.activeOrgId));
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));

  async function save() {
    setSaving(true);
    const input: EventInput = { ...f, visibility: ownEntry ? share : undefined, location: f.location || (item?.detail?.split(" · ").slice(-1)[0] && !item.startTime ? item.detail : null) };
    const res = edit
      ? await updateCalendarEvent(item!.id.replace("event:", ""), input)
      : await createCalendarEvent(input, who === "me" ? { mode: "me" } : who === "company" ? { mode: "company" } : { mode: "people", userIds: picked });
    setSaving(false);
    if ("error" in res) { toast.error(res.error); return; }
    toast.success(
      res.visibility === "pending"
        ? "Sent for approval. It stays private to you until an approver agrees."
        : edit ? "Entry updated" : "Entry added",
    );
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{edit ? "Edit entry" : "Add to the calendar"}</DialogTitle>
          <DialogDescription>Leave, travel and public holidays appear on their own. Use this for everything else: visits, courses, working from home, meetings.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1 text-sm">
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">What is it</span>
            <select className={field} value={f.kind} onChange={(e) => set("kind", e.target.value as EventKind)}>
              {EVENT_KIND_KEYS.map((k) => <option key={k} value={k}>{EVENT_KINDS[k].label}</option>)}
            </select>
          </label>
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">Title</span>
            <Input value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Site visit — Hospital Selayang" maxLength={120} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1"><span className="text-xs text-muted-foreground">From</span><input type="date" className={field} value={f.startDate} onChange={(e) => setF((p) => ({ ...p, startDate: e.target.value, endDate: p.endDate < e.target.value ? e.target.value : p.endDate }))} /></label>
            <label className="block space-y-1"><span className="text-xs text-muted-foreground">To</span><input type="date" className={field} value={f.endDate} min={f.startDate} onChange={(e) => set("endDate", e.target.value)} /></label>
            <label className="block space-y-1"><span className="text-xs text-muted-foreground">Start time (optional)</span><input type="time" className={field} value={f.startTime} onChange={(e) => set("startTime", e.target.value)} /></label>
            <label className="block space-y-1"><span className="text-xs text-muted-foreground">End time (optional)</span><input type="time" className={field} value={f.endTime} onChange={(e) => set("endTime", e.target.value)} /></label>
          </div>
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">Place (optional)</span><Input value={f.location} onChange={(e) => set("location", e.target.value)} placeholder="e.g. Penang" /></label>
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">Notes (optional{ownEntry && share === "private" ? "" : ", everyone can read this"})</span><textarea className={cn(field, "h-16 py-2")} value={f.notes} onChange={(e) => set("notes", e.target.value)} /></label>

          {item?.visibility === "rejected" && (
            <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-xs">
              Not shared with everyone{item.reviewNote ? `: ${item.reviewNote}` : "."} It is private to you.
            </p>
          )}
          {ownEntry && (
            <div className="space-y-2 rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Who can see it</div>
              <label className="flex items-center gap-2"><input type="radio" checked={share === "private"} onChange={() => setShare("private")} />Only me</label>
              <label className="flex items-center gap-2"><input type="radio" checked={share === "public"} onChange={() => setShare("public")} />Everyone{data.canAddForOthers ? "" : " (an approver has to agree first)"}</label>
            </div>
          )}
          {!edit && (
            <div className="space-y-2 rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Who is it for</div>
              <label className="flex items-center gap-2"><input type="radio" checked={who === "me"} onChange={() => setWho("me")} />Me</label>
              {data.canAddForOthers ? (
                <>
                  <label className="flex items-center gap-2"><input type="radio" checked={who === "people"} onChange={() => setWho("people")} />Other people</label>
                  {who === "people" && (
                    <div className="space-y-2 pl-6">
                      <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a person" className="h-8" />
                      <div className="max-h-36 space-y-1 overflow-y-auto">
                        {mine.filter((m) => m.name.toLowerCase().includes(find.toLowerCase())).map((m) => (
                          <label key={m.userId} className="flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={picked.includes(m.userId)} onChange={(e) => setPicked((p) => e.target.checked ? [...p, m.userId] : p.filter((x) => x !== m.userId))} />{m.name}
                          </label>
                        ))}
                      </div>
                      <div className="text-xs text-muted-foreground">{picked.length} chosen</div>
                    </div>
                  )}
                  <label className="flex items-center gap-2"><input type="radio" checked={who === "company"} onChange={() => setWho("company")} />The whole company</label>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">Adding entries for other people or the whole company is for company calendar admins.</p>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving}>{saving ? "Saving…" : edit ? "Save changes" : "Add"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── share with the other companies, or keep separate ──
function SharingDialog({ data, onClose, onSaved }: { data: CompanyCalendar; onClose: () => void; onSaved: () => void }) {
  const [share, setShare] = useState(data.sharing);
  const [all, setAll] = useState(false);
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    const res = await setCalendarSharing(share, all);
    setSaving(false);
    if ("error" in res) { toast.error(res.error); return; }
    toast.success(share ? "Calendar shared across your companies" : `Calendar kept separate${res.updated > 1 ? " in all companies" : ""}`);
    onSaved();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Calendar sharing</DialogTitle>
          <DialogDescription>Choose whether the companies under the same owner can see each other&apos;s leave, trips and events.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div>
              <div className="font-medium">Share this company&apos;s calendar</div>
              <p className="mt-1 text-xs text-muted-foreground">
                {share
                  ? "People here appear on the calendars of the other companies that share too, and you see theirs."
                  : "Only people in this company see this calendar, and this company does not see the others."}
              </p>
            </div>
            <Switch checked={share} onCheckedChange={setShare} />
          </div>
          <p className="text-xs text-muted-foreground">Two companies see each other only when <b>both</b> share. Public holidays stay per company. Leave reasons, trip purposes and costs are never shown here.</p>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Apply to all my companies</label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
