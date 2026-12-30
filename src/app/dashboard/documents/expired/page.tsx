"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useOrganisation } from "@/hooks/use-organisation";
import { daysOverdue } from "@/lib/client-documents";
import { archivedClientIds } from "@/lib/document-files";
import { type DocumentRow, EXPIRING_SOON_DAYS, daysUntil, expiryLabel, ownerName, ymdIn } from "@/lib/documents";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";
import { addDays } from "@/lib/week";
import { cn } from "@/lib/utils";

type Kind = "caregiver" | "client";
type Person = { id: string; name: string; docs: DocumentRow[] };

/** Everyone with a lapsed document, most overdue first. */
function ExpiredDocuments() {
  const router = useRouter();
  const kind: Kind = useSearchParams().get("tab") === "staff" ? "caregiver" : "client";
  const { org } = useOrganisation();
  const today = ymdIn(new Date(), org.timezone);
  const [rows, setRows] = useState<DocumentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [soon, setSoon] = useState(false);

  const load = useCallback(async () => {
    const [{ data, error: failed }, gone] = await Promise.all([
      supabase.from("documents").select("id,title,category,caregiver_id,client_id,expiry_date,status,caregivers(name),clients(first_name,last_name)")
        .eq("archived", false).neq("status", "rejected").lte("expiry_date", addDays(today, EXPIRING_SOON_DAYS)).order("expiry_date").limit(1000),
      archivedClientIds(),
    ]);
    setError(failed?.message ?? null);
    if (!failed) setRows(((data ?? []) as unknown as DocumentRow[]).filter((d) => !d.client_id || !gone.has(d.client_id)));
  }, [today]);
  useEffect(() => {
    void load();
    return subscribeToTable("documents", () => void load());
  }, [load]);

  const due = (rows ?? []).filter((d) => (daysUntil(d.expiry_date!, today) < 0) !== soon);
  const owner = (d: DocumentRow, k: Kind) => (k === "client" ? d.client_id : d.caregiver_id);
  const count = (k: Kind) => due.filter((d) => owner(d, k)).length;
  const people = new Map<string, Person>();
  for (const d of due) {
    const id = owner(d, kind);
    if (!id) continue;
    if (!people.has(id)) people.set(id, { id, name: ownerName(d), docs: [] });
    people.get(id)!.docs.push(d);
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">{kind === "client" ? "Client" : "Staff"} expired documents</h1>
        <p className="text-sm text-muted-foreground">Choose a person to go to their documents and add a current copy.{kind === "caregiver" && <> <Link className="underline" href="/dashboard/smart-match?tab=staff">See staff by qualification</Link></>}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={kind} onValueChange={(v) => router.replace(`/dashboard/documents/expired?tab=${v === "caregiver" ? "staff" : "client"}`, { scroll: false })}>
          <TabsList>
            {(["caregiver", "client"] as const).map((k) => (
              <TabsTrigger key={k} value={k} className="gap-2">{k === "client" ? "Clients" : "Staff"}
                <span className={cn("rounded-full px-1.5 text-xs font-semibold tabular-nums", count(k) && !soon ? "bg-destructive text-destructive-foreground" : "bg-muted-foreground/20")}>{count(k)}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Tabs value={soon ? "soon" : "expired"} onValueChange={(v) => setSoon(v === "soon")}>
          <TabsList><TabsTrigger value="expired">Expired</TabsTrigger><TabsTrigger value="soon">Next {EXPIRING_SOON_DAYS} days</TabsTrigger></TabsList>
        </Tabs>
      </div>
      {error && <p className="text-sm text-destructive">Could not load documents: {error}</p>}
      {!rows && !error && <p className="text-sm text-muted-foreground">Loading...</p>}
      {rows && people.size === 0 && <EmptyState icon={<ShieldCheck className="h-10 w-10" />} title={soon ? "Nothing expiring soon" : "Nothing has expired"} description={`${kind === "client" ? "Client" : "Staff"} documents are up to date.`} />}
      {people.size > 0 && (
        <Card className="overflow-hidden">
          <ul className="divide-y">
            {[...people.values()].map((p) => (
              <li key={p.id}>
                <Link href={kind === "client" ? `/dashboard/clients/${p.id}?tab=documents` : `/dashboard/documents?tab=caregiver&person=${p.id}`} className="flex items-center gap-4 p-4 transition-colors hover:bg-accent/50">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{p.name}</p>
                    <ul className="mt-1 flex flex-wrap gap-2">
                      {p.docs.map((d) => (
                        <li key={d.id} className={cn("rounded-md border px-2 py-1 text-xs", soon ? "border-amber-300 bg-amber-50 text-amber-900" : "border-destructive/40 bg-destructive/10 text-destructive")}>
                          <b>{d.title}</b> · {soon ? expiryLabel(d.expiry_date, today) : `${daysOverdue(d.expiry_date!, today)} day${daysOverdue(d.expiry_date!, today) === 1 ? "" : "s"} ago`}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

export default function ExpiredDocumentsPage() {
  return <Suspense fallback={null}><ExpiredDocuments /></Suspense>;
}
