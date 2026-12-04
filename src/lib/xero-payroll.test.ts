import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarMismatch, matchPeople, timesheetLines } from "./xero-payroll";

test("matchPeople: link first, then email, then a unique name", () => {
  const local = [
    { id: "a", name: "Ana Lee", email: "ana@x.au", xeroId: "X3" },
    { id: "b", name: "Ben Ito", email: "BEN@x.au ", xeroId: null },
    { id: "c", name: "Cy  Moe", email: null, xeroId: null },
    { id: "d", name: "Sam Roe", email: null, xeroId: null },
  ];
  const remote = [
    { id: "X1", name: "Benjamin Ito", email: "ben@x.au", active: true },
    { id: "X2", name: "cy moe", email: null, active: true },
    { id: "X3", name: "Ana Lee", email: "other@x.au", active: true },
    { id: "X4", name: "Sam Roe", email: null, active: true },
    { id: "X5", name: "Sam Roe", email: null, active: false },
    { id: "X6", name: "New Person", email: null, active: true },
  ];
  const { matches, unmatched } = matchPeople(local, remote);
  assert.deepEqual(matches.map((m) => [m.local.id, m.remote?.id ?? null, m.how]), [
    ["a", "X3", "linked"], ["b", "X1", "email"], ["c", "X2", "name"], ["d", null, null],
  ]);
  assert.deepEqual(unmatched.map((r) => r.id), ["X4", "X5", "X6"]);
});

test("calendarMismatch: aligned fortnight passes, shifted or wrong length explains why", () => {
  const cal = { Name: "Fortnightly", CalendarType: "FORTNIGHTLY", StartDate: "/Date(1767484800000+0000)/" }; // 2026-01-04
  assert.equal(calendarMismatch(cal, "2026-11-22", "2026-12-05"), null);
  assert.match(calendarMismatch(cal, "2026-11-29", "2026-12-12")!, /runs 2026-11-22 to 2026-12-05/);
  assert.match(calendarMismatch(cal, "2026-11-22", "2026-11-28")!, /CareHub's pay period is/);
  assert.match(calendarMismatch({ ...cal, CalendarType: "MONTHLY" }, "2026-11-01", "2026-11-30")!, /monthly/);
});

test("timesheetLines: one array per earnings rate, a number per day; unmapped reported", () => {
  const { lines, unmapped } = timesheetLines([
    { work_date: "2026-12-01", category: "weekday_day", units: 7.5 },
    { work_date: "2026-12-01", category: "weekday_evening", units: "1.25" },
    { work_date: "2026-12-03", category: "weekday_day", units: 4 },
    { work_date: "2026-12-03", category: "weekday_evening", units: 0.5 },
    { work_date: "2026-12-06", category: "km", units: 12 },
    { work_date: "2026-12-09", category: "weekday_day", units: 3 }, // outside the period
  ], { weekday_day: "R1", weekday_evening: "R1" }, "2026-11-30", "2026-12-06");
  assert.deepEqual(lines, [{ EarningsRateID: "R1", NumberOfUnits: [0, 8.75, 0, 4.5, 0, 0, 0] }]);
  assert.deepEqual(unmapped, ["km"]);
});
