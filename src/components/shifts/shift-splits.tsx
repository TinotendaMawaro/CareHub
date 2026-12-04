"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Minus, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCatalog } from "@/hooks/use-catalog";
import { useToast } from "@/hooks/use-toast";
import { formatTime, isoToZonedInput, zonedToIso } from "@/lib/format";
import { parseRpcError, shiftRpc } from "@/lib/shift-rpc";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { addDays } from "@/lib/week";
import { askConfirm } from "@/components/ui/ask";

type Part = { start: number; end: number; family: string; item: string; label: string };
type ClientRef = { id: string; name: string };

// A calm, colour-blind-friendly sequence for the parts on the bar.
const PART_COLOURS = ["#2563eb", "#0d9488", "#9333ea", "#ea580c", "#4f46e5", "#0891b2", "#be185d", "#65a30d"];

const selectCls =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

/**
 * Bill a client's time on the shift in parts, each with its own service or price guide item.
 * Staff still work it as one shift; only billing (and what staff see as the plan) follows the parts.
 */
export function ShiftSplits({ shiftId, clients, start, end, family, tz, step, editable, sleepover, onChanged }: {
  shiftId: string;
  clients: ClientRef[];
  start: string;
  end: string;
  family: string | null;
  tz: string;
  step: number; // minutes
  editable: boolean;
  sleepover: boolean;
  onChanged: () => void;
}) {
  const [saved, setSaved] = useState<Record<string, Part[]>>({});
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("shift_splits").select("client_id,start_time,end_time,support_family,item_number,label")
      .eq("shift_id", shiftId).order("start_time");
    if (error) { setLoaded(true); return; }
    const m: Record<string, Part[]> = {};
    for (const r of data ?? []) {
      (m[r.client_id] ??= []).push({
        start: new Date(r.start_time).getTime(), end: new Date(r.end_time).getTime(),
        family: r.support_family ?? "", item: r.item_number ?? "", label: r.label ?? "",
      });
    }
    setSaved(m);
    setLoaded(true);
  }, [shiftId]);
  useEffect(() => { void load(); }, [load]);

  if (!loaded) return null;
  if (sleepover) return null;

  return (
    <section aria-label="Split billing" className="space-y-3">
      <div>
        <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Scissors className="h-4 w-4" />Split billing</h3>
        <p className="text-xs text-muted-foreground">
          Bill parts of the visit under different services, for example community access then therapy. Staff work it as one shift and see the plan in the app.
        </p>
      </div>
      {clients.map((c) => (
        <ClientSplit
          key={`${c.id}:${(saved[c.id] ?? []).map((p) => p.start).join(",")}`}
          shiftId={shiftId} client={c} initial={saved[c.id] ?? []} start={start} end={end} family={family}
          tz={tz} step={step} editable={editable} onSaved={() => { void load(); onChanged(); }}
        />
      ))}
    </section>
  );
}

