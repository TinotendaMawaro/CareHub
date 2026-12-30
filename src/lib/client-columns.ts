export const COLUMNS = [
  { key: "age", label: "Age" }, { key: "contact", label: "Contact" }, { key: "next", label: "Next shift" }, { key: "profile", label: "Profile completeness" },
  { key: "ndis", label: "NDIS number" }, { key: "unpaid", label: "Unpaid invoices" }, { key: "unpriced", label: "Shifts without a price" }, { key: "documents", label: "Documents due" },
  { key: "medication", label: "Medication chart" }, { key: "tasks", label: "Tasks not recorded" }, { key: "risks", label: "Unmanaged risks" },
] as const;
export type ColumnKey = (typeof COLUMNS)[number]["key"];
export const DEFAULT_COLUMNS: ColumnKey[] = ["age", "contact", "next", "profile"];
const STORE = "carehub.clients.columns";
export function readColumns(): ColumnKey[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? "null");
    return Array.isArray(v) ? COLUMNS.map((c) => c.key).filter((k) => v.includes(k)) : DEFAULT_COLUMNS;
  } catch { return DEFAULT_COLUMNS; }
}
export function saveColumns(v: ColumnKey[]) { try { localStorage.setItem(STORE, JSON.stringify(v)); } catch { /* private browsing: the choice lasts until the page closes */ } }
