"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, List, Plane, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { useOrganisation } from "@/hooks/use-organisation";
import { useShiftTypes } from "@/hooks/use-shift-types";
import { supabase } from "@/lib/supabase/client";
import { formatTime, isoToZonedInput, zonedToIso } from "@/lib/format";
import { resolveShiftType } from "@/lib/shift-type";
import { addDays, addMonths, dayLabel, mondayOf, monthLabel } from "@/lib/week";
import { cn } from "@/lib/utils";

/**
 * A printable schedule for one staff member, client or facility: a month-style calendar or a detailed list,
 * for any dates, optionally with shift instructions and (for staff) approved leave.
 *   /print/calendar?kind=staff&id=...&month=2026-11
 *   /print/calendar?kind=client&id=...&from=2026-11-03&to=2026-11-16&view=list&notes=1
 *   /print/calendar?kind=site&id=...&month=2026-11
 */
export default function PrintCalendarPage() {
  return (
    <Suspense fallback={null}>
      <PrintCalendar />
    </Suspense>
  );
}

type Row = {
  id: string; start: string; end: string; date: string; status: string; label: string; typeId: string | null;
  sleepover: boolean; cancelled: boolean; notes: string | null; address: string | null;
};
type Leave = { start: string; end: string; type: string };

const ymd = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
const lastOfMonth = (first: string) => addDays(addMonths(first, 1), -1);

