"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, FileUp, Pencil, Plus, Trash2 } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { ymdIn } from "@/lib/documents";
import { must } from "@/lib/facilities";
import { money } from "@/lib/format";
import { claimAdvice, parseClaims, type ClaimFile, type ClaimRow } from "@/lib/ndis-results";
import { supabase } from "@/lib/supabase/client";
import type { Client, ParticipantPlan } from "@/lib/types";
import { addDays } from "@/lib/week";

const select = "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
const MANAGED = { ndia: "NDIA managed", plan_managed: "Plan managed", self_managed: "Self managed" } as const;
const PLAN_STATUS = { draft: "Draft", active: "Active", ended: "Ended" } as const;
const TERMS = { short: "Short term", long: "Medium to long term", active: "Active" } as const;
type Goal = NonNullable<ParticipantPlan["planGoals"]>[number];

/** The participant's NDIS plan as the office recorded it. There is no live link to the NDIA. */
export function NdisPlan({ client, plan, onSave }: { client: Client; plan: ParticipantPlan; onSave: (patch: Partial<ParticipantPlan>) => Promise<unknown> }) {
  const { org } = useOrganisation();
  const [editing, setEditing] = useState(false);
  const today = ymdIn(new Date(), org.timezone);
  const number = plan.ndisNumber || client.ndisNumber;
  const pace = plan.planType === "pace";
  const checks = [
    !number && "The NDIS number is missing. Claims cannot be matched without it.",
    !client.lastName && "The surname is missing.",
    !client.dateOfBirth && "The date of birth is missing. The NDIA matches participants by number, surname and date of birth.",
    !plan.consentOn && "No consent is recorded for your organisation to see this plan.",
    plan.endDate < today ? `These dates ended on ${showDate(plan.endDate)}. ${pace ? "Check the participant's current funding period." : "Ask for the new plan before claiming."}` : plan.endDate <= addDays(today, 60) && `These dates end on ${showDate(plan.endDate)}. Ask about the next plan.`,
  ].filter(Boolean) as string[];
  const facts: [string, React.ReactNode][] = [
    ["Plan type", plan.planType ? (pace ? "PACE, plan for life" : "SAP") : null], ...(pace ? [] : [["Plan number", plan.planNumber] as [string, React.ReactNode]]),
    ["Dates", `${showDate(plan.startDate)} to ${showDate(plan.endDate)}`], ["First plan started", plan.firstStartDate && showDate(plan.firstStartDate)], ["NDIS number", number],
    ["Management", MANAGED[plan.managementType]], ["Plan manager", plan.planManagerName], ["Consent given", plan.consentOn && showDate(plan.consentOn)],
    ["Nominee", plan.nomineeName ? <>{plan.nomineeName}{plan.nomineeContact && <span className="block text-sm font-normal text-muted-foreground">{plan.nomineeContact}</span>}</> : "No nominee"],
  ];
  const goals = plan.planGoals ?? [];
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div><CardTitle className="flex items-center gap-2">NDIS plan <Badge variant="outline">{PLAN_STATUS[plan.status]}</Badge></CardTitle><CardDescription>Entered by your office. Check it against the NDIS portal.</CardDescription></div>
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}><Pencil className="mr-1.5 h-4 w-4" />Edit plan</Button>
      </CardHeader>
      <CardContent className="space-y-5">
        {checks.length > 0 && <ul className="space-y-1 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm dark:bg-amber-500/10">{checks.map((c) => <li key={c} className="flex gap-2"><CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />{c}</li>)}</ul>}
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{facts.map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-sm text-muted-foreground">{k}</dt><dd className="break-words font-medium">{v || <span className="font-normal text-muted-foreground">Not set</span>}</dd></div>)}</dl>
        <section><h3 className="font-semibold">Plan goals</h3>
          {goals.length === 0 ? <p className="text-sm text-muted-foreground">No goals recorded.</p> : (Object.keys(TERMS) as Goal["term"][]).filter((t) => goals.some((g) => g.term === t)).map((t) => <div key={t} className="mt-2"><p className="text-sm text-muted-foreground">{TERMS[t]}</p><ul className="ml-5 list-disc text-sm">{goals.filter((g) => g.term === t).map((g, i) => <li key={i} className="break-words">{g.text}</li>)}</ul></div>)}
        </section>
      </CardContent>
      {editing && <PlanDialog plan={plan} onClose={() => setEditing(false)} onSave={async (p) => { await onSave(p); setEditing(false); }} />}
    </Card>
  );
}

