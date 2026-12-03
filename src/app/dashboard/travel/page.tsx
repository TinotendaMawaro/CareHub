"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CarFront, Download, Gauge, Loader2, Pencil, Route, ShieldAlert, Wallet } from "lucide-react";
import ShiftDetailSheet from "@/components/shifts/shift-detail-sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { isoToZonedInput, money } from "@/lib/format";
import { parseRpcError, shiftRpc, type TravelTrip } from "@/lib/shift-rpc";
import { cn } from "@/lib/utils";

const KIND: Record<string, string> = { to_shift: "To the shift", in_shift: "During", return: "Return" };
const FLAG: Record<TravelTrip["flags"][number], { label: string; tone: string; hint: string }> = {
  unusual: { label: "Unusual", tone: "border-amber-300 bg-amber-50 text-amber-900", hint: "Much longer than this person's usual trip of this kind" },
  long: { label: "200 km+", tone: "border-amber-300 bg-amber-50 text-amber-900", hint: "A very long trip" },
  unregistered: { label: "Unregistered", tone: "border-rose-300 bg-rose-50 text-rose-800", hint: "The company vehicle's registration had run out" },
  corrected: { label: "Corrected", tone: "border-sky-300 bg-sky-50 text-sky-800", hint: "The office changed the distance" },
};
const selectCls = "flex h-9 rounded-md border border-input bg-background px-2 text-sm";
const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };

