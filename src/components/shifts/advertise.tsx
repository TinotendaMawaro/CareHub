"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Megaphone, MessageSquareQuote, Search, Sparkles, UserPlus, Users, X } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useCaregivers } from "@/hooks/use-caregivers";
import { useOrganisation } from "@/hooks/use-organisation";
import { useStaffTeams } from "@/hooks/use-staff-teams";
import { useToast } from "@/hooks/use-toast";
import { initials } from "@/lib/avatar";
import { formatTime } from "@/lib/format";
import { findWorkerSuggestions, type WorkerSuggestion } from "@/lib/shiftApi";
import { parseRpcError, shiftRpc } from "@/lib/shift-rpc";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";
import { cn } from "@/lib/utils";

const LIMIT = 480;

type AdvertShift = {
  id: string; start_time: string; end_time: string;
  sites?: { name: string } | null;
  shift_clients?: { clients?: { first_name: string } | null }[];
};

function defaultMessage(s: AdvertShift, tz: string, typeName?: string) {
  const day = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: tz }).format(new Date(s.start_time));
  const who = (s.shift_clients ?? []).map((c) => c.clients?.first_name).filter(Boolean).join(" and ");
  return [
    `Shift available: ${day}, ${formatTime(s.start_time, tz)}-${formatTime(s.end_time, tz)}`,
    who ? ` with ${who}` : "",
    s.sites?.name ? ` at ${s.sites.name}` : "",
    typeName ? ` (${typeName})` : "",
    ". Can you take it? Reply in the CareHub app.",
  ].join("");
}

/**
 * Send a shift that needs staff to chosen people and whole teams. Suggestions come first: people
 * who know the client and are free then. Replies come back to the sender in the app (and by email).
 */
