"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Download, Search, Target } from "lucide-react";
import { GoalProgress, StageBadge } from "@/components/care/care-bits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pager, usePaged } from "@/components/ui/pager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useClients } from "@/hooks/use-clients";
import { useOrganisation } from "@/hooks/use-organisation";
import { careApi } from "@/lib/care-plan-api";
import { GOAL_STATES, STAGES, goalState, goalsCsv, planStage, type CarePlanRow, type CareStage, type GoalState, type PlanParts } from "@/lib/care-plan-rules";
import { downloadCsv } from "@/lib/csv";
import { plainError } from "@/lib/document-files";
import { isoToZonedInput } from "@/lib/format";

const field = "h-10 rounded-md border border-input bg-background px-3 text-sm";

/** Every goal across every client's care plans. */
export default function GoalsPage() {
  const { clients } = useClients();
  const { org } = useOrganisation();
  const today = isoToZonedInput(new Date(), org.timezone).slice(0, 10);
  const [data, setData] = useState<{ plans: CarePlanRow[]; parts: PlanParts } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [stage, setStage] = useState<CareStage | "">("active");
  const [client, setClient] = useState("");
  const [state, setState] = useState<GoalState | "">("");
  useEffect(() => {
    careApi.plans().then(async (plans) => setData({ plans, parts: await careApi.parts(plans.map((p) => p.id), true) })).catch((e) => setError(plainError(e)));
  }, []);

  const names = useMemo(() => new Map(clients.map((c) => [c.id, c.fullName])), [clients]);
  const planOf = useMemo(() => new Map((data?.plans ?? []).map((p) => [p.id, p])), [data]);
  const goals = (data?.parts.goals ?? []).filter((g) => {
    const p = planOf.get(g.plan_id);
    const s = q.trim().toLowerCase();
    return !!p && (!stage || planStage(p, today) === stage) && (!state || goalState(g, today) === state) && (!client || p.client_id === client) && (!s || `${g.name} ${names.get(p.client_id) ?? ""}`.toLowerCase().includes(s));
  });
  const paged = usePaged(goals, 20, `${q}|${stage}|${client}|${state}`);
  const withPlans = [...new Set((data?.plans ?? []).map((p) => p.client_id))].map((id) => ({ id, name: names.get(id) ?? "Client" })).sort((a, b) => a.name.localeCompare(b.name));

  function exportCsv() {
    const rows = goalsCsv(goals, data!.plans, data!.parts, today);
    downloadCsv(`care-goals-${today}.csv`, rows.map((r, i) => [i === 0 ? "Client" : names.get(planOf.get(goals[i - 1].plan_id)!.client_id) ?? "", ...r]));
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="font-headline text-3xl font-bold">Care goals</h1><p className="text-muted-foreground">What clients are working towards, and how it is going.</p></div>
        <Button variant="outline" disabled={!goals.length} onClick={exportCsv}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
      </div>
      {error ? <Card className="p-6 text-sm text-muted-foreground">{error}</Card> : (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap gap-2 border-b p-4">
            <div className="relative min-w-[12rem] flex-1 sm:max-w-sm"><Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" /><Input aria-label="Search goals" placeholder="Goal or client" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <select aria-label="Care plan status" className={field} value={stage} onChange={(e) => setStage(e.target.value as CareStage | "")}><option value="">Every status</option>{Object.entries(STAGES).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}</select>
            <select aria-label="Goal status" className={field} value={state} onChange={(e) => setState(e.target.value as GoalState | "")}><option value="">Any goal</option>{Object.entries(GOAL_STATES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <select aria-label="Client" className={`${field} max-w-full`} value={client} onChange={(e) => setClient(e.target.value)}><option value="">Every client</option>{withPlans.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </div>
          {!data ? <p className="p-8 text-center text-sm text-muted-foreground">Loading goals...</p> : goals.length === 0 ? (
            <EmptyState icon={<Target className="h-10 w-10" />} title={data.parts.goals.length ? "No goals match" : "No goals yet"} description={data.parts.goals.length ? undefined : "Goals are added inside a client's care plan."} />
          ) : (
            <>
              <Table>
                <TableHeader><TableRow><TableHead>Goal</TableHead><TableHead>Client</TableHead><TableHead className="hidden md:table-cell">Care plan</TableHead><TableHead className="hidden lg:table-cell">Tasks</TableHead><TableHead>Progress</TableHead></TableRow></TableHeader>
                <TableBody>
                  {paged.rows.map((g) => {
                    const p = planOf.get(g.plan_id)!;
                    return (
                      <TableRow key={g.id}>
                        <TableCell><span className="flex items-start gap-2 font-medium"><span aria-hidden className="mt-1 h-3 w-3 shrink-0 rounded-full" style={{ background: g.colour }} />{g.name}</span></TableCell>
                        <TableCell><Link className="hover:underline" href={`/dashboard/clients/${p.client_id}?tab=care`}>{names.get(p.client_id) ?? "Client"}</Link></TableCell>
                        <TableCell className="hidden md:table-cell"><span className="mr-2">{p.title}</span><StageBadge stage={planStage(p, today)} /></TableCell>
                        <TableCell className="hidden tabular-nums lg:table-cell">{data.parts.tasks.filter((t) => t.goal_id === g.id).length}</TableCell>
                        <TableCell><GoalProgress goal={g} entries={data.parts.entries} />{goalState(g, today) !== "open" && <span className="text-xs text-muted-foreground">{GOAL_STATES[goalState(g, today)]}</span>}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <div className="px-4 pb-3"><Pager {...paged.pager} /></div>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
