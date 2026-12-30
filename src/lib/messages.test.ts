import assert from "node:assert/strict";
import { test } from "node:test";
import { cannotReceive, mobileNumber, personalise, smsParts } from "./messages";

test("texts are counted the way phone companies charge", () => {
  assert.deepEqual(smsParts(""), { length: 0, parts: 0, unicode: false });
  assert.equal(smsParts("a".repeat(160)).parts, 1);
  assert.equal(smsParts("a".repeat(161)).parts, 2);
  assert.equal(smsParts("€".repeat(80)).parts, 1);
  assert.equal(smsParts("€".repeat(81)).parts, 2);
  assert.deepEqual([smsParts("Hi 😀").unicode, smsParts("é".repeat(70) + "’").parts], [true, 2]);
});

test("Australian mobiles become international; landlines cannot be texted", () => {
  for (const p of ["0400 111 222", "+61 400 111 222", "61400111222", "(04) 0011-1222"]) assert.equal(mobileNumber(p), "+61400111222", p);
  assert.equal(mobileNumber("+64211234567"), "+64211234567");
  for (const p of ["02 9000 0000", "+61290000000", "0400 111", "", null]) assert.equal(mobileNumber(p), null, String(p));
});

test("names are filled in, and people who should not be messaged are left out", () => {
  assert.equal(personalise("Hi {first name}, {First_Name}", "Ana"), "Hi Ana, Ana");
  assert.equal(cannotReceive({ email: "a@b.co" }, "email"), null);
  assert.equal(cannotReceive({ email: "a@b.co", status: "deceased" }, "email"), "Deceased");
  assert.equal(cannotReceive({ email: "a@b.co, c@d.co" }, "email"), "No email address");
  assert.equal(cannotReceive({ phone: "0290000000" }, "sms"), "Not a mobile number");
});
