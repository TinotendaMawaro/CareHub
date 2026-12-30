"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Download, ListChecks, Search } from "lucide-react";
import { RangePicker, TaskChart, Tile, lastDays, rangeOk, type Range } from "@/components/care/care-charts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pager, usePaged } from "@/components/ui/pager";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useClients } from "@/hooks/use-clients";
import { useOrganisation } from "@/hooks/use-organisation";
import { careApi } from "@/lib/care-plan-api";
import { entryText, type CareEntry, type CarePlanRow, type PlanParts } from "@/lib/care-plan-rules";
import { activityCsv, tally, type ActivityRow, type DueRow } from "@/lib/care-report";
import { downloadCsv } from "@/lib/csv";
import { plainError } from "@/lib/document-files";
import { ymdIn } from "@/lib/documents";
import { formatWhen, isoToZonedInput, zonedToIso } from "@/lib/format";
import { addDays } from "@/lib/week";
import { cn } from "@/lib/utils";

const field = "h-10 max-w-full rounded-md border border-input bg-background px-3 text-sm";

/** Everything staff recorded against care plans, newest first. */
export default function CareActivityReport() {
  const { clients } = useClients();
  const { org } = useOrganisation();
  const tz = org.timezone, today = ymdIn(new Date(), tz);
  const [range, setRange] = useState<Range>(() => lastDays(30, today));
  const [tab, setTab] = useState<"tasks" | "goals">("tasks");
  const [f, setF] = useState({ q: "", client: "", staff: "", result: "" });
  const [base, setBase] = useState<{ plans: CarePlanRow[]; parts: PlanParts } | null>(null);
  const [data, setData] = useState<{ entries: CareEntry[]; due: DueRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { careApi.plans().then(async (plans) => setBase({ plans, parts: await careApi.parts(plans.map((p) => p.id), true) })).catch((e) => setError(plainError(e))); }, []);
  const ok = rangeOk(range);
  useEffect(() => {
    if (!ok) return;
    let live = true;
    setData(null);
    Promise.all([careApi.entries({ from: zonedToIso(`${range.from}T00:00`, tz), to: zonedToIso(`${addDays(range.to, 1)}T00:00`, tz) }), careApi.due(range.from, range.to)])
      .then(([entries, due]) => { if (live) { setData({ entries, due }); setError(null); } }, (e) => live && setError(plainError(e)));
    return () => { live = false; };
  }, [range.from, range.to, ok, tz]);
  const names = useMemo(() => new Map(clients.map((c) => [c.id, c.fullName])), [clients]);
  const all = useMemo((): ActivityRow[] => {
    if (!base || !data) return [];
    const plans = new Map(base.plans.map((p) => [p.id, p])), goals = new Map(base.parts.goals.map((g) => [g.id, g.name]));
    return data.entries.filter((e) => plans.has(e.plan_id)).map((e) => { const p = plans.get(e.plan_id)!; return { ...e, client: names.get(p.client_id) ?? "Client", plan: p.title, goal: e.kind === "goal" ? e.name : goals.get(e.goal_id ?? "") ?? "" }; });
  }, [base, data, names]);
  const clientOf = new Map((base?.plans ?? []).map((p) => [p.id, p.client_id]));
  const inTab = all.filter((e) => (e.kind === "task") === (tab === "tasks"));
  const rows = inTab.filter((e) => (!f.client || clientOf.get(e.plan_id) === f.client) && (!f.staff || e.caregivers?.name === f.staff)
    && (!f.result || (f.result === "low" ? e.rating !== null && e.rating <= 2 : f.result === "strategy" || f.result === "goal" ? e.kind === f.result : e.outcome === f.result)) && (!f.q.trim() || `${e.name} ${e.goal} ${e.note ?? ""}`.toLowerCase().includes(f.q.trim().toLowerCase())));
  const paged = usePaged(rows, 25, `${tab}${range.from}${range.to}${JSON.stringify(f)}`);
  const due = (data?.due ?? []).filter((d) => !f.client || d.client_id === f.client), t = tally(due);
  const people = [...new Set(all.map((e) => e.caregivers?.name).filter((x): x is string => !!x))].sort();
  const withPlans = [...new Set((base?.plans ?? []).map((p) => p.client_id))].map((id) => ({ id, name: names.get(id) ?? "Client" })).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="font-headline text-3xl font-bold">Care activity log</h1><p className="text-muted-foreground">What staff recorded on their shifts, task by task and goal by goal.</p></div>
        <Button variant="outline" disabled={!rows.length} onClick={() => downloadCsv(`care-${tab}-${range.from}-to-${range.to}.csv`, activityCsv(rows, (i) => isoToZonedInput(i, tz).replace("T", " ")))}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
      </div>
      <RangePicker id="cal" value={range} today={today} onChange={setRange} />
      <Tabs value={tab} onValueChange={(v) => { setTab(v as typeof tab); setF({ ...f, result: "" }); }}><TabsList><TabsTrigger value="tasks">Tasks</TabsTrigger><TabsTrigger value="goals">Goals and strategies</TabsTrigger></TabsList></Tabs>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-[12rem] flex-1 sm:max-w-xs"><Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" /><Input aria-label="Search records" placeholder="Name or note" className="pl-8" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></div>
        <select aria-label="Client" className={field} value={f.client} onChange={(e) => setF({ ...f, client: e.target.value })}><option value="">Every client</option>{withPlans.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select aria-label="Staff" className={field} value={f.staff} onChange={(e) => setF({ ...f, staff: e.target.value })}><option value="">All staff</option>{people.map((p) => <option key={p}>{p}</option>)}</select>
        <select aria-label="Result" className={field} value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })}><option value="">Any result</option>{tab === "tasks" ? <><option value="done">Done</option><option value="not_done">Not done</option></> : <><option value="goal">Goals only</option><option value="strategy">Strategies only</option><option value="low">Rated 1 or 2 stars</option></>}</select>
      </div>
      {error ? <Card className="p-6 text-sm text-muted-foreground">{error}</Card> : !base || !data ? <p className="py-10 text-center text-sm text-muted-foreground">Loading...</p> : (
        <>
          {tab === "tasks" && (
            <div className="grid items-start gap-4 lg:grid-cols-[14rem_minmax(0,1fr)]">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1"><Tile label="Tasks completed" value={t.percent === null ? "None due" : `${t.percent}%`} note={t.due ? `${t.done} of ${t.due} due` : undefined} /><Tile label="Not recorded" value={t.missed} note="Left blank on a finished shift" /></div>
              <TaskChart rows={due} from={range.from} to={range.to} title={f.client ? `Tasks due for ${names.get(f.client) ?? "client"}` : "Tasks due"} />
            </div>
          )}
          {rows.length === 0 ? <Card><EmptyState icon={<ListChecks className="h-10 w-10" />} title={inTab.length ? "Nothing matches" : "Nothing recorded in these dates"} /></Card> : (
            <Card>
              <p className="border-b px-4 py-3 text-sm text-muted-foreground">{rows.length} record{rows.length === 1 ? "" : "s"}</p>
              <ul className="divide-y">{paged.rows.map((e) => (
                <li key={e.id} className="grid gap-x-4 gap-y-1 px-4 py-3 text-sm md:grid-cols-[minmax(0,1fr)_12rem_15rem]">
                  <div className="min-w-0"><p className="break-words"><b className="font-medium">{e.name}</b>{e.kind === "strategy" && <span className="text-xs text-muted-foreground"> strategy</span>}</p>{e.kind !== "goal" && e.goal && <p className="text-xs text-muted-foreground">{e.goal}</p>}{e.note && <p className="mt-1 whitespace-pre-wrap break-words">{e.note}</p>}</div>
                  <div><Link className="hover:underline" href={`/dashboard/clients/${clientOf.get(e.plan_id)}?tab=care`}>{e.client}</Link><span className="block text-xs text-muted-foreground">{e.plan}</span></div>
                  <div className="md:text-right"><p className={cn("font-medium", e.outcome === "not_done" && "text-amber-800 dark:text-amber-300")}>{entryText(e)}</p><p className="text-xs text-muted-foreground">{e.caregivers?.name ?? "Staff"}, {formatWhen(e.recorded_at, tz)}</p></div>
                </li>
              ))}</ul>
              <Pager {...paged.pager} className="px-4 pb-4" />
            </Card>
          )}
        </>
      )}
    </div>
  );
}
