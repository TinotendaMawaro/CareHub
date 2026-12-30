import { supabase } from "@/lib/supabase/client";
import { must } from "./facilities";
import type { HeldRow, Posting, Qualification, StaffDoc, StaffMatch, SupportNeed } from "./match-rules";

export * from "./match-rules";

export type MatchSetup = { quals: Qualification[]; needs: SupportNeed[]; needQuals: { need_id: string; qualification_id: string }[]; clientNeeds: { need_id: string; client_id: string }[] };
export type Preferences = { genders: string[]; religions: string[]; languages: string[] };
export type ClientMatch = { needs: string[]; quals: string[]; prefs: Preferences; excluded: { caregiver_id: string; reason: string | null }[] };
export type StaffProfile = { gender: string | null; religion: string | null; languages: string[]; home_lat: number | null; home_lng: number | null };
export type Application = { caregiver_id: string; state: "applied" | "waitlisted" | "accepted" | "declined" | "withdrawn"; applied_at: string; caregivers: { name: string } | null };

/** Makes a link table hold exactly `ids` for one owner. */
async function setLinks(table: string, owner: string, ownerId: string, col: string, before: string[], ids: string[]) {
  const add = ids.filter((i) => !before.includes(i)), drop = before.filter((i) => !ids.includes(i));
  if (add.length) await must(supabase.from(table).insert(add.map((i) => ({ [owner]: ownerId, [col]: i }))).select(col));
  if (drop.length) await must(supabase.from(table).delete().eq(owner, ownerId).in(col, drop).select(col));
}

