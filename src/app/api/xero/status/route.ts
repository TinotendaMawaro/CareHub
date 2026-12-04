import { NextRequest, NextResponse } from "next/server";
import { getRequestContext } from "@/lib/supabase/server";
import { xeroConfigured } from "@/lib/xero";

/** GET (office): whether the server has Xero keys, and the connection status. */
export async function GET(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx || !["admin", "manager", "office"].includes(ctx.role)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data, error } = await ctx.db.rpc("xero_status");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ configured: xeroConfigured(), ...(data as object) });
}
