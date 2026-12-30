/** Reads the payment results file downloaded from the NDIS portal, and explains rejected claims. */
export type ClaimStatus = "paid" | "rejected" | "pending" | "cancelled";
export type ClaimRow = {
  ndis_number: string; claim_number: string; support_item: string | null; claimed: number | null; paid: number | null; status: ClaimStatus; service_from: string | null; service_to: string | null;
  invoice_number: string | null; tax_code: string | null; reason_code: string | null; reason: string | null;
};

// Column names differ between downloads, so each field accepts several. Compared without spaces, case or punctuation.
const COLUMNS: Record<keyof ClaimRow, string[]> = {
  ndis_number: ["ndisnumber", "participantndisnumber", "participantnumber", "ndisno"],
  claim_number: ["paymentrequestnumber", "claimnumber", "paymentrequestid", "claimid", "claimreference", "paymentrequestreference"],
  support_item: ["supportitemnumber", "supportnumber", "supportitem", "itemnumber", "productcode", "productcategoryitem"],
  claimed: ["amountclaimed", "claimedamount", "totalpaymentrequested", "amountrequested", "claimamount", "submittedamount", "amount"],
  paid: ["paidtotalamount", "amountpaid", "paidamount", "totalpaid", "paid"],
  status: ["paymentrequeststatus", "claimstatus", "status"],
  service_from: ["supportsdeliveredfrom", "supportdeliveredfrom", "servicestartdate", "startdate", "servicedate", "datefrom"],
  service_to: ["supportsdeliveredto", "supportdeliveredto", "serviceenddate", "enddate", "dateto"],
  invoice_number: ["invoicenumber", "invoiceno"],
  tax_code: ["gstcode", "taxcode"],
  reason_code: ["reasoncode", "errorcode", "rejectioncode"],
  reason: ["errormessage", "rejectionreason", "reasonforrejection", "rejectreason", "reason", "reasondescription"],
};
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Splits CSV text into cells, keeping commas and line breaks that are inside quotes. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = "", quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) { if (c !== '"') cell += c; else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && cell === "") quoted = true;
    else if (c === "," || c === "\t") { rows.at(-1)!.push(cell.trim()); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && src[i + 1] === "\n") i++; rows.at(-1)!.push(cell.trim()); cell = ""; rows.push([]); }
    else cell += c;
  }
  rows.at(-1)!.push(cell.trim());
  return rows.filter((r) => r.some(Boolean));
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Australian dates (day first), ISO dates and "5 Mar 2026", as YYYY-MM-DD. Null when it is not a real date. */
export function claimDate(v: string): string | null {
  const s = v.trim();
  let y = 0, m = 0, d = 0, x: RegExpExecArray | null;
  if ((x = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s))) [y, m, d] = [+x[1], +x[2], +x[3]];
  else if ((x = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s))) [d, m, y] = [+x[1], +x[2], +x[3]];
  else if ((x = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{4})/.exec(s))) [d, m, y] = [+x[1], MONTHS.indexOf(x[2].toLowerCase()) + 1, +x[3]];
  const t = new Date(Date.UTC(y, m - 1, d));
  return y > 1900 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}
const amount = (v: string) => { const n = Number(v.replace(/[$,\s]/g, "")); return v.trim() === "" || Number.isNaN(n) ? null : n; };
function claimStatus(v: string): ClaimStatus | null {
  const s = v.toLowerCase();
  if (!s) return null;
  if (/reject|error|fail|declin|unsuccess/.test(s)) return "rejected";
  if (/cancel|withdraw|reverse/.test(s)) return "cancelled";
  if (/pending|process|submit|review|open|awaiting|received/.test(s)) return "pending";
  return /paid|success|complete|approved/.test(s) ? "paid" : null;
}

export type ClaimFile = { rows: ClaimRow[]; skipped: { line: number; why: string }[]; missing: string[] };
export function parseClaims(text: string): ClaimFile {
  const all = csvRows(text);
  const field = (h: string) => (Object.keys(COLUMNS) as (keyof ClaimRow)[]).find((k) => COLUMNS[k].includes(plain(h)));
  // Some downloads start with a title, so the heading row is the first that names both columns that matter.
  const at = all.findIndex((r) => { const f = r.map(field); return f.includes("ndis_number") && f.includes("status"); });
  if (at < 0) return { rows: [], skipped: [], missing: ["NDIS number", "status"] };
  const col: Partial<Record<keyof ClaimRow, number>> = {};
  // The earliest name in the list wins, so "Payment Request Number" beats "Claim Reference".
  for (const k of Object.keys(COLUMNS) as (keyof ClaimRow)[]) for (const name of COLUMNS[k]) { const i = all[at].findIndex((h) => plain(h) === name); if (i >= 0) { col[k] = i; break; } }
  if (col.claim_number === undefined) return { rows: [], skipped: [], missing: ["claim number"] };
  const out: ClaimFile = { rows: [], skipped: [], missing: [] };
  all.slice(at + 1).forEach((r, i) => {
    const get = (k: keyof ClaimRow) => (col[k] === undefined ? "" : r[col[k]!] ?? "");
    const line = at + i + 2, ndis = get("ndis_number").replace(/\D/g, ""), status = claimStatus(get("status"));
    if (!ndis) return void out.skipped.push({ line, why: "no NDIS number" });
    if (!get("claim_number")) return void out.skipped.push({ line, why: "no claim number" });
    if (!status) return void out.skipped.push({ line, why: `unknown status "${get("status")}"` });
    const from = claimDate(get("service_from"));
    out.rows.push({ ndis_number: ndis, claim_number: get("claim_number").slice(0, 80), support_item: get("support_item") || null, claimed: amount(get("claimed")), paid: amount(get("paid")), status, service_from: from, service_to: claimDate(get("service_to")) ?? from,
      invoice_number: get("invoice_number") || null, tax_code: get("tax_code") || null, reason_code: get("reason_code") || null, reason: get("reason") || null });
  });
  return out;
}

const NEXT: [RegExp, string][] = [
  [/duplicate|already (been )?(claimed|paid)/i, "This support may have been claimed before. Look for another claim with the same date and item."],
  [/insufficient|exceed.*(budget|fund|balance)|no (available )?(funds|budget)|not enough/i, "The plan may not have enough left in that budget. Check the balance with the participant or their coordinator."],
  [/service booking/i, "Check that a service booking covers this item and these dates."],
  [/price|rate|unit.*(limit|cap)|maximum/i, "The rate may be above the price limit for that date. Compare it with the current price guide."],
  [/provider|endors|relationship|registration/i, "Your organisation may not be recorded as a provider for this support. Check with the participant."],
  [/plan.*(date|period|end|expire|active|current)|outside.*plan|no.*plan/i, "The service date may fall outside the plan. Check the plan dates."],
  [/date|future/i, "Check that the service dates are right and not in the future."],
  [/participant|ndis number|not found|deceased/i, "Check that the NDIS number, surname and date of birth match the NDIA's records."],
  [/item|support (category|number|code)|invalid code/i, "Check that the support item was valid on the service date and is in the participant's plan."],
];
/** What to check next for a rejected claim. */
export const claimAdvice = (reason: string | null) => (reason && NEXT.find(([re]) => re.test(reason))?.[1]) || "Look up the reason in the NDIS portal, or ask the NDIA's provider line.";
