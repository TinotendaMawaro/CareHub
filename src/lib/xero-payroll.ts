/**
 * Xero Payroll (AU): staff links, pay items, timesheets and leave. Server-only.
 *
 * Timesheets go to Xero as drafts for the payroll team to check; leave goes into draft pay runs.
 * Nothing is posted or paid automatically.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { access } from "@/lib/xero-sync";
import { XERO_API, chunk, xeroDate } from "@/lib/xero";

const PAYROLL = "https://api.xero.com/payroll.xro/1.0";

type Auth = { token: string; tenant: string };

async function call(a: Auth, url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${a.token}`, "xero-tenant-id": a.tenant, Accept: "application/json", "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (res.status === 429) throw new Error("Xero asked us to slow down. Try again in a minute.");
  if (res.status === 401 || res.status === 403) {
    throw new Error("Xero didn't allow that. Reconnect Xero (Integrations) so CareHub can use payroll, and check your Xero user has payroll admin access.");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok && !(res.status === 400 && (json?.Timesheets || json?.LeaveApplications))) {
    const v = json?.Elements?.[0]?.ValidationErrors?.[0]?.Message ?? json?.Message ?? json?.Detail ?? json?.Title;
    throw new Error(v ?? `Xero returned ${res.status}`);
  }
  return json;
}

/* ---------------------------------------------------------------------------------------------- */
/* Pure helpers (tested)                                                                            */

export type Person = { id: string; name: string; email: string | null; xeroId: string | null };
export type Remote = { id: string; name: string; email: string | null; active: boolean };
export type Match = { local: Person; remote: Remote | null; how: "linked" | "email" | "name" | null };

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** Pairs CareHub people with Xero records: an existing link first, then the same email, then exactly the same name. */
export function matchPeople(local: Person[], remote: Remote[]): { matches: Match[]; unmatched: Remote[] } {
  const used = new Set<string>();
  const byId = new Map(remote.map((r) => [r.id, r]));
  const out: Match[] = local.map((l) => {
    const linked = l.xeroId ? byId.get(l.xeroId) : undefined;
    if (linked) { used.add(linked.id); return { local: l, remote: linked, how: "linked" as const }; }
    return { local: l, remote: null, how: null };
  });
  for (const m of out) {
    if (m.remote || !m.local.email) continue;
    const r = remote.find((x) => !used.has(x.id) && x.email && norm(x.email) === norm(m.local.email));
    if (r) { used.add(r.id); m.remote = r; m.how = "email"; }
  }
  for (const m of out) {
    if (m.remote) continue;
    const same = remote.filter((x) => !used.has(x.id) && norm(x.name) === norm(m.local.name));
    if (same.length === 1) { used.add(same[0].id); m.remote = same[0]; m.how = "name"; } // two Xero people with one name: leave it to a person
  }
  return { matches: out, unmatched: remote.filter((r) => !used.has(r.id)) };
}

const PERIOD_DAYS: Record<string, number> = { WEEKLY: 7, FORTNIGHTLY: 14, FOURWEEKLY: 28 };
const dayNum = (d: string) => Math.round(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) / 86_400_000);
const dayStr = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

/** Does CareHub's pay period line up with the employee's Xero pay calendar? Null when it does, otherwise why not. */
export function calendarMismatch(cal: { Name: string; CalendarType: string; StartDate: string }, from: string, to: string): string | null {
  const len = PERIOD_DAYS[cal.CalendarType];
  const ours = dayNum(to) - dayNum(from) + 1;
  if (!len) return `Xero pay calendar "${cal.Name}" is ${cal.CalendarType.toLowerCase()}; CareHub pay periods are ${ours} days. Use a weekly, fortnightly or four-weekly calendar in Xero.`;
  const start = dayNum(xeroDate(cal.StartDate)!.slice(0, 10));
  if (ours !== len || (((dayNum(from) - start) % len) + len) % len !== 0) {
    const k = Math.floor((dayNum(from) - start) / len);
    const xs = start + k * len;
    return `Xero pay calendar "${cal.Name}" runs ${dayStr(xs)} to ${dayStr(xs + len - 1)}; CareHub's pay period is ${from} to ${to}. Change the first day of a pay period in Settings, Payroll to match.`;
  }
  return null;
}

