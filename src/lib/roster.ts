/**
 * Roster logic with no React: date ranges, filters, "needs attention" rules and lane layout for the
 * day timeline. Kept pure so it is unit tested (roster.test.ts).
 */
import type { Shift } from "@/lib/types";
import { addDays, addMonths, dayLabel, monthGrid, monthLabel, mondayOf, weekRangeLabel } from "@/lib/week";

export type RangeKind = "day" | "week" | "fortnight" | "month";
export type ResourceMode = "staff" | "client" | "site";
export type QuickFilter = "all" | "open" | "attention";
export type PersonRef = { kind: "staff" | "client" | "team"; id: string };

export type RosterFilters = {
  people: PersonRef[];
  statuses: string[];
  types: string[];
  sites: string[];
  quick: QuickFilter;
  /** work: hide billing-only shifts. billing: only them. */
  billing?: BillingFilter;
  /** only: shifts where someone is double-booked. hide: leave them out. */
  overlap?: "all" | "only" | "hide";
  /** Costing states to show (profitable, low, loss, not_costed). */
  cost?: string[];
  /** client or office shifts only. */
  kind?: "all" | "client" | "office";
  /** Whether a client fund covers the shift. */
  funding?: "all" | "funded" | "unfunded";
};

/** What the roster knows beyond the shift row: who is double-booked and each shift's costing state. */
export type FilterExtras = { overlapping?: Set<string>; costState?: (id: string) => string | undefined; unfunded?: Set<string> };
export type BillingFilter = "all" | "work" | "billing";

export const EMPTY_FILTERS: RosterFilters = { people: [], statuses: [], types: [], sites: [], quick: "all", billing: "all", overlap: "all", cost: [], kind: "all", funding: "all" };

/** Status groups people think in, rather than the raw database statuses. */
export const STATUS_GROUPS: { id: string; label: string; test: (s: Shift) => boolean }[] = [
  { id: "booked", label: "Booked", test: (s) => s.status === "Scheduled" || s.status === "Late" },
  { id: "live", label: "Happening now", test: (s) => s.status === "In Progress" },
  { id: "done", label: "Finished", test: (s) => s.status === "Completed" && !s.approvedAt },
  { id: "approved", label: "Approved", test: (s) => !!s.approvedAt },
  { id: "noshow", label: "No show", test: (s) => s.status === "No Show" },
  { id: "cancelled", label: "Cancelled", test: (s) => s.status === "Cancelled" },
];

export const workersOf = (s: Shift) => (s.workerIds && s.workerIds.length ? s.workerIds : s.caregiverId ? [s.caregiverId] : []);
export const clientsOf = (s: Shift) => (s.clientIds && s.clientIds.length ? s.clientIds : s.clientId ? [s.clientId] : []);
export const shiftHours = (s: Shift) => Math.max(0, (new Date(s.endTime).getTime() - new Date(s.startTime).getTime()) / 3_600_000);

/** Staff still needed on the shift (0 when fully staffed or cancelled). */
export function staffShort(s: Shift): number {
  if (s.status === "Cancelled" || s.status === "Completed") return 0;
  return Math.max(0, (s.requiredWorkers ?? 1) - workersOf(s).length);
}

/** Why a shift needs someone to look at it, in plain words. Empty when it is fine. */
export function attentionReasons(s: Shift): string[] {
  if (s.status === "Cancelled") return [];
  const out: string[] = [];
  const short = staffShort(s);
  if (short > 0) out.push(workersOf(s).length === 0 ? "Unassigned" : `Needs ${short} more staff`);
  if (s.pricingWarning) out.push("Not priced");
  if (s.awaitingConfirmation) out.push("Waiting for staff to confirm");
  if (s.approvalStatus === "rejected") out.push("Sent back to staff");
  if (s.status === "No Show") out.push("No show");
  return out;
}

/** The days a view shows. Weeks start on Monday; a month shows six full weeks. */
export function rangeDays(range: RangeKind, anchor: string): string[] {
  if (range === "day") return [anchor];
  if (range === "month") return monthGrid(anchor).flat();
  const start = mondayOf(anchor);
  return Array.from({ length: range === "week" ? 7 : 14 }, (_, i) => addDays(start, i));
}

/** Move the anchor one view back (-1) or forward (+1). */
export function stepAnchor(range: RangeKind, anchor: string, dir: -1 | 1): string {
  if (range === "day") return addDays(anchor, dir);
  if (range === "week") return addDays(anchor, 7 * dir);
  if (range === "fortnight") return addDays(anchor, 14 * dir);
  return addMonths(anchor, dir);
}

