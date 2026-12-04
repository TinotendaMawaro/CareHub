/**
 * Xero connection: OAuth 2.0 sign-in, encrypted token storage and the invoice payloads.
 * Server-only (uses secrets): never import this from a client component.
 *
 * Environment:
 *   XERO_CLIENT_ID, XERO_CLIENT_SECRET  from the app at developer.xero.com (Web app type)
 *   XERO_TOKEN_KEY                      any long random string; encrypts tokens at rest
 *   APP_URL                             the public address; the redirect URI is APP_URL/api/xero/callback
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Granular scopes: required for Xero apps created from 2 March 2026, accepted by older ones.
export const XERO_SCOPES = "openid profile email offline_access accounting.invoices accounting.contacts";
/** Added when payroll is switched on: staff and leave, timesheets, and pay items and calendars. */
export const XERO_PAYROLL_SCOPES = "payroll.employees payroll.timesheets payroll.settings";
export const hasPayrollScopes = (scopes: string | null | undefined) => XERO_PAYROLL_SCOPES.split(" ").every((s) => (scopes ?? "").split(" ").includes(s));
const AUTHORIZE = "https://login.xero.com/identity/connect/authorize";
const TOKEN = "https://identity.xero.com/connect/token";
const REVOKE = "https://identity.xero.com/connect/revocation";
const CONNECTIONS = "https://api.xero.com/connections";
export const XERO_API = "https://api.xero.com/api.xro/2.0";

export function xeroConfigured(): boolean {
  return !!(process.env.XERO_CLIENT_ID && process.env.XERO_CLIENT_SECRET && process.env.XERO_TOKEN_KEY);
}

export function redirectUri(origin: string): string {
  return `${(process.env.APP_URL || origin).replace(/\/$/, "")}/api/xero/callback`;
}

/* ---------------------------------------------------------------------------------------------- */
/* Token encryption (AES-256-GCM, key derived from XERO_TOKEN_KEY)                                 */

function key(): Buffer {
  const k = process.env.XERO_TOKEN_KEY;
  if (!k || k.length < 16) throw new Error("XERO_TOKEN_KEY is missing or too short (use 32+ random characters).");
  return createHash("sha256").update(k).digest();
}

export function seal(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1.${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${body.toString("base64url")}`;
}

export function open(sealed: string): string {
  const [v, iv, tag, body] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !body) throw new Error("Stored Xero token is unreadable. Connect Xero again.");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
}

/* ---------------------------------------------------------------------------------------------- */
/* OAuth                                                                                            */

export function newState(): string {
  return randomBytes(24).toString("base64url");
}

export function authorizeUrl(state: string, redirect: string, payroll = false): string {
  const p = new URLSearchParams({
    response_type: "code", client_id: process.env.XERO_CLIENT_ID ?? "", redirect_uri: redirect,
    scope: payroll ? `${XERO_SCOPES} ${XERO_PAYROLL_SCOPES}` : XERO_SCOPES, state,
  });
  return `${AUTHORIZE}?${p}`;
}

export type Tokens = { access_token: string; refresh_token: string; expires_in: number; scope?: string };

async function tokenCall(body: Record<string, string>): Promise<Tokens> {
  const basic = Buffer.from(`${process.env.XERO_CLIENT_ID}:${process.env.XERO_CLIENT_SECRET}`).toString("base64");
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Xero sign-in failed: ${json.error_description ?? json.error ?? res.status}`);
  return json as Tokens;
}

export const exchangeCode = (code: string, redirect: string) =>
  tokenCall({ grant_type: "authorization_code", code, redirect_uri: redirect });
export const refreshTokens = (refresh: string) => tokenCall({ grant_type: "refresh_token", refresh_token: refresh });

export async function revoke(refresh: string): Promise<void> {
  const basic = Buffer.from(`${process.env.XERO_CLIENT_ID}:${process.env.XERO_CLIENT_SECRET}`).toString("base64");
  await fetch(REVOKE, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: refresh }),
  }).catch(() => undefined);
}

export type XeroTenant = { tenantId: string; tenantName: string; tenantType: string; createdDateUtc?: string; updatedDateUtc?: string };

export async function connections(access: string): Promise<XeroTenant[]> {
  const res = await fetch(CONNECTIONS, { headers: { Authorization: `Bearer ${access}`, Accept: "application/json" } });
  if (!res.ok) throw new Error(`Could not read your Xero organisations (${res.status})`);
  return (await res.json()) as XeroTenant[];
}

