import { addDays } from "./week";

/** Shapes returned by the billing functions in the database, and the rules the billing screens share. */

export type FundPeriod = { starts_on: string; ends_on: string; amount: number };

export type Fund = {
  id: string;
  name: string;
  starts_on: string;
  expires_on: string;
  amount: number;
  is_default: boolean;
  /** Approved shifts, finished tasks and invoiced items. */
  settled: number;
  /** Booked but not approved yet. */
  booked: number;
  balance: number;
  hours: number;
  bookings: number;
  last_28: number;
  /** First date the bookings cost more than the fund has released. */
  runs_out_on: string | null;
  periods: FundPeriod[];
  split: { carried: number; current: number; future: number; ends_on: string } | null;
};

export type FundOption = Pick<Fund, "id" | "name" | "starts_on" | "expires_on" | "is_default"> & { client_id: string };

export type Forecast = {
  count: number;
  hours: number;
  cost: number;
  /** Before these shifts. */
  balance: number;
  after: number;
  expires_on: string;
  unpriced: number;
  before_start: number;
  after_expiry: number;
  short: number;
  runs_out_on: string | null;
};

export type ChargeKind = "other" | "travel_km" | "transport_km" | "travel_time" | "expense";
export type Attendance = "present" | "absent_billed" | "absent";

export type BillingRow = {
  shift_id: string;
  date: string;
  start_time: string;
  end_time: string;
  attend_start: string;
  attend_end: string;
  attendance: Attendance;
  status: string;
  approved: boolean;
  approval_status: string;
  cancelled_by: "client" | "provider" | null;
  billed_percent: number;
  shift_type_id: string | null;
  is_sleepover: boolean;
  ratio: string;
  support_family: string | null;
  shift_item: string | null;
  item_number: string | null;
  pricing_warning: string | null;
  clients: number;
  staff: string[];
  lines: { item: string; name: string; units: number; rate: number }[];
  charges: { kind: ChargeKind; item: string | null; quantity: number; rate: number; description: string | null; amount: number }[];
  hours: number;
  total: number;
  comment: string | null;
  fund_id: string | null;
  fund_name: string | null;
  fund_balance: number | null;
  all_balance: number | null;
  invoice: string | null;
  notes: string[];
  logged_km: number;
  logged_expense: number;
  overlaps: { shift_id: string; start_time: string; end_time: string }[];
};

export type BillingItem = {
  id: string;
  series_id: string | null;
  client_id: string;
  kind: "fixed" | "task";
  due_on: string;
  frequency: "once" | "weekly" | "fortnightly" | "monthly";
  description: string;
  item_number: string | null;
  quantity: number;
  unit_price: number;
  amount: number;
  caregiver_id: string | null;
  fund_id: string | null;
  status: "open" | "done" | "skipped";
  invoice_line_id: string | null;
  support_items?: { name: string } | null;
  caregivers?: { name: string } | null;
  client_funds?: { name: string } | null;
  invoice_lines?: { invoices: { number: string } | null } | null;
};

export const LONG_SHIFT_HOURS = 12;
export const SHORT_SLEEPOVER_HOURS = 8;

export type Flag = { key: string; level: "error" | "warn"; label: string; detail: string };

