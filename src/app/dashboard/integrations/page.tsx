"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowRightLeft, CheckCircle2, History, Link2, Loader2, Plug, Send, Unlink, UserPlus, Users } from "lucide-react";
import { XeroCard, useXeroStatus } from "@/components/settings/xero-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/use-auth";
import { useOrganisation } from "@/hooks/use-organisation";
import { usePayPeriods } from "@/hooks/use-timesheets";
import { useToast } from "@/hooks/use-toast";
import { apiJson } from "@/lib/api-fetch";
import { formatWhen } from "@/lib/format";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

const CATEGORY: Record<string, string> = {
  weekday_day: "Weekday daytime", weekday_evening: "Weekday evening", weekday_night: "Weekday night", saturday: "Saturday",
  sunday: "Sunday", public_holiday: "Public holiday", overtime: "Overtime", sleepover: "Sleepover (per night)",
  travel_time: "Travel time", km: "Kilometres (own car)",
};
const LEAVE = ["Annual leave", "Personal/carer's leave", "Sick leave", "Unpaid leave", "Other"];
const selectCls = "flex h-9 w-full rounded-md border border-input bg-background px-2 text-sm";

type Settings = { payroll_enabled: boolean; leave_sync: boolean; earnings_map: Record<string, string>; leave_map: Record<string, string> };
type PayItems = { earnings: { id: string; name: string; units: string | null; type: string }[]; leave: { id: string; name: string }[] };
type Remote = { id: string; name: string; email: string | null; active: boolean };
type Match = { local: { id: string; name: string; email: string | null; xeroId: string | null }; remote: Remote | null; how: "linked" | "email" | "name" | null };
type Matches = { matches: Match[]; unmatched: Remote[] };
type Preview = {
  period: { from: string; to: string };
  rows: { timesheet_id: string; name: string; status: string; units: { category: string; units: number }[]; unmapped: string[]; problem: string | null; sent_at: string | null }[];
};
type LogRow = { id: string; kind: string; action: string; label: string | null; message: string | null; created_at: string };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^(invalid|forbidden|not_found): /, "");
const post = <T,>(body: object) => apiJson<T>("/api/xero/payroll", { method: "POST", body: JSON.stringify(body) });

