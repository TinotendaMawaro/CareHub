"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Pencil } from "lucide-react";
import { ShiftBillingDialog } from "@/components/billing/shift-billing-dialog";
import { Button } from "@/components/ui/button";
import { money } from "@/lib/format";
import { supabase } from "@/lib/supabase/client";

export type ShiftFunding = { clientId: string; total: number; fund: string | null; hasFunds: boolean; percent: number };

/** What each client on a shift is billed and which fund pays. Null until loaded, or when the database has no funds yet. */
export function useShiftFunding(shiftId: string | null, version: unknown) {
  const [rows, setRows] = useState<ShiftFunding[] | null>(null);
  const load = useCallback(async () => {
    if (!shiftId) return null;
    const { data, error } = await supabase.from("shift_client_cost").select("client_id,total,fund_id,billed_percent").eq("shift_id", shiftId);
    if (error || !data) return null;
    const { data: funds } = data.length ? await supabase.from("client_funds").select("id,client_id,name").in("client_id", data.map((r) => r.client_id)) : { data: [] };
    return data.map((r) => ({
      clientId: r.client_id as string, total: Number(r.total), percent: Number(r.billed_percent),
      fund: (funds ?? []).find((f) => f.id === r.fund_id)?.name ?? null, hasFunds: (funds ?? []).some((f) => f.client_id === r.client_id),
    }));
  }, [shiftId]);
  useEffect(() => { let live = true; void load().then((r) => live && setRows(r)); return () => { live = false; }; }, [load, version]);
  return rows;
}

/** Only for clients who use funds, so organisations that do not are never nagged. */
export function UnfundedBanner({ rows, names }: { rows: ShiftFunding[] | null; names: Map<string, string> }) {
  const missing = (rows ?? []).filter((r) => r.hasFunds && !r.fund && r.percent > 0);
  if (!missing.length) return null;
  return (
    <p className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      {rows!.length === 1 ? "This shift has no fund assigned." : `No fund assigned for ${missing.map((r) => names.get(r.clientId) ?? "a client").join(", ")}.`} Choose one under Money.
    </p>
  );
}

export function ShiftClientBilling({ shiftId, date, rows, names, onSaved }: { shiftId: string; date: string; rows: ShiftFunding[] | null; names: Map<string, string>; onSaved: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  if (!rows?.length) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{rows.length === 1 ? "Client billing" : "Billing by client"}</h3>
      {rows.map((r) => (
        <div key={r.clientId} className="flex items-center justify-between gap-3 text-sm">
          <span className="min-w-0">{names.get(r.clientId) ?? "Client"}<span className="block text-xs text-muted-foreground">{r.fund ?? "No fund"}</span></span>
          <span className="flex items-center gap-1 tabular-nums">{money(r.total)}
            <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Edit billing for ${names.get(r.clientId) ?? "client"}`} onClick={() => setEditing(r.clientId)}><Pencil className="h-3.5 w-3.5" /></Button></span>
        </div>
      ))}
      {editing && <ShiftBillingDialog target={{ shiftId, clientId: editing, clientName: names.get(editing) ?? "this client", date }} onClose={() => setEditing(null)} onSaved={onSaved} />}
    </section>
  );
}