/** Everything worth a second look on a shift. Errors stop it being invoiced properly. */
export function rowFlags(r: BillingRow, showTime: (iso: string) => string = (s) => s): Flag[] {
  if (r.billed_percent === 0) return [];
  const flags: Flag[] = [];
  const add = (level: Flag["level"], key: string, label: string, detail: string) => flags.push({ key, level, label, detail });
  if (r.attendance !== "absent") {
    if (r.lines.length === 0) {
      add("error", "price", "No price", r.pricing_warning ? `This shift has no price: ${r.pricing_warning}.` : "No price guide item covers this shift. Choose a price.");
    } else if (r.lines.some((l) => !(l.rate > 0))) {
      add("error", "price", "Price is $0", `${r.lines.find((l) => !(l.rate > 0))!.name} has a rate of $0.00. Choose another price, or correct it in the price guide.`);
    } else if (r.lines.some((l) => !(l.units > 0))) {
      add("error", "hours", "No hours", "There are no hours to invoice. Check the client's start and end times.");
    }
  }
  if (r.overlaps.length) {
    add("warn", "overlap", "Overlap", `This client has another shift at the same time: ${r.overlaps.map((o) => `${showTime(o.start_time)} to ${showTime(o.end_time)}`).join(", ")}.`);
  }
  const hours = (Date.parse(r.end_time) - Date.parse(r.start_time)) / 3_600_000;
  if (hours > LONG_SHIFT_HOURS) add("warn", "long", "Long shift", `This shift is ${+hours.toFixed(2)} hours. Check it is right.`);
  if (r.is_sleepover && hours < SHORT_SLEEPOVER_HOURS) add("warn", "short", "Short sleepover", `This sleepover is ${+hours.toFixed(2)} hours; sleepovers are normally at least ${SHORT_SLEEPOVER_HOURS}.`);
  if (r.fund_balance != null && r.fund_balance < 0) add("warn", "overspent", "Fund overspent", `${r.fund_name} does not have enough left for this shift.`);
  const billsKm = r.charges.some((c) => c.kind === "travel_km" || c.kind === "transport_km");
  if (r.logged_km > 0 && !billsKm && r.status !== "Cancelled") add("warn", "km", "Travel not billed", `Staff logged ${r.logged_km} km that is not being billed.`);
  if (r.logged_expense > 0 && !r.charges.some((c) => c.kind === "expense") && r.status !== "Cancelled") {
    add("warn", "expense", "Expense not billed", `An expense of $${r.logged_expense.toFixed(2)} was recorded that is not being billed.`);
  }
  return flags;
}

export const needsFixing = (r: BillingRow) => rowFlags(r).some((f) => f.level === "error");
export const canInvoice = (r: BillingRow) => r.approved && !r.invoice && r.total > 0 && !needsFixing(r);
export const isUnfunded = (r: BillingRow) => !r.fund_id && r.billed_percent > 0;

export const itemCanInvoice = (i: BillingItem) => !i.invoice_line_id && (i.status === "done" || (i.kind === "fixed" && i.status === "open"));

export const chargeOf = (r: BillingRow, kind: ChargeKind) => r.charges.find((c) => c.kind === kind);
const chargeSum = (r: BillingRow, kind: ChargeKind) => r.charges.filter((c) => c.kind === kind).reduce((a, c) => a + c.amount, 0);

export const sum = <T,>(rows: T[], pick: (r: T) => number) => Math.round(rows.reduce((a, r) => a + pick(r), 0) * 100) / 100;

/** Hours and visits per date. */
export function dailyTotals(rows: BillingRow[]): Map<string, { hours: number; visits: number; total: number }> {
  const out = new Map<string, { hours: number; visits: number; total: number }>();
  for (const r of rows) {
    const d = out.get(r.date) ?? { hours: 0, visits: 0, total: 0 };
    out.set(r.date, { hours: d.hours + r.hours, visits: d.visits + (r.hours > 0 ? 1 : 0), total: d.total + r.total });
  }
  return out;
}

export function reportCsv(rows: BillingRow[], time: (iso: string) => string, typeName: (r: BillingRow) => string): unknown[][] {
  const head = ["Date", "Start", "End", "Shift type", "Staff", "Price guide items", "Hours", "Support cost", "Travel km", "Travel cost", "Transport km", "Transport cost",
    "Travel hours", "Travel time cost", "Expense", "Other charges", "Total", "Fund", "Fund balance after", "Status", "Invoice", "Comment", "Check"];
  return [head, ...rows.map((r) => [
    r.date, time(r.attend_start), time(r.attend_end), typeName(r), r.staff.join("; "), r.lines.map((l) => `${l.item} ${l.units} x ${l.rate}`).join("; "),
    r.hours, sum(r.lines, (l) => Math.round(l.units * l.rate * 100) / 100),
    chargeOf(r, "travel_km")?.quantity ?? 0, chargeSum(r, "travel_km"), chargeOf(r, "transport_km")?.quantity ?? 0, chargeSum(r, "transport_km"),
    chargeOf(r, "travel_time")?.quantity ?? 0, chargeSum(r, "travel_time"), chargeSum(r, "expense"), chargeSum(r, "other"),
    r.total, r.fund_name ?? "", r.fund_balance ?? "", rowStatus(r).label, r.invoice ?? "", r.comment ?? "", rowFlags(r).map((f) => f.label).join("; "),
  ])];
}

