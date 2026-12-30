"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { UserMinus, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useCaregivers } from "@/hooks/use-caregivers";
import { useClients } from "@/hooks/use-clients";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { facilityApi, type Facility } from "@/lib/facilities";

export function FacilityPeople({ facility }: { facility: Facility }) {
  const { clients } = useClients();
  const { caregivers } = useCaregivers();
  const { toast } = useToast();
  const [ids, setIds] = useState<{ client: string[]; staff: string[] } | null>(null);
  const load = useCallback(() => facilityApi.people().then(
    (p) => setIds({ client: p.clients.filter((x) => x.site_id === facility.id).map((x) => x.client_id), staff: p.staff.filter((x) => x.site_id === facility.id).map((x) => x.caregiver_id) }),
    (e) => { setIds({ client: [], staff: [] }); toast({ title: "Could not load people", description: plainError(e), variant: "destructive" }); },
  ), [facility.id, toast]);
  useEffect(() => { void load(); }, [load]);
  const change = async (fn: Promise<unknown>) => { try { await fn; } catch (e) { toast({ title: "Could not save", description: plainError(e), variant: "destructive" }); } await load(); };

  const current = clients.filter((c) => !c.archivedAt);
  const lists = [
    { kind: "client" as const, title: "Clients", max: facility.max_clients, hint: "Everyone supported here. They appear on the calendar when you filter to this facility, even with no shift booked.", people: current.map((c) => ({ id: c.id, name: c.fullName })), href: "/dashboard/clients/" },
    { kind: "staff" as const, title: "Staff", max: null, hint: "The usual team. Anyone else can still be rostered here.", people: caregivers.map((c) => ({ id: c.id, name: c.name })), href: "/dashboard/caregivers/" },
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {lists.map((l) => {
        const mine = l.people.filter((p) => ids?.[l.kind].includes(p.id));
        return (
          <Card key={l.kind} className="h-fit">
            <CardHeader><CardTitle>{l.title} <span className="font-normal text-muted-foreground">{mine.length}{l.max ? ` of ${l.max}` : ""}</span></CardTitle><CardDescription>{l.hint}</CardDescription></CardHeader>
            <CardContent className="space-y-3">
              <Adder label={`Add ${l.kind === "client" ? "a client" : "a staff member"}`} options={l.people.filter((p) => !ids?.[l.kind].includes(p.id))} onAdd={(id) => change(facilityApi.addPerson(facility.id, l.kind, id))} />
              {!!l.max && mine.length > l.max && <p className="text-sm text-amber-700 dark:text-amber-300">More people than this facility is set up for.</p>}
              {ids && mine.length === 0 && <p className="text-sm text-muted-foreground">Nobody added yet.</p>}
              <ul className="divide-y">
                {mine.map((p) => (
                  <li key={p.id} className="flex items-center justify-between py-1.5 text-sm">
                    <Link className="font-medium hover:underline" href={l.href + p.id}>{p.name}</Link>
                    <Button size="icon" variant="ghost" aria-label={`Remove ${p.name}`} onClick={() => change(facilityApi.removePerson(facility.id, l.kind, p.id))}><UserMinus className="h-4 w-4" /></Button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function Adder({ label, options, onAdd }: { label: string; options: { id: string; name: string }[]; onAdd: (id: string) => Promise<unknown> }) {
  const [id, setId] = useState("");
  return (
    <div className="flex gap-2">
      <select aria-label={label} className="flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm" value={id} onChange={(e) => setId(e.target.value)}>
        <option value="">{label}</option>
        {[...options].sort((a, b) => a.name.localeCompare(b.name)).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <Button disabled={!id} onClick={() => { void onAdd(id); setId(""); }}><UserPlus className="mr-1.5 h-4 w-4" />Add</Button>
    </div>
  );
}
