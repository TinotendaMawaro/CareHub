"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Plus, Search, TriangleAlert, UserPlus, X } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useOrganisation } from "@/hooks/use-organisation";
import { initials } from "@/lib/avatar";
import { plainError } from "@/lib/document-files";
import { conflicts, isFree, matchApi, type StaffMatch } from "@/lib/match-api";
import { cn } from "@/lib/utils";

/** The live match for a set of clients and times. `key` decides when to ask again. */
export function useMatch(input: Parameters<typeof matchApi.match>[0] | null) {
  const key = input ? JSON.stringify(input) : "";
  const [state, setState] = useState<{ key: string; list: StaffMatch[]; error: string | null } | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const t = setTimeout(() => matchApi.match(JSON.parse(key)).then((list) => live && setState({ key, list, error: null }), (e) => live && setState({ key, list: [], error: plainError(e) })), 300);
    return () => { live = false; clearTimeout(t); };
  }, [key, turn]);
  const mine = state?.key === key ? state : null;
  return { list: mine?.list ?? null, error: mine?.error ?? null, reload: () => setTurn((n) => n + 1) };
}

export function MatchBadge({ m }: { m: Pick<StaffMatch, "percent" | "met" | "missing"> }) {
  if (!m.met.length && !m.missing.length) return null;
  const tone = m.percent === 100 ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : m.percent > 0 ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200" : "text-muted-foreground";
  return <Badge variant="outline" className={cn("shrink-0 tabular-nums", tone)}>{m.percent}% match</Badge>;
}

const facts = (m: StaffMatch) => [m.past_shifts > 0 && `Worked together ${m.past_shifts} time${m.past_shifts === 1 ? "" : "s"}`, `${m.hours_this_week} h that week`, m.distance_km !== null && `${m.distance_km} km away`].filter(Boolean).join(", ");