function PlanDialog({ plan, onClose, onSave }: { plan: ParticipantPlan; onClose: () => void; onSave: (p: Partial<ParticipantPlan>) => Promise<void> }) {
  const [v, setV] = useState({
    planType: plan.planType ?? "", planNumber: plan.planNumber ?? "", startDate: plan.startDate, endDate: plan.endDate, firstStartDate: plan.firstStartDate ?? "", ndisNumber: plan.ndisNumber ?? "", managementType: plan.managementType, status: plan.status,
    planManagerName: plan.planManagerName ?? "", nomineeName: plan.nomineeName ?? "", nomineeContact: plan.nomineeContact ?? "", consentOn: plan.consentOn ?? "",
  });
  const [goals, setGoals] = useState<Goal[]>(plan.planGoals ?? []);
  const terms: Goal["term"][] = v.planType === "pace" ? ["active"] : ["short", "long"];
  const text = (k: keyof typeof v, label: string, type = "text") => <div><Label htmlFor={`np-${k}`}>{label}</Label><Input id={`np-${k}`} type={type} maxLength={type === "text" ? 120 : undefined} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>;
  const pick = (k: keyof typeof v, label: string, options: [string, string][]) => <div><Label htmlFor={`np-${k}`}>{label}</Label><select id={`np-${k}`} className={select} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })}>{options.map(([o, l]) => <option key={o} value={o}>{l}</option>)}</select></div>;
  const datesOk = !!v.startDate && v.endDate >= v.startDate;
  return (
    <FormDialog title="Edit NDIS plan" save="Save" ready={datesOk} onClose={onClose}
      onSave={() => onSave({ ...v, planType: (v.planType || null) as ParticipantPlan["planType"], planNumber: v.planType === "pace" ? null : v.planNumber, planGoals: goals.map((g) => ({ term: terms.includes(g.term) ? g.term : terms[0], text: g.text.trim() })).filter((g) => g.text) } as Partial<ParticipantPlan>)}>
      <div className="grid gap-4 sm:grid-cols-2">
        {pick("planType", "Plan type", [["", "Not set"], ["pace", "PACE"], ["sap", "SAP"]])}
        {v.planType !== "pace" && text("planNumber", "Plan number")}
        {text("startDate", "Start date", "date")}{text("endDate", "End date", "date")}
        {text("firstStartDate", "First plan started", "date")}{text("ndisNumber", "NDIS number")}
        {pick("managementType", "Management", Object.entries(MANAGED))}{text("planManagerName", "Plan manager")}
        {text("nomineeName", "Nominee")}{text("nomineeContact", "Nominee's phone or email")}
        {text("consentOn", "Consent given on", "date")}{pick("status", "Status", Object.entries(PLAN_STATUS))}
      </div>
      {!datesOk && <p className="text-sm text-destructive">The end date must be after the start date.</p>}
      <fieldset className="space-y-2"><legend className="text-sm font-medium">Plan goals</legend>
        {goals.map((g, i) => <div key={i} className="flex gap-2">
          {terms.length > 1 && <select aria-label={`Term of goal ${i + 1}`} className={`${select} w-32 shrink-0`} value={terms.includes(g.term) ? g.term : terms[0]} onChange={(e) => setGoals(goals.map((x, j) => (j === i ? { ...x, term: e.target.value as Goal["term"] } : x)))}>{terms.map((t) => <option key={t} value={t}>{TERMS[t]}</option>)}</select>}
          <Input aria-label={`Goal ${i + 1}`} maxLength={500} value={g.text} onChange={(e) => setGoals(goals.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
          <Button type="button" size="icon" variant="ghost" aria-label={`Remove goal ${i + 1}`} onClick={() => setGoals(goals.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
        </div>)}
        <Button type="button" size="sm" variant="outline" onClick={() => setGoals([...goals, { term: terms[0], text: "" }])}><Plus className="mr-1 h-4 w-4" />Add goal</Button>
      </fieldset>
    </FormDialog>
  );
}

type Claim = Omit<ClaimRow, "ndis_number"> & { id: string; imported_at: string };
const LOOK = { paid: ["Paid", "secondary"], rejected: ["Rejected", "destructive"], pending: ["Pending", "outline"], cancelled: ["Cancelled", "outline"] } as const;
const PAGE = 20;

/** Payment claims from results files downloaded from the NDIS portal. */
export function NdisClaims({ clientId }: { clientId: string }) {
  const { org } = useOrganisation();
  const [rows, setRows] = useState<Claim[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [detail, setDetail] = useState<Claim | null>(null);
  const [importing, setImporting] = useState(false);
  const load = useCallback(async (from: number) => {
    try {
      const got = await must<Claim[]>(supabase.from("ndis_claims").select("*").eq("client_id", clientId).order("service_from", { ascending: false, nullsFirst: false }).order("id").range(from, from + PAGE));
      setMore(got.length > PAGE); setRows((r) => [...(from ? r ?? [] : []), ...got.slice(0, PAGE)]); setError(null);
    } catch (e) { setError(plainError(e)); }
  }, [clientId]);
  useEffect(() => { void load(0); }, [load]);
  const cash = (n: number | null) => (n === null ? "Not given" : money(n, org.currency));
  const dates = (c: Claim) => (c.service_from ? showDate(c.service_from) + (c.service_to && c.service_to !== c.service_from ? ` to ${showDate(c.service_to)}` : "") : "No date");
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div><CardTitle>Payment claims</CardTitle><CardDescription>From results files you download from the NDIS portal.</CardDescription></div>
        <Button size="sm" variant="outline" onClick={() => setImporting(true)}><FileUp className="mr-1.5 h-4 w-4" />Import results</Button>
      </CardHeader>
      <CardContent>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : !rows ? <p className="text-sm text-muted-foreground">Loading...</p> : rows.length === 0 ? <p className="text-sm text-muted-foreground">No claims imported for this client yet.</p> : (
          <ul className="divide-y">{rows.map((c) => (
            <li key={c.id}><button type="button" onClick={() => setDetail(c)} className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-left hover:bg-muted/40">
              <span className="min-w-0"><span className="flex flex-wrap items-center gap-2 font-medium">{c.claim_number}<Badge variant={LOOK[c.status][1]}>{LOOK[c.status][0]}</Badge></span><span className="block break-words text-sm text-muted-foreground">{c.support_item ?? "No item"}, {dates(c)}</span></span>
              <span className="tabular-nums font-medium">{cash(c.claimed ?? c.paid)}</span>
            </button></li>
          ))}</ul>
        )}
        {more && <Button variant="outline" size="sm" className="mt-3" onClick={() => void load(rows!.length)}>Load more</Button>}
      </CardContent>
      {detail && (
        <Dialog open onOpenChange={(o) => !o && setDetail(null)}><DialogContent>
          <DialogHeader><DialogTitle className="flex items-center gap-2">Claim {detail.claim_number}<Badge variant={LOOK[detail.status][1]}>{LOOK[detail.status][0]}</Badge></DialogTitle><DialogDescription>{dates(detail)}</DialogDescription></DialogHeader>
          {detail.status === "rejected" && <div className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"><p className="font-medium">{detail.reason ?? "No reason was given"}{detail.reason_code ? ` (${detail.reason_code})` : ""}</p><p>{claimAdvice(detail.reason)}</p></div>}
          <dl className="grid grid-cols-2 gap-4 text-sm">{([["Claimed", cash(detail.claimed)], ["Paid", cash(detail.paid)], ["Support item", detail.support_item], ["Invoice", detail.invoice_number], ["Tax code", detail.tax_code], ["Imported", showDate(detail.imported_at.slice(0, 10))]] as const).map(([k, val]) => <div key={k} className="min-w-0"><dt className="text-muted-foreground">{k}</dt><dd className="break-words font-medium">{val || "Not given"}</dd></div>)}</dl>
        </DialogContent></Dialog>
      )}
      {importing && <ImportClaims onClose={() => setImporting(false)} onDone={() => { setImporting(false); void load(0); }} />}
    </Card>
  );
}

function ImportClaims({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; parsed: ClaimFile } | null>(null);
  const [tooBig, setTooBig] = useState(false);
  const counts = useMemo(() => { const n = { paid: 0, rejected: 0, pending: 0, cancelled: 0 }; file?.parsed.rows.forEach((r) => n[r.status]++); return n; }, [file]);
  const p = file?.parsed;
  return (
    <FormDialog title="Import payment results" hint="Download the results as CSV from the NDIS portal. Claims are matched to clients by NDIS number, so one file can cover everyone." save={p?.rows.length ? `Import ${p.rows.length}` : "Import"} ready={!!p?.rows.length} onClose={onClose}
      onSave={async () => {
        let saved = 0; const unmatched = new Set<string>();
        for (let i = 0; i < p!.rows.length; i += 1000) { const r = await must<{ saved: number; unmatched: string[] }>(supabase.rpc("import_ndis_claims", { p: p!.rows.slice(i, i + 1000) })); saved += r.saved; r.unmatched.forEach((u) => unmatched.add(u)); }
        toast({ title: `${saved} claim${saved === 1 ? "" : "s"} imported`, description: unmatched.size ? `No client has these NDIS numbers: ${[...unmatched].slice(0, 5).join(", ")}${unmatched.size > 5 ? ` and ${unmatched.size - 5} more` : ""}.` : undefined });
        onDone();
      }}>
      <input ref={input} type="file" accept=".csv,text/csv" className="hidden" aria-label="Results file" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; setTooBig(f.size > 5e6); setFile(f.size > 5e6 ? null : { name: f.name, parsed: parseClaims(await f.text()) }); }} />
      <Button type="button" variant="outline" onClick={() => input.current?.click()}><FileUp className="mr-1.5 h-4 w-4" />{file ? "Choose another file" : "Choose a file"}</Button>
      {tooBig && <p className="text-sm text-destructive">Files can be up to 5 MB.</p>}
      {file && p && <div className="space-y-1 text-sm"><p className="break-words font-medium">{file.name}</p>
        {p.missing.length > 0 ? <p className="text-destructive">This file has no column for the {p.missing.join(" or ")}. Check it is the payment results file.</p> : <p>{counts.paid} paid, {counts.rejected} rejected, {counts.pending} pending, {counts.cancelled} cancelled.</p>}
        {p.skipped.length > 0 && <p className="text-muted-foreground">{p.skipped.length} line{p.skipped.length === 1 ? "" : "s"} left out: {p.skipped.slice(0, 3).map((s) => `line ${s.line} has ${s.why}`).join("; ")}{p.skipped.length > 3 ? " and more" : ""}.</p>}</div>}
    </FormDialog>
  );
}
