"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, Check, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { formatTime, hoursBetween } from "@/lib/format";
import { parseRpcError, shiftRpc } from "@/lib/shift-rpc";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";
import { cn } from "@/lib/utils";
import { askConfirm } from "@/components/ui/ask";

export type RequestStatus = "pending" | "approved" | "declined" | "withdrawn" | "cancelled";

type Snapshot = { start_time: string; end_time: string; shift_type_id: string | null; support_family: string | null; address: string | null };

export type ShiftRequest = Snapshot & {
  id: string;
  kind: "new" | "edit";
  shift_id: string | null;
  caregiver_id: string;
  client_id: string;
  note: string | null;
  /** Time already worked: approving records it as clocked in and out. */
  past: boolean;
  /** worked: the times were clocked; no_clock: rostered but never clocked in. */
  before: (Snapshot & { worked?: boolean; no_clock?: boolean }) | null;
  funding: { checked?: boolean; over?: boolean; hours_left?: number | null; hours?: number; category?: string };
  status: RequestStatus;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  updated_at: string;
  caregivers: { name: string } | null;
  clients: { first_name: string; last_name: string } | null;
};

export const REQUEST_SELECT =
  "id,kind,shift_id,caregiver_id,client_id,start_time,end_time,shift_type_id,support_family,address,note,before,past,funding,status,decided_at,decision_note,created_at,updated_at," +
  "caregivers(name),clients(first_name,last_name)";

export const STATUS_LABEL: Record<RequestStatus, string> = {
  pending: "Waiting", approved: "Approved", declined: "Declined", withdrawn: "Withdrawn", cancelled: "Closed",
};
export const STATUS_TONE: Record<RequestStatus, string> = {
  pending: "bg-amber-100 text-amber-900 border-amber-300",
  approved: "bg-emerald-100 text-emerald-900 border-emerald-300",
  declined: "bg-red-100 text-red-900 border-red-300",
  withdrawn: "bg-slate-100 text-slate-700 border-slate-300",
  cancelled: "bg-slate-100 text-slate-700 border-slate-300",
};

/** Names for the ids a request refers to: shift types and services (support families). */
export function useRequestLookups() {
  const [types, setTypes] = useState<Record<string, { name: string; colour: string }>>({});
  const [families, setFamilies] = useState<Record<string, string>>({});
  useEffect(() => {
    void Promise.all([
      supabase.from("shift_types").select("id,name,colour"),
      supabase.from("support_families").select("family_key,label"),
    ]).then(([t, f]) => {
      setTypes(Object.fromEntries((t.data ?? []).map((r: any) => [r.id, { name: r.name, colour: r.colour }])));
      setFamilies(Object.fromEntries((f.data ?? []).map((r: any) => [r.family_key, r.label])));
    });
  }, []);
  return { types, families };
}

const dayLabel = (iso: string, tz: string) =>
  new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: tz }).format(new Date(iso));

function hoursText(start: string, end: string) {
  const h = Math.round(hoursBetween(start, end) * 100) / 100;
  return `${h} h`;
}

/**
 * What the staff member asked for. For a change, each field shows the old value struck through
 * next to the new one, and only changed fields are emphasised.
 */
