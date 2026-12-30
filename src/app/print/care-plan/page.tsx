"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Printer } from "lucide-react";
import { StageBadge } from "@/components/care/care-bits";
import { lastDays, rangeOk } from "@/components/care/care-charts";
import { PlanFigures } from "@/components/care/care-progress";
import { showDate } from "@/components/clients/client-journey";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useOrganisation } from "@/hooks/use-organisation";
import { careApi } from "@/lib/care-plan-api";
import { planStage, type CarePlanRow, type PlanParts } from "@/lib/care-plan-rules";
import { plainError } from "@/lib/document-files";
import { isoToZonedInput } from "@/lib/format";
import { supabase } from "@/lib/supabase/client";

/** A care plan's progress on paper: /print/care-plan?plan=...&from=...&to=... */
export default function PrintCarePlanPage() {
  return <Suspense fallback={null}><PrintCarePlan /></Suspense>;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
function PrintCarePlan() {
  const params = useSearchParams(), router = useRouter();
  const { user, loading } = useAuth();
  const { org } = useOrganisation();
  const tz = org.timezone, today = isoToZonedInput(new Date(), tz).slice(0, 10), id = params.get("plan") ?? "";
  const asked = { from: params.get("from") ?? "", to: params.get("to") ?? "" };
  const range = YMD.test(asked.from) && YMD.test(asked.to) && rangeOk(asked) ? asked : lastDays(90, today);
  const [data, setData] = useState<{ plan: CarePlanRow; parts: PlanParts; client: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!loading && !user) router.replace("/"); }, [loading, user, router]);
  useEffect(() => {
    if (!user || !id) return;
    let live = true;
    (async () => {
      const plan = (await careApi.plans()).find((p) => p.id === id);
      if (!plan) throw new Error("That care plan was not found.");
      const [parts, who] = await Promise.all([careApi.parts([id], true), supabase.from("clients").select("first_name,last_name").eq("id", plan.client_id).maybeSingle()]);
      if (live) setData({ plan, parts, client: [who.data?.first_name, who.data?.last_name].filter(Boolean).join(" ") || "Client" });
    })().catch((e) => live && setError(plainError(e)));
    return () => { live = false; };
  }, [user, id]);
  if (!id) return <p className="p-8 text-sm">Choose a care plan first.</p>;
  return (
    <div className="mx-auto min-h-screen max-w-5xl bg-background p-4 text-foreground [print-color-adjust:exact] print:max-w-none print:bg-white print:p-0 print:text-black sm:p-8">
      <style>{`@media print { @page { size: A4; margin: 12mm; } figure { break-inside: avoid; } }`}</style>
      <div className="mb-4 flex items-center justify-between gap-2 print:hidden">
        <Button variant="ghost" size="sm" asChild><Link href={data ? `/dashboard/clients/${data.plan.client_id}?tab=care` : "/dashboard/reports/care-progress"}><ArrowLeft className="mr-1 h-4 w-4" />Back</Link></Button>
        <Button disabled={!data} onClick={() => window.print()}><Printer className="mr-1.5 h-4 w-4" />Print or save as PDF</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {data && (
        <>
          <header className="mb-4 flex flex-wrap items-end justify-between gap-2 border-b pb-3">
            <div><p className="text-xs text-muted-foreground">{org.name}, care plan progress</p><h1 className="text-2xl font-bold">{data.client}</h1><p className="flex flex-wrap items-center gap-2">{data.plan.title}<StageBadge stage={planStage(data.plan, today)} /></p></div>
            <div className="text-right text-sm"><p className="font-semibold">{showDate(range.from)} to {showDate(range.to)}</p><p className="text-xs text-muted-foreground">{data.plan.review_date ? `Review due ${showDate(data.plan.review_date)}` : "No review date set"}</p></div>
          </header>
          <PlanFigures plan={data.plan} parts={data.parts} range={range} tz={tz} today={today} print />
          <p className="mt-4 text-xs text-muted-foreground">Made {isoToZonedInput(new Date(), tz).replace("T", " ")}</p>
        </>
      )}
    </div>
  );
}
