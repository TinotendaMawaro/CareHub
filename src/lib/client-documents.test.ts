import { test } from "node:test";
import assert from "node:assert/strict";
import { fileProblem, filterDocs, guessType, missingTypes, sortDocs, titleFrom, unsignedBy, type ClientDoc, type ClientDocType, type DocSignature } from "./client-documents";

const type = (id: string, name: string, o: Partial<ClientDocType> = {}) => ({ id, name, mandatory: false, ...o }) as ClientDocType;
const doc = (id: string, o: Partial<ClientDoc> = {}) =>
  ({ id, title: id, category: "Other", file_name: `${id}.pdf`, type_id: null, archived: false, status: "approved", expiry_date: null, version: 1, requires_signature: false, visible_to_staff: true, updated_at: "2026-01-01", ...o }) as ClientDoc;
const ids = (l: { id: string }[]) => l.map((d) => d.id);
const today = "2026-12-29";

test("guesses the type from the file name, preferring the most specific", () => {
  const types = [type("1", "Plan"), type("2", "Care Plan"), type("3", "NDIS Plan"), type("4", "Other")];
  assert.equal(guessType("Cara_care-plan 2026.pdf", types)?.id, "2");
  assert.equal(guessType("NDIS plan.PDF", types)?.id, "3");
  assert.equal(guessType("planned holiday.pdf", types), undefined);
  assert.equal(guessType("scan001.jpg", types), undefined);
});

test("titles and file checks", () => {
  assert.equal(titleFrom("cara_care-plan  2026.v2.pdf"), "cara care plan 2026.v2");
  assert.equal(fileProblem({ name: "a.PDF", size: 10 }), null);
  assert.ok(fileProblem({ name: "a.exe", size: 10 }));
  assert.ok(fileProblem({ name: "pdf", size: 10 }));
  assert.ok(fileProblem({ name: "a.pdf", size: 0 }));
  assert.ok(fileProblem({ name: "a.pdf", size: 21 * 1024 * 1024 }));
});

test("required types are missing until a current document is filed", () => {
  const types = [type("1", "Care Plan", { mandatory: true }), type("2", "NDIS Plan")];
  assert.deepEqual(ids(missingTypes(types, [])), ["1"]);
  assert.deepEqual(ids(missingTypes(types, [doc("a", { type_id: "1", archived: true })])), ["1"]);
  assert.deepEqual(missingTypes(types, [doc("a", { type_id: "1" })]), []);
});

test("filters by words, expiry range and tile", () => {
  const docs = [doc("never"), doc("soon", { expiry_date: "2027-01-10", category: "Care Plan" }), doc("old", { expiry_date: "2026-12-28" })];
  const run = (o: object) => ids(filterDocs(docs, { q: "", from: "", to: "", tile: null, ...o }, today, (d) => d.id === "never"));
  assert.deepEqual(run({}), ["never", "soon", "old"]);
  assert.deepEqual(run({ q: "care" }), ["soon"]);
  assert.deepEqual(run({ from: "2026-12-28" }), ["soon", "old"]);
  assert.deepEqual(run({ to: "2026-12-31" }), ["old"]);
  assert.deepEqual(run({ tile: "expired" }), ["old"]);
  assert.deepEqual(run({ tile: "expiring" }), ["soon"]);
  assert.deepEqual(run({ tile: "unsigned" }), ["never"]);
});

test("documents that never expire sort after every date", () => {
  const docs = [doc("never"), doc("b", { expiry_date: "2027-01-10" }), doc("a", { expiry_date: "2026-01-10" })];
  assert.deepEqual(ids(sortDocs(docs, "expiry", true)), ["a", "b", "never"]);
  assert.deepEqual(ids(sortDocs(docs, "expiry", false)), ["never", "b", "a"]);
});

test("a new version needs signing again", () => {
  const signers = [{ caregiver_id: "w1", name: "W", next_shift_at: null }, { caregiver_id: "w2", name: "X", next_shift_at: null }];
  const sig = [{ document_id: "d", version: 1, caregiver_id: "w1" }] as DocSignature[];
  assert.deepEqual(unsignedBy(doc("d", { requires_signature: true }), signers, sig).map((s) => s.caregiver_id), ["w2"]);
  assert.equal(unsignedBy(doc("d", { requires_signature: true, version: 2 }), signers, sig).length, 2);
  assert.equal(unsignedBy(doc("d"), signers, sig).length, 0);
});
