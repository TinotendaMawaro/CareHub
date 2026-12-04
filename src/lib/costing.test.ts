import { test } from "node:test";
import assert from "node:assert/strict";
import { signedMoney, stateFor, summarise } from "./costing";
import type { ShiftCost } from "./shift-rpc";

const c = (p: Partial<ShiftCost>): ShiftCost => ({ id: "x", state: "profitable", reason: null, overtime: false, ...p });

test("summarise: dollars from costed shifts, counts by state, cancelled ignored", () => {
  const s = summarise([
    c({ state: "profitable", revenue: 360, cost: 268.8 }),
    c({ state: "loss", revenue: 75.98, cost: 78.08, overtime: true }),
    c({ state: "not_costed", revenue: 60, cost: 0 }),
    c({ state: "cover", revenue: 0, cost: 200 }),
    c({ state: "billing", revenue: 500, cost: 0 }),
    c({ state: "cancelled", revenue: 999, cost: 1 }),
    undefined,
  ]);
  assert.deepEqual(s.counts, { profitable: 1, low: 0, loss: 1, not_costed: 1 });
  assert.equal(s.revenue, 935.98);
  assert.equal(s.cost, 546.88);
  assert.equal(s.margin, 389.1);
  assert.equal(s.pct, 41.6);
  assert.equal(s.costed, 4);
  assert.equal(s.overtime, 1);
});

test("summarise: indicator-only results count states but carry no dollars", () => {
  const s = summarise([c({ state: "low" }), c({ state: "profitable" })]);
  assert.deepEqual([s.revenue, s.cost, s.pct, s.counts.low, s.counts.profitable], [0, 0, null, 1, 1]);
});

test("stateFor follows the thresholds (below loss is loss, below low is low)", () => {
  assert.equal(stateFor(-3, 15, 0), "loss");
  assert.equal(stateFor(0, 15, 0), "low");
  assert.equal(stateFor(14.9, 15, 0), "low");
  assert.equal(stateFor(15, 15, 0), "profitable");
  assert.equal(stateFor(null, 15, 0), "not_costed");
});

test("signedMoney keeps tiles short", () => {
  assert.equal(signedMoney(-2.1), "-$2.10");
  assert.equal(signedMoney(91.2), "+$91.20");
  assert.equal(signedMoney(1234.5), "+$1,235");
});
