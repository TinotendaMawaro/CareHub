"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CarFront, CheckCircle2, Gauge, Pencil, Plus, Trash2, Wrench, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { askConfirm } from "@/components/ui/ask";

export type Vehicle = { id: string; rego: string; description: string | null; rego_expiry: string | null; service_due: string | null; active: boolean };
type Draft = { rego: string; description: string; rego_expiry: string; service_due: string };
const EMPTY: Draft = { rego: "", description: "", rego_expiry: "", service_due: "" };

const daysTo = (d: string | null) => (d ? Math.round((new Date(`${d}T12:00:00`).getTime() - Date.now()) / 86_400_000) : null);

/** Due-date state for registration and servicing: overdue is red, inside a month amber. */
function Due({ label, date, icon: Icon }: { label: string; date: string | null; icon: React.ElementType }) {
  const n = daysTo(date);
  if (n == null) return <span className="text-xs text-muted-foreground">{label}: not set</span>;
  const tone = n < 0 ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200" : n <= 30 ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100" : "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200";
  const when = new Date(`${date}T12:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", tone)}>
      <Icon className="h-3 w-3" />{label} {n < 0 ? `overdue since ${when}` : n === 0 ? "due today" : n <= 30 ? `due in ${n} day${n === 1 ? "" : "s"}` : when}
    </span>
  );
}

/**
 * Company vehicles and how trips are logged. Staff pick a fleet vehicle in the app; those trips are
 * not paid back, and an unregistered vehicle can't be logged at all.
 */
export function FleetCard({ readOnly }: { readOnly: boolean }) {
  const { org, save } = useOrganisation();
  const { toast } = useToast();
  const [list, setList] = useState<Vehicle[] | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("vehicles").select("*").eq("active", true).order("rego");
    setList(error ? [] : (data as Vehicle[]));
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try { await fn(); toast({ title: label }); await load(); }
    catch (e) { toast({ title: "Could not save", description: e instanceof Error ? e.message : String(e), variant: "destructive" }); }
    finally { setBusy(false); }
  }

  const row = (d: Draft) => ({
    rego: d.rego.trim().toUpperCase(), description: d.description.trim() || null,
    rego_expiry: d.rego_expiry || null, service_due: d.service_due || null,
  });
  const submit = () => run(editing ? "Vehicle updated" : `${draft.rego.trim().toUpperCase()} added`, async () => {
    const r = row(draft);
    const { error } = editing
      ? await supabase.from("vehicles").update(r).eq("id", editing)
      : await supabase.from("vehicles").insert(r);
    if (error) throw new Error(/vehicles_rego_uq|duplicate/.test(error.message) ? "That registration is already in the fleet" : error.message);
    setDraft(EMPTY); setEditing(null);
  });

  const alerts = (list ?? []).filter((v) => { const a = daysTo(v.rego_expiry), b = daysTo(v.service_due); return (a != null && a <= 30) || (b != null && b <= 30); }).length;

  return (
    <Card className="mt-4" id="vehicles">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><CarFront className="h-5 w-5 text-primary" />Travel and company vehicles</CardTitle>
        <CardDescription>
          Trips in a company vehicle aren&apos;t paid back to staff (own-car trips are, at the rate on the Payroll tab). A vehicle whose registration has run out can&apos;t be logged, so nobody drives it with clients by mistake.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <label className="flex items-start justify-between gap-4 rounded-xl border p-3">
          <span><span className="flex items-center gap-1.5 text-sm font-medium"><Gauge className="h-4 w-4" />Odometer readings for every trip</span>
            <span className="block text-xs text-muted-foreground">Staff enter the reading at the start and end; the distance is worked out from them. Good for vehicle logbooks and audits.</span></span>
          <Switch checked={org.tripOdometerRequired} disabled={readOnly}
            onCheckedChange={(v) => void save({ tripOdometerRequired: v }).then(() => toast({ title: v ? "Odometer readings required" : "Odometer readings optional" }))
              .catch((e) => toast({ title: "Could not save", description: e.message, variant: "destructive" }))} aria-label="Odometer readings for every trip" />
        </label>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold">Fleet {list ? `(${list.length})` : ""}</p>
            {alerts > 0 && <span className="flex items-center gap-1 text-xs font-medium text-amber-700"><AlertTriangle className="h-3.5 w-3.5" />{alerts} need{alerts === 1 ? "s" : ""} attention</span>}
          </div>
          {list && list.length === 0 && <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">No company vehicles yet. Staff log every trip as their own car.</p>}
          <ul className="divide-y rounded-lg border">
            {(list ?? []).map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 p-3">
                <span className="rounded-md border-2 border-foreground/80 px-1.5 font-mono text-sm font-bold tracking-wider">{v.rego}</span>
                <span className="min-w-0 flex-1 truncate text-sm">{v.description ?? <span className="text-muted-foreground">No description</span>}</span>
                <Due label="Rego" date={v.rego_expiry} icon={CheckCircle2} />
                <Due label="Service" date={v.service_due} icon={Wrench} />
                {!readOnly && (
                  <span className="flex">
                    <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Edit ${v.rego}`} disabled={busy}
                      onClick={() => { setEditing(v.id); setDraft({ rego: v.rego, description: v.description ?? "", rego_expiry: v.rego_expiry ?? "", service_due: v.service_due ?? "" }); }}><Pencil className="h-4 w-4" /></Button>
                    <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Remove ${v.rego}`} disabled={busy}
                      onClick={async () => await askConfirm(`Remove ${v.rego} from the fleet? Past trips keep it.`) && run(`${v.rego} removed`, async () => {
                        const { error } = await supabase.from("vehicles").update({ active: false }).eq("id", v.id);
                        if (error) throw new Error(error.message);
                      })}><Trash2 className="h-4 w-4" /></Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>

        {!readOnly && (
          <div className="grid gap-2 rounded-xl border bg-muted/20 p-3 sm:grid-cols-[8rem_1fr_9.5rem_9.5rem_auto] sm:items-end">
            <div><Label className="text-xs" htmlFor="v-rego">Registration</Label><Input id="v-rego" className="font-mono uppercase" maxLength={12} value={draft.rego} onChange={(e) => setDraft({ ...draft, rego: e.target.value })} placeholder="ABC123" /></div>
            <div><Label className="text-xs" htmlFor="v-desc">Description</Label><Input id="v-desc" maxLength={80} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="White Hiace, wheelchair access" /></div>
            <div><Label className="text-xs" htmlFor="v-rexp">Rego expires</Label><Input id="v-rexp" type="date" value={draft.rego_expiry} onChange={(e) => setDraft({ ...draft, rego_expiry: e.target.value })} /></div>
            <div><Label className="text-xs" htmlFor="v-svc">Service due</Label><Input id="v-svc" type="date" value={draft.service_due} onChange={(e) => setDraft({ ...draft, service_due: e.target.value })} /></div>
            <div className="flex gap-1">
              <Button disabled={busy || draft.rego.trim().length < 2} onClick={() => void submit()}>{editing ? "Save" : <><Plus className="mr-1 h-4 w-4" />Add</>}</Button>
              {editing && <Button variant="ghost" size="icon" aria-label="Stop editing" onClick={() => { setEditing(null); setDraft(EMPTY); }}><X className="h-4 w-4" /></Button>}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
