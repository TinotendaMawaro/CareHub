import type { BillingItem, BillingRow, Forecast, Fund, FundOption } from "@/lib/billing";
import type { CreateShiftsInput, CreateShiftsResult, ShiftBlock } from "@/lib/shift-rpc";
import { supabase } from "@/lib/supabase/client";

const NEEDS_UPDATE = "The database needs the funds and billing update before this will work.";
/** PostgREST codes for a function or table it does not know, and Postgres's own for a missing table. */
const MISSING = new Set(["PGRST202", "PGRST205", "42P01"]);
const fail = (e: { code?: string; message: string }) => new Error(MISSING.has(e.code ?? "") ? NEEDS_UPDATE : e.message);

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw fail(error);
  return data as T;
}

export type ForecastInput = {
  client_id: string;
  fund_id: string;
  dates: string[];
  blocks: ShiftBlock[];
  ratio?: string;
  support_family?: string | null;
  extra?: number;
  absent?: boolean;
  ignore_shift?: string;
};

export type ShiftBillingPatch = Partial<{
  item_number: string | null;
  fund_id: string | null;
  attendance: string;
  start: string;
  end: string;
  update_shift: boolean;
  comment: string;
  travel: { km: number; item: string | null; rate?: number };
  transport: { km: number; item: string | null; rate?: number };
  travel_minutes: number;
  expense: { amount: number; note: string };
}>;

export type UnfundedShift = {
  shift_id: string; client_id: string; client_name: string; on_date: string; start_time: string; end_time: string; status: string;
  shift_type_id: string | null; is_sleepover: boolean; price: string | null; cost: number; has_funds: boolean; suggested_fund: string | null; suggested_name: string | null;
};
export type AssignResult = { assigned: number; outside: number; short: number };

export const billingRpc = {
  funds: (client: string) => call<Fund[]>("client_fund_summary", { p_client: client }),
  saveFund: (p: Record<string, unknown>) => call<string>("save_fund", { p }),
  removeFund: async (id: string) => {
    const { error } = await supabase.from("client_funds").delete().eq("id", id);
    if (error) throw fail(error);
  },
  /** Just enough to choose a fund. Empty when the database has no funds yet. */
  options: async (clients: string[]): Promise<FundOption[]> => {
    if (!clients.length) return [];
    const { data, error } = await supabase.from("client_funds").select("id,client_id,name,starts_on,expires_on,is_default").in("client_id", clients).order("starts_on");
    if (error) return [];
    return data as FundOption[];
  },
  forecast: (p: ForecastInput) => call<Forecast>("fund_forecast", { p }),
  assign: (shifts: string[], client: string, fund: string | null, force = false) =>
    call<AssignResult>("assign_fund", { p_shifts: shifts, p_client: client, p_fund: fund, p_force: force }),
  createFunded: (p: CreateShiftsInput, funds: Record<string, string | null>) =>
    call<CreateShiftsResult & { unfunded: number }>("create_shifts_funded", { p, p_funds: funds }),
  report: (client: string, from: string, to: string) => call<BillingRow[]>("client_billing_report", { p_client: client, p_from: from, p_to: to }),
  items: async (client: string, from: string, to: string): Promise<BillingItem[]> => {
    const { data, error } = await supabase.from("client_billing_items")
      .select("*, support_items(name), caregivers(name), client_funds(name), invoice_lines(invoices(number))")
      .eq("client_id", client).gte("due_on", from).lte("due_on", to).order("due_on");
    if (error) throw fail(error);
    return data as unknown as BillingItem[];
  },
  saveItem: (p: Record<string, unknown>) => call<number>("save_billing_item", { p }),
  removeItem: (id: string, scope: "this" | "following") => call<number>("remove_billing_item", { p_id: id, p_scope: scope }),
  setShift: (shift: string, client: string, p: ShiftBillingPatch) => call<void>("set_shift_billing", { p_shift: shift, p_client: client, p }),
  unfunded: (from: string, to: string, client?: string) => call<UnfundedShift[]>("unfunded_shifts", { p_from: from, p_to: to, p_client: client ?? null }),
  invoice: (client: string, shifts: string[], items: string[]) =>
    call<string[]>("generate_invoices", { p_from: null, p_to: null, p_client_ids: [client], p_shift_ids: shifts, p_item_ids: items }),
};
