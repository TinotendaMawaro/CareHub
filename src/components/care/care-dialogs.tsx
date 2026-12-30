"use client";

import { useEffect, useState } from "react";
import { showDate } from "@/components/clients/client-journey";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { careApi, type Overlap } from "@/lib/care-plan-api";
import { TIMES, TRACKING, type CareGoal, type CarePlanRow, type CareTask, type FocusArea } from "@/lib/care-plan-rules";
import { plainError } from "@/lib/document-files";
import { addDays } from "@/lib/week";
import { cn } from "@/lib/utils";
import { GOAL_COLOURS, selectCls } from "./care-bits";

type Shell = { title: string; hint?: string; save: string; ready?: boolean; onSave: () => Promise<unknown>; onClose: () => void; children: React.ReactNode };
/** A form in a dialog that stays open, with the reason, when saving fails. */
function FormDialog({ title, hint, save, ready = true, onSave, onClose, children }: Shell) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className={hint ? undefined : "sr-only"}>{hint ?? title}</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true); setError(null);
          try { await onSave(); } catch (x) { setError(plainError(x)); setBusy(false); }
        }}>
          {children}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !ready}>{busy ? "Saving..." : save}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
const Check = ({ on, set, children }: { on: boolean; set: (v: boolean) => void; children: React.ReactNode }) => (
  <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={on} onCheckedChange={(v) => set(!!v)} /><span>{children}</span></label>
);

export function PlanDialog({ clientId, plan, canCopy, today, onClose, onSaved }: { clientId: string; plan?: CarePlanRow; canCopy?: string; today: string; onClose: () => void; onSaved: (id: string) => void }) {
  const [v, setV] = useState({ title: plan?.title ?? "", start: plan?.start_date ?? today, end: plan?.end_date ?? addDays(today, 364), review: plan?.review_date ?? (plan ? "" : addDays(today, 180)), copy: !!canCopy });
  return (
    <FormDialog title={plan ? "Name and dates" : "New care plan"} hint={plan ? undefined : "It starts as a draft. Staff see it only after you enable it."} save={plan ? "Save" : "Create draft"} ready={!!v.title.trim() && !!v.start && !!v.end} onClose={onClose}
      onSave={async () => onSaved(await careApi.savePlan({ id: plan?.id, client_id: clientId, title: v.title, start_date: v.start, end_date: v.end, review_date: v.review, copy_active: v.copy }))}>
      <div><Label htmlFor="cp-title">Plan name</Label><Input id="cp-title" autoFocus maxLength={120} placeholder="For example: Support plan 2027" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div><Label htmlFor="cp-start">Starts</Label><Input id="cp-start" type="date" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} /></div>
        <div><Label htmlFor="cp-end">Ends</Label><Input id="cp-end" type="date" min={v.start} value={v.end} onChange={(e) => setV({ ...v, end: e.target.value })} /></div>
        <div><Label htmlFor="cp-review">Review on</Label><Input id="cp-review" type="date" min={v.start} max={v.end} value={v.review} onChange={(e) => setV({ ...v, review: e.target.value })} /></div>
      </div>
      {canCopy && !plan && <Check on={v.copy} set={(copy) => setV({ ...v, copy })}>Copy focus areas, goals and tasks from {canCopy}</Check>}
    </FormDialog>
  );
}

export function FocusDialog({ planId, focus, onClose, onSaved }: { planId: string; focus?: FocusArea; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ name: focus?.name ?? "", description: focus?.description ?? "" });
  return (
    <FormDialog title={focus ? "Edit focus area" : "New focus area"} hint="A part of life the plan works on, such as daily living, health or community." save="Save" ready={!!v.name.trim()} onClose={onClose}
      onSave={async () => { await careApi.savePart("care_plan_focus", focus?.id ?? null, { plan_id: planId, name: v.name.trim(), description: v.description.trim() || null }); onSaved(); }}>
      <div><Label htmlFor="fa-name">Name</Label><Input id="fa-name" autoFocus maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
      <div><Label htmlFor="fa-desc">Description</Label><Textarea id="fa-desc" maxLength={2000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></div>
    </FormDialog>
  );
}