/** Units per day for each earnings rate, in Xero's shape: one number per day of the period. */
export function timesheetLines(units: { work_date: string; category: string; units: number | string }[], map: Record<string, string>, from: string, to: string) {
  const days = dayNum(to) - dayNum(from) + 1;
  const lines = new Map<string, number[]>();
  const unmapped = new Set<string>();
  for (const u of units) {
    const rate = map[u.category];
    if (!rate) { unmapped.add(u.category); continue; }
    const i = dayNum(String(u.work_date)) - dayNum(from);
    if (i < 0 || i >= days) continue;
    const arr = lines.get(rate) ?? Array(days).fill(0);
    arr[i] = Math.round((arr[i] + Number(u.units)) * 100) / 100;
    lines.set(rate, arr);
  }
  return { lines: [...lines.entries()].map(([EarningsRateID, NumberOfUnits]) => ({ EarningsRateID, NumberOfUnits })), unmapped: [...unmapped] };
}

/* ---------------------------------------------------------------------------------------------- */
/* Reading from Xero                                                                                */

export type PayItems = {
  earnings: { id: string; name: string; units: string | null; type: string }[];
  leave: { id: string; name: string }[];
};

export async function payItems(admin: SupabaseClient): Promise<PayItems> {
  const a = await access(admin);
  const r = await call(a, `${PAYROLL}/PayItems`);
  const p = r?.PayItems ?? {};
  return {
    earnings: (p.EarningsRates ?? []).filter((e: any) => e.CurrentRecord !== false)
      .map((e: any) => ({ id: e.EarningsRateID, name: e.Name, units: e.TypeOfUnits ?? null, type: e.EarningsType ?? e.RateType ?? "" })),
    leave: (p.LeaveTypes ?? []).filter((l: any) => l.CurrentRecord !== false).map((l: any) => ({ id: l.LeaveTypeID, name: l.Name })),
  };
}

type XeroEmployee = { EmployeeID: string; FirstName: string; LastName: string; Email?: string; Status: string; PayrollCalendarID?: string };

async function employees(a: Auth): Promise<XeroEmployee[]> {
  const all: XeroEmployee[] = [];
  for (let page = 1; page <= 50; page++) {
    const r = await call(a, `${PAYROLL}/Employees?page=${page}`);
    const list = (r?.Employees ?? []) as XeroEmployee[];
    all.push(...list);
    if (list.length < 100) break;
  }
  return all;
}

export async function employeeMatches(admin: SupabaseClient) {
  const a = await access(admin);
  const [remote, { data: staff, error }] = await Promise.all([
    employees(a),
    admin.from("caregivers").select("id, name, email, xero_employee_id, contract_status").order("name"),
  ]);
  if (error) throw new Error(error.message);
  return matchPeople(
    (staff ?? []).map((c) => ({ id: c.id, name: c.name, email: c.email, xeroId: c.xero_employee_id })),
    remote.map((e) => ({ id: e.EmployeeID, name: `${e.FirstName} ${e.LastName}`.trim(), email: e.Email ?? null, active: e.Status === "ACTIVE" })),
  );
}

export async function contactMatches(admin: SupabaseClient) {
  const a = await access(admin);
  const remote: Remote[] = [];
  for (let page = 1; page <= 50; page++) {
    const r = await call(a, `${XERO_API}/Contacts?page=${page}&summaryOnly=true&where=${encodeURIComponent('ContactStatus=="ACTIVE"')}`);
    const list = r?.Contacts ?? [];
    remote.push(...list.map((c: any) => ({ id: c.ContactID, name: c.Name, email: c.EmailAddress || null, active: true })));
    if (list.length < 100) break;
  }
  const { data, error } = await admin.from("clients").select("id, first_name, last_name, email, xero_contact_id").order("last_name");
  if (error) throw new Error(error.message);
  return matchPeople((data ?? []).map((c) => ({ id: c.id, name: `${c.first_name} ${c.last_name}`.trim(), email: c.email, xeroId: c.xero_contact_id })), remote);
}

