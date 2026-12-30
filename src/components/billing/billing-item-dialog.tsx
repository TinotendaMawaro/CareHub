"use client";

import { useState } from "react";
import { fundLabel, selectCls } from "@/components/billing/billing-bits";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCaregivers } from "@/hooks/use-caregivers";
import { useCatalog } from "@/hooks/use-catalog";
import { useToast } from "@/hooks/use-toast";
import { defaultFund, type BillingItem, type FundOption } from "@/lib/billing";
import { billingRpc } from "@/lib/billing-rpc";
import { plainError } from "@/lib/document-files";
import { money } from "@/lib/format";
import { addDays } from "@/lib/week";

export const FREQUENCY: Record<BillingItem["frequency"], string> = { once: "Once", weekly: "Weekly", fortnightly: "Every 2 weeks", monthly: "Monthly" };

/** Add or edit a fixed charge (weekly SIL) or a billable task. Mount only while open. */
export function BillingItemDialog({ clientId, kind, item, funds, today, onClose, onSaved }: {
  clientId: string; kind: BillingItem["kind"]; item: BillingItem | null; funds: FundOption[]; today: string; onClose: () => void; onSaved: () => void;
}) {
  const { toast } = useToast();
  const { items } = useCatalog();
  const { caregivers } = useCaregivers();
  const fixed = kind === "fixed";
  const [v, setV] = useState({
    description: item?.description ?? "", item_number: item?.item_number ?? "", quantity: String(item?.quantity ?? 1), unit_price: item ? String(item.unit_price) : "", due_on: item?.due_on ?? today,
    frequency: item?.frequency ?? (fixed ? "weekly" : "once"), ends_on: addDays(today, 364), fund_id: item ? item.fund_id ?? "" : defaultFund(funds, today), caregiver_id: item?.caregiver_id ?? "", status: item?.status ?? "open",
  });
  const [scope, setScope] = useState<"this" | "following">("this");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV((x) => ({ ...x, ...p }));
  const invoiced = !!item?.invoice_line_id;
  const fund = funds.find((f) => f.id === v.fund_id);
  const total = (Number(v.quantity) || 0) * (Number(v.unit_price) || 0);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const n = await billingRpc.saveItem({ ...v, id: item?.id, scope, client_id: clientId, kind, quantity: Number(v.quantity), unit_price: Number(v.unit_price) });
      toast({ title: item ? "Saved" : n === 1 ? "Added" : `${n} charges added`, description: !item && n > 1 && fund && v.ends_on > fund.expires_on ? "Charges after the fund ends have no fund." : undefined });
      onSaved(); onClose();
    } catch (err) { setError(plainError(err)); setBusy(false); }
  }
  async function remove() {
    if (!item || !(await confirmDialog({ title: scope === "following" ? "Remove this and every later charge?" : "Remove this charge?", confirmLabel: "Remove", destructive: true }))) return;
    setBusy(true);
    try { const n = await billingRpc.removeItem(item.id, scope); toast({ title: `${n} removed` }); onSaved(); onClose(); }
    catch (err) { setError(plainError(err)); setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{item ? "Edit" : "Add"} {fixed ? "fixed billing" : "billable task"}</DialogTitle>
          <DialogDescription>{invoiced ? "This is on an invoice, so it cannot be changed. Void the invoice first." : fixed ? "A set amount, once or on a regular cycle, such as weekly SIL. It is invoiced when it falls due." : "Work billed on its own, such as writing a report. It is invoiced once it is done."}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <fieldset disabled={invoiced || busy} className="space-y-4">
            <div><Label htmlFor="bi-desc">Description</Label><Input id="bi-desc" required maxLength={200} value={v.description} placeholder={fixed ? "Weekly SIL" : "Progress report"} onChange={(e) => set({ description: e.target.value })} /></div>
            <div><Label htmlFor="bi-item">Price guide item (optional)</Label>
              <select id="bi-item" className={selectCls} value={v.item_number} onChange={(e) => { const p = items.find((i) => i.itemNumber === e.target.value)?.priceNational; set({ item_number: e.target.value, ...(p != null && v.unit_price === "" && { unit_price: String(p) }) }); }}>
                <option value="">None</option>
                {v.item_number && !items.some((i) => i.itemNumber === v.item_number) && <option value={v.item_number}>{v.item_number}</option>}
                {items.map((i) => <option key={i.itemNumber} value={i.itemNumber}>{i.itemNumber} - {i.name}</option>)}
              </select></div>
            <div className="grid grid-cols-3 items-end gap-3">
              <div><Label htmlFor="bi-qty">{fixed ? "Quantity" : "Hours or units"}</Label><Input id="bi-qty" type="number" required min={0.01} step="0.01" value={v.quantity} onChange={(e) => set({ quantity: e.target.value })} /></div>
              <div><Label htmlFor="bi-price">Rate ($)</Label><Input id="bi-price" type="number" required min={0} step="0.01" value={v.unit_price} onChange={(e) => set({ unit_price: e.target.value })} /></div>
              <p className="pb-2 text-right text-sm font-medium tabular-nums">{money(total)}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div><Label htmlFor="bi-due">{fixed && !item ? "First due" : "Due"}</Label><Input id="bi-due" type="date" required value={v.due_on} onChange={(e) => set({ due_on: e.target.value })} /></div>
              {!item && fixed && (
                <>
                  <div><Label htmlFor="bi-freq">Repeats</Label><select id="bi-freq" className={selectCls} value={v.frequency} onChange={(e) => set({ frequency: e.target.value as BillingItem["frequency"] })}>{Object.entries(FREQUENCY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                  {v.frequency !== "once" && <div><Label htmlFor="bi-end">Until</Label><Input id="bi-end" type="date" required min={v.due_on} value={v.ends_on} onChange={(e) => set({ ends_on: e.target.value })} /></div>}
                </>
              )}
              {(item || !fixed) && (
                <div className="sm:col-span-2"><Label htmlFor="bi-status">Status</Label>
                  <select id="bi-status" className={selectCls} value={v.status} onChange={(e) => set({ status: e.target.value as BillingItem["status"] })}>
                    {fixed ? <option value="open">Bill when due</option> : <><option value="open">To do</option><option value="done">Done, ready to invoice</option></>}
                    <option value="skipped">{fixed ? "Skip, do not bill" : "Not going ahead"}</option>
                  </select></div>
              )}
            </div>
            {!fixed && <div><Label htmlFor="bi-staff">Staff (optional)</Label><select id="bi-staff" className={selectCls} value={v.caregiver_id} onChange={(e) => set({ caregiver_id: e.target.value })}><option value="">Nobody chosen</option>{caregivers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>}
            {funds.length > 0 && <div><Label htmlFor="bi-fund">Fund</Label><select id="bi-fund" className={selectCls} value={v.fund_id} onChange={(e) => set({ fund_id: e.target.value })}><option value="">No fund</option>{funds.map((f) => <option key={f.id} value={f.id}>{fundLabel(f)}</option>)}</select></div>}
            {item?.series_id && <div><Label htmlFor="bi-scope">Apply to</Label><select id="bi-scope" className={selectCls} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}><option value="this">This charge only</option><option value="following">This and every later charge</option></select>
              {scope === "following" && <p className="mt-1 text-xs text-muted-foreground">Dates and status change on this one only.</p>}</div>}
          </fieldset>
          {error && <p role="alert" className="mt-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
          <DialogFooter className="mt-5 gap-2 sm:justify-between">
            {item && !invoiced ? <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => void remove()}>Remove</Button> : <span />}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{invoiced ? "Close" : "Cancel"}</Button>
              {!invoiced && <Button type="submit" disabled={busy || !v.description.trim()}>{busy ? "Saving..." : "Save"}</Button>}
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
