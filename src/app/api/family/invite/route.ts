import { NextRequest, NextResponse } from "next/server";
import { sendPasswordLink } from "@/lib/family-links";
import { getRequestContext } from "@/lib/supabase/server";

/** Office only. Sends (or returns to copy) the link a family member uses to choose a password. Body: { contactId } */
export async function POST(request: NextRequest) {
  const ctx = await getRequestContext(request);
  if (!ctx || !["admin", "manager", "office"].includes(ctx.role)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  // Read as the caller, so row level security applies.
  const { data: contact } = await ctx.db.from("family_contacts").select("id,email,full_name,user_id,active").eq("id", String(body?.contactId ?? "")).maybeSingle();
  if (!contact) return NextResponse.json({ error: "That person is no longer on the list" }, { status: 404 });
  if (!contact.active) return NextResponse.json({ error: "Turn their access back on first" }, { status: 400 });
  try {
    return NextResponse.json(await sendPasswordLink(contact, request.nextUrl.origin, ctx.user.email));
  } catch {
    return NextResponse.json({ error: "Could not make the link. Try again." }, { status: 500 });
  }
}
