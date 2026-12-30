"use client";

import { useState } from "react";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { showDate } from "@/components/clients/client-journey";
import { useToast } from "@/hooks/use-toast";
import { splitPeriods, sum, type Fund, type FundPeriod } from "@/lib/billing";
import { billingRpc } from "@/lib/billing-rpc";
import { plainError } from "@/lib/document-files";
import { money } from "@/lib/format";
import { parseRpcError } from "@/lib/shift-rpc";
import { addDays } from "@/lib/week";

const SPLITS: [number, string][] = [[1, "Monthly"], [3, "Every 3 months"], [6, "Every 6 months"]];

/** Mount only while open. Fund null means a new one. */
export function FundDialog({ clientId, fund, first, today, onClose, onSaved }: { clientId: string; fund: Fund | null; first: boolean; today: string; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [name, setName] = useState(fund?.name ?? "");
  const [from, setFrom] = useState(fund?.starts_on ?? today);
  const [to, setTo] = useState(fund?.expires_on ?? addDays(today, 364));
  const [amount, setAmount] = useState(fund ? String(fund.amount) : "");
  const [isDefault, setDefault] = useState(fund?.is_default ?? first);
  const [periods, setPeriods] = useState<FundPeriod[]>(fund?.periods ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const split = periods.length > 0;
  const total = Number(amount);
  const divide = (months: number, a = from, b = to, n = total) => setPeriods(splitPeriods(a, b, months, n || 0));
  // New dates or a new total make the old split wrong, so divide it again at the same length.
  const months = split && periods.length > 1 ? Math.max(1, Math.round((Date.parse(periods[1].starts_on) - Date.parse(periods[0].starts_on)) / 86_400_000 / 30.4)) : 3;
  const redo = (a: string, b: string, n: number) => { if (split) divide(months, a, b, n); };
  const off = split ? Math.round((sum(periods, (p) => p.amount) - total) * 100) / 100 : 0;

  async function save(release = false): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      const id = await billingRpc.saveFund({ id: fund?.id, client_id: clientId, name: name.trim(), starts_on: from, expires_on: to, amount: total, is_default: isDefault, periods, release });
      toast({ title: fund ? "Fund saved" : "Fund added" });
      onSaved();
      onClose();
      if (!fund) await offerExisting(id);
    } catch (e) {
      const { code, message } = parseRpcError(e);
      if (code === "fund_dates" && !release) {
        setBusy(false);
        if (await confirmDialog({ title: "Some bookings will have no fund", description: `${message[0].toUpperCase()}${message.slice(1)}. The bookings themselves are kept.`, confirmLabel: "Save anyway" })) return save(true);
        return;
      }
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  }

  /** A new fund usually arrives after shifts are already booked: offer to cover them. */
  async function offerExisting(id: string) {
    const open = await billingRpc.unfunded(from, to, clientId).catch(() => []);
    if (!open.length) return;
    if (!(await confirmDialog({
      title: `Use this fund for ${open.length} shift${open.length === 1 ? "" : "s"} already booked?`,
      description: `They fall within the fund's dates, have no fund, and cost ${money(sum(open, (s) => Number(s.cost)))}. Shifts are covered in date order for as long as the money lasts.`,
      confirmLabel: "Use this fund", cancelLabel: "Not now",
    }))) return;
    try {
      const r = await billingRpc.assign(open.map((s) => s.shift_id), clientId, id);
      toast({ title: `${r.assigned} shift${r.assigned === 1 ? "" : "s"} covered`, description: r.short ? `${r.short} did not fit in the balance.` : undefined });
      onSaved();
    } catch (e) {
      toast({ title: "The fund was added, but the shifts were not changed", description: plainError(e), variant: "destructive" });
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{fund ? `Edit ${fund.name}` : "Add a fund"}</DialogTitle>
          <DialogDescription>Shifts, travel and fixed billing draw from the fund you give them.</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-4">
          <div><Label htmlFor="fund-name">Fund name</Label><Input id="fund-name" required maxLength={80} placeholder="For example: Core supports" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div><Label htmlFor="fund-from">Starts</Label><Input id="fund-from" type="date" required value={from} onChange={(e) => { setFrom(e.target.value); redo(e.target.value, to, total); }} /></div>
            <div><Label htmlFor="fund-to">Expires</Label><Input id="fund-to" type="date" required min={from} value={to} onChange={(e) => { setTo(e.target.value); redo(from, e.target.value, total); }} /></div>
          </div>
          <div><Label htmlFor="fund-amount">Amount ($)</Label><Input id="fund-amount" type="number" inputMode="decimal" required min={0} max={9999999999} step="0.01" value={amount} onChange={(e) => { setAmount(e.target.value); redo(from, to, Number(e.target.value)); }} /></div>
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <Label htmlFor="fund-default" className="space-y-1 font-normal"><span className="block font-medium">Default fund</span><span className="block text-xs text-muted-foreground">New shifts for this client use it automatically while it is current.</span></Label>
            <Switch id="fund-default" checked={isDefault} onCheckedChange={setDefault} />
          </div>
          <div className="space-y-3 rounded-lg border p-3">
            <div className="flex items-start justify-between gap-4">
              <Label htmlFor="fund-split" className="space-y-1 font-normal"><span className="block font-medium">Split into funding periods</span><span className="block text-xs text-muted-foreground">Money is released a period at a time. Whatever is not spent carries into the next period.</span></Label>
              <Switch id="fund-split" checked={split} disabled={!from || !to || to < from || !(total > 0)} onCheckedChange={(v) => (v ? divide(3) : setPeriods([]))} />
            </div>
            {split && (
              <>
                <div className="flex flex-wrap gap-1">{SPLITS.map(([m, label]) => <Button key={m} type="button" size="sm" variant="outline" onClick={() => divide(m)}>{label}</Button>)}</div>
                <ul className="max-h-56 space-y-2 overflow-y-auto pr-1">
                  {periods.map((p, i) => (
                    <li key={p.starts_on} className="flex items-center justify-between gap-3 text-sm">
                      <span>{showDate(p.starts_on)} to {showDate(p.ends_on)}</span>
                      <Input type="number" min={0} step="0.01" className="h-9 w-32 text-right" aria-label={`Amount from ${showDate(p.starts_on)}`} value={p.amount} onChange={(e) => setPeriods(periods.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value) } : x)))} />
                    </li>
                  ))}
                </ul>
                {off !== 0 && <p className="text-sm text-destructive">The periods are {money(Math.abs(off))} {off > 0 ? "over" : "under"} the fund amount.</p>}
              </>
            )}
          </div>
          {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim() || amount === "" || off !== 0}>{busy ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
