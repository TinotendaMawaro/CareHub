import { test } from "node:test";
import assert from "node:assert/strict";
import { NDIS_CLAIM_HEADERS, ndisClaimCsv } from "./ndis-claims";

test("bulk claim file: 16 columns in template order, quantity not hours, cancellations coded", () => {
  const csv = ndisClaimCsv([
    { registration_number: "4050012345", ndis_number: "430000001", delivered_from: "2039-02-07", delivered_to: "2039-02-07T00:00:00Z",
      support_number: "01_011_0107_1_1", claim_reference: "INV-00012-1", quantity: 2, unit_price: "67.56", gst_code: "P2", claim_type: "", cancellation_reason: null },
    { registration_number: "4050012345", ndis_number: "430000001", delivered_from: "2039-02-08", delivered_to: "2039-02-08",
      support_number: "01_011_0107_1_1", claim_reference: "INV-00012-2", quantity: 1.5, unit_price: 67.56, gst_code: "P2", claim_type: "CANC", cancellation_reason: "CANC_NSDH" },
  ]);
  const rows = csv.trimEnd().split("\r\n").map((r) => r.split(","));
  assert.equal(rows[0].length, 16);
  assert.deepEqual(rows[0], [...NDIS_CLAIM_HEADERS]);
  assert.deepEqual(rows[1], ["4050012345", "430000001", "2039-02-07", "2039-02-07", "01_011_0107_1_1", "INV-00012-1", "2.00", "", "67.56", "P2", "", "", "", "", "", ""]);
  assert.deepEqual(rows[2].slice(13, 15), ["CANC", "CANC_NSDH"]);
  assert.ok(csv.endsWith("\r\n"));
});
