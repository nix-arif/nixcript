"use client";

// The signed-in user's active sessions (each browser / device they are logged in on), with a way to sign out
// the ones they don't recognise.

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { LaptopIcon, SmartphoneIcon, LogOutIcon, ShieldAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

type Row = { id: string; token: string; ipAddress?: string | null; location?: string | null; userAgent?: string | null; createdAt: Date | string; updatedAt: Date | string };

// "Chrome on macOS" from a user agent string
function describe(ua?: string | null): { label: string; mobile: boolean } {
  if (!ua) return { label: "Unknown device", mobile: false };
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\/|CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "an unknown system";
  return { label: `${browser} on ${os}`, mobile: /Android|iPhone|iPad|iPod|Mobile/.test(ua) };
}

function ago(d: Date | string): string {
  const s = Math.max(0, (Date.now() - new Date(d).getTime()) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function ActiveSessionsCard() {
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(() => Promise.all([authClient.listSessions(), authClient.getSession()]).then(([list, mine]) => {
    if (list.error) { toast.error(list.error.message ?? "Could not load sessions"); setRows([]); return; }
    const me = (mine.data?.session ?? null) as Row | null;
    const all = [...(list.data as Row[])];
    if (me && !all.some((r) => r.id === me.id)) all.push(me); // the list can leave this very session out
    setCurrentId(me?.id ?? null);
    setRows(all.sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt)));
  }), []);
  useEffect(() => { void load(); }, [load]);

  async function signOut(row: Row) {
    setBusy(row.id);
    const res = await authClient.revokeSession({ token: row.token });
    setBusy(null);
    if (res.error) return toast.error(res.error.message ?? "Could not sign that session out");
    toast.success("Signed out");
    void load();
  }

  async function signOutOthers() {
    if (!confirm("Sign out every other device? This browser stays signed in.")) return;
    setBusy("others");
    const res = await authClient.revokeOtherSessions();
    setBusy(null);
    if (res.error) return toast.error(res.error.message ?? "Could not sign the others out");
    toast.success("Signed out of all other devices");
    void load();
  }

  const others = (rows ?? []).filter((r) => r.id !== currentId);

  return (
    <section className="mt-6 overflow-hidden rounded-xl border border-border bg-background">
      <div className="flex items-center gap-3 border-b border-border bg-muted/30 px-6 py-4">
        <ShieldAlertIcon className="h-4 w-4 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">Active sessions</h2>
          <p className="text-xs text-muted-foreground">
            Where your account is signed in. If you don&apos;t recognise one, sign it out and change your password.
          </p>
        </div>
        {others.length > 0 && (
          <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={signOutOthers} className="shrink-0 gap-1.5">
            <LogOutIcon className="h-3.5 w-3.5" /> Sign out all other devices
          </Button>
        )}
      </div>

      {rows === null ? (
        <p className="px-6 py-4 text-sm text-muted-foreground">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="px-6 py-4 text-sm text-muted-foreground">No active sessions.</p>
      ) : (
        <ul className="divide-y divide-border">
          {(showAll ? rows : rows.slice(0, 8)).map((r) => {
            const d = describe(r.userAgent);
            const Icon = d.mobile ? SmartphoneIcon : LaptopIcon;
            const isCurrent = r.id === currentId;
            return (
              <li key={r.id} className="flex items-center gap-3 px-6 py-3">
                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {d.label}
                    {isCurrent && <span className="rounded-full border border-green-200 bg-green-50 px-2 py-0.5 text-[10px] font-medium text-green-700 dark:border-green-800 dark:bg-green-900/20 dark:text-green-400">This device</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {r.location ? `${r.location} · ` : ""}{r.ipAddress ? `IP ${r.ipAddress} · ` : ""}Signed in {new Date(r.createdAt).toLocaleString("en-MY", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })} · Last active {ago(r.updatedAt)}
                  </p>
                </div>
                {!isCurrent && (
                  <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => signOut(r)}>
                    {busy === r.id ? "Signing out…" : "Sign out"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {rows && rows.length > 8 && (
        <div className="border-t border-border px-6 py-2">
          <button type="button" onClick={() => setShowAll((v) => !v)} className="text-xs text-primary hover:underline">
            {showAll ? "Show fewer" : `Show all ${rows.length} sessions`}
          </button>
        </div>
      )}
    </section>
  );
}
