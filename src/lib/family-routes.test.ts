import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, test } from "node:test";
import { NextRequest } from "next/server";

// Every network call is answered here, so nothing leaves the computer.
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "anon";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
delete process.env.RESEND_API_KEY; delete process.env.EMAIL_FROM;

const CONTACT = "00000000-0000-4000-8000-000000000001", hash = (t: string) => createHash("sha256").update(t).digest("hex");
type Token = { hash: string; contact_id: string; expires_at: string; used_at: string | null; created_at: string };
let role = "office", contact: any, tokens: Token[], users: any[], mails: any[], refuseUser = "";
const connectEmail = () => Object.assign(process.env, { RESEND_API_KEY: "r", EMAIL_FROM: "Care <care@example.test>" });
beforeEach(() => { role = "office"; tokens = []; users = []; mails = []; refuseUser = ""; delete process.env.RESEND_API_KEY; delete process.env.EMAIL_FROM; contact = { id: CONTACT, email: "fay@example.test", full_name: "Fay", user_id: null, active: true }; });

globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = new URL(String(input?.url ?? input)), headers = new Headers(init.headers ?? input?.headers), method = init.method ?? "GET", q = url.searchParams;
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  const body = init.body ? JSON.parse(String(init.body)) : null;
  const one = (rows: any[]) => ((headers.get("accept") ?? "").includes("pgrst.object") ? (rows[0] ? json(rows[0]) : json({ code: "PGRST116", details: "0 rows", message: "none" }, 406)) : json(rows));
  if (url.hostname === "api.resend.com") { mails.push(body); return json({ id: "e1" }); }
  if (url.pathname === "/auth/v1/user") return json({ id: "u-office", email: "office@example.test" });
  if (url.pathname === "/auth/v1/admin/users") { if (refuseUser) return json({ code: 422, msg: refuseUser }, 422); users.push(body); return json({ id: `u${users.length}`, email: body.email }); }
  if (url.pathname.startsWith("/auth/v1/admin/users/")) { users.push({ id: url.pathname.split("/").pop(), method, ...body }); return json({ id: "u" }); }
  if (url.pathname.endsWith("/profiles")) return one([{ role, active: true }]);
  if (url.pathname.endsWith("/organisation")) return one([{ name: "Test Care" }]);
  if (url.pathname.endsWith("/family_contacts")) {
    const hit = [contact].filter((c) => (!q.get("id") || q.get("id") === `eq.${c.id}`) && (!q.get("email") || q.get("email") === `eq.${c.email}`) && (!q.get("active") || c.active) && (!q.get("user_id") || !c.user_id));
    if (method === "PATCH") hit.forEach((c) => Object.assign(c, body));
    return one(hit);
  }
  if (url.pathname.endsWith("/family_tokens")) {
    assert.equal(headers.get("apikey"), "service", "only the server may touch the links");
    const hit = tokens.filter((t) => (!q.get("hash") || q.get("hash") === `eq.${t.hash}`) && (q.get("used_at") !== "is.null" || !t.used_at) && (!q.get("expires_at") || t.expires_at > q.get("expires_at")!.slice(3)) && (!q.get("created_at") || t.created_at > q.get("created_at")!.slice(3)));
    if (method === "POST") { tokens.push({ used_at: null, created_at: new Date().toISOString(), ...body }); return json(null, 201); }
    if (method === "DELETE") { tokens = tokens.filter((t) => !hit.includes(t)); return new Response(null, { status: 204 }); }
    if (method === "PATCH") hit.forEach((t) => Object.assign(t, body));
    return one(hit.map((t) => ({ ...t, family_contacts: contact })));
  }
  throw new Error(`Unexpected request: ${method} ${url}`);
}) as typeof fetch;

async function call(route: "invite" | "password" | "forgot", body: object) {
  const { POST } = await (route === "invite" ? import("../app/api/family/invite/route") : route === "password" ? import("../app/api/family/password/route") : import("../app/api/family/forgot/route"));
  const res = await POST(new NextRequest("http://app.test/api/family/x", { method: "POST", headers: { authorization: "Bearer x" }, body: JSON.stringify(body) }));
  return { status: res.status, json: await res.json() };
}
const invite = async () => (await call("invite", { contactId: CONTACT })).json.link.split("#")[1] as string;

test("only the office can invite, and only people who are switched on", async () => {
  role = "caregiver"; assert.equal((await call("invite", { contactId: CONTACT })).status, 401);
  role = "office"; contact.active = false; assert.equal((await call("invite", { contactId: CONTACT })).status, 400);
  assert.equal(tokens.length, 0);
});
test("without email the link comes back to copy, and only its hash is stored", async () => {
  const r = await call("invite", { contactId: CONTACT }), token = r.json.link.split("#")[1];
  assert.equal(r.json.emailed, false);
  assert.equal(r.json.link, `http://app.test/family/welcome#${token}`);
  assert.deepEqual(tokens.map((t) => t.hash), [hash(token)]);
});
test("a new link ends the earlier one", async () => {
  const first = await invite(), second = await invite();
  assert.equal((await call("password", { token: first })).status, 410);
  assert.equal((await call("password", { token: second })).json.email, "fay@example.test");
});
test("with email connected the link is emailed", async () => {
  connectEmail(); const r = await call("invite", { contactId: CONTACT });
  assert.equal(r.json.emailed, true); assert.deepEqual(mails[0].to, ["fay@example.test"]); assert.ok(mails[0].text.includes(r.json.link));
});
test("the first password creates the login, and the link works once", async () => {
  const token = await invite();
  assert.equal((await call("password", { token, password: "short" })).status, 400);
  assert.equal((await call("password", { token, password: "long enough" })).status, 200);
  assert.deepEqual([users[0].email, users[0].email_confirm, contact.user_id], ["fay@example.test", true, "u1"]);
  assert.equal((await call("password", { token, password: "someone else" })).status, 410);
  assert.equal(users.length, 1);
});
test("someone with a login changes their password; no second login is made", async () => {
  contact.user_id = CONTACT; const token = await invite();
  assert.equal((await call("password", { token, password: "long enough" })).status, 200);
  assert.deepEqual([users.length, users[0].id, users[0].password], [1, CONTACT, "long enough"]);
});
test("a refused login leaves the link usable", async () => {
  const token = await invite(); refuseUser = "User already registered";
  const r = await call("password", { token, password: "long enough" });
  assert.equal(r.status, 400); assert.match(r.json.error, /already has a CareHub login/);
  refuseUser = ""; assert.equal((await call("password", { token, password: "long enough" })).status, 200);
});
test("expired, unknown and switched-off links are refused", async () => {
  const token = await invite(); tokens[0].expires_at = "2020-01-01T00:00:00Z";
  assert.equal((await call("password", { token })).status, 410);
  assert.equal((await call("password", { token: "x" })).status, 410);
  const other = await invite(); contact.active = false;
  assert.equal((await call("password", { token: other, password: "long enough" })).status, 410);
});
test("forgot password never says whether the email is known, and sends one email in five minutes", async () => {
  connectEmail();
  const known = await call("forgot", { email: " FAY@example.test " }), unknown = await call("forgot", { email: "who@example.test" });
  assert.deepEqual(known, unknown); assert.equal(mails.length, 1);
  await call("forgot", { email: "fay@example.test" }); assert.equal(mails.length, 1);
});
