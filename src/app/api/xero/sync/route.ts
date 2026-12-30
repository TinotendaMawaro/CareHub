import { NextRequest, NextResponse } from "next/server";
import { getRequestContext, getSupabaseAdmin } from "@/lib/supabase/server";
import { syncXero } from "@/lib/xero-sync";
import { syncLeave } from "@/lib/xero-payroll";

export const maxDuration = 60;

/** POST (office): send invoices to Xero (all waiting, or { ids }) and read back payments. */
export async function POST(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx || !["admin", "manager", "office"].includes(ctx.role)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const ids = Array.isArray(body?.ids) ? body.ids.filter((x: unknown) => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x)) : undefined;
  try {
    return NextResponse.json(await syncXero(getSupabaseAdmin(), ids?.length ? ids : undefined));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}

/** GET with the cron secret: the daily sync (invoices, then approved leave when that is on), which also keeps the Xero connection alive. */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const admin = getSupabaseAdmin();
  const { data } = await admin.from("xero_connection").select("tenant_id").eq("id", true).maybeSingle();
  if (!data?.tenant_id) return NextResponse.json({ skipped: "not connected" });
  try {
    const invoices = await syncXero(admin);
    // leave goes on its own: a payroll problem shouldn't hide the invoice result
    const leave = await syncLeave(admin).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
    return NextResponse.json({ ...invoices, leave });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
