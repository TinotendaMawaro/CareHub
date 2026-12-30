export type CareStage = "draft" | "planned" | "active" | "completed" | "archived";
export type CarePlanRow = {
  id: string; client_id: string; title: string; start_date: string; end_date: string | null; review_date: string | null; reviewed_at: string | null; reviewed_by: string | null;
  status: "draft" | "enabled" | "archived"; created_at: string;
};
export type FocusArea = { id: string; plan_id: string; name: string; description: string | null };
export type CareGoal = { id: string; plan_id: string; focus_id: string; name: string; description: string | null; colour: string; tracking: "none" | "percent" | "per_shift"; comment_required: boolean; progress: number; updated_at: string; started_on: string | null; achieved_on: string | null; closed_on: string | null };
export type CareStrategy = { id: string; plan_id: string; goal_id: string; name: string; description: string | null };
export type CareTask = { id: string; plan_id: string; goal_id: string; name: string; description: string | null; times: string[]; weekdays: number[]; every_weeks: number; mandatory: boolean; allow_multiple: boolean };
export type CareEntry = { id: string; plan_id: string; goal_id: string | null; task_id: string | null; strategy_id: string | null; rating: number | null; kind: "task" | "goal" | "strategy"; name: string; shift_id: string | null; outcome: "done" | "not_done" | null; progress: number | null; note: string | null; recorded_at: string; caregivers?: { name: string } | null };

export const STAGES: Record<CareStage, { label: string; tone: string }> = {
  draft: { label: "Draft", tone: "border-dashed text-muted-foreground" },
  planned: { label: "Planned", tone: "border-sky-300 text-sky-700 dark:text-sky-300" },
  active: { label: "Active", tone: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
  completed: { label: "Completed", tone: "bg-secondary" },
  archived: { label: "Archived", tone: "text-muted-foreground" },
};
export const TRACKING = { none: "Not tracked", percent: "Percentage", per_shift: "Each shift" } as const;
export const TIMES = [["morning", "Morning", "5am to 12pm"], ["afternoon", "Afternoon", "12pm to 5pm"], ["evening", "Evening", "5pm to 10pm"], ["night", "Night", "10pm to 5am"]] as const;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function planStage(p: Pick<CarePlanRow, "status" | "start_date" | "end_date">, today: string): CareStage {
  if (p.status !== "enabled") return p.status;
  return today < p.start_date ? "planned" : p.end_date && today > p.end_date ? "completed" : "active";
}

/** "Mon, Wed mornings, every 2 weeks" */
export function whenText(t: Pick<CareTask, "times" | "weekdays" | "every_weeks">): string {
  const days = t.weekdays.length === 0 || t.weekdays.length === 7 ? "Every day" : [...t.weekdays].sort().map((d) => DAYS[d - 1]).join(", ");
  const times = t.times.length === 0 || t.times.length === 4 ? "" : `, ${TIMES.filter(([k]) => t.times.includes(k)).map(([, l]) => l.toLowerCase()).join(" and ")}`;
  return days + times + (t.every_weeks > 1 ? `, every ${t.every_weeks} weeks` : "");
}

/** How often recorded answers say a task was done, and the reasons when it was not. */
export function taskStats(entries: CareEntry[], taskId: string) {
  const mine = entries.filter((e) => e.kind === "task" && e.task_id === taskId);
  const done = mine.filter((e) => e.outcome === "done").length;
  return { recorded: mine.length, done, percent: mine.length ? Math.round((done / mine.length) * 100) : null, missed: mine.filter((e) => e.outcome === "not_done") };
}

export type GoalState = "waiting" | "open" | "achieved" | "closed";
export const GOAL_STATES: Record<GoalState, string> = { waiting: "Not started", open: "In progress", achieved: "Achieved", closed: "Closed" };
export function goalState(g: Pick<CareGoal, "started_on" | "achieved_on" | "closed_on">, today: string): GoalState {
  if (g.achieved_on && g.achieved_on <= today) return "achieved";
  if (g.closed_on && g.closed_on <= today) return "closed";
  return g.started_on && g.started_on > today ? "waiting" : "open";
}

/** Progress of a goal: its latest percentage, or how many shifts worked on it. */
export function goalProgress(g: CareGoal, entries: CareEntry[]): { text: string; percent: number | null } {
  if (g.tracking === "none") return { text: "Not tracked", percent: null };
  if (g.tracking === "percent") return { text: `${g.progress}%`, percent: g.progress };
  const mine = entries.filter((e) => e.kind === "goal" && e.goal_id === g.id), yes = mine.filter((e) => e.outcome === "done").length;
  return { text: mine.length ? `${yes} of ${mine.length} shifts` : "Nothing recorded yet", percent: mine.length ? Math.round((yes / mine.length) * 100) : null };
}

export type PlanParts = { focus: FocusArea[]; goals: CareGoal[]; tasks: CareTask[]; strategies: CareStrategy[]; entries: CareEntry[] };
export function goalsCsv(goals: CareGoal[], plans: CarePlanRow[], parts: PlanParts, today: string): unknown[][] {
  return [["Goal", "Goal status", "Started", "Achieved", "Closed", "Plan status", "Care plan", "Focus area", "Tasks", "Strategies", "Progress", "Last updated", "Description"], ...goals.map((g) => {
    const p = plans.find((x) => x.id === g.plan_id);
    return [g.name, GOAL_STATES[goalState(g, today)], g.started_on ?? "", g.achieved_on ?? "", g.closed_on ?? "", p ? STAGES[planStage(p, today)].label : "", p?.title ?? "", parts.focus.find((f) => f.id === g.focus_id)?.name ?? "", parts.tasks.filter((t) => t.goal_id === g.id).map((t) => t.name).join("; "),
      parts.strategies.filter((s) => s.goal_id === g.id).map((s) => s.name).join("; "),
      goalProgress(g, parts.entries).text, g.updated_at.slice(0, 10), g.description ?? ""];
  })];
}
export function recordsCsv(entries: CareEntry[], when: (iso: string) => string): unknown[][] {
  return [["When", "Type", "Name", "Result", "Note", "Staff"], ...entries.map((e) => [when(e.recorded_at), { task: "Task", goal: "Goal", strategy: "Strategy" }[e.kind], e.name, entryText(e), e.note ?? "", e.caregivers?.name ?? ""])];
}
export const entryText = (e: Pick<CareEntry, "kind" | "outcome" | "progress"> & { rating?: number | null }) =>
  e.rating ? `${e.rating} of 5 stars` : e.progress != null ? `${e.progress}%` : e.kind === "goal" ? (e.outcome === "done" ? "Worked on" : "Not worked on") : e.outcome === "done" ? "Done" : "Not done";
