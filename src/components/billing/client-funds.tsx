"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { FundDialog } from "@/components/billing/fund-dialog";
import { showDate } from "@/components/clients/client-journey";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { fundHealth, type Fund } from "@/lib/billing";
import { billingRpc } from "@/lib/billing-rpc";
import { plainError } from "@/lib/document-files";
import { ymdIn } from "@/lib/documents";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

const TONE = { ok: "text-emerald-700 dark:text-emerald-400", warn: "text-amber-700 dark:text-amber-400", bad: "text-destructive", muted: "text-muted-foreground" };

/** A client's funds: what is spent, booked and left, and how long it should last. */
export function ClientFunds({ clientId }: { clientId: string }) {
  const { toast } = useToast();
  const { org } = useOrganisation();
  const today = ymdIn(new Date(), org.timezone);
  const [funds, setFunds] = useState<Fund[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Fund | "new" | null>(null);

  const load = useCallback(async () => {
    try { setFunds(await billingRpc.funds(clientId)); setError(null); } catch (e) { setError(plainError(e)); }
  }, [clientId]);
  useEffect(() => { void load(); }, [load]);

  async function remove(f: Fund) {
    if (!(await confirmDialog({ title: `Remove ${f.name}?`, description: f.bookings ? `${f.bookings} booking${f.bookings === 1 ? "" : "s"} will be left with no fund. The bookings are kept.` : undefined, confirmLabel: "Remove fund", destructive: true }))) return;
    try { await billingRpc.removeFund(f.id); toast({ title: "Fund removed" }); await load(); }
    catch (e) { toast({ title: "Could not remove the fund", description: plainError(e), variant: "destructive" }); }
  }

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle>Funds</CardTitle>
          <CardDescription>Booked shifts count as soon as they are rostered, so the balance is what is really free.</CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!funds} onClick={() => setEditing("new")}><Plus className="mr-1.5 h-4 w-4" />Add fund</Button>
        </div>
      </CardHeader>
      <CardContent>
        {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        {!error && !funds && <p className="text-sm text-muted-foreground">Loading...</p>}
        {funds?.length === 0 && <p className="text-sm text-muted-foreground">No funds yet. Add one to track what this client has left and get a warning before a booking goes over.</p>}
        <ul className="divide-y">
          {funds?.map((f) => {
            const health = fundHealth(f, today, showDate);
            const pct = (n: number) => (f.amount > 0 ? Math.min(100, Math.max(0, (n / f.amount) * 100)) : 0);
            const settled = pct(f.settled);
            return (
              <li key={f.id} className={cn("grid gap-x-6 gap-y-3 py-4 first:pt-0 last:pb-0 lg:grid-cols-[minmax(0,14rem)_1fr_auto]", f.expires_on < today && "opacity-70")}>
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium"><span className="break-words">{f.name}</span>{f.is_default && <Badge variant="secondary">Default</Badge>}</p>
                  <p className="text-sm text-muted-foreground">{showDate(f.starts_on)} to {showDate(f.expires_on)}</p>
                  <p className={cn("mt-1 text-sm", TONE[health.tone])}>{health.text}</p>
                </div>
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                    <p><span className={cn("text-xl font-semibold tabular-nums", f.balance < 0 && "text-destructive")}>{money(f.balance)}</span> <span className="text-sm text-muted-foreground">left of {money(f.amount)}</span></p>
                    <p className="text-sm text-muted-foreground">{f.hours} hours booked or done</p>
                  </div>
                  <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${money(f.settled)} spent and ${money(f.booked)} booked of ${money(f.amount)}`}>
                    <span className={cn("h-full", f.balance < 0 ? "bg-destructive" : "bg-primary")} style={{ width: `${settled}%` }} />
                    <span className={cn("h-full opacity-40", f.balance < 0 ? "bg-destructive" : "bg-primary")} style={{ width: `${Math.min(100 - settled, pct(f.booked))}%` }} />
                  </div>
                  <p className="text-xs text-muted-foreground"><span className="text-foreground">{money(f.settled)}</span> spent, <span className="text-foreground">{money(f.booked)}</span> booked ahead</p>
                  {f.split && f.expires_on >= today && (
                    <dl className="grid gap-2 rounded-md border bg-muted/20 p-3 text-sm sm:grid-cols-3">
                      {([["Carried over", f.split.carried, "from earlier periods"], ["This period", f.split.current, `until ${showDate(f.split.ends_on)}`], ["Not released yet", f.split.future, "later periods"]] as const).map(([k, v, hint]) => (
                        <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className={cn("font-medium tabular-nums", v < 0 && "text-destructive")}>{money(v)}</dd><dd className="text-xs text-muted-foreground">{hint}</dd></div>
                      ))}
                    </dl>
                  )}
                </div>
                <div className="flex items-start gap-1">
                  <Button size="sm" variant="ghost" asChild><Link href={`/dashboard/clients/${clientId}/billing?fund=${f.id}`}>View shifts</Link></Button>
                  <Button size="icon" variant="ghost" aria-label={`Edit ${f.name}`} onClick={() => setEditing(f)}><Pencil className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label={`Remove ${f.name}`} onClick={() => void remove(f)}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
      {editing && <FundDialog clientId={clientId} fund={editing === "new" ? null : editing} first={!funds?.length} today={today} onClose={() => setEditing(null)} onSaved={() => void load()} />}
    </Card>
  );
}
