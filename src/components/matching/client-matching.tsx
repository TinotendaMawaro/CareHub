"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Plus, UserX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCaregivers } from "@/hooks/use-caregivers";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { GENDERS, LANGUAGES, RELIGIONS, matchApi, type ClientMatch, type MatchSetup } from "@/lib/match-api";
import { PickMany, Tags } from "./match-bits";

/** What this client needs from the people who support them. */
export function ClientMatching({ clientId }: { clientId: string }) {
  const { toast } = useToast();
  const { caregivers } = useCaregivers();
  const [setup, setSetup] = useState<MatchSetup | null>(null);
  const [saved, setSaved] = useState<ClientMatch | null>(null);
  const [v, setV] = useState<Pick<ClientMatch, "needs" | "quals" | "prefs"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [who, setWho] = useState({ id: "", reason: "" });

  const load = useCallback(async (keepEdits = false) => {
    try {
      const [s, c] = await Promise.all([matchApi.setup(), matchApi.client(clientId)]);
      setSetup(s); setSaved(c); setError(null);
      if (!keepEdits) setV({ needs: c.needs, quals: c.quals, prefs: c.prefs });
    } catch (e) { setError(plainError(e)); }
  }, [clientId]);
  useEffect(() => { void load(); }, [load]);

  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  if (!setup || !saved || !v) return <p className="p-6 text-sm text-muted-foreground">Loading...</p>;
  const qual = new Map(setup.quals.map((q) => [q.id, q.name]));
  const asks = (need: string) => setup.needQuals.filter((n) => n.need_id === need).map((n) => qual.get(n.qualification_id)).filter(Boolean).join(", ");
  const dirty = JSON.stringify(v) !== JSON.stringify({ needs: saved.needs, quals: saved.quals, prefs: saved.prefs });
  const prefs = (p: Partial<ClientMatch["prefs"]>) => setV({ ...v, prefs: { ...v.prefs, ...p } });
  const name = (id: string) => caregivers.find((c) => c.id === id)?.name ?? "Staff";

  async function save() {
    setBusy(true);
    try { await matchApi.saveClient(clientId, saved!, v!); toast({ title: "Matching saved" }); await load(); }
    catch (e) { toast({ title: "Could not save", description: plainError(e), variant: "destructive" }); await load(true); }
    setBusy(false);
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><CardTitle>Who can support this client</CardTitle><CardDescription>Staff are ranked by how many of these they meet whenever a shift is filled. People who fall short can still be chosen.</CardDescription></CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <PickMany label="Support needs" items={setup.needs.map((n) => ({ id: n.id, name: n.name, hint: asks(n.id) ? `Needs ${asks(n.id)}` : n.description }))} value={v.needs} onChange={(needs) => setV({ ...v, needs })} empty="No support needs are set up yet." />
            <PickMany label="Extra qualifications for this client" items={setup.quals} value={v.quals} onChange={(quals) => setV({ ...v, quals })} empty="No qualifications are set up yet." />
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <Tags id="cm-gender" label="Gender of staff" value={v.prefs.genders} onChange={(genders) => prefs({ genders })} suggest={GENDERS} hint="Any one of these." />
            <Tags id="cm-lang" label="Languages" value={v.prefs.languages} onChange={(languages) => prefs({ languages })} suggest={LANGUAGES} hint="Any one of these." />
            <Tags id="cm-rel" label="Religion" value={v.prefs.religions} onChange={(religions) => prefs({ religions })} suggest={RELIGIONS} hint="Any one of these." />
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t pt-4">
            <Button disabled={!dirty || busy} onClick={() => void save()}>{busy ? "Saving..." : "Save matching"}</Button>
            {dirty && <Button variant="ghost" disabled={busy} onClick={() => setV({ needs: saved.needs, quals: saved.quals, prefs: saved.prefs })}>Undo changes</Button>}
            <Link href="/dashboard/smart-match" className="ml-auto text-sm underline">Set up needs and qualifications</Link>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div><CardTitle>Not to be rostered</CardTitle><CardDescription>They never appear as a match, and never see this client's open shifts.</CardDescription></div>
          <Button size="sm" variant="outline" onClick={() => { setWho({ id: "", reason: "" }); setAdding(true); }}><Plus className="mr-1.5 h-4 w-4" />Add someone</Button>
        </CardHeader>
        <CardContent>
          {saved.excluded.length === 0 ? <p className="text-sm text-muted-foreground">Nobody.</p> : (
            <ul className="divide-y">{saved.excluded.map((x) => (
              <li key={x.caregiver_id} className="flex items-center gap-3 py-2 text-sm"><UserX className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 break-words"><b className="font-medium">{name(x.caregiver_id)}</b>{x.reason && <span className="block text-muted-foreground">{x.reason}</span>}</span>
                <Button size="icon" variant="ghost" aria-label={`Allow ${name(x.caregiver_id)} again`} onClick={async () => { try { await matchApi.include(clientId, x.caregiver_id); toast({ title: `${name(x.caregiver_id)} can be rostered again` }); await load(true); } catch (e) { toast({ title: "Could not do that", description: plainError(e), variant: "destructive" }); } }}><X className="h-4 w-4" /></Button></li>
            ))}</ul>
          )}
        </CardContent>
      </Card>
      {adding && (
        <FormDialog title="Do not roster" save="Add" ready={!!who.id} onClose={() => setAdding(false)} onSave={async () => { await matchApi.exclude(clientId, who.id, who.reason); setAdding(false); await load(true); }}>
          <div><Label htmlFor="ex-who">Staff member</Label><select id="ex-who" className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={who.id} onChange={(e) => setWho({ ...who, id: e.target.value })}><option value="">Choose</option>{caregivers.filter((c) => !saved.excluded.some((x) => x.caregiver_id === c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
          <div><Label htmlFor="ex-why">Reason (optional)</Label><Input id="ex-why" maxLength={300} value={who.reason} onChange={(e) => setWho({ ...who, reason: e.target.value })} /><p className="mt-1 text-xs text-muted-foreground">Only the office sees it. Shifts they are already on do not change.</p></div>
        </FormDialog>
      )}
    </div>
  );
}