/** Adds Xero employees who aren't in CareHub as staff (no app login until invited). Existing staff are never changed. */
export async function importEmployees(admin: SupabaseClient, ids: string[]) {
  const a = await access(admin);
  const wanted = new Set(ids);
  const list = (await employees(a)).filter((e) => wanted.has(e.EmployeeID));
  let created = 0;
  for (const e of list) {
    const name = `${e.FirstName} ${e.LastName}`.trim();
    const { data: clash } = await admin.from("caregivers").select("id").eq("xero_employee_id", e.EmployeeID).maybeSingle();
    if (clash) continue;
    const { data, error } = await admin.from("caregivers").insert({ name, email: e.Email ?? null, xero_employee_id: e.EmployeeID }).select("id").single();
    if (error) { await admin.rpc("xero_log", { p_kind: "employee", p_ref: null, p_action: "error", p_label: name, p_message: error.message }); continue; }
    await admin.rpc("xero_log", { p_kind: "employee", p_ref: data.id, p_action: "imported", p_label: name, p_message: null });
    created++;
  }
  return { created };
}

/* ---------------------------------------------------------------------------------------------- */
/* Timesheets                                                                                       */

export type TimesheetPreview = {
  timesheet_id: string; caregiver_id: string; name: string; status: string; xero_employee_id: string | null;
  units: { work_date: string; category: string; units: number }[]; unmapped: string[]; problem: string | null; sent_at: string | null;
};

async function settings(admin: SupabaseClient) {
  const { data } = await admin.from("xero_settings").select("*").eq("id", true).single();
  return data as { payroll_enabled: boolean; leave_sync: boolean; earnings_map: Record<string, string>; leave_map: Record<string, string> };
}

export async function previewTimesheets(admin: SupabaseClient, periodId: string): Promise<{ period: { from: string; to: string }; rows: TimesheetPreview[] }> {
  const s = await settings(admin);
  const { data: pp, error } = await admin.from("pay_periods").select("period_start, period_end").eq("id", periodId).single();
  if (error) throw new Error(error.message);
  const { data: sheets } = await admin.from("timesheets").select("id, status, caregiver_id, caregivers(name, xero_employee_id), xero_timesheet_exports(sent_at)")
    .eq("pay_period_id", periodId);
  const rows: TimesheetPreview[] = [];
  for (const t of (sheets ?? []) as any[]) {
    const { data: u, error: e2 } = await admin.rpc("timesheet_pay_units", { p_timesheet: t.id });
    if (e2) throw new Error(e2.message);
    const units = ((u ?? []) as any[]).map((x) => ({ work_date: String(x.work_date), category: x.category, units: Number(x.units) }));
    if (!units.length && t.status !== "approved") continue;
    const unmapped = [...new Set(units.filter((x) => !s.earnings_map[x.category]).map((x) => x.category))];
    const problem = !t.caregivers?.xero_employee_id ? "Not linked to a Xero employee"
      : !["approved", "exported"].includes(t.status) ? "Timesheet not approved yet"
      : unmapped.length ? "Some hours have no Xero pay item" : null;
    rows.push({
      timesheet_id: t.id, caregiver_id: t.caregiver_id, name: t.caregivers?.name ?? "Staff", status: t.status,
      xero_employee_id: t.caregivers?.xero_employee_id ?? null, units, unmapped, problem, sent_at: t.xero_timesheet_exports?.sent_at ?? null,
    });
  }
  rows.sort((x, y) => x.name.localeCompare(y.name));
  return { period: { from: pp.period_start, to: pp.period_end }, rows };
}

