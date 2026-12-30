import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

// Every network call is answered here, so nothing leaves the computer.
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "anon";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
Object.assign(process.env, { RESEND_API_KEY: "r", EMAIL_FROM: "Care <care@example.test>", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM: "+61400000000" });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const people = [
  { id: id(1), first_name: "Ana", email: "ana@example.test", phone: "0400 111 222", status: "active", archived_at: null },
  { id: id(2), first_name: "Ben", email: null, phone: "02 9000 0000", status: "active", archived_at: null },
  { id: id(3), first_name: "Cy", email: "cy@example.test", phone: "0400 111 333", status: "deceased", archived_at: null },
  { id: id(4), first_name: "Di", email: "di@example.test", phone: "0400 111 444", status: "active", archived_at: null },
];
let role = "admin", rows: any[] = [], provider: { url: string; body: string; key: string | null }[] = [], refuse = "", serviceWrites = true;
beforeEach(() => { role = "admin"; rows = []; provider = []; refuse = ""; serviceWrites = true; });

globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = String(input?.url ?? input), headers = new Headers(init.headers ?? input?.headers), json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  if (url.startsWith("http://db.test/auth/v1/user")) return json({ id: id(99), email: "office@example.test" });
  if (url.includes("/rest/v1/profiles")) return json({ role, active: true });
  if (url.includes("/rest/v1/clients")) return json(people.filter((p) => url.includes(p.id)));
  if (url.includes("/rest/v1/client_messages")) {
    if (headers.get("apikey") !== "service") serviceWrites = false;
    const b = JSON.parse(String(init.body));
    if (init.method === "POST") {
      if (rows.some((r) => r.batch_id === b.batch_id && r.client_id === b.client_id)) return json({ code: "23505", message: "duplicate" }, 409);
      rows.push({ id: `row-${rows.length}`, ...b });
      return json({ id: rows.at(-1).id }, 201);
    }
    Object.assign(rows.find((r) => url.includes(`eq.${r.id}`)), b);
    return new Response(null, { status: 204 });
  }
  if (url.startsWith("https://api.resend.com") || url.startsWith("https://api.twilio.com")) {
    const body = String(init.body);
    provider.push({ url, body, key: headers.get("idempotency-key") });
    return refuse && body.includes(refuse) ? json({ message: "Address is blocked" }, 422) : json({ id: `e${provider.length}`, sid: `s${provider.length}` });
  }
  throw new Error(`Unexpected request: ${url}`);
}) as typeof fetch;

async function send(body: object) {
  const { POST } = await import("../app/api/messages/send/route");
  const res = await POST(new Request("http://app.test/api/messages/send", { method: "POST", headers: { authorization: "Bearer x" }, body: JSON.stringify({ batchId: id(50), channel: "email", subject: "Hi {first name}", body: "Dear {first name}", ...body }) }) as any);
  return { status: res.status, json: await res.json() };
}

test("each client gets their own email; those who cannot be reached are named", async () => {
  const r = await send({ clientIds: [1, 2, 3, 4].map(id) });
  assert.equal(r.json.sent, 2);
  assert.deepEqual(r.json.failed.map((f: any) => [f.clientId, f.error]).sort(), [[id(2), "No email address"], [id(3), "Deceased"]]);
  const mails = provider.map((p) => JSON.parse(p.body)).sort((a, b) => a.to[0].localeCompare(b.to[0]));
  assert.deepEqual(mails.map((m) => [m.to, m.subject, m.text, m.reply_to]), [[["ana@example.test"], "Hi Ana", "Dear Ana", "office@example.test"], [["di@example.test"], "Hi Di", "Dear Di", "office@example.test"]]);
  assert.ok(rows.every((x) => x.status === "sent" && x.sent_by === id(99)) && serviceWrites);
});

test("sending the same message twice reaches nobody twice", async () => {
  await send({ clientIds: [id(1)] });
  const r = await send({ clientIds: [id(1)] });
  assert.deepEqual([r.json.sent, r.json.repeated, provider.length], [0, 1, 1]);
});

test("a refused message is recorded as not sent, and the others still go", async () => {
  refuse = "ana@example.test";
  const r = await send({ clientIds: [id(1), id(4)] });
  assert.deepEqual([r.json.sent, r.json.failed], [1, [{ clientId: id(1), error: "Address is blocked" }]]);
  assert.deepEqual(rows.map((x) => x.status).sort(), ["failed", "sent"]);
});

test("texting many is for administrators; workers can send nothing", async () => {
  const text = { channel: "sms", clientIds: [id(1), id(4)] };
  role = "manager";
  assert.equal((await send(text)).status, 403);
  assert.equal((await send({ ...text, clientIds: [id(1)] })).json.sent, 1);
  role = "caregiver";
  assert.equal((await send(text)).status, 401);
  assert.equal(provider.length, 1);
  assert.match(provider[0].body, /To=%2B61400111222/);
});

test("empty, oversized or unaddressed messages are refused before anything is sent", async () => {
  for (const bad of [{ body: " " }, { subject: "" }, { clientIds: [] }, { clientIds: ["x"] }, { channel: "sms", body: "a".repeat(481) }, { batchId: "1" }, { clientIds: Array.from({ length: 201 }, (_, i) => id(i)) }]) {
    assert.equal((await send({ clientIds: [id(1)], ...bad })).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(provider.length, 0);
});
