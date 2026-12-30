import { NextRequest, NextResponse } from "next/server";
import { getRequestContext, getSupabaseAdmin } from "@/lib/supabase/server";
import { hasPayrollScopes, xeroConfigured } from "@/lib/xero";

/** GET (office): whether the server has Xero keys, and the connection status. */
export async function GET(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx || !["admin", "manager", "office"].includes(ctx.role)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await ctx.db.rpc("xero_status");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // whether the connection already allows payroll (a reconnect adds it after payroll is switched on)
  const { data: conn } = await getSupabaseAdmin().from("xero_connection").select("scopes").eq("id", true).maybeSingle();
  return NextResponse.json({ configured: xeroConfigured(), payroll_scopes: hasPayrollScopes(conn?.scopes), ...(data as object) });
}