export function RequestDetails({ r, tz, lookups }: { r: ShiftRequest; tz: string; lookups: ReturnType<typeof useRequestLookups> }) {
  const b = r.before;
  const typeName = (id: string | null) => (id ? lookups.types[id]?.name ?? "Unknown type" : "No type");
  const famName = (k: string | null) => (k ? lookups.families[k] ?? k : "Not set");
  const rows: { label: string; was?: string; now: string }[] = [
    { label: "Day", was: b ? dayLabel(b.start_time, tz) : undefined, now: dayLabel(r.start_time, tz) },
    {
      label: r.past ? "Worked" : "Time",
      was: b
        ? `${formatTime(b.start_time, tz)}-${formatTime(b.end_time, tz)} (${hoursText(b.start_time, b.end_time)})${b.worked ? " clocked" : b.no_clock ? " rostered, no clock-in" : ""}`
        : undefined,
      now: `${formatTime(r.start_time, tz)}-${formatTime(r.end_time, tz)} (${hoursText(r.start_time, r.end_time)})`,
    },
    { label: "Type", was: b ? typeName(b.shift_type_id) : undefined, now: typeName(r.shift_type_id) },
    { label: "Service", was: b ? famName(b.support_family) : undefined, now: famName(r.support_family) },
    { label: "Address", was: b ? b.address ?? "Client's address" : undefined, now: r.address ?? "Client's address" },
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
      {rows.map((row) => {
        // a rostered shift with no clock-in counts as changed even at the same times: approving records the hours
        const changed = row.was !== undefined && (row.was !== row.now || (row.label === "Worked" && !!b?.no_clock));
        // for a change, unchanged fields are listed quietly so the eye lands on what moved
        if (b && !changed && row.label !== "Day") return null;
        return (
          <div key={row.label} className="contents">
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="min-w-0">
              {changed && <span className="mr-1 text-muted-foreground line-through">{row.was}</span>}
              {changed && <ArrowRight className="mr-1 inline h-3 w-3 text-muted-foreground" aria-label="changed to" />}
              <span className={cn(changed && "rounded bg-amber-100 px-1 font-semibold text-amber-950")}>{row.now}</span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function FundingBadge({ funding }: { funding: ShiftRequest["funding"] }) {
  if (!funding?.checked) return <span className="text-xs text-muted-foreground">Not checked</span>;
  if (funding.over) {
    return (
      <Badge variant="outline" className="border-red-300 bg-red-50 text-red-800" title={funding.category ? `Plan category: ${funding.category}` : undefined}>
        <AlertTriangle className="mr-1 h-3 w-3" />
        Over funding{funding.hours_left != null ? `: ${Number(funding.hours_left)} h left` : ""}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-emerald-800" title={funding.category ? `Plan category: ${funding.category}` : undefined}>
      Within funding{funding.hours_left != null ? `: ${Number(funding.hours_left)} h left` : ""}
    </Badge>
  );
}

/** Approve and Decline, with a reason box for declining. */
export function DecideButtons({ r, onDone, size = "sm" }: { r: ShiftRequest; onDone?: (shiftId: string | null) => void; size?: "sm" | "default" }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const who = r.caregivers?.name ?? "the staff member";

  async function decide(approve: boolean) {
    if (approve && r.funding?.over && !await askConfirm(`This shift goes over ${r.clients?.first_name ?? "the client"}'s remaining funding. Approve it anyway?`)) return;
    setBusy(true);
    try {
      const id = await shiftRpc.decideRequest(r.id, approve, approve ? null : reason);
      toast({
        title: approve ? (r.past ? "Hours recorded as worked" : r.kind === "new" ? "Shift added to the schedule" : "Shift updated") : "Request declined",
        description: `${who} has been told.`,
      });
      setDeclining(false);
      setReason("");
      onDone?.(id);
    } catch (e) {
      toast({ title: "Could not do that", description: parseRpcError(e).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        <Button size={size} disabled={busy} onClick={() => void decide(true)} aria-label={`Approve request from ${who}`}>
          <Check className="mr-1 h-4 w-4" />Approve
        </Button>
        <Button size={size} variant="outline" disabled={busy} onClick={() => setDeclining(true)} aria-label={`Decline request from ${who}`}>
          <X className="mr-1 h-4 w-4" />Decline
        </Button>
      </div>
      <Dialog open={declining} onOpenChange={(o) => !busy && setDeclining(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Decline this request?</DialogTitle>
            <DialogDescription>
              {r.past ? "No hours are recorded." : r.kind === "new" ? "No shift is created." : "The shift stays as it is."} {who} gets a message with your reason.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="decline-reason">Reason (optional)</Label>
            <Textarea id="decline-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: this time is already covered" />
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setDeclining(false)}>Keep it</Button>
            <Button variant="destructive" disabled={busy} onClick={() => void decide(false)}>Decline request</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Shown at the top of the shift drawer when the assigned worker has asked to change the shift. */
export function PendingRequestBanner({ shiftId, tz, onDecided }: { shiftId: string; tz: string; onDecided?: () => void }) {
  const [req, setReq] = useState<ShiftRequest | null>(null);
  const lookups = useRequestLookups();
  const load = useCallback(async () => {
    const { data } = await supabase.from("shift_requests").select(REQUEST_SELECT)
      .eq("shift_id", shiftId).eq("status", "pending").eq("kind", "edit").maybeSingle();
    setReq((data as unknown as ShiftRequest) ?? null);
  }, [shiftId]);
  useEffect(() => {
    void load();
    return subscribeToTable("shift_requests", () => void load(), { filter: `shift_id=eq.${shiftId}` });
  }, [load, shiftId]);
  if (!req) return null;
  return (
    <div role="region" aria-label="Change request" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950">
      <p className="text-sm font-semibold">
        {req.caregivers?.name ?? "The staff member"} {req.past ? "sent the hours they worked on this shift" : "asked to change this shift"}
      </p>
      <RequestDetails r={req} tz={tz} lookups={lookups} />
      {req.note && <p className="text-sm"><span className="text-muted-foreground">Their note:</span> {req.note}</p>}
      {req.funding?.checked && <FundingBadge funding={req.funding} />}
      <DecideButtons r={req} onDone={() => { void load(); onDecided?.(); }} />
      <p className="text-xs text-amber-900/80">Editing the shift yourself also closes the request, and they are told.</p>
    </div>
  );
}
