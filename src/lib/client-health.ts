import { ATTENTION, needs, type AttentionKey, type ClientAttention } from "./client-lifecycle";
import type { Client } from "./types";

/** What the database works out for each client. */
export type HealthRow = {
  client_id: string; docs_expired: number; docs_expiring: number; medication_due: "expired" | "due" | null; unpaid: number; overdue: number; unpriced_shifts: number;
  forms_missing: number; tasks_missed: number; risk_gaps: number;
};
export type HealthGroup = "billing" | "care" | "profile";
export const HEALTH_GROUPS: { key: HealthGroup; label: string }[] = [{ key: "billing", label: "Billing" }, { key: "care", label: "Care needs" }, { key: "profile", label: "Profile" }];

export type HealthKey = AttentionKey | "overdue" | "unpriced" | "medication" | "tasks" | "forms" | "risks";
const old = (key: AttentionKey) => ATTENTION.find((a) => a.key === key)!.label;
/** `weight` ranks them when only a few can be shown: safety first, then care, money and records. `one` and `many` finish "3 clients ..." */
export const HEALTH: { key: HealthKey; group: HealthGroup; label: string; weight: number; one: string; many: string }[] = [
  { key: "overdue", group: "billing", label: "Invoices overdue", weight: 5, one: "has an overdue invoice", many: "have overdue invoices" },
  { key: "unpriced", group: "billing", label: "Shifts without a price", weight: 4, one: "has shifts without a price", many: "have shifts without a price" },
  { key: "funds", group: "billing", label: old("funds"), weight: 5, one: "has funding that needs a look", many: "have funding that needs a look" },
  { key: "risks", group: "care", label: "Severe risk, no current plan", weight: 10, one: "has a severe risk with no current document managing it", many: "have a severe risk with no current document managing it" },
  { key: "medication", group: "care", label: "Medication chart due", weight: 9, one: "has a medication chart that is due or expired", many: "have medication charts that are due or expired" },
  { key: "tasks", group: "care", label: "Care tasks not recorded", weight: 7, one: "has care tasks nobody recorded in the last 7 days", many: "have care tasks nobody recorded in the last 7 days" },
  { key: "forms", group: "care", label: "Facility forms not filled in", weight: 4, one: "has required facility forms missing", many: "have required facility forms missing" },
  { key: "care", group: "care", label: old("care"), weight: 6, one: "has a care plan due for review or ending", many: "have a care plan due for review or ending" },
  { key: "idle", group: "care", label: old("idle"), weight: 3, one: "is active with no shifts booked", many: "are active with no shifts booked" },
  { key: "contact", group: "profile", label: old("contact"), weight: 8, one: "has no emergency contact", many: "have no emergency contact" },
  { key: "docs", group: "profile", label: old("docs"), weight: 6, one: "has documents missing or expiring", many: "have documents missing or expiring" },
  { key: "info", group: "profile", label: old("info"), weight: 5, one: "is missing information staff need", many: "are missing information staff need" },
  { key: "due", group: "profile", label: old("due"), weight: 3, one: "is due back or due for review", many: "are due back or due for review" },
];

export function flagged(key: HealthKey, c: Client, a: ClientAttention | undefined, h: HealthRow | undefined, today: string): boolean {
  switch (key) {
    case "overdue": return !!h && h.overdue > 0;
    case "unpriced": return !!h && h.unpriced_shifts > 0;
    case "medication": return !!h?.medication_due;
    case "tasks": return !!h && h.tasks_missed > 0;
    case "forms": return !!h && h.forms_missing > 0;
    case "risks": return !!h && h.risk_gaps > 0;
    default: return needs(key, c, a, today);
  }
}

export type Snapshot = { week: string; metrics: Record<string, number> };
export type Insight = { key: HealthKey; count: number; was: number | null; text: string };
const people = (n: number) => `${n} client${n === 1 ? "" : "s"}`;

/**
 * This week against the most recent earlier week. Each measure appears once at most.
 *   priorities: the most serious things open now
 *   emerging: rose since then
 *   improving: fell since then
 */
export function healthInsights(now: Record<string, number>, snapshots: Snapshot[], thisWeek: string): { since: string | null; priorities: Insight[]; emerging: Insight[]; improving: Insight[] } {
  const prev = snapshots.filter((s) => s.week < thisWeek).sort((a, b) => b.week.localeCompare(a.week))[0];
  const all = HEALTH.filter((m) => m.key in now).map((m) => {
    const count = now[m.key], was = prev && m.key in prev.metrics ? Number(prev.metrics[m.key]) : null;
    return { ...m, count, was, change: was === null ? 0 : count - was };
  });
  const out = (list: typeof all, text: (m: (typeof all)[number]) => string): Insight[] => list.slice(0, 3).map((m) => ({ key: m.key, count: m.count, was: m.was, text: text(m) }));
  const top = all.filter((m) => m.count > 0 && m.weight >= 5).sort((a, b) => b.weight - a.weight || b.count - a.count).slice(0, 3);
  const rest = all.filter((m) => !top.includes(m));
  return {
    since: prev?.week ?? null,
    priorities: out(top, (m) => `${people(m.count)} ${m.count === 1 ? m.one : m.many}${m.change ? `, ${m.change > 0 ? "up" : "down"} from ${m.was}` : ""}`),
    emerging: out(rest.filter((m) => m.change > 0).sort((a, b) => b.change * b.weight - a.change * a.weight), (m) => `${m.label}: ${m.count}, up from ${m.was}`),
    improving: out(rest.filter((m) => m.change < 0).sort((a, b) => a.change * a.weight - b.change * b.weight), (m) => `${m.label}: ${m.count}, down from ${m.was}`),
  };
}
