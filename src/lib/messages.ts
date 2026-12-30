/** Rules shared by the message screens and the server that sends them. No imports, so both can use it. */

export type Channel = "email" | "sms";
export type ClientMessage = {
  id: string; client_id: string | null; channel: Channel; direction: "out" | "in"; address: string; subject: string | null; body: string;
  attachments: { name: string; path: string }[]; status: "sending" | "sent" | "failed" | "received"; error: string | null; sent_by: string | null; read_at: string | null; created_at: string;
};

export const SMS_MAX = 480;
export const RECIPIENTS_MAX = 200;
export const ATTACHMENTS_MAX_BYTES = 10 * 1024 * 1024;

/** Characters every phone network can send at the full 160 per text. The second set counts as two. */
const GSM = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;
const DOUBLE = /[\^{}\\[~\]|€]/g;

/** How many texts a message is charged as. Emoji and some punctuation shorten each text to 70 characters. */
export function smsParts(text: string): { length: number; parts: number; unicode: boolean } {
  const unicode = !GSM.test(text);
  const length = unicode ? text.length : text.length + (text.match(DOUBLE)?.length ?? 0);
  const [one, many] = unicode ? [70, 67] : [160, 153];
  return { length, parts: length === 0 ? 0 : length <= one ? 1 : Math.ceil(length / many), unicode };
}

/** "0400 111 222" -> "+61400111222". Null when it cannot receive a text. */
export function mobileNumber(phone: string | null | undefined): string | null {
  const s = (phone ?? "").replace(/[\s().-]/g, "");
  if (/^04\d{8}$/.test(s)) return `+61${s.slice(1)}`;
  if (/^(\+|00)?61\(?0?4\d{8}$/.test(s)) return `+614${s.slice(-8)}`;
  return /^\+(?!61)[1-9]\d{7,14}$/.test(s) ? s : null;
}

export const validEmail = (e: string | null | undefined) => /^[^@\s,;<>"]+@[^@\s,;<>"]+\.[^@\s,;<>"]+$/.test((e ?? "").trim());

/** Puts the client's first name wherever the message says {first name}. */
export const personalise = (text: string, firstName: string) => text.replace(/\{first[ _]?name\}/gi, firstName || "there");

type Contact = { phone?: string | null; email?: string | null; status?: string; archivedAt?: unknown };
/** Why a client cannot be sent this kind of message, or null when they can. */
export function cannotReceive(c: Contact, channel: Channel): string | null {
  if (c.archivedAt) return "Archived";
  if (c.status === "deceased") return "Deceased";
  if (channel === "sms") return mobileNumber(c.phone) ? null : c.phone ? "Not a mobile number" : "No phone number";
  return validEmail(c.email) ? null : "No email address";
}
