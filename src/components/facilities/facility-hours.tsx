"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Plus, X } from "lucide-react";
import { showDate } from "@/components/clients/client-journey";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { facilityApi, type Closure, type Facility, type OpenHours } from "@/lib/facilities";

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function FacilityHours({ facility, today, onSaved }: { facility: Facility; today: string; onSaved: () => void }) {
  const { toast } = useToast();
  const [hours, setHours] = useState<OpenHours[]>(facility.hours);
  const [busy, setBusy] = useState(false);
  const [closures, setClosures] = useState<Closure[]>([]);
  const [add, setAdd] = useState({ starts_on: "", ends_on: "", reason: "" });
  const fail = (e: unknown) => toast({ title: "Could not save", description: plainError(e), variant: "destructive" });
  const load = useCallback(() => facilityApi.closures([facility.id]).then(setClosures).catch(() => {}), [facility.id]);
  useEffect(() => { void load(); }, [load]);

  const always = hours.length === 0;
  const change = (i: number, patch: Partial<OpenHours>) => setHours((h) => h.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const bad = hours.some((h) => !h.open || !h.close);
  async function save() {
    setBusy(true);
    try { await facilityApi.save(facility.id, { hours }); toast({ title: "Opening hours saved" }); onSaved(); } catch (e) { fail(e); } finally { setBusy(false); }
  }
  async function close() {
    try {
      await facilityApi.addClosure({ site_id: facility.id, starts_on: add.starts_on, ends_on: add.ends_on || add.starts_on, reason: add.reason.trim() || null });
      setAdd({ starts_on: "", ends_on: "", reason: "" });
      await load();
      toast({ title: "Closure added", description: "Shifts already booked for those dates have not been changed." });
    } catch (e) { fail(e); }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>Opening hours</CardTitle><CardDescription>You are told when a shift is booked outside these hours. It can still go ahead.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-primary" checked={always} onChange={(e) => setHours(e.target.checked ? [] : [1, 2, 3, 4, 5].map((day) => ({ day, open: "08:00", close: "17:00" })))} />
            Open day and night, every day
          </label>
          {!always && DAY_NAMES.map((name, d) => {
            const mine = hours.map((h, i) => ({ ...h, i })).filter((h) => h.day === d + 1);
            return (
              <div key={name} className="grid grid-cols-[6rem_1fr] items-start gap-2 border-t pt-3 text-sm">
                <span className="pt-2 font-medium">{name}</span>
                <div className="space-y-2">
                  {mine.length === 0 && <p className="pt-2 text-muted-foreground">Closed</p>}
                  {mine.map((h) => (
                    <div key={h.i} className="flex flex-wrap items-center gap-1.5">
                      <Input type="time" aria-label={`${name} opens`} className="h-9 w-[8.5rem]" value={h.open} onChange={(e) => change(h.i, { open: e.target.value })} />
                      <span>to</span>
                      <Input type="time" aria-label={`${name} closes`} className="h-9 w-[8.5rem]" value={h.close} onChange={(e) => change(h.i, { close: e.target.value })} />
                      <Button size="icon" variant="ghost" className="h-9 w-9" aria-label={`Remove ${name} ${h.open} to ${h.close}`} onClick={() => setHours((x) => x.filter((_, j) => j !== h.i))}><X className="h-4 w-4" /></Button>
                      {h.close && h.open && h.close <= h.open && <span className="text-xs text-muted-foreground">closes next day</span>}
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setHours((x) => [...x, { day: d + 1, open: mine.length ? mine.at(-1)!.close : "08:00", close: "17:00" }])}><Plus className="mr-1 h-3 w-3" />{mine.length ? "Another time" : "Open this day"}</Button>
                    {d === 0 && mine.length > 0 && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setHours([1, 2, 3, 4, 5, 6, 7].flatMap((day) => mine.map(({ open, close }) => ({ day, open, close }))))}><Copy className="mr-1 h-3 w-3" />Copy to every day</Button>}
                  </div>
                </div>
              </div>
            );
          })}
          <Button disabled={busy || bad || JSON.stringify(hours) === JSON.stringify(facility.hours)} onClick={save}>{busy ? "Saving..." : "Save hours"}</Button>
        </CardContent>
      </Card>
      <Card className="h-fit">
        <CardHeader><CardTitle>Closures</CardTitle><CardDescription>Holidays, maintenance and other days it is shut. They show on the calendar when you view it by facility.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void close(); }}>
            <div><Label htmlFor="cl-from">First day</Label><Input id="cl-from" type="date" required value={add.starts_on} onChange={(e) => setAdd({ ...add, starts_on: e.target.value })} /></div>
            <div><Label htmlFor="cl-to">Last day</Label><Input id="cl-to" type="date" min={add.starts_on} value={add.ends_on} onChange={(e) => setAdd({ ...add, ends_on: e.target.value })} /></div>
            <div className="sm:col-span-2"><Label htmlFor="cl-why">Reason</Label><Input id="cl-why" maxLength={200} value={add.reason} onChange={(e) => setAdd({ ...add, reason: e.target.value })} /></div>
            <Button type="submit" variant="outline" className="w-fit" disabled={!add.starts_on || (!!add.ends_on && add.ends_on < add.starts_on)}><Plus className="mr-1 h-4 w-4" />Add closure</Button>
          </form>
          {closures.length === 0 && <p className="text-sm text-muted-foreground">No closures.</p>}
          <ul className="divide-y">
            {closures.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span className={c.ends_on < today ? "text-muted-foreground" : undefined}><b className="font-medium">{showDate(c.starts_on)}{c.ends_on !== c.starts_on ? ` to ${showDate(c.ends_on)}` : ""}</b>{c.reason && <span className="block text-muted-foreground">{c.reason}</span>}</span>
                <Button size="icon" variant="ghost" aria-label={`Remove closure from ${showDate(c.starts_on)}`} onClick={async () => { if (await confirmDialog({ title: "Remove this closure?", confirmLabel: "Remove" })) await facilityApi.removeClosure(c.id).then(load, fail); }}><X className="h-4 w-4" /></Button>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
