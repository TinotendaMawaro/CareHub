import assert from "node:assert/strict";
import { test } from "node:test";
import { emailReady, fromTwilio, sendSms, smsReady, twilioSignature } from "./message-providers";

test("a reply is accepted only with the phone company's own signature", () => {
  process.env.TWILIO_AUTH_TOKEN = "12345";
  // The worked example from Twilio's security documentation.
  const url = "https://mycompany.com/myapp.php?foo=1&bar=2";
  const params = { CallSid: "CA1234567890ABCDE", Caller: "+14158675309", Digits: "1234", From: "+14158675309", To: "+18005551212" };
  assert.equal(twilioSignature("12345", url, params), "RSOYDt4T1cUTdK1PDd93/VVr8B8=");
  assert.equal(fromTwilio(url, params, "RSOYDt4T1cUTdK1PDd93/VVr8B8="), true);
  assert.equal(fromTwilio(url, { ...params, From: "+1" }, "RSOYDt4T1cUTdK1PDd93/VVr8B8="), false);
  assert.equal(fromTwilio(url, params, null), false);
  delete process.env.TWILIO_AUTH_TOKEN;
  assert.equal(fromTwilio(url, params, twilioSignature("", url, params)), false);
});

test("nothing is sent until it is set up; provider errors are passed on", async () => {
  assert.deepEqual([emailReady(), smsReady()], [false, false]);
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM: "MG1" });
  const real = globalThis.fetch; let form = "";
  globalThis.fetch = (async (_u: string, i: RequestInit) => { form = String(i.body); return new Response(JSON.stringify({ message: "Number is not a mobile" }), { status: 400 }); }) as typeof fetch;
  await assert.rejects(sendSms({ to: "+61400111222", body: "Hi" }), /not a mobile/);
  assert.match(form, /MessagingServiceSid=MG1/);
  globalThis.fetch = real;
});
