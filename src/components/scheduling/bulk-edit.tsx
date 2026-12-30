"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, Ban, CheckCircle2, ListFilter, Loader2, Plus, Search, Trash2, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { STATUS_GROUPS, clientsOf, workersOf } from "@/lib/roster";
import { parseRpcError, shiftRpc, type BulkChanges, type BulkResult } from "@/lib/shift-rpc";
import type { Shift } from "@/lib/types";
import { cn } from "@/lib/utils";
import { dayLabel } from "@/lib/week";

type Opt = { id: string; name: string };
const selectCls = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** Shifts that can still change: not cancelled, started, finished or approved. */
export const bulkEditable = (s: Shift) => !s.deleted && s.status !== "Cancelled" && !s.approvedAt && !s.clockInTime && !["In Progress", "Completed"].includes(s.status);

/* ------------------------------------------------------------------------------------------------
 * The bar along the bottom while picking shifts
 * ---------------------------------------------------------------------------------------------- */
export function BulkBar({ count, onFind, onClear, onEdit, onDone }: {
  count: number; onFind: () => void; onClear: () => void; onEdit: () => void; onDone: () => void;
}) {
  return (
    <div role="region" aria-label="Bulk edit" className="fixed inset-x-0 bottom-4 z-40 mx-auto flex w-[min(96vw,44rem)] flex-wrap items-center gap-2 rounded-2xl border bg-card/95 p-2 pl-4 shadow-2xl backdrop-blur">
      <p className="mr-auto text-sm">
        <span className="font-semibold tabular-nums">{count}</span> shift{count === 1 ? "" : "s"} selected
        <span className="hidden text-muted-foreground sm:inline"> · click shifts to pick them</span>
      </p>
      <Button variant="ghost" size="sm" onClick={onFind}><ListFilter className="mr-1.5 h-4 w-4" />Find shifts</Button>
      {count > 0 && <Button variant="ghost" size="sm" onClick={onClear}>Clear</Button>}
      <Button size="sm" disabled={count === 0} onClick={onEdit}>Edit {count || ""} shift{count === 1 ? "" : "s"}</Button>
      <Button variant="outline" size="sm" onClick={onDone}>Done</Button>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Find shifts by criteria
 * ---------------------------------------------------------------------------------------------- */
export function FindShiftsDialog({ open, onClose, shifts, from, to, staff, clients, types, sites, teams, membersOf, typeOf, onSelect }: {
  open: boolean; onClose: () => void; shifts: Shift[]; from: string; to: string;
  staff: Opt[]; clients: Opt[]; types: Opt[]; sites: Opt[]; teams: Opt[]; membersOf: Record<string, string[]>;
  typeOf: (s: Shift) => string; onSelect: (ids: string[]) => void;
}) {
  const [f, setF] = useState({ from, to, staff: "", client: "", status: "", type: "", site: "", team: "", days: [] as number[], kind: "all" });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const match = useMemo(() => shifts.filter((s) => {
    if (!bulkEditable(s) || !f.from || !f.to || s.date < f.from || s.date > f.to) return false;
    if (f.staff && !workersOf(s).includes(f.staff)) return false;
    if (f.client && !clientsOf(s).includes(f.client)) return false;
    if (f.team && !workersOf(s).some((w) => (membersOf[f.team] ?? []).includes(w))) return false;
    if (f.status && !STATUS_GROUPS.find((g) => g.id === f.status)?.test(s)) return false;
    if (f.type && typeOf(s) !== f.type) return false;
    if (f.site && (s.siteId ?? "none") !== f.site) return false;
    if (f.kind !== "all" && (s.kind ?? "client") !== f.kind) return false;
    if (f.days.length) {
      const wd = (new Date(`${s.date}T12:00:00`).getDay() + 6) % 7;
      if (!f.days.includes(wd)) return false;
    }
    return true;
  }), [shifts, f, membersOf, typeOf]);
  const pick = (label: string, key: keyof typeof f, opts: Opt[], any: string) => (
    <label className="grid gap-1 text-sm"><span className="text-xs font-medium text-muted-foreground">{label}</span>
      <select className={selectCls} value={f[key] as string} onChange={(e) => set({ [key]: e.target.value } as Partial<typeof f>)}>
        <option value="">{any}</option>{opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    </label>
  );
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ListFilter className="h-5 w-5 text-primary" />Find shifts to edit</DialogTitle>
          <DialogDescription>Pick shifts by what they have in common, including ones not on screen. Started, finished, approved and cancelled shifts are left out.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm"><span className="text-xs font-medium text-muted-foreground">From</span><Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} /></label>
          <label className="grid gap-1 text-sm"><span className="text-xs font-medium text-muted-foreground">To</span><Input type="date" value={f.to} min={f.from} onChange={(e) => set({ to: e.target.value })} /></label>
          {pick("Staff", "staff", staff, "Anyone")}
          {pick("Client", "client", clients, "Any client")}
          {pick("Team", "team", teams, "Any team")}
          {pick("Status", "status", STATUS_GROUPS.filter((g) => ["booked"].includes(g.id) || g.id === "draft").map((g) => ({ id: g.id, name: g.label })), "Any status")}
          {pick("Shift type", "type", types, "Any type")}
          {pick("Site", "site", [...sites, { id: "none", name: "No site" }], "Any site")}
          <label className="grid gap-1 text-sm"><span className="text-xs font-medium text-muted-foreground">Kind</span>
            <select className={selectCls} value={f.kind} onChange={(e) => set({ kind: e.target.value })}>
              <option value="all">Client and office shifts</option><option value="client">Client shifts</option><option value="office">Office shifts</option>
            </select>
          </label>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">On these days (e.g. every Monday)</p>
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAYS.map((d, i) => (
              <button key={d} type="button" aria-pressed={f.days.includes(i)} onClick={() => set({ days: f.days.includes(i) ? f.days.filter((x) => x !== i) : [...f.days, i] })}
                className={cn("rounded-full border px-3 py-1 text-xs font-medium", f.days.includes(i) ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}>{d}</button>
            ))}
          </div>
        </div>
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <p className="text-sm" aria-live="polite"><span className="text-lg font-semibold tabular-nums">{match.length}</span> shift{match.length === 1 ? "" : "s"} match</p>
          <Button disabled={!match.length} onClick={() => { onSelect(match.map((s) => s.id)); onClose(); }}>Select these {match.length} shifts</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Build the change, review it, apply it
 * ---------------------------------------------------------------------------------------------- */
type Field = "staff" | "client" | "type" | "time" | "address" | "notes" | "published";
const FIELDS: { id: Field; label: string; hint: string }[] = [
  { id: "staff", label: "Staff", hint: "Swap, add, take off or unassign" },
  { id: "time", label: "Time", hint: "New start and end, same day" },
  { id: "type", label: "Shift type", hint: "Colour and category" },
  { id: "client", label: "Client", hint: "Move the shifts to another client" },
  { id: "address", label: "Address", hint: "Where the shift happens" },
  { id: "notes", label: "Instructions", hint: "Replace the instructions for staff" },
  { id: "published", label: "Draft or published", hint: "Publish to staff, or take back to draft" },
];

export function BulkEditDialog({ open, onClose, ids, staff, clients, types, describe, allowOverlap, onDone }: {
  open: boolean; onClose: () => void; ids: string[]; staff: Opt[]; clients: Opt[]; types: Opt[];
  describe: (id: string) => { when: string; what: string } | null; allowOverlap: boolean; onDone: () => void;
}) {
  const { toast } = useToast();
  const [fields, setFields] = useState<Field[]>([]);
  const [staffMode, setStaffMode] = useState<"replace" | "add" | "remove" | "unassign">("replace");
  const [people, setPeople] = useState<string[]>([]);
  const [term, setTerm] = useState("");
  const [client, setClient] = useState("");
  const [type, setType] = useState("");
  const [time, setTime] = useState({ start: "09:00", end: "10:00" });
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [published, setPublished] = useState(true);
  const [review, setReview] = useState<BulkResult | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [allowConflicts, setAllowConflicts] = useState(false);
  const [notify, setNotify] = useState(true);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);

  const changes = (): BulkChanges => {
    const c: BulkChanges = {};
    if (fields.includes("staff")) c.staff = { mode: staffMode, ids: staffMode === "unassign" ? [] : people };
    if (fields.includes("client")) c.client = client;
    if (fields.includes("type")) c.shift_type_id = type || null;
    if (fields.includes("time")) c.time = time;
    if (fields.includes("address")) c.address = address;
    if (fields.includes("notes")) c.notes = notes;
    if (fields.includes("published")) c.published = published;
    return c;
  };
  const problem = !fields.length ? "Add a change"
    : fields.includes("staff") && staffMode !== "unassign" && !people.length ? "Choose the staff"
    : fields.includes("client") && !client ? "Choose the client"
    : fields.includes("time") && (!time.start || !time.end || time.start === time.end) ? "Set a start and end time"
    : null;

  async function preview(allow = allowConflicts) {
    setBusy(true);
    try {
      const r = await shiftRpc.bulkEdit(ids, changes(), { apply: false, allowConflicts: allow });
      setReview(r); setExcluded(new Set()); setAck(false);
    } catch (e) {
      toast({ title: "Could not check the change", description: parseRpcError(e).message, variant: "destructive" });
    } finally { setBusy(false); }
  }
  const ready = review ? review.rows.filter((r) => r.ok && !excluded.has(r.id)) : [];
  const withConflicts = review ? review.rows.filter((r) => r.conflicts.length > 0).length : 0;
  const overlapBlocked = review ? review.rows.some((r) => !r.ok && !r.blocked && r.conflicts.some((c) => c.kind === "overlap")) : false;

  async function apply() {
    setBusy(true);
    try {
      const r = await shiftRpc.bulkEdit(ready.map((x) => x.id), changes(), { apply: true, allowConflicts, notify });
      const skipped = ids.length - r.ok;
      toast({ title: `${r.ok} shift${r.ok === 1 ? "" : "s"} updated`, description: skipped ? `${skipped} left as they were.` : "Everything you picked was changed." });
      onDone();
      close();
    } catch (e) {
      toast({ title: "Could not change the shifts", description: parseRpcError(e).message, variant: "destructive" });
    } finally { setBusy(false); }
  }
  function close() {
    setReview(null); setFields([]); setPeople([]); setAllowConflicts(false); onClose();
  }

  const shownPeople = staff.filter((p) => people.includes(p.id) || (term.trim() && p.name.toLowerCase().includes(term.trim().toLowerCase()))).slice(0, 30);
  const editor = (f: Field) => {
    switch (f) {
      case "staff": return (
        <div className="space-y-2">
          <div className="grid grid-cols-4 gap-1 rounded-lg bg-muted p-0.5 text-xs">
            {(["replace", "add", "remove", "unassign"] as const).map((m) => (
              <button key={m} type="button" aria-pressed={staffMode === m} onClick={() => setStaffMode(m)}
                className={cn("rounded-md px-2 py-1 font-medium capitalize", staffMode === m ? "bg-background shadow-sm" : "text-muted-foreground")}>
                {m === "replace" ? "Swap to" : m === "add" ? "Add" : m === "remove" ? "Take off" : "Unassign"}
              </button>
            ))}
          </div>
          {staffMode !== "unassign" ? (
            <>
              <div className="relative"><Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="h-9 pl-8" placeholder="Type a name" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Find staff" /></div>
              {shownPeople.length > 0 && (
                <ul className="max-h-40 overflow-y-auto rounded-lg border">
                  {shownPeople.map((p) => (
                    <li key={p.id}><label className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-sm hover:bg-muted/60">
                      <Checkbox checked={people.includes(p.id)} onCheckedChange={() => setPeople((x) => x.includes(p.id) ? x.filter((y) => y !== p.id) : [...x, p.id])} />{p.name}
                    </label></li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-muted-foreground">
                {staffMode === "replace" ? "Everyone on the shifts is swapped for the people you pick." : staffMode === "add" ? "The people you pick join whoever is already on." : "The people you pick come off; anyone else stays."}
              </p>
            </>
          ) : <p className="text-xs text-muted-foreground">Everyone comes off; the shifts become unassigned shifts.</p>}
        </div>
      );
      case "client": return (
        <select className={selectCls} value={client} onChange={(e) => setClient(e.target.value)} aria-label="New client">
          <option value="">Choose a client</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      );
      case "type": return (
        <select className={selectCls} value={type} onChange={(e) => setType(e.target.value)} aria-label="Shift type">
          <option value="">No shift type</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      );
      case "time": return (
        <div className="flex items-center gap-2">
          <Input type="time" value={time.start} onChange={(e) => setTime({ ...time, start: e.target.value })} aria-label="New start" />
          <span className="text-sm text-muted-foreground">to</span>
          <Input type="time" value={time.end} onChange={(e) => setTime({ ...time, end: e.target.value })} aria-label="New end" />
        </div>
      );
      case "address": return <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Leave empty to use the client's address" aria-label="Address" />;
      case "notes": return <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Instructions for staff" aria-label="Instructions" />;
      case "published": return (
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-0.5 text-xs">
          {[true, false].map((v) => (
            <button key={String(v)} type="button" aria-pressed={published === v} onClick={() => setPublished(v)}
              className={cn("rounded-md px-2 py-1 font-medium", published === v ? "bg-background shadow-sm" : "text-muted-foreground")}>{v ? "Publish to staff" : "Back to draft"}</button>
          ))}
        </div>
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        {!review ? (
          <>
            <DialogHeader>
              <DialogTitle>Change {ids.length} shift{ids.length === 1 ? "" : "s"}</DialogTitle>
              <DialogDescription>Only what you add here changes; everything else on each shift stays as it is. You&apos;ll see exactly what happens before anything is saved.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {fields.map((f) => {
                const meta = FIELDS.find((x) => x.id === f)!;
                return (
                  <section key={f} className="rounded-xl border p-3">
                    <div className="mb-2 flex items-center justify-between"><p className="text-sm font-semibold">{meta.label}</p>
                      <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Remove the ${meta.label} change`} onClick={() => setFields(fields.filter((x) => x !== f))}><Trash2 className="h-3.5 w-3.5" /></Button></div>
                    {editor(f)}
                  </section>
                );
              })}
              {fields.length < FIELDS.length && (
                <div className="rounded-xl border border-dashed p-2">
                  <p className="mb-1.5 flex items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground"><Plus className="h-3.5 w-3.5" />Add a change</p>
                  <div className="grid gap-1 sm:grid-cols-2">
                    {FIELDS.filter((x) => !fields.includes(x.id)).map((x) => (
                      <button key={x.id} type="button" onClick={() => setFields([...fields, x.id])} className="rounded-lg p-2 text-left hover:bg-muted">
                        <span className="block text-sm font-medium">{x.label}</span><span className="block text-xs text-muted-foreground">{x.hint}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={close}>Cancel</Button>
              <Button disabled={!!problem || busy} onClick={() => void preview()}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}{problem ?? "Review changes"}</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Review changes</DialogTitle>
              <DialogDescription>Nothing has been saved yet. Untick any shift to leave it out.</DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[["Shifts to change", ready.length, "text-foreground"], ["Clients affected", review.clients, "text-foreground"],
                ["With conflicts", withConflicts, withConflicts ? "text-amber-700 dark:text-amber-400" : "text-foreground"],
                ["Can't be changed", review.rows.filter((r) => !r.ok).length, review.rows.some((r) => !r.ok) ? "text-rose-700 dark:text-rose-400" : "text-foreground"]].map(([l, v, t]) => (
                <div key={l as string} className="rounded-lg bg-muted/50 p-2.5"><p className="text-[11px] text-muted-foreground">{l}</p><p className={cn("text-xl font-semibold tabular-nums", t as string)}>{v}</p></div>
              ))}
            </div>
            <ul className="max-h-[38vh] divide-y overflow-y-auto rounded-xl border">
              {review.rows.map((r) => {
                const d = describe(r.id);
                const l = dayLabel(r.date);
                return (
                  <li key={r.id} className={cn("flex items-start gap-2.5 p-2.5 text-sm", !r.ok && "bg-muted/40")}>
                    {r.ok ? <Checkbox className="mt-0.5" checked={!excluded.has(r.id)} aria-label="Include this shift"
                      onCheckedChange={(v) => setExcluded((x) => { const n = new Set(x); if (v) n.delete(r.id); else n.add(r.id); return n; })} />
                      : <Ban className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />}
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{l.weekday} {l.day} {l.month} <span className="font-normal text-muted-foreground">{d?.when}</span></p>
                      <p className="truncate text-xs text-muted-foreground">{d?.what}</p>
                      {(r.blocked || r.error) && <p className="mt-0.5 text-xs font-medium text-rose-700 dark:text-rose-400">{r.blocked ?? r.error}</p>}
                      {r.conflicts.map((c, i) => (
                        <p key={i} className="mt-0.5 flex items-center gap-1 text-xs text-amber-800 dark:text-amber-300"><AlertTriangle className="h-3 w-3 shrink-0" />{c.text}</p>
                      ))}
                    </div>
                    {r.ok && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-label="Will change" />}
                  </li>
                );
              })}
            </ul>
            <div className="space-y-2 rounded-xl border p-3 text-sm">
              {(overlapBlocked || (allowConflicts && !allowOverlap)) && (
                <label className="flex items-start gap-2">
                  <Checkbox className="mt-0.5" checked={allowConflicts} onCheckedChange={(v) => { setAllowConflicts(!!v); void preview(!!v); }} />
                  <span><span className="font-medium">Allow these double bookings</span><span className="block text-xs text-muted-foreground">The shifts are marked as allowed to overlap, and still show the overlap icon on the roster.</span></span>
                </label>
              )}
              <label className="flex items-start gap-2">
                <Checkbox className="mt-0.5" checked={notify} onCheckedChange={(v) => setNotify(!!v)} />
                <span><span className="font-medium">Tell the staff affected</span><span className="block text-xs text-muted-foreground">One message each in the app, however many of their shifts change.</span></span>
              </label>
              {ready.length >= 20 && (
                <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-2 dark:bg-amber-950/30">
                  <Checkbox className="mt-0.5" checked={ack} onCheckedChange={(v) => setAck(!!v)} />
                  <span className="font-medium">I&apos;ve checked this list. Change {ready.length} shifts.</span>
                </label>
              )}
            </div>
            <DialogFooter className="gap-2">
              <Button variant="ghost" onClick={() => setReview(null)}><X className="mr-1 h-4 w-4" />Back</Button>
              <Button disabled={busy || ready.length === 0 || (ready.length >= 20 && !ack)} onClick={() => void apply()}>
                {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}<Users className="mr-1.5 h-4 w-4" />Change {ready.length} shift{ready.length === 1 ? "" : "s"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
