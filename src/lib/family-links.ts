import { createHash, randomBytes } from "crypto";
import { emailReady, sendEmail } from "./message-providers";
import { getSupabaseAdmin } from "./supabase/server";

/** Links a family member uses to choose a password. Server only. The database keeps the hash, never the link itself. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const INVITE_DAYS = 7;

/** Makes a one-time link, ending any earlier ones, and emails it when email is connected. */
export async function sendPasswordLink(contact: { id: string; email: string; full_name: string; user_id: string | null }, origin: string, replyTo?: string): Promise<{ link: string; emailed: boolean; error?: string }> {
  const admin = getSupabaseAdmin();
  const token = randomBytes(32).toString("base64url");
  await admin.from("family_tokens").delete().eq("contact_id", contact.id).is("used_at", null);
  const { error } = await admin.from("family_tokens").insert({ hash: hashToken(token), contact_id: contact.id, expires_at: new Date(Date.now() + INVITE_DAYS * 864e5).toISOString() });
  if (error) throw new Error(error.message);
  // After the # so it is never sent to a server or written to a log.
  const link = `${origin}/family/welcome#${token}`;
  if (!emailReady()) return { link, emailed: false };
  const { data: org } = await admin.from("organisation").select("name").maybeSingle();
  const name = org?.name ?? "Your care provider";
  try {
    await sendEmail({
      id: hashToken(token), to: contact.email, replyTo, attachments: [],
      subject: contact.user_id ? `Choose a new password for ${name}` : `${name} invited you to the family app`,
      body: contact.user_id
        ? `Hi ${contact.full_name},\n\nOpen this link to choose a new password:\n${link}\n\nIt works once, for ${INVITE_DAYS} days. If you did not ask for this, ignore this email.\n\n${name}`
        : `Hi ${contact.full_name},\n\n${name} has invited you to follow care visits, see who is coming and ask for changes.\n\nOpen this link to choose a password:\n${link}\n\nIt works once, for ${INVITE_DAYS} days. Then sign in to the CareHub app with this email address.\n\n${name}`,
    });
    return { link, emailed: true };
  } catch (e) {
    return { link, emailed: false, error: e instanceof Error ? e.message : "The email could not be sent" };
  }
}
