import { NextRequest, NextResponse } from "next/server";
import { hashToken } from "@/lib/family-links";
import { getSupabaseAdmin } from "@/lib/supabase/server";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const DEAD = "This link has been used or has expired. Ask your care provider for a new one.";

/** Uses a one-time link. { token } says who it is for; { token, password } sets their password, creating the login the first time. */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const token = String(body?.token ?? "");
  if (!/^[\w-]{43}$/.test(token)) return bad(DEAD, 410);
  const admin = getSupabaseAdmin(), hash = hashToken(token), now = new Date().toISOString();

  const { data: row } = await admin.from("family_tokens").select("contact_id, family_contacts(id,email,full_name,user_id,active)").eq("hash", hash).is("used_at", null).gt("expires_at", now).maybeSingle();
  const contact = row?.family_contacts as unknown as { id: string; email: string; full_name: string; user_id: string | null; active: boolean } | null;
  if (!contact?.active) return bad(DEAD, 410);
  if (body?.password === undefined) return NextResponse.json({ email: contact.email, name: contact.full_name, returning: !!contact.user_id });

  const password = String(body.password);
  if (password.length < 8 || password.length > 72) return bad("Use between 8 and 72 characters");
  // Claimed before anything else, so two presses cannot both use it. Given back if the rest fails.
  const { data: claimed } = await admin.from("family_tokens").update({ used_at: now }).eq("hash", hash).is("used_at", null).select("hash");
  if (!claimed?.length) return bad(DEAD, 410);
  const release = async (message: string, status = 500) => { await admin.from("family_tokens").update({ used_at: null }).eq("hash", hash); return bad(message, status); };

  if (contact.user_id) {
    const { error } = await admin.auth.admin.updateUserById(contact.user_id, { password });
    return error ? release(error.message, 400) : NextResponse.json({ email: contact.email });
  }
  const { data: made, error } = await admin.auth.admin.createUser({ email: contact.email, password, email_confirm: true, user_metadata: { full_name: contact.full_name } });
  if (error || !made.user) return release(/already|registered|exists/i.test(error?.message ?? "") ? "This email already has a CareHub login. Ask your care provider to invite a different email." : error?.message ?? "Could not create the login", 400);
  const { data: linked, error: e } = await admin.from("family_contacts").update({ user_id: made.user.id }).eq("id", contact.id).is("user_id", null).select("id");
  if (e || !linked?.length) { await admin.auth.admin.deleteUser(made.user.id); return release("Could not finish setting up. Try again."); }
  return NextResponse.json({ email: contact.email });
}
