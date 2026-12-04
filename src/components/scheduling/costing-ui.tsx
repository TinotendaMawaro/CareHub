"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Info, TrendingDown, TrendingUp } from "lucide-react";
import { COST_DOT, COST_LABEL, COST_TONE, signedMoney, type CostSummary } from "@/lib/costing";
import { money } from "@/lib/format";
import { shiftRpc, type CostState, type ShiftCost } from "@/lib/shift-rpc";
import { cn } from "@/lib/utils";

const FILTERABLE: ("profitable" | "low" | "loss" | "not_costed")[] = ["profitable", "low", "loss", "not_costed"];

/** The money across everything in view, and counts that filter the roster when clicked. */
export function CostingStrip({ summary, access, active, onToggle, lowPct, lossPct, error }: {
  summary: CostSummary; access: "full" | "indicator" | "none" | null; active: string[]; onToggle: (s: string) => void;
  lowPct: number; lossPct: number; error: string | null;
}) {
  if (error) {
    return <div className="flex items-center gap-2 rounded-xl border border-dashed p-3 text-sm text-muted-foreground"><Info className="h-4 w-4" />{error}</div>;
  }
  if (!access) return <div className="h-[74px] animate-pulse rounded-xl border bg-muted/40" aria-busy="true" aria-label="Working out costs" />;
  const full = access === "full";
  const good = summary.pct !== null && summary.pct >= lowPct;
  return (
    <section aria-label="Shift costing" className="flex flex-wrap items-stretch gap-2 rounded-xl border bg-card p-2 shadow-sm">
      {full && (
        <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
          <Figure label="Revenue" value={money(summary.revenue)} tone="text-emerald-700 dark:text-emerald-400" hint="Ex GST, priced lines and charges" />
          <Figure label="Cost" value={money(summary.cost)} tone="text-rose-700 dark:text-rose-400" hint="Wages, overtime, super, travel" />
          <Figure label="Margin" value={summary.costed ? signedMoney(summary.margin) : "-"} tone={summary.margin < 0 ? "text-rose-700 dark:text-rose-400" : "text-foreground"} hint={`${summary.costed} costed shift${summary.costed === 1 ? "" : "s"}`} />
          <Figure label="Margin %" value={summary.pct === null ? "-" : `${summary.pct}%`}
            tone={summary.pct === null ? "" : good ? "text-emerald-700 dark:text-emerald-400" : summary.pct < lossPct ? "text-rose-700 dark:text-rose-400" : "text-amber-700 dark:text-amber-400"}
            hint={summary.pct === null ? "Nothing costed yet" : good ? "Healthy" : "Below your target"} icon={summary.pct === null ? undefined : good ? TrendingUp : TrendingDown} />
        </div>
      )}
      <div className={cn("flex flex-wrap items-center gap-1.5", full ? "sm:pl-2" : "flex-1")}>
        {!full && <span className="mr-1 text-xs text-muted-foreground">Profit indicators (dollar figures are hidden for your role)</span>}
        {FILTERABLE.map((s) => (
          <button key={s} type="button" aria-pressed={active.includes(s)} onClick={() => onToggle(s)}
            title={s === "not_costed" ? "No staff, no pay rate, or nothing priced" : `Show only ${COST_LABEL[s].toLowerCase()} shifts`}
            className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset transition-all hover:-translate-y-px",
              COST_TONE[s], active.includes(s) && "ring-2 ring-primary")}>
            <span className="tabular-nums">{summary.counts[s]}</span>{COST_LABEL[s]}
          </button>
        ))}
        {summary.overtime > 0 && (
          <span className="flex items-center gap-1 rounded-full bg-orange-50 px-2.5 py-1 text-xs font-medium text-orange-800 ring-1 ring-inset ring-orange-200 dark:bg-orange-950/40 dark:text-orange-200 dark:ring-orange-900"
            title="Shifts with overtime: tagged by hand, or estimated from daily and weekly hours">
            <AlertTriangle className="h-3 w-3" />{summary.overtime} with overtime
          </span>
        )}
      </div>
    </section>
  );
}

function Figure({ label, value, hint, tone, icon: Icon }: { label: string; value: string; hint: string; tone?: string; icon?: React.ElementType }) {
  return (
    <div className="rounded-lg bg-muted/40 px-3 py-2">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("flex items-center gap-1 text-lg font-semibold tabular-nums", tone)}>{Icon && <Icon className="h-4 w-4" />}{value}</p>
      <p className="truncate text-[11px] text-muted-foreground">{hint}</p>
    </div>
  );
}

