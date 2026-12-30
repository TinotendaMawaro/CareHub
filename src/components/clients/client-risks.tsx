"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleDashed, FileUp, History, Pencil, ShieldAlert } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import { UploadReview } from "@/components/documents/upload-review";
import { PickMany } from "@/components/matching/match-bits";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { useClientDocuments, useDocumentTypes } from "@/hooks/use-client-documents";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { DOC_ACCEPT, ymdIn } from "@/lib/documents";
import { formatWhen } from "@/lib/format";
import { riskApi, type RiskChange } from "@/lib/risk-api";
import { RISK_FIELDS, RISK_GROUPS, RISK_LABEL, bmi, bmiBand, riskAlerts, type Alert, type RiskField, type RiskRow } from "@/lib/risk-rules";
import { cn } from "@/lib/utils";

const LEVEL = ["", "Very low", "Low", "Moderate", "High", "Severe"];
const TONE = ["", "bg-emerald-600 text-white border-emerald-600", "bg-emerald-600 text-white border-emerald-600", "bg-amber-400 text-black border-amber-400", "bg-orange-500 text-black border-orange-500", "bg-red-600 text-white border-red-600"];
type Data = Awaited<ReturnType<typeof riskApi.load>>;

/** How serious each risk is, held up against the documents that should be managing it. */
export function ClientRisks({ clientId, clientName }: { clientId: string; clientName: string }) {
  const { org } = useOrganisation();
  const { isAdmin } = useAuth();
  const { toast } = useToast();
  const { types } = useDocumentTypes();
  const { docs, reload: reloadDocs } = useClientDocuments(clientId);
  const today = ymdIn(new Date(), org.timezone);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<RiskField | null>(null);
  const [body, setBody] = useState(false);
  const [rules, setRules] = useState(false);
  const [log, setLog] = useState<RiskChange[] | null>(null);
  const [upload, setUpload] = useState<{ files: File[]; type: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null), wanted = useRef("");
  const load = useCallback(() => riskApi.load(clientId).then((d) => { setData(d); setError(null); }, (e) => setError(plainError(e))), [clientId]);
  useEffect(() => { void load(); }, [load]);

  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  if (!data) return <p className="p-6 text-sm text-muted-foreground">Loading...</p>;
  const typeName = new Map(data.types.map((t) => [t.id, t.name]));
  const alerts = riskAlerts(data.rows, data.body, data.rules, data.docs, today);
  const done = RISK_FIELDS.length + 1 - alerts.blank.length;
  const row = (k: string) => data.rows.find((r) => r.field === k);
  const score = async (f: RiskField, n: number) => {
    const before = data;
    setData({ ...data, rows: [...data.rows.filter((r) => r.field !== f.key), { field: f.key, score: n, note: row(f.key)?.note ?? null, updated_at: new Date().toISOString() }] });
    try { await riskApi.save(clientId, f.key, n, row(f.key)?.note ?? null); if (log) setLog(await riskApi.history(clientId)); }
    catch (e) { setData(before); toast({ title: "Could not save the score", description: plainError(e), variant: "destructive" }); }
  };
  const bucket = (title: string, hint: string, icon: React.ReactNode, list: Alert[], empty: string, tone: string) => (
    <Card className={cn("p-4", list.length > 0 && tone)}>
      <h3 className="flex items-center gap-2 font-semibold">{icon}{title}<span className="ml-auto text-lg tabular-nums">{list.length}</span></h3>
      <p className="text-xs text-muted-foreground">{hint}</p>
      {list.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">{empty}</p> : (
        <ul className="mt-3 space-y-3">{list.map((a) => (
          <li key={a.field} className="text-sm">
            <p className="font-medium">{a.label}{a.score ? <span className="font-normal text-muted-foreground"> scored {a.score}</span> : null}</p>
            <div className="mt-1 flex flex-wrap gap-1.5">{a.missing.map((m) => <Button key={m.type_id} size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal py-1 text-left" onClick={() => { wanted.current = m.type_id; picker.current?.click(); }}><FileUp className="mr-1.5 h-3.5 w-3.5 shrink-0" />{m.expired ? "Replace expired" : "Add"} {typeName.get(m.type_id) ?? "document"}</Button>)}</div>
          </li>
        ))}</ul>
      )}
    </Card>
  );

  return (
    <div className="space-y-4">
      <input ref={picker} type="file" multiple accept={DOC_ACCEPT} className="hidden" aria-label="Choose documents" onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; if (files.length) setUpload({ files, type: wanted.current }); }} />
      <div className="grid items-start gap-4 lg:grid-cols-3">
        {bucket("Act now", "Severe, with no current document managing it.", <ShieldAlert className="h-5 w-5 text-red-600" />, alerts.now, "Nothing here.", "border-red-300 dark:border-red-900")}
        {bucket("Watch", "High or severe, with some documents missing.", <AlertTriangle className="h-5 w-5 text-amber-600" />, alerts.watch, "Nothing here.", "border-amber-300 dark:border-amber-900")}
        <Card className="p-4">
          <h3 className="flex items-center gap-2 font-semibold"><CircleDashed className="h-5 w-5 text-muted-foreground" />Not scored yet<span className="ml-auto text-lg tabular-nums">{alerts.blank.length}</span></h3>
          <p className="text-xs text-muted-foreground">{done} of {RISK_FIELDS.length + 1} done.</p>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full rounded-full bg-primary" style={{ width: `${(done / (RISK_FIELDS.length + 1)) * 100}%` }} /></div>
          <p className="mt-3 text-sm text-muted-foreground">{alerts.blank.length === 0 ? <span className="flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-emerald-600" />Everything has been looked at.</span> : `${alerts.blank.slice(0, 3).map((b) => b.label).join(", ")}${alerts.blank.length > 3 ? ` and ${alerts.blank.length - 3} more` : ""}`}</p>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div><CardTitle>Risk scores</CardTitle><CardDescription>1 is very low, 5 is severe. Scores save as you choose them.</CardDescription></div>
          <div className="flex flex-wrap gap-2">
            {isAdmin && <Button size="sm" variant="outline" onClick={() => setRules(true)}>Required documents</Button>}
            <Button size="sm" variant="outline" aria-expanded={!!log} onClick={async () => { if (log) return setLog(null); try { setLog(await riskApi.history(clientId)); } catch (e) { toast({ title: "Could not load the history", description: plainError(e), variant: "destructive" }); } }}><History className="mr-1.5 h-4 w-4" />History</Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {log && (
            <div className="max-h-72 overflow-y-auto rounded-md border p-3">
              {log.length === 0 ? <p className="text-sm text-muted-foreground">No scores have been changed yet.</p> : <ol className="space-y-2 text-sm">{log.map((h) => <li key={h.id}><b className="font-medium">{RISK_LABEL.get(h.field) ?? h.field}</b>: {h.score ? `${h.score}, ${LEVEL[h.score].toLowerCase()}` : "cleared"}{h.note && <span className="block">{h.note}</span>}<span className="block text-xs text-muted-foreground">{h.who}, {formatWhen(h.at, org.timezone)}</span></li>)}</ol>}
            </div>
          )}
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm">
            {data.body ? <p><b className="font-semibold tabular-nums">BMI {bmi(data.body)}</b>, {bmiBand(data.body.weight_kg / (data.body.height_cm / 100) ** 2).toLowerCase()}<span className="block text-xs text-muted-foreground">{data.body.height_cm} cm, {data.body.weight_kg} kg, measured {showDate(data.body.measured_on)}</span></p> : <p className="text-muted-foreground">Height and weight are not recorded.</p>}
            <Button size="sm" variant="outline" onClick={() => setBody(true)}><Pencil className="mr-1.5 h-3.5 w-3.5" />{data.body ? "Update" : "Add"} height and weight</Button>
          </section>
          {RISK_GROUPS.map((g) => (
            <section key={g.name}>
              <h3 className="border-b pb-1.5 text-sm font-semibold">{g.name}</h3>
              <ul className="divide-y">{g.fields.map((f) => {
                const r = row(f.key);
                return (
                  <li key={f.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                    <div className="min-w-[12rem] flex-1 text-sm"><p className="font-medium">{f.label}</p><p className="text-xs text-muted-foreground">1: {f.low}. 5: {f.high}.</p>{r?.note && <p className="mt-1 whitespace-pre-wrap break-words">{r.note}</p>}</div>
                    <div className="flex items-center gap-1" role="radiogroup" aria-label={f.label}>
                      {[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" role="radio" aria-checked={r?.score === n} aria-label={`${n}, ${LEVEL[n].toLowerCase()}`} title={LEVEL[n]} onClick={() => void score(f, n)} className={cn("h-9 w-9 rounded-md border text-sm font-medium tabular-nums transition-colors", r?.score === n ? TONE[n] : "hover:bg-accent")}>{n}</button>)}
                      <Button size="icon" variant="ghost" disabled={!r} aria-label={`Note for ${f.label}`} onClick={() => setEdit(f)}><Pencil className="h-4 w-4" /></Button>
                    </div>
                  </li>
                );
              })}</ul>
            </section>
          ))}
        </CardContent>
      </Card>

      {edit && row(edit.key) && <NoteDialog clientId={clientId} field={edit} row={row(edit.key)!} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load(); }} />}
      {body && <BodyDialog clientId={clientId} body={data.body} today={today} onClose={() => setBody(false)} onSaved={() => { setBody(false); void load(); }} />}
      {rules && <RulesDialog data={data} onClose={() => setRules(false)} onSaved={() => { setRules(false); void load(); }} />}
      {upload && <UploadReview clientId={clientId} clientName={clientName} files={upload.files} presetTypeId={upload.type} types={types} docs={docs} onClose={() => setUpload(null)} onDone={() => { void reloadDocs(); void load(); }} />}
    </div>
  );
}

