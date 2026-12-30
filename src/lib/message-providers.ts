import { createHmac, timingSafeEqual } from "crypto";

/**
 * Email goes through Resend and texts through Twilio, called directly over HTTPS. Server only.
 * Email: RESEND_API_KEY, EMAIL_FROM ("Name <care@your-domain>").
 * Texts: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM (a number, or a messaging service starting MG).
 */
const env = (k: string) => process.env[k]?.trim() || "";
export const emailReady = () => !!(env("RESEND_API_KEY") && env("EMAIL_FROM"));
export const smsReady = () => !!(env("TWILIO_ACCOUNT_SID") && env("TWILIO_AUTH_TOKEN") && env("TWILIO_FROM"));

export type Attachment = { filename: string; content: string };

async function post(url: string, init: RequestInit): Promise<any> {
  const res = await fetch(url, { ...init, method: "POST", signal: AbortSignal.timeout(20_000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message ? String(json.message).slice(0, 300) : `The provider answered with error ${res.status}.`);
  return json;
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export async function sendEmail(m: { id: string; to: string; replyTo?: string; subject: string; body: string; attachments: Attachment[] }): Promise<string> {
  const r = await post("https://api.resend.com/emails", {
    // The key makes a retried request send nothing twice.
    headers: { authorization: `Bearer ${env("RESEND_API_KEY")}`, "content-type": "application/json", "idempotency-key": m.id },
    body: JSON.stringify({
      from: env("EMAIL_FROM"), to: [m.to], reply_to: m.replyTo, subject: m.subject, text: m.body,
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;white-space:pre-wrap">${escape(m.body)}</div>`,
      attachments: m.attachments.length ? m.attachments : undefined,
    }),
  });
  return String(r.id ?? "");
}

export async function sendSms(m: { to: string; body: string }): Promise<string> {
  const from = env("TWILIO_FROM"), sid = env("TWILIO_ACCOUNT_SID");
  const r = await post(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    headers: { authorization: `Basic ${Buffer.from(`${sid}:${env("TWILIO_AUTH_TOKEN")}`).toString("base64")}` },
    body: new URLSearchParams({ To: m.to, Body: m.body, [from.startsWith("MG") ? "MessagingServiceSid" : "From"]: from }),
  });
  return String(r.sid ?? "");
}

/** Twilio signs the exact address it called plus every field, sorted by name. */
export function twilioSignature(token: string, url: string, params: Record<string, string>): string {
  return createHmac("sha1", token).update(url + Object.keys(params).sort().map((k) => k + params[k]).join("")).digest("base64");
}
export function fromTwilio(url: string, params: Record<string, string>, signature: string | null): boolean {
  const token = env("TWILIO_AUTH_TOKEN");
  if (!token || !signature) return false;
  const a = Buffer.from(twilioSignature(token, url, params)), b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
