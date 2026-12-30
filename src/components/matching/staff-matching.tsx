"use client";

import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, CircleAlert, CircleDashed, Clock3, Pencil } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { EXPIRING_SOON_DAYS, ymdIn } from "@/lib/documents";
import { GENDERS, LANGUAGES, RELIGIONS, heldState, matchApi, parsePlace, type HeldRow, type HeldState, type Qualification, type StaffDoc, type StaffProfile } from "@/lib/match-api";
import { addDays } from "@/lib/week";
import { cn } from "@/lib/utils";
import { Tags } from "./match-bits";

const LOOK = {
  held: { icon: BadgeCheck, label: "Held", tone: "text-emerald-700 dark:text-emerald-300" },
  expiring: { icon: Clock3, label: "Expiring", tone: "text-amber-800 dark:text-amber-300" },
  expired: { icon: CircleAlert, label: "Expired", tone: "text-destructive" },
  missing: { icon: CircleDashed, label: "Not held", tone: "text-muted-foreground" },
} as const;
export const HELD_LABEL = (s: HeldState) => LOOK[s.state].label;
export function HeldMark({ s, short }: { s: HeldState; short?: boolean }) {
  const { icon: Icon, label, tone } = LOOK[s.state];
  return <span className={cn("inline-flex items-center gap-1 text-xs", tone)}><Icon className="h-4 w-4 shrink-0" />{short && s.until ? showDate(s.until) : label}{!short && s.until && ` ${s.state === "held" ? "until" : "on"} ${showDate(s.until)}`}</span>;
}

