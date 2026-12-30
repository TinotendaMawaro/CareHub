"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Download, Printer, Star, TrendingUp } from "lucide-react";
import { StageBadge } from "@/components/care/care-bits";
import { RangePicker, TaskChart, Tile, lastDays, rangeOk, type Range } from "@/components/care/care-charts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Pager, usePaged } from "@/components/ui/pager";
import { useClients } from "@/hooks/use-clients";
import { useOrganisation } from "@/hooks/use-organisation";
import { careApi } from "@/lib/care-plan-api";
import { STAGES, planStage, type CareEntry, type CarePlanRow, type CareStage, type PlanParts } from "@/lib/care-plan-rules";
import { progressCsv, progressRows, tally, type DueRow } from "@/lib/care-report";
import { downloadCsv } from "@/lib/csv";
import { plainError } from "@/lib/document-files";
import { ymdIn } from "@/lib/documents";
import { zonedToIso } from "@/lib/format";
import { addDays } from "@/lib/week";

const field = "h-10 rounded-md border border-input bg-background px-3 text-sm";

/** How every care plan is going, side by side. */
export default function CareProgressReport() {
  const { clients } = useClients();
  const { org } = useOrganisation();
  const tz = org.timezone, today = ymdIn(new Date(), tz);
  const [range, setRange] = useState<Range>(() => lastDays(30, today));
  const [stage, setStage] = useState<CareStage | "">("active");
  const [client, setClient] = useState("");
  const [base, setBase] = useState<{ plans: CarePlanRow[]; parts: PlanParts } | null>(null);
  const [data, setData] = useState<{ due: DueRow[]; entries: CareEntry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { careApi.plans().then(async (plans) => setBase({ plans, parts: await careApi.parts(plans.map((p) => p.id), true) })).catch((e) => setError(plainError(e))); }, []);
  const ok = rangeOk(range);
  useEffect(() => {
    if (!ok) return;
    let live = true;
    setData(null);
    Promise.all([careApi.due(range.from, range.to), careApi.entries({ from: zonedToIso(`${range.from}T00:00`, tz), to: zonedToIso(`${addDays(range.to, 1)}T00:00`, tz), kinds: ["strategy"] })])
      .then(([due, entries]) => { if (live) { setData({ due, entries }); setError(null); } }, (e) => live && setError(plainError(e)));
    return () => { live = false; };
  }, [range.from, range.to, ok, tz]);
  const names = useMemo(() => new Map(clients.map((c) => [c.id, c.fullName])), [clients]);
  const plans = (base?.plans ?? []).filter((p) => (!stage || planStage(p, today) === stage) && (!client || p.client_id === client));
  const rows = base && data ? progressRows(plans, names, base.parts.goals, base.parts.strategies, data.entries, data.due, today).sort((a, b) => (a.tasks.percent ?? 101) - (b.tasks.percent ?? 101) || a.client.localeCompare(b.client)) : null;
  const ids = new Set(plans.map((p) => p.id)), due = (data?.due ?? []).filter((d) => ids.has(d.plan_id)), t = tally(due);
  const paged = usePaged(rows ?? [], 20, `${range.from}${range.to}${stage}${client}`);
  const withPlans = [...new Set((base?.plans ?? []).map((p) => p.client_id))].map((id) => ({ id, name: names.get(id) ?? "Client" })).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="font-headline text-3xl font-bold">Care plan progress</h1><p className="text-muted-foreground">Tasks, goals and strategies for every plan. Lowest completion first.</p></div>
        <Button variant="outline" disabled={!rows?.length} onClick={() => downloadCsv(`care-plan-progress-${range.from}-to-${range.to}.csv`, progressCsv(rows!))}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <RangePicker id="cpr" value={range} today={today} onChange={setRange} />
        <select aria-label="Care plan status" className={field} value={stage} onChange={(e) => setStage(e.target.value as CareStage | "")}><option value="">Every status</option>{Object.entries(STAGES).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}</select>
        <select aria-label="Client" className={`${field} max-w-full`} value={client} onChange={(e) => setClient(e.target.value)}><option value="">Every client</option>{withPlans.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      </div>
      {error ? <Card className="p-6 text-sm text-muted-foreground">{error}</Card> : !rows ? <p className="py-10 text-center text-sm text-muted-foreground">Loading...</p> : rows.length === 0 ? <Card><EmptyState icon={<TrendingUp className="h-10 w-10" />} title="No care plans match" /></Card> : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Tile label="Care plans" value={rows.length} />
            <Tile label="Tasks completed" value={t.percent === null ? "None due" : `${t.percent}%`} note={t.due ? `${t.done} of ${t.due} due` : undefined} />
            <Tile label="Not recorded" value={t.missed} note="Due on a finished shift and left blank" />
          </div>
          <TaskChart rows={due} from={range.from} to={range.to} />
          <Card className="overflow-hidden">
            <div className="relative overflow-x-auto"><table className="w-full min-w-[760px] text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground [&>th]:px-3 [&>th]:py-2.5 [&>th]:font-medium"><th>Client and plan</th><th className="text-right">Tasks completed</th><th className="text-right">Not recorded</th><th className="text-right">Average goal</th><th className="text-right">Goals achieved</th><th className="text-right">Strategies</th><th><span className="sr-only">Print</span></th></tr></thead>
              <tbody>{paged.rows.map((r) => (
                <tr key={r.plan.id} className="border-b last:border-0 [&>td]:px-3 [&>td]:py-3">
                  <td><Link className="font-medium hover:underline" href={`/dashboard/clients/${r.plan.client_id}?tab=care`}>{r.client}</Link><span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-muted-foreground">{r.plan.title}<StageBadge stage={planStage(r.plan, today)} /></span></td>
                  <td className="text-right tabular-nums">{r.tasks.percent === null ? <span className="text-muted-foreground">None due</span> : <>{r.tasks.percent}%<span className="block text-xs text-muted-foreground">{r.tasks.done} of {r.tasks.due}</span></>}</td>
                  <td className="text-right tabular-nums">{r.tasks.missed}</td>
                  <td className="text-right tabular-nums">{r.goals ? <>{r.goals.average}%<span className="block text-xs text-muted-foreground">lowest {r.goals.lowest}%</span></> : <span className="text-muted-foreground">Not tracked</span>}</td>
                  <td className="text-right tabular-nums">{r.achieved} of {r.goalCount}</td>
                  <td className="text-right tabular-nums">{r.stars ? <span className="inline-flex items-center gap-1"><Star aria-hidden className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />{r.stars}</span> : <span className="text-muted-foreground">{r.strategies ? "Not rated" : "None"}</span>}</td>
                  <td className="text-right"><Button size="icon" variant="ghost" asChild><Link aria-label={`Print ${r.plan.title} for ${r.client}`} href={`/print/care-plan?plan=${r.plan.id}&from=${range.from}&to=${range.to}`}><Printer className="h-4 w-4" /></Link></Button></td>
                </tr>
              ))}</tbody>
            </table></div>
            <Pager {...paged.pager} className="px-4 pb-4" />
          </Card>
        </>
      )}
    </div>
  );
}
