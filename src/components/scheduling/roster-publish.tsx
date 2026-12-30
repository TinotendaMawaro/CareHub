"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarRange, CheckCircle2, Copy, Hourglass, Loader2, Megaphone, Moon, Plane, Repeat, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { formatTime } from "@/lib/format";
import { attentionReasons, clientsOf, shiftHours, workersOf } from "@/lib/roster";
import { parseRpcError, shiftRpc, type CopyRosterResult } from "@/lib/shift-rpc";
import type { Shift } from "@/lib/types";
import { cn } from "@/lib/utils";
import { dayLabel } from "@/lib/week";

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const span = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const short = (iso: string) => { const l = dayLabel(iso); return `${l.weekday} ${l.day} ${l.month}`; };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/* ================================================================================================
 * Publish: drafts in the current view go out together; each person gets one message.
 * ============================================================================================== */
export function PublishDialog({ open, onClose, drafts, rangeLabel, staffName }: {
  open: boolean; onClose: () => void; drafts: Shift[]; rangeLabel: string; staffName: (id: string) => string;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const live = drafts.filter((s) => s.status !== "Cancelled");
  const hours = live.reduce((a, s) => a + shiftHours(s), 0);
  const people = useMemo(() => {
    const m = new Map<string, { n: number; h: number }>();
    for (const s of live) for (const w of workersOf(s)) {
      const cur = m.get(w) ?? { n: 0, h: 0 };
      m.set(w, { n: cur.n + 1, h: cur.h + shiftHours(s) });
    }
    return [...m.entries()].map(([id, v]) => ({ id, name: staffName(id), ...v })).sort((a, b) => b.h - a.h || a.name.localeCompare(b.name));
  }, [live, staffName]);
  const unassigned = live.filter((s) => workersOf(s).length < (s.requiredWorkers ?? 1)).length;
  const confirming = live.filter((s) => s.awaitingConfirmation).length;
  const unpriced = live.filter((s) => attentionReasons(s).includes("Not priced")).length;

  async function publish() {
    setBusy(true);
    try {
      const r = await shiftRpc.publishRoster(live.map((s) => s.id));
      toast({
        title: `${plural(r.published, "shift")} published`,
        description: r.staff ? `${plural(r.staff, "staff member")} got one message each.` : "Nobody needed a message.",
      });
      onClose();
    } catch (e) {
      toast({ title: "Could not publish", description: parseRpcError(e).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Megaphone className="h-5 w-5 text-primary" />Publish the roster</DialogTitle>
          <DialogDescription>{rangeLabel}. Staff see published shifts in the app straight away.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-3 gap-2">
          <Stat label="Draft shifts" value={String(live.length)} />
          <Stat label="Hours" value={hours.toFixed(1)} />
          <Stat label="Staff told" value={String(people.length)} hint="one message each" />
        </div>
        {(unassigned > 0 || confirming > 0 || unpriced > 0) && (
          <ul className="space-y-1 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
            {unassigned > 0 && <li className="flex gap-2"><UserX className="mt-0.5 h-4 w-4 shrink-0" />{plural(unassigned, "shift")} still unassigned. You can publish now and fill them later.</li>}
            {confirming > 0 && <li className="flex gap-2"><Hourglass className="mt-0.5 h-4 w-4 shrink-0" />{plural(confirming, "shift")} will ask staff to confirm.</li>}
            {unpriced > 0 && <li className="flex gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{plural(unpriced, "shift")} not priced yet. Staff can still see them.</li>}
          </ul>
        )}
        {people.length > 0 && (
          <div className="max-h-56 overflow-y-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted/80 text-xs text-muted-foreground backdrop-blur">
                <tr><th className="px-3 py-1.5 text-left font-medium">Who gets a message</th><th className="px-3 py-1.5 text-right font-medium">Shifts</th><th className="px-3 py-1.5 text-right font-medium">Hours</th></tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id} className="border-t">
                    <td className="px-3 py-1.5">{p.name}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{p.n}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{p.h.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Not yet</Button>
          <Button onClick={() => void publish()} disabled={busy || live.length === 0}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Publish {plural(live.length, "shift")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border bg-muted/30 p-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

/* ================================================================================================
 * Copy roster: always previews first (a dry run on the server), then copies.
 * ============================================================================================== */
type Target = "next" | "after" | "pick";

export function CopyRosterDialog({ open, onClose, from, to, periodName, filterClients, filterStaff, filterLabel, onCopied }: {
  open: boolean; onClose: () => void; from: string; to: string; periodName: string;
  filterClients: string[]; filterStaff: string[]; filterLabel: string | null;
  onCopied: (target: string) => void;
}) {
  const { toast } = useToast();
  const len = span(from, to) + 1;
  const [target, setTarget] = useState<Target>("next");
  const [picked, setPicked] = useState(addDays(from, len));
  const [keepStaff, setKeepStaff] = useState(true);
  const [onlyFiltered, setOnlyFiltered] = useState(!!filterLabel);
  const [preview, setPreview] = useState<CopyRosterResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTarget("next"); setPicked(addDays(from, len)); setKeepStaff(true); setOnlyFiltered(!!filterLabel);
  }, [open, from, len, filterLabel]);

  const start = target === "next" ? addDays(from, len) : target === "after" ? addDays(from, len * 2) : picked;
  // compare the filter lists by value, so a roster refresh doesn't re-run the preview
  const ck = filterClients.join(",");
  const sk = filterStaff.join(",");
  const args = useMemo(() => ({
    from, to, target: start, keepStaff,
    clients: onlyFiltered && ck ? ck.split(",") : null, staff: onlyFiltered && sk ? sk.split(",") : null,
  }), [from, to, start, keepStaff, onlyFiltered, ck, sk]);

  useEffect(() => {
    if (!open || !start) return;
    let live = true;
    setChecking(true);
    const t = setTimeout(() => {
      shiftRpc.copyRoster({ ...args, dryRun: true })
        .then((r) => { if (live) { setPreview(r); setError(null); } })
        .catch((e) => { if (live) { setPreview(null); setError(parseRpcError(e).message); } })
        .finally(() => { if (live) setChecking(false); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [open, args, start]);

  async function copy() {
    setBusy(true);
    try {
      const r = await shiftRpc.copyRoster({ ...args, dryRun: false });
      toast({
        title: `${plural(r.created, "shift")} copied to ${short(start)}`,
        description: r.draft ? "They're drafts. Publish when you're happy." : r.staff_told ? `${plural(r.staff_told, "staff member")} got one message each.` : undefined,
      });
      onCopied(start);
      onClose();
    } catch (e) {
      toast({ title: "Could not copy", description: parseRpcError(e).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const option = (id: Target, title: string, sub: string) => (
    <button type="button" role="radio" aria-checked={target === id} onClick={() => setTarget(id)}
      className={cn("flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors",
        target === id ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/50")}>
      <span className={cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", target === id && "border-primary")}>
        {target === id && <span className="h-2 w-2 rounded-full bg-primary" />}
      </span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{title}</span><span className="block text-xs text-muted-foreground">{sub}</span></span>
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Copy className="h-5 w-5 text-primary" />Copy this {periodName}</DialogTitle>
          <DialogDescription>
            Copying <b>{short(from)}{len > 1 ? ` to ${short(to)}` : ""}</b>. Times stay the same, even across daylight saving.
          </DialogDescription>
        </DialogHeader>

        <div role="radiogroup" aria-label="Copy to" className="space-y-2">
          {option("next", `Next ${periodName}`, len > 1 ? `${short(addDays(from, len))} to ${short(addDays(to, len))}` : short(addDays(from, len)))}
          {option("after", `The ${periodName} after`, len > 1 ? `${short(addDays(from, len * 2))} to ${short(addDays(to, len * 2))}` : short(addDays(from, len * 2)))}
          {option("pick", "Starting on a date I pick", "Any day from today")}
          {target === "pick" && (
            <div className="pl-7">
              <Label htmlFor="copy-start" className="text-xs">First day</Label>
              <Input id="copy-start" type="date" className="mt-1 w-48" value={picked} onChange={(e) => setPicked(e.target.value)} />
            </div>
          )}
        </div>

        <div className="space-y-2 rounded-xl border p-3">
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={keepStaff} onCheckedChange={(v) => setKeepStaff(!!v)} className="mt-0.5" />
            <span><b>Keep the same staff</b><span className="block text-xs text-muted-foreground">Anyone busy, on leave or no longer active is left off and listed below.</span></span>
          </label>
          {filterLabel && (
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={onlyFiltered} onCheckedChange={(v) => setOnlyFiltered(!!v)} className="mt-0.5" />
              <span><b>Only {filterLabel}</b><span className="block text-xs text-muted-foreground">Copy just the shifts that match your filter.</span></span>
            </label>
          )}
        </div>

        <div aria-live="polite" className="min-h-[5.5rem] rounded-xl border bg-muted/20 p-3 text-sm">
          {error ? (
            <p className="flex gap-2 text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>
          ) : !preview ? (
            <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Checking what would be copied...</p>
          ) : (
            <div className={cn("space-y-2 transition-opacity", checking && "opacity-60")}>
              <p className="flex items-center gap-2 font-medium">
                <CalendarRange className="h-4 w-4 text-primary" />
                {preview.created ? `${plural(preview.created, "shift")}, ${preview.hours} hours, will be copied` : "Nothing new to copy"}
                {preview.created > 0 && <span className="text-xs font-normal text-muted-foreground">{preview.draft ? "as drafts" : "and published"}</span>}
              </p>
              <ul className="space-y-1 text-xs text-muted-foreground">
                {preview.duplicates > 0 && <li className="flex gap-1.5"><CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />{plural(preview.duplicates, "shift")} already there, so skipped (no doubles).</li>}
                {preview.recurring > 0 && <li className="flex gap-1.5"><Repeat className="h-3.5 w-3.5 shrink-0" />{plural(preview.recurring, "repeating shift")} skipped. They already carry on by themselves.</li>}
              </ul>
              {preview.dropped.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2 text-xs text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
                  <p className="mb-1 font-medium">Copied as unassigned:</p>
                  <ul className="max-h-28 space-y-0.5 overflow-y-auto">
                    {preview.dropped.map((d, i) => (
                      <li key={i} className="flex items-center gap-1.5">
                        {d.reason === "leave" ? <Plane className="h-3 w-3" /> : d.reason === "busy" ? <AlertTriangle className="h-3 w-3" /> : <UserX className="h-3 w-3" />}
                        {short(d.date)}: {d.staff} with {d.client}, {d.reason === "leave" ? "on leave" : d.reason === "busy" ? "already booked" : "no longer active"}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void copy()} disabled={busy || checking || !!error || !preview?.created}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Copy {preview?.created ? plural(preview.created, "shift") : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ================================================================================================
 * Hover preview for a shift on the roster
 * ============================================================================================== */
export function ShiftPreview({ s, tz, typeName, typeColour, staff, clients, site, reasons }: {
  s: Shift; tz: string; typeName: string; typeColour: string; staff: string[]; clients: string[]; site?: string | null; reasons: string[];
}) {
  const status = s.status === "Cancelled" ? "Cancelled" : s.approvedAt ? "Approved" : s.status;
  const need = Math.max((s.requiredWorkers ?? 1) - workersOf(s).length, 0);
  return (
    <div className="w-72 space-y-2 py-1">
      <div className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: typeColour }} />
        <span className="text-sm font-semibold tabular-nums">{formatTime(s.startTime, tz)}-{formatTime(s.endTime, tz)}</span>
        <span className="text-xs text-muted-foreground">{shiftHours(s).toFixed(1)} h</span>
        <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">{s.published === false ? "Draft" : status}</span>
      </div>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">{typeName}{s.isSleepover && <><Moon className="h-3 w-3" />Sleepover</>}{site ? ` · ${site}` : ""}</p>
      <dl className="grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-1 text-xs">
        <dt className="text-muted-foreground">{clients.length === 1 ? "Client" : "Clients"}</dt>
        <dd className="font-medium">{clients.join(", ") || "-"}</dd>
        <dt className="text-muted-foreground">Staff</dt>
        <dd className="font-medium">{staff.join(", ") || <span className="text-rose-600">Unassigned</span>}{need > 0 && staff.length > 0 && <span className="text-rose-600"> (needs {need} more)</span>}</dd>
        {clientsOf(s).length > 1 && <><dt className="text-muted-foreground">Ratio</dt><dd>{s.ratio}</dd></>}
      </dl>
      {s.notes?.trim() && <p className="line-clamp-3 rounded-md bg-muted/60 p-2 text-xs">{s.notes.replace(/[#*_>`]/g, "").trim()}</p>}
      {reasons.length > 0 && <p className="flex items-center gap-1.5 text-xs font-medium text-rose-600"><AlertTriangle className="h-3 w-3" />{reasons.join(" · ")}</p>}
      <p className="text-[10px] text-muted-foreground">Click to open{s.published === false ? ". Staff can't see drafts yet." : ""}</p>
    </div>
  );
}
