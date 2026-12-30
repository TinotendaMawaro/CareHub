import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { connections, exchangeCode, pickTenant, redirectUri, seal } from "@/lib/xero";

/** Xero sends the browser back here after sign-in. The state must match the one we issued (single use, 10 minutes). */
export async function GET(request: NextRequest) {
  const origin = (process.env.APP_URL || request.nextUrl.origin).replace(/\/$/, "");
  const back = (status: string, message?: string) => {
    const u = new URL(`${origin}/dashboard/settings`);
    u.searchParams.set("tab", "invoicing");
    u.searchParams.set("xero", status);
    if (message) u.searchParams.set("message", message.slice(0, 200));
    return NextResponse.redirect(u.toString(), { status: 303 });
  };
  const p = request.nextUrl.searchParams;
  if (p.get("error")) return back("error", p.get("error_description") ?? p.get("error") ?? "Xero sign-in was cancelled");
  const code = p.get("code"), state = p.get("state");
  if (!code || !state) return back("error", "Xero didn't send a sign-in code");

  const admin = getSupabaseAdmin();
  const { data: row } = await admin.from("xero_connection").select("pending_state, pending_state_expires, pending_by").eq("id", true).maybeSingle();
  if (!row?.pending_state || row.pending_state !== state || new Date(row.pending_state_expires).getTime() < Date.now()) {
    return back("error", "That Xero sign-in link has expired. Start again from Settings.");
  }
  // single use
  await admin.from("xero_connection").update({ pending_state: null, pending_state_expires: null }).eq("id", true);

  try {
    const t = await exchangeCode(code, redirectUri(request.nextUrl.origin));
    const tenant = pickTenant(await connections(t.access_token));
    if (!tenant) return back("error", "No Xero organisation was chosen");
    const { error } = await admin.from("xero_connection").update({
      tenant_id: tenant.tenantId, tenant_name: tenant.tenantName,
      access_token: seal(t.access_token), refresh_token: seal(t.refresh_token),
      expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
      connected_by: row.pending_by, connected_at: new Date().toISOString(), last_error: null, scopes: t.scope ?? null,
    }).eq("id", true);
    if (error) throw new Error(error.message);
    return back("connected");
  } catch (e) {
    return back("error", e instanceof Error ? e.message : String(e));
  }
}
