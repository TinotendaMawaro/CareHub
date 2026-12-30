import { NextRequest, NextResponse } from "next/server";
import { emailConfigured, sendEmail } from "@/lib/email";
import { getRequestContext, getSupabaseAdmin } from "@/lib/supabase/server";

/**
 * Sends queued notice emails (the database queues them when a notification of a kind the
 * organisation chose is created).
 *  - POST, by any signed-in user: the dashboard and the app call it after actions that notify people.
 *    It only sends what is already queued, so it is safe for anyone to trigger.
 *  - GET with the cron secret: the daily Vercel cron, as a backstop.
 *  - GET by the office: whether email is set up, and the queue for the last 7 days.
 */
export async function POST(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await flush(origin(request)));
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") === `Bearer ${secret}`) {
    return NextResponse.json(await flush(origin(request)));
  }
  const ctx = await getRequestContext(request);
  if (!ctx || !["admin", "manager", "office"].includes(ctx.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data } = await ctx.db.from("email_outbox").select("status, last_error, created_at").gte("created_at", since)
    .order("created_at", { ascending: false }).limit(1000);
  const counts: Record<string, number> = {};
  for (const r of data ?? []) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const lastError = (data ?? []).find((r) => r.status === "failed" || (r.status === "queued" && r.last_error))?.last_error ?? null;
  return NextResponse.json({ configured: emailConfigured(), counts, lastError });
}

function origin(request: NextRequest) {
  return (process.env.APP_URL || request.nextUrl.origin).replace(/\/$/, "");
}

type Queued = { id: string; user_id: string | null; to_email: string; category: string; subject: string; body: string };

async function flush(base: string) {
  if (!emailConfigured()) return { configured: false, sent: 0, failed: 0 };
  const admin = getSupabaseAdmin();
  const { data: batch, error } = await admin.rpc("claim_emails", { p_limit: 25 });
  if (error) return { configured: true, sent: 0, failed: 0, error: error.message };
  const rows = (batch ?? []) as Queued[];
  if (rows.length === 0) return { configured: true, sent: 0, failed: 0 };

  const ids = [...new Set(rows.map((r) => r.user_id).filter(Boolean))] as string[];
  const [{ data: people }, { data: org }] = await Promise.all([
    admin.from("profiles").select("id, first_name, role").in("id", ids),
    admin.from("organisation").select("name, email").limit(1).maybeSingle(),
  ]);
  const who = new Map((people ?? []).map((p) => [p.id, p]));
  const orgName = org?.name || "CareHub";

  let sent = 0;
  let failed = 0;
  for (const r of rows) {
    const p = r.user_id ? who.get(r.user_id) : undefined;
    const office = p && ["admin", "manager", "office"].includes(p.role);
    const where = office
      ? `Open it in CareHub: ${base}${r.category === "requests" ? "/dashboard/shift-requests" : "/dashboard/scheduling"}`
      : "Open the CareHub app to see the details.";
    const text = [
      p?.first_name ? `Hi ${p.first_name},` : "Hello,",
      r.body,
      where,
      `${orgName}\nYou get these emails because ${orgName} turned them on. Ask the office if you'd rather not.`,
    ].join("\n\n");
    const res = await sendEmail({ to: r.to_email, subject: `${r.subject} - ${orgName}`, text, replyTo: org?.email });
    await admin.rpc("finish_email", { p_id: r.id, p_ok: res.ok, p_error: res.ok ? null : res.error });
    if (res.ok) sent++;
    else failed++;
  }
  return { configured: true, sent, failed };
}
