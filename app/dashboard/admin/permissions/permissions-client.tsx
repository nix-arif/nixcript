"use client";

import React, { useEffect, useState, useMemo } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { upsertUserPermission, bulkGrantPermissions, bulkRevokePermissions } from "@/server/permissions";
import { ALL_PERMISSIONS, PERMISSION_BUNDLES, bundleRevokeKeys, COST_IMPLIED_BY, type PermissionBundle } from "@/lib/permissions/constants";
import { KEY_GROUP, GROUP_DEFS } from "@/lib/permissions/groups";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { ArrowRightIcon, SearchIcon, ChevronDownIcon, CheckIcon, ShieldIcon, LockIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

// ── All managed permissions ────────────────────────────────────────────────────
// Approval/checker keys (leave:approve, claim:check, etc.) are managed
// exclusively at /dashboard/admin/approvals, not here.

type PermEntry = { key: string; label: string };

const ALL_MANAGED: PermEntry[] = [...ALL_PERMISSIONS];
// counts only what this screen shows (approvals are counted on the Approvals page)
const MANAGED_KEYS = new Set<string>(ALL_MANAGED.map((p) => p.key));

// ── Permission groups ─────────────────────────────────────────────────────────

type PermGroup = { id: string; label: string; perms: PermEntry[] };

const PERM_GROUPS: PermGroup[] = GROUP_DEFS.map((g) => ({
  ...g,
  perms: ALL_MANAGED.filter((p) => KEY_GROUP[p.key] === g.id),
}));

// ── Cost is included with buying ──────────────────────────────────────────────

const VIEW_COST = "purchase-order:view-cost";
const COST_LOCKED_NOTE = "Included with create, edit or approve on requisitions and supplier POs";
/** true while another permission already gives this member cost, so its switch can't be turned off */
const costLocked = (overrides: OverrideMap) => COST_IMPLIED_BY.some((k) => overrides.get(k));

// ── Avatar helpers ────────────────────────────────────────────────────────────

const AVATAR_COLORS = [
  { bg: "#E6F1FB", color: "#185FA5" },
  { bg: "#EAF3DE", color: "#3B6D11" },
  { bg: "#FAEEDA", color: "#854F0B" },
  { bg: "#EEEDFE", color: "#534AB7" },
  { bg: "#FAECE7", color: "#993C1D" },
];
const avatarColor = (i: number) => AVATAR_COLORS[i % AVATAR_COLORS.length];

// ── Types ─────────────────────────────────────────────────────────────────────

type Member = {
  memberId: string;
  userId: string;
  role: string;
  name: string;
  email: string;
  image?: string | null;
  permissions: { key: string; allowed: boolean }[];
};

type OverrideMap = Map<string, boolean>;

// ── MemberList ────────────────────────────────────────────────────────────────

function MemberList({
  members,
  selected,
  onSelect,
}: {
  members: Member[];
  selected: Member | null;
  onSelect: (m: Member) => void;
}) {
  const [search, setSearch] = useState("");
  const filtered = useMemo(
    () =>
      search
        ? members.filter(
            (m) =>
              m.name.toLowerCase().includes(search.toLowerCase()) ||
              m.email.toLowerCase().includes(search.toLowerCase()),
          )
        : members,
    [members, search],
  );

  return (
    <div className="flex flex-col border-r border-border h-full">
      <div className="p-3 border-b border-border shrink-0">
        <div className="relative">
          <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            placeholder="Search members…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full h-8 pl-8 pr-3 text-xs bg-muted/40 border border-border rounded-md focus:outline-none focus:ring-1 focus:ring-primary/30 focus:border-primary"
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
        {filtered.map((m, i) => {
          const av = avatarColor(members.indexOf(m));
          const isSelected = selected?.userId === m.userId;
          const activeCount = m.permissions.filter((p) => p.allowed && MANAGED_KEYS.has(p.key)).length;
          return (
            <button
              key={m.userId}
              onClick={() => onSelect(m)}
              className={cn(
                "w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left transition-colors",
                isSelected
                  ? "bg-primary/10 border border-primary/25"
                  : "border border-transparent hover:bg-muted/50",
              )}
            >
              <div
                className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                style={{ background: av.bg, color: av.color }}
              >
                {m.name.slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium truncate leading-tight lowercase">{m.name}</div>
                <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                  <span
                    className={cn(
                      "text-[10px] px-1.5 rounded font-medium capitalize leading-4",
                      m.role === "owner"
                        ? "bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400"
                        : m.role === "stakeholder"
                          ? "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
                          : "bg-muted text-muted-foreground",
                    )}
                  >
                    {m.role}
                  </span>
                  {activeCount > 0 && (
                    <span className="text-[10px] text-blue-600 dark:text-blue-400 font-medium">
                      {activeCount} active
                    </span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
        {filtered.length === 0 && (
          <p className="text-xs text-muted-foreground text-center py-6">No members found</p>
        )}
      </div>
    </div>
  );
}

// ── AccessPanel ───────────────────────────────────────────────────────────────
// One screen for a member's access, by area: each area's presets (ready-made sets
// that switch several permissions at once) above its single-permission switches.
// Basic Employee Access, which spans areas, sits above them all.

const BASIC_BUNDLE = PERMISSION_BUNDLES.find((b) => b.id === "basic-employee-access")!;
const PERM_LABEL = new Map<string, string>(ALL_MANAGED.map((p) => [p.key, p.label]));

/** The area most of a preset's permissions belong to (its first one on a tie). */
function areaOf(bundle: PermissionBundle): string {
  const counts: Record<string, number> = {};
  for (const k of bundle.permissions) counts[KEY_GROUP[k]] = (counts[KEY_GROUP[k]] ?? 0) + 1;
  return Object.keys(counts).reduce((best, g) => (counts[g] > counts[best] ? g : best), KEY_GROUP[bundle.permissions[0]]);
}
const AREA_PRESETS: Record<string, PermissionBundle[]> = Object.fromEntries(
  PERM_GROUPS.map((g) => [g.id, PERMISSION_BUNDLES.filter((b) => b !== BASIC_BUNDLE && areaOf(b) === g.id)]),
);

function PresetChip({
  bundle,
  activeKeys,
  busy,
  onToggle,
  onPreview,
}: {
  bundle: PermissionBundle;
  activeKeys: ReadonlySet<string>;
  busy: boolean;
  onToggle: (bundle: PermissionBundle, grant: boolean) => void;
  onPreview: (id: string | null) => void;
}) {
  const granted = bundle.permissions.filter((k) => activeKeys.has(k)).length;
  const full = granted === bundle.permissions.length;
  return (
    <button
      type="button"
      aria-pressed={full}
      disabled={busy}
      onClick={() => onToggle(bundle, !full)}
      onMouseEnter={() => onPreview(bundle.id)}
      onMouseLeave={() => onPreview(null)}
      onFocus={() => onPreview(bundle.id)}
      onBlur={() => onPreview(null)}
      title={`${bundle.description}\n\n${full ? "Click to remove" : "Click to give"}:\n${bundle.permissions.map((k) => `• ${PERM_LABEL.get(k) ?? k}`).join("\n")}`}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors disabled:opacity-60 disabled:cursor-wait",
        full
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background hover:border-primary/60 hover:bg-primary/5",
      )}
    >
      {busy ? <Spinner className="size-3" /> : full ? <CheckIcon className="size-3" /> : <PlusIcon className="size-3 text-muted-foreground" />}
      {bundle.label}
      {!full && granted > 0 && (
        <span className="text-[10px] tabular-nums text-muted-foreground">{granted}/{bundle.permissions.length}</span>
      )}
    </button>
  );
}

function AccessPanel({
  member,
  organizationId,
  overrides,
  onChange,
}: {
  member: Member;
  organizationId: string;
  overrides: OverrideMap;
  onChange: (userId: string, updates: { key: string; allowed: boolean }[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [onlyOn, setOnlyOn] = useState(false);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<string | null>(null);
  // Single permissions still saving, with the value being saved, and presets still saving
  const [pendingKeys, setPendingKeys] = useState<Map<string, boolean>>(new Map());
  const [pendingBundles, setPendingBundles] = useState<Set<string>>(new Set());

  const locked = costLocked(overrides);
  const activeKeys = useMemo(() => {
    const keys = new Set([...overrides].filter(([, v]) => v).map(([k]) => k));
    if (locked) keys.add(VIEW_COST);
    return keys;
  }, [overrides, locked]);

  async function save(keys: string[], allowed: boolean, run: () => Promise<{ success: boolean; message?: string }>, done: string) {
    setPendingKeys((m) => { const n = new Map(m); for (const k of keys) n.set(k, allowed); return n; });
    try {
      const res = await run();
      if (res.success) {
        onChange(member.userId, keys.map((key) => ({ key, allowed })));
        toast.success(done);
      } else {
        toast.error(res.message ?? "Failed to update permissions");
      }
    } catch {
      toast.error("Failed to update permissions");
    } finally {
      setPendingKeys((m) => { const n = new Map(m); for (const k of keys) n.delete(k); return n; });
    }
  }

  function toggleKey(key: string, allowed: boolean) {
    save([key], allowed, () => upsertUserPermission(member.userId, organizationId, key, allowed),
      `${PERM_LABEL.get(key) ?? key}: ${allowed ? "on" : "off"}`);
  }

  async function toggleBundle(bundle: PermissionBundle, grant: boolean) {
    const keys: string[] = grant ? bundle.permissions : bundleRevokeKeys(bundle);
    const kept = bundle.permissions.length - keys.length;
    setPendingBundles((prev) => new Set(prev).add(bundle.id));
    await save(keys, grant,
      () => (grant ? bulkGrantPermissions : bulkRevokePermissions)(member.userId, organizationId, keys),
      `${bundle.label} ${grant ? "given" : "removed"}${kept ? ". Basic permissions kept." : ""}`);
    setPendingBundles((prev) => { const n = new Set(prev); n.delete(bundle.id); return n; });
  }
  const bundleBusy = (b: PermissionBundle) => pendingBundles.has(b.id) || b.permissions.some((k) => pendingKeys.has(k));

  // What the filters leave in each area. Searching a preset's name also lists what is in it.
  const q = search.trim().toLowerCase();
  const matchedPresetKeys = new Set<string>(
    q ? PERMISSION_BUNDLES.filter((b) => b.label.toLowerCase().includes(q)).flatMap((b) => b.permissions) : [],
  );
  const areas = PERM_GROUPS.map((g) => {
    const presets = AREA_PRESETS[g.id].filter((b) =>
      (!q || b.label.toLowerCase().includes(q)) && (!onlyOn || b.permissions.every((k) => activeKeys.has(k))),
    );
    const perms = g.perms.filter((p) =>
      (!q || p.key.toLowerCase().includes(q) || p.label.toLowerCase().includes(q) || matchedPresetKeys.has(p.key)) &&
      (!onlyOn || activeKeys.has(p.key) || pendingKeys.has(p.key)),
    );
    return { ...g, presets, shown: perms, on: g.perms.filter((p) => activeKeys.has(p.key)).length };
  }).filter((g) => (!q && !onlyOn) || g.shown.length > 0 || g.presets.length > 0);

  const basicMissing = BASIC_BUNDLE.permissions.filter((k) => !activeKeys.has(k));
  const basicBusy = bundleBusy(BASIC_BUNDLE);
  const previewKeys = new Set<string>(PERMISSION_BUNDLES.find((b) => b.id === preview)?.permissions ?? []);

  return (
    <div>
      {member.role === "owner" ? (
        <p className="px-5 py-2.5 border-b border-border text-xs bg-purple-50 dark:bg-purple-900/20 text-purple-800 dark:text-purple-300">
          Owners always have full access. Changing the switches below has no effect.
        </p>
      ) : member.permissions.length === 0 && overrides.size === 0 ? (
        <p className="px-5 py-2.5 border-b border-border text-xs bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300">
          Nothing is saved for this member yet, so their access follows their department role. Your first change replaces
          that with only what is switched on here: start with Basic Employee Access.
        </p>
      ) : null}

      {/* Basic access */}
      <div className="flex items-start gap-4 px-5 py-4 border-b border-border">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold">{BASIC_BUNDLE.label}</span>
            <span className={cn("text-[11px] tabular-nums", basicMissing.length ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
              {BASIC_BUNDLE.permissions.length - basicMissing.length} of {BASIC_BUNDLE.permissions.length} on
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{BASIC_BUNDLE.description}</p>
          {basicMissing.length > 0 && basicMissing.length < BASIC_BUNDLE.permissions.length && (
            <p className="text-xs mt-1 leading-relaxed">
              <span className="text-muted-foreground">Missing: </span>
              {basicMissing.map((k) => PERM_LABEL.get(k) ?? k).join(", ")}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 mt-0.5">
          {basicBusy && <Spinner className="size-3.5" />}
          <Switch
            aria-label={BASIC_BUNDLE.label}
            checked={basicMissing.length === 0}
            disabled={basicBusy}
            onCheckedChange={(v) => toggleBundle(BASIC_BUNDLE, v)}
          />
        </div>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2 px-5 py-3 border-b border-border">
        <div className="relative flex-1">
          <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            placeholder="Search a permission or preset…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full h-8 pl-8 pr-3 text-xs bg-muted/40 border border-border rounded-md focus:outline-none focus:ring-1 focus:ring-primary/30 focus:border-primary"
          />
        </div>
        <div className="flex rounded-md border border-border p-0.5 shrink-0" role="group" aria-label="Show">
          {([false, true] as const).map((v) => (
            <button
              key={String(v)}
              type="button"
              aria-pressed={onlyOn === v}
              onClick={() => setOnlyOn(v)}
              className={cn("rounded px-2.5 py-1 text-xs", onlyOn === v ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
            >
              {v ? "Switched on" : "All"}
            </button>
          ))}
        </div>
      </div>

      {areas.map((area) => {
        // filtering opens what it finds; otherwise areas open on click
        const open = !!q || onlyOn || opened.has(area.id);
        const given = AREA_PRESETS[area.id].filter((b) => b.permissions.every((k) => activeKeys.has(k)));
        return (
          <div key={area.id} className="border-b border-border last:border-0">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpened((prev) => { const n = new Set(prev); if (n.has(area.id)) n.delete(area.id); else n.add(area.id); return n; })}
              className="w-full flex items-center gap-3 px-5 py-3 hover:bg-muted/40 transition-colors text-left"
            >
              <ChevronDownIcon className={cn("w-4 h-4 text-muted-foreground transition-transform shrink-0", !open && "-rotate-90")} />
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold">{area.label}</span>
                {!open && given.length > 0 && (
                  <span className="block text-[11px] text-muted-foreground truncate">{given.map((b) => b.label).join(" · ")}</span>
                )}
              </span>
              <span className={cn("text-xs tabular-nums shrink-0", area.on ? "font-medium text-primary" : "text-muted-foreground")}>
                {area.on} of {area.perms.length} on
              </span>
            </button>

            {open && (
              <div className="pb-2">
                {area.presets.length > 0 && (
                  <div className="px-5 pb-3 pt-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">Presets</div>
                    <div className="flex flex-wrap gap-1.5">
                      {area.presets.map((b) => (
                        <PresetChip key={b.id} bundle={b} activeKeys={activeKeys} busy={bundleBusy(b)} onToggle={toggleBundle} onPreview={setPreview} />
                      ))}
                    </div>
                  </div>
                )}
                {area.shown.map((p) => {
                  const busy = pendingKeys.has(p.key);
                  const included = p.key === VIEW_COST && locked;
                  // while saving, show the value being saved so the switch responds at once
                  const allowed = included || (busy ? pendingKeys.get(p.key)! : activeKeys.has(p.key));
                  return (
                    <label
                      key={p.key}
                      className={cn(
                        "flex items-center gap-3 px-5 py-2 border-t border-border/40 hover:bg-muted/30 transition-colors",
                        previewKeys.has(p.key) && "shadow-[inset_4px_0_0_var(--primary)]", // marked, without dimming the switch
                        !included && "cursor-pointer",
                      )}
                    >
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm">{p.label}</span>
                        <span className="block text-[10px] font-mono text-muted-foreground">{p.key}</span>
                        {included && (
                          <span className="flex items-center gap-1 text-[11px] text-muted-foreground" title={COST_LOCKED_NOTE}>
                            <LockIcon className="size-2.5" /> included with create / edit / approve
                          </span>
                        )}
                      </span>
                      {busy && <Spinner className="size-3.5 text-muted-foreground" />}
                      <Switch checked={allowed} disabled={included || busy} onCheckedChange={(v) => toggleKey(p.key, v)} />
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      {areas.length === 0 && (
        <div className="py-12 text-center text-sm text-muted-foreground">
          {q ? <>Nothing matches &ldquo;{search}&rdquo;</> : "Nothing is switched on."}
        </div>
      )}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function AccessControlClient({
  members,
  organizationId,
}: {
  members: Member[];
  organizationId: string;
}) {
  // Keep only the id: the member itself is always read from the latest
  // `members` prop, so a re-render with fresh server data can't be shadowed by
  // an old snapshot (switching to another member and back used to show the
  // permissions from before your changes).
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<OverrideMap>(new Map());
  const selected = members.find((m) => m.userId === selectedId) ?? null;

  // Changes saved here that fresh server data may not include yet (several
  // saves can be in flight at once, and the data that comes back after one
  // of them can predate another). They stay on screen until the server's
  // copy shows the same value.
  const localChanges = React.useRef(new Map<string, boolean>());

  // Whenever the server sends fresh data (after a save, or on revisiting the page), show it
  useEffect(() => {
    const m = members.find((x) => x.userId === selectedId);
    const next = new Map((m?.permissions ?? []).map((p) => [p.key, p.allowed] as [string, boolean]));
    for (const [k, v] of localChanges.current) {
      if (next.get(k) === v) localChanges.current.delete(k);
      else next.set(k, v);
    }
    setOverrides(next);
  }, [members, selectedId]);

  // who is on screen now, for a save that finishes after another member was picked
  const selectedRef = React.useRef<string | null>(null);

  function handleSelect(m: Member) {
    localChanges.current.clear();
    selectedRef.current = m.userId;
    setSelectedId(m.userId);
  }

  function handleChange(userId: string, updates: { key: string; allowed: boolean }[]) {
    if (userId !== selectedRef.current) return;
    for (const u of updates) localChanges.current.set(u.key, u.allowed);
    setOverrides((prev) => {
      const next = new Map(prev);
      for (const u of updates) next.set(u.key, u.allowed);
      return next;
    });
  }

  const activeCount = useMemo(
    () => [...overrides].filter(([key, allowed]) => allowed && MANAGED_KEYS.has(key)).length,
    [overrides],
  );

  const selectedIdx = selected ? members.findIndex((m) => m.userId === selected.userId) : -1;
  const av = selectedIdx >= 0 ? avatarColor(selectedIdx) : null;

  return (
    <div className="p-6">
      <PageHeader
        title="Access control"
        description="Choose a member, then give a ready-made preset or switch single permissions on and off. Who checks or approves is set on the Approvals page."
        action={
          <Link href="/dashboard/admin/approvals" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
            Approvals <ArrowRightIcon className="size-3.5" />
          </Link>
        }
      />

      <div className="grid grid-cols-1 md:grid-cols-[256px_1fr] rounded-xl border border-border overflow-hidden md:min-h-[560px]">
        {/* Left — member list */}
        <div className="h-64 border-b border-border overflow-hidden md:contents">
          <MemberList members={members} selected={selected} onSelect={handleSelect} />
        </div>

        {/* Right — detail panel */}
        <div className="flex flex-col min-w-0 min-h-0 overflow-hidden md:border-l border-border">
          {!selected ? (
            <div className="flex flex-col items-center justify-center gap-3 text-muted-foreground h-full py-20">
              <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center">
                <ShieldIcon className="w-5 h-5 text-muted-foreground/50" />
              </div>
              <p className="text-sm font-medium">Select a member</p>
              <p className="text-xs text-center max-w-xs leading-relaxed">
                Choose a member to see and change what they can do.
              </p>
            </div>
          ) : (
            <>
              {/* Member nameplate */}
              <div className="flex items-center gap-3 px-5 py-3 border-b border-border bg-muted/20 shrink-0">
                <div
                  className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                  style={{ background: av!.bg, color: av!.color }}
                >
                  {selected.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold leading-tight lowercase truncate">{selected.name}</div>
                  <div className="text-xs text-muted-foreground truncate">{selected.email}</div>
                </div>
                <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-2 shrink-0">
                  <span
                    className={cn(
                      "text-xs px-2 py-0.5 rounded font-medium capitalize",
                      selected.role === "owner"
                        ? "bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400"
                        : selected.role === "stakeholder"
                          ? "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
                          : "bg-muted text-muted-foreground border border-border",
                    )}
                  >
                    {selected.role}
                  </span>
                  {activeCount > 0 && (
                    <span className="text-xs bg-primary/10 text-primary border border-primary/20 rounded-full px-2.5 py-0.5 font-medium">
                      {activeCount} active
                    </span>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto">
                <AccessPanel
                  key={selected.userId}
                  member={selected}
                  organizationId={organizationId}
                  overrides={overrides}
                  onChange={handleChange}
                />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
