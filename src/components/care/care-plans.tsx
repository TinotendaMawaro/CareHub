"use client";

import { useCallback, useEffect, useState } from "react";
import { Archive, CalendarCheck, Download, HeartHandshake, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { careApi, type PlanLog } from "@/lib/care-plan-api";
import { GOAL_STATES, entryText, goalState, planStage, recordsCsv, taskStats, whenText, type CareGoal, type CarePlanRow, type CareStrategy, type CareTask, type FocusArea, type PlanParts } from "@/lib/care-plan-rules";
import { downloadCsv } from "@/lib/csv";
import { plainError } from "@/lib/document-files";
import { formatWhen, isoToZonedInput } from "@/lib/format";
import { addDays } from "@/lib/week";
import { cn } from "@/lib/utils";
import { GoalProgress, StageBadge } from "./care-bits";
import { EnableDialog, FocusDialog, GoalDialog, PlanDialog, ReviewDialog, StrategyDialog, TaskDialog } from "./care-dialogs";
import { CareProgress, Stars, goalDates } from "./care-progress";
import { ratings } from "@/lib/care-report";

type Open =
  | { kind: "plan"; plan?: CarePlanRow } | { kind: "focus"; focus?: FocusArea } | { kind: "goal"; focusId: string; goal?: CareGoal }
  | { kind: "task"; goalId: string; task?: CareTask } | { kind: "strategy"; goalId: string; strategy?: CareStrategy } | { kind: "enable" } | { kind: "review" };

const LOG: Record<string, string> = { plan_created: "Created", plan_enabled: "Enabled", plan_archived: "Archived", dates_changed: "Dates changed", plan_reviewed: "Reviewed", review_date_changed: "Review date changed", plan_edited: "Edited" };
function logDetail(l: PlanLog): string {
  const d = l.detail ?? {};
  if (l.action === "plan_edited") return `${{ insert: "Added", update: "Changed", delete: "Removed" }[d.change ?? ""] ?? "Changed"} ${d.what} "${d.name}"`;
  if (l.action === "dates_changed") return `Now ${showDate(d.new_start!)} to ${showDate(d.new_end!)}, to make room for ${d.because}`;
  if (l.action === "plan_archived" && d.because) return `Replaced by ${d.because}`;
  if (l.action.includes("review")) return d.new_date ? `Next review ${showDate(d.new_date)}` : "No further review set";
  return l.action === "plan_created" && d.copied_from ? "Copied from the earlier plan" : "";
}

export function CarePlans({ clientId, clientName }: { clientId: string; clientName: string }) {
  const { org } = useOrganisation();
  const { toast } = useToast();
  const tz = org.timezone;
  const today = isoToZonedInput(new Date(), tz).slice(0, 10);
  const [plans, setPlans] = useState<CarePlanRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [parts, setParts] = useState<(PlanParts & { id: string }) | null>(null);
  const [log, setLog] = useState<Awaited<ReturnType<typeof careApi.log>>>([]);
  const [view, setView] = useState<"plan" | "progress" | "records" | "changes">("plan");
  const [open, setOpen] = useState<Open | null>(null);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(() => careApi.plans(clientId).then((p) => { setPlans(p); setError(null); }, (e) => setError(plainError(e))), [clientId]);
  useEffect(() => { void load(); }, [load]);
  const current = plans?.find((p) => planStage(p, today) === "active");
  const plan = plans?.find((p) => p.id === picked) ?? current ?? plans?.find((p) => p.status !== "archived") ?? plans?.[0];
  const planId = plan?.id;
  const loadParts = useCallback(async () => {
    if (!planId) return;
    try {
      const [p, l] = await Promise.all([careApi.parts([planId]), careApi.log(planId)]);
      setParts({ ...p, id: planId }); setLog(l);
    } catch (e) { toast({ title: "Could not load the plan", description: plainError(e), variant: "destructive" }); }
  }, [planId, toast]);
  useEffect(() => { setView("plan"); void loadParts(); }, [loadParts]);

  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  if (!plans) return <p className="p-6 text-sm text-muted-foreground">Loading care plans...</p>;

  const refresh = () => { setOpen(null); void load(); void loadParts(); };
  const latest = plans.filter((p) => p.status === "enabled" && p.start_date <= today).sort((a, b) => (b.end_date ?? "").localeCompare(a.end_date ?? ""))[0];
  const stage = plan && planStage(plan, today);
  const canEdit = stage === "draft" || stage === "planned" || stage === "active";
  const mine = parts?.id === planId ? parts : null;
  const old = plans.filter((p) => p.status === "archived").length;
  const act = async (fn: () => Promise<unknown>, done: string) => { try { await fn(); toast({ title: done }); refresh(); } catch (e) { toast({ title: "Could not do that", description: plainError(e), variant: "destructive" }); } };
  const drop = async (table: Parameters<typeof careApi.removePart>[0], id: string, name: string) => {
    if (await confirmDialog({ title: `Remove "${name}"?`, description: "Anything staff already recorded is kept in the records.", confirmLabel: "Remove" })) await act(() => careApi.removePart(table, id), "Removed");
  };
  const icons = (name: string, edit: () => void, remove: () => void) => canEdit && (
    <span className="flex shrink-0">
      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Edit ${name}`} onClick={edit}><Pencil className="h-3.5 w-3.5" /></Button>
      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Remove ${name}`} onClick={remove}><Trash2 className="h-3.5 w-3.5" /></Button>
    </span>
  );

  return (
    <div className="space-y-4">
      {plans.length === 0 ? (
        <Card><EmptyState icon={<HeartHandshake className="h-10 w-10" />} title="No care plan yet" description={`Set out what ${clientName} is working towards, and the tasks staff do on each shift to get there.`} action={<Button onClick={() => setOpen({ kind: "plan" })}><Plus className="mr-1.5 h-4 w-4" />New care plan</Button>} /></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
          <div className="space-y-2">
            <Button className="w-full" variant="outline" onClick={() => setOpen({ kind: "plan" })}><Plus className="mr-1.5 h-4 w-4" />New care plan</Button>
            {plans.filter((p) => showAll || p.status !== "archived" || p.id === planId).map((p) => (
              <button key={p.id} type="button" aria-pressed={p.id === planId} onClick={() => setPicked(p.id)} className={cn("w-full rounded-lg border bg-card p-3 text-left transition-colors hover:bg-accent/40", p.id === planId && "border-primary ring-1 ring-primary")}>
                <span className="flex items-start justify-between gap-2"><span className="min-w-0 break-words text-sm font-medium">{p.title}</span><StageBadge stage={planStage(p, today)} /></span>
                <span className="mt-1 block text-xs text-muted-foreground">{showDate(p.start_date)} to {p.end_date ? showDate(p.end_date) : "no end date"}</span>
              </button>
            ))}
            {old > 0 && <Button size="sm" variant="ghost" onClick={() => setShowAll(!showAll)}>{showAll ? "Hide archived" : `Show ${old} archived`}</Button>}
          </div>

          {plan && stage && (
            <Card className="min-w-0">
              <CardContent className="space-y-5 pt-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="flex flex-wrap items-center gap-2 break-words text-xl font-semibold">{plan.title}<StageBadge stage={stage} /></h2>
                    <p className="text-sm text-muted-foreground">{showDate(plan.start_date)} to {plan.end_date ? showDate(plan.end_date) : "no end date"}</p>
                    {(stage === "planned" || stage === "active") && (
                      <p className={cn("text-sm", plan.review_date && plan.review_date < today ? "font-medium text-destructive" : plan.review_date && plan.review_date <= addDays(today, 7) ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
                        {plan.review_date ? `Review ${plan.review_date < today ? "was due" : "due"} ${showDate(plan.review_date)}` : "No review date set"}{plan.reviewed_at ? `. Last reviewed ${showDate(isoToZonedInput(plan.reviewed_at, tz).slice(0, 10))}` : ""}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {stage === "draft" && <><Button size="sm" onClick={() => setOpen({ kind: "enable" })}><Play className="mr-1.5 h-4 w-4" />Enable</Button><Button size="sm" variant="outline" onClick={() => setOpen({ kind: "plan", plan })}><Pencil className="mr-1.5 h-4 w-4" />Name and dates</Button></>}
                    {(stage === "planned" || stage === "active") && <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "review" })}><CalendarCheck className="mr-1.5 h-4 w-4" />Review</Button>}
                    {stage !== "archived" && <Button size="sm" variant="ghost" onClick={async () => {
                      const draft = stage === "draft";
                      if (await confirmDialog({ title: draft ? "Delete this draft?" : `Archive ${plan.title}?`, description: draft ? "It has never been shown to staff. This cannot be undone." : "Staff stop seeing it straight away. Its records are kept.", confirmLabel: draft ? "Delete" : "Archive", destructive: draft })) await act(() => careApi.archive(plan.id), draft ? "Draft deleted" : "Archived");
                    }}>{stage === "draft" ? <><Trash2 className="mr-1.5 h-4 w-4" />Delete draft</> : <><Archive className="mr-1.5 h-4 w-4" />Archive</>}</Button>}
                  </div>
                </div>

                <div className="flex flex-wrap gap-x-4 gap-y-1 border-b text-sm" role="tablist" aria-label="Care plan sections">
                  {([["plan", "Goals and tasks"], ["progress", "Progress"], ["records", `Records${mine?.entries.length ? ` (${mine.entries.length})` : ""}`], ["changes", "Change log"]] as const).map(([k, l]) => (
                    <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)} className={cn("-mb-px border-b-2 pb-2", view === k ? "border-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground")}>{l}</button>
                  ))}
                </div>
                {!mine && <p className="text-sm text-muted-foreground">Loading...</p>}

                {mine && view === "plan" && (
                  <div className="space-y-6">
                    {stage === "active" && <p className="text-xs text-muted-foreground">This plan is in use. Changes reach staff straight away and are kept in the change log.</p>}
                    {mine.focus.length === 0 && <p className="text-sm text-muted-foreground">Start with a focus area, then add the goals inside it and the tasks that support each goal.</p>}
                    {mine.focus.map((f) => (
                      <section key={f.id} className="space-y-3">
                        <div className="flex items-start justify-between gap-2 border-b pb-1.5">
                          <div className="min-w-0"><h3 className="break-words font-semibold">{f.name}</h3>{f.description && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{f.description}</p>}</div>
                          {icons(f.name, () => setOpen({ kind: "focus", focus: f }), () => void drop("care_plan_focus", f.id, f.name))}
                        </div>
                        {mine.goals.filter((g) => g.focus_id === f.id).map((g) => (
                          <article key={g.id} className="rounded-lg border border-l-4 p-4" style={{ borderLeftColor: g.colour }}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 space-y-1"><h4 className="break-words font-medium">{g.name}</h4>{g.description && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{g.description}</p>}<div className="flex flex-wrap items-center gap-x-3 gap-y-1">{goalState(g, today) !== "open" && <Badge variant="secondary">{GOAL_STATES[goalState(g, today)]}</Badge>}<GoalProgress goal={g} entries={mine.entries} /></div>{goalDates(g) && <p className="text-xs text-muted-foreground">{goalDates(g)}</p>}</div>
                              {icons(g.name, () => setOpen({ kind: "goal", focusId: f.id, goal: g }), () => void drop("care_plan_goals", g.id, g.name))}
                            </div>
                            <ul className="mt-2 divide-y">
                              {mine.tasks.filter((t) => t.goal_id === g.id).map((t) => {
                                const s = taskStats(mine.entries, t.id);
                                return (
                                  <li key={t.id} className="flex items-start justify-between gap-2 py-2 text-sm">
                                    <div className="min-w-0">
                                      <p className="break-words">{t.name}{t.mandatory && <Badge variant="outline" className="ml-1.5 h-5 px-1.5 text-[10px]">Required</Badge>}</p>
                                      <p className="text-xs text-muted-foreground">{whenText(t)}{t.allow_multiple ? ", more than once a shift" : ""}{s.percent !== null ? `. Done ${s.done} of ${s.recorded} times` : ""}</p>
                                    </div>
                                    {icons(t.name, () => setOpen({ kind: "task", goalId: g.id, task: t }), () => void drop("care_plan_tasks", t.id, t.name))}
                                  </li>
                                );
                              })}
                            </ul>
                            {mine.strategies.some((s) => s.goal_id === g.id) && (
                              <div className="mt-1 border-t pt-2">
                                <p className="text-xs font-medium text-muted-foreground">Strategies</p>
                                <ul className="divide-y">{mine.strategies.filter((s) => s.goal_id === g.id).map((s) => (
                                  <li key={s.id} className="flex items-start justify-between gap-2 py-2 text-sm"><div className="min-w-0"><p className="break-words">{s.name}</p>{s.description && <p className="whitespace-pre-wrap text-xs text-muted-foreground">{s.description}</p>}<Stars r={ratings(mine.entries, { strategy: s.id })} /></div>{icons(s.name, () => setOpen({ kind: "strategy", goalId: g.id, strategy: s }), () => void drop("care_plan_strategies", s.id, s.name))}</li>
                                ))}</ul>
                              </div>
                            )}
                            {canEdit && <div className="mt-1 flex flex-wrap gap-1"><Button size="sm" variant="ghost" className="h-8 px-2" onClick={() => setOpen({ kind: "task", goalId: g.id })}><Plus className="mr-1 h-4 w-4" />Add task</Button><Button size="sm" variant="ghost" className="h-8 px-2" onClick={() => setOpen({ kind: "strategy", goalId: g.id })}><Plus className="mr-1 h-4 w-4" />Add strategy</Button></div>}
                          </article>
                        ))}
                        {canEdit && <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "goal", focusId: f.id })}><Plus className="mr-1 h-4 w-4" />Add goal</Button>}
                      </section>
                    ))}
                    {canEdit && <Button variant={mine.focus.length ? "outline" : "default"} onClick={() => setOpen({ kind: "focus" })}><Plus className="mr-1.5 h-4 w-4" />Add focus area</Button>}
                  </div>
                )}

                {mine && view === "progress" && <CareProgress key={plan.id} plan={plan} parts={mine} clientName={clientName} tz={tz} today={today} />}

                {mine && view === "records" && (
                  <div className="space-y-3">
                    {mine.entries.length === 0 ? <p className="text-sm text-muted-foreground">Nothing recorded yet. Staff record tasks and goals from the shift in the app.</p> : (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm text-muted-foreground">{mine.entries.length >= 1000 ? "The latest 1,000 records" : `${mine.entries.length} records`}</p>
                          <Button size="sm" variant="outline" onClick={() => downloadCsv(`care-records-${clientName.replace(/\W+/g, "-").toLowerCase()}.csv`, recordsCsv(mine.entries, (i) => isoToZonedInput(i, tz).replace("T", " ")))}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button></div>
                        <ul className="max-h-[32rem] divide-y overflow-y-auto">
                          {mine.entries.map((e) => (
                            <li key={e.id} className="py-2 text-sm">
                              <p><b className="font-medium">{e.name}</b> <span className={cn(e.outcome === "not_done" ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-300")}>{entryText(e)}</span></p>
                              {e.note && <p className="whitespace-pre-wrap break-words">{e.note}</p>}
                              <p className="text-xs text-muted-foreground">{e.caregivers?.name ?? "Staff"}, {formatWhen(e.recorded_at, tz)}</p>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}

                {mine && view === "changes" && (
                  <ol className="space-y-3 border-l pl-4">
                    {log.map((l) => <li key={l.id} className="text-sm"><p className="font-medium">{LOG[l.action] ?? l.action}</p>{logDetail(l) && <p>{logDetail(l)}</p>}<p className="text-xs text-muted-foreground">{l.who}, {formatWhen(l.at, tz)}</p></li>)}
                  </ol>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {open?.kind === "plan" && <PlanDialog clientId={clientId} plan={open.plan} canCopy={latest?.title} today={today} onClose={() => setOpen(null)} onSaved={(id) => { setPicked(id); refresh(); }} />}
      {plan && mine && open?.kind === "focus" && <FocusDialog planId={plan.id} focus={open.focus} onClose={() => setOpen(null)} onSaved={refresh} />}
      {plan && mine && open?.kind === "goal" && <GoalDialog planId={plan.id} focus={mine.focus} focusId={open.focusId} goal={open.goal} onClose={() => setOpen(null)} onSaved={refresh} />}
      {plan && mine && open?.kind === "task" && <TaskDialog planId={plan.id} goals={mine.goals} goalId={open.goalId} task={open.task} onClose={() => setOpen(null)} onSaved={refresh} />}
      {plan && mine && open?.kind === "strategy" && <StrategyDialog planId={plan.id} goals={mine.goals} goalId={open.goalId} strategy={open.strategy} onClose={() => setOpen(null)} onSaved={refresh} />}
      {plan && open?.kind === "enable" && <EnableDialog plan={plan} onClose={() => setOpen(null)} onSaved={refresh} />}
      {plan && open?.kind === "review" && <ReviewDialog plan={plan} today={today} onClose={() => setOpen(null)} onSaved={refresh} />}
    </div>
  );
}
