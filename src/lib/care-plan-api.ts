import { supabase } from "@/lib/supabase/client";
import type { CareEntry, CareGoal, CarePlanRow, CareTask, FocusArea, PlanParts } from "./care-plan-rules";
import { must } from "./facilities";

const PLAN = "id,client_id,title,start_date,end_date,review_date,reviewed_at,reviewed_by,status,created_at";
export type Overlap = { id: string; title: string; start_date: string; end_date: string; change: "archive" | "shorten" | "delay"; new_start: string; new_end: string };
export type PlanLog = { id: number; plan_id: string; action: string; detail: Record<string, string | null>; user_id: string | null; at: string };
type Part = "care_plan_focus" | "care_plan_goals" | "care_plan_tasks";

export const careApi = {
  plans: (client?: string) => {
    const q = supabase.from("care_plans").select(PLAN).order("start_date", { ascending: false });
    return must<CarePlanRow[]>(client ? q.eq("client_id", client) : q);
  },
  /** `goalsOnly` leaves out task records, which would crowd out goal records across many plans. */
  parts: async (plans: string[], goalsOnly = false): Promise<PlanParts> => {
    if (!plans.length) return { focus: [], goals: [], tasks: [], entries: [] };
    const of = (t: string, order = "created_at") => supabase.from(t).select("*").in("plan_id", plans).order(order);
    const records = supabase.from("care_entries").select("id,plan_id,goal_id,task_id,kind,name,shift_id,outcome,progress,note,recorded_at,caregivers(name)").in("plan_id", plans).order("recorded_at", { ascending: false }).limit(1000);
    const [focus, goals, tasks, entries] = await Promise.all([
      must<FocusArea[]>(of("care_plan_focus")), must<CareGoal[]>(of("care_plan_goals")), must<CareTask[]>(of("care_plan_tasks")),
      must<CareEntry[]>(goalsOnly ? records.eq("kind", "goal") : records),
    ]);
    return { focus, goals, tasks, entries };
  },
  log: async (plan: string) => {
    const rows = await must<PlanLog[]>(supabase.from("care_plan_log").select("*").eq("plan_id", plan).order("at", { ascending: false }).limit(200));
    const ids = [...new Set(rows.map((r) => r.user_id).filter((x): x is string => !!x))];
    const people = ids.length ? await must<any[]>(supabase.from("profiles").select("id,first_name,last_name,email").in("id", ids)) : [];
    const who = new Map(people.map((p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email]));
    return rows.map((r) => ({ ...r, who: r.user_id ? who.get(r.user_id) ?? "Office" : "System" }));
  },
  savePlan: (p: { id?: string; client_id: string; title: string; start_date: string; end_date: string; review_date: string; copy_active?: boolean }) => must<string>(supabase.rpc("save_care_plan", { p })),
  overlaps: (plan: string) => must<Overlap[]>(supabase.rpc("care_plan_overlaps", { p_plan: plan })),
  enable: (plan: string, adjust: boolean) => must(supabase.rpc("enable_care_plan", { p_plan: plan, p_adjust: adjust })),
  archive: (plan: string) => must(supabase.rpc("archive_care_plan", { p_plan: plan })),
  review: (plan: string, next: string | null, reviewed: boolean) => must(supabase.rpc("review_care_plan", { p_plan: plan, p_next: next, p_reviewed: reviewed })),
  savePart: (table: Part, id: string | null, row: object) => must(id ? supabase.from(table).update(row).eq("id", id).select("id") : supabase.from(table).insert(row).select("id")),
  removePart: (table: Part, id: string) => must(supabase.from(table).delete().eq("id", id).select("id")),
};
