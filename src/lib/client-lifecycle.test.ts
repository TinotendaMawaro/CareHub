import { test } from "node:test";
import assert from "node:assert/strict";
import { isBookable, needs, profileHealth, timeInStatus } from "./client-lifecycle";
import type { Client } from "./types";

const c = (o: Partial<Client> = {}) => ({ status: "active", dateOfBirth: "", address: "", emergencyContact: "", diagnosis: "", carePlan: "", email: "", ...o }) as Client;
const a = { docsDue: 0, docsMissing: 0, infoGaps: 0, fundIssue: null, nextShiftAt: null };

test("only active, unarchived clients can be booked", () => {
  assert.equal(isBookable(c()), true);
  assert.equal(isBookable(c({ status: "on_hold" })), false);
  assert.equal(isBookable(c({ archivedAt: new Date() })), false);
});

test("time in status reads naturally", () => {
  const now = new Date("2027-01-01T12:00:00Z");
  const ago = (d: number) => timeInStatus(new Date(now.getTime() - d * 86400000), now);
  assert.deepEqual([ago(0), ago(1), ago(45), ago(400), ago(1100)], ["Today", "1 day", "45 days", "13 months", "3 years"]);
});

test("profile health lists what is missing", () => {
  assert.equal(profileHealth(c(), a).percent, 13);
  const full = c({ dateOfBirth: "2000-01-01", phone: "1", address: "x", emergencyContact: "y", ndisNumber: "4", diagnosis: "d", carePlan: "p" });
  assert.deepEqual(profileHealth(full, a), { percent: 100, missing: [] });
  assert.deepEqual(profileHealth(full, { ...a, infoGaps: 1 }).missing, ["Required staff information"]);
});

test("attention rules", () => {
  assert.equal(needs("due", c({ status: "hospitalised", statusEnd: "2027-01-05" }), a, "2026-12-29"), true);
  assert.equal(needs("due", c({ status: "hospitalised", statusEnd: "2027-01-06" }), a, "2026-12-29"), false);
  assert.equal(needs("idle", c(), a, "2026-12-29"), true);
  assert.equal(needs("idle", c({ status: "waitlist" }), a, "2026-12-29"), false);
  assert.equal(needs("idle", c(), undefined, "2026-12-29"), false);
});
