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
  attention: async (): Promise<Map<string, ClientAttention>> => {
    const rows = await call<{ client_id: string; docs_due: number; docs_missing?: number; info_gaps: number; fund_issue: string | null; next_shift_at: string | null; care_issue?: string | null }[]>("client_attention");
    return new Map(rows.map((r) => [r.client_id, { docsDue: r.docs_due, docsMissing: r.docs_missing ?? 0, infoGaps: r.info_gaps, fundIssue: r.fund_issue, nextShiftAt: r.next_shift_at, careIssue: r.care_issue ?? null }]));
  },
};
