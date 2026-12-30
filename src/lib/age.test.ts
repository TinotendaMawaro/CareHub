import { test } from "node:test";
import assert from "node:assert/strict";
import { ageFrom, ageGroup, turnsAdultSoon } from "./age";

test("ageFrom counts whole years and respects the birthday", () => {
  const today = new Date(2026, 10, 19); // 19 Nov 2026
  assert.equal(ageFrom("1998-11-19", today), 28);
  assert.equal(ageFrom("1998-11-20", today), 27);
  assert.equal(ageFrom("1998-12-01", today), 27);
  assert.equal(ageFrom("1998-01-01", today), 28);
});

test("ageFrom returns null for missing or bad dates", () => {
  assert.equal(ageFrom(null), null);
  assert.equal(ageFrom(""), null);
  assert.equal(ageFrom("not a date"), null);
  assert.equal(ageFrom("2999-01-01", new Date(2026, 0, 1)), null);
});

test("adult from the 18th birthday; missing dates are kept apart", () => {
  assert.equal(ageGroup("2008-12-29", "2026-12-29"), "adult");
  assert.equal(ageGroup("2008-12-30", "2026-12-29"), "child");
  assert.equal(ageGroup("", "2026-12-29"), "unknown");
  assert.equal(ageGroup(undefined, "2026-12-29"), "unknown");
});

test("children who turn 18 within six months", () => {
  assert.equal(turnsAdultSoon("2009-06-29", "2026-12-29"), true);
  assert.equal(turnsAdultSoon("2009-06-30", "2026-12-29"), false);
  assert.equal(turnsAdultSoon("2000-01-01", "2026-12-29"), false);
});