/** Staff ranked by fit. Conflicts are shown, never hidden: the person rostering decides. */
export function MatchList({ list, error, total, selected, onPick, busy, first = 5, search }: {
  list: StaffMatch[] | null; error: string | null; total: number; selected?: string[]; onPick: (m: StaffMatch) => void; busy?: boolean; first?: number; search?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const { org } = useOrganisation();
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  if (error) return <p className="text-sm text-muted-foreground">{error}</p>;
  if (!list) return <p className="text-sm text-muted-foreground" role="status">Finding the best people...</p>;
  if (!list.length) return <p className="text-sm text-muted-foreground">Nobody else is available to choose.</p>;
  const found = list.filter((m) => m.name.toLowerCase().includes(q.trim().toLowerCase()));
  const shown = all || q ? found : found.slice(0, first);
  return (
    <div className="space-y-2">
      {search && list.length > first && <div className="relative"><Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" /><Input aria-label="Search staff" placeholder="Search staff" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} /></div>}
      <ul className="space-y-1.5">
        {shown.map((m) => {
          const stops = conflicts(m, total), on = selected?.includes(m.caregiver_id), more = open === m.caregiver_id;
          return (
            <li key={m.caregiver_id} className={cn("rounded-lg border bg-card p-2", on && "border-primary bg-primary/10")}>
              <div className="flex items-center gap-2">
                {selected ? <Checkbox aria-label={`Choose ${m.name}`} checked={on} onCheckedChange={() => onPick(m)} />
                  : <Avatar className="h-8 w-8">{m.avatar_url && <AvatarImage src={m.avatar_url} alt="" className="object-cover" />}<AvatarFallback className="text-xs">{initials(m.name)}</AvatarFallback></Avatar>}
                <div className={cn("min-w-0 flex-1", selected && "cursor-pointer")} onClick={selected ? () => onPick(m) : undefined}>
                  <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium"><span className="break-words">{m.name}</span><MatchBadge m={m} />{m.on_team && <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">Team</Badge>}</p>
                  {stops.length > 0 ? <p className="flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300"><TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />{stops.join(". ")}</p> : <p className="text-xs text-muted-foreground">{facts(m)}</p>}
                </div>
                <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-expanded={more} aria-label={`${more ? "Hide" : "Show"} details for ${m.name}`} onClick={() => setOpen(more ? null : m.caregiver_id)}><ChevronDown className={cn("h-4 w-4 transition-transform", more && "rotate-180")} /></Button>
                {!selected && <Button type="button" size="sm" variant="outline" className="h-8 shrink-0" disabled={busy || (m.clashes === total && !org.allowStaffOverlap)} title={m.clashes === total ? "Already booked at this time" : undefined} onClick={() => onPick(m)}><UserPlus className="mr-1 h-3.5 w-3.5" />{isFree(m) && !m.missing.length ? "Assign" : "Assign anyway"}</Button>}
              </div>
              {more && (
                <div className="mt-2 space-y-1 border-t pt-2 text-xs">
                  {m.met.map((x) => <p key={x} className="flex items-start gap-1.5"><Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-600" /><span><span className="sr-only">Meets: </span>{x}</span></p>)}
                  {m.missing.map((x) => <p key={x} className="flex items-start gap-1.5"><X className="mt-0.5 h-3 w-3 shrink-0 text-destructive" /><span>{x} <span className="text-muted-foreground">not met</span></span></p>)}
                  {!m.met.length && !m.missing.length && <p className="text-muted-foreground">This client has no requirements set.</p>}
                  {stops.length > 0 && <p className="text-muted-foreground">{facts(m)}</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {found.length === 0 && <p className="text-sm text-muted-foreground">Nobody by that name.</p>}
      {!q && found.length > first && <Button type="button" size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${found.length}`}</Button>}
    </div>
  );
}

/** Tick several from a list, with a search box once it is long. */
export function PickMany({ label, items, value, onChange, empty, disabled }: { label: string; items: { id: string; name: string; hint?: string | null }[]; value: string[]; onChange: (ids: string[]) => void; empty: string; disabled?: boolean }) {
  const [q, setQ] = useState("");
  const shown = items.filter((i) => i.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <fieldset className="min-w-0 space-y-1.5" disabled={disabled}>
      <legend className="text-sm font-medium">{label}{value.length > 0 && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{value.length} chosen</span>}</legend>
      {items.length > 8 && <Input aria-label={`Search ${label.toLowerCase()}`} placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />}
      {items.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : (
        <div className="max-h-48 space-y-0.5 overflow-y-auto rounded-md border p-2">
          {shown.map((i) => (
            <label key={i.id} className="flex items-start gap-2 rounded px-1 py-1 text-sm hover:bg-accent/50">
              <Checkbox className="mt-0.5" disabled={disabled} checked={value.includes(i.id)} onCheckedChange={(v) => onChange(v ? [...value, i.id] : value.filter((x) => x !== i.id))} />
              <span className="min-w-0 break-words">{i.name}{i.hint && <span className="block text-xs text-muted-foreground">{i.hint}</span>}</span>
            </label>
          ))}
          {shown.length === 0 && <p className="px-1 text-sm text-muted-foreground">Nothing matches.</p>}
        </div>
      )}
    </fieldset>
  );
}

/** Words picked from suggestions or typed. */
export function Tags({ id, label, value, onChange, suggest, hint, max = 20 }: { id: string; label: string; value: string[]; onChange: (v: string[]) => void; suggest: string[]; hint?: string; max?: number }) {
  const [text, setText] = useState("");
  const left = useMemo(() => suggest.filter((s) => !value.includes(s)), [suggest, value]);
  const add = (raw: string) => {
    const word = raw.trim().slice(0, 60);
    const known = suggest.find((s) => s.toLowerCase() === word.toLowerCase()) ?? word;
    if (known && !value.some((v) => v.toLowerCase() === known.toLowerCase()) && value.length < max) onChange([...value, known]);
    setText("");
  };
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      {value.length > 0 && <div className="my-1.5 flex flex-wrap gap-1.5">{value.map((v) => <span key={v} className="inline-flex items-center gap-1 rounded-full bg-secondary py-0.5 pl-2.5 pr-1 text-sm">{v}<button type="button" aria-label={`Remove ${v}`} className="rounded-full p-0.5 hover:bg-background" onClick={() => onChange(value.filter((x) => x !== v))}><X className="h-3 w-3" /></button></span>)}</div>}
      <div className="flex gap-2">
        <Input id={id} list={`${id}-list`} autoComplete="off" value={text} placeholder="Type or choose" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(text); } }}
          onChange={(e) => (left.includes(e.target.value) ? add(e.target.value) : setText(e.target.value))} onBlur={() => text && add(text)} />
        <datalist id={`${id}-list`}>{left.map((s) => <option key={s} value={s} />)}</datalist>
        <Button type="button" size="icon" variant="outline" aria-label={`Add to ${label.toLowerCase()}`} onClick={() => add(text)}><Plus className="h-4 w-4" /></Button>
      </div>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