export function rowStatus(r: BillingRow): { label: string; tone: "muted" | "pending" | "ok" | "done" } {
  if (r.invoice) return { label: "Invoiced", tone: "done" };
  if (r.status === "Cancelled" && r.billed_percent === 0) return { label: "Cancelled, not billed", tone: "muted" };
  if (r.approved) return { label: "Approved", tone: "ok" };
  return { label: "Pending approval", tone: "pending" };
}

/* ---------------------------------------------------------------- funds ---------------------------------------------------------------- */

const day = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / 86_400_000;

function addMonths(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Splits a fund into periods of `months`. Money is shared evenly; a short last period gets a share by length. */
export function splitPeriods(starts: string, expires: string, months: number, amount: number): FundPeriod[] {
  if (!starts || !expires || expires < starts || !(months > 0)) return [];
  const parts: { starts_on: string; ends_on: string; weight: number }[] = [];
  for (let i = 0; i < 120; i++) {
    const a = addMonths(starts, i * months);
    if (a > expires) break;
    const full = addDays(addMonths(starts, (i + 1) * months), -1);
    const b = full < expires ? full : expires;
    parts.push({ starts_on: a, ends_on: b, weight: (day(b) - day(a) + 1) / (day(full) - day(a) + 1) });
  }
  const weights = parts.reduce((a, p) => a + p.weight, 0);
  let left = Math.round(amount * 100);
  return parts.map((p, i) => {
    const cents = i === parts.length - 1 ? left : Math.round((amount * 100 * p.weight) / weights);
    left -= cents;
    return { starts_on: p.starts_on, ends_on: p.ends_on, amount: cents / 100 };
  });
}

export type FundHealth = { tone: "ok" | "warn" | "bad" | "muted"; text: string };

/** One plain sentence on how a fund is tracking. Worst news first. */
export function fundHealth(f: Fund, today: string, show: (ymd: string) => string): FundHealth {
  if (f.balance < 0) return { tone: "bad", text: `Overspent${f.runs_out_on ? ` from ${show(f.runs_out_on)}` : ""}. Move some shifts to another fund.` };
  if (f.expires_on < today) return { tone: "muted", text: `Ended ${show(f.expires_on)}` };
  if (f.runs_out_on) return { tone: "bad", text: `Bookings pass the money released by ${show(f.runs_out_on)}` };
  if (f.starts_on > today) return { tone: "muted", text: `Starts ${show(f.starts_on)}` };
  const pace = paceDate(f, today);
  if (pace && pace < f.expires_on) return { tone: "warn", text: `At the last 4 weeks' pace, lasts until about ${show(pace)}` };
  const left = day(f.expires_on) - day(today);
  if (left <= 30) return { tone: "warn", text: `Ends in ${left} day${left === 1 ? "" : "s"}` };
  return { tone: "ok", text: "On track" };
}

/** When the money runs out if spending carries on as it has for four weeks. Null when there is nothing to go on. */
export function paceDate(f: Pick<Fund, "balance" | "last_28" | "starts_on">, today: string): string | null {
  const days = Math.min(28, day(today) - day(f.starts_on) + 1);
  if (!(f.last_28 > 0) || days < 7) return null;
  return addDays(today, Math.min(36500, Math.floor(f.balance / (f.last_28 / days))));
}

/** The fund a client's booking starts on: their default if it covers the date. */
export const defaultFund = (funds: FundOption[], date: string) => funds.find((f) => f.is_default && f.starts_on <= date && f.expires_on >= date)?.id ?? "";

/** Last date every fund can pay for, or null when the very first shift does not fit. */
export function lastFundedDate(forecasts: Forecast[], firstDate: string): string | null {
  const stops = forecasts.flatMap((f) => [...(f.after_expiry ? [f.expires_on] : []), ...(f.runs_out_on ? [addDays(f.runs_out_on, -1)] : [])]);
  const stop = stops.sort()[0];
  return stop && stop >= firstDate ? stop : null;
}
export const hasGap = (f: Forecast) => f.short + f.after_expiry + f.before_start > 0;
