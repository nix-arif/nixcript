"use client";

// Owner only: every assessment of every company, and who reviews it. The owner can replace or remove the lead
// reviewer and the other reviewers until the review is submitted for sign-off.

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowRightIcon, ClipboardCheckIcon, RepeatIcon, SearchIcon, Trash2Icon, UserPlusIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatScore, STATUS_LABEL, type ReviewStatus } from "@/lib/performance/core";
import { ownerChangeCoReviewer, ownerSetLeadReviewer, type AssessmentRow, type EligibleEmployee } from "@/server/performance";
import { ReviewStatusBadge } from "../status-badge";

type Change = { row: AssessmentRow; /** the reviewer being changed; null: assigning a lead where there is none */ person: { userId: string; name: string } | null; lead: boolean; action: "replace" | "remove" };

const select = "h-8 w-full rounded-md border border-input bg-background px-2 text-xs";

export function AllAssessmentsClient({ rows, people }: { rows: AssessmentRow[]; people: EligibleEmployee[] }) {
  const router = useRouter();
  const [company, setCompany] = useState("all");
  const [period, setPeriod] = useState("all");
  const [status, setStatus] = useState<ReviewStatus | "all" | "no-lead">("all");
  const [query, setQuery] = useState("");
  const [change, setChange] = useState<Change | null>(null);

  const companies = [...new Set(rows.map((r) => r.organizationName))].sort();
  const periods = [...new Set(rows.map((r) => r.periodName))].sort().reverse();
  const noLead = (r: AssessmentRow) => !r.lead && (r.status === "self" || r.status === "manager");
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) =>
    (company === "all" || r.organizationName === company) && (period === "all" || r.periodName === period) &&
    (status === "all" || (status === "no-lead" ? noLead(r) : r.status === status)) &&
    (!q || [r.employeeName, r.lead?.name ?? "", ...r.coReviewers.map((c) => c.name)].some((n) => n.toLowerCase().includes(q))))
    .sort((a, b) => a.employeeName.localeCompare(b.employeeName));

  return (
    <div className="p-4 sm:p-6 max-w-5xl">
      <PageHeader title="All Assessments" description="Every performance review of your companies, and who reviews it" />

      <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Employee or reviewer" aria-label="Search employee or reviewer" className="h-8 pl-8 text-xs" />
        </div>
        <select className={select} value={company} onChange={(e) => setCompany(e.target.value)} aria-label="Company">
          <option value="all">All companies</option>
          {companies.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select className={select} value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Review period">
          <option value="all">All periods</option>
          {periods.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <select className={select} value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Status">
          <option value="all">All statuses</option>
          {(Object.keys(STATUS_LABEL) as ReviewStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          <option value="no-lead">No lead reviewer</option>
        </select>
      </div>
      <p className="mb-2 text-xs text-muted-foreground" role="status">{shown.length} of {rows.length} assessments{rows.some(noLead) ? ` · ${rows.filter(noLead).length} without a lead reviewer` : ""}</p>

      {shown.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border py-16 text-center text-muted-foreground">
          <ClipboardCheckIcon className="mx-auto mb-3 h-8 w-8 opacity-30" />
          <p className="text-sm font-medium">{rows.length === 0 ? "No assessments yet" : "Nothing matches these filters"}</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {shown.map((r) => {
            const open = r.periodOpen && (r.status === "self" || r.status === "manager");
            return (
              <li key={r.id} className="rounded-xl border border-border bg-background px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold">{r.employeeName}</span>
                  <span className="text-xs text-muted-foreground">{r.organizationName} · {r.periodName}</span>
                  <ReviewStatusBadge status={r.status} short />
                  {!r.periodOpen && <span className="rounded-md border border-border px-1.5 py-px text-[10px] text-muted-foreground">Period closed</span>}
                  {r.status === "completed" && r.finalScore && <span className="text-xs tabular-nums text-muted-foreground">Score {formatScore(r.finalScore, r.scaleMax)}</span>}
                  <Button asChild size="sm" variant="outline" className="ml-auto gap-1.5">
                    <Link href={`/dashboard/human-resources/performance/review/${r.id}`} aria-label={`Open the assessment of ${r.employeeName}`}>Open<ArrowRightIcon className="h-3.5 w-3.5" /></Link>
                  </Button>
                </div>
                <ul className="mt-2 divide-y divide-border/50 border-t border-border/50">
                  <li className="flex flex-wrap items-center gap-2 py-1.5 text-xs">
                    <span className="w-14 shrink-0 font-medium text-muted-foreground">Lead</span>
                    {r.lead
                      ? <><span className="font-medium">{r.lead.name}</span>{r.coReviewers.length > 0 && <span className="text-muted-foreground">{r.lead.share}%</span>}</>
                      : <span className={noLead(r) ? "font-medium text-amber-700 dark:text-amber-400" : "text-muted-foreground"}>No lead reviewer</span>}
                    {open && (
                      <span className="ml-auto flex gap-1">
                        {r.lead ? (
                          <>
                            <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" onClick={() => setChange({ row: r, person: r.lead, lead: true, action: "replace" })}><RepeatIcon className="h-3 w-3" />Exchange</Button>
                            <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs text-destructive hover:text-destructive" onClick={() => setChange({ row: r, person: r.lead, lead: true, action: "remove" })}><Trash2Icon className="h-3 w-3" />Remove</Button>
                          </>
                        ) : (
                          <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" onClick={() => setChange({ row: r, person: null, lead: true, action: "replace" })}><UserPlusIcon className="h-3 w-3" />Assign</Button>
                        )}
                      </span>
                    )}
                  </li>
                  {r.coReviewers.map((c) => (
                    <li key={c.userId} className="flex flex-wrap items-center gap-2 py-1.5 text-xs">
                      <span className="w-14 shrink-0 text-muted-foreground">Also</span>
                      <span>{c.name}</span><span className="text-muted-foreground">{c.share}%</span>
                      {c.submitted && <span className="text-[10px] text-green-700 dark:text-green-400">submitted</span>}
                      {open && (
                        <span className="ml-auto flex gap-1">
                          <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" onClick={() => setChange({ row: r, person: c, lead: false, action: "replace" })}><RepeatIcon className="h-3 w-3" />Exchange</Button>
                          <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs text-destructive hover:text-destructive" onClick={() => setChange({ row: r, person: c, lead: false, action: "remove" })}><Trash2Icon className="h-3 w-3" />Remove</Button>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                {r.status === "signoff" && <p className="mt-1 text-[11px] text-muted-foreground">Submitted for sign-off: to change reviewers, open it and send it back to the manager.</p>}
              </li>
            );
          })}
        </ul>
      )}

      {change && <ChangeDialog key={`${change.row.id}-${change.person?.userId}-${change.action}`} change={change} people={people} onClose={() => setChange(null)} onDone={() => { setChange(null); router.refresh(); }} />}
    </div>
  );
}

function ChangeDialog({ change, people, onClose, onDone }: { change: Change; people: EligibleEmployee[]; onClose: () => void; onDone: () => void }) {
  const { row, person, lead, action } = change;
  const [picked, setPicked] = useState("");
  const [keep, setKeep] = useState(false);
  const [busy, setBusy] = useState(false);
  const removing = action === "remove";
  const others = new Set(row.coReviewers.map((c) => c.userId));
  // not the employee, not the person being changed; another reviewer can't take a second seat (but can be made lead)
  const pool = people.filter((p) => p.userId !== row.employeeUserId && p.userId !== person?.userId && (lead || (p.userId !== row.lead?.userId && !others.has(p.userId))));
  const promoting = lead && others.has(picked);
  const submitted = !lead && row.coReviewers.find((c) => c.userId === person?.userId)?.submitted;

  async function save() {
    setBusy(true);
    try {
      const next = removing ? null : picked;
      const result = lead ? await ownerSetLeadReviewer(row.id, { userId: next, keepPrevious: !removing && keep }) : await ownerChangeCoReviewer(row.id, person!.userId, next);
      if (!result.ok) { toast.error(result.error, { duration: 8000 }); return; }
      toast.success(removing ? "Reviewer removed" : "Reviewer changed");
      onDone();
    } catch {
      toast.error("The change could not be saved. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const title = removing ? `Remove ${person!.name}` : person ? `Exchange ${person.name}` : "Assign the lead reviewer";
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{lead ? "Lead reviewer" : "Reviewer"} of {row.employeeName}, {row.periodName} ({row.organizationName})</DialogDescription>
        </DialogHeader>
        {!removing && (
          <label className="block space-y-1.5 text-xs">
            <span className="font-medium">New {lead ? "lead reviewer" : "reviewer"}</span>
            <select className={select} value={picked} onChange={(e) => setPicked(e.target.value)} autoFocus>
              <option value="">Choose a person</option>
              {pool.map((p) => <option key={p.userId} value={p.userId}>{p.name}{others.has(p.userId) ? " (reviewer now)" : ""} · {p.organizationName}</option>)}
            </select>
          </label>
        )}
        {!removing && lead && person && (
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="mt-0.5 rounded border-input" />
            <span>Keep {person.name} as one of the other reviewers, with their marks and share</span>
          </label>
        )}
        <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          {lead && person && !(keep && !removing) && <>{person.name}&apos;s draft marks and comments on this review are deleted. </>}
          {lead && person && <>The outcome, next review date and action plan drafted by the lead are cleared. </>}
          {lead && removing && <>The review can&apos;t be submitted for sign-off until a new lead is assigned. </>}
          {promoting && <>The new lead keeps the marks they have given. </>}
          {!lead && <>{person!.name}&apos;s marks on this review are deleted{submitted ? ", including what they submitted" : ""}. {!removing && "The new reviewer takes the same share and starts blank."}</>}
          {!lead && removing && <>The shares of the remaining reviewers are worked out again.</>}
          {lead && !person && <>The person assigned can give their marks once the self-assessment is in.</>}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={removing ? "destructive" : "default"} onClick={save} disabled={busy || (!removing && !picked)}>{busy ? "Saving…" : removing ? "Remove" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
