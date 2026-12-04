"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle, CalendarDays, ChevronLeft, ChevronRight, Clock, HeartPulse, Loader2, LogOut, Maximize2, MessageSquareText, Minimize2,
  Moon, Send, Smile, Sun, UserCheck, UserX, Users,
} from "lucide-react";
import { RichText } from "@/components/rich-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { formatTime, isoToZonedInput } from "@/lib/format";
import { parseRpcError } from "@/lib/shift-rpc";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { addDays, dayLabel, mondayOf, weekDays } from "@/lib/week";
import { askConfirm } from "@/components/ui/ask";

/* A shared screen at a house or facility. Read-only roster for its sites, plus signed notes. */

type KShift = {
  id: string; start: string; end: string; status: string; site_id: string; sleepover: boolean;
  type: string | null; colour: string | null; instructions: string | null; needed: number; notes: number;
  clients: { id: string; name: string }[];
  staff: { name: string; in: string | null; out: string | null }[];
};
type Board = { display: string; sites: { id: string; name: string; address: string | null }[]; shifts: KShift[] };
type KNote = { at: string; kind: string; author: string; text: string };

const KINDS = [
  { id: "progress", label: "Progress", icon: Smile },
  { id: "handover", label: "Handover", icon: Users },
  { id: "enquiry", label: "Enquiry", icon: MessageSquareText },
  { id: "feedback", label: "Feedback", icon: Sun },
  { id: "incident", label: "Incident", icon: AlertTriangle },
  { id: "injury", label: "Injury", icon: HeartPulse },
] as const;
const KIND_LABEL: Record<string, string> = Object.fromEntries(KINDS.map((k) => [k.id, k.label]));
const IDLE_MS = 3 * 60_000;

