import { supabase } from "@/lib/supabase/client";
import { FACILITY_KINDS, type Facility, type FormQuestion } from "./facility-rules";

export * from "./facility-rules";

const NEEDS_UPDATE = "The database needs the facilities and care plans update before this will work.";
const MISSING = new Set(["PGRST202", "PGRST205", "PGRST204", "42P01", "42703"]);
/** Runs a query and throws its error in words people can use. */
export async function must<T>(q: PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>): Promise<T> {
  const { data, error } = await q;
  if (error) throw new Error(MISSING.has(error.code ?? "") ? NEEDS_UPDATE : error.code === "23505" ? "That is already in the list." : error.message);
  return data as T;
}

export type SiteTask = { label: string; mandatory: boolean };
export type SiteForm = { id: string; site_id: string; title: string; mandatory: boolean; questions: FormQuestion[] };
export type Closure = { id: string; site_id: string; starts_on: string; ends_on: string; reason: string | null };
export type ShiftForm = { id: string | null; title: string; mandatory: boolean; added_later: boolean; response: { answers: { label: string; value: string }[]; by: string | null; at: string } | null };

export const facilityApi = {
  list: async (): Promise<Facility[]> => {
    const rows = await must<any[]>(supabase.from("sites").select("*").eq("active", true).order("name"));
    return rows.map((r) => ({ ...r, hours: r.hours ?? [], attributes: r.attributes ?? [], parent_id: r.parent_id ?? null, kind: FACILITY_KINDS.some((k) => k.key === r.kind) ? r.kind : "other" }));
  },
  save: (id: string | null, row: Partial<Facility>) =>
    must<{ id: string }>(id ? supabase.from("sites").update(row).eq("id", id).select("id").single() : supabase.from("sites").insert(row).select("id").single()).then((r) => r.id),
  closures: (sites?: string[]) => must<Closure[]>(sites ? supabase.from("site_closures").select("*").in("site_id", sites).order("starts_on") : supabase.from("site_closures").select("*").order("starts_on")),
  addClosure: (row: Omit<Closure, "id">) => must(supabase.from("site_closures").insert(row).select("id")),
  removeClosure: (id: string) => must(supabase.from("site_closures").delete().eq("id", id).select("id")),
  people: async () => {
    const [c, s] = await Promise.all([must<{ site_id: string; client_id: string }[]>(supabase.from("site_clients").select("*")), must<{ site_id: string; caregiver_id: string }[]>(supabase.from("site_staff").select("*"))]);
    return { clients: c, staff: s };
  },
  addPerson: (site: string, kind: "client" | "staff", id: string) =>
    must(kind === "client" ? supabase.from("site_clients").insert({ site_id: site, client_id: id }).select("site_id") : supabase.from("site_staff").insert({ site_id: site, caregiver_id: id }).select("site_id")),
  removePerson: (site: string, kind: "client" | "staff", id: string) =>
    must(kind === "client" ? supabase.from("site_clients").delete().match({ site_id: site, client_id: id }).select("site_id") : supabase.from("site_staff").delete().match({ site_id: site, caregiver_id: id }).select("site_id")),
  tasks: (sites: string[]) => must<(SiteTask & { site_id: string })[]>(supabase.from("site_tasks").select("site_id,label,mandatory,sort").in("site_id", sites).order("sort")),
  saveTasks: (site: string, tasks: SiteTask[], apply: boolean) => must<number>(supabase.rpc("save_site_tasks", { p_site: site, p_tasks: tasks, p_apply: apply })),
  forms: (site: string) => must<SiteForm[]>(supabase.from("site_forms").select("id,site_id,title,mandatory,questions").eq("site_id", site).eq("active", true).order("title")),
  saveForm: (id: string | null, row: Partial<SiteForm>) => must(id ? supabase.from("site_forms").update(row).eq("id", id).select("id") : supabase.from("site_forms").insert(row).select("id")),
  // Kept, so answers already given still point at it.
  removeForm: (id: string) => must(supabase.from("site_forms").update({ active: false }).eq("id", id).select("id")),
  setShiftSite: (ids: string[], site: string | null, useAddress: boolean) => must<number>(supabase.rpc("set_shift_site", { p_ids: ids, p_site: site, p_use_address: useAddress })),
  shiftForms: (shift: string) => must<ShiftForm[]>(supabase.rpc("shift_forms", { p_shift: shift })),
  timesheet: (period: string, sites: string[]) => must<{ caregiver_id: string; shifts: number; pending: number; hours: number; pay: number }[]>(supabase.rpc("timesheet_site_totals", { p_period: period, p_sites: sites })),
};
