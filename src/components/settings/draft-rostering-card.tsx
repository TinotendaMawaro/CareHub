"use client";

import { useState } from "react";
import { CheckCircle2, FilePen, Loader2, Megaphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { isoToZonedInput } from "@/lib/format";
import { parseRpcError, shiftRpc } from "@/lib/shift-rpc";
import { cn } from "@/lib/utils";

/** Draft rostering: plan in private, publish when the roster is ready. Turning it on or off goes through the server. */
export function DraftRosteringCard({ readOnly }: { readOnly: boolean }) {
  const { org, reload } = useOrganisation();
  const { toast } = useToast();
  const today = isoToZonedInput(new Date(), org.timezone).slice(0, 10);
  const [dialog, setDialog] = useState<"on" | "off" | null>(null);
  const [mode, setMode] = useState<"keep" | "from">("keep");
  const [from, setFrom] = useState(today);
  const [busy, setBusy] = useState(false);

  async function apply() {
    setBusy(true);
    try {
      const r = await shiftRpc.setDraftRostering(dialog === "on", dialog === "on" && mode === "from" ? from : null);
      await reload();
      toast(dialog === "on"
        ? { title: "Draft rostering is on", description: r.unpublished ? `${r.unpublished} upcoming shifts are now drafts. Staff no longer see them.` : "New shifts start as drafts." }
        : { title: "Draft rostering is off", description: r.published ? `${r.published} drafts published. ${r.staff ?? 0} staff got one message each.` : "New shifts are published as soon as they're made." });
      setDialog(null);
    } catch (e) {
      toast({ title: "Could not change it", description: parseRpcError(e).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const choice = (id: "keep" | "from", title: string, sub: string) => (
    <button type="button" role="radio" aria-checked={mode === id} onClick={() => setMode(id)}
      className={cn("flex w-full items-start gap-3 rounded-xl border p-3 text-left", mode === id ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/50")}>
      <span className={cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", mode === id && "border-primary")}>{mode === id && <span className="h-2 w-2 rounded-full bg-primary" />}</span>
      <span><span className="block text-sm font-medium">{title}</span><span className="block text-xs text-muted-foreground">{sub}</span></span>
    </button>
  );

  return (
    <Card className="mt-4" id="draft-rostering">
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2"><FilePen className="h-5 w-5 text-primary" />Draft rostering</CardTitle>
          <CardDescription className="mt-1.5">
            Build the roster in private, move things around, then publish. Staff only see published shifts, and get one message for the lot instead of one per shift.
          </CardDescription>
        </div>
        <Switch checked={org.draftRostering} disabled={readOnly} onCheckedChange={(v) => { setMode("keep"); setFrom(today); setDialog(v ? "on" : "off"); }} aria-label="Draft rostering" />
      </CardHeader>
      <CardContent>
        <ul className="grid gap-2 text-sm sm:grid-cols-3">
          {["New shifts start as drafts (dashed on the roster)", "Publish a day, week or fortnight from the roster", "Copied rosters arrive as drafts too"].map((t) => (
            <li key={t} className="flex items-start gap-2 rounded-lg bg-muted/40 p-2.5 text-muted-foreground"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{t}</li>
          ))}
        </ul>
      </CardContent>

      <Dialog open={!!dialog} onOpenChange={(o) => !o && !busy && setDialog(null)}>
        <DialogContent className="max-w-md">
          {dialog === "on" ? (
            <>
              <DialogHeader>
                <DialogTitle>Turn on draft rostering</DialogTitle>
                <DialogDescription>From now on, new shifts are drafts until you publish them. What about shifts already on the roster?</DialogDescription>
              </DialogHeader>
              <div role="radiogroup" aria-label="Existing shifts" className="space-y-2">
                {choice("keep", "Keep them published", "Staff keep seeing the shifts they already have.")}
                {choice("from", "Make upcoming shifts drafts", "From a date you pick. Staff stop seeing them until you publish. Nobody is messaged.")}
                {mode === "from" && <Input type="date" min={today} value={from} onChange={(e) => setFrom(e.target.value)} className="ml-7 w-48" aria-label="Make drafts from" />}
              </div>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Turn off draft rostering?</DialogTitle>
                <DialogDescription>Every upcoming draft is published now, and staff get one message each. New shifts are published as soon as they&apos;re made.</DialogDescription>
              </DialogHeader>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
            <Button disabled={busy || (dialog === "on" && mode === "from" && !from)} onClick={() => void apply()}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : dialog === "off" && <Megaphone className="mr-2 h-4 w-4" />}
              {dialog === "on" ? "Turn on" : "Publish drafts and turn off"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