export const matchApi = {
  canEdit: () => must<boolean>(supabase.rpc("can_edit_match")),
  setup: async (): Promise<MatchSetup> => {
    const [quals, needs, needQuals, clientNeeds] = await Promise.all([
      must<Qualification[]>(supabase.from("qualifications").select("id,name,description,document_category").order("name")), must<SupportNeed[]>(supabase.from("support_needs").select("id,name,description").order("name")),
      must<MatchSetup["needQuals"]>(supabase.from("support_need_qualifications").select("need_id,qualification_id")), must<MatchSetup["clientNeeds"]>(supabase.from("client_support_needs").select("need_id,client_id")),
    ]);
    return { quals, needs, needQuals, clientNeeds };
  },
  saveQualification: (id: string | null, row: Omit<Qualification, "id">) => must(id ? supabase.from("qualifications").update(row).eq("id", id).select("id").single() : supabase.from("qualifications").insert(row).select("id").single()),
  removeQualification: (id: string) => must(supabase.from("qualifications").delete().eq("id", id).select("id")),
  saveNeed: async (id: string | null, row: Omit<SupportNeed, "id">, links: { quals: string[]; clients: string[] }, before: { quals: string[]; clients: string[] }) => {
    const saved = await must<{ id: string }>(id ? supabase.from("support_needs").update(row).eq("id", id).select("id").single() : supabase.from("support_needs").insert(row).select("id").single());
    await setLinks("support_need_qualifications", "need_id", saved.id, "qualification_id", before.quals, links.quals);
    await setLinks("client_support_needs", "need_id", saved.id, "client_id", before.clients, links.clients);
  },
  removeNeed: (id: string) => must(supabase.from("support_needs").delete().eq("id", id).select("id")),

  held: async (staff?: string) => {
    const rows = supabase.from("staff_qualifications").select("caregiver_id,qualification_id,expires_on,note");
    const docs = supabase.from("documents").select("caregiver_id,category,expiry_date").not("caregiver_id", "is", null).eq("archived", false).eq("status", "approved").limit(5000);
    const [r, d] = await Promise.all([must<HeldRow[]>(staff ? rows.eq("caregiver_id", staff) : rows), must<StaffDoc[]>(staff ? docs.eq("caregiver_id", staff) : docs)]);
    return { rows: r, docs: d };
  },
  setHeld: (row: HeldRow) => must(supabase.from("staff_qualifications").upsert(row).select("qualification_id")),
  dropHeld: (staff: string, q: string) => must(supabase.from("staff_qualifications").delete().match({ caregiver_id: staff, qualification_id: q }).select("qualification_id")),
  profile: async (staff: string): Promise<StaffProfile> =>
    (await must<StaffProfile | null>(supabase.from("staff_match_profiles").select("gender,religion,languages,home_lat,home_lng").eq("caregiver_id", staff).maybeSingle())) ?? { gender: null, religion: null, languages: [], home_lat: null, home_lng: null },
  about: async (staff: string) => (await must<{ about: string | null } | null>(supabase.from("caregivers").select("about").eq("id", staff).maybeSingle()))?.about ?? "",
  saveAbout: (staff: string, about: string) => must(supabase.from("caregivers").update({ about: about.trim() || null }).eq("id", staff).select("id")),
  saveProfile: (staff: string, p: StaffProfile) => must(supabase.from("staff_match_profiles").upsert({ caregiver_id: staff, ...p }).select("caregiver_id")),

  client: async (id: string): Promise<ClientMatch> => {
    const [needs, quals, prefs, excluded] = await Promise.all([
      must<{ need_id: string }[]>(supabase.from("client_support_needs").select("need_id").eq("client_id", id)), must<{ qualification_id: string }[]>(supabase.from("client_qualifications").select("qualification_id").eq("client_id", id)),
      must<Preferences | null>(supabase.from("client_match_preferences").select("genders,religions,languages").eq("client_id", id).maybeSingle()),
      must<ClientMatch["excluded"]>(supabase.from("client_excluded_staff").select("caregiver_id,reason").eq("client_id", id).order("created_at")),
    ]);
    return { needs: needs.map((n) => n.need_id), quals: quals.map((q) => q.qualification_id), prefs: prefs ?? { genders: [], religions: [], languages: [] }, excluded };
  },
  saveClient: async (id: string, before: ClientMatch, v: Pick<ClientMatch, "needs" | "quals" | "prefs">) => {
    await setLinks("client_support_needs", "client_id", id, "need_id", before.needs, v.needs);
    await setLinks("client_qualifications", "client_id", id, "qualification_id", before.quals, v.quals);
    await must(supabase.from("client_match_preferences").upsert({ client_id: id, ...v.prefs }).select("client_id"));
  },
  exclude: (client: string, staff: string, reason: string) => must(supabase.from("client_excluded_staff").insert({ client_id: client, caregiver_id: staff, reason: reason.trim() || null }).select("client_id")),
  include: (client: string, staff: string) => must(supabase.from("client_excluded_staff").delete().match({ client_id: client, caregiver_id: staff }).select("client_id")),

  match: async (p: { clients: string[]; ranges: { start: string; end: string }[]; shift?: string; site?: string | null }) =>
    (await must<StaffMatch[]>(supabase.rpc("match_staff", { p_clients: p.clients, p_starts: p.ranges.map((r) => r.start), p_ends: p.ranges.map((r) => r.end), p_shift: p.shift ?? null, p_site: p.site ?? null })))
      .map((m) => ({ ...m, hours_this_week: Number(m.hours_this_week), distance_km: m.distance_km === null ? null : Number(m.distance_km) })),
  post: (shifts: string[], p: Posting) => must<{ posted: number; told: number }>(supabase.rpc("post_shifts", { p_shifts: shifts, p })),
  unpost: (shift: string) => must(supabase.rpc("unpost_shift", { p_shift: shift })),
  posting: async (shift: string) => {
    const [posting, applications] = await Promise.all([
      must<Posting | null>(supabase.from("shift_postings").select("match_mode,approval,audience,max_km,waitlist").eq("shift_id", shift).maybeSingle()),
      must<Application[]>(supabase.from("shift_applications").select("caregiver_id,state,applied_at,caregivers(name)").eq("shift_id", shift).in("state", ["applied", "waitlisted"]).order("applied_at")),
    ]);
    return { posting, applications };
  },
  decide: (shift: string, staff: string, accept: boolean) => must(supabase.rpc("decide_application", { p_shift: shift, p_caregiver: staff, p_accept: accept })),
};
