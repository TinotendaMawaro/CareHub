import test from "node:test";
import assert from "node:assert/strict";
import { claimAdvice, claimDate, csvRows, parseClaims } from "./ndis-results";

test("quoted commas, quotes and line breaks stay in one cell", () => {
  assert.deepEqual(csvRows('\uFEFFa,"b, ""c""\nd"\r\n\r\ne,f'), [["a", 'b, "c"\nd'], ["e", "f"]]);
});
test("dates are read day first", () => {
  assert.deepEqual(["03/04/2026", "2026-04-03", "3 Apr 2026", "31/02/2026", "x", "13/13/2026"].map(claimDate), ["2026-04-03", "2026-04-03", "2026-04-03", null, null, null]);
});
test("a results file with a title row is read, and unusable lines are explained", () => {
  const f = parseClaims(['Payment results', 'NDIS Number,Claim Reference,Payment Request Number,Support Number,Total Payment Requested,Paid Total Amount,Payment Request Status,Supports Delivered From,Error Message',
    '430 000 001,INV-1,900,01_011_0107_1_1,"$1,234.50",0,ERROR,03/04/2026,"Insufficient funds, category 1"', '430000002,INV-2,901,x,10,10,SUCCESSFUL,2026-04-05,', ',x,902,x,1,1,PAID,,', '430000003,x,,x,1,1,PAID,,', '430000003,x,904,x,1,1,??,,'].join("\n"));
  assert.equal(f.rows.length, 2);
  assert.deepEqual([f.rows[0].ndis_number, f.rows[0].claim_number, f.rows[0].claimed, f.rows[0].status, f.rows[0].service_from, f.rows[0].service_to], ["430000001", "900", 1234.5, "rejected", "2026-04-03", "2026-04-03"]);
  assert.equal(f.rows[1].status, "paid");
  assert.deepEqual(f.skipped.map((s) => s.line), [5, 6, 7]);
});
test("a file without the needed columns says which", () => {
  assert.deepEqual(parseClaims("Name,Age\nA,2").missing, ["NDIS number", "status"]);
  assert.deepEqual(parseClaims("NDIS Number,Status\n1,Paid").missing, ["claim number"]);
});
test("statuses are not confused with each other", () => {
  const status = (s: string) => parseClaims(`NDIS Number,Claim Number,Status\n1,2,${s}`).rows[0]?.status;
  assert.deepEqual(["Unsuccessful", "Pending payment", "Awaiting approval", "Paid", "Cancelled"].map(status), ["rejected", "pending", "pending", "paid", "cancelled"]);
});
test("advice follows the reason", () => {
  assert.match(claimAdvice("Insufficient funds"), /budget/);
  assert.match(claimAdvice("Duplicate claim"), /before/);
  assert.match(claimAdvice(null), /portal/);
});
