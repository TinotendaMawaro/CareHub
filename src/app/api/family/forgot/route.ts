import { NextRequest, NextResponse } from "next/server";
import { sendPasswordLink } from "@/lib/family-links";
import { emailReady } from "@/lib/message-providers";
import { getSupabaseAdmin } from "@/lib/supabase/server";

/** Emails a new password link. Always gives the same answer, so nobody can find out who has a login. Body: { email } */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const email = String(body?.email ?? "").trim().toLowerCase();
  if (!emailReady()) return NextResponse.json({ email: false });
  const admin = getSupabaseAdmin();
  const { data: contact } = await admin.from("family_contacts").select("id,email,full_name,user_id").eq("email", email).eq("active", true).maybeSingle();
  if (contact) {
    const { data: recent } = await admin.from("family_tokens").select("hash").eq("contact_id", contact.id).gt("created_at", new Date(Date.now() - 5 * 60_000).toISOString()).limit(1);
    if (!recent?.length) await sendPasswordLink(contact, request.nextUrl.origin).catch(() => null);
  }
  return NextResponse.json({ email: true });
}
