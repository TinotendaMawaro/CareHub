import { test } from "node:test";
import assert from "node:assert/strict";
import { canInvoice, dailyTotals, defaultFund, fundHealth, lastFundedDate, paceDate, reportCsv, rowFlags, rowStatus, splitPeriods, type BillingRow, type Forecast, type Fund, type FundOption } from "./billing";

const row = (o: Partial<BillingRow> = {}): BillingRow => ({
  shift_id: "s", date: "2027-03-01", start_time: "2027-03-01T00:00:00Z", end_time: "2027-03-01T03:00:00Z", attend_start: "2027-03-01T00:00:00Z", attend_end: "2027-03-01T03:00:00Z",
  attendance: "present", status: "Completed", approved: true, approval_status: "approved", cancelled_by: null, billed_percent: 100, shift_type_id: null, is_sleepover: false, ratio: "1:1",
  support_family: null, shift_item: null, item_number: null, pricing_warning: null, clients: 1, staff: ["W"], lines: [{ item: "A", name: "Day", units: 3, rate: 60 }], charges: [], hours: 3, total: 180,
  comment: null, fund_id: "f", fund_name: "Core", fund_balance: 10, all_balance: 10, invoice: null, notes: [], logged_km: 0, logged_expense: 0, overlaps: [], ...o,
});
const keys = (o: Partial<BillingRow>) => rowFlags(row(o)).map((f) => f.key);
const fund = (o: Partial<Fund> = {}): Fund => ({
  id: "f", name: "Core", starts_on: "2027-01-01", expires_on: "2027-12-31", amount: 1000, is_default: true, settled: 0, booked: 0, balance: 1000, hours: 0, bookings: 0, last_28: 0, runs_out_on: null, periods: [], split: null, ...o,
});

test("flags: price problems stop invoicing, the rest only warn", () => {
  assert.deepEqual(keys({}), []);
  assert.deepEqual(keys({ lines: [] }), ["price"]);
  assert.deepEqual(keys({ lines: [{ item: "A", name: "Day", units: 1, rate: 0 }] }), ["price"]);
  assert.deepEqual(keys({ lines: [], attendance: "absent" }), []);
  assert.deepEqual(keys({ lines: [], billed_percent: 0 }), []);
  assert.deepEqual(keys({ end_time: "2027-03-01T12:00:00Z" }), []);
  assert.deepEqual(keys({ end_time: "2027-03-01T12:15:00Z" }), ["long"]);
  assert.deepEqual(keys({ is_sleepover: true, end_time: "2027-03-01T07:45:00Z" }), ["short"]);
  assert.deepEqual(keys({ overlaps: [{ shift_id: "x", start_time: "a", end_time: "b" }], fund_balance: -1, logged_km: 5, logged_expense: 2 }), ["overlap", "overspent", "km", "expense"]);
  assert.deepEqual(keys({ logged_km: 5, charges: [{ kind: "travel_km", item: "K", quantity: 5, rate: 1, description: null, amount: 5 }] }), []);
  assert.equal(canInvoice(row()), true);
  assert.equal(canInvoice(row({ approved: false })), false);
  assert.equal(canInvoice(row({ invoice: "INV-1" })), false);
  assert.equal(canInvoice(row({ lines: [], total: 5 })), false);
  assert.equal(canInvoice(row({ overlaps: [{ shift_id: "x", start_time: "a", end_time: "b" }] })), true);
  assert.equal(rowStatus(row({ approved: false })).label, "Pending approval");
});

test("daily totals count visits, not shifts nobody attended", () => {
  const t = dailyTotals([row(), row({ hours: 2, total: 100 }), row({ hours: 0, total: 0 }), row({ date: "2027-03-02" })]);
  assert.deepEqual(t.get("2027-03-01"), { hours: 5, visits: 2, total: 280 });
  assert.equal(t.get("2027-03-02")!.visits, 1);
});

test("csv rows line up with the header", () => {
  const [head, line] = reportCsv([row({ charges: [{ kind: "expense", item: null, quantity: 1, rate: 9, description: "x", amount: 9 }] })], (s) => s, () => "Standard");
  assert.equal(head.length, line.length);
  assert.equal(line[head.indexOf("Expense")], 9);
  assert.equal(line[head.indexOf("Support cost")], 180);
});

test("splitting a fund: no gaps, nothing lost to rounding, short last period gets less", () => {
  const p = splitPeriods("2026-01-31", "2026-12-31", 3, 1000);
  assert.equal(p[0].starts_on, "2026-01-31");
  assert.equal(p[p.length - 1].ends_on, "2026-12-31");
  for (let i = 1; i < p.length; i++) assert.equal(Date.parse(p[i].starts_on) - Date.parse(p[i - 1].ends_on), 86_400_000);
  assert.equal(Math.round(p.reduce((a, x) => a + x.amount * 100, 0)), 100000);
  assert.ok(p[p.length - 1].amount < p[0].amount);
  assert.deepEqual(splitPeriods("2026-07-01", "2027-06-30", 3, 100).map((x) => x.amount), [25, 25, 25, 25]);
  assert.deepEqual(splitPeriods("2026-07-01", "2026-01-01", 3, 100), []);
});

test("fund health says the worst thing first", () => {
  const h = (o: Partial<Fund>) => fundHealth(fund(o), "2027-06-01", (d) => d);
  assert.equal(h({}).tone, "ok");
  assert.match(h({ balance: -5, runs_out_on: "2027-05-05", expires_on: "2027-05-30" }).text, /Overspent from 2027-05-05/);
  assert.match(h({ expires_on: "2027-05-30" }).text, /Ended/);
  assert.match(h({ starts_on: "2027-07-01" }).text, /Starts/);
  assert.match(h({ last_28: 280, balance: 100 }).text, /2027-06-11/);
  assert.match(h({ expires_on: "2027-06-02" }).text, /Ends in 1 day$/);
  assert.equal(paceDate({ balance: 100, last_28: 50, starts_on: "2027-05-30" }, "2027-06-01"), null);
});

test("where a series has to stop", () => {
  const f = (o: Partial<Forecast>): Forecast => ({ count: 5, hours: 5, cost: 5, balance: 5, after: 0, expires_on: "2027-03-31", unpriced: 0, before_start: 0, after_expiry: 0, short: 0, runs_out_on: null, ...o });
  assert.equal(lastFundedDate([f({ after_expiry: 2 })], "2027-03-01"), "2027-03-31");
  assert.equal(lastFundedDate([f({ after_expiry: 2 }), f({ short: 1, runs_out_on: "2027-03-10" })], "2027-03-01"), "2027-03-09");
  assert.equal(lastFundedDate([f({ short: 5, runs_out_on: "2027-03-01" })], "2027-03-01"), null);
  const o = [{ id: "a", is_default: true, starts_on: "2027-01-01", expires_on: "2027-02-01" }] as FundOption[];
  assert.equal(defaultFund(o, "2027-02-01"), "a");
  assert.equal(defaultFund(o, "2027-02-02"), "");
});
