"use client";

import { useEffect, useState } from "react";
import { CalendarX2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { CLIENT_STATUSES, statusDates, statusMeta } from "@/lib/client-lifecycle";
import { clientRpc } from "@/lib/client-rpc";
import type { Client } from "@/lib/types";
import { cn } from "@/lib/utils";

const STAGES = [["lead", "Before services"], ["current", "Receiving services"], ["paused", "Paused"], ["ended", "Ended"]] as const;

/** Moves one or more clients to another status. Mount it only while open, so it always starts fresh. */
export function ClientStatusDialog({ clients, today, onClose, onSaved }: { clients: Client[]; today: string; onClose: () => void; onSaved: () => void }) {
  const only = clients.length === 1 ? clients[0] : null;
  const { toast } = useToast();
  const [status, setStatus] = useState<string>(only?.status ?? "");
  const [start, setStart] = useState(only?.statusStart ?? today);
  const [end, setEnd] = useState(only?.statusEnd ?? "");
  const [note, setNote] = useState("");
  const [cancelShifts, setCancelShifts] = useState(false);
  const [affected, setAffected] = useState(0);
  const [busy, setBusy] = useState(false);

  const dates = statusDates(status);
  const from = dates.start ? start : "";
  const to = dates.end ? end : "";
  const ids = clients.map((c) => c.id).join();
  const blocked = !status || (!!dates.start && !start) || (!!dates.endRequired && !end) || (!!to && to < from);

  useEffect(() => {
    if (!status || status === "active") return setAffected(0);
    let live = true;
    clientRpc.impact(ids.split(","), from, to).then((r) => { if (live) setAffected(r.affected); }).catch(() => { if (live) setAffected(0); });
    return () => { live = false; };
  }, [ids, status, from, to]);

  async function save() {
    setBusy(true);
    try {
      const r = await clientRpc.setStatus(ids.split(","), { status, start: from, end: to, note, cancelShifts: cancelShifts && affected > 0 });
      const done = r.cancelled + r.left_group;
      toast({
        title: only ? `${only.fullName} is now ${statusMeta(status).label.toLowerCase()}` : `${r.updated} clients updated`,
        description: done ? `${done} shift${done === 1 ? "" : "s"} cancelled and staff told.` : undefined,
      });
      onSaved();
      onClose();
    } catch (e) {
      toast({ title: "Could not change the status", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Change status</DialogTitle>
          <DialogDescription>{only ? only.fullName : `${clients.length} clients`}. Only active clients can be booked for new shifts.</DialogDescription>
        </DialogHeader>

        <div role="radiogroup" aria-label="Status" className="space-y-3">
          {STAGES.map(([stage, title]) => (
            <div key={stage}>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">{title}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {CLIENT_STATUSES.filter((s) => s.stage === stage).map((s) => (
                  <button
                    key={s.key} type="button" role="radio" aria-checked={status === s.key} onClick={() => setStatus(s.key)}
                    className={cn("flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors hover:bg-accent/50", status === s.key && "border-primary bg-primary/10 ring-1 ring-primary")}
                  >
                    <span aria-hidden className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", s.dot)} />
                    <span><span className="block text-sm font-medium">{s.label}</span><span className="block text-xs text-muted-foreground">{s.hint}</span></span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        {dates.start && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="status-start">{dates.start}</Label><Input id="status-start" type="date" value={start} max={status === "deceased" ? today : undefined} onChange={(e) => setStart(e.target.value)} /></div>
            {dates.end && <div><Label htmlFor="status-end">{dates.end}</Label><Input id="status-end" type="date" min={start} value={end} onChange={(e) => setEnd(e.target.value)} /></div>}
          </div>
        )}

        <div>
          <Label htmlFor="status-note">Reason or note (office only)</Label>
          <Textarea id="status-note" value={note} onChange={(e) => setNote(e.target.value)} className="min-h-[60px]" />
        </div>

        {affected > 0 && (
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100">
            <Checkbox className="mt-0.5" checked={cancelShifts} onCheckedChange={(v) => setCancelShifts(v === true)} />
            <span>
              <span className="flex items-center gap-1.5 font-medium"><CalendarX2 className="h-4 w-4" />Also cancel {affected} booked shift{affected === 1 ? "" : "s"}{to ? " in this period" : ""}</span>
              <span className="block text-xs">Staff are notified. The shifts are not billed or paid. In group shifts, only this client is removed. Leave unticked to keep every shift.</span>
            </span>
          </label>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || blocked} onClick={save}>{busy ? "Saving..." : "Save status"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
