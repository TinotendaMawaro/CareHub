/**
 * Sends approved invoices to Xero and brings back what happened to them there (paid, voided).
 * Server-only: runs with the service role after the route has checked who is asking.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  XERO_API, buildInvoices, chunk, open, refreshTokens, seal, statusFromXero, xeroConfigured, xeroDate, type ExportRow,
} from "@/lib/xero";

type Conn = { tenant_id: string; access_token: string; refresh_token: string; expires_at: string };

export type SyncResult = { sent: number; linked: number; paid: number; voided: number; errors: { invoice: string; message: string }[] };

export async function access(admin: SupabaseClient): Promise<{ token: string; tenant: string }> {
  if (!xeroConfigured()) throw new Error("Xero isn't set up on the server yet (XERO_CLIENT_ID, XERO_CLIENT_SECRET, XERO_TOKEN_KEY).");
  const { data, error } = await admin.from("xero_connection").select("tenant_id, access_token, refresh_token, expires_at").eq("id", true).maybeSingle();
  if (error) throw new Error(error.message);
  const c = data as Conn | null;
  if (!c?.tenant_id || !c.refresh_token) throw new Error("Xero isn't connected. Connect it in Settings, Invoicing.");
  if (c.access_token && new Date(c.expires_at).getTime() > Date.now() + 120_000) return { token: open(c.access_token), tenant: c.tenant_id };
  const t = await refreshTokens(open(c.refresh_token));
  // Xero rotates the refresh token on every use: keep the new one or the connection is lost.
  const { error: e2 } = await admin.from("xero_connection").update({
    access_token: seal(t.access_token), refresh_token: seal(t.refresh_token),
    expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
  }).eq("id", true);
  if (e2) throw new Error(e2.message);
  return { token: t.access_token, tenant: c.tenant_id };
}

async function xero(a: { token: string; tenant: string }, path: string, init: RequestInit = {}) {
  const res = await fetch(`${XERO_API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${a.token}`, "xero-tenant-id": a.tenant, Accept: "application/json", "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (res.status === 429) throw new Error("Xero asked us to slow down. Try again in a minute.");
  const json = await res.json().catch(() => ({}));
  // 400 on a batch still carries per-invoice results (summarizeErrors=false)
  if (!res.ok && !(res.status === 400 && Array.isArray(json?.Invoices))) {
    throw new Error(json?.Detail ?? json?.Message ?? json?.Title ?? `Xero returned ${res.status}`);
  }
  return json;
}

/**
 * ids: send just these invoices (approved, sent or paid). Without ids: every approved or sent
 * invoice not yet in Xero. Payments and voids are then read back for everything awaiting payment.
 */
export async function syncXero(admin: SupabaseClient, ids?: string[]): Promise<SyncResult> {
  const out: SyncResult = { sent: 0, linked: 0, paid: 0, voided: 0, errors: [] };
  try {
    const a = await access(admin);

    // 1. Send
    let pending = admin.from("invoices").select("id").is("xero_invoice_id", null);
    pending = ids?.length ? pending.in("id", ids).in("status", ["approved", "sent", "paid"]) : pending.in("status", ["approved", "sent"]);
    const { data: todo, error: e1 } = await pending.limit(500);
    if (e1) throw new Error(e1.message);
    const todoIds = (todo ?? []).map((r) => r.id as string);
    const record: { id: string; xero_invoice_id?: string; status?: string; paid_at?: string | null }[] = [];

    if (todoIds.length) {
      const { data: rows, error: e2 } = await admin.from("xero_invoice_export").select("*").in("invoice_id", todoIds);
      if (e2) throw new Error(e2.message);
      const built = buildInvoices((rows ?? []) as ExportRow[]);
      for (const group of chunk(built, 25)) {
        // Already in Xero under the same number (sent by hand, or a sync that timed out)? Link it instead of duplicating.
        const nums = group.map((g) => g.invoice.InvoiceNumber);
        const found = await xero(a, `/Invoices?InvoiceNumbers=${nums.map(encodeURIComponent).join(",")}&summaryOnly=true`);
        const existing = new Map<string, string>();
        for (const x of found?.Invoices ?? []) if (x.Type === "ACCREC" && x.Status !== "DELETED" && x.Status !== "VOIDED") existing.set(x.InvoiceNumber, x.InvoiceID);
        for (const g of group) {
          const xid = existing.get(g.invoice.InvoiceNumber);
          if (xid) { record.push({ id: g.id, xero_invoice_id: xid }); out.linked++; }
        }
        const fresh = group.filter((g) => !existing.has(g.invoice.InvoiceNumber));
        if (!fresh.length) continue;
        const res = await xero(a, "/Invoices?summarizeErrors=false", { method: "POST", body: JSON.stringify({ Invoices: fresh.map((g) => g.invoice) }) });
        for (const x of res?.Invoices ?? []) {
          const g = fresh.find((f) => f.invoice.InvoiceNumber === x.InvoiceNumber);
          if (!g) continue;
          const errs = (x.ValidationErrors ?? []).map((v: { Message: string }) => v.Message);
          if (x.HasErrors || errs.length || !x.InvoiceID || x.InvoiceID === "00000000-0000-0000-0000-000000000000") {
            out.errors.push({ invoice: g.invoice.InvoiceNumber, message: errs.join("; ") || "Xero refused this invoice" });
          } else {
            record.push({ id: g.id, xero_invoice_id: x.InvoiceID });
            out.sent++;
          }
        }
      }
    }

    // 2. Read back payments and voids
    const { data: waiting, error: e3 } = await admin.from("invoices").select("id, xero_invoice_id")
      .not("xero_invoice_id", "is", null).in("status", ["approved", "sent"]).limit(1000);
    if (e3) throw new Error(e3.message);
    const byXero = new Map((waiting ?? []).map((r) => [r.xero_invoice_id as string, r.id as string]));
    for (const x of record) if (x.xero_invoice_id) byXero.set(x.xero_invoice_id, x.id);
    for (const group of chunk([...byXero.keys()], 40)) {
      const res = await xero(a, `/Invoices?IDs=${group.join(",")}&summaryOnly=true`);
      for (const x of res?.Invoices ?? []) {
        const st = statusFromXero(x.Status);
        const id = byXero.get(x.InvoiceID);
        if (!st || !id) continue;
        const r = record.find((y) => y.id === id) ?? (record.push({ id }), record[record.length - 1]);
        r.status = st;
        if (st === "paid") { r.paid_at = xeroDate(x.FullyPaidOnDate) ?? null; out.paid++; } else out.voided++;
      }
    }

    if (record.length) {
      const { error: e4 } = await admin.rpc("xero_record", { p_rows: record });
      if (e4) throw new Error(e4.message);
    }
    await admin.from("xero_connection").update({
      last_sync_at: new Date().toISOString(),
      last_error: out.errors.length ? `${out.errors.length} invoice(s) not accepted: ${out.errors[0].invoice}: ${out.errors[0].message}` : null,
    }).eq("id", true);
    return out;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await admin.from("xero_connection").update({ last_error: message }).eq("id", true);
    throw e;
  }
}