/** On a shift tile: the margin in dollars (full access) or a coloured dot (indicator access). */
export function CostBadge({ cost }: { cost: ShiftCost | undefined }) {
  if (!cost || cost.state === "cancelled") return null;
  const label = `${COST_LABEL[cost.state]}${cost.reason ? `: ${cost.reason}` : ""}${cost.overtime ? " (overtime)" : ""}`;
  if (cost.state === "not_costed") {
    return <span className="block truncate text-[10px] font-medium italic opacity-70" title={label}>Not costed</span>;
  }
  if (cost.margin === undefined || cost.margin === null) {
    return <span aria-label={label} title={label} className={cn("inline-block h-2 w-2 rounded-full ring-2 ring-white/70", COST_DOT[cost.state])} />;
  }
  return (
    <span title={label} aria-label={`${label}, margin ${signedMoney(cost.margin)}`}
      className={cn("rounded px-1 py-px text-[10px] font-semibold tabular-nums ring-1 ring-inset", COST_TONE[cost.state])}>
      {signedMoney(cost.margin)}
    </span>
  );
}

/** Totals for a row (a person, client or site). */
export function RowCost({ costs, state, lowPct, lossPct }: { costs: ShiftCost[]; state?: CostState; lowPct: number; lossPct: number }) {
  const priced = costs.filter((c) => c.revenue !== undefined && c.state !== "cancelled" && c.state !== "not_costed");
  if (!priced.length) {
    const flagged = costs.filter((c) => c.state === "loss" || c.state === "low").length;
    return flagged ? <span className="text-[11px] font-medium text-rose-700 dark:text-rose-400">{flagged} below target</span> : null;
  }
  const rev = priced.reduce((a, c) => a + (c.revenue ?? 0), 0);
  const cost = priced.reduce((a, c) => a + (c.cost ?? 0), 0);
  const m = rev - cost;
  const pct = rev > 0 ? Math.round((m / rev) * 1000) / 10 : null;
  const st = state ?? (pct === null ? "not_costed" : pct < lossPct ? "loss" : pct < lowPct ? "low" : "profitable");
  return (
    <span className={cn("inline-flex items-center gap-1 text-[11px] font-semibold tabular-nums",
      st === "loss" ? "text-rose-700 dark:text-rose-400" : st === "low" ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400")}
      title={`Revenue ${money(rev)}, cost ${money(cost)}`}>
      {(st === "loss" || st === "low") && <AlertTriangle className="h-3 w-3" />}{signedMoney(m)}{pct !== null && ` ${pct}%`}
    </span>
  );
}

/** Shift details: cost against revenue, line by line. */
export function FinancialsPanel({ shiftId, date }: { shiftId: string; date: string }) {
  const [data, setData] = useState<{ cost: ShiftCost | null; access: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setData(null); setErr(null);
    shiftRpc.costing(date, date, [shiftId])
      .then((r) => live && setData({ cost: r.shifts[0] ?? null, access: r.access }))
      .catch((e) => live && setErr(/forbidden/.test(String(e?.message ?? e)) ? "none" : String(e?.message ?? e)));
    return () => { live = false; };
  }, [shiftId, date]);

  if (err === "none") return null;
  if (err) return <p className="text-sm text-destructive">{err}</p>;
  if (!data) return <div className="h-24 animate-pulse rounded-lg bg-muted" aria-busy="true" />;
  const c = data.cost;
  if (!c) return null;
  const full = data.access === "full" && c.revenue !== undefined;
  return (
    <div className="space-y-3">
      <div className={cn("flex items-start gap-2 rounded-lg p-2.5 text-sm ring-1 ring-inset", COST_TONE[c.state])}>
        <span className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", COST_DOT[c.state])} />
        <p>
          <span className="font-semibold">{COST_LABEL[c.state]}</span>
          {c.reason ? `: ${c.reason}` : full && c.margin_pct != null ? `: ${signedMoney(c.margin ?? 0)} (${c.margin_pct}%) of revenue` : ""}.
          {" "}<span className="opacity-80">{c.actual ? "Using the hours actually worked." : "An estimate until the shift is worked."}</span>
        </p>
      </div>
      {full && (
        <>
          <div className="grid grid-cols-4 gap-2 text-center">
            {[["Cost", money(c.cost ?? 0), "text-rose-700 dark:text-rose-400"], ["Revenue", money(c.revenue ?? 0), "text-emerald-700 dark:text-emerald-400"],
              ["Margin", c.margin == null ? "-" : signedMoney(c.margin), ""], ["Margin %", c.margin_pct == null ? "-" : `${c.margin_pct}%`, ""]].map(([l, v, t]) => (
              <div key={l} className="rounded-lg bg-muted/50 p-2"><p className="text-[11px] text-muted-foreground">{l}</p><p className={cn("font-semibold tabular-nums", t)}>{v}</p></div>
            ))}
          </div>
          {(c.workers ?? []).length > 0 && (
            <details open className="rounded-lg border">
              <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">Cost breakdown</summary>
              <table className="w-full text-sm">
                <thead className="text-xs text-muted-foreground"><tr className="border-t"><th className="px-3 py-1.5 text-left font-medium">Pay</th><th className="px-2 text-right font-medium">Hours</th><th className="px-3 text-right font-medium">Cost</th></tr></thead>
                <tbody>
                  {(c.workers ?? []).map((w) => {
                    const sup = Math.round((w.base + w.bonus + w.overtime) * (c.super_pct ?? 12)) / 100;
                    const rows: [string, string, number][] = [
                      [`${w.name}: ordinary${w.manual_overtime ? " (tagged overtime)" : ""}`, w.hours.toFixed(2), w.base],
                      ...(w.ot15_hours > 0 ? [[`Overtime 1.5x (estimate)`, w.ot15_hours.toFixed(2), 0] as [string, string, number]] : []),
                      ...(w.ot2_hours > 0 ? [[`Overtime 2x (estimate)`, w.ot2_hours.toFixed(2), 0] as [string, string, number]] : []),
                      ...(w.overtime > 0 ? [["Overtime premium", "", w.overtime] as [string, string, number]] : []),
                      ...(w.bonus > 0 ? [["Bonus", "", w.bonus] as [string, string, number]] : []),
                      [`Super ${c.super_pct ?? 12}%`, "", sup],
                      ...(w.travel > 0 ? [["Travel reimbursed", "", w.travel] as [string, string, number]] : []),
                    ];
                    return rows.map(([l, h, v], i) => (
                      <tr key={`${w.caregiver_id}${i}`} className={cn("border-t", i > 0 && "text-muted-foreground")}>
                        <td className={cn("px-3 py-1.5", i > 0 && "pl-6")}>{l}{i === 0 && w.rate_missing && <span className="ml-1 text-xs text-destructive">no pay rate</span>}</td>
                        <td className="px-2 text-right tabular-nums">{h}</td>
                        <td className="px-3 text-right tabular-nums">{v ? money(v) : ""}</td>
                      </tr>
                    ));
                  })}
                  <tr className="border-t bg-muted/40 font-semibold"><td className="px-3 py-1.5" colSpan={2}>Total</td><td className="px-3 text-right tabular-nums">{money(c.cost ?? 0)}</td></tr>
                </tbody>
              </table>
            </details>
          )}
          {(c.lines ?? []).length > 0 && (
            <details className="rounded-lg border">
              <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">Revenue breakdown</summary>
              <table className="w-full text-sm">
                <thead className="text-xs text-muted-foreground"><tr className="border-t"><th className="px-3 py-1.5 text-left font-medium">Item</th><th className="px-2 text-right font-medium">Units</th><th className="px-2 text-right font-medium">Rate</th><th className="px-3 text-right font-medium">Revenue</th></tr></thead>
                <tbody>
                  {(c.lines ?? []).map((l, i) => (
                    <tr key={i} className="border-t">
                      <td className="px-3 py-1.5"><span className="block">{l.name ?? l.item}</span><span className="text-xs text-muted-foreground">{l.client} · {l.item}{l.kind === "charge" ? " · charge" : ""}</span></td>
                      <td className="px-2 text-right tabular-nums">{Number(l.units)}</td>
                      <td className="px-2 text-right tabular-nums">{money(Number(l.rate))}</td>
                      <td className="px-3 text-right tabular-nums">{money(Number(l.amount))}</td>
                    </tr>
                  ))}
                  <tr className="border-t bg-muted/40 font-semibold"><td className="px-3 py-1.5" colSpan={3}>Total (ex GST)</td><td className="px-3 text-right tabular-nums">{money(c.revenue ?? 0)}</td></tr>
                </tbody>
              </table>
            </details>
          )}
          <p className="text-xs text-muted-foreground">Live: change the times, people, pay rates or prices and this updates by itself. Overtime is an estimate from daily and weekly hours (Settings, Payroll); tagged overtime is paid as set.</p>
        </>
      )}
    </div>
  );
}