export default function KioskPage() {
  const { user, role, loading, logout } = useAuth();
  const { org } = useOrganisation();
  const router = useRouter();
  const tz = org.timezone;
  const [now, setNow] = useState(() => Date.now());
  const today = isoToZonedInput(new Date(now), tz).slice(0, 10);
  const [view, setView] = useState<"day" | "week">("day");
  const [anchor, setAnchor] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const lastTouch = useRef(Date.now());
  const day = anchor ?? today;
  const days = view === "day" ? [day] : weekDays(mondayOf(day));

  useEffect(() => {
    if (!loading && !user) router.push("/");
  }, [loading, user, router]);

  // clock, and back to today after a few quiet minutes so the screen never sits on an old day
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      if (Date.now() - lastTouch.current > IDLE_MS && !openId) { setAnchor(null); setView("day"); }
    }, 15_000);
    const touch = () => { lastTouch.current = Date.now(); };
    window.addEventListener("pointerdown", touch);
    window.addEventListener("keydown", touch);
    return () => { clearInterval(t); window.removeEventListener("pointerdown", touch); window.removeEventListener("keydown", touch); };
  }, [openId]);

  const from = days[0];
  const to = days[days.length - 1];
  const load = useCallback(async () => {
    const { data, error: e } = await supabase.rpc("kiosk_board", { p_from: from, p_to: to });
    if (e) { setError(parseRpcError(e).message); return; }
    setError(null);
    setBoard(data as Board);
  }, [from, to]);

  useEffect(() => {
    if (role !== "kiosk") return;
    void load();
    const t = setInterval(() => void load(), 60_000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, [role, load]);

  useEffect(() => {
    const onFs = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  if (loading || !user) return null;
  if (role !== "kiosk") {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="max-w-md space-y-3 text-center">
          <h1 className="text-xl font-semibold">This page is for site display accounts</h1>
          <p className="text-sm text-muted-foreground">Add one from Team, choosing &quot;Site display&quot;, then sign in with it on the house tablet.</p>
          <Button variant="outline" onClick={() => router.push("/dashboard")}>Back to the dashboard</Button>
        </div>
      </div>
    );
  }

  const shifts = board?.shifts ?? [];
  const siteName = new Map((board?.sites ?? []).map((s) => [s.id, s.name]));
  const multiSite = (board?.sites.length ?? 0) > 1;
  const clock = new Intl.DateTimeFormat("en-AU", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(now);
  const dateLine = new Intl.DateTimeFormat("en-AU", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(now);
  const open = shifts.find((s) => s.id === openId) ?? null;

  const step = (n: number) => setAnchor(addDays(day, view === "day" ? n : n * 7));

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100 text-slate-900 dark:from-slate-950 dark:to-slate-900 dark:text-slate-50">
      {/* header */}
      <header className="sticky top-0 z-20 border-b bg-white/85 backdrop-blur dark:bg-slate-950/80">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-5 py-3">
          <div className="flex min-w-0 items-center gap-3">
            {org.logoUrl ? <img src={org.logoUrl} alt="" className="h-10 w-10 rounded-xl object-contain" /> : <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-lg font-bold text-primary-foreground">{org.name.slice(0, 1)}</div>}
            <div className="min-w-0">
              <p className="truncate text-lg font-semibold leading-tight">{board?.sites.map((s) => s.name).join(" · ") || org.name}</p>
              <p className="truncate text-xs text-muted-foreground">{org.name} site display</p>
            </div>
          </div>
          <div className="ml-auto flex items-center gap-4">
            <div className="text-right">
              <p className="text-3xl font-semibold tabular-nums leading-none">{clock}</p>
              <p className="text-xs text-muted-foreground">{dateLine}</p>
            </div>
            <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={full ? "Leave full screen" : "Full screen"}
              onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})}>
              {full ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
            </Button>
            <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Sign out"
              onClick={async () => await askConfirm("Sign this display out?") && void logout()}><LogOut className="h-5 w-5" /></Button>
          </div>
        </div>
        {/* navigation */}
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-2 px-5 pb-3">
          <div className="flex items-center rounded-2xl border bg-white p-1 shadow-sm dark:bg-slate-900">
            <Button variant="ghost" className="h-11 w-11 p-0" aria-label="Back" onClick={() => step(-1)}><ChevronLeft className="h-5 w-5" /></Button>
            <Button variant={day === today ? "secondary" : "ghost"} className="h-11 px-4 text-base" onClick={() => setAnchor(null)}>Today</Button>
            <Button variant="ghost" className="h-11 w-11 p-0" aria-label="Forward" onClick={() => step(1)}><ChevronRight className="h-5 w-5" /></Button>
          </div>
          <label className="flex items-center gap-2 rounded-2xl border bg-white px-3 shadow-sm dark:bg-slate-900">
            <CalendarDays className="h-5 w-5 text-primary" />
            <span className="sr-only">Go to a date</span>
            <input type="date" value={day} onChange={(e) => e.target.value && setAnchor(e.target.value)} className="h-12 bg-transparent text-base outline-none" />
          </label>
          <div role="radiogroup" aria-label="Show" className="ml-auto flex rounded-2xl border bg-white p-1 shadow-sm dark:bg-slate-900">
            {(["day", "week"] as const).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}
                className={cn("h-11 rounded-xl px-5 text-base font-medium", view === v ? "bg-primary text-primary-foreground shadow" : "text-muted-foreground")}>
                {v === "day" ? "Day" : "Week"}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-5 py-5">
        {error ? (
          <p className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-rose-900">{error}</p>
        ) : !board ? (
          <p className="flex items-center gap-2 p-10 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" />Loading the roster...</p>
        ) : board.sites.length === 0 ? (
          <p className="rounded-2xl border bg-white p-8 text-center text-muted-foreground">This display isn&apos;t linked to a site yet. Ask the office to choose its sites in Team.</p>
        ) : view === "day" ? (
          <DayBoard day={day} today={today} now={now} tz={tz} shifts={shifts} siteName={multiSite ? siteName : null} onOpen={setOpenId} />
        ) : (
          <WeekBoard days={days} today={today} tz={tz} shifts={shifts} onOpen={setOpenId} />
        )}
      </main>

      <ShiftSheet shift={open} tz={tz} now={now} siteName={open ? siteName.get(open.site_id) ?? "" : ""} onClose={() => setOpenId(null)} onNoted={() => void load()} />
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ */

const startMs = (s: KShift) => Date.parse(s.start);
const endMs = (s: KShift) => Date.parse(s.end);

function DayBoard({ day, today, now, tz, shifts, siteName, onOpen }: {
  day: string; today: string; now: number; tz: string; shifts: KShift[]; siteName: Map<string, string> | null; onOpen: (id: string) => void;
}) {
  // shifts on this day, including overnight ones that started the day before
  const mine = shifts.filter((s) => {
    const sd = isoToZonedInput(s.start, tz).slice(0, 10);
    const e = isoToZonedInput(s.end, tz);
    return sd === day || (sd < day && (e.slice(0, 10) > day || (e.slice(0, 10) === day && e.slice(11, 16) !== "00:00")));
  });
  const isToday = day === today;
  const onNow = isToday ? mine.filter((s) => startMs(s) <= now && endMs(s) > now) : [];
  const later = mine.filter((s) => !onNow.includes(s) && (!isToday || startMs(s) > now));
  const earlier = isToday ? mine.filter((s) => endMs(s) <= now) : [];
  const l = dayLabel(day);

  if (mine.length === 0) {
    return <p className="rounded-3xl border bg-white p-12 text-center text-lg text-muted-foreground dark:bg-slate-900">No shifts on {l.weekday} {l.day} {l.month}.</p>;
  }
  return (
    <div className="space-y-7">
      {onNow.length > 0 && (
        <section>
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
            <span className="relative flex h-2.5 w-2.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" /><span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" /></span>
            On now
          </h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {onNow.map((s) => <BigCard key={s.id} s={s} tz={tz} now={now} site={siteName?.get(s.site_id)} onOpen={onOpen} />)}
          </div>
        </section>
      )}
      {later.length > 0 && (
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted-foreground">{isToday ? "Coming up" : `${l.weekday} ${l.day} ${l.month}`}</h2>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {later.map((s) => <RowCard key={s.id} s={s} tz={tz} site={siteName?.get(s.site_id)} onOpen={onOpen} />)}
          </div>
        </section>
      )}
      {earlier.length > 0 && (
        <details className="group">
          <summary className="mb-3 cursor-pointer text-sm font-semibold uppercase tracking-wider text-muted-foreground">Earlier today ({earlier.length})</summary>
          <div className="grid gap-3 opacity-75 md:grid-cols-2 xl:grid-cols-3">
            {earlier.map((s) => <RowCard key={s.id} s={s} tz={tz} site={siteName?.get(s.site_id)} onOpen={onOpen} />)}
          </div>
        </details>
      )}
    </div>
  );
}

function StaffLine({ s, tz }: { s: KShift; tz: string }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {s.staff.map((w) => (
        <span key={w.name} className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-sm font-medium",
          w.in && !w.out ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100" : "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100")}>
          {w.in && !w.out ? <UserCheck className="h-3.5 w-3.5" /> : null}{w.name}
          {w.in && !w.out && <span className="text-xs font-normal opacity-75">in {formatTime(w.in, tz)}</span>}
        </span>
      ))}
      {s.needed > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-1 text-sm font-medium text-rose-800 dark:bg-rose-950 dark:text-rose-100"><UserX className="h-3.5 w-3.5" />{s.needed} unassigned</span>}
    </div>
  );
}

function BigCard({ s, tz, now, site, onOpen }: { s: KShift; tz: string; now: number; site?: string; onOpen: (id: string) => void }) {
  const pct = Math.min(100, Math.max(0, ((now - startMs(s)) / (endMs(s) - startMs(s))) * 100));
  return (
    <button type="button" onClick={() => onOpen(s.id)}
      className="relative overflow-hidden rounded-3xl border bg-white p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:bg-slate-900">
      <span aria-hidden className="absolute inset-y-0 left-0 w-1.5" style={{ background: s.colour ?? "hsl(var(--primary))" }} />
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-2xl font-semibold tabular-nums">{formatTime(s.start, tz)} - {formatTime(s.end, tz)}</p>
        {s.sleepover && <Moon className="h-5 w-5 text-indigo-500" aria-label="Sleepover" />}
      </div>
      <p className="mt-0.5 text-sm text-muted-foreground">{[s.type, site].filter(Boolean).join(" · ")}</p>
      <p className="mt-3 text-xl font-semibold">{s.clients.map((c) => c.name).join(", ")}</p>
      <div className="mt-3"><StaffLine s={s} tz={tz} /></div>
      <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" aria-label={`${Math.round(pct)}% through`}>
        <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
      </div>
      {s.notes > 0 && <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground"><MessageSquareText className="h-3.5 w-3.5" />{s.notes} note{s.notes === 1 ? "" : "s"}</p>}
    </button>
  );
}

function RowCard({ s, tz, site, onOpen }: { s: KShift; tz: string; site?: string; onOpen: (id: string) => void }) {
  return (
    <button type="button" onClick={() => onOpen(s.id)}
      className="flex w-full items-start gap-4 rounded-2xl border bg-white p-4 text-left shadow-sm transition hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:bg-slate-900">
      <div className="w-20 shrink-0">
        <p className="text-lg font-semibold tabular-nums leading-tight">{formatTime(s.start, tz)}</p>
        <p className="text-sm text-muted-foreground tabular-nums">to {formatTime(s.end, tz)}</p>
      </div>
      <div className="min-w-0 flex-1 border-l-4 pl-3" style={{ borderColor: s.colour ?? "hsl(var(--primary))" }}>
        <p className="truncate text-base font-semibold">{s.clients.map((c) => c.name).join(", ")}</p>
        <p className="mb-2 flex items-center gap-1 truncate text-xs text-muted-foreground">{s.sleepover && <Moon className="h-3 w-3" />}{[s.type, site].filter(Boolean).join(" · ")}</p>
        <StaffLine s={s} tz={tz} />
      </div>
    </button>
  );
}

function WeekBoard({ days, today, tz, shifts, onOpen }: { days: string[]; today: string; tz: string; shifts: KShift[]; onOpen: (id: string) => void }) {
  const byDay = useMemo(() => {
    const m = new Map<string, KShift[]>();
    for (const s of shifts) { const d = isoToZonedInput(s.start, tz).slice(0, 10); m.set(d, [...(m.get(d) ?? []), s]); }
    return m;
  }, [shifts, tz]);
  return (
    <div className="grid gap-3 md:grid-cols-7">
      {days.map((d) => {
        const l = dayLabel(d);
        const list = byDay.get(d) ?? [];
        return (
          <section key={d} className={cn("min-h-40 rounded-2xl border bg-white p-2 dark:bg-slate-900", d === today && "ring-2 ring-primary")}>
            <p className="px-1 pb-2 text-sm font-semibold">{l.weekday} <span className="text-muted-foreground">{l.day} {l.month}</span></p>
            <div className="space-y-1.5">
              {list.map((s) => (
                <button key={s.id} type="button" onClick={() => onOpen(s.id)}
                  className="block w-full rounded-xl border-l-4 bg-slate-50 p-2 text-left text-sm hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700" style={{ borderColor: s.colour ?? "hsl(var(--primary))" }}>
                  <p className="font-semibold tabular-nums">{formatTime(s.start, tz)}-{formatTime(s.end, tz)}</p>
                  <p className="truncate">{s.clients.map((c) => c.name).join(", ")}</p>
                  <p className={cn("truncate text-xs", s.staff.length ? "text-muted-foreground" : "text-rose-600")}>{s.staff.map((w) => w.name).join(", ") || "Unassigned"}</p>
                </button>
              ))}
              {list.length === 0 && <p className="px-1 text-xs text-muted-foreground">Nothing on</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ */

function ShiftSheet({ shift, tz, now, siteName, onClose, onNoted }: {
  shift: KShift | null; tz: string; now: number; siteName: string; onClose: () => void; onNoted: () => void;
}) {
  const { toast } = useToast();
  const [notes, setNotes] = useState<KNote[] | null>(null);
  const [kind, setKind] = useState<string>("progress");
  const [author, setAuthor] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const id = shift?.id ?? null;

  const loadNotes = useCallback(async () => {
    if (!id) return;
    const { data, error } = await supabase.rpc("kiosk_notes", { p_shift: id });
    setNotes(error ? [] : (data as KNote[]));
  }, [id]);
  // a shared device: every time a shift is opened the form starts empty, so notes are never signed by the last person
  useEffect(() => { setNotes(null); setKind("progress"); setAuthor(""); setText(""); void loadNotes(); }, [loadNotes]);

  async function save() {
    if (!id) return;
    setBusy(true);
    try {
      const { error } = await supabase.rpc("kiosk_add_note", { p_shift: id, p_kind: kind, p_author: author, p_text: text });
      if (error) throw error;
      toast({ title: kind === "incident" || kind === "injury" ? "Saved. The office has been alerted." : "Note saved", description: "Thanks, " + author.trim().split(" ")[0] + "." });
      setText(""); setAuthor("");
      await loadNotes();
      onNoted();
    } catch (e) {
      toast({ title: "Could not save the note", description: parseRpcError(e).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const live = shift && startMs(shift) <= now && endMs(shift) > now;
  const serious = kind === "incident" || kind === "injury";
  return (
    <Sheet open={!!shift} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        {shift && (
          <div className="space-y-5">
            <SheetHeader className="space-y-1 text-left">
              <div className="flex items-center gap-2">
                {shift.type && <span className="rounded-full px-2.5 py-0.5 text-xs font-semibold text-white" style={{ background: shift.colour ?? "hsl(var(--primary))" }}>{shift.type}</span>}
                {live && <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">On now</span>}
                {shift.sleepover && <span className="flex items-center gap-1 rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-semibold text-indigo-800"><Moon className="h-3 w-3" />Sleepover</span>}
              </div>
              <SheetTitle className="text-2xl">{formatTime(shift.start, tz)} - {formatTime(shift.end, tz)}</SheetTitle>
              <SheetDescription className="flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" />
                {new Intl.DateTimeFormat("en-AU", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(new Date(shift.start))}{siteName ? ` · ${siteName}` : ""}
              </SheetDescription>
            </SheetHeader>

            <section className="grid gap-3 rounded-2xl border p-4 sm:grid-cols-2">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Clients</p>
                <p className="mt-1 text-lg font-semibold">{shift.clients.map((c) => c.name).join(", ")}</p>
              </div>
              <div>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Staff</p>
                <StaffLine s={shift} tz={tz} />
              </div>
            </section>

            {shift.instructions?.trim() && (
              <section className="rounded-2xl border bg-amber-50/50 p-4 dark:bg-amber-950/20">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Instructions</p>
                <RichText text={shift.instructions} />
              </section>
            )}

            <section className="space-y-3 rounded-2xl border p-4">
              <p className="text-sm font-semibold">Add a note</p>
              <div role="radiogroup" aria-label="Kind of note" className="grid grid-cols-3 gap-2">
                {KINDS.map((k) => {
                  const Icon = k.icon;
                  const on = kind === k.id;
                  const bad = k.id === "incident" || k.id === "injury";
                  return (
                    <button key={k.id} type="button" role="radio" aria-checked={on} onClick={() => setKind(k.id)}
                      className={cn("flex h-14 flex-col items-center justify-center gap-0.5 rounded-xl border text-sm font-medium transition",
                        on ? (bad ? "border-rose-500 bg-rose-50 text-rose-800 ring-1 ring-rose-500" : "border-primary bg-primary/10 text-primary ring-1 ring-primary") : "hover:bg-muted")}>
                      <Icon className="h-4 w-4" />{k.label}
                    </button>
                  );
                })}
              </div>
              {serious && <p className="flex gap-2 rounded-lg bg-rose-50 p-2.5 text-sm text-rose-900"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />The office is alerted as soon as you save. If anyone is in danger, call 000 first.</p>}
              <div>
                <Label htmlFor="k-author">Your name</Label>
                <Input id="k-author" className="mt-1 h-12 text-base" value={author} onChange={(e) => setAuthor(e.target.value)} maxLength={60} autoComplete="off" placeholder="So the office knows who wrote it" />
              </div>
              <div>
                <Label htmlFor="k-text">Note</Label>
                <Textarea id="k-text" className="mt-1 min-h-28 text-base" value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} />
              </div>
              <Button className={cn("h-12 w-full text-base", serious && "bg-rose-600 hover:bg-rose-700")} disabled={busy || author.trim().length < 2 || text.trim().length < 2} onClick={() => void save()}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}Save {KIND_LABEL[kind].toLowerCase()} note
              </Button>
            </section>

            <section>
              <p className="mb-2 text-sm font-semibold">Notes from this display</p>
              {notes === null ? <p className="text-sm text-muted-foreground">Loading...</p> : notes.length === 0 ? <p className="text-sm text-muted-foreground">None yet.</p> : (
                <ol className="relative space-y-3 border-l pl-4">
                  {notes.map((n, i) => (
                    <li key={i}>
                      <span className={cn("absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full", n.kind === "incident" || n.kind === "injury" ? "bg-rose-500" : "bg-primary")} />
                      <p className="text-sm font-medium">{KIND_LABEL[n.kind] ?? "Note"} by {n.author}</p>
                      <p className="text-xs text-muted-foreground">{new Intl.DateTimeFormat("en-AU", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(n.at))}</p>
                      <p className="mt-1 whitespace-pre-line text-sm">{n.text}</p>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
