import { NextRequest, NextResponse } from "next/server";
import { getRequestContext, getSupabaseAdmin } from "@/lib/supabase/server";
import { authorizeUrl, newState, redirectUri, xeroConfigured } from "@/lib/xero";

/**
 * POST: an administrator starts connecting Xero. Returns the Xero sign-in address; the browser goes
 * there, and Xero sends it back to /api/xero/callback with a one-time state we check.
 */
export async function POST(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx || ctx.role !== "admin") return NextResponse.json({ error: "Only administrators can connect Xero." }, { status: 403 });
  if (!xeroConfigured()) {
    return NextResponse.json({ error: "Xero isn't set up on the server yet. Add XERO_CLIENT_ID, XERO_CLIENT_SECRET and XERO_TOKEN_KEY in Vercel." }, { status: 503 });
  }
  const state = newState();
  const admin = getSupabaseAdmin();
  const { data: settings } = await admin.from("xero_settings").select("payroll_enabled").eq("id", true).maybeSingle();
  const { error } = await admin.from("xero_connection").upsert({
    id: true, pending_state: state, pending_by: ctx.user.id, pending_state_expires: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ url: authorizeUrl(state, redirectUri(request.nextUrl.origin), !!settings?.payroll_enabled) });
}
