/**
 * NDIS bulk payment request file (my NDIS provider portal > Payment requests > Bulk upload).
 * The portal reads the template's 16 columns in order; never drop one. Dates are YYYY-MM-DD.
 * Quantity is used (units, to 2 decimals) and Hours is left blank: a line may use one, not both.
 */
export const NDIS_CLAIM_HEADERS = [
  "RegistrationNumber", "NDISNumber", "SupportsDeliveredFrom", "SupportsDeliveredTo", "SupportNumber", "ClaimReference",
  "Quantity", "Hours", "UnitPrice", "GSTCode", "AuthorisedBy", "ParticipantApproved", "InKindFundingProgram",
  "ClaimType", "CancellationReason", "ABN of Support Provider",
] as const;

export type ClaimLine = {
  registration_number: string; ndis_number: string; delivered_from: string; delivered_to: string; support_number: string;
  claim_reference: string; quantity: number | string; unit_price: number | string; gst_code: string;
  claim_type: string | null; cancellation_reason: string | null;
};

const field = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const day = (v: string) => String(v).slice(0, 10);
const num = (v: number | string) => Number(v).toFixed(2);

export function ndisClaimCsv(lines: ClaimLine[]): string {
  const out = [NDIS_CLAIM_HEADERS.join(",")];
  for (const l of lines) {
    out.push([
      l.registration_number, l.ndis_number, day(l.delivered_from), day(l.delivered_to), l.support_number, l.claim_reference,
      num(l.quantity), "", num(l.unit_price), l.gst_code, "", "", "", l.claim_type ?? "", l.cancellation_reason ?? "", "",
    ].map(field).join(","));
  }
  return out.join("\r\n") + "\r\n";
}

export const CLAIM_TYPE_LABEL: Record<string, string> = {
  "": "Standard", CANC: "Cancellation", TRAN: "Provider travel", REPW: "Report writing", NF2F: "Non-face-to-face", THLT: "Telehealth", IRSS: "Irregular SIL",
};
