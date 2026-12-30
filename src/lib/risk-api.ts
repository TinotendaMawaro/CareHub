import { supabase } from "@/lib/supabase/client";
import { must } from "./facilities";
import type { Body, RiskDoc, RiskRow, Rule } from "./risk-rules";

export type RiskChange = { id: number; field: string; score: number | null; note: string | null; user_id: string | null; at: string; who: string };

export const riskApi = {
  load: async (client: string) => {
    const [rows, body, rules, types, docs] = await Promise.all([
      must<RiskRow[]>(supabase.from("client_risks").select("field,score,note,updated_at").eq("client_id", client)),
      must<Body | null>(supabase.from("client_body").select("height_cm,weight_kg,measured_on").eq("client_id", client).maybeSingle()),
      must<Rule[]>(supabase.from("risk_documents").select("field,type_id")),
      must<{ id: string; name: string }[]>(supabase.from("client_document_types").select("id,name").order("name")),
      must<RiskDoc[]>(supabase.from("documents").select("type_id,expiry_date,status,archived").eq("client_id", client)),
    ]);
    return { rows, body: body && { ...body, height_cm: Number(body.height_cm), weight_kg: Number(body.weight_kg) }, rules, types, docs };
  },
  save: (client: string, field: string, score: number, note: string | null) => must(supabase.from("client_risks").upsert({ client_id: client, field, score, note }).select("field")),
  clear: (client: string, field: string) => must(supabase.from("client_risks").delete().match({ client_id: client, field }).select("field")),
  saveBody: (client: string, b: Body) => must(supabase.from("client_body").upsert({ client_id: client, ...b }).select("client_id")),
  setRules: async (field: string, before: string[], ids: string[]) => {
    const add = ids.filter((i) => !before.includes(i)), drop = before.filter((i) => !ids.includes(i));
    if (add.length) await must(supabase.from("risk_documents").insert(add.map((type_id) => ({ field, type_id }))).select("field"));
    if (drop.length) await must(supabase.from("risk_documents").delete().eq("field", field).in("type_id", drop).select("field"));
  },
  history: async (client: string): Promise<RiskChange[]> => {
    const rows = await must<Omit<RiskChange, "who">[]>(supabase.from("client_risk_history").select("*").eq("client_id", client).order("at", { ascending: false }).limit(200));
    const ids = [...new Set(rows.map((r) => r.user_id).filter((x): x is string => !!x))];
    const people = ids.length ? await must<any[]>(supabase.from("profiles").select("id,first_name,last_name,email").in("id", ids)) : [];
    const who = new Map(people.map((p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email]));
    return rows.map((r) => ({ ...r, who: (r.user_id && who.get(r.user_id)) || "Office" }));
  },
};
