"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PageHeader } from "@/components/page-header";
import { EVENT_KINDS } from "@/lib/calendar-kinds";
import { decideCalendarRequest, type CalendarRequest } from "@/server/company-calendar";

const when = (r: CalendarRequest) => {
  const d = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const days = r.startDate === r.endDate ? d(r.startDate) : `${d(r.startDate)} – ${d(r.endDate)}`;
  return r.startTime ? `${days}, ${r.startTime}${r.endTime ? `–${r.endTime}` : ""}` : days;
};

export function CalendarApprovalsClient({ requests }: { requests: CalendarRequest[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<CalendarRequest | null>(null);
  const [note, setNote] = useState("");

  async function decide(r: CalendarRequest, approve: boolean, why?: string) {
    setBusy(r.id);
    const res = await decideCalendarRequest(r.id, approve, why);
    setBusy(null);
    if ("error" in res) return toast.error(res.error);
    toast.success(approve ? "Shared with everyone" : "Kept private");
    setRejecting(null);
    setNote("");
    router.refresh();
  }

  return (
    <div className="p-6">
      <PageHeader
        title="Calendar approvals"
        description="Members keep calendar entries private by default. These are the ones they asked to show to everyone."
      />
      {requests.length === 0 ? (
        <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">Nothing is waiting for approval.</div>
      ) : (
        <ul className="space-y-3">
          {requests.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4">
              <div className="min-w-0 space-y-0.5 text-sm">
                <div className="font-medium">{r.title}</div>
                <div className="text-muted-foreground">{EVENT_KINDS[r.kind].label} · {when(r)}{r.location ? ` · ${r.location}` : ""}</div>
                {r.notes && <div className="text-muted-foreground">{r.notes}</div>}
                <div className="text-xs text-muted-foreground">Asked by {r.requestedBy}</div>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button variant="outline" size="sm" disabled={busy === r.id} onClick={() => setRejecting(r)}>Keep private</Button>
                <Button size="sm" disabled={busy === r.id} onClick={() => decide(r, true)}>Approve</Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Keep “{rejecting?.title}” private?</DialogTitle>
            <DialogDescription>The entry stays on the member&apos;s own calendar. They are told why.</DialogDescription>
          </DialogHeader>
          <textarea
            className="min-h-20 w-full rounded-md border bg-transparent px-3 py-2 text-sm"
            placeholder="Reason"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>Cancel</Button>
            <Button disabled={busy !== null} onClick={() => rejecting && decide(rejecting, false, note)}>Keep private</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
