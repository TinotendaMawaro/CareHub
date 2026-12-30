"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";
import type { ShiftType } from "@/lib/types";

const map = (r: any): ShiftType => ({
  id: r.id, name: r.name, colour: r.colour, isDefault: !!r.is_default, sort: Number(r.sort ?? 0),
  externalId: r.external_id ?? null, sleepover: !!r.sleepover, isSystem: !!r.is_system, active: r.active !== false,
});

const friendly = (msg: string) =>
  /external_idx/i.test(msg) ? "Another type already uses that external ID."
    : /duplicate|unique/i.test(msg) ? "There is already a type with that name."
    : msg.replace(/^invalid:\s*/i, "");

/** The organisation's shift types, kept live. `types` are the ones in use; `archived` are hidden. */
export function useShiftTypes() {
  const [all, setAll] = useState<ShiftType[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const { data } = await supabase.from("shift_types").select("*").order("sort").order("name");
    setAll((data ?? []).map(map));
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    return subscribeToTable("shift_types", () => void load());
  }, [load]);

  const types = useMemo(() => all.filter((t) => t.active), [all]);
  const archived = useMemo(() => all.filter((t) => !t.active), [all]);

  const save = useCallback(async (t: { id?: string; name: string; colour: string; externalId?: string | null; sleepover?: boolean }) => {
    const row: Record<string, unknown> = { name: t.name.trim(), colour: t.colour.toUpperCase() };
    if (t.externalId !== undefined) row.external_id = t.externalId?.trim() || null;
    if (t.sleepover !== undefined) row.sleepover = t.sleepover;
    const { error } = t.id
      ? await supabase.from("shift_types").update(row).eq("id", t.id)
      : await supabase.from("shift_types").insert({ ...row, sort: all.length });
    if (error) throw new Error(friendly(error.message));
    await load();
  }, [load, all.length]);

  /** Hidden rather than deleted, so past shifts keep their colour in reports. */
  const archive = useCallback(async (id: string) => {
    const { error } = await supabase.from("shift_types").update({ active: false, is_default: false }).eq("id", id);
    if (error) throw new Error(friendly(error.message));
    await load();
  }, [load]);

  const restore = useCallback(async (id: string) => {
    const { error } = await supabase.from("shift_types").update({ active: true }).eq("id", id);
    if (error) throw new Error(friendly(error.message));
    await load();
  }, [load]);

  const makeDefault = useCallback(async (id: string) => {
    const { error: e1 } = await supabase.from("shift_types").update({ is_default: false }).eq("is_default", true);
    if (e1) throw new Error(e1.message);
    const { error } = await supabase.from("shift_types").update({ is_default: true }).eq("id", id);
    if (error) throw new Error(error.message);
    await load();
  }, [load]);

  return { types, archived, loading, save, archive, restore, makeDefault, reload: load };
}