export function rangeTitle(range: RangeKind, anchor: string): string {
  if (range === "day") {
    const l = dayLabel(anchor);
    return `${l.weekday} ${l.day} ${l.month} ${anchor.slice(0, 4)}`;
  }
  if (range === "month") return monthLabel(anchor);
  const start = mondayOf(anchor);
  if (range === "week") return weekRangeLabel(start);
  const end = addDays(start, 13);
  const a = dayLabel(start);
  const b = dayLabel(end);
  return start.slice(0, 4) === end.slice(0, 4)
    ? `${a.day} ${a.month} - ${b.day} ${b.month} ${end.slice(0, 4)}`
    : `${a.day} ${a.month} ${start.slice(0, 4)} - ${b.day} ${b.month} ${end.slice(0, 4)}`;
}

/**
 * Does a shift pass the filters? People filters match a shift that has any chosen person on it; a
 * team matches when anyone in it is on the shift (teams maps a team id to its staff ids).
 */
export function matchesFilters(s: Shift, f: RosterFilters, typeOf: (s: Shift) => string, teams: Record<string, string[]> = {}, extras: FilterExtras = {}): boolean {
  if (f.people.length) {
    const staff = new Set(workersOf(s));
    const clients = new Set(clientsOf(s));
    const hit = (p: PersonRef) =>
      p.kind === "staff" ? staff.has(p.id) : p.kind === "client" ? clients.has(p.id) : (teams[p.id] ?? []).some((w) => staff.has(w));
    if (!f.people.some(hit)) return false;
  }
  if (f.statuses.length && !STATUS_GROUPS.some((g) => f.statuses.includes(g.id) && g.test(s))) return false;
  if (f.types.length && !f.types.includes(typeOf(s))) return false;
  if (f.sites.length && !f.sites.includes(s.siteId ?? "none")) return false;
  if (f.quick === "open" && staffShort(s) === 0) return false;
  if (f.quick === "attention" && attentionReasons(s).length === 0) return false;
  if (f.billing === "work" && s.billing === "billing") return false;
  if (f.billing === "billing" && s.billing !== "billing") return false;
  if (f.kind === "office" && s.kind !== "office") return false;
  if (f.kind === "client" && s.kind === "office") return false;
  if (extras.overlapping && f.overlap === "only" && !extras.overlapping.has(s.id)) return false;
  if (extras.overlapping && f.overlap === "hide" && extras.overlapping.has(s.id)) return false;
  if (extras.unfunded && f.funding === "unfunded" && !extras.unfunded.has(s.id)) return false;
  // A shift we cancelled bills nobody, so it is neither funded nor missing a fund.
  if (extras.unfunded && f.funding === "funded" && (extras.unfunded.has(s.id) || (s.status === "Cancelled" && s.cancelledBy !== "client"))) return false;
  if (f.cost?.length && extras.costState && !f.cost.includes(extras.costState(s.id) ?? "")) return false;
  return true;
}

export const filterCount = (f: RosterFilters) =>
  f.people.length + f.statuses.length + f.types.length + f.sites.length + (f.quick === "all" ? 0 : 1) + (f.billing && f.billing !== "all" ? 1 : 0)
  + (f.overlap && f.overlap !== "all" ? 1 : 0) + (f.cost?.length ?? 0) + (f.kind && f.kind !== "all" ? 1 : 0) + (f.funding && f.funding !== "all" ? 1 : 0);

/**
 * Lanes for the day timeline: shifts that overlap in time sit on separate lanes so none hide each
 * other. Greedy by start time; returns the lane for each id and how many lanes were needed.
 */
export function layoutLanes(items: { id: string; start: number; end: number }[]): { lane: Record<string, number>; lanes: number } {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const ends: number[] = [];
  const lane: Record<string, number> = {};
  for (const it of sorted) {
    let i = ends.findIndex((e) => e <= it.start);
    if (i === -1) { i = ends.length; ends.push(it.end); } else ends[i] = it.end;
    lane[it.id] = i;
  }
  return { lane, lanes: Math.max(1, ends.length) };
}

/** Round minutes to the organisation's time step. */
export const snapMinutes = (mins: number, step: number) => Math.round(mins / Math.max(1, step)) * Math.max(1, step);

export const hhmm = (mins: number) => {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