/** The organisation just authorised: Xero lists every one this app can reach, newest last. */
export function pickTenant(list: XeroTenant[]): XeroTenant | null {
  const orgs = list.filter((t) => t.tenantType === "ORGANISATION");
  if (!orgs.length) return null;
  return [...orgs].sort((a, b) => (a.updatedDateUtc ?? a.createdDateUtc ?? "").localeCompare(b.updatedDateUtc ?? b.createdDateUtc ?? "")).at(-1)!;
}

/* ---------------------------------------------------------------------------------------------- */
/* Invoices                                                                                         */

/** Xero's JSON dates: "/Date(1767225600000+0000)/" -> ISO. Plain ISO dates pass through. */
export function xeroDate(v: string | null | undefined): string | null {
  if (!v) return null;
  const m = /\/Date\((-?\d+)([+-]\d{4})?\)\//.exec(v);
  if (m) return new Date(Number(m[1])).toISOString();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The CSV import uses tax rate names; the API wants codes. Codes pass through; unknown names fall back to the account default. */
export function taxTypeCode(v: string | null | undefined): string | undefined {
  if (!v) return undefined;
  const t = v.trim();
  if (/^[A-Z0-9_]+$/.test(t)) return t;
  const named: Record<string, string> = {
    "gst free income": "EXEMPTOUTPUT", "gst on income": "OUTPUT", "bas excluded": "BASEXCLUDED",
    "gst free exports": "EXEMPTEXPORT", "gst free": "EXEMPTOUTPUT",
  };
  return named[t.toLowerCase()];
}

/** A row of public.xero_invoice_export. */
export type ExportRow = {
  invoice_id: string; contact_name: string; email_address: string | null; invoice_number: string; reference: string | null;
  invoice_date: string; due_date: string; inventory_item_code: string | null; description: string; quantity: number | string;
  unit_amount: number | string; account_code: string | null; tax_type: string | null; currency: string | null;
  xero_contact_id?: string | null;
};

export type XeroInvoice = {
  Type: "ACCREC"; Contact: { ContactID: string } | { Name: string; EmailAddress?: string }; InvoiceNumber: string; Reference?: string;
  Date: string; DueDate: string; LineAmountTypes: "Exclusive"; Status: "AUTHORISED"; CurrencyCode?: string;
  LineItems: { Description: string; Quantity: number; UnitAmount: number; AccountCode?: string; TaxType?: string }[];
};

/** One Xero invoice per CareHub invoice, lines in order. */
export function buildInvoices(rows: ExportRow[]): { id: string; invoice: XeroInvoice }[] {
  const by = new Map<string, { id: string; invoice: XeroInvoice }>();
  for (const r of rows) {
    let e = by.get(r.invoice_id);
    if (!e) {
      e = {
        id: r.invoice_id,
        invoice: {
          Type: "ACCREC",
          // a linked contact is used as is; otherwise Xero finds the contact by name or creates it
          Contact: r.xero_contact_id ? { ContactID: r.xero_contact_id }
            : { Name: r.contact_name.slice(0, 255), ...(r.email_address ? { EmailAddress: r.email_address } : {}) },
          InvoiceNumber: r.invoice_number,
          ...(r.reference ? { Reference: r.reference.slice(0, 255) } : {}),
          Date: String(r.invoice_date).slice(0, 10),
          DueDate: String(r.due_date).slice(0, 10),
          LineAmountTypes: "Exclusive",
          Status: "AUTHORISED",
          ...(r.currency ? { CurrencyCode: r.currency } : {}),
          LineItems: [],
        },
      };
      by.set(r.invoice_id, e);
    }
    const tax = taxTypeCode(r.tax_type);
    e.invoice.LineItems.push({
      Description: (r.inventory_item_code ? `${r.description} (${r.inventory_item_code})` : r.description).slice(0, 4000),
      Quantity: Number(r.quantity),
      UnitAmount: Number(r.unit_amount),
      ...(r.account_code ? { AccountCode: r.account_code } : {}),
      ...(tax ? { TaxType: tax } : {}),
    });
  }
  return [...by.values()];
}

/** What a Xero invoice's status means here. */
export function statusFromXero(s: string | undefined): "paid" | "void" | null {
  if (s === "PAID") return "paid";
  if (s === "VOIDED" || s === "DELETED") return "void";
  return null;
}

export function chunk<T>(list: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}
