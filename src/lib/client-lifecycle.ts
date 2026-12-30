import type { Client } from "@/lib/types";
import { addDays } from "@/lib/week";

export const CLIENT_STATUSES = [
  { key: "referral", label: "Referral", stage: "lead", hint: "Someone has referred them to you", tone: "bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-200", dot: "bg-violet-500" },
  { key: "prospect", label: "Prospect", stage: "lead", hint: "You are talking about services", tone: "bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-200", dot: "bg-sky-500" },
  { key: "waitlist", label: "Waitlist", stage: "lead", hint: "Ready to start when you have capacity", tone: "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200", dot: "bg-amber-500" },
  { key: "active", label: "Active", stage: "current", hint: "Receiving services. Can be booked for shifts", tone: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200", dot: "bg-emerald-500" },
  { key: "hospitalised", label: "In hospital", stage: "paused", hint: "Away for a known period", tone: "bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200", dot: "bg-rose-500" },
  { key: "on_hold", label: "On hold", stage: "paused", hint: "Services paused, end date optional", tone: "bg-orange-100 text-orange-900 dark:bg-orange-500/20 dark:text-orange-200", dot: "bg-orange-500" },
  { key: "inactive", label: "Inactive", stage: "ended", hint: "No longer receiving services", tone: "bg-slate-200 text-slate-800 dark:bg-slate-500/30 dark:text-slate-200", dot: "bg-slate-500" },
  { key: "lost", label: "Lost", stage: "ended", hint: "Did not go ahead or chose another provider", tone: "bg-stone-200 text-stone-800 dark:bg-stone-500/30 dark:text-stone-200", dot: "bg-stone-500" },
  { key: "deceased", label: "Deceased", stage: "ended", hint: "Keeps their records; date of passing required", tone: "bg-zinc-300 text-zinc-900 dark:bg-zinc-600/50 dark:text-zinc-100", dot: "bg-zinc-600" },
] as const;

export type ClientStatus = (typeof CLIENT_STATUSES)[number]["key"];

export const statusMeta = (key: string) =>
  CLIENT_STATUSES.find((s) => s.key === key.toLowerCase()) ?? { ...CLIENT_STATUSES[3], key: key as ClientStatus, label: key };

/** Which dates a status asks for. */
export function statusDates(key: string): { start?: string; end?: string; endRequired?: boolean } {
  if (key === "hospitalised") return { start: "Admitted on", end: "Expected back on", endRequired: true };
  if (key === "on_hold") return { start: "On hold from", end: "Expected back on (optional)" };
  if (key === "deceased") return { start: "Date of passing" };
  return {};
}

/** Only active, unarchived clients can be booked for new shifts. The database enforces this too. */
export const isBookable = (c: Pick<Client, "status" | "archivedAt">) => c.status.toLowerCase() === "active" && !c.archivedAt;

/** "Today", "1 day", "45 days", "14 months", "3 years": how long a client has been in their status. */
export function timeInStatus(since: Date | undefined, now: Date = new Date()): string {
  if (!since || Number.isNaN(since.getTime())) return "";
  const days = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 86400000));
  if (days === 0) return "Today";
  if (days < 90) return `${days} day${days === 1 ? "" : "s"}`;
  if (days < 730) return `${Math.floor(days / 30.44)} months`;
  return `${Math.floor(days / 365.25)} years`;
}

export type ClientAttention = { docsDue: number; docsMissing: number; infoGaps: number; fundIssue: string | null; careIssue?: string | null; nextShiftAt: string | null };

/** What is still missing from a profile, and how complete it is. */
export function profileHealth(c: Client, a?: ClientAttention): { percent: number; missing: string[] } {
  const checks: [string, boolean][] = [
    ["Date of birth", !!c.dateOfBirth],
    ["Phone or email", !!(c.phone || c.email)],
    ["Address", !!c.address.trim()],
    ["Emergency contact", !!c.emergencyContact.trim()],
    ["NDIS number", !!c.ndisNumber],
    ["Diagnosis", !!c.diagnosis.trim()],
    ["Care plan", !!c.carePlan.trim()],
  ];
  if (a) checks.push(["Required staff information", a.infoGaps === 0]);
  const missing = checks.filter(([, ok]) => !ok).map(([label]) => label);
  return { percent: Math.round(((checks.length - missing.length) / checks.length) * 100), missing };
}

export const ATTENTION = [
  { key: "contact", label: "No emergency contact" },
  { key: "docs", label: "Documents missing or expiring" },
  { key: "info", label: "Staff information missing" },
  { key: "funds", label: "Funding needs a look" },
  { key: "care", label: "Care plan review due or ending" },
  { key: "idle", label: "Active with no shifts booked" },
  { key: "due", label: "Due back or due for review" },
] as const;
export type AttentionKey = (typeof ATTENTION)[number]["key"];

/** Does this client belong under an attention card? `today` is YYYY-MM-DD in the organisation's timezone. */
export function needs(key: AttentionKey, c: Client, a: ClientAttention | undefined, today: string): boolean {
  switch (key) {
    case "contact": return !c.emergencyContact.trim();
    case "docs": return !!a && a.docsDue + a.docsMissing > 0;
    case "info": return !!a && a.infoGaps > 0;
    case "funds": return !!a?.fundIssue;
    case "care": return !!a?.careIssue;
    case "idle": return !!a && isBookable(c) && !a.nextShiftAt;
    case "due": return (!!c.statusEnd && c.statusEnd <= addDays(today, 7)) || (!!c.nextReviewDate && c.nextReviewDate <= addDays(today, 14));
  }
}
