import { NextRequest, NextResponse } from "next/server";
import { getRequestContext, getSupabaseAdmin } from "@/lib/supabase/server";
import { contactMatches, employeeMatches, importEmployees, payItems, previewTimesheets, sendTimesheets, syncLeave } from "@/lib/xero-payroll";

export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && UUID.test(x)) : []);

/** Actions that read from Xero are open to the office; anything that changes records here needs an admin. */
const ADMIN_ONLY = new Set(["import_employees"]);

/**
 * POST { action }:
 *   payitems | employees | contacts                 read from Xero for mapping and linking
 *   import_employees { ids }                         add Xero employees as staff (admin)
 *   preview { period } | send_timesheets { period, ids }
 *   leave                                            send approved leave now
 */
export async function POST(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx || !["admin", "manager", "office"].includes(ctx.role)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const action = String(body?.action ?? "");
  if (ADMIN_ONLY.has(action) && ctx.role !== "admin") return NextResponse.json({ error: "Only an admin can do that" }, { status: 403 });
  const admin = getSupabaseAdmin();
  const period = typeof body?.period === "string" && UUID.test(body.period) ? body.period : null;
  try {
    switch (action) {
      case "payitems": return NextResponse.json(await payItems(admin));
      case "employees": return NextResponse.json(await employeeMatches(admin));
      case "contacts": return NextResponse.json(await contactMatches(admin));
      case "import_employees": return NextResponse.json(await importEmployees(admin, ids(body?.ids)));
      case "preview":
        if (!period) return NextResponse.json({ error: "Choose a pay period" }, { status: 400 });
        return NextResponse.json(await previewTimesheets(admin, period));
      case "send_timesheets":
        if (!period) return NextResponse.json({ error: "Choose a pay period" }, { status: 400 });
        return NextResponse.json(await sendTimesheets(admin, period, ids(body?.ids)));
      case "leave": return NextResponse.json(await syncLeave(admin, { force: true }));
      default: return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
