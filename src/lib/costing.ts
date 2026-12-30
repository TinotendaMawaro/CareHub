/** Shift costing: words, colours and totals shared by the roster, shift details and reports. */
import type { CostState, ShiftCost } from "@/lib/shift-rpc";

export const COST_LABEL: Record<CostState, string> = {
  profitable: "Profitable",
  low: "Low margin",
  loss: "Loss-making",
  not_costed: "Not costed",
  cover: "Care cover",
  billing: "Billing only",
  office: "Office shift",
  cancelled: "Cancelled",
};

/** Chip colours: green, amber and red for the profit states; quiet for the rest. */
export const COST_TONE: Record<CostState, string> = {
  profitable: "bg-emerald-100 text-emerald-800 ring-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-200 dark:ring-emerald-800",
  low: "bg-amber-100 text-amber-900 ring-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:ring-amber-800",
  loss: "bg-rose-100 text-rose-800 ring-rose-300 dark:bg-rose-950/60 dark:text-rose-200 dark:ring-rose-800",
  not_costed: "bg-slate-100 text-slate-600 ring-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
  cover: "bg-slate-100 text-slate-700 ring-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
  billing: "bg-violet-100 text-violet-800 ring-violet-300 dark:bg-violet-950/60 dark:text-violet-200 dark:ring-violet-800",
  office: "bg-slate-100 text-slate-700 ring-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700",
  cancelled: "bg-slate-100 text-slate-500 ring-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:ring-slate-800",
};

export const COST_DOT: Record<CostState, string> = {
  profitable: "bg-emerald-500", low: "bg-amber-500", loss: "bg-rose-500", not_costed: "bg-slate-400",
  cover: "bg-slate-400", billing: "bg-violet-500", office: "bg-slate-400", cancelled: "bg-slate-300",
};

export const PROFIT_STATES: CostState[] = ["profitable", "low", "loss"];

export type CostSummary = {
  revenue: number; cost: number; margin: number; pct: number | null;
  counts: Record<"profitable" | "low" | "loss" | "not_costed", number>;
  /** Shifts whose dollars are part of the totals. */
  costed: number;
  overtime: number;
};

/**
 * Totals for a set of shifts. Revenue and cost include billing-only and care cover shifts, so a
 * shared house's billing and the staff who cover it net out; shifts that can't be costed are left
 * out of the dollars (they are counted instead). Cancelled shifts are ignored.
 */
export function summarise(list: (ShiftCost | undefined)[]): CostSummary {
  const s: CostSummary = { revenue: 0, cost: 0, margin: 0, pct: null, counts: { profitable: 0, low: 0, loss: 0, not_costed: 0 }, costed: 0, overtime: 0 };
  for (const c of list) {
    if (!c || c.state === "cancelled") continue;
    if (c.overtime) s.overtime += 1;
    if (c.state in s.counts) s.counts[c.state as keyof CostSummary["counts"]] += 1;
    if (c.state === "not_costed" || c.revenue === undefined) continue;
    s.revenue += c.revenue ?? 0;
    s.cost += c.cost ?? 0;
    s.costed += 1;
  }
  s.revenue = round2(s.revenue);
  s.cost = round2(s.cost);
  s.margin = round2(s.revenue - s.cost);
  s.pct = s.revenue > 0 ? Math.round((s.margin / s.revenue) * 1000) / 10 : null;
  return s;
}

/** State for a margin % against the account thresholds (mirrors roster_costing). */
export function stateFor(pct: number | null, low: number, loss: number): CostState {
  if (pct === null) return "not_costed";
  return pct < loss ? "loss" : pct < low ? "low" : "profitable";
}

/** "+$91" / "-$2.10" with no cents once the figure reaches $100, so tiles stay short. */
export function signedMoney(n: number): string {
  const abs = Math.abs(n);
  const body = abs >= 100 ? Math.round(abs).toLocaleString("en-AU") : abs.toFixed(2);
  return `${n < 0 ? "-" : "+"}$${body}`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
