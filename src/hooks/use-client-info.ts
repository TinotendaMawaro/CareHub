"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";

export type InfoSection = "need_to_know" | "good_to_know";
export type InfoHeading = { id: string; section: InfoSection; label: string; mandatory: boolean; sort: number };
export type InfoEntry = { body: string; updatedAt: string };

export const INFO_SECTIONS: { key: InfoSection; title: string; hint: string }[] = [
  { key: "need_to_know", title: "Need to know", hint: "Safety and care essentials. Always open on the shift in the staff app." },
  { key: "good_to_know", title: "Good to know", hint: "Preferences and practical tips. One tap away in the staff app." },
];

/** The organisation's headings for staff information. */
export function useInfoHeadings() {
  const [headings, setHeadings] = useState<InfoHeading[]>([]);
  const [loading, setLoading] = useState(true);
  const [available, setAvailable] = useState(true);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("client_info_headings").select("id,section,label,mandatory,sort").order("sort").order("label");
    setAvailable(!error);
    setHeadings((data ?? []) as InfoHeading[]);
    setLoading(false);
  }, []);
  useEffect(() => {
    void load();
    return subscribeToTable("client_info_headings", () => void load());
  }, [load]);

  const save = useCallback(async (h: { id?: string; section: InfoSection; label: string; mandatory: boolean; sort?: number }) => {
    const row = { section: h.section, label: h.label.trim(), mandatory: h.mandatory, ...(h.sort === undefined ? {} : { sort: h.sort }) };
    const { error } = h.id ? await supabase.from("client_info_headings").update(row).eq("id", h.id) : await supabase.from("client_info_headings").insert(row);
    if (error) throw new Error(/duplicate|unique/i.test(error.message) ? "There is already a heading with that name." : error.message);
    await load();
  }, [load]);

  /** How many clients have something written under a heading. */
  const usage = useCallback(async (id: string) => {
    const { count, error } = await supabase.from("client_info").select("client_id", { count: "exact", head: true }).eq("heading_id", id).neq("body", "");
    if (error) throw new Error(error.message);
    return count ?? 0;
  }, []);

  const remove = useCallback(async (id: string) => {
    const { error } = await supabase.from("client_info_headings").delete().eq("id", id);
    if (error) throw new Error(error.message);
    await load();
  }, [load]);

  return { headings, loading, available, save, usage, remove };
}

/** What has been written for one client, by heading id. */
export function useClientInfo(clientId: string) {
  const [entries, setEntries] = useState<Record<string, InfoEntry>>({});
  const load = useCallback(async () => {
    const { data } = await supabase.from("client_info").select("heading_id,body,updated_at").eq("client_id", clientId);
    setEntries(Object.fromEntries((data ?? []).map((r) => [r.heading_id, { body: r.body, updatedAt: r.updated_at }])));
  }, [clientId]);
  useEffect(() => {
    void load();
    return subscribeToTable("client_info", () => void load(), { filter: `client_id=eq.${clientId}` });
  }, [load, clientId]);

  const save = useCallback(async (headingId: string, body: string) => {
    const { error } = await supabase.from("client_info").upsert({ client_id: clientId, heading_id: headingId, body: body.trim() }, { onConflict: "client_id,heading_id" });
    if (error) throw new Error(error.message);
    await load();
  }, [clientId, load]);

  const remove = useCallback(async (headingId: string) => {
    const { error } = await supabase.from("client_info").delete().eq("client_id", clientId).eq("heading_id", headingId);
    if (error) throw new Error(error.message);
    await load();
  }, [clientId, load]);

  return { entries, save, remove };
}
