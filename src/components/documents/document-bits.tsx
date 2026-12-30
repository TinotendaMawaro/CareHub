"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { expiryState } from "@/lib/documents";
import { showDate } from "@/components/clients/client-journey";
import { cn } from "@/lib/utils";

export const fieldCls = "h-9 rounded-md border border-input bg-background px-2 text-sm disabled:opacity-60";

/** Signatures are evidence, so always show the year: "3 Jan 2027, 09:15". */
export const stamp = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(new Date(iso));

const TONE = {
  none: "text-muted-foreground",
  valid: "text-foreground",
  expiring: "border-amber-300 bg-amber-50 text-amber-800",
  expired: "border-destructive/40 bg-destructive/10 text-destructive",
};

export const validDate = (d: string) => d === "" || (d >= "2000-01-01" && d <= "2100-12-31");

/** Colour-coded expiry that opens into an editor. */
export function ExpiryCell({ value, today, name, onSave }: { value: string | null; today: string; name: string; onSave: (v: string | null) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const state = expiryState(value, today);
  const save = async (v: string | null) => {
    setBusy(true);
    await onSave(v);
    setBusy(false);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); setDraft(value ?? ""); }}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Change expiry of ${name}`} className={cn("whitespace-nowrap rounded-md border px-2 py-1 text-left text-xs hover:border-primary", TONE[state])}>
          {value ? showDate(value) : "Never expires"}
          {state === "expired" && <span className="block font-semibold">Expired</span>}
          {state === "expiring" && <span className="block font-semibold">Expiring soon</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-60 space-y-3" align="start">
        <Input type="date" aria-label="Expiry date" value={draft} min="2000-01-01" max="2100-12-31" onChange={(e) => setDraft(e.target.value)} />
        <div className="flex justify-between gap-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)}>Never expires</Button>
          <Button size="sm" disabled={busy || !draft || !validDate(draft)} onClick={() => void save(draft)}>Save</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