export async function sendTimesheets(admin: SupabaseClient, periodId: string, timesheetIds: string[]) {
  const a = await access(admin);
  const s = await settings(admin);
  const { period, rows } = await previewTimesheets(admin, periodId);
  const chosen = rows.filter((r) => timesheetIds.includes(r.timesheet_id));
  const calendars = new Map<string, any>(((await call(a, `${PAYROLL}/PayrollCalendars`))?.PayrollCalendars ?? []).map((c: any) => [c.PayrollCalendarID, c]));
  const results: { name: string; ok: boolean; message: string }[] = [];

  for (const r of chosen) {
    try {
      if (r.problem) throw new Error(r.problem);
      const emp = (await call(a, `${PAYROLL}/Employees/${r.xero_employee_id}`))?.Employees?.[0] as XeroEmployee | undefined;
      if (!emp) throw new Error("The linked Xero employee no longer exists");
      const cal = emp.PayrollCalendarID ? calendars.get(emp.PayrollCalendarID) : null;
      if (!cal) throw new Error("This employee has no pay calendar in Xero");
      const mismatch = calendarMismatch(cal, period.from, period.to);
      if (mismatch) throw new Error(mismatch);
      const { lines } = timesheetLines(r.units, s.earnings_map, period.from, period.to);
      if (!lines.length) throw new Error("No hours to send");

      // update the draft we sent before (or one made in Xero for the same period) rather than duplicating it
      const { data: prev } = await admin.from("xero_timesheet_exports").select("xero_timesheet_id").eq("timesheet_id", r.timesheet_id).maybeSingle();
      let existing: any = null;
      if (prev?.xero_timesheet_id) existing = (await call(a, `${PAYROLL}/Timesheets/${prev.xero_timesheet_id}`).catch(() => null))?.Timesheet ?? null;
      if (!existing) {
        const [y, m, d] = period.from.split("-").map(Number);
        const where = encodeURIComponent(`EmployeeID==Guid("${r.xero_employee_id}")&&StartDate==DateTime(${y},${m},${d})`);
        existing = (await call(a, `${PAYROLL}/Timesheets?where=${where}`).catch(() => null))?.Timesheets?.[0] ?? null;
      }
      if (existing && existing.Status && existing.Status !== "DRAFT") {
        throw new Error(`Already ${String(existing.Status).toLowerCase()} in Xero. Change it there, or revert it to draft to resend.`);
      }
      const body = [{
        ...(existing?.TimesheetID ? { TimesheetID: existing.TimesheetID } : {}),
        EmployeeID: r.xero_employee_id, StartDate: `${period.from}T00:00:00`, EndDate: `${period.to}T00:00:00`, Status: "DRAFT", TimesheetLines: lines,
      }];
      const res = await call(a, `${PAYROLL}/Timesheets`, { method: "POST", body: JSON.stringify(body) });
      const t = res?.Timesheets?.[0];
      const errs = (t?.ValidationErrors ?? []).map((v: any) => v.Message);
      if (!t?.TimesheetID || errs.length) throw new Error(errs.join("; ") || "Xero refused the timesheet");
      await admin.rpc("xero_record_timesheet", { p_timesheet: r.timesheet_id, p_xero_id: t.TimesheetID, p_units: { lines } });
      await admin.rpc("xero_log", { p_kind: "timesheet", p_ref: r.timesheet_id, p_action: existing ? "updated" : "created", p_label: `${r.name}, ${period.from} to ${period.to}`, p_message: null });
      results.push({ name: r.name, ok: true, message: existing ? "Draft updated in Xero" : "Draft created in Xero" });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await admin.rpc("xero_log", { p_kind: "timesheet", p_ref: r.timesheet_id, p_action: "error", p_label: `${r.name}, ${period.from} to ${period.to}`, p_message: message });
      results.push({ name: r.name, ok: false, message });
    }
  }
  return { results };
}

/* ---------------------------------------------------------------------------------------------- */
/* Leave                                                                                            */

/**
 * Approved leave that is current or still to come goes to the employee's draft pay run. Leave that
 * changes is updated; leave declined after it was sent is flagged for removal in Xero (never deleted
 * from here, so payroll stays in control). Past leave is never back-filled.
 */
