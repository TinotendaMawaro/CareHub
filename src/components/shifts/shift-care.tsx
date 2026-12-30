"use client";

/** Parts of the shift drawer about where a shift is and what was recorded there: facility, forms and care plans. */
import { useEffect, useState } from "react";
import { Building2, CheckCircle2, Circle, CircleSlash, ClipboardList } from "lucide-react";
import { AddressChoice, FacilityOptions } from "@/components/facilities/facility-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useFacilities } from "@/hooks/use-facilities";
import { entryText } from "@/lib/care-plan-rules";
import { facilityApi, must, type ShiftForm } from "@/lib/facilities";
import { formatTime, formatWhen } from "@/lib/format";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";

export function ShiftFacility({ shift, clientAddress, editable, busy, scopePicker, onSave }: {
  shift: { id: string; site_id: string | null; use_site_address?: boolean; sites?: { name: string } | null }; clientAddress?: string; editable: boolean; busy: boolean; scopePicker: React.ReactNode;
  onSave: (site: string | null, useAddress: boolean) => void;
}) {
  const { facilities } = useFacilities();
  const [site, setSite] = useState(shift.site_id ?? "");
  const [here, setHere] = useState(shift.use_site_address !== false);
  if (!shift.site_id && (!editable || facilities.length === 0)) return null;
  const dirty = site !== (shift.site_id ?? "") || (!!site && here !== (shift.use_site_address !== false));
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Building2 className="h-4 w-4" />Facility</h3>
      {!editable ? <p className="text-sm">{shift.sites?.name}{here ? "" : ", at the client's address"}</p> : (
        <>
          <select aria-label="Facility" disabled={busy} className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={site} onChange={(e) => setSite(e.target.value)}>
            <option value="">None, at the client's address</option>
            {/* A facility that has since been removed stays selectable here, so the shift still shows it. */}
            {shift.site_id && !facilities.some((f) => f.id === shift.site_id) && <option value={shift.site_id}>{shift.sites?.name ?? "Removed facility"}</option>}
            <FacilityOptions facilities={facilities} />
          </select>
          {site && <AddressChoice name="shift-address" value={here} onChange={setHere} facility={facilities.find((f) => f.id === site)} clientAddress={clientAddress} disabled={busy} />}
          {dirty && (
            <div className="flex flex-wrap items-center gap-2">
              {scopePicker}
              <Button size="sm" disabled={busy} onClick={() => onSave(site || null, here)}>Save facility</Button>
              {site !== (shift.site_id ?? "") && <span className="text-xs text-muted-foreground">Its tasks and forms change with it.</span>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Loads something for a shift and again whenever staff add to it. Null while loading or on a database without the update. */
function useShiftRecord<T>(shiftId: string, table: string, fetcher: (id: string) => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => void fetcher(shiftId).then((d) => live && setData(d), () => {});
    load();
    const off = subscribeToTable(table, load, { filter: `shift_id=eq.${shiftId}` });
    return () => { live = false; off(); };
  }, [shiftId, table, fetcher]);
  return data;
}

export function ShiftForms({ shiftId, tz }: { shiftId: string; tz: string }) {
  const forms = useShiftRecord<ShiftForm[]>(shiftId, "shift_form_responses", facilityApi.shiftForms);
  if (!forms?.length) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">Facility forms ({forms.filter((f) => f.response).length} of {forms.length} filled in)</h3>
      {forms.map((f, i) => (
        <details key={f.id ?? `old-${i}`} className="rounded-md border p-3 text-sm">
          <summary className="flex cursor-pointer flex-wrap items-center gap-1.5 font-medium">
            <ClipboardList className="h-4 w-4 shrink-0 text-muted-foreground" />{f.title}
            {f.mandatory && <Badge variant="outline" className="h-5 px-1.5 text-[10px]">Required</Badge>}
            {f.added_later && <Badge variant="outline" className="h-5 border-sky-300 px-1.5 text-[10px] text-sky-700 dark:text-sky-300">Added after booking</Badge>}
            <span className="ml-auto text-xs font-normal text-muted-foreground">{f.response ? `${f.response.by ?? "Staff"}, ${formatWhen(f.response.at, tz)}` : "Not filled in"}</span>
          </summary>
          {f.response && (
            <dl className="mt-3 space-y-2">
              {f.response.answers.map((a, j) => <div key={j}><dt className="text-xs text-muted-foreground">{a.label}</dt><dd className="whitespace-pre-wrap break-words">{a.value === "yes" ? "Yes" : a.value === "no" ? "No" : a.value || "No answer"}</dd></div>)}
            </dl>
          )}
        </details>
      ))}
    </section>
  );
}

type Entry = { id?: string; outcome: "done" | "not_done" | null; progress?: number | null; note: string | null; at: string; by: string | null };
type PlanOnShift = {
  client_id: string; plan_id: string; title: string;
  tasks: { id: string; name: string; mandatory: boolean; entries: Entry[] }[];
  goals: { id: string; name: string; colour: string; tracking: string; entry: Entry | null; strategies?: { id: string; name: string; entry: { rating: number; note: string | null; at: string; by: string | null } | null }[] }[];
};
const fetchCare = (id: string) => must<PlanOnShift[]>(supabase.rpc("shift_care", { p_shift: id }));

export function ShiftCare({ shiftId, names, tz }: { shiftId: string; names: Map<string, string>; tz: string }) {
  const plans = useShiftRecord(shiftId, "care_entries", fetchCare)?.filter((p) => p.tasks.length || p.goals.some((g) => g.tracking !== "none" || g.strategies?.length));
  if (!plans?.length) return null;
  const line = (e: Entry) => `${e.by ?? "Staff"} at ${formatTime(e.at, tz)}${e.note ? `: ${e.note}` : ""}`;
  return (
    <>
      {plans.map((p) => (
        <section key={p.plan_id} className="space-y-2">
          <h3 className="text-sm font-semibold">Care plan{names.size > 1 ? ` for ${names.get(p.client_id)}` : ""} <span className="font-normal text-muted-foreground">{p.title}</span></h3>
          {p.tasks.map((t) => {
            const last = t.entries.at(-1);
            const Icon = !last ? Circle : last.outcome === "done" ? CheckCircle2 : CircleSlash;
            return (
              <div key={t.id} className="flex items-start gap-2 text-sm">
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${!last ? "text-muted-foreground" : last.outcome === "done" ? "text-emerald-600" : "text-amber-600"}`} />
                <div className="min-w-0 flex-1">{t.name}{t.mandatory && <Badge variant="outline" className="ml-1.5 h-5 px-1.5 text-[10px]">Required</Badge>}
                  {t.entries.map((e, i) => <p key={e.id ?? i} className="text-xs text-muted-foreground">{e.outcome === "not_done" && "Not done. "}{line(e)}</p>)}
                </div>
              </div>
            );
          })}
          {p.goals.flatMap((g) => (g.strategies ?? []).filter((s) => s.entry).map((s) => (
            <div key={s.id} className="flex items-start gap-2 text-sm"><span aria-hidden className="mt-1 h-3 w-3 shrink-0 rounded-full border-2" style={{ borderColor: g.colour }} /><div className="min-w-0 flex-1">{s.name}<p className="text-xs text-muted-foreground">{entryText({ kind: "strategy", outcome: null, progress: null, rating: s.entry!.rating })}. {s.entry!.by ?? "Staff"} at {formatTime(s.entry!.at, tz)}{s.entry!.note ? `: ${s.entry!.note}` : ""}</p></div></div>
          )))}
          {p.goals.filter((g) => g.tracking !== "none").map((g) => (
            <div key={g.id} className="flex items-start gap-2 text-sm">
              <span aria-hidden className="mt-1 h-3 w-3 shrink-0 rounded-full" style={{ background: g.colour }} />
              <div className="min-w-0 flex-1">{g.name}<p className="text-xs text-muted-foreground">{g.entry ? `${entryText({ kind: "goal", outcome: g.entry.outcome, progress: g.entry.progress ?? null })}. ${line(g.entry)}` : "Goal progress not recorded"}</p></div>
            </div>
          ))}
        </section>
      ))}
    </>
  );
}