/** Xero in one place: the connection, account codes, contact and staff links, payroll and what was sent. */
export default function IntegrationsPage() {
  const { role } = useAuth();
  const { org } = useOrganisation();
  const { status, reload: reloadStatus } = useXeroStatus();
  const [settings, setSettings] = useState<Settings | null>(null);
  const isAdmin = role === "admin";

  const loadSettings = useCallback(async () => {
    const { data } = await supabase.from("xero_settings").select("payroll_enabled, leave_sync, earnings_map, leave_map").maybeSingle();
    setSettings((data as Settings | null) ?? { payroll_enabled: false, leave_sync: false, earnings_map: {}, leave_map: {} });
  }, []);
  useEffect(() => { void loadSettings(); }, [loadSettings]);

  const connected = !!status?.connected;
  const needsReconnect = connected && !!settings?.payroll_enabled && !status?.payroll_scopes;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="flex items-center gap-2 font-headline text-2xl font-bold tracking-tight sm:text-3xl"><Plug className="h-6 w-6 text-primary" />Integrations</h1>
        <p className="text-sm text-muted-foreground">Connect CareHub to Xero for invoices and payroll. Everything CareHub sends is listed under History.</p>
      </div>

      <XeroCard isAdmin={isAdmin} tz={org.timezone} />

      {needsReconnect && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1">Payroll is on, but the Xero connection was made before it was. Reconnect so Xero can grant access to employees, timesheets and pay items.</span>
          {isAdmin && <Button size="sm" onClick={async () => { const { url } = await apiJson<{ url: string }>("/api/xero/connect", { method: "POST", body: "{}" }); window.location.assign(url); }}>Reconnect Xero</Button>}
        </div>
      )}

      {connected && settings && (
        <Tabs defaultValue="accounting">
          <TabsList>
            <TabsTrigger value="accounting">Accounting</TabsTrigger>
            <TabsTrigger value="payroll">Payroll</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
          <TabsContent value="accounting" className="space-y-4">
            <AccountCodes isAdmin={isAdmin} />
            <LinkPeople kind="contact" isAdmin={isAdmin} />
          </TabsContent>
          <TabsContent value="payroll" className="space-y-4">
            <PayrollSettings settings={settings} isAdmin={isAdmin} ready={!needsReconnect} onSaved={async () => { await loadSettings(); await reloadStatus(); }} />
            {settings.payroll_enabled && !needsReconnect && (
              <>
                <LinkPeople kind="employee" isAdmin={isAdmin} />
                <SendTimesheets tz={org.timezone} />
              </>
            )}
          </TabsContent>
          <TabsContent value="history"><SyncHistory tz={org.timezone} /></TabsContent>
        </Tabs>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------- */

function AccountCodes({ isAdmin }: { isAdmin: boolean }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<{ family_key: string; label: string; xero_account_code: string | null }[] | null>(null);
  const [orgCode, setOrgCode] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const [{ data }, { data: o }] = await Promise.all([
        supabase.from("support_families").select("family_key, label, xero_account_code").order("label"),
        supabase.from("organisation").select("xero_account_code").maybeSingle(),
      ]);
      setRows(data ?? []);
      setOrgCode((o as { xero_account_code?: string | null } | null)?.xero_account_code ?? null);
    })();
  }, []);

  const save = async (key: string, value: string) => {
    const code = value.trim() || null;
    const { error } = await supabase.from("support_families").update({ xero_account_code: code }).eq("family_key", key);
    if (error) { toast({ title: "Could not save the account code", description: /check/.test(error.message) ? "Use up to 10 letters, numbers, dots or dashes." : error.message, variant: "destructive" }); return; }
    setRows((r) => r?.map((x) => (x.family_key === key ? { ...x, xero_account_code: code } : x)) ?? null);
    toast({ title: "Account code saved" });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Account codes</CardTitle>
        <CardDescription>Which Xero revenue account each kind of support is posted to. Blank uses the organisation&apos;s code{orgCode ? ` (${orgCode})` : ""} from Settings, Invoicing.</CardDescription>
      </CardHeader>
      <CardContent>
        {!rows ? <div className="h-24 animate-pulse rounded bg-muted" /> : (
          <div className="grid gap-2 sm:grid-cols-2">
            {rows.map((r) => (
              <label key={r.family_key} className="flex items-center gap-3 rounded-lg border p-2 text-sm">
                <span className="flex-1">{r.label}</span>
                <Input className="h-8 w-28" placeholder={orgCode ?? "e.g. 200"} defaultValue={r.xero_account_code ?? ""} disabled={!isAdmin} maxLength={10}
                  onBlur={(e) => { if ((e.target.value.trim() || null) !== r.xero_account_code) void save(r.family_key, e.target.value); }} />
              </label>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/* ---------------------------------------------------------------------------------------------- */

const HOW: Record<string, string> = { linked: "Linked", email: "Same email", name: "Same name" };

function LinkPeople({ kind, isAdmin }: { kind: "contact" | "employee"; isAdmin: boolean }) {
  const { toast } = useToast();
  const [data, setData] = useState<Matches | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const noun = kind === "contact" ? { one: "client", many: "Clients", xero: "Xero contact" } : { one: "staff member", many: "Staff", xero: "Xero employee" };

  const load = async () => {
    setLoading(true);
    try { setData(await post<Matches>({ action: kind === "contact" ? "contacts" : "employees" })); }
    catch (e) { toast({ title: `Could not read ${kind === "contact" ? "contacts" : "employees"} from Xero`, description: errText(e), variant: "destructive" }); }
    finally { setLoading(false); }
  };

  const link = async (localId: string, xeroId: string | null) => {
    setBusy(localId);
    const { error } = await supabase.rpc("xero_link", { p_kind: kind, p_id: localId, p_xero_id: xeroId });
    setBusy(null);
    if (error) { toast({ title: "Could not link", description: errText(error.message), variant: "destructive" }); return; }
    await load();
  };

  const suggested = data?.matches.filter((m) => m.remote && m.how !== "linked") ?? [];
  const linkAll = async () => {
    for (const m of suggested) {
      const { error } = await supabase.rpc("xero_link", { p_kind: kind, p_id: m.local.id, p_xero_id: m.remote!.id });
      if (error) toast({ title: `Could not link ${m.local.name}`, description: errText(error.message), variant: "destructive" });
    }
    await load();
  };

  const importChosen = async () => {
    setBusy("import");
    try {
      const r = await post<{ created: number }>({ action: "import_employees", ids: [...pick] });
      toast({ title: `${r.created} added as staff`, description: "They can sign in once you invite them from Staff." });
      setPick(new Set());
      await load();
    } catch (e) { toast({ title: "Import failed", description: errText(e), variant: "destructive" }); }
    finally { setBusy(null); }
  };

  const counts = useMemo(() => {
    const m = data?.matches ?? [];
    return { linked: m.filter((x) => x.how === "linked").length, suggested: suggested.length, none: m.filter((x) => !x.remote).length };
  }, [data, suggested.length]);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><Users className="h-4 w-4" />{noun.many} and Xero</CardTitle>
          <CardDescription>
            {kind === "contact"
              ? "Linked clients are invoiced to that exact Xero contact, so a renamed or duplicate contact never splits their history."
              : "Each staff member needs a link to their Xero employee before timesheets or leave can be sent."}
          </CardDescription>
        </div>
        <Button size="sm" variant="outline" onClick={load} disabled={loading}>
          {loading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <ArrowRightLeft className="mr-1.5 h-3.5 w-3.5" />}{data ? "Check again" : "Match with Xero"}
        </Button>
      </CardHeader>
      {data && (
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="secondary">{counts.linked} linked</Badge>
            <Badge variant="secondary">{counts.suggested} suggested</Badge>
            <Badge variant="secondary">{counts.none} no match</Badge>
            {isAdmin && suggested.length > 0 && <Button size="sm" onClick={linkAll}><Link2 className="mr-1.5 h-3.5 w-3.5" />Link all {suggested.length} suggestions</Button>}
          </div>
          <div className="max-h-[28rem] overflow-auto rounded-lg border">
            <Table>
              <TableHeader><TableRow><TableHead>{noun.many}</TableHead><TableHead>{noun.xero}</TableHead><TableHead className="w-40" /></TableRow></TableHeader>
              <TableBody>
                {data.matches.map((m) => (
                  <TableRow key={m.local.id}>
                    <TableCell><div className="font-medium">{m.local.name}</div><div className="text-xs text-muted-foreground">{m.local.email}</div></TableCell>
                    <TableCell>
                      {m.remote ? (
                        <div className="flex items-center gap-2">
                          <span>{m.remote.name}</span>
                          <Badge variant="outline" className={cn(m.how === "linked" && "border-emerald-300 text-emerald-700")}>{HOW[m.how!]}</Badge>
                          {!m.remote.active && <Badge variant="outline" className="border-amber-300 text-amber-800">Inactive</Badge>}
                        </div>
                      ) : isAdmin && data.unmatched.length ? (
                        <select className={selectCls} defaultValue="" aria-label={`${noun.xero} for ${m.local.name}`} onChange={(e) => e.target.value && link(m.local.id, e.target.value)}>
                          <option value="">Choose…</option>
                          {data.unmatched.map((r) => <option key={r.id} value={r.id}>{r.name}{r.email ? ` (${r.email})` : ""}</option>)}
                        </select>
                      ) : <span className="text-muted-foreground">Not in Xero</span>}
                    </TableCell>
                    <TableCell className="text-right">
                      {isAdmin && m.remote && (m.how === "linked"
                        ? <Button size="sm" variant="ghost" disabled={busy === m.local.id} onClick={() => link(m.local.id, null)}><Unlink className="mr-1 h-3.5 w-3.5" />Unlink</Button>
                        : <Button size="sm" variant="outline" disabled={busy === m.local.id} onClick={() => link(m.local.id, m.remote!.id)}><Link2 className="mr-1 h-3.5 w-3.5" />Link</Button>)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {kind === "employee" && isAdmin && data.unmatched.some((r) => r.active) && (
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">In Xero but not in CareHub</p>
                <Button size="sm" disabled={!pick.size || busy === "import"} onClick={importChosen}><UserPlus className="mr-1.5 h-3.5 w-3.5" />Add {pick.size || ""} as staff</Button>
              </div>
              <div className="grid gap-1 sm:grid-cols-2">
                {data.unmatched.filter((r) => r.active).map((r) => (
                  <label key={r.id} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={pick.has(r.id)} onCheckedChange={(v) => setPick((s) => { const n = new Set(s); if (v) n.add(r.id); else n.delete(r.id); return n; })} />
                    {r.name}<span className="text-xs text-muted-foreground">{r.email}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------------------------------------- */

function PayrollSettings({ settings, isAdmin, ready, onSaved }: { settings: Settings; isAdmin: boolean; ready: boolean; onSaved: () => Promise<void> }) {
  const { toast } = useToast();
  const [draft, setDraft] = useState(settings);
  const [items, setItems] = useState<PayItems | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(settings), [settings]);
  useEffect(() => {
    if (!settings.payroll_enabled || !ready) return;
    post<PayItems>({ action: "payitems" }).then(setItems).catch((e) => toast({ title: "Could not read pay items from Xero", description: errText(e), variant: "destructive" }));
  }, [settings.payroll_enabled, ready, toast]);

  const save = async (patch: Partial<Settings>) => {
    setSaving(true);
    const { error } = await supabase.rpc("save_xero_settings", { p: patch });
    setSaving(false);
    if (error) { toast({ title: "Could not save", description: errText(error.message), variant: "destructive" }); return false; }
    await onSaved();
    return true;
  };

  const dirty = JSON.stringify(draft.earnings_map) !== JSON.stringify(settings.earnings_map) || JSON.stringify(draft.leave_map) !== JSON.stringify(settings.leave_map);
  const mapped = Object.keys(CATEGORY).filter((c) => draft.earnings_map[c]).length;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Xero Payroll (Australia)</CardTitle>
        <CardDescription>Approved timesheets go to Xero as draft timesheets, broken into pay items, for your payroll team to check before the pay run. Approved leave can go across too.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <label className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <span><b>Use Xero Payroll</b><br /><span className="text-muted-foreground">Turning this on asks Xero for payroll access the next time you connect.</span></span>
          <Switch checked={settings.payroll_enabled} disabled={!isAdmin || saving} onCheckedChange={(v) => void save({ payroll_enabled: v, ...(v ? {} : { leave_sync: false }) })} />
        </label>

        {settings.payroll_enabled && ready && (
          !items ? <div className="h-32 animate-pulse rounded bg-muted" /> : (
            <>
              <div>
                <p className="mb-2 font-medium">Pay items <span className="font-normal text-muted-foreground">({mapped} of {Object.keys(CATEGORY).length} mapped)</span></p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {Object.entries(CATEGORY).map(([key, label]) => (
                    <label key={key} className="grid grid-cols-[1fr_1.4fr] items-center gap-2">
                      <span>{label}</span>
                      <select className={cn(selectCls, !draft.earnings_map[key] && "text-muted-foreground")} disabled={!isAdmin} value={draft.earnings_map[key] ?? ""}
                        onChange={(e) => setDraft((d) => ({ ...d, earnings_map: { ...d.earnings_map, [key]: e.target.value || undefined } as Record<string, string> }))}>
                        <option value="">Don&apos;t send</option>
                        {items.earnings.map((r) => <option key={r.id} value={r.id}>{r.name}{r.units ? ` (${r.units})` : ""}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">Allowance amounts, bonuses and one-off corrections aren&apos;t sent: add them in the pay run. Hours with no pay item hold that timesheet back.</p>
              </div>
              <div>
                <p className="mb-2 font-medium">Leave types</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {LEAVE.map((l) => (
                    <label key={l} className="grid grid-cols-[1fr_1.4fr] items-center gap-2">
                      <span>{l}</span>
                      <select className={selectCls} disabled={!isAdmin} value={draft.leave_map[l] ?? ""}
                        onChange={(e) => setDraft((d) => ({ ...d, leave_map: { ...d.leave_map, [l]: e.target.value || undefined } as Record<string, string> }))}>
                        <option value="">Don&apos;t send</option>
                        {items.leave.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
              </div>
              {isAdmin && dirty && (
                <Button disabled={saving} onClick={() => void save({ earnings_map: clean(draft.earnings_map), leave_map: clean(draft.leave_map) }).then((ok) => ok && toast({ title: "Payroll mapping saved" }))}>Save mapping</Button>
              )}
              <label className="flex items-center justify-between gap-3 rounded-lg border p-3">
                <span><b>Send approved leave to Xero</b><br /><span className="text-muted-foreground">Each morning, approved leave that is current or still to come is added to the employee&apos;s leave in Xero. Changes are updated; leave declined after it was sent is flagged in History for you to remove in Xero.</span></span>
                <Switch checked={settings.leave_sync} disabled={!isAdmin || saving} onCheckedChange={(v) => void save({ leave_sync: v })} />
              </label>
              {settings.leave_sync && (
                <Button variant="outline" size="sm" onClick={async () => {
                  try {
                    const r = await post<{ sent: number; updated: number; errors: number }>({ action: "leave" });
                    toast({ title: "Leave sent to Xero", description: `${r.sent} new, ${r.updated} updated${r.errors ? `, ${r.errors} need attention (see History)` : ""}.` });
                  } catch (e) { toast({ title: "Leave sync failed", description: errText(e), variant: "destructive" }); }
                }}><Send className="mr-1.5 h-3.5 w-3.5" />Send leave now</Button>
              )}
            </>
          )
        )}
      </CardContent>
    </Card>
  );
}

const clean = (m: Record<string, string | undefined>) => Object.fromEntries(Object.entries(m).filter(([, v]) => !!v)) as Record<string, string>;

/* ---------------------------------------------------------------------------------------------- */

function SendTimesheets({ tz }: { tz: string }) {
  const { toast } = useToast();
  const { periods } = usePayPeriods();
  const [period, setPeriod] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<{ name: string; ok: boolean; message: string }[] | null>(null);

  // the most recent period that has finished
  useEffect(() => {
    if (period || !periods.length) return;
    const today = new Date().toISOString().slice(0, 10);
    setPeriod((periods.find((p) => p.periodEnd < today) ?? periods[0]).id);
  }, [periods, period]);

  const load = useCallback(async () => {
    if (!period) return;
    setPreview(null); setResults(null);
    try {
      const p = await post<Preview>({ action: "preview", period });
      setPreview(p);
      setPick(new Set(p.rows.filter((r) => !r.problem).map((r) => r.timesheet_id)));
    } catch (e) { toast({ title: "Could not check timesheets", description: errText(e), variant: "destructive" }); setPreview({ period: { from: "", to: "" }, rows: [] }); }
  }, [period, toast]);
  useEffect(() => { void load(); }, [load]);

  const send = async () => {
    setBusy(true);
    try {
      const r = await post<{ results: { name: string; ok: boolean; message: string }[] }>({ action: "send_timesheets", period, ids: [...pick] });
      const ok = r.results.filter((x) => x.ok).length;
      toast({ title: `${ok} of ${r.results.length} timesheets in Xero`, description: ok === r.results.length ? "They're drafts: review and approve them in Xero." : "Some weren't accepted: see below.", variant: ok === r.results.length ? "default" : "destructive" });
      await load();
      setResults(r.results);
    } catch (e) { toast({ title: "Could not send", description: errText(e), variant: "destructive" }); }
    finally { setBusy(false); }
  };

  const hours = (r: Preview["rows"][number]) => r.units.filter((u) => u.category !== "km" && u.category !== "sleepover").reduce((a, u) => a + u.units, 0);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><Send className="h-4 w-4" />Send timesheets</CardTitle>
          <CardDescription>The pay period must match each employee&apos;s pay calendar in Xero. Sending again updates the draft until it&apos;s approved in Xero.</CardDescription>
        </div>
        <select aria-label="Pay period" className={cn(selectCls, "w-auto")} value={period} onChange={(e) => setPeriod(e.target.value)}>
          {periods.map((p) => <option key={p.id} value={p.id}>{p.periodStart} to {p.periodEnd}</option>)}
        </select>
      </CardHeader>
      <CardContent className="space-y-3">
        {!preview ? <div className="h-24 animate-pulse rounded bg-muted" /> : !preview.rows.length ? (
          <p className="text-sm text-muted-foreground">No hours in this pay period.</p>
        ) : (
          <>
            <div className="overflow-auto rounded-lg border">
              <Table>
                <TableHeader><TableRow><TableHead className="w-8" /><TableHead>Staff</TableHead><TableHead>Hours</TableHead><TableHead>Breakdown</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                <TableBody>
                  {preview.rows.map((r) => {
                    const by = new Map<string, number>();
                    for (const u of r.units) by.set(u.category, (by.get(u.category) ?? 0) + u.units);
                    return (
                      <TableRow key={r.timesheet_id} className={cn(r.problem && "opacity-70")}>
                        <TableCell><Checkbox disabled={!!r.problem} checked={pick.has(r.timesheet_id)} aria-label={`Send ${r.name}`}
                          onCheckedChange={(v) => setPick((s) => { const n = new Set(s); if (v) n.add(r.timesheet_id); else n.delete(r.timesheet_id); return n; })} /></TableCell>
                        <TableCell className="font-medium">{r.name}</TableCell>
                        <TableCell className="tabular-nums">{hours(r).toFixed(2)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {[...by].map(([c, n]) => <span key={c} className={cn("mr-2 whitespace-nowrap", r.unmapped.includes(c) && "font-medium text-amber-700")}>{CATEGORY[c] ?? c} {c === "km" ? `${n} km` : c === "sleepover" ? `×${n}` : `${n.toFixed(2)}h`}</span>)}
                        </TableCell>
                        <TableCell className="text-xs">
                          {r.problem ? <span className="text-amber-700">{r.problem}</span>
                            : r.sent_at ? <span className="flex items-center gap-1 text-emerald-700"><CheckCircle2 className="h-3 w-3" />Sent {formatWhen(r.sent_at, tz)}</span>
                            : <span className="text-muted-foreground">Ready</span>}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button disabled={busy || !pick.size} onClick={send}>{busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />}Send {pick.size} to Xero as drafts</Button>
              <span className="text-xs text-muted-foreground">Sent timesheets are marked exported here.</span>
            </div>
          </>
        )}
        {results && results.some((r) => !r.ok) && (
          <ul className="space-y-1 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950/30 dark:text-red-100">
            {results.filter((r) => !r.ok).map((r) => <li key={r.name}><b>{r.name}:</b> {r.message}</li>)}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/* ---------------------------------------------------------------------------------------------- */

const ACTION_TONE: Record<string, string> = { error: "border-red-300 text-red-700", created: "border-emerald-300 text-emerald-700", linked: "border-sky-300 text-sky-700" };
const KIND_LABEL: Record<string, string> = { invoice: "Invoice", timesheet: "Timesheet", leave: "Leave", employee: "Staff", contact: "Client", connection: "Connection" };

function SyncHistory({ tz }: { tz: string }) {
  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [kind, setKind] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  useEffect(() => {
    void (async () => {
      let q = supabase.from("xero_sync_log").select("id, kind, action, label, message, created_at").order("created_at", { ascending: false }).limit(200);
      if (kind) q = q.eq("kind", kind);
      if (errorsOnly) q = q.eq("action", "error");
      const { data } = await q;
      setRows((data as LogRow[]) ?? []);
    })();
  }, [kind, errorsOnly]);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3 space-y-0">
        <div><CardTitle className="flex items-center gap-2"><History className="h-4 w-4" />History</CardTitle><CardDescription>The last 200 things CareHub sent to or linked with Xero.</CardDescription></div>
        <div className="flex items-center gap-3">
          <select aria-label="Kind" className={cn(selectCls, "w-auto")} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Everything</option>
            {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <label className="flex items-center gap-2 text-sm"><Switch checked={errorsOnly} onCheckedChange={setErrorsOnly} />Problems only</label>
        </div>
      </CardHeader>
      <CardContent>
        {!rows ? <div className="h-24 animate-pulse rounded bg-muted" /> : !rows.length ? <p className="text-sm text-muted-foreground">Nothing yet.</p> : (
          <ul className="divide-y text-sm">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start gap-2 py-2">
                <span className="w-32 shrink-0 text-xs text-muted-foreground">{formatWhen(r.created_at, tz)}</span>
                <Badge variant="secondary">{KIND_LABEL[r.kind] ?? r.kind}</Badge>
                <Badge variant="outline" className={ACTION_TONE[r.action]}>{r.action}</Badge>
                <span className="flex-1">{r.label}{r.message && <span className="block text-xs text-muted-foreground">{r.message}</span>}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
