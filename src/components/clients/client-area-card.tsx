"use client";

import { useEffect, useState } from "react";
import { MapPinned } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase/client";

const MMM = [
  { v: 1, label: "MMM 1 - Metropolitan" },
  { v: 2, label: "MMM 2 - Regional centre" },
  { v: 3, label: "MMM 3 - Large rural town" },
  { v: 4, label: "MMM 4 - Medium rural town" },
  { v: 5, label: "MMM 5 - Small rural town" },
  { v: 6, label: "MMM 6 - Remote" },
  { v: 7, label: "MMM 7 - Very remote" },
];

/** NDIS remote and very remote prices apply in MMM 6 and 7. */
export const regionForMmm = (m: number | null) => (m === 7 ? "very_remote" : m === 6 ? "remote" : "national");

export function travelCapText(m: number | null) {
  if (m === null) return "Not set, so travel is capped at 30 minutes per trip (as for MMM 1-3).";
  if (m <= 3) return "Travel time can be claimed up to 30 minutes per worker per trip.";
  if (m <= 5) return "Travel time can be claimed up to 60 minutes per worker per trip.";
  return "No set travel limit: agree travel with the participant. Remote prices apply.";
}

/**
 * Where the client lives on the Modified Monash Model. It sets the provider travel cap and the
 * NDIS price region (remote prices in MMM 6, very remote in MMM 7).
 */
export function ClientAreaCard({ clientId }: { clientId: string }) {
  const { isOffice } = useAuth();
  const { toast } = useToast();
  const [mmm, setMmm] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void supabase.from("clients").select("mmm").eq("id", clientId).maybeSingle().then(({ data, error }) => {
      setMissing(!!error);
      setMmm((data as { mmm: number | null } | null)?.mmm ?? null);
      setLoaded(true);
    });
  }, [clientId]);

  async function save(next: number | null) {
    setBusy(true);
    const { error } = await supabase.from("clients").update({ mmm: next, price_region: regionForMmm(next) }).eq("id", clientId);
    setBusy(false);
    if (error) {
      toast({ title: "Could not save", description: error.message, variant: "destructive" });
      return;
    }
    setMmm(next);
    toast({ title: "Area saved", description: next && next >= 6 ? "Remote prices now apply to new shifts." : undefined });
  }

  if (missing || !loaded) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><MapPinned className="h-5 w-5" />Area and travel</CardTitle>
        <CardDescription>
          The Modified Monash Model (MMM) area where support happens. It decides how much provider travel time you can bill, and whether remote prices apply.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="max-w-sm">
          <Label htmlFor="client-mmm">MMM area</Label>
          <select id="client-mmm" disabled={!isOffice || busy} value={mmm ?? ""}
            onChange={(e) => void save(e.target.value ? Number(e.target.value) : null)}
            className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
            <option value="">Not set</option>
            {MMM.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
          </select>
        </div>
        <p className="text-sm text-muted-foreground">{travelCapText(mmm)}</p>
        <p className="text-xs text-muted-foreground">
          Look up the address on the Health Workforce Locator (health.gov.au) to find its MMM area.
        </p>
      </CardContent>
    </Card>
  );
}
