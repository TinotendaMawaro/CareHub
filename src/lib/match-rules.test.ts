import assert from "node:assert/strict";
import { test } from "node:test";
import { conflicts, heldState, isFree, parsePlace, reaches, type Posting, type StaffMatch } from "./match-rules";

const q = { id: "q", name: "First aid", description: null, document_category: "First Aid" };
test("the longest-lasting proof decides whether a qualification is held", () => {
  const at = (rows: string[], docs: string[]) => heldState(q, "s", rows.map((expires_on) => ({ caregiver_id: "s", qualification_id: "q", expires_on: expires_on || null, note: null })), docs.map((expiry_date) => ({ caregiver_id: "s", category: "first aid", expiry_date })), "2027-01-10", "2027-02-09");
  assert.deepEqual([at([], []), at([], ["2027-01-09"]), at(["2027-01-20"], ["2027-01-01"]), at([""], ["2027-01-01"]), at([], ["2028-01-01"])].map((s) => s.state), ["missing", "expired", "expiring", "held", "held"]);
});

const m = (o: Partial<StaffMatch>): StaffMatch => ({ caregiver_id: "a", name: "A", avatar_url: null, percent: 100, met: [], missing: [], clashes: 0, leave_days: 0, unavailable: false, on_team: false, past_shifts: 0, hours_this_week: 0, distance_km: null, ...o });
test("an open shift reaches only those its rules allow", () => {
  const list = [m({}), m({ caregiver_id: "b", percent: 50, missing: ["x"], on_team: true, distance_km: 4 }), m({ caregiver_id: "c", percent: 0, missing: ["x", "y"], distance_km: 30 })];
  const p: Posting = { match_mode: "none", approval: "auto", audience: "all", max_km: null, waitlist: false };
  const who = (o: Partial<Posting>) => reaches({ ...p, ...o }, list, ["c"]).map((x) => x.caregiver_id).join("");
  assert.deepEqual([who({}), who({ match_mode: "strict" }), who({ match_mode: "partial" }), who({ audience: "client_team" }), who({ audience: "site_staff" }), who({ max_km: 10 })], ["abc", "a", "ab", "b", "c", "b"]);
});

test("conflicts say how many shifts are affected", () => {
  assert.deepEqual(conflicts(m({ clashes: 2, leave_days: 1 }), 5), ["Already on another shift for 2 of 5 shifts", "On leave for 1 of 5 shifts"]);
  assert.deepEqual(conflicts(m({ clashes: 1 }), 1), ["Already on another shift"]);
  assert.equal(isFree(m({ unavailable: true })), false);
});

test("places copied from a map are understood, others refused", () => {
  assert.deepEqual(parsePlace("-33.8688, 151.2093"), { lat: -33.8688, lng: 151.2093 });
  assert.deepEqual([parsePlace("Sydney"), parsePlace("95, 10"), parsePlace("")], [null, null, null]);
});
