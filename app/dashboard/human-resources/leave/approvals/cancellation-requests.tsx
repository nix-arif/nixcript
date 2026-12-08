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
import { approveLeaveCancellation, rejectLeaveCancellation, type LeaveCancellationRequest } from "@/server/leave";
import { CheckIcon, XIcon } from "lucide-react";

const days = (n: string) => String(parseFloat(n));
const today = () => new Date().toLocaleDateString("en-CA");

// Approved leave its owner asks to cancel: approving gives the days back, rejecting leaves it approved
export function CancellationRequests({ requests }: { requests: LeaveCancellationRequest[] }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [target, setTarget] = useState<{ req: LeaveCancellationRequest; action: "approve" | "reject" } | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const approving = target?.action === "approve";

  async function submit() {
    if (!target) return;
    setBusy(true);
    const res = approving
      ? await approveLeaveCancellation(target.req.id, text.trim() || undefined)
      : await rejectLeaveCancellation(target.req.id, text.trim());
    setBusy(false);
    if (!res.ok) { toast.error(res.title); return; }
    toast.success(approving ? "Leave cancelled; days returned to the balance" : "Cancellation rejected; the leave stays approved");
    setTarget(null);
    startTransition(() => router.refresh());
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-semibold">Leave Cancellation Requests</h2>
        {requests.length > 0 && (
          <Badge className="bg-amber-100 text-amber-800 border border-amber-200 hover:bg-amber-100 dark:bg-amber-900/30 dark:text-amber-400 dark:border-amber-700">{requests.length} pending</Badge>
        )}
      </div>
      {requests.length === 0 ? (
        <p className="text-sm text-muted-foreground">No leave cancellations waiting.</p>
      ) : (
        <div className="rounded-lg border border-border overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40">
                <TableHead className="w-44">Applicant</TableHead>
                <TableHead>Leave Type</TableHead>
                <TableHead className="w-44">Period</TableHead>
                <TableHead className="w-14 text-right">Days</TableHead>
                <TableHead>Why cancel</TableHead>
                <TableHead className="w-36 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <span className="block text-sm font-medium">{r.applicantName ?? "Unknown"}</span>
                    <span className="font-mono text-xs text-muted-foreground">{r.applicationNo}</span>
                  </TableCell>
                  <TableCell className="text-sm font-medium">{r.leaveTypeName}</TableCell>
                  <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                    {r.startDate}{r.startDate !== r.endDate && <> &rarr; {r.endDate}</>}
                    {r.startDate <= today() && <span className="block text-[11px] text-amber-600">{r.endDate < today() ? "Dates already passed" : "Already started"}</span>}
                  </TableCell>
                  <TableCell className="text-right text-sm font-medium">{days(r.totalDays)}</TableCell>
                  <TableCell className="max-w-xs text-sm text-muted-foreground whitespace-pre-wrap">{r.cancelReason}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" className="h-7 gap-1 bg-green-600 hover:bg-green-700 text-white text-xs" onClick={() => { setText(""); setTarget({ req: r, action: "approve" }); }}>
                        <CheckIcon className="h-3 w-3" />Approve
                      </Button>
                      <Button size="sm" variant="destructive" className="h-7 gap-1 text-xs" onClick={() => { setText(""); setTarget({ req: r, action: "reject" }); }}>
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
            <SheetTitle>{approving ? "Approve Cancellation" : "Reject Cancellation"}</SheetTitle>
          </SheetHeader>
          {target && (
            <div className="space-y-4">
              <div className="rounded-md bg-muted/40 border border-border p-4 text-sm space-y-1">
                <p className="font-medium">{target.req.applicantName} · {target.req.leaveTypeName}</p>
                <p className="text-muted-foreground">{target.req.startDate} to {target.req.endDate} · {days(target.req.totalDays)} day(s)</p>
                <p className="text-muted-foreground">Reason: {target.req.cancelReason}</p>
              </div>
              <p className="text-xs text-muted-foreground">
                {approving ? `The leave becomes Cancelled and ${days(target.req.totalDays)} day(s) go back to the balance.` : "The leave stays approved and the days stay used."}
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="cancelDecision">{approving ? "Comment (optional)" : "Rejection reason *"}</Label>
                <Textarea id="cancelDecision" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
              </div>
              <div className="flex gap-2 pt-2">
                <Button className="flex-1" variant={approving ? "default" : "destructive"} disabled={busy || (!approving && !text.trim())} onClick={submit}>
                  {busy ? "Saving…" : approving ? "Approve cancellation" : "Reject cancellation"}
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
