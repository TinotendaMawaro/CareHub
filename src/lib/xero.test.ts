import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInvoices, chunk, open, pickTenant, seal, statusFromXero, taxTypeCode, xeroDate } from "./xero";

test("tokens are sealed with AES-GCM and can't be read or altered without the key", () => {
  process.env.XERO_TOKEN_KEY = "test-key-that-is-long-enough-123456";
  const s = seal("secret-refresh-token");
  assert.notEqual(s.includes("secret"), true);
  assert.equal(open(s), "secret-refresh-token");
  const parts = s.split(".");
  parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("A") ? "BB" : "AA");
  assert.throws(() => open(parts.join(".")));
  process.env.XERO_TOKEN_KEY = "a-different-key-entirely-987654321";
  assert.throws(() => open(s));
});

test("Xero dates, statuses and tax codes", () => {
  assert.equal(xeroDate("/Date(1767225600000+0000)/"), "2026-01-01T00:00:00.000Z");
  assert.equal(xeroDate(null), null);
  assert.equal(statusFromXero("PAID"), "paid");
  assert.equal(statusFromXero("VOIDED"), "void");
  assert.equal(statusFromXero("AUTHORISED"), null);
  assert.equal(taxTypeCode("GST Free Income"), "EXEMPTOUTPUT");
  assert.equal(taxTypeCode("OUTPUT"), "OUTPUT");
  assert.equal(taxTypeCode("Something custom"), undefined);
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

test("one Xero invoice per CareHub invoice, approved, lines in order", () => {
  const base = { invoice_id: "i1", contact_name: "Cara Client", email_address: "c@x.test", invoice_number: "INV-00001", reference: "430000001",
    invoice_date: "2039-02-10", due_date: "2039-02-24", account_code: "200", tax_type: "GST Free Income", currency: "AUD" };
  const out = buildInvoices([
    { ...base, inventory_item_code: "01_011_0107_1_1", description: "07 Feb 09:00-11:00 Weekday", quantity: "2.00", unit_amount: "67.56" },
    { ...base, inventory_item_code: null, description: "Travel", quantity: 1, unit_amount: 10 },
    { ...base, invoice_id: "i2", invoice_number: "INV-00002", email_address: null, reference: null, inventory_item_code: null, description: "x", quantity: 1, unit_amount: 1 },
  ]);
  assert.equal(out.length, 2);
  const a = out[0].invoice;
  assert.deepEqual([a.Type, a.Status, a.LineAmountTypes, "Name" in a.Contact && a.Contact.Name, a.Date, a.CurrencyCode], ["ACCREC", "AUTHORISED", "Exclusive", "Cara Client", "2039-02-10", "AUD"]);
  assert.deepEqual(a.LineItems[0], { Description: "07 Feb 09:00-11:00 Weekday (01_011_0107_1_1)", Quantity: 2, UnitAmount: 67.56, AccountCode: "200", TaxType: "EXEMPTOUTPUT" });
  assert.equal("EmailAddress" in out[1].invoice.Contact, false);
  assert.equal(out[1].invoice.Reference, undefined);
});

test("a linked Xero contact is sent by id, not by name", () => {
  const [x] = buildInvoices([{ invoice_id: "i", contact_name: "Cara", email_address: "c@x", invoice_number: "INV-9", reference: null, invoice_date: "2039-01-01",
    due_date: "2039-01-15", inventory_item_code: null, description: "d", quantity: 1, unit_amount: 1, account_code: null, tax_type: null, currency: null,
    xero_contact_id: "33333333-3333-3333-3333-333333333333" }]);
  assert.deepEqual(x.invoice.Contact, { ContactID: "33333333-3333-3333-3333-333333333333" });
});

test("the organisation just authorised is picked, not a practice or an older one", () => {
  const t = pickTenant([
    { tenantId: "a", tenantName: "Old", tenantType: "ORGANISATION", updatedDateUtc: "2026-01-01T00:00:00" },
    { tenantId: "p", tenantName: "Practice", tenantType: "PRACTICEMANAGER", updatedDateUtc: "2026-12-01T00:00:00" },
    { tenantId: "b", tenantName: "New", tenantType: "ORGANISATION", updatedDateUtc: "2026-12-04T00:00:00" },
  ]);
  assert.equal(t?.tenantId, "b");
  assert.equal(pickTenant([]), null);
});
