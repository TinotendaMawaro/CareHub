import assert from "node:assert/strict";
import { test } from "node:test";
import { HEALTH, flagged, healthInsights, type HealthRow, type Snapshot } from "./client-health";
import type { Client } from "./types";

test("this week is compared with the latest earlier week, once per measure", () => {
  const snaps: Snapshot[] = [{ week: "2027-01-11", metrics: { risks: 9 } }, { week: "2027-01-04", metrics: { risks: 1, overdue: 4, forms: 1, idle: 5 } }, { week: "2026-12-28", metrics: { risks: 7 } }];
  const r = healthInsights({ risks: 2, overdue: 0, forms: 3, idle: 2, medication: 1 }, snaps, "2027-01-11");
  assert.equal(r.since, "2027-01-04");
  assert.deepEqual(r.priorities.map((x) => x.text), ["2 clients have a severe risk with no current document managing it, up from 1", "1 client has a medication chart that is due or expired"]);
  assert.deepEqual([r.emerging.map((x) => x.text), r.improving.map((x) => x.key)], [["Facility forms not filled in: 3, up from 1"], ["overdue", "idle"]]);
});
test("without an earlier week nothing is claimed about change", () => {
  const r = healthInsights({ forms: 3, contact: 1 }, [], "2027-01-11");
  assert.deepEqual([r.since, r.emerging, r.improving, r.priorities.length], [null, [], [], 1]);
});
test("missing figures never flag a client", () => {
  const c = { emergencyContact: "Pat", status: "active" } as Client;
  assert.deepEqual(HEALTH.filter((m) => flagged(m.key, c, undefined, undefined, "2027-01-10")).map((m) => m.key), []);
  assert.equal(flagged("medication", c, undefined, { medication_due: "due" } as HealthRow, "2027-01-10"), true);
});