function ClientSplit({ shiftId, client, initial, start, end, family, tz, step, editable, onSaved }: {
  shiftId: string; client: ClientRef; initial: Part[]; start: string; end: string; family: string | null;
  tz: string; step: number; editable: boolean; onSaved: () => void;
}) {
  const { families, items } = useCatalog();
  const { toast } = useToast();
  const [parts, setParts] = useState<Part[]>(initial);
  const [busy, setBusy] = useState(false);
  const s0 = new Date(start).getTime();
  const s1 = new Date(end).getTime();
  const span = Math.max(1, s1 - s0);
  const dirty = JSON.stringify(parts) !== JSON.stringify(initial);
  const stepMs = Math.max(1, step) * 60_000;
  const hourItems = useMemo(() => items.filter((i) => !i.isSleepover), [items]);

  const toLocal = (ms: number) => isoToZonedInput(new Date(ms).toISOString(), tz).slice(11, 16);
  // "HH:MM" typed for this shift: before the start time means the next day (overnight shifts).
  const fromLocal = (hhmm: string) => {
    const startLocal = isoToZonedInput(start, tz);
    const day = startLocal.slice(0, 10);
    const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const d = toMin(hhmm) < toMin(startLocal.slice(11, 16)) ? addDays(day, 1) : day;
    return new Date(zonedToIso(`${d}T${hhmm}`, tz)).getTime();
  };
  const snap = (ms: number) => s0 + Math.round((ms - s0) / stepMs) * stepMs;

  /** Cut a part in two at its middle; with no parts yet, cut the whole shift. */
  function split(i: number | null) {
    const base: Part[] = parts.length ? parts : [{ start: s0, end: s1, family: family ?? "", item: "", label: "" }];
    const k = i ?? 0;
    const p = base[k];
    const mid = snap(p.start + (p.end - p.start) / 2);
    if (mid <= p.start || mid >= p.end) {
      toast({ title: "That part is too short to split", variant: "destructive" });
      return;
    }
    setParts([...base.slice(0, k), { ...p, end: mid }, { ...p, start: mid, label: "" }, ...base.slice(k + 1)]);
  }
  const patch = (i: number, v: Partial<Part>) => setParts(parts.map((p, j) => (j === i ? { ...p, ...v } : p)));
  const remove = (i: number) => setParts(parts.filter((_, j) => j !== i));

  // Time on the shift that no part covers is not billed for this client: say so.
  const sorted = [...parts].sort((a, b) => a.start - b.start);
  const gaps: [number, number][] = [];
  if (sorted.length) {
    let cur = s0;
    for (const p of sorted) { if (p.start > cur) gaps.push([cur, p.start]); cur = Math.max(cur, p.end); }
    if (cur < s1) gaps.push([cur, s1]);
  }
  const overlap = sorted.some((p, i) => i > 0 && p.start < sorted[i - 1].end);

  async function save(next: Part[]) {
    setBusy(true);
    try {
      await shiftRpc.setSplits(shiftId, client.id, next.map((p) => ({
        start_time: new Date(p.start).toISOString(), end_time: new Date(p.end).toISOString(),
        ...(p.item ? { item_number: p.item } : { support_family: p.family }), label: p.label,
      })));
      toast({ title: next.length ? `${client.name}: billed in ${next.length} parts` : `${client.name}: split removed` });
      onSaved();
    } catch (e) {
      toast({ title: "Could not save the parts", description: parseRpcError(e).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const famLabel = (k: string) => families.find((f) => f.familyKey === k)?.label ?? k;

  return (
    <div className="space-y-2 rounded-xl border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{client.name}</p>
        {editable && parts.length === 0 && (
          <Button size="sm" variant="outline" onClick={() => split(null)} aria-label={`Split ${client.name}'s time`}>
            <Scissors className="mr-1 h-3.5 w-3.5" />Split
          </Button>
        )}
      </div>

      {/* the shift as a bar: coloured parts, hatched gaps */}
      <div className="relative h-3 overflow-hidden rounded-full bg-[repeating-linear-gradient(45deg,hsl(var(--muted)),hsl(var(--muted))_4px,transparent_4px,transparent_8px)]" aria-hidden>
        {(parts.length ? parts : [{ start: s0, end: s1 } as Part]).map((p, i) => (
          <span key={i} className="absolute inset-y-0" style={{
            left: `${((p.start - s0) / span) * 100}%`, width: `${((p.end - p.start) / span) * 100}%`,
            background: parts.length ? PART_COLOURS[i % PART_COLOURS.length] : "hsl(var(--primary) / 0.35)",
            borderRight: "2px solid hsl(var(--card))",
          }} />
        ))}
      </div>
      <div className="flex justify-between text-[11px] tabular-nums text-muted-foreground"><span>{formatTime(start, tz)}</span><span>{formatTime(end, tz)}</span></div>

      {parts.length === 0 && <p className="text-xs text-muted-foreground">Billed as one block{family ? ` under ${famLabel(family)}` : ""}.</p>}

      {parts.map((p, i) => (
        <div key={i} className="grid grid-cols-[auto_1fr] gap-2 rounded-lg bg-muted/40 p-2">
          <span className="mt-2 h-3 w-3 rounded-full" style={{ background: PART_COLOURS[i % PART_COLOURS.length] }} aria-hidden />
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Input type="time" step={step * 60} aria-label={`Part ${i + 1} starts`} className="h-9 w-[7.5rem]" disabled={!editable}
                value={toLocal(p.start)} onChange={(e) => e.target.value && patch(i, { start: fromLocal(e.target.value) })} />
              <span className="text-muted-foreground">to</span>
              <Input type="time" step={step * 60} aria-label={`Part ${i + 1} ends`} className="h-9 w-[7.5rem]" disabled={!editable}
                value={toLocal(p.end)} onChange={(e) => e.target.value && patch(i, { end: fromLocal(e.target.value) })} />
              <span className="text-xs tabular-nums text-muted-foreground">{Math.round(((p.end - p.start) / 3_600_000) * 100) / 100} h</span>
              {editable && (
                <div className="ml-auto flex gap-1">
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Split part ${i + 1}`} title="Split this part" onClick={() => split(i)}><Scissors className="h-3.5 w-3.5" /></Button>
                  <Button size="icon" variant="ghost" className="h-8 w-8 text-destructive" aria-label={`Remove part ${i + 1}`} onClick={() => remove(i)}><Minus className="h-4 w-4" /></Button>
                </div>
              )}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <select aria-label={`Part ${i + 1} billed as`} className={selectCls} disabled={!editable}
                value={p.item ? `item:${p.item}` : `fam:${p.family}`}
                onChange={(e) => {
                  const [kind, v] = [e.target.value.slice(0, e.target.value.indexOf(":")), e.target.value.slice(e.target.value.indexOf(":") + 1)];
                  patch(i, kind === "item" ? { item: v, family: "" } : { family: v, item: "" });
                }}>
                <option value="fam:">Choose a service</option>
                <optgroup label="Service (priced by time of day)">
                  {families.map((f) => <option key={f.familyKey} value={`fam:${f.familyKey}`}>{f.label}</option>)}
                </optgroup>
                <optgroup label="Fixed price guide item">
                  {hourItems.map((it) => <option key={it.itemNumber} value={`item:${it.itemNumber}`}>{it.itemNumber} {it.name}</option>)}
                </optgroup>
              </select>
              <Input aria-label={`Part ${i + 1} label`} placeholder="Label for staff, e.g. Shopping" maxLength={80} disabled={!editable}
                className="h-9" value={p.label} onChange={(e) => patch(i, { label: e.target.value })} />
            </div>
          </div>
        </div>
      ))}

      {overlap && <p role="alert" className="text-xs text-destructive">Two parts overlap. Change the times so each part ends before the next starts.</p>}
      {!overlap && gaps.length > 0 && (
        <p className="text-xs text-amber-700">
          Not billed for {client.name}: {gaps.map(([a, b]) => `${formatTime(new Date(a).toISOString(), tz)}-${formatTime(new Date(b).toISOString(), tz)}`).join(", ")}.
        </p>
      )}

      {editable && (dirty || initial.length > 0) && (
        <div className="flex flex-wrap gap-2">
          {dirty && (
            <Button size="sm" disabled={busy || overlap || parts.some((p) => !p.family && !p.item) || parts.some((p) => p.end <= p.start)}
              onClick={() => void save(parts)}>Save parts</Button>
          )}
          {dirty && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setParts(initial)}>Undo changes</Button>}
          {initial.length > 0 && !dirty && (
            <Button size="sm" variant="outline" disabled={busy} onClick={async () => await askConfirm(`Bill ${client.name} for the whole shift as one block again?`) && void save([])}>Remove split</Button>
          )}
        </div>
      )}
    </div>
  );
}
