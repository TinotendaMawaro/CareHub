import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_FILTERS, attentionReasons, clientsOf, filterCount, hhmm, layoutLanes, matchesFilters, rangeDays, rangeTitle, snapMinutes, staffShort, stepAnchor,
} from "./roster";
import type { Shift } from "./types";

const shift = (over: Partial<Shift> = {}): Shift => ({
  id: "s1", shiftId: "S1", clientId: "c1", caregiverId: "w1", serviceType: "ndis", date: "2027-03-03",
  startTime: "2027-03-02T22:00:00Z", endTime: "2027-03-03T00:00:00Z", status: "Scheduled",
  createdBy: "u", createdAt: new Date(), allowOverlap: false, deleted: false, workerIds: ["w1"], clientIds: ["c1"], ...over,
});

test("ranges: weeks start Monday, fortnights are 14 days, months are six full weeks", () => {
  assert.deepEqual(rangeDays("day", "2027-03-03"), ["2027-03-03"]);
  const w = rangeDays("week", "2027-03-03");
  assert.equal(w[0], "2027-03-01");
  assert.equal(w.length, 7);
  assert.equal(rangeDays("fortnight", "2027-03-03").at(-1), "2027-03-14");
  const m = rangeDays("month", "2027-03-15");
  assert.equal(m.length, 42);
  assert.equal(m[0], "2027-03-01");
});

test("stepping and titles", () => {
  assert.equal(stepAnchor("day", "2027-03-01", -1), "2027-02-28");
  assert.equal(stepAnchor("fortnight", "2027-03-01", 1), "2027-03-15");
  assert.equal(stepAnchor("month", "2027-01-31", 1), "2027-02-01");
  assert.equal(rangeTitle("day", "2027-03-03"), "Wed 3 Mar 2027");
  assert.equal(rangeTitle("fortnight", "2027-12-29"), "27 Dec 2027 - 9 Jan 2028");
  assert.equal(rangeTitle("month", "2027-03-03"), "March 2027");
});

test("unassigned shifts and reasons for attention", () => {
  assert.equal(staffShort(shift()), 0);
  assert.equal(staffShort(shift({ workerIds: [], caregiverId: null })), 1);
  assert.equal(staffShort(shift({ requiredWorkers: 3 })), 2);
  assert.equal(staffShort(shift({ workerIds: [], caregiverId: null, status: "Cancelled" })), 0);
  assert.deepEqual(attentionReasons(shift({ workerIds: [], caregiverId: null, pricingWarning: "x" })), ["Unassigned", "Not priced"]);
  assert.deepEqual(attentionReasons(shift({ status: "Cancelled", pricingWarning: "x" })), []);
});

test("filters: any chosen person, status groups, types, sites and quick filters", () => {
  const typeOf = () => "t1";
  const f = { ...EMPTY_FILTERS };
  assert.equal(matchesFilters(shift(), f, typeOf), true);
  assert.equal(matchesFilters(shift(), { ...f, people: [{ kind: "staff", id: "w2" }] }, typeOf), false);
  assert.equal(matchesFilters(shift(), { ...f, people: [{ kind: "staff", id: "w2" }, { kind: "client", id: "c1" }] }, typeOf), true);
  assert.equal(matchesFilters(shift(), { ...f, statuses: ["cancelled"] }, typeOf), false);
  assert.equal(matchesFilters(shift({ approvedAt: new Date() , status: "Completed" }), { ...f, statuses: ["approved"] }, typeOf), true);
  assert.equal(matchesFilters(shift(), { ...f, types: ["t2"] }, typeOf), false);
  assert.equal(matchesFilters(shift(), { ...f, sites: ["none"] }, typeOf), true);
  assert.equal(matchesFilters(shift(), { ...f, quick: "open" }, typeOf), false);
  assert.equal(filterCount({ ...f, people: [{ kind: "staff", id: "w2" }], quick: "attention" }), 2);
  // teams match when anyone in the team is on the shift
  const teams = { t1: ["w9", "w1"], t2: ["w9"] };
  assert.equal(matchesFilters(shift(), { ...f, people: [{ kind: "team", id: "t1" }] }, typeOf, teams), true);
  assert.equal(matchesFilters(shift(), { ...f, people: [{ kind: "team", id: "t2" }] }, typeOf, teams), false);
  assert.equal(matchesFilters(shift(), { ...f, people: [{ kind: "team", id: "gone" }] }, typeOf, teams), false);
});

test("day timeline lanes keep overlapping shifts apart and reuse free lanes", () => {
  const r = layoutLanes([
    { id: "a", start: 9, end: 12 },
    { id: "b", start: 10, end: 11 },
    { id: "c", start: 12, end: 13 },
    { id: "d", start: 11, end: 14 },
  ]);
  assert.equal(r.lanes, 2);
  assert.equal(r.lane.a, 0);
  assert.equal(r.lane.b, 1);
  assert.equal(r.lane.d, 1, "b has ended by 11");
  assert.equal(r.lane.c, 0);
});

test("time helpers", () => {
  assert.equal(snapMinutes(67, 15), 60);
  assert.equal(snapMinutes(68, 15), 75);
  assert.equal(hhmm(1500), "01:00");
  assert.equal(hhmm(545), "09:05");
});

test("office shifts have no client; overlap, cost and kind filters", () => {
  const office = shift({ id: "o", kind: "office", clientId: "", clientIds: [] });
  assert.deepEqual(clientsOf(office), []);
  const f = { ...EMPTY_FILTERS, overlap: "only" as const };
  assert.equal(matchesFilters(office, f, () => "", {}, { overlapping: new Set(["o"]) }), true);
  assert.equal(matchesFilters(office, { ...EMPTY_FILTERS, overlap: "hide" }, () => "", {}, { overlapping: new Set(["o"]) }), false);
  assert.equal(matchesFilters(office, { ...EMPTY_FILTERS, kind: "client" }, () => ""), false);
  assert.equal(matchesFilters(office, { ...EMPTY_FILTERS, cost: ["loss"] }, () => "", {}, { costState: () => "loss" }), true);
  assert.equal(matchesFilters(office, { ...EMPTY_FILTERS, cost: ["loss"] }, () => "", {}, { costState: () => "profitable" }), false);
  assert.equal(filterCount({ ...EMPTY_FILTERS, overlap: "only", cost: ["low", "loss"], kind: "office" }), 4);
});
