import { NextRequest, NextResponse } from "next/server";
import { getRequestContext } from "@/lib/supabase/server";
import { ndisClaimCsv, type ClaimLine } from "@/lib/ndis-claims";

/** GET (office): the bulk payment request file for a claim batch, exactly as it was created. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ batch: string }> }) {
  const ctx = await getRequestContext(request);
  if (!ctx || !["admin", "manager", "office"].includes(ctx.role)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { batch } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(batch)) return NextResponse.json({ error: "Invalid claim file" }, { status: 400 });
  const { data: b, error } = await ctx.db.from("ndis_claim_batches").select("filename").eq("id", batch).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!b) return NextResponse.json({ error: "Claim file not found" }, { status: 404 });
  const { data: lines, error: e2 } = await ctx.db.from("ndis_claim_lines").select("*").eq("batch_id", batch).order("claim_reference");
  if (e2) return NextResponse.json({ error: e2.message }, { status: 500 });
  return new NextResponse(ndisClaimCsv((lines ?? []) as ClaimLine[]), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      // the portal refuses a filename it has seen before or longer than 20 characters: keep ours
      "Content-Disposition": `attachment; filename="${b.filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
