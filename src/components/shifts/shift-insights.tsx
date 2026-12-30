"use client";

import { useCallback, useEffect, useState } from "react";
import { AlarmClock, Blend, Check, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase/client";
import { formatTime, formatWhen, isoToZonedInput, zonedToIso } from "@/lib/format";
import { parseRpcError, shiftRpc, type AwakePeriod, type ShiftOverlap } from "@/lib/shift-rpc";
import { cn } from "@/lib/utils";
import { askConfirm, askText } from "@/components/ui/ask";

type Person = { id: string; name: string };

/** Who on this shift is also booked elsewhere at the same time. Quiet when nobody is. */
export function OverlapNote({ shiftId, start, tz, people, version }: { shiftId: string; start: string; tz: string; people: Person[]; version?: string }) {
  const [rows, setRows] = useState<ShiftOverlap[]>([]);
  useEffect(() => {
    let live = true;
    const day = isoToZonedInput(start, tz).slice(0, 10);
    shiftRpc.overlaps(day, day, shiftId).then((r) => live && setRows(r ?? [])).catch(() => live && setRows([]));
    return () => { live = false; };
  }, [shiftId, start, tz, version]);
  if (!rows.length) return null;
  const name = (id: string) => people.find((p) => p.id === id)?.name ?? "Someone";
  return (
    <div role="note" className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
      <Blend className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="space-y-0.5">
        <p className="font-semibold">Double-booked</p>
        {rows.map((o) => (
          <p key={`${o.caregiver_id}${o.other_id}`}>
            {name(o.caregiver_id)} is also on {o.other_office ? "an office shift" : o.other_label || "another shift"}, {formatTime(o.other_start, tz)}-{formatTime(o.other_end, tz)}.
          </p>
        ))}
      </div>
    </div>
  );
}

const STATUS_TONE: Record<AwakePeriod["status"], string> = {
  pending: "bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200",
  approved: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200",
  declined: "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

/**
 * Time staff were woken and worked during a sleepover. Staff log it from the app; the office
 * approves it (paid at the hourly rate on top of the sleepover allowance) and can bill it too.
 */
export function AwakePanel({
  shiftId, start, end, tz, people, editable, items, onChanged,
}: {
  shiftId: string; start: string; end: string; tz: string; people: Person[]; editable: boolean;
  items: { itemNumber: string; name: string }[]; onChanged?: () => void;
}) {
  const { toast } = useToast();
  const [rows, setRows] = useState<AwakePeriod[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ who: "", from: "", to: "", note: "" });
  const [billing, setBilling] = useState<string | null>(null);
  const [billItem, setBillItem] = useState("");

  const load = useCallback(async () => {
    const { data } = await supabase.from("shift_awake").select("*").eq("shift_id", shiftId).order("started_at");
    setRows((data ?? []) as AwakePeriod[]);
  }, [shiftId]);
  useEffect(() => { void load(); }, [load]);

  const act = async (msg: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); toast({ title: msg }); await load(); onChanged?.(); }
    catch (e) { toast({ title: "Could not save", description: parseRpcError(e).message, variant: "destructive" }); }
    finally { setBusy(false); }
  };

  // Awake times sit inside the sleepover, which crosses midnight: a time before the start is the next morning.
  const at = (hhmm: string) => {
    const s = isoToZonedInput(start, tz);
    let iso = zonedToIso(`${s.slice(0, 10)}T${hhmm}`, tz);
    if (new Date(iso).getTime() < new Date(start).getTime()) {
      const next = new Date(new Date(`${s.slice(0, 10)}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
      iso = zonedToIso(`${next}T${hhmm}`, tz);
    }
    return iso;
  };
  const hours = (a: AwakePeriod) => (new Date(a.ended_at).getTime() - new Date(a.started_at).getTime()) / 3_600_000;
  const name = (id: string) => people.find((p) => p.id === id)?.name ?? "Staff";
  const approvedHrs = (rows ?? []).filter((r) => r.status === "approved").reduce((t, r) => t + hours(r), 0);
  const pending = (rows ?? []).filter((r) => r.status === "pending").length;

  return (
    <section aria-label="Awake time" className="space-y-2 rounded-xl border border-violet-200 bg-violet-50/40 p-3 dark:border-violet-900 dark:bg-violet-950/20">
      <div className="flex items-center gap-2">
        <h3 className="flex flex-1 items-center gap-1.5 text-sm font-semibold"><AlarmClock className="h-4 w-4 text-violet-600" />Awake time</h3>
        {approvedHrs > 0 && <span className="text-xs text-muted-foreground">{approvedHrs.toFixed(2)} h approved</span>}
        {pending > 0 && <span className={cn("rounded-full px-2 text-[11px] font-semibold", STATUS_TONE.pending)}>{pending} to review</span>}
        {editable && !adding && people.length > 0 && (
          <Button size="sm" variant="ghost" className="h-7" onClick={() => { setAdding(true); setForm({ who: people[0].id, from: "", to: "", note: "" }); }}>
            <Plus className="mr-1 h-3.5 w-3.5" />Add
          </Button>
        )}
      </div>
      {rows === null ? <div className="h-8 animate-pulse rounded bg-muted" /> : rows.length === 0 && !adding && (
        <p className="text-xs text-muted-foreground">None recorded. Staff log time they were woken and working from the app; once approved it&apos;s paid at the hourly rate on top of the sleepover.</p>
      )}
      {(rows ?? []).map((a) => (
        <div key={a.id} className="space-y-1.5 rounded-lg border bg-background p-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium tabular-nums">{formatTime(a.started_at, tz)}-{formatTime(a.ended_at, tz)}</span>
            <span className="text-muted-foreground">{hours(a).toFixed(2)} h · {name(a.caregiver_id)}</span>
            <span className={cn("rounded-full px-2 text-[11px] font-semibold capitalize", STATUS_TONE[a.status])}>{a.status}{a.billed ? ", billed" : ""}</span>
            {editable && (
              <span className="ml-auto flex gap-1">
                {a.status === "pending" && <>
                  <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => act("Approved", () => shiftRpc.decideAwake(a.id, true))}><Check className="mr-1 h-3.5 w-3.5" />Approve</Button>
                  <Button size="sm" variant="ghost" className="h-7" disabled={busy}
                    onClick={async () => { const n = await askText("Why is it declined? (the staff member is told)"); if (n !== null) void act("Declined", () => shiftRpc.decideAwake(a.id, false, n)); }}>
                    <X className="mr-1 h-3.5 w-3.5" />Decline
                  </Button>
                </>}
                {a.status !== "declined" && !a.billed && items.length > 0 && (
                  <Button size="sm" variant="ghost" className="h-7" disabled={busy} onClick={() => { setBilling(billing === a.id ? null : a.id); setBillItem(""); }}>
                    {a.status === "pending" ? "Approve and bill" : "Bill it"}
                  </Button>
                )}
                <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Remove awake time" disabled={busy}
                  onClick={async () => await askConfirm("Remove this awake time?") && act("Removed", () => shiftRpc.removeAwake(a.id))}><Trash2 className="h-3.5 w-3.5" /></Button>
              </span>
            )}
          </div>
          {a.note && <p className="text-xs text-muted-foreground">&ldquo;{a.note}&rdquo;</p>}
          {a.decision_note && <p className="text-xs">Office: {a.decision_note}{a.decided_at ? ` (${formatWhen(a.decided_at, tz)})` : ""}</p>}
          {billing === a.id && (
            <div className="flex gap-2">
              <Input list="awake-items" className="h-8" placeholder="Cost code to bill, e.g. an active overnight item" value={billItem} onChange={(e) => setBillItem(e.target.value)} />
              <datalist id="awake-items">{items.map((i) => <option key={i.itemNumber} value={`${i.itemNumber} ${i.name}`} />)}</datalist>
              <Button size="sm" className="h-8" disabled={busy || !billItem.trim()}
                onClick={() => act("Approved and billed", async () => { await shiftRpc.decideAwake(a.id, true, null, billItem.trim().split(" ")[0]); setBilling(null); })}>Bill</Button>
            </div>
          )}
        </div>
      ))}
      {adding && (
        <div className="grid gap-2 rounded-lg border bg-background p-2 sm:grid-cols-4">
          <div className="sm:col-span-4">
            <Label className="text-xs" htmlFor="aw-who">Who was awake</Label>
            <select id="aw-who" className="flex h-8 w-full rounded-md border border-input bg-background px-2 text-sm" value={form.who} onChange={(e) => setForm({ ...form, who: e.target.value })}>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div><Label className="text-xs" htmlFor="aw-from">From</Label><Input id="aw-from" type="time" className="h-8" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></div>
          <div><Label className="text-xs" htmlFor="aw-to">To</Label><Input id="aw-to" type="time" className="h-8" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} /></div>
          <div className="sm:col-span-2"><Label className="text-xs" htmlFor="aw-note">What happened</Label><Input id="aw-note" className="h-8" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
          <p className="text-xs text-muted-foreground sm:col-span-3">Between {formatTime(start, tz)} and {formatTime(end, tz)}. Added by the office, so it&apos;s approved straight away.</p>
          <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" className="h-8" onClick={() => setAdding(false)}>Cancel</Button>
            <Button size="sm" className="h-8" disabled={busy || !form.from || !form.to || !form.who}
              onClick={() => act("Awake time added", async () => {
                const s = at(form.from);
                let e = at(form.to);
                if (new Date(e) <= new Date(s)) e = new Date(new Date(e).getTime() + 86_400_000).toISOString();
                await shiftRpc.logAwake(shiftId, s, e, form.note.trim() || null, form.who);
                setAdding(false);
              })}>Save</Button>
          </div>
        </div>
      )}
    </section>
  );
}
