"use client";

import { useEffect, useState } from "react";
import { shiftRpc, type RosterCosting, type ShiftCost, type ShiftOverlap } from "@/lib/shift-rpc";

export type RosterInsights = {
  /** shift id -> who is double-booked on it and with what */
  overlaps: Map<string, ShiftOverlap[]>;
  /** shift id -> costing; null while off, loading or not allowed */
  costs: Map<string, ShiftCost> | null;
  access: RosterCosting["access"] | "none" | null;
  lowPct: number;
  lossPct: number;
  costingError: string | null;
};

const EMPTY: RosterInsights = { overlaps: new Map(), costs: null, access: null, lowPct: 15, lossPct: 0, costingError: null };

/**
 * Overlaps and costing for a date range. `version` should change whenever the shifts in range do
 * (times, people, status), so both refresh; costing is live on the server, so there is nothing to
 * recalculate by hand. Costing is only asked for while `costing` is on.
 */
export function useRosterInsights(from: string, to: string, version: string, costing: boolean): RosterInsights {
  const [state, setState] = useState<RosterInsights>(EMPTY);

  useEffect(() => {
    if (!from || !to) return;
    let live = true;
    const t = setTimeout(() => {
      void (async () => {
        const [ov, cost] = await Promise.allSettled([
          shiftRpc.overlaps(from, to),
          costing ? shiftRpc.costing(from, to) : Promise.resolve(null),
        ]);
        if (!live) return;
        const overlaps = new Map<string, ShiftOverlap[]>();
        if (ov.status === "fulfilled") for (const o of ov.value ?? []) overlaps.set(o.shift_id, [...(overlaps.get(o.shift_id) ?? []), o]);
        let costs: Map<string, ShiftCost> | null = null;
        let access: RosterInsights["access"] = null;
        let lowPct = 15, lossPct = 0, costingError: string | null = null;
        if (cost.status === "fulfilled" && cost.value) {
          costs = new Map(cost.value.shifts.map((c) => [c.id, c]));
          access = cost.value.access;
          lowPct = Number(cost.value.low_pct);
          lossPct = Number(cost.value.loss_pct);
        } else if (cost.status === "rejected") {
          const msg = cost.reason instanceof Error ? cost.reason.message : String(cost.reason);
          access = /forbidden/.test(msg) ? "none" : null;
          costingError = access === "none" ? "You don't have access to shift costing." : msg;
        }
        setState({ overlaps, costs, access, lowPct, lossPct, costingError });
      })();
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [from, to, version, costing]);

  return state;
}

/** A short fingerprint of the shifts that matter to overlaps and costing. */
export function shiftsVersion(list: { id: string; startTime: string; endTime: string; status: string; workerIds?: string[]; caregiverId: string | null; clientIds?: string[]; approvedAt?: Date }[]): string {
  let h = 0;
  for (const s of list) {
    const k = `${s.id}${s.startTime}${s.endTime}${s.status}${(s.workerIds ?? [s.caregiverId]).join()}${(s.clientIds ?? []).join()}${s.approvedAt ? 1 : 0}`;
    for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0;
  }
  return `${list.length}:${h}`;
}
