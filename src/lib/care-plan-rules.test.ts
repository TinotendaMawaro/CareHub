import assert from "node:assert/strict";
import { test } from "node:test";
import { goalProgress, planStage, taskStats, whenText, type CareEntry, type CareGoal } from "./care-plan-rules";

test("a plan's stage follows its dates once enabled", () => {
  const p = { status: "enabled" as const, start_date: "2027-01-10", end_date: "2027-02-10" };
  assert.deepEqual(["2027-01-09", "2027-01-10", "2027-02-10", "2027-02-11"].map((d) => planStage(p, d)), ["planned", "active", "active", "completed"]);
  assert.equal(planStage({ ...p, status: "draft" }, "2027-01-20"), "draft");
});

test("when a task is due reads plainly", () => {
  assert.equal(whenText({ times: [], weekdays: [], every_weeks: 1 }), "Every day");
  assert.equal(whenText({ times: ["evening", "morning"], weekdays: [3, 1], every_weeks: 2 }), "Mon, Wed, morning and evening, every 2 weeks");
});

const e = (o: Partial<CareEntry>) => ({ kind: "task", task_id: "t", goal_id: "g", outcome: "done", progress: null, ...o }) as CareEntry;
test("task and goal figures count only their own records", () => {
  const all = [e({}), e({ outcome: "not_done" }), e({ task_id: "other" }), e({ kind: "goal", task_id: null }), e({ kind: "goal", task_id: null, outcome: "not_done" })];
  assert.deepEqual([taskStats(all, "t").percent, taskStats(all, "t").missed.length, taskStats(all, "none").percent], [50, 1, null]);
  assert.equal(goalProgress({ id: "g", tracking: "per_shift" } as CareGoal, all).text, "1 of 2 shifts");
  assert.equal(goalProgress({ id: "g", tracking: "percent", progress: 40 } as CareGoal, all).text, "40%");
});
