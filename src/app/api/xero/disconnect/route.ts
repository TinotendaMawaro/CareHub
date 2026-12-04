import { NextRequest, NextResponse } from "next/server";
import { getRequestContext, getSupabaseAdmin } from "@/lib/supabase/server";
import { open, revoke } from "@/lib/xero";

/** POST: an administrator disconnects Xero. The token is revoked at Xero and wiped here. Invoices keep their Xero links. */
export async function POST(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx || ctx.role !== "admin") return NextResponse.json({ error: "Only administrators can disconnect Xero." }, { status: 403 });
  const admin = getSupabaseAdmin();
  const { data } = await admin.from("xero_connection").select("refresh_token").eq("id", true).maybeSingle();
  if (data?.refresh_token) {
    try { await revoke(open(data.refresh_token)); } catch { /* the token may already be unusable; wipe it anyway */ }
  }
  const { error } = await admin.from("xero_connection").update({
    tenant_id: null, tenant_name: null, access_token: null, refresh_token: null, expires_at: null, last_error: null,
  }).eq("id", true);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
