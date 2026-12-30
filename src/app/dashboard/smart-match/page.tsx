"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Download, GraduationCap, HandHeart, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { PickMany } from "@/components/matching/match-bits";
import { HELD_LABEL, HeldDialog, HeldMark } from "@/components/matching/staff-matching";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Pager, usePaged } from "@/components/ui/pager";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useCaregivers } from "@/hooks/use-caregivers";
import { useClients } from "@/hooks/use-clients";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { downloadCsv } from "@/lib/csv";
import { plainError } from "@/lib/document-files";
import { DOC_CATEGORIES, EXPIRING_SOON_DAYS, ymdIn } from "@/lib/documents";
import { heldState, matchApi, type HeldRow, type HeldState, type MatchSetup, type Qualification, type StaffDoc, type SupportNeed } from "@/lib/match-api";
import { addDays } from "@/lib/week";

const selectCls = "h-10 rounded-md border border-input bg-background px-3 text-sm";
const TABS = ["needs", "qualifications", "staff"];

export default function SmartMatchPage() {
  const { toast } = useToast();
  const router = useRouter(), pathname = usePathname(), asked = useSearchParams().get("tab") ?? "";
  const tab = TABS.includes(asked) ? asked : "needs";
  const { clients } = useClients();
  const [setup, setSetup] = useState<MatchSetup | null>(null);
  const [mayEdit, setMayEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [need, setNeed] = useState<SupportNeed | "new" | null>(null);
  const [qual, setQual] = useState<Qualification | "new" | null>(null);
  const load = useCallback(async () => {
    try { const [s, e] = await Promise.all([matchApi.setup(), matchApi.canEdit()]); setSetup(s); setMayEdit(!!e); setError(null); } catch (e) { setError(plainError(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const names = useMemo(() => new Map(clients.map((c) => [c.id, c.fullName])), [clients]);

  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  const qname = new Map((setup?.quals ?? []).map((q) => [q.id, q.name]));
  const remove = async (name: string, what: string, fn: () => Promise<unknown>) => {
    if (!(await confirmDialog({ title: `Remove "${name}"?`, description: what, confirmLabel: "Remove", destructive: true }))) return;
    try { await fn(); toast({ title: "Removed" }); await load(); } catch (e) { toast({ title: "Could not remove it", description: plainError(e), variant: "destructive" }); }
  };
  const tools = (name: string, edit: () => void, drop: () => void) => mayEdit && <span className="flex shrink-0"><Button size="icon" variant="ghost" aria-label={`Edit ${name}`} onClick={edit}><Pencil className="h-4 w-4" /></Button><Button size="icon" variant="ghost" aria-label={`Remove ${name}`} onClick={drop}><Trash2 className="h-4 w-4" /></Button></span>;

  return (
    <div className="space-y-5">
      <div><h1 className="font-headline text-3xl font-bold">Smart Match</h1><p className="text-muted-foreground">Say what each kind of support takes, and the right people come first on every shift.</p></div>
      {setup && !mayEdit && <p className="text-sm text-muted-foreground">An administrator sets up needs and qualifications.</p>}
      <Tabs value={tab} onValueChange={(v) => router.replace(`${pathname}?tab=${v}`, { scroll: false })} className="space-y-4">
        <TabsList><TabsTrigger value="needs">Support needs</TabsTrigger><TabsTrigger value="qualifications">Qualifications</TabsTrigger><TabsTrigger value="staff">Staff</TabsTrigger></TabsList>
        {!setup ? <p className="p-6 text-sm text-muted-foreground">Loading...</p> : <>
          <TabsContent value="needs" className="space-y-3">
            {mayEdit && <Button onClick={() => setNeed("new")}><Plus className="mr-1.5 h-4 w-4" />Add support need</Button>}
            {setup.needs.length === 0 ? <Card><EmptyState icon={<HandHeart className="h-10 w-10" />} title="No support needs yet" description="For example: PEG feeding, manual handling or epilepsy. Link each one to the qualifications staff must hold." /></Card> : (
              <div className="grid gap-3 md:grid-cols-2">{setup.needs.map((n) => {
                const people = setup.clientNeeds.filter((c) => c.need_id === n.id && names.has(c.client_id)), quals = setup.needQuals.filter((q) => q.need_id === n.id);
                return (
                  <Card key={n.id} className="p-4">
                    <div className="flex items-start justify-between gap-2"><div className="min-w-0"><h2 className="break-words font-semibold">{n.name}</h2>{n.description && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{n.description}</p>}</div>{tools(n.name, () => setNeed(n), () => void remove(n.name, "It is taken off every client who has it.", () => matchApi.removeNeed(n.id)))}</div>
                    <div className="mt-2 flex flex-wrap gap-1.5">{quals.length ? quals.map((q) => <Badge key={q.qualification_id} variant="secondary">{qname.get(q.qualification_id)}</Badge>) : <span className="text-sm text-amber-800 dark:text-amber-300">No qualifications linked, so it does not affect matching.</span>}</div>
                    <p className="mt-2 text-sm text-muted-foreground">{people.length === 0 ? "No clients" : people.slice(0, 4).map((p, i) => <span key={p.client_id}>{i > 0 && ", "}<Link className="hover:underline" href={`/dashboard/clients/${p.client_id}?tab=matching`}>{names.get(p.client_id)}</Link></span>)}{people.length > 4 && ` and ${people.length - 4} more`}</p>
                  </Card>
                );
              })}</div>
            )}
          </TabsContent>
          <TabsContent value="qualifications" className="space-y-3">
            {mayEdit && <Button onClick={() => setQual("new")}><Plus className="mr-1.5 h-4 w-4" />Add qualification</Button>}
            {setup.quals.length === 0 ? <Card><EmptyState icon={<GraduationCap className="h-10 w-10" />} title="No qualifications yet" /></Card> : (
              <Card><ul className="divide-y">{setup.quals.map((q) => (
                <li key={q.id} className="flex items-center justify-between gap-3 px-4 py-3"><div className="min-w-0 text-sm"><p className="break-words font-medium">{q.name}</p><p className="text-muted-foreground">{q.document_category ? `Proven by a "${q.document_category}" document` : "Added to staff by the office"}{q.description && `. ${q.description}`}</p></div>{tools(q.name, () => setQual(q), () => void remove(q.name, "It is taken off every support need, client and staff member. Documents are kept.", () => matchApi.removeQualification(q.id)))}</li>
              ))}</ul></Card>
            )}
          </TabsContent>
          <TabsContent value="staff"><StaffMatrix quals={setup.quals} /></TabsContent>
        </>}
      </Tabs>
      {need && setup && <NeedDialog need={need === "new" ? undefined : need} setup={setup} clients={clients.filter((c) => !c.archivedAt).map((c) => ({ id: c.id, name: c.fullName }))} onClose={() => setNeed(null)} onSaved={() => { setNeed(null); void load(); }} />}
      {qual && <QualDialog qual={qual === "new" ? undefined : qual} onClose={() => setQual(null)} onSaved={() => { setQual(null); void load(); }} />}
    </div>
  );
}

function NeedDialog({ need, setup, clients, onClose, onSaved }: { need?: SupportNeed; setup: MatchSetup; clients: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const before = { quals: need ? setup.needQuals.filter((q) => q.need_id === need.id).map((q) => q.qualification_id) : [], clients: need ? setup.clientNeeds.filter((c) => c.need_id === need.id).map((c) => c.client_id) : [] };
  const [v, setV] = useState({ name: need?.name ?? "", description: need?.description ?? "", ...before });
  return (
    <FormDialog title={need ? "Edit support need" : "New support need"} save="Save" ready={!!v.name.trim()} onClose={onClose}
      onSave={async () => { await matchApi.saveNeed(need?.id ?? null, { name: v.name.trim(), description: v.description.trim() || null }, { quals: v.quals, clients: v.clients }, before); onSaved(); }}>
      <div><Label htmlFor="sn-name">Name</Label><Input id="sn-name" autoFocus maxLength={80} placeholder="For example: PEG feeding" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
      <div><Label htmlFor="sn-desc">Description (optional)</Label><Textarea id="sn-desc" rows={2} maxLength={500} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></div>
      <PickMany label="Staff must hold" items={setup.quals} value={v.quals} onChange={(quals) => setV({ ...v, quals })} empty="Add qualifications first." />
      <PickMany label="Clients with this need" items={clients} value={v.clients} onChange={(c) => setV({ ...v, clients: c })} empty="No clients yet." />
    </FormDialog>
  );
}

function QualDialog({ qual, onClose, onSaved }: { qual?: Qualification; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ name: qual?.name ?? "", description: qual?.description ?? "", category: qual?.document_category ?? "" });
  return (
    <FormDialog title={qual ? "Edit qualification" : "New qualification"} save="Save" ready={!!v.name.trim()} onClose={onClose}
      onSave={async () => { await matchApi.saveQualification(qual?.id ?? null, { name: v.name.trim(), description: v.description.trim() || null, document_category: v.category.trim() || null }); onSaved(); }}>
      <div><Label htmlFor="q-name">Name</Label><Input id="q-name" autoFocus maxLength={80} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
      <div><Label htmlFor="q-cat">Staff document that proves it (optional)</Label><Input id="q-cat" list="q-cats" autoComplete="off" maxLength={80} value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })} /><datalist id="q-cats">{DOC_CATEGORIES.caregiver.map((c) => <option key={c} value={c} />)}</datalist>
        <p className="mt-1 text-xs text-muted-foreground">Anyone with an approved, current document of this kind holds the qualification, and loses it when the document expires.</p></div>
      <div><Label htmlFor="q-desc">Description (optional)</Label><Textarea id="q-desc" rows={2} maxLength={500} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></div>
    </FormDialog>
  );
}

/** Everyone against every qualification: who holds what, and what runs out next. */
function StaffMatrix({ quals }: { quals: Qualification[] }) {
  const { caregivers } = useCaregivers();
  const { org } = useOrganisation();
  const today = ymdIn(new Date(), org.timezone);
  const [data, setData] = useState<{ rows: HeldRow[]; docs: StaffDoc[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState("");
  const [state, setState] = useState<HeldState["state"] | "">("");
  const [edit, setEdit] = useState<{ staff: { id: string; name: string }; qual: Qualification } | null>(null);
  const load = useCallback(() => matchApi.held().then(setData, (e) => setError(plainError(e))), []);
  useEffect(() => { void load(); }, [load]);
  const shownQuals = quals.filter((x) => !only || x.id === only);
  const all = useMemo(() => (data ? caregivers.map((c) => ({ id: c.id, name: c.name, cells: quals.map((k) => ({ id: k.id, s: heldState(k, c.id, data.rows, data.docs, today, addDays(today, EXPIRING_SOON_DAYS)) })) })) : []), [data, caregivers, quals, today]);
  const cell = (r: (typeof all)[number], id: string) => r.cells.find((c) => c.id === id)!.s;
  const rows = all.filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase()) && (!state || shownQuals.some((k) => cell(r, k.id).state === state)));
  const paged = usePaged(rows, 20, `${q}|${only}|${state}`);
  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  if (!data) return <p className="p-6 text-sm text-muted-foreground">Loading...</p>;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b p-4">
        <div className="relative min-w-[12rem] flex-1 sm:max-w-xs"><Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" /><Input aria-label="Search staff" placeholder="Search staff" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select aria-label="Qualification" className={`${selectCls} max-w-full`} value={only} onChange={(e) => setOnly(e.target.value)}><option value="">Every qualification</option>{quals.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
        <select aria-label="State" className={selectCls} value={state} onChange={(e) => setState(e.target.value as HeldState["state"] | "")}><option value="">Any state</option><option value="held">Held</option><option value="expiring">Expiring soon</option><option value="expired">Expired</option><option value="missing">Not held</option></select>
        <Button variant="outline" className="sm:ml-auto" disabled={!rows.length} onClick={() => downloadCsv(`staff-qualifications-${today}.csv`, [["Staff", "Qualification", "State", "Expires", "Proof"], ...rows.flatMap((r) => shownQuals.filter((k) => !state || cell(r, k.id).state === state).map((k) => { const s = cell(r, k.id); return [r.name, k.name, HELD_LABEL(s), s.until ?? "", s.via === "document" ? "Document" : s.via === "office" ? "Added by office" : ""]; }))])}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
      </div>
      {rows.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">Nobody matches.</p> : (
        <div className="relative overflow-x-auto"><table className="w-full text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="sticky left-0 bg-card px-4 py-2.5 font-medium">Staff</th>{shownQuals.map((k) => <th key={k.id} className="min-w-[8rem] px-3 py-2.5 font-medium">{k.name}</th>)}</tr></thead>
          <tbody>{paged.rows.map((r) => (
            <tr key={r.id} className="border-b last:border-0"><td className="sticky left-0 bg-card px-4 py-1.5 font-medium"><Link className="hover:underline" href={`/dashboard/caregivers/${r.id}?tab=matching`}>{r.name}</Link></td>
              {shownQuals.map((k) => <td key={k.id} className="px-1 py-1.5"><button type="button" className="rounded px-2 py-1 text-left hover:bg-accent" aria-label={`${r.name}, ${k.name}: ${HELD_LABEL(cell(r, k.id))}. Change`} onClick={() => setEdit({ staff: r, qual: k })}><HeldMark s={cell(r, k.id)} short /></button></td>)}</tr>
          ))}</tbody>
        </table></div>
      )}
      <div className="px-4 pb-3"><Pager {...paged.pager} /></div>
      {edit && <HeldDialog staffId={edit.staff.id} staffName={edit.staff.name} qual={edit.qual} row={data.rows.find((x) => x.caregiver_id === edit.staff.id && x.qualification_id === edit.qual.id)} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load(); }} />}
    </Card>
  );
}
