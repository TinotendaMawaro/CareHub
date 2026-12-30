"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/hooks/use-auth";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase/client";

const KINDS = {
  client: { table: "clients", column: "client_type", list: "clientTypes", label: "Client type", none: "No type" },
  staff: { table: "caregivers", column: "job_title", list: "jobTitles", label: "Job title", none: "No job title" },
} as const;

/** A client's type or a staff member's job title, picked from the organisation's own list. Saves on change. */
export function CategoryField({ kind, id }: { kind: keyof typeof KINDS; id: string }) {
  const k = KINDS[kind];
  const { org } = useOrganisation();
  const { isOffice, isAdmin } = useAuth();
  const { toast } = useToast();
  const [value, setValue] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing">("loading");

  useEffect(() => {
    let live = true;
    void supabase.from(k.table).select(k.column).eq("id", id).maybeSingle().then(({ data, error }) => {
      if (!live) return;
      if (error) { setState("missing"); return; }
      setValue(((data as Record<string, string | null> | null)?.[k.column]) ?? null);
      setState("ready");
    });
    return () => { live = false; };
  }, [k.table, k.column, id]);

  const options = org[k.list];
  // keep a value that has since been removed from the list, so it is not silently lost
  const all = value && !options.includes(value) ? [...options, value] : options;

  async function change(v: string) {
    const next = v || null;
    const before = value;
    setValue(next);
    const { error } = await supabase.from(k.table).update({ [k.column]: next }).eq("id", id);
    if (error) {
      setValue(before);
      toast({ title: "Could not save", description: error.message, variant: "destructive" });
    } else toast({ title: `${k.label} saved` });
  }

  if (state === "missing") return null;
  return (
    <div>
      <p className="text-sm text-muted-foreground">{k.label}</p>
      {isOffice ? (
        <select aria-label={k.label} disabled={state !== "ready"} value={value ?? ""} onChange={(e) => void change(e.target.value)}
          className="mt-0.5 h-9 w-full max-w-xs rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <option value="">{k.none}</option>
          {all.map((o) => <option key={o} value={o}>{o}{options.includes(o) ? "" : " (no longer on the list)"}</option>)}
        </select>
      ) : (
        <p className="font-medium">{value ?? "-"}</p>
      )}
      {isOffice && options.length === 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          {isAdmin ? <>Add {kind === "client" ? "client types" : "job titles"} in <Link className="underline" href="/dashboard/settings?tab=people">Settings</Link>.</> : `An administrator can add ${kind === "client" ? "client types" : "job titles"} in Settings.`}
        </p>
      )}
    </div>
  );
}
