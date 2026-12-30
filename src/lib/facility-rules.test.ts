import assert from "node:assert/strict";
import { test } from "node:test";
import { facilityTree, openFor, siteWarnings, withSubs, type Facility } from "./facility-rules";

const weekdays = [1, 2, 3, 4, 5].map((day) => ({ day, open: "08:00", close: "17:00" }));
test("opening hours, including split days, nights and round-the-clock homes", () => {
  assert.equal(openFor([], "2027-03-01", "00:00", "23:00"), true);
  assert.equal(openFor(weekdays, "2027-03-01", "08:00", "17:00"), true); // Monday
  assert.equal(openFor(weekdays, "2027-03-01", "07:30", "10:00"), false);
  assert.equal(openFor(weekdays, "2027-03-06", "09:00", "10:00"), false); // Saturday
  assert.equal(openFor([{ day: 1, open: "08:00", close: "12:00" }, { day: 1, open: "13:00", close: "17:00" }], "2027-03-01", "11:00", "14:00"), false);
  const always = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, open: "00:00", close: "00:00" }));
  for (const d of ["2027-03-01", "2027-03-07"]) assert.equal(openFor(always, d, "22:00", "06:00"), true, d);
  assert.equal(openFor([{ day: 7, open: "20:00", close: "08:00" }], "2027-03-07", "22:00", "06:00"), true); // Sunday night
  assert.equal(openFor([{ day: 7, open: "20:00", close: "08:00" }], "2027-03-08", "01:00", "06:00"), true); // still open Monday morning
});

const f = { id: "a", name: "Bay", parent_id: null, hours: weekdays, max_clients: 2, max_staff: null } as unknown as Facility;
test("booking warnings", () => {
  const base = { facility: f, closures: [{ starts_on: "2027-03-02", ends_on: "2027-03-02", reason: "Painting" }], blocks: [{ start_time: "09:00", end_time: "12:00" }], clients: 1, staff: 1 };
  assert.deepEqual(siteWarnings({ ...base, dates: ["2027-03-01"] }), []);
  assert.match(siteWarnings({ ...base, dates: ["2027-03-02"] })[0], /closed on that date \(Painting\)/);
  assert.match(siteWarnings({ ...base, dates: ["2027-03-01", "2027-03-06"] })[0], /1 of these 2 dates/);
  assert.match(siteWarnings({ ...base, dates: ["2027-03-01"], clients: 3 })[0], /up to 2 clients/);
});

test("sub facilities sit under their parent", () => {
  const l = [{ id: "2", name: "Wing", parent_id: "1" }, { id: "1", name: "Main", parent_id: null }, { id: "3", name: "Annex", parent_id: "gone" }];
  assert.deepEqual(facilityTree(l).map((x) => [x.name, x.sub]), [["Annex", false], ["Main", false], ["Wing", true]]);
  assert.deepEqual(withSubs(l, "1").sort(), ["1", "2"]);
});
