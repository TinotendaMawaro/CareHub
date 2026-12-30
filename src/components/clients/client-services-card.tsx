"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Star, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/use-auth";
import { useShiftTypes } from "@/hooks/use-shift-types";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase/client";

type Row = { id: string; support_family: string; shift_type_id: string | null; is_default: boolean };

const selectCls =
  "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

/**
 * The services (support families) a client is funded for. Staff requests from the app are billed
 * under the service set for the chosen shift type, or the default one.
 */
export function ClientServicesCard({ clientId }: { clientId: string }) {
  const { isOffice } = useAuth();
  const { types } = useShiftTypes();
  const { toast } = useToast();
  const [rows, setRows] = useState<Row[]>([]);
  const [families, setFamilies] = useState<{ family_key: string; label: string }[]>([]);
  const [fresh, setFresh] = useState({ family: "", type: "" });
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    const [r, f] = await Promise.all([
      supabase.from("client_services").select("id,support_family,shift_type_id,is_default").eq("client_id", clientId).order("created_at"),
      supabase.from("support_families").select("family_key,label").order("label"),
    ]);
    setMissing(!!r.error);
    setRows((r.data ?? []) as Row[]);
    setFamilies((f.data ?? []) as { family_key: string; label: string }[]);
  }, [clientId]);
  useEffect(() => { void load(); }, [load]);

  const run = async (label: string, fn: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(true);
    const { error } = await fn();
    setBusy(false);
    if (error) {
      const msg = /duplicate key/.test(error.message)
        ? "Each shift type can point to one service only, and each service is listed once."
        : error.message;
      toast({ title: "Could not save", description: msg, variant: "destructive" });
      return;
    }
    toast({ title: label });
    await load();
  };

  const label = (k: string) => families.find((f) => f.family_key === k)?.label ?? k;
  const typeName = (id: string | null) => types.find((t) => t.id === id)?.name;
  const usedTypes = new Set(rows.map((r) => r.shift_type_id).filter(Boolean));
  const available = families.filter((f) => !rows.some((r) => r.support_family === f.family_key));

  if (missing) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Services and shift types</CardTitle>
        <CardDescription>
          The services this client is funded for. When staff ask for a shift in the app, it is billed under the service set for the shift type they pick, otherwise the default.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.length === 0 && (
          <p className="text-sm text-muted-foreground">None set. Requests use the service from this client's most recent shift.</p>
        )}
        {rows.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-2">
            <span className="min-w-0 flex-1 font-medium">{label(r.support_family)}</span>
            {r.is_default && <Badge variant="secondary" className="gap-1"><Star className="h-3 w-3" />Default</Badge>}
            <select
              aria-label={`Shift type for ${label(r.support_family)}`}
              className={`${selectCls} w-48`}
              disabled={!isOffice || busy}
              value={r.shift_type_id ?? ""}
              onChange={(e) => void run("Saved", () => supabase.from("client_services").update({ shift_type_id: e.target.value || null }).eq("id", r.id))}
            >
              <option value="">Any shift type</option>
              {types.filter((t) => t.id === r.shift_type_id || !usedTypes.has(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            {isOffice && !r.is_default && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run("Default service changed", async () => {
                const off = await supabase.from("client_services").update({ is_default: false }).eq("client_id", clientId).eq("is_default", true);
                if (off.error) return off;
                return supabase.from("client_services").update({ is_default: true }).eq("id", r.id);
              })}>Make default</Button>
            )}
            {isOffice && (
              <Button size="icon" variant="ghost" aria-label={`Remove ${label(r.support_family)}`} disabled={busy}
                onClick={() => void run("Service removed", () => supabase.from("client_services").delete().eq("id", r.id))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </div>
        ))}
        {isOffice && available.length > 0 && (
          <div className="flex flex-wrap items-end gap-2 rounded-lg border border-dashed p-2">
            <div className="min-w-48 flex-1">
              <Label htmlFor="svc-family" className="text-xs">Service</Label>
              <select id="svc-family" className={selectCls} value={fresh.family} onChange={(e) => setFresh({ ...fresh, family: e.target.value })}>
                <option value="">Choose a service</option>
                {available.map((f) => <option key={f.family_key} value={f.family_key}>{f.label}</option>)}
              </select>
            </div>
            <div className="w-48">
              <Label htmlFor="svc-type" className="text-xs">For shift type</Label>
              <select id="svc-type" className={selectCls} value={fresh.type} onChange={(e) => setFresh({ ...fresh, type: e.target.value })}>
                <option value="">Any shift type</option>
                {types.filter((t) => !usedTypes.has(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
            <Button size="sm" disabled={!fresh.family || busy} onClick={() => void run("Service added", async () => {
              const res = await supabase.from("client_services").insert({
                client_id: clientId, support_family: fresh.family, shift_type_id: fresh.type || null, is_default: rows.length === 0,
              });
              if (!res.error) setFresh({ family: "", type: "" });
              return res;
            })}>
              <Plus className="mr-1 h-4 w-4" />Add service
            </Button>
          </div>
        )}
        {rows.some((r) => r.shift_type_id) && (
          <p className="text-xs text-muted-foreground">
            {rows.filter((r) => r.shift_type_id).map((r) => `${typeName(r.shift_type_id)} shifts bill as ${label(r.support_family)}`).join(". ")}.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
