"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { goalSeries, taskSeries, type DueRow } from "@/lib/care-report";
import { addDays } from "@/lib/week";
import { cn } from "@/lib/utils";

const TASKS = [
  { key: "done", label: "Done", color: "var(--viz-done)" },
  { key: "not_done", label: "Not done", color: "var(--viz-not-done)" },
  { key: "missed", label: "Not recorded", color: "var(--viz-missed)" },
] as const;
const config = { ...Object.fromEntries(TASKS.map((t) => [t.key, { label: t.label, color: t.color }])), average: { label: "Average progress", color: "var(--viz-goal)" } };

export const Swatch = ({ color }: { color: string }) => <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: color }} />;
export const TaskLegend = () => <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">{TASKS.map((t) => <li key={t.key} className="flex items-center gap-1.5"><Swatch color={t.color} />{t.label}</li>)}</ul>;

type Frame = { title: string; note?: string; legend?: React.ReactNode; empty?: string | null; print?: boolean; table: { head: string[]; rows: (string | number)[][] }; children: React.ReactElement };
/** A chart with a heading, and the same figures as a table for anyone who prefers or needs them. */
function ChartFrame({ title, note, legend, empty, print, table, children }: Frame) {
  const [asTable, setAsTable] = useState(false);
  return (
    <figure className="min-w-0 rounded-xl border bg-card p-4">
      <figcaption className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <span><span className="block text-sm font-semibold">{title}</span>{note && <span className="block text-xs text-muted-foreground">{note}</span>}</span>
        {!empty && !print && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? "Show chart" : "Show table"}</Button>}
      </figcaption>
      {empty ? <p className="flex h-32 items-center justify-center text-center text-sm text-muted-foreground">{empty}</p> : asTable ? (
        <div className="max-h-64 overflow-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-muted-foreground">{table.head.map((h, i) => <th key={h} className={cn("py-1.5 pr-3 font-medium", i > 0 && "text-right")}>{h}</th>)}</tr></thead>
          <tbody>{table.rows.map((r) => <tr key={r[0]} className="border-b last:border-0">{r.map((c, i) => <td key={i} className={cn("py-1.5 pr-3", i > 0 && "text-right tabular-nums")}>{c}</td>)}</tr>)}</tbody></table></div>
      ) : <><ChartContainer config={config} className="aspect-auto h-56 w-full">{children}</ChartContainer>{legend && <div className="mt-2">{legend}</div>}</>}
    </figure>
  );
}
const axis = { tickLine: false, axisLine: false, tickMargin: 8 } as const;

export function TaskChart({ rows, from, to, print, title = "Tasks due" }: { rows: DueRow[]; from: string; to: string; print?: boolean; title?: string }) {
  const data = taskSeries(rows, from, to), any = data.some((d) => d.due > 0);
  return (
    <ChartFrame title={title} note="Every time a task was due on a finished shift" print={print} legend={<TaskLegend />} empty={any ? null : "No tasks were due on finished shifts in these dates."}
      table={{ head: ["From", ...TASKS.map((t) => t.label), "Completed"], rows: data.filter((d) => d.due).map((d) => [d.label, d.done, d.not_done, d.missed, `${d.percent}%`]) }}>
      <BarChart data={data} accessibilityLayer margin={{ left: -16, right: 16, top: 4 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" {...axis} minTickGap={24} /><YAxis allowDecimals={false} {...axis} />
        <ChartTooltip content={<ChartTooltipContent />} />
        {TASKS.map((t, i) => <Bar key={t.key} dataKey={t.key} name={t.key} stackId="a" fill={t.color} stroke="hsl(var(--card))" strokeWidth={1} maxBarSize={24} radius={i === TASKS.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />)}
      </BarChart>
    </ChartFrame>
  );
}

export function GoalChart({ series, print }: { series: ReturnType<typeof goalSeries>; print?: boolean }) {
  const any = series.some((s) => s.average !== null);
  return (
    <ChartFrame title="Average goal progress" note="Goals tracked as a percentage" print={print} empty={any ? null : "No percentages have been recorded up to these dates."}
      table={{ head: ["From", "Average"], rows: series.filter((s) => s.average !== null).map((s) => [s.label, `${s.average}%`]) }}>
      <LineChart data={series} accessibilityLayer margin={{ left: -8, right: 16, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" {...axis} minTickGap={24} /><YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} {...axis} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Line dataKey="average" name="average" stroke="var(--viz-goal)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" dot={series.filter((s) => s.average !== null).length === 1 ? { r: 4, fill: "var(--viz-goal)" } : false} activeDot={{ r: 5, stroke: "hsl(var(--card))", strokeWidth: 2 }} isAnimationActive={false} />
      </LineChart>
    </ChartFrame>
  );
}

export type Range = { from: string; to: string };
const PRESETS = [[30, "30 days"], [90, "90 days"], [182, "6 months"], [365, "12 months"]] as const;
export const lastDays = (n: number, today: string): Range => ({ from: addDays(today, 1 - n), to: today });
export const rangeOk = (r: Range) => !!r.from && !!r.to && r.from <= r.to && addDays(r.from, 400) >= r.to;
export function RangePicker({ id, value, today, onChange }: { id: string; value: Range; today: string; onChange: (r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex flex-wrap gap-1 rounded-lg border bg-card p-1" role="group" aria-label="Period">
        {PRESETS.map(([n, l]) => { const p = lastDays(n, today), on = p.from === value.from && p.to === value.to; return <button key={n} type="button" aria-pressed={on} onClick={() => onChange(p)} className={cn("rounded-md px-2.5 py-1 text-sm transition-colors hover:bg-accent/60", on && "bg-primary/15 font-medium")}>{l}</button>; })}
      </div>
      <div><Label htmlFor={`${id}-from`} className="text-xs">From</Label><Input id={`${id}-from`} type="date" max={value.to} value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} /></div>
      <div><Label htmlFor={`${id}-to`} className="text-xs">To</Label><Input id={`${id}-to`} type="date" min={value.from} value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} /></div>
      {!rangeOk(value) && <p className="pb-2 text-sm text-destructive">Choose dates up to 400 days apart.</p>}
    </div>
  );
}
export function Tile({ label, value, note }: { label: string; value: React.ReactNode; note?: string }) {
  return <div className="rounded-xl border bg-card p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="text-2xl font-semibold">{value}</p>{note && <p className="text-xs text-muted-foreground">{note}</p>}</div>;
}
