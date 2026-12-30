"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";

export type StaffTeam = { id: string; name: string; colour: string; members: string[] };

const friendly = (msg: string) => (/duplicate|unique/i.test(msg) ? "There is already a team with that name." : msg);

/** Staff teams and who is in each (office view). Used to advertise shifts and filter the roster. */
export function useStaffTeams() {
  const [teams, setTeams] = useState<StaffTeam[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    const [t, m] = await Promise.all([
      supabase.from("staff_teams").select("id,name,colour").eq("active", true).order("name"),
      supabase.from("staff_team_members").select("team_id,caregiver_id"),
    ]);
    if (t.error) { setMissing(true); setLoading(false); return; }
    const by = new Map<string, string[]>();
    for (const r of m.data ?? []) by.set(r.team_id, [...(by.get(r.team_id) ?? []), r.caregiver_id]);
    setTeams((t.data ?? []).map((r) => ({ id: r.id, name: r.name, colour: r.colour, members: by.get(r.id) ?? [] })));
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const a = subscribeToTable("staff_teams", () => void load());
    const b = subscribeToTable("staff_team_members", () => void load());
    return () => { a(); b(); };
  }, [load]);

  const membersOf = useMemo(() => Object.fromEntries(teams.map((t) => [t.id, t.members])), [teams]);

  const create = useCallback(async (name: string, colour: string) => {
    const { data, error } = await supabase.from("staff_teams").insert({ name: name.trim(), colour: colour.toUpperCase() }).select("id").single();
    if (error) throw new Error(friendly(error.message));
    await load();
    return data.id as string;
  }, [load]);

  const update = useCallback(async (id: string, patch: { name?: string; colour?: string }) => {
    const row: Record<string, string> = {};
    if (patch.name !== undefined) row.name = patch.name.trim();
    if (patch.colour !== undefined) row.colour = patch.colour.toUpperCase();
    const { error } = await supabase.from("staff_teams").update(row).eq("id", id);
    if (error) throw new Error(friendly(error.message));
    await load();
  }, [load]);

  /** Archived, not deleted, so past adverts keep the team name. Members are cleared. */
  const remove = useCallback(async (id: string) => {
    const { error } = await supabase.from("staff_teams").update({ active: false }).eq("id", id);
    if (error) throw new Error(error.message);
    await supabase.from("staff_team_members").delete().eq("team_id", id);
    await load();
  }, [load]);

  const setMember = useCallback(async (teamId: string, caregiverId: string, on: boolean) => {
    const { error } = on
      ? await supabase.from("staff_team_members").insert({ team_id: teamId, caregiver_id: caregiverId })
      : await supabase.from("staff_team_members").delete().eq("team_id", teamId).eq("caregiver_id", caregiverId);
    if (error && !/duplicate/i.test(error.message)) throw new Error(error.message);
    await load();
  }, [load]);

  return { teams, membersOf, loading, missing, create, update, remove, setMember, reload: load };
}
