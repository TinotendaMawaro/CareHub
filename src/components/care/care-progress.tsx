"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Download, Printer, Star } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import { Button } from "@/components/ui/button";
import { careApi } from "@/lib/care-plan-api";
import { GOAL_STATES, entryText, goalState, recordsCsv, type CareEntry, type CareGoal, type CarePlanRow, type PlanParts } from "@/lib/care-plan-rules";
import { ageText, goalSeries, goalSpread, ratings, tally, type DueRow } from "@/lib/care-report";
import { downloadCsv } from "@/lib/csv";
import { plainError } from "@/lib/document-files";
import { formatWhen, isoToZonedInput, zonedToIso } from "@/lib/format";
import { addDays } from "@/lib/week";
import { cn } from "@/lib/utils";
import { GoalProgress } from "./care-bits";
import { GoalChart, RangePicker, TaskChart, Tile, lastDays, rangeOk, type Range } from "./care-charts";

export function Stars({ r, className }: { r: { average: number; count: number } | null; className?: string }) {
  if (!r) return <span className={cn("text-xs text-muted-foreground", className)}>Not rated yet</span>;
  return <span className={cn("inline-flex items-center gap-1 text-xs tabular-nums", className)}><Star aria-hidden className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />{r.average} of 5<span className="text-muted-foreground">({r.count} rating{r.count === 1 ? "" : "s"})</span></span>;
}
export const goalDates = (g: CareGoal) => [g.started_on && `Started ${showDate(g.started_on)}`, g.achieved_on && `Achieved ${showDate(g.achieved_on)}`, g.closed_on && `Closed ${showDate(g.closed_on)}`].filter(Boolean).join(". ");

