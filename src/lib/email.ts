/**
 * Outgoing email (server only). Sends through Resend's HTTP API when RESEND_API_KEY and EMAIL_FROM
 * are set; otherwise nothing is sent and queued emails wait until it is set up.
 */

export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY && !!process.env.EMAIL_FROM;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type OutgoingEmail = { to: string; subject: string; text: string; replyTo?: string | null };

/** Plain text body as simple HTML: paragraphs, with links left as text so nothing is hidden. */
export function textToHtml(text: string): string {
  const paras = text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 12px">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`);
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#111">${paras.join("")}</div>`;
}

export async function sendEmail(m: OutgoingEmail): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!emailConfigured()) return { ok: false, error: "Email is not set up" };
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [m.to],
        subject: m.subject.slice(0, 200),
        text: m.text,
        html: textToHtml(m.text),
        ...(m.replyTo ? { reply_to: m.replyTo } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { ok: true };
    const body = await res.text().catch(() => "");
    return { ok: false, error: `${res.status} ${body}`.slice(0, 500) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
