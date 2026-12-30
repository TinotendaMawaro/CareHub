"use client";

import { useEffect, useMemo, useState } from "react";
import { FundPicker, selectCls, useForecast } from "@/components/billing/billing-bits";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useCatalog } from "@/hooks/use-catalog";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { chargeOf, type Attendance, type BillingRow, type FundOption } from "@/lib/billing";
import { billingRpc, type ShiftBillingPatch } from "@/lib/billing-rpc";
import { plainError } from "@/lib/document-files";
import { formatWhen, isoToZonedInput, money } from "@/lib/format";
import { shiftRpc } from "@/lib/shift-rpc";

type Target = { shiftId: string; clientId: string; clientName: string; date: string };

const ATTENDANCE: [Attendance, string][] = [["present", "Attended"], ["absent_billed", "Absent, still billed (short notice)"], ["absent", "Absent, not billed"]];

/** How one client is billed for one shift. Mount only while open. */
export function ShiftBillingDialog({ target, onClose, onSaved }: { target: Target; onClose: () => void; onSaved: () => void }) {
  const [row, setRow] = useState<BillingRow | null>(null);
  const [funds, setFunds] = useState<FundOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const { shiftId, clientId, date } = target;
  useEffect(() => {
    let live = true;
    Promise.all([billingRpc.report(clientId, date, date), billingRpc.options([clientId])]).then(([rows, f]) => {
      if (!live) return;
      const found = rows.find((r) => r.shift_id === shiftId);
      if (!found) return setError("That shift no longer exists.");
      setFunds(f); setRow(found);
    }, (e) => live && setError(plainError(e)));
    return () => { live = false; };
  }, [shiftId, clientId, date]);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Billing for {target.clientName}</DialogTitle>
          <DialogDescription>Changes what this client is charged. Staff hours and pay are not affected.</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>
          : row ? <Form row={row} funds={funds} target={target} onClose={onClose} onSaved={onSaved} />
          : <p className="py-8 text-center text-sm text-muted-foreground">Loading...</p>}
      </DialogContent>
    </Dialog>
  );
}

