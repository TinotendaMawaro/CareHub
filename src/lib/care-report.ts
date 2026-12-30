import { STAGES, entryText, goalState, planStage, type CareEntry, type CareGoal, type CarePlanRow, type CareStrategy } from "./care-plan-rules";
import { addDays } from "./week";

/** One line per plan, task and day: how many times the task was due and what came of it. */
export type DueRow = { plan_id: string; client_id: string; task_id: string; on_date: string; result: "done" | "not_done" | "missed" | "pending"; n: number };
export type Tally = { done: number; not_done: number; missed: number; due: number; percent: number | null };

/** Tasks on shifts still to finish are left out: nobody is late with them yet. */
export function tally(rows: Pick<DueRow, "result" | "n">[]): Tally {
  const of = (r: DueRow["result"]) => rows.reduce((s, x) => s + (x.result === r ? x.n : 0), 0);
  const done = of("done"), not_done = of("not_done"), missed = of("missed"), due = done + not_done + missed;
  return { done, not_done, missed, due, percent: due ? Math.round((done / due) * 100) : null };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (d: string) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
export type Bucket = { from: string; to: string; label: string };
/** Days for up to a month, weeks for up to half a year, then months. */
export function buckets(from: string, to: string): Bucket[] {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  const out: Bucket[] = [];
  for (let a = from; a <= to;) {
    let b = a;
    if (days > 183) b = addDays(`${a.slice(5, 7) === "12" ? `${Number(a.slice(0, 4)) + 1}-01` : `${a.slice(0, 4)}-${String(Number(a.slice(5, 7)) + 1).padStart(2, "0")}`}-01`, -1);
    else if (days > 31) b = addDays(a, 6);
    if (b > to) b = to;
    out.push({ from: a, to: b, label: days > 183 ? `${MONTHS[Number(a.slice(5, 7)) - 1]} ${a.slice(2, 4)}` : short(a) });
    a = addDays(b, 1);
  }
  return out;
}
export const taskSeries = (rows: DueRow[], from: string, to: string) => buckets(from, to).map((b) => ({ ...b, ...tally(rows.filter((r) => r.on_date >= b.from && r.on_date <= b.to)) }));

/** Average of every percentage goal at the end of each period. Periods before the first record are empty. `dayOf` gives the local date of a record. */
export function goalSeries(goals: CareGoal[], entries: CareEntry[], from: string, to: string, today: string, dayOf: (iso: string) => string): (Bucket & { average: number | null })[] {
  const ids = new Set(goals.filter((g) => g.tracking === "percent").map((g) => g.id));
  const seen = entries.filter((e) => e.kind === "goal" && e.goal_id && ids.has(e.goal_id) && e.progress !== null).map((e) => ({ goal: e.goal_id!, at: e.recorded_at, day: dayOf(e.recorded_at), v: e.progress! })).sort((a, b) => a.at.localeCompare(b.at));
  return buckets(from, to).map((b) => {
    const latest = new Map<string, number>();
    if (b.from <= today) for (const s of seen) if (s.day <= b.to) latest.set(s.goal, s.v);
    const v = [...latest.values()];
    return { ...b, average: v.length ? Math.round(v.reduce((x, y) => x + y, 0) / v.length) : null };
  });
}

export function spread(values: number[]): { average: number; median: number; lowest: number } | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b), mid = s.length >> 1;
  return { average: Math.round(s.reduce((a, b) => a + b, 0) / s.length), median: Math.round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2), lowest: s[0] };
}
/** Percentage goals still being worked on, or already achieved. Closed goals would drag the figures down for no reason. */
export const goalSpread = (goals: CareGoal[], today: string) => spread(goals.filter((g) => g.tracking === "percent" && goalState(g, today) !== "closed").map((g) => (goalState(g, today) === "achieved" ? 100 : g.progress)));

export function ratings(entries: CareEntry[], pick: { strategy?: string; goal?: string }): { average: number; count: number } | null {
  const r = entries.filter((e) => e.kind === "strategy" && e.rating && (!pick.strategy || e.strategy_id === pick.strategy) && (!pick.goal || e.goal_id === pick.goal)).map((e) => e.rating!);
  return r.length ? { average: Math.round((r.reduce((a, b) => a + b, 0) / r.length) * 10) / 10, count: r.length } : null;
}
/** "3 days", "6 weeks", "14 months" since a date. */
export function ageText(from: string, today: string): string {
  const d = Math.round((Date.parse(today) - Date.parse(from)) / 86400000);
  if (d < 0) return "Not started";
  const [n, w] = d < 28 ? [d, "day"] : d < 90 ? [Math.floor(d / 7), "week"] : [Math.floor(d / 30.44), "month"];
  return `${n} ${w}${n === 1 ? "" : "s"}`;
}

export type ProgressRow = { plan: CarePlanRow; client: string; stage: string; tasks: Tally; goals: ReturnType<typeof goalSpread>; goalCount: number; achieved: number; stars: number | null; strategies: number };
export function progressRows(plans: CarePlanRow[], names: Map<string, string>, goals: CareGoal[], strategies: CareStrategy[], entries: CareEntry[], due: DueRow[], today: string): ProgressRow[] {
  return plans.map((plan) => {
    const mine = goals.filter((g) => g.plan_id === plan.id);
    return {
      plan, client: names.get(plan.client_id) ?? "Client", stage: STAGES[planStage(plan, today)].label, tasks: tally(due.filter((d) => d.plan_id === plan.id)),
      goals: goalSpread(mine, today), goalCount: mine.length, achieved: mine.filter((g) => goalState(g, today) === "achieved").length,
      stars: ratings(entries.filter((e) => e.plan_id === plan.id), {})?.average ?? null, strategies: strategies.filter((s) => s.plan_id === plan.id).length,
    };
  });
}
export function progressCsv(rows: ProgressRow[]): unknown[][] {
  const pc = (n: number | null | undefined) => (n == null ? "" : `${n}%`);
  return [["Client", "Care plan", "Status", "Starts", "Ends", "Review due", "Tasks due", "Done", "Not done", "Not recorded", "Completed", "Goals", "Goals achieved", "Average goal progress", "Median goal progress", "Lowest goal progress", "Strategies", "Average strategy rating"],
    ...rows.map((r) => [r.client, r.plan.title, r.stage, r.plan.start_date, r.plan.end_date ?? "", r.plan.review_date ?? "", r.tasks.due, r.tasks.done, r.tasks.not_done, r.tasks.missed, pc(r.tasks.percent), r.goalCount, r.achieved,
      pc(r.goals?.average), pc(r.goals?.median), pc(r.goals?.lowest), r.strategies, r.stars ?? ""])];
}
export type ActivityRow = CareEntry & { client: string; plan: string; goal: string };
export function activityCsv(rows: ActivityRow[], when: (iso: string) => string): unknown[][] {
  return [["When", "Client", "Care plan", "Goal", "Type", "Name", "Result", "Note", "Staff"], ...rows.map((e) => [when(e.recorded_at), e.client, e.plan, e.goal, { task: "Task", goal: "Goal", strategy: "Strategy" }[e.kind], e.name, entryText(e), e.note ?? "", e.caregivers?.name ?? ""])];
}
