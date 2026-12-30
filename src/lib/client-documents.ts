import { DOC_ACCEPT, DOC_MAX_BYTES, daysUntil, expiryState } from "./documents";

export type Enforcement = "remind" | "warn" | "block";

export type ClientDocType = {
  id: string;
  name: string;
  description: string | null;
  mandatory: boolean;
  visible_to_staff: boolean;
  requires_signature: boolean;
  enforcement: Enforcement;
  attestation: string;
};

export type ClientDoc = {
  id: string;
  title: string;
  category: string;
  type_id: string | null;
  client_id: string;
  file_path: string;
  file_name: string;
  size_bytes: number | null;
  expiry_date: string | null;
  notes: string | null;
  visible_to_staff: boolean;
  requires_signature: boolean;
  status: string;
  version: number;
  archived: boolean;
  archived_at: string | null;
  file_uploaded_at: string;
  file_uploaded_by: string | null;
  updated_at: string;
  updated_by: string | null;
};

export type Signer = { caregiver_id: string; name: string; next_shift_at: string | null };
export type DocSignature = {
  id: string; document_id: string; version: number; caregiver_id: string | null; signer_name: string;
  attestation: string; strokes: string; width: number; height: number; signed_at: string;
};
export type DocVersion = {
  id: string; version: number; file_path: string; file_name: string; size_bytes: number | null;
  expiry_date: string | null; uploaded_at: string; uploaded_by: string | null; replaced_at: string;
};

export const ENFORCEMENT: { value: Enforcement; label: string; hint: string }[] = [
  { value: "remind", label: "Remind", hint: "Staff see it on their shift and in My documents. They can start work without signing." },
  { value: "warn", label: "Warn before starting", hint: "Staff are asked to sign when they start a shift, but can choose to carry on." },
  { value: "block", label: "Block clock-in", hint: "Staff cannot start a shift with this client until they have signed." },
];

export const DEFAULT_ATTESTATION = "I confirm I have read the version of this document shown above, and that I understand it and will follow it.";
export const MAX_FILES = 50;

export const missingTypes = (types: ClientDocType[], docs: ClientDoc[]) =>
  types.filter((t) => t.mandatory && !docs.some((d) => d.type_id === t.id && !d.archived && d.status !== "rejected"));

export type DocTile = "expiring" | "expired" | "unsigned";
export type SortKey = "title" | "category" | "visible" | "expiry" | "updated";

/** Workers who still have to sign the current version. */
export function unsignedBy(d: ClientDoc, signers: Signer[], signatures: DocSignature[]): Signer[] {
  if (!d.requires_signature) return [];
  const done = new Set(signatures.filter((s) => s.document_id === d.id && s.version === d.version).map((s) => s.caregiver_id));
  return signers.filter((s) => !done.has(s.caregiver_id));
}

export function filterDocs(docs: ClientDoc[], f: { q: string; from: string; to: string; tile: DocTile | null }, today: string, isUnsigned: (d: ClientDoc) => boolean): ClientDoc[] {
  const q = f.q.trim().toLowerCase();
  return docs.filter((d) => {
    if (q && ![d.title, d.category, d.file_name].some((v) => v.toLowerCase().includes(q))) return false;
    // A date range only makes sense for documents that expire.
    if ((f.from || f.to) && (!d.expiry_date || (f.from && d.expiry_date < f.from) || (f.to && d.expiry_date > f.to))) return false;
    if (f.tile === "unsigned") return isUnsigned(d);
    return !f.tile || expiryState(d.expiry_date, today) === f.tile;
  });
}

export function sortDocs(docs: ClientDoc[], key: SortKey, asc: boolean): ClientDoc[] {
  const value = (d: ClientDoc) =>
    key === "title" ? d.title.toLowerCase()
    : key === "category" ? d.category.toLowerCase()
    : key === "visible" ? (d.visible_to_staff ? "0" : "1")
    : key === "expiry" ? d.expiry_date ?? "9999-12-31" // "never" sorts as the latest date
    : d.updated_at;
  return [...docs].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    return (x < y ? -1 : x > y ? 1 : a.title.localeCompare(b.title)) * (asc ? 1 : -1);
  });
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);

/** Best guess at a file's type from its name: "Cara_care-plan 2026.pdf" is a Care Plan. Every word must appear. */
export function guessType(fileName: string, types: ClientDocType[]): ClientDocType | undefined {
  const have = new Set(words(fileName.replace(/\.[^.]+$/, "")));
  return types
    .map((t) => ({ t, w: words(t.name) }))
    .filter(({ w }) => w.length > 0 && w.every((x) => have.has(x)))
    .sort((a, b) => b.w.length - a.w.length)[0]?.t;
}

/** "cara_care-plan 2026.pdf" reads better as "cara care plan 2026". */
export const titleFrom = (fileName: string) => fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || fileName;

/** Why a file cannot be uploaded, or null when it is fine. Dropped files skip the browser's own type filter. */
export function fileProblem(file: { name: string; size: number }): string | null {
  const ext = /\.[^.]+$/.exec(file.name)?.[0].toLowerCase() ?? "";
  if (!DOC_ACCEPT.split(",").includes(ext)) return "Use a PDF, Word file or photo";
  if (file.size === 0) return "The file is empty";
  if (file.size > DOC_MAX_BYTES) return "Over 20 MB";
  return null;
}

/** Days overdue, for sorting and wording on the expired page. */
export const daysOverdue = (expiry: string, today: string) => Math.max(0, -daysUntil(expiry, today));
