"use client";

// Where the candidates' scores fall: a bell (normal) curve with the same average and spread as the scores,
// and a dot for each candidate. Follows the page's filters.

import { useEffect, useRef, useState } from "react";
import { combineScores } from "@/lib/performance/core";
import type { AssessmentRow } from "@/server/performance";

type Measure = "reviewers" | "self";
export type Point = { id: string; name: string; company: string; period: string; value: number; scale: number; final: boolean };

/** A candidate's score: the final one once completed; before that, what is entered so far, by share (provisional). */
export function candidatePoint(r: AssessmentRow, measure: Measure): Point | null {
  if (r.status === "cancelled") return null;
  const base = { id: r.id, name: r.employeeName, company: r.organizationName, period: r.periodName, scale: r.scaleMax };
  if (measure === "self") return r.self.score == null ? null : { ...base, value: r.self.score, final: r.self.state === "submitted" };
  if (r.status === "completed" && r.finalScore) return { ...base, value: Number(r.finalScore), final: true };
  const reviewers = [...(r.lead ? [r.lead] : []), ...r.coReviewers];
  const value = combineScores(reviewers.map((p) => ({ score: p.score, weight: p.share || 1 })));
  return value == null ? null : { ...base, value, final: false };
}

const H = 210, BASE = 168, TOP = 26, PAD = 18, R = 6;
const fmt = (n: number) => n.toFixed(2);