export function GoalDialog({ planId, focus, focusId, goal, onClose, onSaved }: { planId: string; focus: FocusArea[]; focusId: string; goal?: CareGoal; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ focus_id: goal?.focus_id ?? focusId, name: goal?.name ?? "", description: goal?.description ?? "", colour: goal?.colour ?? GOAL_COLOURS[0], tracking: goal?.tracking ?? ("none" as CareGoal["tracking"]), comment_required: goal?.comment_required ?? false });
  const help = { none: "Staff see the goal but record nothing against it.", percent: "Staff set how far along the goal is, from 0 to 100%.", per_shift: "Staff say on each shift whether they worked on it." }[v.tracking];
  return (
    <FormDialog title={goal ? "Edit goal" : "New goal"} save="Save" ready={!!v.name.trim()} onClose={onClose}
      onSave={async () => { await careApi.savePart("care_plan_goals", goal?.id ?? null, { ...v, plan_id: planId, name: v.name.trim(), description: v.description.trim() || null, comment_required: v.tracking !== "none" && v.comment_required }); onSaved(); }}>
      <div><Label htmlFor="g-name">Goal</Label><Input id="g-name" autoFocus maxLength={160} placeholder="What the client wants to achieve" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
      <div><Label htmlFor="g-desc">Description</Label><Textarea id="g-desc" maxLength={2000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="g-focus">Focus area</Label><select id="g-focus" className={selectCls} value={v.focus_id} onChange={(e) => setV({ ...v, focus_id: e.target.value })}>{focus.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></div>
        <fieldset><legend className="text-sm font-medium">Colour</legend>
          <div className="flex flex-wrap gap-1.5 pt-2">{GOAL_COLOURS.map((c, i) => <label key={c} className="cursor-pointer rounded-full p-0.5 ring-offset-2 has-[:checked]:ring-2 has-[:checked]:ring-ring has-[:focus-visible]:ring-2"><input type="radio" name="goal-colour" className="sr-only" aria-label={`Colour ${i + 1}`} checked={v.colour === c} onChange={() => setV({ ...v, colour: c })} /><span className="block h-6 w-6 rounded-full" style={{ background: c }} /></label>)}</div>
        </fieldset>
      </div>
      <div><Label htmlFor="g-track">Track progress</Label><select id="g-track" className={selectCls} value={v.tracking} onChange={(e) => setV({ ...v, tracking: e.target.value as CareGoal["tracking"] })}>{Object.entries(TRACKING).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><p className="mt-1 text-xs text-muted-foreground">{help}</p></div>
      {v.tracking !== "none" && <Check on={v.comment_required} set={(x) => setV({ ...v, comment_required: x })}>Staff must add a comment each time</Check>}
    </FormDialog>
  );
}

export function TaskDialog({ planId, goals, goalId, task, onClose, onSaved }: { planId: string; goals: CareGoal[]; goalId: string; task?: CareTask; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ goal_id: task?.goal_id ?? goalId, name: task?.name ?? "", description: task?.description ?? "", times: task?.times ?? [], weekdays: task?.weekdays ?? [], every_weeks: task?.every_weeks ?? 1, mandatory: task?.mandatory ?? false, allow_multiple: task?.allow_multiple ?? false });
  const pick = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  const pill = (on: boolean) => cn("rounded-md border px-3 py-1.5 text-sm transition-colors", on ? "border-primary bg-primary/15 font-medium" : "hover:bg-accent/60");
  return (
    <FormDialog title={task ? "Edit task" : "New task"} hint="Staff see it on every shift it is due." save="Save" ready={!!v.name.trim()} onClose={onClose}
      onSave={async () => { await careApi.savePart("care_plan_tasks", task?.id ?? null, { ...v, plan_id: planId, name: v.name.trim(), description: v.description.trim() || null, weekdays: [...v.weekdays].sort() }); onSaved(); }}>
      <div><Label htmlFor="t-name">Task</Label><Input id="t-name" autoFocus maxLength={160} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
      <div><Label htmlFor="t-desc">How to do it</Label><Textarea id="t-desc" maxLength={2000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></div>
      <div><Label htmlFor="t-goal">Goal</Label><select id="t-goal" className={selectCls} value={v.goal_id} onChange={(e) => setV({ ...v, goal_id: e.target.value })}>{goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
      <fieldset><legend className="text-sm font-medium">Time of day</legend><div className="mt-1.5 flex flex-wrap gap-1.5">{TIMES.map(([k, l, h]) => <button key={k} type="button" title={h} aria-pressed={v.times.includes(k)} className={pill(v.times.includes(k))} onClick={() => setV({ ...v, times: pick(v.times, k) })}>{l}</button>)}</div>{v.times.length === 0 && <p className="mt-1 text-xs text-muted-foreground">Any time</p>}</fieldset>
      <fieldset><legend className="text-sm font-medium">Days</legend><div className="mt-1.5 flex flex-wrap gap-1.5">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((l, i) => <button key={l} type="button" aria-pressed={v.weekdays.includes(i + 1)} className={pill(v.weekdays.includes(i + 1))} onClick={() => setV({ ...v, weekdays: pick(v.weekdays, i + 1) })}>{l}</button>)}</div>{v.weekdays.length === 0 && <p className="mt-1 text-xs text-muted-foreground">Every day</p>}</fieldset>
      <div className="flex items-center gap-2 text-sm"><Label htmlFor="t-weeks">Repeat every</Label><Input id="t-weeks" type="number" min={1} max={12} className="w-20" value={v.every_weeks} onChange={(e) => setV({ ...v, every_weeks: Math.min(12, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} />week{v.every_weeks === 1 ? "" : "s"}</div>
      <Check on={v.mandatory} set={(mandatory) => setV({ ...v, mandatory })}>Staff must record this before they can finish the shift</Check>
      <Check on={v.allow_multiple} set={(allow_multiple) => setV({ ...v, allow_multiple })}>Can be recorded more than once in a shift, such as repositioning or fluids</Check>
    </FormDialog>
  );
}

export function EnableDialog({ plan, onClose, onSaved }: { plan: CarePlanRow; onClose: () => void; onSaved: () => void }) {
  const [hits, setHits] = useState<Overlap[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adjust, setAdjust] = useState(false);
  useEffect(() => { careApi.overlaps(plan.id).then(setHits, (e) => { setHits([]); setError(plainError(e)); }); }, [plan.id]);
  const range = (a: string, b: string) => `${showDate(a)} to ${showDate(b)}`;
  return (
    <FormDialog title={`Enable ${plan.title}?`} hint={`Staff on shifts from ${range(plan.start_date, plan.end_date!)} will see its goals and tasks. Its name and dates can no longer be changed.`} save="Enable plan" ready={!!hits && (!hits.length || adjust)} onClose={onClose}
      onSave={async () => { await careApi.enable(plan.id, adjust); onSaved(); }}>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!!hits?.length && (
        <div className="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
          <p className="font-medium">A client can only have one plan at a time, and these overlap:</p>
          <ul className="space-y-1.5">{hits.map((o) => <li key={o.id}><b className="font-medium">{o.title}</b> ({range(o.start_date, o.end_date)}) will {o.change === "archive" ? "be archived" : o.change === "shorten" ? `end earlier, on ${showDate(o.new_end)}` : `start later, on ${showDate(o.new_start)}`}.</li>)}</ul>
          <Check on={adjust} set={setAdjust}>Change {hits.length === 1 ? "it" : "them"} to fit</Check>
        </div>
      )}
    </FormDialog>
  );
}

export function ReviewDialog({ plan, today, onClose, onSaved }: { plan: CarePlanRow; today: string; onClose: () => void; onSaved: () => void }) {
  const [reviewed, setReviewed] = useState(!!plan.review_date && plan.review_date <= addDays(today, 14));
  const [next, setNext] = useState(plan.review_date && plan.review_date > today && !reviewed ? plan.review_date : "");
  const badNext = !!next && (next <= today || (!!plan.end_date && next > plan.end_date));
  return (
    <FormDialog title="Review" hint={plan.review_date ? `Due ${showDate(plan.review_date)}.` : "No review date is set."} save="Save" ready={!badNext} onClose={onClose}
      onSave={async () => { await careApi.review(plan.id, next || null, reviewed); onSaved(); }}>
      <Check on={reviewed} set={setReviewed}>This plan has been reviewed today</Check>
      <div><Label htmlFor="r-next">Next review</Label><Input id="r-next" type="date" min={addDays(today, 1)} max={plan.end_date ?? undefined} value={next} onChange={(e) => setNext(e.target.value)} />
        <p className={cn("mt-1 text-xs", badNext ? "text-destructive" : "text-muted-foreground")}>{badNext ? "Choose a date after today and before the plan ends." : "Leave empty if no more reviews are needed. The client list flags it a week before."}</p></div>
    </FormDialog>
  );
}