/** Adds, changes or removes a qualification the office vouches for. */
export function HeldDialog({ staffId, staffName, qual, row, onClose, onSaved }: { staffId: string; staffName: string; qual: Qualification; row?: HeldRow; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [v, setV] = useState({ expires: row?.expires_on ?? "", note: row?.note ?? "" });
  return (
    <FormDialog title={qual.name} hint={qual.document_category ? `${staffName}'s current "${qual.document_category}" document counts on its own. Add this only if there is no document.` : `Record that ${staffName} holds this.`} save="Save" onClose={onClose}
      onSave={async () => { await matchApi.setHeld({ caregiver_id: staffId, qualification_id: qual.id, expires_on: v.expires || null, note: v.note.trim() || null }); onSaved(); }}>
      <div><Label htmlFor="hq-exp">Expires (optional)</Label><Input id="hq-exp" type="date" value={v.expires} onChange={(e) => setV({ ...v, expires: e.target.value })} /></div>
      <div><Label htmlFor="hq-note">Note (optional)</Label><Input id="hq-note" maxLength={300} placeholder="For example: certificate number" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></div>
      {row && <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" onClick={async () => { try { await matchApi.dropHeld(staffId, qual.id); onSaved(); } catch (e) { toast({ title: "Could not remove it", description: plainError(e), variant: "destructive" }); } }}>Remove what the office added</Button>}
    </FormDialog>
  );
}

const EMPTY: StaffProfile = { gender: null, religion: null, languages: [], home_lat: null, home_lng: null };
export function StaffMatching({ staffId, staffName }: { staffId: string; staffName: string }) {
  const { org } = useOrganisation();
  const { toast } = useToast();
  const today = ymdIn(new Date(), org.timezone);
  const [data, setData] = useState<{ quals: Qualification[]; rows: HeldRow[]; docs: StaffDoc[] } | null>(null);
  const [v, setV] = useState<StaffProfile & { place: string }>({ ...EMPTY, place: "" });
  // Null until it has loaded, so saving can never blank it by accident.
  const [about, setAbout] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<Qualification | null>(null);
  const [busy, setBusy] = useState(false);
  const loadHeld = useCallback(async () => {
    try { const [s, h] = await Promise.all([matchApi.setup(), matchApi.held(staffId)]); setData({ quals: s.quals, ...h }); } catch (e) { setError(plainError(e)); }
  }, [staffId]);
  useEffect(() => { void loadHeld(); }, [loadHeld]);
  useEffect(() => { matchApi.profile(staffId).then((p) => setV({ ...p, place: p.home_lat !== null && p.home_lng !== null ? `${p.home_lat}, ${p.home_lng}` : "" }), () => {}); matchApi.about(staffId).then(setAbout, () => {}); }, [staffId]);
  if (error) return <Card className="p-6 text-sm text-muted-foreground">{error}</Card>;
  const place = parsePlace(v.place), badPlace = !!v.place.trim() && !place;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>Qualifications</CardTitle><CardDescription>Approved documents count by themselves.</CardDescription></CardHeader>
        <CardContent>
          {!data ? <p className="text-sm text-muted-foreground">Loading...</p> : data.quals.length === 0 ? <p className="text-sm text-muted-foreground">No qualifications are set up yet.</p> : (
            <ul className="divide-y">{data.quals.map((q) => {
              const s = heldState(q, staffId, data.rows, data.docs, today, addDays(today, EXPIRING_SOON_DAYS));
              return <li key={q.id} className="flex items-center justify-between gap-3 py-2 text-sm"><span className="min-w-0"><span className="block break-words font-medium">{q.name}</span><span className="flex flex-wrap items-center gap-x-2"><HeldMark s={s} />{s.via && <span className="text-xs text-muted-foreground">{s.via === "document" ? "From their documents" : "Added by the office"}</span>}</span></span><Button size="icon" variant="ghost" aria-label={`Edit ${q.name}`} onClick={() => setEdit(q)}><Pencil className="h-4 w-4" /></Button></li>;
            })}</ul>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>About {staffName}</CardTitle><CardDescription>Gender, religion and location are used only for matching.</CardDescription></CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={async (e) => {
            e.preventDefault(); setBusy(true);
            try { await matchApi.saveProfile(staffId, { gender: v.gender?.trim() || null, religion: v.religion?.trim() || null, languages: v.languages, home_lat: place?.lat ?? null, home_lng: place?.lng ?? null }); if (about !== null) await matchApi.saveAbout(staffId, about); toast({ title: "Saved" }); }
            catch (x) { toast({ title: "Could not save", description: plainError(x), variant: "destructive" }); }
            setBusy(false);
          }}>
            <div className="grid gap-4 sm:grid-cols-2">
              {([["gender", "Gender", GENDERS], ["religion", "Religion", RELIGIONS]] as const).map(([k, l, list]) => <div key={k}><Label htmlFor={`sp-${k}`}>{l}</Label><Input id={`sp-${k}`} list={`sp-${k}-list`} autoComplete="off" maxLength={60} value={v[k] ?? ""} onChange={(e) => setV({ ...v, [k]: e.target.value })} /><datalist id={`sp-${k}-list`}>{list.map((x) => <option key={x} value={x} />)}</datalist></div>)}
            </div>
            <Tags id="sp-lang" label="Languages" value={v.languages} onChange={(languages) => setV({ ...v, languages })} suggest={LANGUAGES} />
            <div><Label htmlFor="sp-home">Home location</Label><Input id="sp-home" placeholder="-33.8688, 151.2093" value={v.place} aria-invalid={badPlace} onChange={(e) => setV({ ...v, place: e.target.value })} />
              <p className={cn("mt-1 text-xs", badPlace ? "text-destructive" : "text-muted-foreground")}>{badPlace ? "Enter two numbers with a comma between them." : "Right-click their suburb in Google Maps and copy the numbers. Used to work out distance."}</p></div>
            {about !== null && <div><Label htmlFor="sp-about">Introduction for families</Label><Textarea id="sp-about" maxLength={600} rows={4} value={about} onChange={(e) => setAbout(e.target.value)} /><p className="mt-1 text-xs text-muted-foreground">Families of the clients they support see this in the app, with their photo, experience, skills and languages.</p></div>}
            <Button type="submit" disabled={busy || badPlace}>{busy ? "Saving..." : "Save"}</Button>
          </form>
        </CardContent>
      </Card>
      {edit && data && <HeldDialog staffId={staffId} staffName={staffName} qual={edit} row={data.rows.find((r) => r.qualification_id === edit.id)} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void loadHeld(); }} />}
    </div>
  );
}
