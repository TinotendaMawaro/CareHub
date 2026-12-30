"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, CalendarDays, CornerDownRight, MapPin, Plus, Search } from "lucide-react";
import { FacilityOptions } from "@/components/facilities/facility-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFacilities } from "@/hooks/use-facilities";
import { useOrganisation } from "@/hooks/use-organisation";
import { FACILITY_KINDS, facilityApi, facilityTree, kindLabel, type Closure } from "@/lib/facilities";
import { showDate } from "@/components/clients/client-journey";
import { isoToZonedInput } from "@/lib/format";
import { cn } from "@/lib/utils";

const selectCls = "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

export default function FacilitiesPage() {
  const { facilities, loading, error, reload } = useFacilities();
  const { org } = useOrganisation();
  const today = isoToZonedInput(new Date(), org.timezone).slice(0, 10);
  const [people, setPeople] = useState<{ clients: { site_id: string }[]; staff: { site_id: string }[] }>({ clients: [], staff: [] });
  const [closures, setClosures] = useState<Closure[]>([]);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    facilityApi.people().then(setPeople).catch(() => {});
    facilityApi.closures().then(setClosures).catch(() => {});
  }, []);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return facilityTree(facilities).filter((f) => (!kind || f.kind === kind) && (!s || [f.name, f.address, f.external_id].some((v) => v?.toLowerCase().includes(s))));
  }, [facilities, q, kind]);
  const nameOf = (id: string | null) => facilities.find((f) => f.id === id)?.name;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-headline text-3xl font-bold">Facilities</h1>
          <p className="text-muted-foreground">The homes, centres and venues where you support people.</p>
        </div>
        <Button onClick={() => setAdding(true)}><Plus className="mr-1.5 h-4 w-4" />Add facility</Button>
      </div>
      {error && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {facilities.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[12rem] flex-1 sm:max-w-sm">
            <Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" />
            <Input aria-label="Search facilities" placeholder="Name, address or ID" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select aria-label="Type of facility" className={cn(selectCls, "w-auto")} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Every type</option>
            {FACILITY_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </select>
        </div>
      )}

      {loading ? <p className="py-8 text-center text-muted-foreground">Loading facilities...</p> : rows.length === 0 ? (
        <Card><EmptyState icon={<Building2 className="h-10 w-10" />} title={facilities.length ? "Nothing matches" : "No facilities yet"} description={facilities.length ? undefined : "Add a home or centre once, then book shifts there with its address, tasks and forms already in place."} action={facilities.length ? undefined : <Button variant="outline" onClick={() => setAdding(true)}>Add the first one</Button>} /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((f) => {
            const n = { c: people.clients.filter((x) => x.site_id === f.id).length, s: people.staff.filter((x) => x.site_id === f.id).length };
            const shut = closures.find((c) => c.site_id === f.id && c.ends_on >= today);
            const now = shut && shut.starts_on <= today;
            return (
              <Card key={f.id} className="relative flex flex-col gap-3 p-5 transition-shadow focus-within:ring-2 focus-within:ring-ring hover:shadow-md">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    {f.sub && <p className="flex items-center gap-1 text-xs text-muted-foreground"><CornerDownRight className="h-3 w-3" />Part of {nameOf(f.parent_id)}</p>}
                    {/* The link covers the card, so the whole tile opens it. */}
                    <Link href={`/dashboard/facilities/${f.id}`} className="break-words text-lg font-semibold after:absolute after:inset-0 focus:outline-none">{f.name}</Link>
                  </div>
                  <Badge variant="secondary" className="shrink-0">{kindLabel(f.kind)}</Badge>
                </div>
                <p className="flex items-start gap-1.5 text-sm text-muted-foreground"><MapPin className="mt-0.5 h-4 w-4 shrink-0" />{f.address || "No address yet"}</p>
                <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <span><b className="tabular-nums">{n.c}</b>{f.max_clients ? ` of ${f.max_clients}` : ""} client{n.c === 1 && !f.max_clients ? "" : "s"}</span>
                  <span><b className="tabular-nums">{n.s}</b> staff</span>
                  {shut && <span className={cn("text-xs", now ? "font-medium text-destructive" : "text-amber-700 dark:text-amber-300")}>{now ? `Closed until ${showDate(shut.ends_on)}` : `Closes ${showDate(shut.starts_on)}`}</span>}
                  <Link href={`/dashboard/schedule?site=${f.id}`} className="relative z-10 ml-auto inline-flex items-center gap-1 text-primary hover:underline"><CalendarDays className="h-4 w-4" />Shifts</Link>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {adding && <AddFacility facilities={facilities.filter((f) => !f.parent_id)} onClose={() => setAdding(false)} onSaved={reload} />}
    </div>
  );
}

function AddFacility({ facilities, onClose, onSaved }: { facilities: Parameters<typeof FacilityOptions>[0]["facilities"]; onClose: () => void; onSaved: () => void }) {
  const router = useRouter();
  const [v, setV] = useState({ name: "", kind: "sil_home", parent_id: "", address: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const id = await facilityApi.save(null, { name: v.name.trim(), kind: v.kind, address: v.address.trim() || null, ...(v.parent_id ? { parent_id: v.parent_id } : {}) });
      onSaved();
      router.push(`/dashboard/facilities/${id}`);
    } catch (x) { setError(x instanceof Error ? x.message : String(x)); setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add a facility</DialogTitle><DialogDescription>Start with the basics. You can add hours, people, tasks and forms next.</DialogDescription></DialogHeader>
        <form id="add-facility" className="space-y-3" onSubmit={submit}>
          <div><Label htmlFor="f-name">Name</Label><Input id="f-name" required maxLength={120} autoFocus value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="f-kind">Type</Label><select id="f-kind" className={selectCls} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{FACILITY_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select></div>
            <div><Label htmlFor="f-parent">Part of (optional)</Label><select id="f-parent" className={selectCls} value={v.parent_id} onChange={(e) => setV({ ...v, parent_id: e.target.value })}><option value="">Stands on its own</option><FacilityOptions facilities={facilities} /></select></div>
          </div>
          <div><Label htmlFor="f-address">Address</Label><Input id="f-address" value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} /></div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button form="add-facility" type="submit" disabled={busy || !v.name.trim()}>{busy ? "Adding..." : "Add facility"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
