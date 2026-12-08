"use client";

import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { TravelFormWithDetails } from "@/server/travel-form";
import { groupTravelJourneys } from "@/lib/travel/itinerary";
import { TRAVEL_MODE_LABELS } from "@/lib/claim/constants";
import { FileDownIcon } from "lucide-react";

const when = (d: Date | string | null) =>
  d ? new Date(d).toLocaleString("en-MY", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="text-right font-medium">{children}</span>
    </div>
  );
}

// Everything on one travel form: each leg, the money, who decided and why, every attachment
export function TravelDetailSheet({ form, badge, onClose }: { form: TravelFormWithDetails | null; badge: React.ReactNode; onClose: () => void }) {
  const journeys = groupTravelJourneys(form?.stops ?? []);
  return (
    <Sheet open={!!form} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full sm:max-w-xl max-w-full! overflow-y-auto px-6 pb-10">
        <SheetHeader className="mb-2 px-0">
          <SheetTitle className="flex items-center gap-2"><span className="font-mono">{form?.applicationNo}</span>{badge}</SheetTitle>
        </SheetHeader>
        {form && (
          <div className="flex flex-col gap-4 text-sm">
            <div className="rounded-md border border-border bg-muted/40 p-3 flex flex-col gap-1">
              <Line label="Dates">{form.startDate}{form.startDate !== form.endDate && <> → {form.endDate}</>}</Line>
              <Line label="Estimated cost">{form.estimatedCost ? `RM ${form.estimatedCost}` : "—"}</Line>
              <Line label="Created">{when(form.createdAt)}</Line>
              {form.claimedAt && <Line label="Claim">{form.claimApplicationNo ?? "Claimed"}</Line>}
            </div>

            {form.reviewedAt && (
              <div className={`rounded-md border p-3 flex flex-col gap-1 ${form.status === "REJECTED" ? "border-destructive/30 bg-destructive/10" : "border-border"}`}>
                <Line label={form.status === "REJECTED" ? "Rejected by" : "Approved by"}>{form.reviewedByName ?? "—"} · {when(form.reviewedAt)}</Line>
                {form.reviewComment && <p className="whitespace-pre-wrap">{form.reviewComment}</p>}
              </div>
            )}
            {!form.cancelledAt && form.cancelRequestStatus && (
              <div className="rounded-md border border-border p-3 flex flex-col gap-1">
                <Line label="Cancellation">{form.cancelRequestStatus === "PENDING" ? "Waiting for approval" : "Rejected"}</Line>
                {form.cancelReason && <p>Reason: {form.cancelReason}</p>}
                {form.cancelReviewComment && <p className="text-destructive">{form.cancelReviewComment}</p>}
              </div>
            )}
            {form.cancelledAt && (
              <div className="rounded-md border border-border p-3 flex flex-col gap-1">
                <Line label="Cancelled">{when(form.cancelledAt)}</Line>
                {form.cancelReason && <p>{form.cancelReason}</p>}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <h3 className="font-semibold">Itinerary</h3>
              {journeys.map((group, gi) => (
                <div key={group.startIdx} className="flex flex-col gap-1.5">
                  {journeys.length > 1 && <span className="text-xs font-semibold text-muted-foreground">Journey {gi + 1}</span>}
                  {group.stops.map((s) => (
                    <div key={s.id} className="rounded-md border border-border px-3 py-2 flex flex-col gap-1">
                      <p className="font-medium">{s.fromLocation || "—"} → {s.toLocation || "—"}</p>
                      <p className="text-xs text-muted-foreground">
                        {[s.stopDate, TRAVEL_MODE_LABELS[s.mode] ?? s.mode, s.distanceKm ? `${s.distanceKm} km` : null, s.estimatedCost ? `RM ${s.estimatedCost}` : null].filter(Boolean).join(" · ")}
                      </p>
                      {s.purpose && <p className="text-xs whitespace-pre-wrap">{s.purpose}</p>}
                    </div>
                  ))}
                </div>
              ))}
            </div>

            {form.notes && (
              <div className="flex flex-col gap-1">
                <h3 className="font-semibold">Notes</h3>
                <p className="text-muted-foreground whitespace-pre-wrap">{form.notes}</p>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <h3 className="font-semibold">Attachments</h3>
              {form.documents.length === 0 && <p className="text-muted-foreground">None.</p>}
              {form.documents.map((d) => (
                <a key={d.id} href={`/api/travel-form/download/${d.fileKey}`} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-2 rounded-md border border-border px-3 py-2 hover:bg-muted/40">
                  <FileDownIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{d.fileName}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">{Math.max(1, Math.round(d.fileSize / 1024))} KB</span>
                </a>
              ))}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
