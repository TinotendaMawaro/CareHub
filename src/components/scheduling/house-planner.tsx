"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, HeartHandshake, Home, Loader2, Moon, Plus, Receipt, Trash2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCatalog } from "@/hooks/use-catalog";
import { useFacilities } from "@/hooks/use-facilities";
import { useClients } from "@/hooks/use-clients";
import { useShiftTypes } from "@/hooks/use-shift-types";
import { useToast } from "@/hooks/use-toast";
import { parseRpcError, shiftRpc, type HouseBlock, type HouseDay, type HousePlanResult } from "@/lib/shift-rpc";
import { cn } from "@/lib/utils";
import { dayLabel } from "@/lib/week";

const selectCls =
  "flex h-9 w-full rounded-md border border-input bg-background px-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

type Row = HouseBlock & { key: number };
let seq = 0;
const row = (b: HouseBlock): Row => ({ ...b, key: ++seq });

/** Day shapes people start from. Billing codes are left for the office to pick (they differ per house). */
const TEMPLATES: { id: string; label: string; hint: string; blocks: HouseBlock[] }[] = [
  {
    id: "sil", label: "Shared living, 24 hours", hint: "Morning, day, evening and a sleepover",
    blocks: [
      { start: "06:00", end: "08:00", label: "Morning routine", staff: 1 },
      { start: "08:00", end: "18:00", label: "Day", staff: 2 },
      { start: "18:00", end: "22:00", label: "Evening", staff: 1 },
      { start: "22:00", end: "06:00", label: "Sleepover", staff: 1, sleepover: true },
    ],
  },
  {
    id: "active", label: "Shared living, active nights", hint: "Two shifts and an awake night",
    blocks: [
      { start: "06:00", end: "14:00", label: "Morning", staff: 2 },
      { start: "14:00", end: "22:00", label: "Afternoon", staff: 2 },
      { start: "22:00", end: "06:00", label: "Active night", staff: 1 },
    ],
  },
  {
    id: "sta", label: "Respite stay (STA)", hint: "One daily charge, staff rostered across the day",
    blocks: [{ start: "06:00", end: "06:00", label: "Respite day", staff: 1 }],
  },
];

const mins = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + (m || 0); };
const len = (b: HouseBlock) => { const d = mins(b.end) - mins(b.start); return d > 0 ? d : d + 1440; };
const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
const BLOCK_TONES = ["bg-sky-400", "bg-emerald-400", "bg-amber-400", "bg-indigo-400", "bg-rose-400", "bg-teal-400", "bg-violet-400", "bg-orange-400"];

/**
 * Plan a house: bill each resident and roster the care for a stretch of days in one go.
 * Billing shifts carry the residents' supports (split by the day's blocks); care cover shifts carry
 * the staff. Nothing needs placeholder staff or zero-dollar price lists, and re-running is safe.
 */