function Form({ row, funds, target, onClose, onSaved }: { row: BillingRow; funds: FundOption[]; target: Target; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const { org } = useOrganisation();
  const { items } = useCatalog();
  const tz = org.timezone;
  const hhmm = (iso: string) => isoToZonedInput(iso, tz).slice(11, 16);
  const travel = chargeOf(row, "travel_km"), transport = chargeOf(row, "transport_km"), expense = chargeOf(row, "expense");
  const [v, setV] = useState({
    item: row.item_number ?? "", fund: row.fund_id ?? "", attendance: row.attendance, start: hhmm(row.attend_start), end: hhmm(row.attend_end), updateShift: false, comment: row.comment ?? "",
    travelKm: String(travel?.quantity ?? ""), travelItem: travel?.item ?? "", travelRate: String(travel?.rate ?? ""),
    transportKm: String(transport?.quantity ?? ""), transportItem: transport?.item ?? "", transportRate: String(transport?.rate ?? ""),
    travelMinutes: String(Math.round((chargeOf(row, "travel_time")?.quantity ?? 0) * 60) || ""), expense: String(expense?.amount ?? ""), expenseNote: expense?.description ?? "",
  });
  const set = (p: Partial<typeof v>) => setV((x) => ({ ...x, ...p }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const locked = row.approved;
  // Changing only the fund or comment must not rewrite the prices.
  const travelItems = useMemo(() => {
    const likely = items.filter((i) => /travel|transport|\bkms?\b|kilomet/i.test(i.name) && i.unit === "Each");
    return likely.length ? likely : items;
  }, [items]);
  const rateOf = (item: string) => items.find((i) => i.itemNumber === item)?.priceNational;
  const shiftRate = row.lines[0]?.rate ?? 0;
  const others = row.charges.filter((c) => c.kind === "other").reduce((a, c) => a + c.amount, 0);
  const extra = locked ? row.charges.reduce((a, c) => a + c.amount, 0)
    : others + (Number(v.travelKm) || 0) * (Number(v.travelRate) || 0) + (Number(v.transportKm) || 0) * (Number(v.transportRate) || 0)
      + ((Number(v.travelMinutes) || 0) / 60) * shiftRate + (Number(v.expense) || 0);
  const forecast = useForecast(v.fund ? {
    client_id: target.clientId, fund_id: v.fund, dates: [row.date], ratio: row.ratio, support_family: row.support_family, ignore_shift: row.shift_id,
    blocks: [{ start_time: v.start, end_time: v.end, item_number: v.item || row.shift_item, is_sleepover: row.is_sleepover }], extra: Math.round(extra * 100) / 100, absent: v.attendance === "absent",
  } : null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!locked && Number(v.travelKm) > 0 && !v.travelItem) return setError("Choose the price guide item for provider travel.");
    if (!locked && Number(v.transportKm) > 0 && !v.transportItem) return setError("Choose the price guide item for client transport.");
    let fund: string | null = v.fund || null;
    if (fund && fund !== row.fund_id && forecast.data?.short) {
      if (!(await confirmDialog({ title: "This fund is likely to run out", description: "The shift costs more than the fund has available for that date. You can save it with no fund assigned, or go back and choose another.", confirmLabel: "Save with no fund", cancelLabel: "Go back" }))) return;
      fund = null;
    }
    const patch: ShiftBillingPatch = { fund_id: fund, comment: v.comment };
    if (!locked) {
      Object.assign(patch, {
        item_number: v.item || null, attendance: v.attendance, start: v.start, end: v.end, update_shift: v.updateShift,
        travel: { km: Number(v.travelKm) || 0, item: v.travelItem || null, ...(v.travelRate !== "" && { rate: Number(v.travelRate) }) },
        transport: { km: Number(v.transportKm) || 0, item: v.transportItem || null, ...(v.transportRate !== "" && { rate: Number(v.transportRate) }) },
        travel_minutes: Number(v.travelMinutes) || 0, expense: { amount: Number(v.expense) || 0, note: v.expenseNote },
      });
    }
    setBusy(true);
    try {
      await billingRpc.setShift(row.shift_id, target.clientId, patch);
      toast({ title: "Billing saved" });
      onSaved();
      onClose();
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  }

  async function removeClient() {
    if (!(await confirmDialog({ title: `Remove ${target.clientName} from this shift?`, description: "The shift goes ahead for the other clients. This client will not be billed for it.", confirmLabel: "Remove from shift", destructive: true }))) return;
    setBusy(true);
    try { await shiftRpc.removeClient(row.shift_id, target.clientId); toast({ title: "Removed from the shift" }); onSaved(); onClose(); }
    catch (err) { setError(plainError(err)); setBusy(false); }
  }

  const km = (kind: "travel" | "transport", label: string) => (
    <div className="grid gap-2 sm:grid-cols-[6rem_1fr_6rem]">
      <div><Label htmlFor={`${kind}-km`} className="text-xs">{label}</Label><Input id={`${kind}-km`} type="number" min={0} max={1000} step="0.1" placeholder="0 km" value={v[`${kind}Km`]} onChange={(e) => set({ [`${kind}Km`]: e.target.value })} /></div>
      <div><Label htmlFor={`${kind}-item`} className="text-xs">Price guide item</Label>
        <select id={`${kind}-item`} className={selectCls} value={v[`${kind}Item`]} onChange={(e) => set({ [`${kind}Item`]: e.target.value, [`${kind}Rate`]: String(rateOf(e.target.value) ?? "") })}>
          <option value="">Choose</option>
          {v[`${kind}Item`] && !travelItems.some((i) => i.itemNumber === v[`${kind}Item`]) && <option value={v[`${kind}Item`]}>{v[`${kind}Item`]}</option>}
          {travelItems.map((i) => <option key={i.itemNumber} value={i.itemNumber}>{i.itemNumber} - {i.name}</option>)}
        </select></div>
      <div><Label htmlFor={`${kind}-rate`} className="text-xs">$ per km</Label><Input id={`${kind}-rate`} type="number" min={0} step="0.01" value={v[`${kind}Rate`]} onChange={(e) => set({ [`${kind}Rate`]: e.target.value })} /></div>
    </div>
  );

  return (
    <form onSubmit={submit} className="space-y-5">
      <p className="text-sm font-medium">{formatWhen(row.start_time, tz)} to {hhmm(row.end_time)}{row.staff.length > 0 && <span className="font-normal text-muted-foreground"> with {row.staff.join(", ")}</span>}</p>
      {locked && <p className="rounded-md bg-muted p-3 text-sm">{row.invoice ? `This shift is on invoice ${row.invoice}` : "This shift is approved"}, so its price is final. You can still change the fund and comment.</p>}

      <fieldset disabled={locked} className="space-y-4">
        <div>
          <Label htmlFor="sb-item">Price for this client</Label>
          <select id="sb-item" className={selectCls} value={v.item} onChange={(e) => set({ item: e.target.value })}>
            <option value="">{row.shift_item ? `Same as the shift (${row.shift_item})` : row.support_family ? "Automatic by time of day" : "No price chosen"}</option>
            {v.item && !items.some((i) => i.itemNumber === v.item) && <option value={v.item}>{v.item}</option>}
            {items.filter((i) => i.isSleepover === row.is_sleepover || i.itemNumber === v.item).map((i) => <option key={i.itemNumber} value={i.itemNumber}>{i.itemNumber} - {i.name} ({money(i.priceNational)}/{i.unit.toLowerCase()})</option>)}
          </select>
        </div>
        <div className="grid gap-4 sm:grid-cols-[1fr_7rem_7rem]">
          <div><Label htmlFor="sb-att">Attendance</Label><select id="sb-att" className={selectCls} value={v.attendance} onChange={(e) => set({ attendance: e.target.value as Attendance })}>{ATTENDANCE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div><Label htmlFor="sb-start">Start</Label><Input id="sb-start" type="time" required value={v.start} onChange={(e) => set({ start: e.target.value })} /></div>
          <div><Label htmlFor="sb-end">End</Label><Input id="sb-end" type="time" required value={v.end} onChange={(e) => set({ end: e.target.value })} /></div>
        </div>
        <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={v.updateShift} disabled={locked} onCheckedChange={(c) => set({ updateShift: !!c })} /><span>Change the shift&apos;s own times too<span className="block text-xs text-muted-foreground">Off: only this client&apos;s attendance changes, and it must fall inside the shift ({hhmm(row.start_time)} to {hhmm(row.end_time)}).</span></span></label>

        <div className="space-y-3 rounded-lg border p-3">
          <p className="text-sm font-medium">Travel and expenses</p>
          {!locked && row.logged_km > 0 && Number(v.travelKm) !== row.logged_km && (
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">Staff logged {row.logged_km} km{row.clients > 1 ? ` for the whole shift (${row.clients} clients)` : ""}.<Button type="button" size="sm" variant="outline" className="h-7" onClick={() => set({ travelKm: String(row.logged_km) })}>Use {row.logged_km} km</Button></p>
          )}
          {!locked && row.logged_expense > 0 && Number(v.expense) !== row.logged_expense && (
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">An expense of {money(row.logged_expense)} was recorded.<Button type="button" size="sm" variant="outline" className="h-7" onClick={() => set({ expense: String(row.logged_expense) })}>Bill it</Button></p>
          )}
          {km("travel", "Travel km")}
          {km("transport", "Transport km")}
          <div className="grid gap-2 sm:grid-cols-[6rem_6rem_1fr]">
            <div><Label htmlFor="sb-mins" className="text-xs">Travel mins</Label><Input id="sb-mins" type="number" min={0} max={600} placeholder="0" disabled={row.is_sleepover} value={v.travelMinutes} onChange={(e) => set({ travelMinutes: e.target.value })} /></div>
            <div><Label htmlFor="sb-exp" className="text-xs">Expense $</Label><Input id="sb-exp" type="number" min={0} step="0.01" placeholder="0.00" value={v.expense} onChange={(e) => set({ expense: e.target.value })} /></div>
            <div><Label htmlFor="sb-note" className="text-xs">What was it for?</Label><Input id="sb-note" maxLength={200} value={v.expenseNote} onChange={(e) => set({ expenseNote: e.target.value })} /></div>
          </div>
          <p className="text-xs text-muted-foreground">Travel is staff getting to the client. Transport is driving the client somewhere. Travel minutes are billed at the shift&apos;s hourly rate.</p>
        </div>
      </fieldset>

      {funds.length > 0 && <FundPicker id="sb-fund" label="Fund" single funds={funds} date={row.date} value={v.fund} forecast={forecast} onChange={(fund) => set({ fund })} />}
      <div><Label htmlFor="sb-comment">Comment (office only)</Label><Textarea id="sb-comment" rows={2} maxLength={1000} value={v.comment} onChange={(e) => set({ comment: e.target.value })} /></div>
      {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      <DialogFooter className="gap-2 sm:justify-between">
        {row.clients > 1 && !locked ? <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => void removeClient()}>Remove from shift</Button> : <span />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? "Saving..." : "Save"}</Button>
        </div>
      </DialogFooter>
    </form>
  );
}
