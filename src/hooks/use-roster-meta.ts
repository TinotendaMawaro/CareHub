"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase/client";

const CHUNK = 150;

export type RosterMeta = { billed: Record<string, number>; split: Set<string>; ready: boolean };

/** What the roster shows beyond the shift rows: billed value (ex GST) and which shifts are split. */
export function useRosterMeta(ids: string[]): RosterMeta {
  const [meta, setMeta] = useState<RosterMeta>({ billed: {}, split: new Set(), ready: false });
  const key = [...ids].sort().join(",");

  useEffect(() => {
    if (!key) { setMeta({ billed: {}, split: new Set(), ready: true }); return; }
    const list = key.split(",");
    let live = true;
    void (async () => {
      const billed: Record<string, number> = {};
      const split = new Set<string>();
      for (let i = 0; i < list.length; i += CHUNK) {
        const part = list.slice(i, i + CHUNK);
        const [segs, splits] = await Promise.all([
          supabase.from("shift_segments").select("shift_id,bill_amount").in("shift_id", part),
          supabase.from("shift_splits").select("shift_id").in("shift_id", part),
        ]);
        for (const r of segs.data ?? []) billed[r.shift_id] = (billed[r.shift_id] ?? 0) + Number(r.bill_amount ?? 0);
        for (const r of splits.data ?? []) split.add(r.shift_id);
      }
      if (live) setMeta({ billed, split, ready: true });
    })().catch(() => { if (live) setMeta((m) => ({ ...m, ready: true })); });
    return () => { live = false; };
  }, [key]);

  return meta;
}
