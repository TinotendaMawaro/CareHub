"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Megaphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Check as Tick, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { facilityApi } from "@/lib/facilities";
import { formatWhen } from "@/lib/format";
import { AUDIENCES, MATCH_MODES, matchApi, reaches, type Application, type Posting } from "@/lib/match-api";
import { subscribeToTable } from "@/lib/supabase/realtime";
import { MatchBadge, useMatch } from "./match-bits";

const selectCls = "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

export function useOfferRules(): Posting {
  const { org } = useOrganisation();
  return { match_mode: org.matchDefault, approval: "auto", audience: "all", max_km: null, waitlist: false };
}

/** The rules of an open shift, and how many people they let in right now. */
export function OfferFields({ v, onChange, match, siteId }: { v: Posting; onChange: (v: Posting) => void; match: Parameters<typeof matchApi.match>[0] | null; siteId?: string | null }) {
  const { list } = useMatch(match);
  const [siteStaff, setSiteStaff] = useState<string[]>([]);
  useEffect(() => {
    if (!siteId) { setSiteStaff([]); return; }
    let live = true;
    void facilityApi.people().then((p) => live && setSiteStaff(p.staff.filter((x) => x.site_id === siteId).map((x) => x.caregiver_id)), () => {});
    return () => { live = false; };
  }, [siteId]);
  const reach = list && reaches(v, list, siteStaff);
  const free = reach?.filter((m) => m.clashes === 0).length;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="of-match">Who qualifies</Label><select id="of-match" className={selectCls} value={v.match_mode} onChange={(e) => onChange({ ...v, match_mode: e.target.value as Posting["match_mode"] })}>{MATCH_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</select><p className="mt-1 text-xs text-muted-foreground">{MATCH_MODES.find((m) => m.value === v.match_mode)!.hint}</p></div>
        <div><Label htmlFor="of-aud">Who sees it</Label><select id="of-aud" className={selectCls} value={v.audience} onChange={(e) => onChange({ ...v, audience: e.target.value as Posting["audience"] })}>{AUDIENCES.filter((a) => a.value !== "site_staff" || siteId).map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</select></div>
        <div><Label htmlFor="of-app">When someone asks for it</Label><select id="of-app" className={selectCls} value={v.approval} onChange={(e) => onChange({ ...v, approval: e.target.value as Posting["approval"] })}><option value="auto">Give it to them straight away</option><option value="manual">You approve first</option></select></div>
        <div><Label htmlFor="of-km">Lives within (km)</Label><Input id="of-km" type="number" min={1} max={1000} placeholder="Any distance" value={v.max_km ?? ""} onChange={(e) => onChange({ ...v, max_km: e.target.value ? Math.min(1000, Math.max(1, Math.round(Number(e.target.value)))) : null })} />{v.max_km !== null && <p className="mt-1 text-xs text-muted-foreground">Leaves out staff with no home location saved.</p>}</div>
      </div>
      <Tick on={v.waitlist} set={(waitlist) => onChange({ ...v, waitlist })}>Keep a waitlist after it is taken, in case someone drops out</Tick>
      {match && <p role="status" className="rounded-md bg-muted/50 p-2.5 text-sm">{!reach ? "Counting staff..." : reach.length === 0 ? "Nobody meets these rules." : <><b className="font-semibold">{reach.length}</b> {reach.length === 1 ? "person can" : "people can"} see it{match.ranges.length === 1 && free !== reach.length ? `, ${free} free at that time` : ""}.</>}</p>}
    </div>
  );
}

export function OfferDialog({ shiftIds, match, siteId, posting, onClose, onDone }: { shiftIds: string[]; match: Parameters<typeof matchApi.match>[0]; siteId?: string | null; posting?: Posting | null; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const rules = useOfferRules();
  const [v, setV] = useState<Posting>(posting ?? rules);
  return (
    <FormDialog title={posting ? "Change who can take it" : shiftIds.length > 1 ? `Offer ${shiftIds.length} shifts` : "Offer this shift"} hint="Staff who qualify are told in the app." save={posting ? "Save" : "Offer to staff"} onClose={onClose}
      onSave={async () => {
        const r = await matchApi.post(shiftIds, v);
        toast({ title: posting ? "Saved" : `${r.posted} shift${r.posted === 1 ? "" : "s"} offered`, description: posting ? undefined : r.told ? `${r.told} ${r.told === 1 ? "person was" : "people were"} told.` : "Nobody who is free meets the rules, so nobody was told." });
        onDone();
      }}>
      <OfferFields v={v} onChange={setV} match={match} siteId={siteId} />
    </FormDialog>
  );
}

/** Where an open shift stands: its rules, and anyone waiting for an answer. */
export function OpenShift({ shiftId, offered, match, siteId, tz, onChanged }: { shiftId: string; offered: boolean; match: Parameters<typeof matchApi.match>[0]; siteId?: string | null; tz: string; onChanged: () => void }) {
  const { toast } = useToast();
  const [data, setData] = useState<{ posting: Posting | null; applications: Application[] } | null>(null);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => matchApi.posting(shiftId).then(setData, () => setData(null)), [shiftId]);
  useEffect(() => { void load(); return subscribeToTable("shift_applications", () => void load(), { filter: `shift_id=eq.${shiftId}` }); }, [load, shiftId, offered]);
  const { list } = useMatch(data?.applications.length ? match : null);
  const act = async (title: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); toast({ title }); onChanged(); } catch (e) { toast({ title: "Could not do that", description: plainError(e), variant: "destructive" }); }
    await load(); setBusy(false);
  };
  const p = data?.posting;
  if (!offered && !data?.applications.length) return null;
  return (
    <div className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-semibold"><Megaphone className="h-4 w-4 text-primary" />{offered ? "Offered to staff" : "Waitlist"}</p>
          {offered && p && <p className="text-xs text-muted-foreground">{[MATCH_MODES.find((m) => m.value === p.match_mode)!.label, p.audience !== "all" && AUDIENCES.find((a) => a.value === p.audience)!.label, p.max_km !== null && `within ${p.max_km} km`, p.approval === "manual" && "you approve"].filter(Boolean).join(", ")}</p>}
        </div>
        {offered && <div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => setEdit(true)}>Change</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void act("No longer offered", () => matchApi.unpost(shiftId))}>Stop offering</Button></div>}
      </div>
      {offered && data && data.applications.length === 0 && <p className="text-sm text-muted-foreground">Nobody has asked for it yet.</p>}
      {!!data?.applications.length && (
        <ul className="space-y-1.5" aria-label="People who asked for this shift">
          {data.applications.map((a) => {
            const m = list?.find((x) => x.caregiver_id === a.caregiver_id), name = a.caregivers?.name ?? "Staff";
            return (
              <li key={a.caregiver_id} className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2">
                <div className="min-w-0 flex-1"><p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">{name}{m && <MatchBadge m={m} />}</p>
                  <p className="text-xs text-muted-foreground">{a.state === "waitlisted" ? "On the waitlist since" : "Asked"} {formatWhen(a.applied_at, tz)}{m?.missing.length ? `. Missing ${m.missing.join(", ")}` : ""}</p></div>
                <Button size="sm" variant="outline" disabled={busy} aria-label={`Decline ${name}`} onClick={() => void act(`${name} declined`, () => matchApi.decide(shiftId, a.caregiver_id, false))}><X className="mr-1 h-3.5 w-3.5" />Decline</Button>
                <Button size="sm" disabled={busy} aria-label={`Accept ${name}`} onClick={() => void act(`${name} assigned`, () => matchApi.decide(shiftId, a.caregiver_id, true))}><Check className="mr-1 h-3.5 w-3.5" />Accept</Button>
              </li>
            );
          })}
        </ul>
      )}
      {edit && <OfferDialog shiftIds={[shiftId]} match={match} siteId={siteId} posting={p} onClose={() => setEdit(false)} onDone={() => { setEdit(false); void load(); onChanged(); }} />}
    </div>
  );
}
