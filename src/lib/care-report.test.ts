import assert from "node:assert/strict";
import { test } from "node:test";
import { entryText, goalState, type CareEntry, type CareGoal } from "./care-plan-rules";
import { ageText, buckets, goalSeries, goalSpread, ratings, spread, tally, taskSeries, type DueRow } from "./care-report";

const due = (on_date: string, result: DueRow["result"], n = 1): DueRow => ({ plan_id: "p", client_id: "c", task_id: "t", on_date, result, n });
const goal = (o: Partial<CareGoal>) => ({ id: "g", tracking: "percent", progress: 0, started_on: null, achieved_on: null, closed_on: null, ...o }) as CareGoal;

test("tasks on unfinished shifts are not counted against anyone", () => {
  assert.deepEqual(tally([due("2027-01-01", "done", 3), due("2027-01-01", "missed"), due("2027-01-02", "pending", 9)]), { done: 3, not_done: 0, missed: 1, due: 4, percent: 75 });
  assert.equal(tally([due("2027-01-02", "pending")]).percent, null);
});

test("periods cover every day once, in days, weeks or months", () => {
  for (const [a, b, n] of [["2027-01-01", "2027-01-31", 31], ["2027-01-01", "2027-03-31", 13], ["2026-11-15", "2027-11-14", 13]] as const) {
    const l = buckets(a, b);
    assert.equal(l.length, n);
    assert.deepEqual([l[0].from, l[l.length - 1].to], [a, b]);
    l.slice(1).forEach((x, i) => assert.equal(Date.parse(x.from) - Date.parse(l[i].to), 86400000));
  }
  assert.equal(buckets("2026-11-15", "2027-11-14")[2].label, "Jan 27");
  assert.deepEqual(taskSeries([due("2027-01-01", "done"), due("2027-01-02", "missed")], "2027-01-01", "2027-01-02").map((x) => x.percent), [100, 0]);
});

test("goal progress carries forward until the next record", () => {
  const e = (goal_id: string, day: string, progress: number) => ({ kind: "goal", goal_id, progress, recorded_at: `${day}T02:00:00Z` }) as CareEntry;
  const s = goalSeries([goal({}), goal({ id: "h" })], [e("g", "2027-01-02", 20), e("h", "2027-01-03", 60), e("x", "2027-01-01", 99)], "2027-01-01", "2027-01-05", "2027-01-04", (i) => i.slice(0, 10));
  assert.deepEqual(s.map((x) => x.average), [null, 20, 40, 40, null]);
});

test("goal dates decide the state, and closed goals stay out of the averages", () => {
  const t = "2027-01-10";
  assert.deepEqual([{}, { started_on: "2027-02-01" }, { achieved_on: t }, { closed_on: "2027-01-01" }, { closed_on: "2027-02-01" }].map((o) => goalState(goal(o), t)), ["open", "waiting", "achieved", "closed", "open"]);
  assert.deepEqual(goalSpread([goal({ progress: 10 }), goal({ progress: 30 }), goal({ progress: 50, achieved_on: t }), goal({ closed_on: t })], t), { average: 47, median: 30, lowest: 10 });
  assert.deepEqual([spread([]), spread([10, 20])?.median], [null, 15]);
});

test("star ratings and ages read plainly", () => {
  const e = (strategy_id: string, rating: number) => ({ kind: "strategy", strategy_id, goal_id: "g", rating }) as CareEntry;
  assert.deepEqual([ratings([e("a", 5), e("a", 4), e("b", 1)], { strategy: "a" }), ratings([e("a", 5), e("b", 2)], { goal: "g" }), ratings([], {})], [{ average: 4.5, count: 2 }, { average: 3.5, count: 2 }, null]);
  assert.equal(entryText({ kind: "strategy", outcome: null, progress: null, rating: 4 }), "4 of 5 stars");
  assert.deepEqual(["2027-01-09", "2026-12-01", "2026-01-10", "2027-02-01"].map((d) => ageText(d, "2027-01-10")), ["1 day", "5 weeks", "11 months", "Not started"]);
});