function NoteDialog({ clientId, field, row, onClose, onSaved }: { clientId: string; field: RiskField; row: RiskRow; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [note, setNote] = useState(row.note ?? "");
  return (
    <FormDialog title={field.label} hint={`Scored ${row.score}, ${LEVEL[row.score].toLowerCase()}.`} save="Save note" onClose={onClose} onSave={async () => { await riskApi.save(clientId, field.key, row.score, note.trim() || null); onSaved(); }}>
      <div><Label htmlFor="rk-note">Note</Label><Textarea id="rk-note" rows={4} maxLength={1000} placeholder="What happens, and what helps" value={note} onChange={(e) => setNote(e.target.value)} /></div>
      <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" onClick={async () => { try { await riskApi.clear(clientId, field.key); onSaved(); } catch (e) { toast({ title: "Could not clear it", description: plainError(e), variant: "destructive" }); } }}>Clear this score</Button>
    </FormDialog>
  );
}

function BodyDialog({ clientId, body, today, onClose, onSaved }: { clientId: string; body: Data["body"]; today: string; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ h: body ? String(body.height_cm) : "", w: body ? String(body.weight_kg) : "", on: today });
  const h = Number(v.h), w = Number(v.w), ok = h >= 30 && h <= 250 && w >= 1 && w <= 400;
  return (
    <FormDialog title="Height and weight" save="Save" ready={ok && !!v.on && v.on <= today} onClose={onClose} onSave={async () => { await riskApi.saveBody(clientId, { height_cm: h, weight_kg: w, measured_on: v.on }); onSaved(); }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <div><Label htmlFor="bd-h">Height (cm)</Label><Input id="bd-h" type="number" step="0.1" min={30} max={250} autoFocus value={v.h} onChange={(e) => setV({ ...v, h: e.target.value })} /></div>
        <div><Label htmlFor="bd-w">Weight (kg)</Label><Input id="bd-w" type="number" step="0.1" min={1} max={400} value={v.w} onChange={(e) => setV({ ...v, w: e.target.value })} /></div>
        <div><Label htmlFor="bd-on">Measured on</Label><Input id="bd-on" type="date" max={today} value={v.on} onChange={(e) => setV({ ...v, on: e.target.value })} /></div>
      </div>
      {ok && <p className="text-sm">BMI {bmi({ height_cm: h, weight_kg: w })}, {bmiBand(w / (h / 100) ** 2).toLowerCase()}. <span className="text-muted-foreground">These bands are for adults.</span></p>}
    </FormDialog>
  );
}

function RulesDialog({ data, onClose, onSaved }: { data: Data; onClose: () => void; onSaved: () => void }) {
  const [field, setField] = useState(RISK_FIELDS[0].key);
  const before = (k: string) => data.rules.filter((r) => r.field === k).map((r) => r.type_id);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  return (
    <FormDialog title="Required documents" hint="Which documents show a high or severe risk is being managed. This applies to every client." save="Save" onClose={onClose}
      onSave={async () => { for (const [k, ids] of Object.entries(picked)) await riskApi.setRules(k, before(k), ids); onSaved(); }}>
      <div><Label htmlFor="rr-field">Risk</Label><select id="rr-field" className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={field} onChange={(e) => setField(e.target.value)}>{[...RISK_LABEL].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      <PickMany key={field} label="Documents" items={data.types} value={picked[field] ?? before(field)} onChange={(ids) => setPicked({ ...picked, [field]: ids })} empty="No client document types yet." />
    </FormDialog>
  );
}