/** Records and due tasks for one plan. Records go back to its start so progress carries into the chosen dates. */
export function usePlanProgress(plan: CarePlanRow, range: Range, tz: string) {
  const key = `${plan.id}|${range.from}|${range.to}`, ok = rangeOk(range);
  const [state, setState] = useState<{ key: string; due: DueRow[]; entries: CareEntry[]; error: string | null } | null>(null);
  useEffect(() => {
    if (!ok) return;
    let live = true;
    const first = plan.start_date < range.from ? plan.start_date : range.from;
    Promise.all([careApi.due(range.from, range.to, plan.id), careApi.entries({ plans: [plan.id], from: zonedToIso(`${first}T00:00`, tz), to: zonedToIso(`${addDays(range.to, 1)}T00:00`, tz) })])
      .then(([due, entries]) => live && setState({ key, due, entries, error: null }), (e) => live && setState({ key, due: [], entries: [], error: plainError(e) }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ok, tz]);
  return state?.key === key ? state : null;
}

export function PlanFigures({ plan, parts, range, tz, today, print }: { plan: CarePlanRow; parts: PlanParts; range: Range; tz: string; today: string; print?: boolean }) {
  const data = usePlanProgress(plan, range, tz);
  const dayOf = useMemo(() => (i: string) => isoToZonedInput(i, tz).slice(0, 10), [tz]);
  if (!data) return <p className="py-6 text-sm text-muted-foreground">Loading figures...</p>;
  if (data.error) return <p role="alert" className="text-sm text-destructive">{data.error}</p>;
  const t = tally(data.due), s = goalSpread(parts.goals, today);
  const inRange = data.entries.filter((e) => dayOf(e.recorded_at) >= range.from);
  const reasons = inRange.filter((e) => e.kind === "task" && e.outcome === "not_done" && e.note);
  return (
    <div className="space-y-4" data-ready>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Tasks completed" value={t.percent === null ? "None due" : `${t.percent}%`} note={t.due ? `${t.done} of ${t.due} due` : undefined} />
        <Tile label="Not recorded" value={t.due ? `${Math.round((t.missed / t.due) * 100)}%` : "None due"} note={t.due ? `${t.missed} left blank, ${t.not_done} marked not done` : undefined} />
        <Tile label="Average goal progress" value={s ? `${s.average}%` : "No figures"} note={s ? `Median ${s.median}%, lowest ${s.lowest}%` : "No goals are tracked as a percentage"} />
        <Tile label="Plan age" value={ageText(plan.start_date, today)} note={plan.end_date ? `Ends ${showDate(plan.end_date)}` : "No end date"} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <TaskChart rows={data.due} from={range.from} to={range.to} print={print} />
        <GoalChart series={goalSeries(parts.goals, data.entries, range.from, range.to, today, dayOf)} print={print} />
      </div>
      <section className="rounded-xl border p-4">
        <h3 className="text-sm font-semibold">Goal by goal</h3>
        {parts.goals.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No goals in this plan.</p>}
        <ul className="divide-y">{parts.goals.map((g) => {
          const tasks = parts.tasks.filter((x) => x.goal_id === g.id), strategies = parts.strategies.filter((x) => x.goal_id === g.id);
          return (
            <li key={g.id} className="space-y-1.5 py-3 text-sm print:break-inside-avoid">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ background: g.colour }} /><b className="min-w-0 break-words font-medium">{g.name}</b><span className="text-xs text-muted-foreground">{GOAL_STATES[goalState(g, today)]}</span><GoalProgress goal={g} entries={data.entries} />{strategies.length > 0 && <Stars r={ratings(inRange, { goal: g.id })} />}</div>
              {goalDates(g) && <p className="text-xs text-muted-foreground">{goalDates(g)}</p>}
              {tasks.map((k) => { const n = tally(data.due.filter((d) => d.task_id === k.id)); return (
                <div key={k.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-6"><span className="min-w-0 flex-1 basis-40 break-words">{k.name}</span>
                  {n.percent === null ? <span className="text-xs text-muted-foreground">Not due in these dates</span> : <span className="flex items-center gap-2 text-xs tabular-nums"><span aria-hidden className="flex h-2 w-28 gap-0.5 overflow-hidden rounded-full">{([["done", n.done], ["not-done", n.not_done], ["missed", n.missed]] as const).filter(([, v]) => v > 0).map(([c, v]) => <span key={c} className="h-full" style={{ flexGrow: v, background: `var(--viz-${c})` }} />)}</span>{n.done} of {n.due} done</span>}</div>); })}
              {strategies.map((x) => <div key={x.id} className="flex flex-wrap items-center gap-x-3 pl-6"><span className="min-w-0 flex-1 basis-40 break-words">{x.name}<span className="text-xs text-muted-foreground"> strategy</span></span><Stars r={ratings(inRange, { strategy: x.id })} /></div>)}
            </li>
          );
        })}</ul>
      </section>
      {reasons.length > 0 && (
        <section className="rounded-xl border p-4"><h3 className="text-sm font-semibold">Why tasks were not done</h3>
          <ul className={cn("mt-2 divide-y text-sm", !print && "max-h-72 overflow-y-auto")}>{reasons.slice(0, print ? 60 : 200).map((e) => <li key={e.id} className="py-2 print:break-inside-avoid"><b className="font-medium">{e.name}</b>: {e.note}<span className="block text-xs text-muted-foreground">{e.caregivers?.name ?? "Staff"}, {formatWhen(e.recorded_at, tz)}</span></li>)}</ul></section>
      )}
      {print && <section className="rounded-xl border p-4"><h3 className="text-sm font-semibold">Goal notes</h3><ul className="mt-2 divide-y text-sm">{inRange.filter((e) => e.kind !== "task").slice(0, 80).map((e) => <li key={e.id} className="py-2 print:break-inside-avoid"><b className="font-medium">{e.name}</b>: {entryText(e)}{e.note && `. ${e.note}`}<span className="block text-xs text-muted-foreground">{e.caregivers?.name ?? "Staff"}, {formatWhen(e.recorded_at, tz)}</span></li>)}</ul></section>}
    </div>
  );
}

export function CareProgress({ plan, parts, clientName, tz, today }: { plan: CarePlanRow; parts: PlanParts; clientName: string; tz: string; today: string }) {
  const [range, setRange] = useState<Range>(() => lastDays(90, today));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <RangePicker id="cp-range" value={range} today={today} onChange={setRange} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy || !rangeOk(range)} onClick={async () => {
          setBusy(true); setError(null);
          try { const rows = await careApi.entries({ plans: [plan.id], from: zonedToIso(`${range.from}T00:00`, tz), to: zonedToIso(`${addDays(range.to, 1)}T00:00`, tz) }); downloadCsv(`care-progress-${clientName.replace(/\W+/g, "-").toLowerCase()}-${range.from}-to-${range.to}.csv`, recordsCsv(rows, (i) => isoToZonedInput(i, tz).replace("T", " "))); }
          catch (e) { setError(plainError(e)); }
          setBusy(false);
        }}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
        {rangeOk(range) && <Button size="sm" variant="outline" asChild><Link href={`/print/care-plan?plan=${plan.id}&from=${range.from}&to=${range.to}`}><Printer className="mr-1.5 h-4 w-4" />Print or save as PDF</Link></Button>}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {rangeOk(range) && <PlanFigures plan={plan} parts={parts} range={range} tz={tz} today={today} />}
    </div>
  );
}