export async function syncLeave(admin: SupabaseClient, opts: { force?: boolean } = {}) {
  const s = await settings(admin);
  if (!s.payroll_enabled || (!s.leave_sync && !opts.force)) return { sent: 0, updated: 0, errors: 0, skipped: "Leave sync is off" };
  const a = await access(admin);
  const today = new Date().toISOString().slice(0, 10);
  const { data: leave, error } = await admin.from("time_off_requests")
    .select("id, caregiver_id, start_date, end_date, leave_type, reason, status, caregivers(name, xero_employee_id), xero_leave_sync(xero_leave_id, synced_start, synced_end, synced_type, status)")
    .gte("end_date", today);
  if (error) throw new Error(error.message);
  let sent = 0, updated = 0, errors = 0;
  const todo: any[] = [];
  for (const l of (leave ?? []) as any[]) {
    const sync = Array.isArray(l.xero_leave_sync) ? l.xero_leave_sync[0] : l.xero_leave_sync;
    const name = l.caregivers?.name ?? "Staff";
    if (l.status !== "Approved") {
      if (sync?.status === "synced") {
        await admin.rpc("xero_record_leave", { p_leave: l.id, p_xero_id: null, p_status: "error", p_message: "Declined in CareHub after it was sent. Remove it from the draft pay run in Xero.", p_start: null, p_end: null, p_type: null });
        await admin.rpc("xero_log", { p_kind: "leave", p_ref: l.id, p_action: "error", p_label: name, p_message: "Declined after it was sent: remove it in Xero" });
        errors++;
      }
      continue;
    }
    const type = s.leave_map[l.leave_type];
    if (!type) continue; // not a payroll leave type (e.g. unavailable)
    const same = sync?.status === "synced" && sync.synced_start === l.start_date && sync.synced_end === l.end_date && sync.synced_type === l.leave_type;
    if (same) continue;
    if (!l.caregivers?.xero_employee_id) {
      if (sync?.status !== "error") {
        await admin.rpc("xero_record_leave", { p_leave: l.id, p_xero_id: null, p_status: "error", p_message: "Not linked to a Xero employee", p_start: null, p_end: null, p_type: null });
        errors++;
      }
      continue;
    }
    todo.push({ l, sync, type, name });
  }
  for (const group of chunk(todo, 20)) {
    const body = group.map(({ l, sync, type }) => ({
      ...(sync?.xero_leave_id ? { LeaveApplicationID: sync.xero_leave_id } : {}),
      EmployeeID: l.caregivers.xero_employee_id, LeaveTypeID: type,
      Title: l.leave_type, StartDate: `${l.start_date}T00:00:00`, EndDate: `${l.end_date}T00:00:00`,
      ...(l.reason ? { Description: String(l.reason).slice(0, 200) } : {}),
    }));
    const res = await call(a, `${PAYROLL}/LeaveApplications`, { method: "POST", body: JSON.stringify(body) });
    const out = res?.LeaveApplications ?? [];
    for (let i = 0; i < group.length; i++) {
      const { l, sync, name } = group[i];
      const x = out[i];
      const errs = (x?.ValidationErrors ?? []).map((v: any) => v.Message);
      if (!x?.LeaveApplicationID || errs.length) {
        const message = errs.join("; ") || "Xero refused this leave";
        await admin.rpc("xero_record_leave", { p_leave: l.id, p_xero_id: null, p_status: "error", p_message: message, p_start: null, p_end: null, p_type: null });
        await admin.rpc("xero_log", { p_kind: "leave", p_ref: l.id, p_action: "error", p_label: name, p_message: message });
        errors++;
      } else {
        await admin.rpc("xero_record_leave", { p_leave: l.id, p_xero_id: x.LeaveApplicationID, p_status: "synced", p_message: null, p_start: l.start_date, p_end: l.end_date, p_type: l.leave_type });
        await admin.rpc("xero_log", { p_kind: "leave", p_ref: l.id, p_action: sync?.xero_leave_id ? "updated" : "created", p_label: `${name}: ${l.leave_type} ${l.start_date} to ${l.end_date}`, p_message: null });
        if (sync?.xero_leave_id) updated++; else sent++;
      }
    }
  }
  return { sent, updated, errors };
}