function PrintCalendar() {
  const params = useSearchParams();
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const { org } = useOrganisation();
  const { types } = useShiftTypes();
  const tz = org.timezone;
  const asked = params.get("kind");
  const kind = asked === "client" || asked === "site" ? asked : "staff";
  const id = params.get("id") ?? "";
  const today = isoToZonedInput(new Date(), tz).slice(0, 10);
  const monthStart = /^\d{4}-\d{2}$/.test(params.get("month") ?? "") ? `${params.get("month")}-01` : `${today.slice(0, 7)}-01`;
  const from = ymd(params.get("from")) ?? monthStart;
  const to = (() => { const t = ymd(params.get("to")) ?? lastOfMonth(from.slice(0, 7) + "-01"); return t < from ? from : t; })();
  const view = params.get("view") === "list" ? "list" : "calendar";
  const withNotes = params.get("notes") === "1";
  const withLeave = kind === "staff" && params.get("leave") !== "0";

  const [name, setName] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [leave, setLeave] = useState<Leave[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (!authLoading && !user) router.replace("/"); }, [authLoading, user, router]);

  const setParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    next.delete("month");
    next.set("from", from); next.set("to", to);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    router.replace(`/print/calendar?${next.toString()}`);
  };

  // weeks covering the range, Monday first
  const weeks = useMemo(() => {
    const out: string[][] = [];
    for (let w = mondayOf(from); w <= to; w = addDays(w, 7)) out.push(Array.from({ length: 7 }, (_, i) => addDays(w, i)));
    return out;
  }, [from, to]);

  useEffect(() => {
    if (!user || !id) return;
    let live = true;
    setRows(null);
    (async () => {
      const fromIso = zonedToIso(`${from}T00:00`, tz);
      const toIso = zonedToIso(`${addDays(to, 1)}T00:00`, tz);
      const who = kind === "site"
        ? await supabase.from("sites").select("name").eq("id", id).maybeSingle()
        : kind === "staff"
        ? await supabase.from("caregivers").select("name").eq("id", id).maybeSingle()
        : await supabase.from("clients").select("first_name,last_name").eq("id", id).maybeSingle();
      const join = kind === "staff" ? "who:shift_workers!inner(caregiver_id), " : kind === "client" ? "who:shift_clients!inner(client_id), " : "";
      const [res, lv] = await Promise.all([
        supabase
          .from("shifts")
          .select(`id, date, start_time, end_time, status, is_sleepover, shift_type_id, notes, address, billing, ${join}shift_clients(clients(first_name,last_name,address)), shift_workers(caregivers(name))`)
          .eq(kind === "staff" ? "who.caregiver_id" : kind === "client" ? "who.client_id" : "site_id", id)
          .eq("deleted", false)
          .gte("start_time", fromIso)
          .lt("start_time", toIso)
          .order("start_time"),
        kind === "staff"
          ? supabase.from("time_off_requests").select("start_date,end_date,leave_type").eq("caregiver_id", id).eq("status", "Approved").lte("start_date", to).gte("end_date", from)
          : Promise.resolve({ data: [] as any[] }),
      ]);
      if (!live) return;
      if (res.error) { setError(res.error.message); return; }
      const w: any = who.data;
      setName(kind !== "client" ? w?.name ?? (kind === "site" ? "Facility" : "Staff member") : w ? `${w.first_name} ${w.last_name}` : "Client");
      setLeave(((lv as any).data ?? []).map((l: any) => ({ start: l.start_date, end: l.end_date, type: l.leave_type ?? "Leave" })));
      setRows((res.data ?? []).filter((s: any) => kind === "client" || s.billing !== "billing").map((s: any) => {
        const supported = (s.shift_clients ?? []).map((c: any) => `${c.clients?.first_name ?? ""} ${c.clients?.last_name ?? ""}`.trim());
        const staff = (s.shift_workers ?? []).map((x: any) => x.caregivers?.name).filter(Boolean);
        const others = kind === "staff" ? supported : kind === "client" ? staff : [...supported, ...staff];
        const addr = s.address ?? (s.shift_clients?.length === 1 ? s.shift_clients[0].clients?.address : null);
        return {
          id: s.id, start: s.start_time, end: s.end_time, date: isoToZonedInput(s.start_time, tz).slice(0, 10), status: s.status,
          label: others.join(", ") || (kind === "client" ? "Staff to be confirmed" : "Client"),
          typeId: s.shift_type_id, sleepover: !!s.is_sleepover, cancelled: s.status === "Cancelled",
          notes: s.notes, address: addr ?? null,
        };
      }));
    })().catch((e) => live && setError(String(e?.message ?? e)));
    return () => { live = false; };
  }, [user, id, kind, from, to, tz]);

  const byDay = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of rows ?? []) m.set(r.date, [...(m.get(r.date) ?? []), r]);
    return m;
  }, [rows]);
  const leaveOn = (d: string) => (withLeave ? leave.find((l) => d >= l.start && d <= l.end) : undefined);
  const totalHours = (rows ?? []).filter((r) => !r.cancelled).reduce((a, r) => a + (new Date(r.end).getTime() - new Date(r.start).getTime()) / 3_600_000, 0);
  const shiftCount = (rows ?? []).filter((r) => !r.cancelled).length;

  // step by the same length: a month at a time when showing whole months, otherwise by the range
  const wholeMonth = from.slice(8) === "01" && to === lastOfMonth(from);
  const step = (n: number) => {
    if (wholeMonth) { const f = addMonths(from, n); setParams({ from: f, to: lastOfMonth(f) }); return; }
    const len = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000) + 1;
    setParams({ from: addDays(from, n * len), to: addDays(to, n * len) });
  };
  const back = kind === "site" ? `/dashboard/facilities/${id}` : kind === "staff" ? `/dashboard/caregivers/${id}` : `/dashboard/clients/${id}`;
  const rangeText = wholeMonth ? monthLabel(from) : `${fmtDay(from)} to ${fmtDay(to)}`;
  const typeOf = (r: Row) => resolveShiftType({ shiftTypeId: r.typeId, isSleepover: r.sleepover }, types);

  if (!id) return <p className="p-8 text-sm">Choose a staff member, client or facility first.</p>;

  return (
    <div className="min-h-screen bg-background p-4 text-foreground print:bg-white print:p-0 print:text-black sm:p-8">
      <style>{`@media print { @page { size: A4 ${view === "list" ? "portrait" : "landscape"}; margin: 10mm; } }`}</style>

      <div className="mb-4 space-y-2 rounded-xl border bg-card p-2 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" asChild><Link href={back}><ArrowLeft className="mr-1 h-4 w-4" />Back</Link></Button>
          <div className="flex rounded-lg border p-0.5" role="radiogroup" aria-label="Layout">
            {([["calendar", "Calendar", CalendarDays], ["list", "List", List]] as const).map(([v, label, Icon]) => (
              <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setParams({ view: v === "calendar" ? null : v })}
                className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm", view === v ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>
                <Icon className="h-3.5 w-3.5" />{label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" className="h-8 w-8" aria-label="Earlier" onClick={() => step(-1)}><ChevronLeft className="h-4 w-4" /></Button>
            <Input type="date" className="h-8 w-[9.5rem]" value={from} onChange={(e) => e.target.value && setParams({ from: e.target.value, to: e.target.value > to ? e.target.value : to })} aria-label="From" />
            <span className="text-xs text-muted-foreground">to</span>
            <Input type="date" className="h-8 w-[9.5rem]" value={to} min={from} onChange={(e) => e.target.value && setParams({ to: e.target.value })} aria-label="To" />
            <Button variant="outline" size="icon" className="h-8 w-8" aria-label="Later" onClick={() => step(1)}><ChevronRight className="h-4 w-4" /></Button>
          </div>
          <label className="flex items-center gap-1.5 text-sm"><Checkbox checked={withNotes} onCheckedChange={(v) => setParams({ notes: v ? "1" : null })} />Shift instructions</label>
          {kind === "staff" && <label className="flex items-center gap-1.5 text-sm"><Checkbox checked={withLeave} onCheckedChange={(v) => setParams({ leave: v ? null : "0" })} />Leave</label>}
          <Button className="ml-auto" onClick={() => window.print()} disabled={!rows}><Printer className="mr-1.5 h-4 w-4" />Print or save as PDF</Button>
        </div>
        {view === "calendar" && withNotes && <p className="px-1 text-xs text-muted-foreground">Instructions are shortened to fit the calendar. Use List for the full text.</p>}
      </div>

      <header className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground print:text-gray-500">{org.name} · {kind === "staff" ? "Staff roster" : kind === "client" ? "Client schedule" : "Facility calendar"}</p>
          <h1 className="text-2xl font-bold">{name || " "}</h1>
        </div>
        <div className="text-right">
          <p className="text-lg font-semibold">{rangeText}</p>
          <p className="text-xs text-muted-foreground print:text-gray-500">{rows ? `${shiftCount} shift${shiftCount === 1 ? "" : "s"} · ${totalHours.toFixed(1)} hours` : "Loading..."}</p>
        </div>
      </header>

      {error && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      {view === "calendar" ? (
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full min-w-[720px] table-fixed border-collapse text-xs print:min-w-0">
            <thead>
              <tr>{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <th key={d} className="border bg-muted/60 px-1 py-1 font-semibold print:bg-gray-100">{d}</th>)}</tr>
            </thead>
            <tbody>
              {weeks.map((wk) => (
                <tr key={wk[0]}>
                  {wk.map((d) => {
                    const inRange = d >= from && d <= to;
                    const lv = leaveOn(d);
                    return (
                      <td key={d} className={cn("h-24 border p-1 align-top", !inRange && "bg-muted/30 text-muted-foreground print:bg-gray-50", d === today && "ring-2 ring-inset ring-primary print:ring-0")}>
                        <div className="mb-0.5 flex items-center justify-between text-[11px] font-semibold">
                          {lv ? <span className="flex items-center gap-0.5 rounded bg-sky-100 px-1 text-[10px] font-medium text-sky-800 print:bg-white print:text-black"><Plane className="h-2.5 w-2.5" />{lv.type}</span> : <span />}
                          <span>{dayLabel(d).day}{dayLabel(d).day === 1 ? ` ${dayLabel(d).month}` : ""}</span>
                        </div>
                        {inRange && (
                          <div className="space-y-0.5">
                            {(byDay.get(d) ?? []).map((r) => (
                              <div key={r.id} className={cn("break-inside-avoid rounded border-l-[3px] bg-muted/40 px-1 py-0.5 leading-tight print:bg-white", r.cancelled && "line-through opacity-50")} style={{ borderLeftColor: typeOf(r).colour }}>
                                <span className="font-semibold tabular-nums">{formatTime(r.start, tz)}-{formatTime(r.end, tz)}</span>
                                <span className="block truncate">{r.label}</span>
                                {withNotes && r.notes && <span className="block truncate italic text-muted-foreground print:text-gray-600">{r.notes}</span>}
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-4">
          {weeks.map((wk) => {
            const days = wk.filter((d) => d >= from && d <= to && ((byDay.get(d)?.length ?? 0) > 0 || leaveOn(d)));
            if (!days.length) return null;
            const weekHours = days.flatMap((d) => byDay.get(d) ?? []).filter((r) => !r.cancelled)
              .reduce((a, r) => a + (new Date(r.end).getTime() - new Date(r.start).getTime()) / 3_600_000, 0);
            return (
              <section key={wk[0]} className="break-inside-avoid-page">
                <h2 className="mb-1 flex items-baseline justify-between border-b-2 border-foreground/70 pb-0.5 text-sm font-bold print:border-black">
                  <span>Week of {fmtDay(wk[0])}</span><span className="text-xs font-medium text-muted-foreground print:text-gray-600">{weekHours.toFixed(1)} h</span>
                </h2>
                {days.map((d) => {
                  const lv = leaveOn(d);
                  const l = dayLabel(d);
                  return (
                    <div key={d} className="grid grid-cols-[5.5rem_1fr] gap-2 border-b py-1.5 text-sm last:border-0">
                      <div className="font-semibold">{l.weekday} {l.day} {l.month}</div>
                      <div className="space-y-1.5">
                        {lv && <p className="flex items-center gap-1 text-xs font-medium text-sky-800 print:text-black"><Plane className="h-3 w-3" />On leave ({lv.type})</p>}
                        {(byDay.get(d) ?? []).map((r) => {
                          const t = typeOf(r);
                          return (
                            <div key={r.id} className={cn("break-inside-avoid border-l-[3px] pl-2", r.cancelled && "opacity-60")} style={{ borderLeftColor: t.colour }}>
                              <p>
                                <span className={cn("font-semibold tabular-nums", r.cancelled && "line-through")}>{formatTime(r.start, tz)}-{formatTime(r.end, tz)}</span>
                                <span className="mx-1.5 text-muted-foreground">·</span>{r.label}
                                <span className="ml-1.5 text-xs text-muted-foreground print:text-gray-600">{t.name}{r.cancelled ? " · Cancelled" : ""}</span>
                              </p>
                              {r.address && <p className="text-xs text-muted-foreground print:text-gray-600">{r.address}</p>}
                              {withNotes && r.notes && <p className="mt-0.5 whitespace-pre-wrap text-xs">{r.notes}</p>}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </section>
            );
          })}
          {rows && rows.length === 0 && !leave.length && <p className="py-8 text-center text-sm text-muted-foreground">No shifts in these dates.</p>}
        </div>
      )}

      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground print:text-gray-600">
        {view === "calendar" && types.map((t) => <span key={t.id} className="flex items-center gap-1"><span className="h-2 w-3 rounded-sm" style={{ background: t.colour }} />{t.name}</span>)}
        <span className="ml-auto">Printed {isoToZonedInput(new Date(), tz).replace("T", " ")}</span>
      </div>
    </div>
  );
}

function fmtDay(d: string) {
  const l = dayLabel(d);
  return `${l.weekday} ${l.day} ${l.month} ${d.slice(0, 4)}`;
}
