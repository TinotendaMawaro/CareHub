import { NextRequest, NextResponse } from "next/server";
import { emailReady, sendEmail, sendSms, smsReady, type Attachment } from "@/lib/message-providers";
import { ATTACHMENTS_MAX_BYTES, RECIPIENTS_MAX, SMS_MAX, cannotReceive, mobileNumber, personalise, type Channel } from "@/lib/messages";
import { getRequestContext, getSupabaseAdmin } from "@/lib/supabase/server";

export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/**
 * Sends an email or text to one or more clients, each on their own, and keeps a record on the client.
 * Body: { batchId, channel, clientIds, subject?, body, attachments?: [{ name, path }] } (paths in the private documents storage)
 */
export async function POST(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx || !["admin", "manager", "office"].includes(ctx.role)) return bad("Unauthorized", 401);

  const input = await request.json().catch(() => null);
  if (!input) return bad("Invalid request body");
  const channel = input.channel as Channel;
  const ids = [...new Set((Array.isArray(input.clientIds) ? input.clientIds : []).filter((x: unknown) => typeof x === "string" && UUID.test(x)))] as string[];
  const body = String(input.body ?? "").trim();
  const subject = String(input.subject ?? "").trim().replace(/[\r\n]+/g, " ").slice(0, 200);
  const files = (Array.isArray(input.attachments) ? input.attachments : []).slice(0, 10).map((a: any) => ({ name: String(a?.name ?? "file").slice(0, 200), path: String(a?.path ?? "") })) as { name: string; path: string }[];

  if (channel !== "email" && channel !== "sms") return bad("Choose email or text");
  if (!UUID.test(String(input.batchId ?? ""))) return bad("Missing message id");
  if (!ids.length) return bad("Choose at least one client");
  if (ids.length > RECIPIENTS_MAX) return bad(`Send to at most ${RECIPIENTS_MAX} clients at a time`);
  if (!body) return bad("Write a message first");
  if (channel === "email" && !subject) return bad("Add a subject");
  if (body.length > (channel === "sms" ? SMS_MAX : 50_000)) return bad("That message is too long");
  if (channel === "sms" && ids.length > 1 && ctx.role !== "admin") return bad("Only an administrator can text several clients at once", 403);
  if (channel === "sms" ? !smsReady() : !emailReady()) return bad(channel === "sms" ? "Texts are not connected yet" : "Email is not connected yet", 503);

  // Read as the caller, so row level security decides what they may message or attach.
  const { data: clients, error } = await ctx.db.from("clients").select("id,first_name,email,phone,status,archived_at").in("id", ids);
  if (error) return bad(error.message, 500);

  const attachments: Attachment[] = [];
  if (channel === "email") {
    let size = 0;
    for (const f of files) {
      const { data, error: e } = await ctx.db.storage.from("documents").download(f.path);
      if (e || !data) return bad(`Could not read ${f.name}`);
      size += data.size;
      if (size > ATTACHMENTS_MAX_BYTES) return bad("Attachments can be 10 MB in total");
      attachments.push({ filename: f.name, content: Buffer.from(await data.arrayBuffer()).toString("base64") });
    }
  }

  const admin = getSupabaseAdmin();
  const failed: { clientId: string; error: string }[] = [];
  let sent = 0, repeated = 0;

  const deliver = async (c: NonNullable<typeof clients>[number]) => {
    const why = cannotReceive({ email: c.email, phone: c.phone, status: c.status, archivedAt: c.archived_at }, channel);
    if (why) { failed.push({ clientId: c.id, error: why }); return; }
    const to = channel === "sms" ? mobileNumber(c.phone)! : c.email!.trim();
    const text = personalise(body, c.first_name), title = personalise(subject, c.first_name);
    // Recorded first: if this row already exists the message has been sent, so a second press does nothing.
    const { data: row, error: e } = await admin.from("client_messages").insert({
      client_id: c.id, channel, direction: "out", address: to, subject: channel === "email" ? title : null, body: text,
      attachments: channel === "email" ? files : [], status: "sending", batch_id: input.batchId, sent_by: ctx.user.id,
    }).select("id").single();
    if (e?.code === "23505") { repeated++; return; }
    if (e || !row) { failed.push({ clientId: c.id, error: "Could not record the message, so it was not sent" }); return; }
    try {
      const providerId = channel === "sms" ? await sendSms({ to, body: text }) : await sendEmail({ id: row.id, to, replyTo: ctx.user.email, subject: title, body: text, attachments });
      sent++;
      await admin.from("client_messages").update({ status: "sent", provider_id: providerId || null }).eq("id", row.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not send";
      failed.push({ clientId: c.id, error: message });
      await admin.from("client_messages").update({ status: "failed", error: message }).eq("id", row.id);
    }
  };

  // A few at a time: quick for a full list without tripping the providers' limits.
  const queue = [...(clients ?? [])];
  await Promise.all(Array.from({ length: 2 }, async () => { for (let c = queue.shift(); c; c = queue.shift()) await deliver(c); }));
  return NextResponse.json({ sent, repeated, failed });
}