/** Every trip staff logged, what it pays back, and the ones worth a second look. */
export default function TravelPage() {
  const { org } = useOrganisation();
  const { toast } = useToast();
  const today = isoToZonedInput(new Date(), org.timezone).slice(0, 10);
  const [range, setRange] = useState({ from: addDays(today, -13), to: today });
  const [trips, setTrips] = useState<TravelTrip[] | null>(null);
  const [worker, setWorker] = useState("");
  const [kind, setKind] = useState("");
  const [vehicle, setVehicle] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [fixing, setFixing] = useState<TravelTrip | null>(null);
  const [km, setKm] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [openShift, setOpenShift] = useState<string | null>(null);

  const load = useCallback(async () => {
    setTrips(null);
    try { setTrips(await shiftRpc.travelReview(range.from, range.to)); }
    catch (e) { setTrips([]); toast({ title: "Could not load travel", description: parseRpcError(e).message, variant: "destructive" }); }
  }, [range, toast]);
  useEffect(() => { void load(); }, [load]);

  const workers = useMemo(() => [...new Map((trips ?? []).map((t) => [t.caregiver_id, t.worker])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [trips]);
  const shown = useMemo(() => (trips ?? []).filter((t) =>
    (!worker || t.caregiver_id === worker) && (!kind || t.kind === kind)
    && (!vehicle || (vehicle === "company" ? t.company : !t.company)) && (!flaggedOnly || t.flags.some((f) => f !== "corrected"))), [trips, worker, kind, vehicle, flaggedOnly]);

  const sum = (f: (t: TravelTrip) => number) => shown.reduce((a, t) => a + f(t), 0);
  const flagged = shown.filter((t) => t.flags.some((f) => f !== "corrected")).length;

  function exportCsv() {
    const head = ["Date", "Staff", "Client", "Trip", "Km", "Minutes", "Vehicle", "Paid back", "Odometer start", "Odometer end", "Purpose", "Flags", "Corrected from", "Correction reason"];
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = shown.map((t) => [t.date, t.worker, t.client, t.kind ? KIND[t.kind] : "", t.km, t.minutes, t.vehicle, t.reimburse.toFixed(2),
      t.odometer_start, t.odometer_end, t.purpose, t.flags.join(" "), t.corrected_from, t.correction_reason].map(esc).join(","));
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `travel-${range.from}-to-${range.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function saveFix() {
    if (!fixing) return;
    setBusy(true);
    try {
      await shiftRpc.correctTrip(fixing.id, Number(km), reason);
      toast({ title: "Trip corrected", description: `${fixing.km} km is now ${Number(km)} km. The first figure is kept.` });
      setFixing(null);
      await load();
    } catch (e) {
      toast({ title: "Could not correct the trip", description: parseRpcError(e).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const tiles = [
    { icon: Route, label: "Trips", value: String(shown.length), hint: `${sum((t) => t.minutes ?? 0)} min travel time` },
    { icon: Gauge, label: "Distance", value: `${sum((t) => t.km).toFixed(1)} km`, hint: `${sum((t) => (t.company ? t.km : 0)).toFixed(1)} km in company vehicles` },
    { icon: Wallet, label: "Paid back", value: money(sum((t) => t.reimburse)), hint: "Own-car trips, with the timesheet" },
    { icon: ShieldAlert, label: "Worth a look", value: String(flagged), hint: flagged ? "Unusual, very long or unregistered" : "Nothing stands out", tone: flagged ? "warn" : "ok" },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 font-headline text-2xl font-bold tracking-tight sm:text-3xl"><CarFront className="h-6 w-6 text-primary" />Travel</h1>
          <p className="text-sm text-muted-foreground">Every trip staff logged, what it pays back, and the ones worth a second look.</p>
        </div>
        <Button variant="outline" onClick={exportCsv} disabled={!shown.length}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-2xl border bg-card p-3">
        <div><Label className="text-xs" htmlFor="t-from">From</Label><Input id="t-from" type="date" className="h-9" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} /></div>
        <div><Label className="text-xs" htmlFor="t-to">To</Label><Input id="t-to" type="date" className="h-9" value={range.to} min={range.from} max={addDays(range.from, 92)} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} /></div>
        <select aria-label="Staff" className={selectCls} value={worker} onChange={(e) => setWorker(e.target.value)}>
          <option value="">All staff</option>
          {workers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select aria-label="Trip" className={selectCls} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Every trip</option>
          {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="Vehicle" className={selectCls} value={vehicle} onChange={(e) => setVehicle(e.target.value)}>
          <option value="">Any vehicle</option><option value="own">Own car</option><option value="company">Company vehicle</option>
        </select>
        <label className="flex h-9 items-center gap-2 px-1 text-sm"><Checkbox checked={flaggedOnly} onCheckedChange={(v) => setFlaggedOnly(!!v)} />Only worth a look</label>
      </div>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {tiles.map((t) => (
          <Card key={t.label} className="relative overflow-hidden">
            <span aria-hidden className={cn("absolute inset-x-0 top-0 h-0.5", t.tone === "warn" ? "bg-amber-500" : t.tone === "ok" ? "bg-emerald-500" : "bg-primary/40")} />
            <CardContent className="p-3">
              <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"><t.icon className="h-3.5 w-3.5" />{t.label}</p>
              <p className="mt-0.5 text-xl font-semibold tabular-nums">{trips ? t.value : "..."}</p>
              <p className="truncate text-[11px] text-muted-foreground">{t.hint}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardContent className="p-0">
          {!trips ? (
            <div className="flex items-center gap-2 p-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading trips...</div>
          ) : shown.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">{trips.length ? "No trips match these filters." : "No trips logged in these dates."}</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead><TableHead>Staff</TableHead><TableHead>Client</TableHead><TableHead>Trip</TableHead>
                    <TableHead className="text-right">Km</TableHead><TableHead>Vehicle</TableHead><TableHead className="text-right">Paid back</TableHead><TableHead /><TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((t) => (
                    <TableRow key={t.id} className={cn(t.flags.includes("unregistered") && "bg-rose-50/50 dark:bg-rose-950/20")}>
                      <TableCell className="whitespace-nowrap">{new Date(`${t.date}T12:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" })}</TableCell>
                      <TableCell className="whitespace-nowrap font-medium">{t.worker}</TableCell>
                      <TableCell className="whitespace-nowrap">{t.client ?? "-"}</TableCell>
                      <TableCell className="whitespace-nowrap">{t.kind ? KIND[t.kind] : "-"}{t.minutes ? <span className="text-muted-foreground"> · {t.minutes} min</span> : null}
                        {t.purpose && <span className="block max-w-[14rem] truncate text-xs text-muted-foreground">{t.purpose}</span>}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        <span className="font-medium">{t.km}</span>
                        {t.corrected_from != null && <span className="block text-xs text-muted-foreground line-through">{t.corrected_from}</span>}
                        {t.usual != null && t.flags.includes("unusual") && <span className="block text-xs text-amber-700">usually {t.usual}</span>}
                        {t.odometer_start != null && <span className="block text-[11px] text-muted-foreground">{t.odometer_start} → {t.odometer_end}</span>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{t.company ? <span className="rounded border-2 border-foreground/70 px-1 font-mono text-xs font-bold">{t.rego}</span> : <span className="text-muted-foreground">Own car</span>}</TableCell>
                      <TableCell className="text-right tabular-nums">{t.reimburse ? money(t.reimburse) : <span className="text-muted-foreground">-</span>}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {t.flags.map((f) => <Badge key={f} variant="outline" title={f === "corrected" && t.correction_reason ? `${FLAG[f].hint}: ${t.correction_reason}` : FLAG[f].hint} className={cn("h-5 px-1.5 text-[10px]", FLAG[f].tone)}>
                            {f === "unregistered" && <AlertTriangle className="mr-0.5 h-3 w-3" />}{FLAG[f].label}</Badge>)}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <Button size="sm" variant="ghost" className="h-8" onClick={() => { setFixing(t); setKm(String(t.km)); setReason(""); }}><Pencil className="mr-1 h-3.5 w-3.5" />Correct</Button>
                        {t.shift_id && <Button size="sm" variant="ghost" className="h-8" onClick={() => setOpenShift(t.shift_id)}>Shift</Button>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!fixing} onOpenChange={(o) => !o && !busy && setFixing(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Correct the distance</DialogTitle>
            <DialogDescription>{fixing ? `${fixing.worker}, ${fixing.kind ? KIND[fixing.kind].toLowerCase() : "trip"} on ${fixing.date}. ` : ""}The figure they entered is kept alongside yours, with your reason.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div><Label htmlFor="fix-km">Distance (km)</Label><Input id="fix-km" type="number" min={0.1} max={2000} step={0.1} value={km} onChange={(e) => setKm(e.target.value)} /></div>
            <div><Label htmlFor="fix-reason">Why</Label><Input id="fix-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Maps shows 12 km for this route" /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setFixing(null)}>Cancel</Button>
            <Button disabled={busy || !(Number(km) > 0) || reason.trim().length < 3} onClick={() => void saveFix()}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ShiftDetailSheet shiftId={openShift} onClose={() => setOpenShift(null)} />
    </div>
  );
}
