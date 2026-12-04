"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import type { SetupValue } from "@/components/shifts/shift-setup-fields";
import type { ShiftBlock } from "@/lib/shift-rpc";

/** What a template remembers from the new-shift form. Dates are never stored: you pick them each time. */
export type TemplateBody = {
  billing?: "standard" | "cover" | "billing";
  clientIds?: string[];
  workerIds?: string[];
  siteId?: string;
  ratio?: string;
  family?: string;
  blocks?: ShiftBlock[];
  geofence?: "default" | "yes" | "no";
  setup?: SetupValue;
  repeat?: { freq: "none" | "daily" | "weekly"; interval: number; weekdays: number[]; endMode: "until" | "count"; count: number };
};

export type ShiftTemplate = {
  id: string;
  name: string;
  description: string | null;
  shiftTypeId: string | null;
  siteId: string | null;
  body: TemplateBody;
  useCount: number;
  lastUsedAt: string | null;
  updatedAt: string;
};

const map = (r: any): ShiftTemplate => ({
  id: r.id, name: r.name, description: r.description, shiftTypeId: r.shift_type_id, siteId: r.site_id,
  body: (r.body ?? {}) as TemplateBody, useCount: r.use_count ?? 0, lastUsedAt: r.last_used_at, updatedAt: r.updated_at,
});

export function useShiftTemplates(enabled = true) {
  const [templates, setTemplates] = useState<ShiftTemplate[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const { data } = await supabase.from("shift_templates").select("*").eq("active", true)
      .order("use_count", { ascending: false }).order("name");
    setTemplates((data ?? []).map(map));
    setLoading(false);
  }, []);
  useEffect(() => { if (enabled) void load(); }, [enabled, load]);

  /** Creates a template, or overwrites one when `id` is given. Returns its id. */
  const save = useCallback(async (t: { id?: string; name: string; description?: string; body: TemplateBody }) => {
    const row = {
      name: t.name.trim(), description: t.description?.trim() || null, body: t.body,
      shift_type_id: t.body.setup?.typeId || null, site_id: t.body.siteId || null, updated_at: new Date().toISOString(),
    };
    const res = t.id
      ? await supabase.from("shift_templates").update(row).eq("id", t.id).select("id").single()
      : await supabase.from("shift_templates").insert(row).select("id").single();
    if (res.error) {
      throw new Error(/shift_templates_name_uq|duplicate/.test(res.error.message) ? `There is already a template called "${row.name}"` : res.error.message);
    }
    await load();
    return res.data.id as string;
  }, [load]);

  const rename = useCallback(async (id: string, name: string, description: string) => {
    const { error } = await supabase.from("shift_templates")
      .update({ name: name.trim(), description: description.trim() || null, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) throw new Error(/shift_templates_name_uq|duplicate/.test(error.message) ? `There is already a template called "${name.trim()}"` : error.message);
    await load();
  }, [load]);

  const remove = useCallback(async (id: string) => {
    const { error } = await supabase.from("shift_templates").update({ active: false }).eq("id", id);
    if (error) throw new Error(error.message);
    await load();
  }, [load]);

  return { templates, loading, reload: load, save, rename, remove };
}
