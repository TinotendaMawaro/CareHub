import { supabase } from "@/lib/supabase/client";
import { must } from "./facilities";

export type FamilyContact = { id: string; user_id: string | null; email: string; full_name: string; phone: string | null; active: boolean; last_seen_at: string | null };
export const SHARES = [
  { key: "can_request", label: "Ask for changes", hint: "New visits, changes and cancellations. You approve each one." },
  { key: "see_notes", label: "Read shift notes", hint: "Everything staff write about this client, except handover notes." },
  { key: "see_files", label: "See photos and files", hint: "Only those staff or the office share with the family." },
  { key: "see_goals", label: "See goal progress", hint: "Goals in the current care plan." },
] as const;
export type Share = (typeof SHARES)[number]["key"];
export type FamilyLink = Record<Share, boolean> & { contact_id: string; client_id: string; relationship: string | null; family_contacts: FamilyContact };

export type RequestState = "pending" | "approved" | "declined" | "withdrawn";
export type ServiceRequest = {
  id: string; client_id: string; contact_name: string; kind: "new" | "change" | "cancel" | "message"; shift_id: string | null; start_time: string | null; end_time: string | null; address: string | null;
  tasks: { label: string; mandatory: boolean }[] | null; note: string | null; changes: { field: string; from: string | null; to: string | null }[]; state: RequestState; reply: string | null; created_at: string; decided_at: string | null;
  clients: { first_name: string; last_name: string } | null; caregivers: { name: string } | null; shift_types: { name: string } | null; shifts: { start_time: string; end_time: string } | null;
};
export const REQUEST_KIND = { new: "New visit", change: "Change", cancel: "Cancellation", message: "Message" } as const;

const CONTACT = "id,user_id,email,full_name,phone,active,last_seen_at";
export const familyApi = {
  links: (client: string) => must<FamilyLink[]>(supabase.from("family_links").select(`contact_id,client_id,relationship,can_request,see_notes,see_files,see_goals,family_contacts(${CONTACT})`).eq("client_id", client).order("added_at")),
  /** Uses the person's existing login if this email already has one. */
  add: async (client: string, p: { email: string; full_name: string; phone: string | null }, link: Record<Share, boolean> & { relationship: string | null }) => {
    const email = p.email.trim().toLowerCase();
    const [found] = await must<FamilyContact[]>(supabase.from("family_contacts").select(CONTACT).eq("email", email));
    const contact = found ?? (await must<FamilyContact>(supabase.from("family_contacts").insert({ ...p, email }).select(CONTACT).single()));
    await must(supabase.from("family_links").insert({ contact_id: contact.id, client_id: client, ...link }).select("client_id"));
    return contact;
  },
  setLink: (l: FamilyLink, patch: Partial<Record<Share, boolean>> & { relationship?: string | null }) => must(supabase.from("family_links").update(patch).eq("contact_id", l.contact_id).eq("client_id", l.client_id).select("client_id")),
  unlink: (l: FamilyLink) => must(supabase.from("family_links").delete().eq("contact_id", l.contact_id).eq("client_id", l.client_id).select("client_id")),
  setActive: (id: string, active: boolean) => must(supabase.from("family_contacts").update({ active }).eq("id", id).select("id")),
  invite: async (contactId: string): Promise<{ link: string; emailed: boolean; error?: string }> => {
    const { data } = await supabase.auth.getSession();
    const res = await fetch("/api/family/invite", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${data.session?.access_token}` }, body: JSON.stringify({ contactId }) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error ?? "Could not make the link. Try again.");
    return json;
  },
  requests: (opts: { client?: string; open: boolean }) => {
    let q = supabase.from("service_requests").select("*,clients(first_name,last_name),caregivers(name),shift_types(name),shifts(start_time,end_time)").order("created_at", { ascending: opts.open }).limit(300);
    q = opts.open ? q.eq("state", "pending") : q.neq("state", "pending");
    if (opts.client) q = q.eq("client_id", opts.client);
    return must<ServiceRequest[]>(q);
  },
  decide: (id: string, accept: boolean, reply: string, apply = true) => must<string | null>(supabase.rpc("decide_request", { p_request: id, p_accept: accept, p_reply: reply.trim() || null, p_apply: apply })),
};
