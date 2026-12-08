"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { decideTravelCancellation, type TravelFormWithDetails } from "@/server/travel-form";
import { formatTravelItinerary } from "@/lib/travel/itinerary";
import { CheckIcon, XIcon } from "lucide-react";

const today = () => new Date().toLocaleDateString("en-CA");

// Approved trips their owner asks to cancel
export function TravelCancellationRequests({ requests }: { requests: TravelFormWithDetails[] }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [target, setTarget] = useState<{ form: TravelFormWithDetails; approve: boolean } | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!target) return;
    setBusy(true);
    const res = await decideTravelCancellation(target.form.id, target.approve, text.trim() || undefined);
    setBusy(false);
    if (!res.ok) { toast.error(res.title); return; }
    toast.success(target.approve ? "Travel form cancelled" : "Cancellation rejected; the trip stays approved");
    setTarget(null);
    startTransition(() => router.refresh());
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-semibold">Cancellation Requests</h2>
        {requests.length > 0 && (
          <Badge className="bg-amber-100 text-amber-800 border border-amber-200 hover:bg-amber-100 dark:bg-amber-900/30 dark:text-amber-400 dark:border-amber-700">{requests.length} pending</Badge>
        )}
      </div>
      {requests.length === 0 ? (
        <p className="text-sm text-muted-foreground">No travel cancellations waiting.</p>
      ) : (
        <div className="rounded-lg border border-border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40">
                <TableHead className="w-44">Applicant</TableHead>
                <TableHead className="max-w-2xs">Itinerary</TableHead>
                <TableHead className="w-44">Dates</TableHead>
                <TableHead>Why cancel</TableHead>
                <TableHead className="w-36 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests.map((f) => (
                <TableRow key={f.id}>
                  <TableCell>
                    <span className="block text-sm font-medium">{f.applicantName ?? "Unknown"}</span>
                    <span className="font-mono text-xs text-muted-foreground">{f.applicationNo}</span>
                  </TableCell>
                  <TableCell className="max-w-2xs"><p className="truncate text-sm" title={formatTravelItinerary(f.stops)}>{formatTravelItinerary(f.stops)}</p></TableCell>
                  <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                    {f.startDate}{f.startDate !== f.endDate && <> → {f.endDate}</>}
                    {f.startDate <= today() && <span className="block text-[11px] text-amber-600">{f.endDate < today() ? "Dates already passed" : "Already started"}</span>}
                  </TableCell>
                  <TableCell className="max-w-xs text-sm text-muted-foreground whitespace-pre-wrap">{f.cancelReason}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" className="h-7 gap-1 bg-green-600 hover:bg-green-700 text-white text-xs" onClick={() => { setText(""); setTarget({ form: f, approve: true }); }}>
                        <CheckIcon className="h-3 w-3" />Approve
                      </Button>
                      <Button size="sm" variant="destructive" className="h-7 gap-1 text-xs" onClick={() => { setText(""); setTarget({ form: f, approve: false }); }}>
                        <XIcon className="h-3 w-3" />Reject
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Sheet open={!!target} onOpenChange={(o) => !o && setTarget(null)}>
        <SheetContent className="w-full sm:max-w-md max-w-lg! overflow-y-auto px-10">
          <SheetHeader className="mb-5">
            <SheetTitle>{target?.approve ? "Approve Cancellation" : "Reject Cancellation"}</SheetTitle>
          </SheetHeader>
          {target && (
            <div className="space-y-4">
              <div className="rounded-md bg-muted/40 border border-border p-4 text-sm space-y-1">
                <p className="font-medium">{target.form.applicantName} · {target.form.applicationNo}</p>
                <p className="text-muted-foreground">{formatTravelItinerary(target.form.stops)}</p>
                <p className="text-muted-foreground">Reason: {target.form.cancelReason}</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="travelCancelDecision">{target.approve ? "Comment (optional)" : "Rejection reason *"}</Label>
                <Textarea id="travelCancelDecision" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
              </div>
              <div className="flex gap-2 pt-2">
                <Button className="flex-1" variant={target.approve ? "default" : "destructive"} disabled={busy || (!target.approve && !text.trim())} onClick={submit}>
                  {busy ? "Saving…" : target.approve ? "Approve cancellation" : "Reject cancellation"}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setTarget(null)}>Close</Button>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