export function ScoreCurve({ rows }: { rows: AssessmentRow[] }) {
  const [measure, setMeasure] = useState<Measure>("reviewers");
  const [active, setActive] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([e]) => setWidth(Math.max(260, Math.floor(e.contentRect.width))));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);

  const found = rows.map((r) => candidatePoint(r, measure)).filter((p): p is Point => !!p);
  // different rating scales can only be compared as a share of each scale
  const percent = new Set(found.map((p) => p.scale)).size > 1;
  const points = found.map((p) => ({ ...p, x: percent ? (p.value / p.scale) * 100 : p.value })).sort((a, b) => a.x - b.x);
  const [min, max] = percent ? [0, 100] : [1, found[0]?.scale ?? 5];
  const mean = points.reduce((s, p) => s + p.x, 0) / (points.length || 1);
  const sd = Math.sqrt(points.reduce((s, p) => s + (p.x - mean) ** 2, 0) / (points.length || 1));
  const px = (v: number) => PAD + ((v - min) / (max - min || 1)) * (width - PAD * 2);
  const curve = points.length > 1 && sd > 0
    ? Array.from({ length: 121 }, (_, i) => {
        const v = min + ((max - min) * i) / 120;
        return `${i ? "L" : "M"}${px(v).toFixed(1)},${(BASE - Math.exp(-((v - mean) ** 2) / (2 * sd * sd)) * (BASE - TOP)).toFixed(1)}`;
      }).join("")
    : null;
  // dots that would overlap are stacked upwards from the axis
  const placed: { cx: number; cy: number }[] = [];
  const dots = points.map((p) => {
    const cx = px(p.x);
    let cy = BASE - R - 1;
    while (placed.some((d) => Math.abs(d.cx - cx) < R * 2 + 1 && Math.abs(d.cy - cy) < R * 2 + 1)) cy -= R * 2 + 2;
    placed.push({ cx, cy });
    return { ...p, cx, cy };
  });
  const ticks = percent ? [0, 25, 50, 75, 100] : Array.from({ length: Math.round(max - min) + 1 }, (_, i) => min + i);
  const shown = dots.find((d) => d.id === active);
  const live = rows.filter((r) => r.status !== "cancelled").length;
  const value = (p: Point) => `${fmt(p.value)} / ${p.scale}${percent ? ` (${Math.round((p.value / p.scale) * 100)}%)` : ""}`;

  return (
    <section aria-label="Score distribution" className="mb-4 rounded-xl border border-border bg-background p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">Score distribution</h2>
        <div role="radiogroup" aria-label="Which score" className="ml-auto flex rounded-md border border-border p-0.5 text-xs">
          {([["reviewers", "Reviewers' score"], ["self", "Self-assessment"]] as const).map(([k, label]) => (
            <button key={k} type="button" role="radio" aria-checked={measure === k} onClick={() => setMeasure(k)}
              className={`rounded px-2 py-1 ${measure === k ? "bg-muted font-semibold" : "text-muted-foreground"}`}>{label}</button>
          ))}
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground" role="status">
        {points.length === 0
          ? `No ${measure === "self" ? "self-assessment" : "reviewer"} scores yet for these assessments.`
          : `${points.length} of ${live} candidates have a score · average ${percent ? `${Math.round(mean)}%` : fmt(mean)}${points.length < 5 ? " · too few scores for the curve to mean much" : ""}${percent ? " · different rating scales, so shown as a percentage" : ""}`}
      </p>

      <div ref={box} className="relative mt-1">
        {points.length > 0 && (
          <svg width={width} height={H} role="group" aria-label="Candidates' scores on a bell curve" className="block max-w-full">
            {curve && (
              <>
                <path d={`${curve}L${px(max)},${BASE}L${px(min)},${BASE}Z`} className="fill-[#2a78d6]/10 dark:fill-[#3987e5]/15" />
                <path d={curve} fill="none" strokeWidth={2} className="stroke-[#2a78d6]/50 dark:stroke-[#3987e5]/60" />
              </>
            )}
            <line x1={px(mean)} x2={px(mean)} y1={TOP - 8} y2={BASE} strokeDasharray="3 4" className="stroke-muted-foreground/60" />
            <text x={Math.min(Math.max(px(mean), 44), width - 44)} y={TOP - 12} textAnchor="middle" className="fill-muted-foreground text-[10px]">average</text>
            <line x1={PAD} x2={width - PAD} y1={BASE} y2={BASE} className="stroke-border" />
            {ticks.map((t) => (
              <g key={t}>
                <line x1={px(t)} x2={px(t)} y1={BASE} y2={BASE + 4} className="stroke-border" />
                <text x={px(t)} y={BASE + 16} textAnchor="middle" className="fill-muted-foreground text-[10px] tabular-nums">{percent ? `${t}%` : t}</text>
              </g>
            ))}
            <text x={width / 2} y={H - 4} textAnchor="middle" className="fill-muted-foreground text-[10px]">Score</text>
            {dots.map((d) => (
              <g key={d.id} tabIndex={0} role="img" aria-label={`${d.name}: ${value(d)}${d.final ? "" : ", provisional"}`} className="cursor-pointer outline-none"
                onMouseEnter={() => setActive(d.id)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(d.id)} onBlur={() => setActive(null)} onClick={() => setActive(d.id)}>
                <circle cx={d.cx} cy={d.cy} r={12} fill="transparent" />
                {/* filled: final (or submitted); ring: still provisional */}
                <circle cx={d.cx} cy={d.cy} r={active === d.id ? R + 1.5 : R - (d.final ? 0 : 1)} strokeWidth={d.final ? 2 : 2.5}
                  className={d.final ? "fill-[#2a78d6] stroke-background dark:fill-[#3987e5]" : "fill-background stroke-[#2a78d6] dark:stroke-[#3987e5]"} />
              </g>
            ))}
          </svg>
        )}
        {shown && (
          <div className="pointer-events-none absolute z-10 w-max max-w-56 -translate-x-1/2 -translate-y-full rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs shadow-md"
            style={{ left: Math.min(Math.max(shown.cx, 90), width - 90), top: shown.cy - 12 }}>
            <p className="text-sm font-semibold tabular-nums">{value(shown)}</p>
            <p className="font-medium">{shown.name}</p>
            <p className="text-muted-foreground">{shown.company} · {shown.period}{shown.final ? "" : " · provisional"}</p>
          </div>
        )}
      </div>

      {points.length > 0 && (
        <>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#2a78d6] dark:bg-[#3987e5]" />{measure === "self" ? "Submitted" : "Final (completed)"}</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full border-2 border-[#2a78d6] dark:border-[#3987e5]" />{measure === "self" ? "Draft" : "Provisional: not completed, drafts included"}</span>
            {curve && <span>Line: bell curve with the same average and spread</span>}
          </p>
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
            <div className="mt-1 overflow-x-auto">
              <table className="w-full">
                <thead className="text-left text-muted-foreground"><tr><th className="py-1 pr-3 font-medium">Candidate</th><th className="py-1 pr-3 font-medium">Company</th><th className="py-1 pr-3 font-medium">Score</th><th className="py-1 font-medium">Status</th></tr></thead>
                <tbody className="divide-y divide-border/50">
                  {[...points].reverse().map((p) => <tr key={p.id}><td className="py-1 pr-3">{p.name}</td><td className="py-1 pr-3">{p.company} · {p.period}</td><td className="whitespace-nowrap py-1 pr-3 tabular-nums">{value(p)}</td><td className="py-1">{p.final ? (measure === "self" ? "Submitted" : "Final") : measure === "self" ? "Draft" : "Provisional"}</td></tr>)}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
