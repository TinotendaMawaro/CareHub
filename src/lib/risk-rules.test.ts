import assert from "node:assert/strict";
import { test } from "node:test";
import { RISK_FIELDS, bmi, bmiBand, riskAlerts, type RiskDoc, type RiskRow } from "./risk-rules";

const T = "2027-01-10", rules = [{ field: "falls", type_id: "plan" }, { field: "falls", type_id: "mob" }];
const row = (field: string, score: number): RiskRow => ({ field, score, note: null, updated_at: "" });
const doc = (type_id: string, expiry_date: string | null = null): RiskDoc => ({ type_id, expiry_date, status: "approved", archived: false });
const fit = { height_cm: 170, weight_kg: 65, measured_on: T };

test("severity and missing documents decide the bucket", () => {
  const at = (score: number, docs: RiskDoc[]) => { const r = riskAlerts([row("falls", score)], fit, rules, docs, T); return r.now.length ? "now" : r.watch.length ? "watch" : "clear"; };
  assert.deepEqual([at(5, []), at(5, [doc("plan")]), at(5, [doc("plan"), doc("mob")]), at(4, []), at(3, []), at(5, [doc("plan", "2027-01-09"), doc("mob", "2027-01-01")])], ["now", "watch", "clear", "watch", "clear", "now"]);
});
test("an expired document is told apart from one never added", () => {
  assert.deepEqual(riskAlerts([row("falls", 5)], fit, rules, [doc("plan", "2026-01-01")], T).now[0].missing, [{ type_id: "plan", expired: true }, { type_id: "mob", expired: false }]);
});
test("unscored fields and body measurements show as gaps", () => {
  assert.equal(riskAlerts([], null, rules, [], T).blank.length, RISK_FIELDS.length + 1);
  assert.equal(riskAlerts([], fit, rules, [], T).blank.length, RISK_FIELDS.length);
});
test("body mass index", () => {
  assert.equal(bmi(fit), 22.5);
  assert.deepEqual([18.4, 18.5, 25, 30, 40].map(bmiBand), ["Underweight", "Healthy weight", "Overweight", "Obese", "Severely obese"]);
  assert.equal(riskAlerts([], { ...fit, weight_kg: 45 }, [{ field: "bmi", type_id: "diet" }], [], T).now[0].field, "bmi");
});
