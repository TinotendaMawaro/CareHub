import type { HealthRow, Snapshot } from "./client-health";
import { supabase } from "@/lib/supabase/client";
import type { ClientAttention } from "@/lib/client-lifecycle";

async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    if (error.code === "PGRST202") throw new Error("The database needs the client lifecycle update before this will work.");
    throw new Error(error.message.replace(/^[a-z_]+: /, ""));
  }
  return data as T;
}

export type ShiftImpact = { affected: number; today: number; after_today: number };

export const clientRpc = {
  impact: (ids: string[], from?: string, to?: string) =>
    call<ShiftImpact>("client_shift_impact", { p_clients: ids, p_from: from || null, p_to: to || null }),
  setStatus: (ids: string[], p: { status: string; start?: string; end?: string; note?: string; cancelShifts?: boolean }) =>
    call<{ updated: number; cancelled: number; left_group: number }>("set_client_status", {
      p_clients: ids, p_status: p.status, p_start: p.start || null, p_end: p.end || null, p_note: p.note?.trim() || null, p_cancel_shifts: !!p.cancelShifts,
    }),
  archive: (ids: string[]) => call<{ archived: number; removed: number; left_group: number; today: number }>("archive_clients", { p_clients: ids }),
  restore: (ids: string[]) => call<number>("unarchive_clients", { p_clients: ids }),
  /** Figures behind the health cards. Money arrives as text or number depending on size. */
  health: async (): Promise<Map<string, HealthRow>> => {
    const rows = await call<HealthRow[]>("client_health");
    return new Map(rows.map((r) => [r.client_id, { ...r, unpaid: Number(r.unpaid), overdue: Number(r.overdue) }]));
  },
  /** Hands over this week's counts, which are kept only if they are the week's first, and returns recent weeks. */
  snapshots: (metrics: Record<string, number>) => call<Snapshot[]>("health_snapshots", { p_metrics: metrics }),
  attention: async (): Promise<Map<string, ClientAttention>> => {
    const rows = await call<{ client_id: string; docs_due: number; docs_missing?: number; info_gaps: number; fund_issue: string | null; next_shift_at: string | null; care_issue?: string | null }[]>("client_attention");
    return new Map(rows.map((r) => [r.client_id, { docsDue: r.docs_due, docsMissing: r.docs_missing ?? 0, infoGaps: r.info_gaps, fundIssue: r.fund_issue, nextShiftAt: r.next_shift_at, careIssue: r.care_issue ?? null }]));
  },
};
