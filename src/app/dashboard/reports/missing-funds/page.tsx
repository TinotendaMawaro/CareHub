"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Download, Wallet } from "lucide-react";
import ShiftDetailSheet from "@/components/shifts/shift-detail-sheet";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Pager, usePaged } from "@/components/ui/pager";
import { useOrganisation } from "@/hooks/use-organisation";
import { useShiftTypes } from "@/hooks/use-shift-types";
import { useToast } from "@/hooks/use-toast";
import { sum } from "@/lib/billing";
import { billingRpc, type UnfundedShift } from "@/lib/billing-rpc";
import { downloadCsv } from "@/lib/csv";
import { plainError } from "@/lib/document-files";
import { ymdIn } from "@/lib/documents";
import { formatTime, money } from "@/lib/format";
import { resolveShiftType } from "@/lib/shift-type";
import { addDays, dayLabel } from "@/lib/week";

const key = (s: UnfundedShift) => `${s.shift_id}|${s.client_id}`;

/** Every booked or delivered shift no fund is paying for. */
export default function MissingFundsPage() {
  const { toast } = useToast();
  const { org } = useOrganisation();
  const { types } = useShiftTypes();
  const today = ymdIn(new Date(), org.timezone);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(addDays(today, 30));
  const [q, setQ] = useState("");
  const [onlyFunded, setOnlyFunded] = useState(false);
  const [rows, setRows] = useState<UnfundedShift[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!from || !to || to < from) return;
    try { setRows(await billingRpc.unfunded(from, to)); setError(null); } catch (e) { setError(plainError(e)); }
  }, [from, to]);
  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => (rows ?? []).filter((r) => (!onlyFunded || r.has_funds) && r.client_name.toLowerCase().includes(q.trim().toLowerCase())), [rows, q, onlyFunded]);
  const paged = usePaged(shown, 20, `${from}${to}${q}${onlyFunded}`);
  const fixable = shown.filter((r) => r.suggested_fund);
  const typeName = (r: UnfundedShift) => resolveShiftType({ shiftTypeId: r.shift_type_id ?? undefined, isSleepover: r.is_sleepover }, types).name;
  const date = (d: string) => { const l = dayLabel(d); return `${l.weekday}, ${l.day} ${l.month} ${d.slice(0, 4)}`; };

  async function assign(list: UnfundedShift[]) {
    setBusy(true);
    try {
      const groups = new Map<string, UnfundedShift[]>();
      for (const r of list) groups.set(`${r.client_id}|${r.suggested_fund}`, [...(groups.get(`${r.client_id}|${r.suggested_fund}`) ?? []), r]);
      let ok = 0, short = 0;
      for (const g of groups.values()) {
        const r = await billingRpc.assign(g.map((s) => s.shift_id), g[0].client_id, g[0].suggested_fund);
        ok += r.assigned; short += r.short;
      }
      toast({ title: `${ok} shift${ok === 1 ? "" : "s"} now funded`, description: short ? `${short} did not fit in the balance and still need a fund.` : undefined, variant: ok ? "default" : "destructive" });
    } catch (e) { toast({ title: "Could not assign the funds", description: plainError(e), variant: "destructive" }); }
    await load();
    setBusy(false);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="font-headline text-2xl font-semibold">Missing funds</h1><p className="text-sm text-muted-foreground">Shifts that no client fund is paying for.</p></div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!shown.length} onClick={() => downloadCsv(`missing-funds-${from}-to-${to}.csv`, [["Date", "Start", "End", "Shift type", "Client", "Price guide items", "Cost", "Status", "Suggested fund"],
            ...shown.map((r) => [r.on_date, formatTime(r.start_time, org.timezone), formatTime(r.end_time, org.timezone), typeName(r), r.client_name, r.price ?? "", r.cost, r.status, r.suggested_name ?? ""])])}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
          <Button disabled={busy || !fixable.length} onClick={() => void assign(fixable)}><Wallet className="mr-1.5 h-4 w-4" />Use suggested funds{fixable.length ? ` (${fixable.length})` : ""}</Button>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div><Label htmlFor="mf-from" className="text-xs">From</Label><Input id="mf-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><Label htmlFor="mf-to" className="text-xs">To</Label><Input id="mf-to" type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div className="w-56"><Label htmlFor="mf-q" className="text-xs">Client</Label><Input id="mf-q" placeholder="Find a client" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <label className="flex h-10 items-center gap-2 text-sm"><Checkbox checked={onlyFunded} onCheckedChange={(c) => setOnlyFunded(!!c)} />Only clients who have funds</label>
        {shown.length > 0 && <p className="ml-auto pb-2 text-sm"><strong>{shown.length}</strong> shift{shown.length === 1 ? "" : "s"}, <strong className="tabular-nums">{money(sum(shown, (r) => Number(r.cost)))}</strong> unfunded</p>}
      </div>
      {error ? <p role="alert" className="rounded-md bg-destructive/10 p-4 text-sm text-destructive">{error}</p>
        : !rows ? <p className="py-10 text-center text-sm text-muted-foreground">Loading...</p>
        : shown.length === 0 ? <Card><EmptyState icon={<Wallet className="h-6 w-6" />} title="Nothing is missing a fund" description="Every shift in these dates is covered." /></Card> : (
          <Card>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground [&>th]:px-3 [&>th]:py-2.5 [&>th]:font-medium"><th>Shift</th><th>Type</th><th>Client</th><th>Price guide item</th><th>Status</th><th className="text-right">Cost</th><th className="text-right">Fund</th></tr></thead>
                <tbody>{paged.rows.map((r) => (
                  <tr key={key(r)} className="border-b last:border-0 [&>td]:px-3 [&>td]:py-3 [&>td]:align-top">
                    <td className="whitespace-nowrap"><button type="button" className="text-left font-medium hover:underline" onClick={() => setSheet(r.shift_id)}>{date(r.on_date)}</button><span className="block tabular-nums text-muted-foreground">{formatTime(r.start_time, org.timezone)} to {formatTime(r.end_time, org.timezone)}</span></td>
                    <td>{typeName(r)}</td>
                    <td><Link className="hover:underline" href={`/dashboard/clients/${r.client_id}/billing?from=${from}&to=${to}`}>{r.client_name}</Link></td>
                    <td>{r.price ?? <span className="text-destructive">No price</span>}</td>
                    <td>{r.status}</td>
                    <td className="text-right tabular-nums">{money(r.cost)}</td>
                    <td className="text-right">{r.suggested_fund ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void assign([r])}>Use {r.suggested_name}</Button>
                      : <Link className="text-sm underline" href={`/dashboard/clients/${r.client_id}?tab=billing`}>{r.has_funds ? "No fund covers this date" : "Add a fund"}</Link>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <Pager {...paged.pager} className="px-4 pb-4" />
          </Card>
        )}
      <ShiftDetailSheet shiftId={sheet} onClose={() => { setSheet(null); void load(); }} />
    </div>
  );
}