export function AdvertiseDialog({ open, onOpenChange, shift, tz, typeName, onSent }: {
  open: boolean; onOpenChange: (o: boolean) => void; shift: AdvertShift & { shift_workers?: { caregiver_id: string }[] };
  tz: string; typeName?: string; onSent?: () => void;
}) {
  const { caregivers } = useCaregivers();
  const { teams, missing } = useStaffTeams();
  const { toast } = useToast();
  const [term, setTerm] = useState("");
  const [staff, setStaff] = useState<string[]>([]);
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [suggested, setSuggested] = useState<WorkerSuggestion[]>([]);

  useEffect(() => {
    if (!open) return;
    setTerm(""); setStaff([]); setTeamIds([]);
    setMessage(defaultMessage(shift, tz, typeName));
    let live = true;
    findWorkerSuggestions({ id: shift.id }, [], 6).then((s) => { if (live) setSuggested(s); }).catch(() => {});
    return () => { live = false; };
    // only when the dialog opens (or for another shift): live reloads of the shift must not wipe your picks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shift.id]);

  const onShift = useMemo(() => new Set((shift.shift_workers ?? []).map((w) => w.caregiver_id)), [shift.shift_workers]);
  const active = caregivers.filter((c) => c.contractStatus === "Active" && !onShift.has(c.id));
  const t = term.trim().toLowerCase();
  const match = (name: string) => !t || name.toLowerCase().includes(t);
  const recipients = useMemo(() => {
    const ids = new Set(staff);
    for (const tm of teams) if (teamIds.includes(tm.id)) tm.members.forEach((m) => ids.add(m));
    return [...ids].filter((id) => !onShift.has(id) && active.some((c) => c.id === id));
  }, [staff, teamIds, teams, onShift, active]);
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const nameOf = (id: string) => caregivers.find((c) => c.id === id)?.name ?? "Staff";

  async function send() {
    setBusy(true);
    try {
      const r = await shiftRpc.advertise(shift.id, staff, teamIds, message.trim());
      toast({
        title: `Sent to ${r.sent} ${r.sent === 1 ? "person" : "people"}`,
        description: r.busy ? `${r.busy} skipped because they are already working then.` : "You'll be told as soon as someone replies.",
      });
      onSent?.();
      onOpenChange(false);
    } catch (e) {
      const { message: m } = parseRpcError(e);
      toast({ title: "Could not send", description: m, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const left = LIMIT - message.length;
  const chosenCount = staff.length + teamIds.length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl gap-3">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Megaphone className="h-5 w-5 text-primary" />Advertise this shift</DialogTitle>
          <DialogDescription>Choose people or whole teams. They get it in the app (and by email if you have turned that on) and can reply yes or no.</DialogDescription>
        </DialogHeader>

        {chosenCount > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {teamIds.map((id) => {
              const tm = teams.find((x) => x.id === id);
              return (
                <span key={id} className="inline-flex items-center gap-1 rounded-full border py-0.5 pl-2 pr-1 text-xs font-medium" style={{ borderColor: tm?.colour }}>
                  <Users className="h-3 w-3" style={{ color: tm?.colour }} />{tm?.name} ({tm?.members.length ?? 0})
                  <button type="button" aria-label={`Remove ${tm?.name}`} onClick={() => toggle(teamIds, setTeamIds, id)} className="rounded-full p-0.5 hover:bg-muted"><X className="h-3 w-3" /></button>
                </span>
              );
            })}
            {staff.map((id) => (
              <span key={id} className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 py-0.5 pl-2 pr-1 text-xs font-medium">
                {nameOf(id)}
                <button type="button" aria-label={`Remove ${nameOf(id)}`} onClick={() => toggle(staff, setStaff, id)} className="rounded-full p-0.5 hover:bg-muted"><X className="h-3 w-3" /></button>
              </span>
            ))}
          </div>
        )}

        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search staff or teams" aria-label="Search staff or teams" value={term} onChange={(e) => setTerm(e.target.value)} autoFocus />
        </div>

        <div className="max-h-64 overflow-y-auto rounded-lg border">
          {!t && suggested.length > 0 && (
            <Group title="Suggested" icon={<Sparkles className="h-3 w-3" />} hint="Free then, ranked by who knows the client">
              {suggested.filter((s) => !onShift.has(s.caregiverId)).map((s) => (
                <Row key={s.caregiverId} on={staff.includes(s.caregiverId)} onClick={() => toggle(staff, setStaff, s.caregiverId)}
                  avatar={s.avatarUrl} name={s.name} sub={s.reasons.slice(0, 2).join(" · ")} />
              ))}
            </Group>
          )}
          {!missing && teams.some((tm) => match(tm.name)) && (
            <Group title="Teams" icon={<Users className="h-3 w-3" />}>
              {teams.filter((tm) => match(tm.name)).map((tm) => (
                <Row key={tm.id} on={teamIds.includes(tm.id)} onClick={() => toggle(teamIds, setTeamIds, tm.id)} colour={tm.colour}
                  name={tm.name} sub={`${tm.members.length} staff`} />
              ))}
            </Group>
          )}
          <Group title="Staff">
            {active.filter((c) => match(c.name)).slice(0, 60).map((c) => (
              <Row key={c.id} on={staff.includes(c.id)} onClick={() => toggle(staff, setStaff, c.id)} avatar={c.profilePictureUrl} name={c.name} />
            ))}
            {active.filter((c) => match(c.name)).length === 0 && <p className="px-3 py-2 text-sm text-muted-foreground">No one matches.</p>}
          </Group>
        </div>

        <div className="space-y-1">
          <Textarea value={message} maxLength={LIMIT} rows={3} aria-label="Message" onChange={(e) => setMessage(e.target.value)} />
          <p className={cn("text-right text-xs", left < 40 ? "text-amber-700" : "text-muted-foreground")}>{left} characters left</p>
        </div>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <p className="text-sm text-muted-foreground">
            {recipients.length ? <>Goes to <b className="text-foreground">{recipients.length}</b> {recipients.length === 1 ? "person" : "people"}. Anyone busy then is skipped.</> : "Pick at least one person or team."}
          </p>
          <Button disabled={busy || recipients.length === 0 || !message.trim()} onClick={() => void send()}>
            <Megaphone className="mr-1.5 h-4 w-4" />{busy ? "Sending..." : "Send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Group({ title, icon, hint, children }: { title: string; icon?: React.ReactNode; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="sticky top-0 z-[1] flex items-center gap-1 border-b bg-muted/80 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur">
        {icon}{title}{hint && <span className="ml-1 font-normal normal-case tracking-normal">· {hint}</span>}
      </p>
      {children}
    </div>
  );
}

function Row({ on, onClick, name, sub, avatar, colour }: { on: boolean; onClick: () => void; name: string; sub?: string; avatar?: string | null; colour?: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={cn("flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors hover:bg-muted/60", on && "bg-primary/5")}>
      <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded border", on && "border-primary bg-primary text-primary-foreground")}>
        {on && <Check className="h-3 w-3" />}
      </span>
      {colour ? (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full" style={{ background: `${colour}22`, color: colour }}><Users className="h-3.5 w-3.5" /></span>
      ) : (
        <Avatar className="h-7 w-7 shrink-0">
          {avatar && <AvatarImage src={avatar} alt="" className="object-cover" />}
          <AvatarFallback className="text-[10px]">{initials(name)}</AvatarFallback>
        </Avatar>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{name}</span>
        {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
      </span>
    </button>
  );
}

/* ---------------------------------------------------------------------------------------------- */

type Offer = {
  id: string; caregiver_id: string; state: string; reply: string | null; offered_at: string; responded_at: string | null;
  caregivers: { name: string } | null; staff_teams: { name: string } | null;
};
const STATE: Record<string, { label: string; cls: string }> = {
  interested: { label: "Can do it", cls: "border-emerald-300 bg-emerald-50 text-emerald-800" },
  offered: { label: "No reply yet", cls: "border-slate-200 text-muted-foreground" },
  declined: { label: "Can't", cls: "border-rose-200 text-rose-700" },
  accepted: { label: "On the shift", cls: "border-primary/40 bg-primary/10 text-primary" },
  filled: { label: "Filled by someone else", cls: "border-slate-200 text-muted-foreground" },
  withdrawn: { label: "Withdrawn", cls: "border-slate-200 text-muted-foreground" },
};
const ORDER = ["interested", "accepted", "offered", "declined", "filled", "withdrawn"];

/** Who a shift was advertised to and how they replied. "Put on shift" for anyone who said yes. */
export function AdvertsPanel({ shiftId, editable, needsStaff, onAssign }: {
  shiftId: string; editable: boolean; needsStaff: boolean; onAssign: (caregiverId: string, name: string) => Promise<void>;
}) {
  const { org } = useOrganisation();
  const { toast } = useToast();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("shift_offers")
      .select("id,caregiver_id,state,reply,offered_at,responded_at,caregivers(name),staff_teams:via_team(name)")
      .eq("shift_id", shiftId).not("caregiver_id", "is", null).order("offered_at", { ascending: false });
    if (!error) setOffers((data ?? []) as unknown as Offer[]);
  }, [shiftId]);

  useEffect(() => {
    void load();
    return subscribeToTable("shift_offers", () => void load(), { filter: `shift_id=eq.${shiftId}` });
  }, [load, shiftId]);

  if (offers.length === 0) return null;
  const sorted = [...offers].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const live = offers.filter((o) => ["offered", "interested", "declined"].includes(o.state));
  const yes = offers.filter((o) => o.state === "interested").length;

  return (
    <div className="space-y-2 rounded-xl border bg-gradient-to-b from-primary/[0.04] to-transparent p-3">
      <div className="flex items-center gap-2">
        <Megaphone className="h-4 w-4 text-primary" />
        <p className="text-sm font-semibold">Advertised to {offers.length}</p>
        {yes > 0 && <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">{yes} can do it</Badge>}
        {editable && live.length > 0 && (
          <Button size="sm" variant="ghost" className="ml-auto h-7 text-xs" disabled={busy}
            onClick={async () => {
              setBusy(true);
              try { const n = await shiftRpc.withdrawAdvert(shiftId); toast({ title: `Advert withdrawn from ${n}` }); await load(); }
              catch (e) { toast({ title: "Could not withdraw", description: parseRpcError(e).message, variant: "destructive" }); }
              finally { setBusy(false); }
            }}>Withdraw</Button>
        )}
      </div>
      <ul className="divide-y rounded-lg border bg-card">
        {sorted.map((o) => {
          const st = STATE[o.state] ?? STATE.offered;
          return (
            <li key={o.id} className="flex flex-wrap items-center gap-2 px-2.5 py-2 text-sm">
              <span className="font-medium">{o.caregivers?.name ?? "Staff"}</span>
              {o.staff_teams?.name && <span className="text-xs text-muted-foreground">via {o.staff_teams.name}</span>}
              <Badge variant="outline" className={cn("h-5 px-1.5 text-[10px]", st.cls)}>{st.label}</Badge>
              {o.responded_at && <span className="text-xs text-muted-foreground">{formatTime(o.responded_at, org.timezone)}</span>}
              {editable && needsStaff && o.state === "interested" && (
                <Button size="sm" className="ml-auto h-7" disabled={busy}
                  onClick={async () => { setBusy(true); try { await onAssign(o.caregiver_id, o.caregivers?.name ?? "Staff"); await load(); } finally { setBusy(false); } }}>
                  <UserPlus className="mr-1 h-3.5 w-3.5" />Put on shift
                </Button>
              )}
              {o.reply && (
                <p className="flex w-full items-start gap-1.5 text-xs text-muted-foreground">
                  <MessageSquareQuote className="mt-0.5 h-3.5 w-3.5 shrink-0" />&ldquo;{o.reply}&rdquo;
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
