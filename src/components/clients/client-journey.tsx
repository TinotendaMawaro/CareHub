"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { statusMeta } from "@/lib/client-lifecycle";
import { supabase } from "@/lib/supabase/client";
import type { Client } from "@/lib/types";
import { cn } from "@/lib/utils";

type Step = { id: number; to_status: string; starts_on: string | null; ends_on: string | null; note: string | null; changed_by: string | null; changed_at: string };

export const showDate = (d: string | Date) =>
  new Date(typeof d === "string" && d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

/** Every status the client has been through, newest first. */
export function ClientJourney({ client }: { client: Client }) {
  const [steps, setSteps] = useState<Step[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const stamp = `${client.status}|${client.statusStart}|${client.statusEnd}`;

  useEffect(() => {
    let live = true;
    void (async () => {
      const { data } = await supabase.from("client_status_history").select("id,to_status,starts_on,ends_on,note,changed_by,changed_at").eq("client_id", client.id).order("id", { ascending: false });
      const rows = (data ?? []) as Step[];
      const ids = [...new Set(rows.map((r) => r.changed_by).filter((x): x is string => !!x))];
      const { data: people } = ids.length ? await supabase.from("staff_directory").select("id,name").in("id", ids) : { data: [] };
      if (!live) return;
      setSteps(rows);
      setNames(Object.fromEntries((people ?? []).map((p) => [p.id, p.name])));
    })();
    return () => { live = false; };
  }, [client.id, stamp]);

  if (steps.length === 0) return null;
  return (
    <Card>
      <CardHeader><CardTitle>Journey</CardTitle><CardDescription>Status changes. Only the office can see this.</CardDescription></CardHeader>
      <CardContent>
        <ol className="space-y-4 border-l pl-5">
          {steps.map((s) => (
            <li key={s.id} className="relative text-sm">
              <span aria-hidden className={cn("absolute -left-[1.6rem] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-card", statusMeta(s.to_status).dot)} />
              <p className="font-medium">{statusMeta(s.to_status).label}{s.starts_on && <span className="font-normal text-muted-foreground"> {showDate(s.starts_on)}{s.ends_on && ` to ${showDate(s.ends_on)}`}</span>}</p>
              {s.note && <p className="whitespace-pre-line break-words">{s.note}</p>}
              <p className="text-xs text-muted-foreground">{showDate(s.changed_at)}{s.changed_by && names[s.changed_by] ? ` by ${names[s.changed_by]}` : ""}</p>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
