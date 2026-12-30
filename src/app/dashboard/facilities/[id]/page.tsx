"use client";

import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, CalendarDays, Printer, Trash2 } from "lucide-react";
import { FacilityDetails } from "@/components/facilities/facility-details";
import { FacilityDocuments } from "@/components/facilities/facility-documents";
import { FacilityForms } from "@/components/facilities/facility-forms";
import { FacilityHours } from "@/components/facilities/facility-hours";
import { FacilityPeople } from "@/components/facilities/facility-people";
import { FacilityTasks } from "@/components/facilities/facility-tasks";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFacilities } from "@/hooks/use-facilities";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { plainError } from "@/lib/document-files";
import { facilityApi, kindLabel } from "@/lib/facilities";
import { isoToZonedInput } from "@/lib/format";

const TABS = [["details", "Details"], ["people", "Clients and staff"], ["hours", "Hours and closures"], ["tasks", "Tasks"], ["forms", "Forms"], ["documents", "Documents"]] as const;

export default function FacilityPage() {
  const id = useParams().id as string;
  const router = useRouter();
  const pathname = usePathname();
  const asked = useSearchParams().get("tab");
  const tab = TABS.some(([k]) => k === asked) ? asked! : "details";
  const { facilities, loading, reload } = useFacilities();
  const { org } = useOrganisation();
  const { toast } = useToast();
  const f = facilities.find((x) => x.id === id);
  if (!f) return <p className="p-6">{loading ? "Loading..." : "This facility was not found, or it has been removed."}</p>;
  const parent = facilities.find((x) => x.id === f.parent_id);
  const subs = facilities.filter((x) => x.parent_id === f.id);

  async function remove() {
    if (subs.length) return toast({ title: "Remove its sub facilities first", description: subs.map((s) => s.name).join(", ") });
    const ok = await confirmDialog({ title: `Remove ${f!.name}?`, confirmLabel: "Remove", destructive: true, description: "It leaves your lists and can no longer be chosen for new shifts. Shifts already booked there keep it, with their records." });
    if (!ok) return;
    try { await facilityApi.save(id, { active: false }); router.push("/dashboard/facilities"); } catch (e) { toast({ title: "Could not remove it", description: plainError(e), variant: "destructive" }); }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <Button variant="ghost" size="icon" asChild><Link href="/dashboard/facilities" aria-label="All facilities"><ArrowLeft className="h-4 w-4" /></Link></Button>
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-2 break-words font-headline text-2xl font-semibold">{f.name}<Badge variant="secondary">{kindLabel(f.kind)}</Badge></h1>
            <p className="text-sm text-muted-foreground">{f.address || "No address yet"}</p>
            {parent && <p className="text-sm">Part of <Link className="text-primary hover:underline" href={`/dashboard/facilities/${parent.id}`}>{parent.name}</Link></p>}
            {subs.length > 0 && <p className="text-sm">Sub facilities: {subs.map((s, i) => <span key={s.id}>{i > 0 && ", "}<Link className="text-primary hover:underline" href={`/dashboard/facilities/${s.id}`}>{s.name}</Link></span>)}</p>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" asChild><Link href={`/dashboard/schedule?site=${id}`}><CalendarDays className="mr-1.5 h-4 w-4" />Shifts here</Link></Button>
          <Button size="sm" variant="outline" asChild><Link href={`/print/calendar?kind=site&id=${id}`}><Printer className="mr-1.5 h-4 w-4" />Print calendar</Link></Button>
          <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={remove}><Trash2 className="mr-1.5 h-4 w-4" />Remove</Button>
        </div>
      </div>
      <Tabs value={tab} onValueChange={(v) => router.replace(`${pathname}?tab=${v}`, { scroll: false })} className="space-y-4">
        <TabsList className="h-auto flex-wrap justify-start">{TABS.map(([k, l]) => <TabsTrigger key={k} value={k}>{l}</TabsTrigger>)}</TabsList>
        <TabsContent value="details"><FacilityDetails key={JSON.stringify(f)} facility={f} facilities={facilities} onSaved={reload} /></TabsContent>
        <TabsContent value="people"><FacilityPeople facility={f} /></TabsContent>
        <TabsContent value="hours"><FacilityHours key={JSON.stringify(f.hours)} facility={f} today={isoToZonedInput(new Date(), org.timezone).slice(0, 10)} onSaved={reload} /></TabsContent>
        <TabsContent value="tasks"><FacilityTasks key={f.id} facility={f} parentName={parent?.name} /></TabsContent>
        <TabsContent value="forms"><FacilityForms key={f.id} facility={f} parentName={parent?.name} /></TabsContent>
        <TabsContent value="documents"><FacilityDocuments key={f.id} facility={f} /></TabsContent>
      </Tabs>
    </div>
  );
}