export function HousePlannerDialog({ open, onClose, from, to, today, siteId, onPlanned }: {
  open: boolean; onClose: () => void; from: string; to: string; today: string; siteId?: string | null;
  onPlanned?: (from: string) => void;
}) {
  const { toast } = useToast();
  const { families, items } = useCatalog();
  const { facilities: sites } = useFacilities();
  const { clients } = useClients();
  const { types } = useShiftTypes();

  const houses = useMemo(() => [...sites].sort((a, b) => Number(b.kind === "sil_home") - Number(a.kind === "sil_home") || a.name.localeCompare(b.name)), [sites]);
  const [site, setSite] = useState("");
  const [residents, setResidents] = useState<string[]>([]);
  const [range, setRange] = useState({ from, to });
  const [blocks, setBlocks] = useState<Row[]>(() => TEMPLATES[0].blocks.map(row));
  const [billing, setBilling] = useState(true);
  const [cover, setCover] = useState(true);
  const [coverType, setCoverType] = useState("");
  const [notes, setNotes] = useState("");
  const [preview, setPreview] = useState<HousePlanResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("plan");
  const [check, setCheck] = useState<HouseDay[] | null>(null);

  // fresh state each time it opens
  useEffect(() => {
    if (!open) return;
    const start = from < today ? today : from;
    const end = to < start ? start : to;
    setRange({ from: start, to: end > addDays(start, 27) ? addDays(start, 27) : end });
    setSite(siteId ?? houses[0]?.id ?? "");
    setBlocks(TEMPLATES[0].blocks.map(row));
    setBilling(true); setCover(true); setCoverType(""); setNotes(""); setTab("plan"); setPreview(null); setProblem(null); setCheck(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // the people who live there
  useEffect(() => {
    if (!open || !site) return;
    setResidents(clients.filter((c) => c.siteId === site).map((c) => c.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, site, clients.length]);

  const total = blocks.reduce((a, b) => a + len(b), 0);
  const input = useMemo(() => ({
    site_id: site, client_ids: residents, from: range.from, to: range.to, billing, cover, notes: notes.trim() || undefined,
    cover_type_id: coverType || null,
    blocks: blocks.map(({ key: _k, ...b }) => ({ ...b, item_number: b.item_number || null, support_family: b.support_family || null, ratio: b.ratio || null })),
  }), [site, residents, range, billing, cover, notes, coverType, blocks]);

  // live check of what would be made (a dry run on the server, so the numbers are exact)
  const ticket = useRef(0);
  useEffect(() => {
    if (!open || !site || residents.length === 0) { setPreview(null); return; }
    const mine = ++ticket.current;
    setChecking(true);
    const t = setTimeout(async () => {
      try {
        const r = await shiftRpc.planHouse({ ...input, dry_run: true });
        if (mine === ticket.current) { setPreview(r); setProblem(null); }
      } catch (e) {
        if (mine === ticket.current) { setPreview(null); setProblem(parseRpcError(e).message); }
      } finally {
        if (mine === ticket.current) setChecking(false);
      }
    }, 400);
    return () => clearTimeout(t);
  }, [open, input, site, residents.length]);

  async function loadCheck() {
    if (!site) return;
    setCheck(null);
    try { setCheck(await shiftRpc.houseCheck(site, range.from, range.to)); }
    catch (e) { toast({ title: "Could not check the house", description: parseRpcError(e).message, variant: "destructive" }); }
  }
  useEffect(() => { if (open && tab === "check") void loadCheck(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, site, range.from, range.to]);

  // blocks run on from each other: changing an end moves the next start
  const setBlock = (i: number, patch: Partial<HouseBlock>) =>
    setBlocks((bs) => bs.map((b, j) => (j === i ? { ...b, ...patch } : j === i + 1 && patch.end ? { ...b, start: patch.end } : b)));
  const addBlock = () => setBlocks((bs) => {
    const last = bs[bs.length - 1];
    return [...bs, row({ start: last?.end ?? "06:00", end: last?.end ?? "06:00", label: "", staff: 1, support_family: last?.support_family, item_number: null })];
  });
  const removeBlock = (i: number) => setBlocks((bs) => bs.filter((_, j) => j !== i).map((b, j, arr) => (j > 0 && j === i ? { ...b, start: arr[j - 1].end } : b)));

  async function create() {
    setBusy(true);
    try {
      const r = await shiftRpc.planHouse({ ...input, dry_run: false });
      toast({
        title: r.billing + r.cover ? "House planned" : "Nothing new to add",
        description: [
          r.billing ? `${r.billing} billing shift${r.billing === 1 ? "" : "s"}` : "",
          r.cover ? `${r.cover} care cover shift${r.cover === 1 ? "" : "s"} (${r.staff_hours} staff hours to fill)` : "",
          r.duplicates ? `${r.duplicates} already there` : "",
        ].filter(Boolean).join(" · "),
      });
      onPlanned?.(range.from);
      setTab("check");
      void loadCheck();
    } catch (e) {
      toast({ title: "Could not plan the house", description: parseRpcError(e).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const houseClients = clients.filter((c) => c.siteId === site);
  const others = clients.filter((c) => c.siteId !== site && residents.includes(c.id));
  const nothing = preview && preview.billing + preview.cover === 0;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[94vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Home className="h-5 w-5 text-primary" />Plan a house</DialogTitle>
          <DialogDescription>
            Bill each resident and roster the care for a stretch of days in one go. Billing shifts carry the supports; care cover shifts carry the staff, so nobody is billed twice and nobody works a placeholder.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="plan">Plan</TabsTrigger>
            <TabsTrigger value="check">House check</TabsTrigger>
          </TabsList>

          <TabsContent value="plan" className="space-y-5 pt-2">
            {/* house, dates, residents */}
            <div className="grid gap-4 md:grid-cols-[1fr_1fr]">
              <div className="space-y-3">
                <div>
                  <Label htmlFor="hp-site">House</Label>
                  <select id="hp-site" className={selectCls} value={site} onChange={(e) => setSite(e.target.value)}>
                    {houses.length === 0 && <option value="">Add a site first (Settings)</option>}
                    {houses.map((s) => <option key={s.id} value={s.id}>{s.name}{s.kind === "sil_home" ? "" : s.kind === "facility" ? " (facility)" : " (community)"}</option>)}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div><Label htmlFor="hp-from">From</Label><Input id="hp-from" type="date" min={today} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value, to: r.to < e.target.value ? e.target.value : r.to }))} /></div>
                  <div><Label htmlFor="hp-to">To</Label><Input id="hp-to" type="date" min={range.from} max={addDays(range.from, 27)} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} /></div>
                </div>
                <p className="text-xs text-muted-foreground">Up to 28 days at a time. Copy the roster forward afterwards to keep going.</p>
              </div>
              <div>
                <Label className="flex items-center gap-1.5"><Users className="h-4 w-4" />Residents ({residents.length})</Label>
                <div className="mt-1 max-h-36 overflow-y-auto rounded-md border p-2">
                  {houseClients.length === 0 && others.length === 0 && (
                    <p className="text-xs text-muted-foreground">Nobody lives here yet. Set the house on each client&apos;s profile, or pick people below.</p>
                  )}
                  {[...houseClients, ...others].map((c) => (
                    <label key={c.id} className="flex cursor-pointer items-center gap-2 py-0.5 text-sm">
                      <Checkbox checked={residents.includes(c.id)} onCheckedChange={() => setResidents((r) => (r.includes(c.id) ? r.filter((x) => x !== c.id) : [...r, c.id]))} />
                      {c.fullName}
                    </label>
                  ))}
                </div>
                <select aria-label="Add someone staying here" className={cn(selectCls, "mt-1.5")} value=""
                  onChange={(e) => e.target.value && setResidents((r) => [...new Set([...r, e.target.value])])}>
                  <option value="">Add someone staying here (e.g. respite)...</option>
                  {clients.filter((c) => !residents.includes(c.id) && c.siteId !== site).map((c) => <option key={c.id} value={c.id}>{c.fullName}</option>)}
                </select>
              </div>
            </div>

            {/* the day */}
            <section className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>The day</Label>
                <div className="flex flex-wrap gap-1.5">
                  {TEMPLATES.map((t) => (
                    <button key={t.id} type="button" title={t.hint} onClick={() => setBlocks(t.blocks.map(row))}
                      className="rounded-full border px-2.5 py-1 text-xs font-medium hover:bg-muted">{t.label}</button>
                  ))}
                </div>
              </div>

              {/* 24-hour strip */}
              <div className="flex h-7 overflow-hidden rounded-lg border bg-muted/40" aria-hidden>
                {blocks.map((b, i) => (
                  <div key={b.key} className={cn("flex items-center justify-center gap-1 border-r border-white/60 text-[10px] font-semibold text-white", BLOCK_TONES[i % BLOCK_TONES.length])}
                    style={{ width: `${(len(b) / 1440) * 100}%` }} title={`${b.start}-${b.end} ${b.label ?? ""}`}>
                    {len(b) >= 120 && <>{b.sleepover && <Moon className="h-3 w-3" />}{b.staff} staff</>}
                  </div>
                ))}
              </div>
              <p className={cn("text-xs", total > 1440 ? "text-rose-600" : "text-muted-foreground")}>
                {Math.floor(total / 60)} h{total % 60 ? ` ${total % 60} min` : ""} a day{total > 1440 ? ": that's more than 24 hours" : ""}
              </p>

              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full min-w-[720px] text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="p-2 text-left font-medium">Block</th><th className="p-2 text-left font-medium">From</th><th className="p-2 text-left font-medium">To</th>
                      <th className="p-2 text-left font-medium">Staff</th><th className="p-2 text-left font-medium">Sleepover</th>
                      <th className="p-2 text-left font-medium">Bill residents as</th><th className="p-2 text-left font-medium">Ratio</th><th />
                    </tr>
                  </thead>
                  <tbody>
                    {blocks.map((b, i) => (
                      <tr key={b.key} className="border-t align-top">
                        <td className="p-1.5"><div className="flex items-center gap-1.5"><span className={cn("h-6 w-1.5 shrink-0 rounded-full", BLOCK_TONES[i % BLOCK_TONES.length])} />
                          <Input className="h-9" placeholder="e.g. Morning" value={b.label ?? ""} onChange={(e) => setBlock(i, { label: e.target.value })} aria-label={`Block ${i + 1} name`} /></div></td>
                        <td className="p-1.5"><Input className="h-9 w-[6.5rem]" type="time" value={b.start} disabled={i > 0} onChange={(e) => setBlock(i, { start: e.target.value })} aria-label={`Block ${i + 1} start`} /></td>
                        <td className="p-1.5"><Input className="h-9 w-[6.5rem]" type="time" value={b.end} onChange={(e) => setBlock(i, { end: e.target.value })} aria-label={`Block ${i + 1} end`} /></td>
                        <td className="p-1.5"><Input className="h-9 w-16" type="number" min={0} max={10} value={b.staff} onChange={(e) => setBlock(i, { staff: Math.max(0, Math.min(10, Number(e.target.value) || 0)) })} aria-label={`Staff needed in block ${i + 1}`} /></td>
                        <td className="p-1.5 pt-3"><Checkbox checked={!!b.sleepover} onCheckedChange={(v) => setBlock(i, { sleepover: !!v })} aria-label={`Block ${i + 1} is a sleepover`} /></td>
                        <td className="p-1.5">
                          <select className={selectCls} value={b.item_number ? `i:${b.item_number}` : b.support_family ? `f:${b.support_family}` : ""}
                            aria-label={`Bill block ${i + 1} as`}
                            onChange={(e) => { const v = e.target.value; setBlock(i, v.startsWith("i:") ? { item_number: v.slice(2), support_family: null } : { support_family: v.slice(2) || null, item_number: null }); }}>
                            <option value="">Not billed</option>
                            <optgroup label="By the time of day (price guide)">
                              {families.map((f) => <option key={f.familyKey} value={`f:${f.familyKey}`}>{f.label}</option>)}
                            </optgroup>
                            <optgroup label="One support item">
                              {items.filter((it) => !b.support_family || it.familyKey === b.support_family || it.itemNumber === b.item_number).slice(0, 300)
                                .map((it) => <option key={it.itemNumber} value={`i:${it.itemNumber}`}>{it.itemNumber} {it.name}{it.unit !== "Hour" ? ` (per ${it.unit.toLowerCase()})` : ""}</option>)}
                            </optgroup>
                          </select>
                        </td>
                        <td className="p-1.5">
                          <select className={cn(selectCls, "w-20")} value={b.ratio ?? ""} onChange={(e) => setBlock(i, { ratio: e.target.value || null })} aria-label={`Block ${i + 1} ratio`}>
                            <option value="">1:1</option>
                            {["1:2", "1:3", "1:4", "1:5"].map((r) => <option key={r}>{r}</option>)}
                          </select>
                        </td>
                        <td className="p-1.5">
                          {blocks.length > 1 && <Button variant="ghost" size="icon" className="h-9 w-9" onClick={() => removeBlock(i)} aria-label={`Remove block ${i + 1}`}><Trash2 className="h-4 w-4" /></Button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {blocks.length < 8 && <Button variant="outline" size="sm" onClick={addBlock}><Plus className="mr-1 h-4 w-4" />Add a block</Button>}
            </section>

            {/* what to make */}
            <section className="grid gap-2 md:grid-cols-2">
              {[
                { on: billing, set: setBilling, icon: Receipt, title: "Billing shifts", body: "One per resident per day, split into the blocks above. Nobody works them; they become the invoice lines." },
                { on: cover, set: setCover, icon: HeartHandshake, title: "Care cover", body: "One shift per block for the whole house, needing the staff count. Staff work and are paid; nobody is billed for them." },
              ].map((c) => (
                <label key={c.title} className={cn("flex cursor-pointer gap-3 rounded-xl border p-3", c.on ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/40")}>
                  <Checkbox checked={c.on} onCheckedChange={(v) => c.set(!!v)} className="mt-0.5" />
                  <span><span className="flex items-center gap-1.5 text-sm font-medium"><c.icon className="h-4 w-4 text-primary" />{c.title}</span>
                    <span className="block text-xs text-muted-foreground">{c.body}</span></span>
                </label>
              ))}
            </section>
            <div className="grid gap-3 md:grid-cols-2">
              {cover && (
                <div>
                  <Label htmlFor="hp-type">Shift type for care cover (optional)</Label>
                  <select id="hp-type" className={selectCls} value={coverType} onChange={(e) => setCoverType(e.target.value)}>
                    <option value="">None</option>
                    {types.filter((t) => t.active !== false).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </div>
              )}
              <div><Label htmlFor="hp-notes">Instructions on every shift (optional)</Label><Input id="hp-notes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Door code is on the board" /></div>
            </div>

            {/* what will happen */}
            <div aria-live="polite" className={cn("rounded-xl border p-3 text-sm", problem ? "border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-100" : "bg-muted/30")}>
              {!site || residents.length === 0 ? (
                <span className="text-muted-foreground">Choose the house and who lives there.</span>
              ) : problem ? (
                <span className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{problem.replace(/^invalid: /, "")}</span>
              ) : checking && !preview ? (
                <span className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Working it out...</span>
              ) : preview ? (
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <span className="flex items-center gap-1.5"><Receipt className="h-4 w-4 text-primary" /><b>{preview.billing}</b> billing shift{preview.billing === 1 ? "" : "s"}</span>
                  <span className="flex items-center gap-1.5"><HeartHandshake className="h-4 w-4 text-primary" /><b>{preview.cover}</b> care cover shift{preview.cover === 1 ? "" : "s"}</span>
                  <span><b>{preview.staff_hours}</b> staff hours to fill</span>
                  <span className="text-muted-foreground">over {preview.days} day{preview.days === 1 ? "" : "s"}</span>
                  {preview.duplicates > 0 && <span className="text-muted-foreground">{preview.duplicates} already on the roster, skipped</span>}
                  {checking && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                </div>
              ) : null}
            </div>
          </TabsContent>

          <TabsContent value="check" className="pt-2">
            <p className="mb-2 text-sm text-muted-foreground">
              For each day: what the residents are billed for, against the staff hours the care cover needs and what is rostered. Uncovered time is billed time with nobody rostered at the house.
            </p>
            {!check ? (
              <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Checking...</div>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr><th className="p-2 text-left font-medium">Day</th><th className="p-2 text-right font-medium">Residents billed</th><th className="p-2 text-right font-medium">Billed hours</th>
                      <th className="p-2 text-left font-medium">Staff hours rostered</th><th className="p-2 text-right font-medium">Shifts to fill</th><th className="p-2 text-right font-medium">Uncovered</th></tr>
                  </thead>
                  <tbody>
                    {check.map((d) => {
                      const l = dayLabel(d.date);
                      const pct = d.cover_needed ? Math.min(100, (d.cover_filled / d.cover_needed) * 100) : 0;
                      const ok = d.uncovered === 0 && d.open_shifts === 0;
                      return (
                        <tr key={d.date} className="border-t">
                          <td className="p-2 font-medium">{l.weekday} {l.day} {l.month}</td>
                          <td className="p-2 text-right tabular-nums">{d.residents}</td>
                          <td className="p-2 text-right tabular-nums">{d.billed_hours}</td>
                          <td className="p-2">
                            <div className="flex items-center gap-2">
                              <div className="h-2 w-28 overflow-hidden rounded-full bg-muted"><div className={cn("h-full rounded-full", pct >= 100 ? "bg-emerald-500" : pct > 0 ? "bg-amber-500" : "bg-rose-400")} style={{ width: `${pct}%` }} /></div>
                              <span className="tabular-nums text-xs">{d.cover_filled} / {d.cover_needed}</span>
                            </div>
                          </td>
                          <td className="p-2 text-right tabular-nums">{d.open_shifts || "-"}</td>
                          <td className={cn("p-2 text-right tabular-nums", d.uncovered ? "font-semibold text-rose-600" : "text-muted-foreground")}>
                            {d.uncovered ? `${Math.floor(d.uncovered / 60)}h${d.uncovered % 60 ? ` ${d.uncovered % 60}m` : ""}` : ok && d.billed_hours ? <CheckCircle2 className="ml-auto h-4 w-4 text-emerald-600" /> : "-"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>
        </Tabs>

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>Close</Button>
          {tab === "plan" && (
            <Button disabled={busy || !preview || !!problem || !!nothing} onClick={() => void create()}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {nothing ? "Already planned" : preview ? `Create ${preview.billing + preview.cover} shifts` : "Create"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
