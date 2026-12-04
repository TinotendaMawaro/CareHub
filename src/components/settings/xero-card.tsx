"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, CircleAlert, Link2, RefreshCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { apiJson } from "@/lib/api-fetch";
import { formatWhen } from "@/lib/format";
import { askConfirm } from "@/components/ui/ask";

export type XeroStatus = {
  configured: boolean; connected: boolean; tenant_name: string | null; connected_at: string | null;
  last_sync_at: string | null; last_error: string | null; unsynced: number; awaiting_payment: number; payroll_scopes?: boolean;
};

export function useXeroStatus() {
  const [status, setStatus] = useState<XeroStatus | null>(null);
  const reload = useCallback(async () => {
    try { setStatus(await apiJson<XeroStatus>("/api/xero/status")); } catch { setStatus(null); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { status, reload };
}

export type SyncResult = { sent: number; linked: number; paid: number; voided: number; errors: { invoice: string; message: string }[] };

export function describeSync(r: SyncResult): string {
  const parts = [
    r.sent && `${r.sent} sent`, r.linked && `${r.linked} already in Xero, linked`,
    r.paid && `${r.paid} paid`, r.voided && `${r.voided} voided in Xero`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") + "." : "Everything was already up to date.";
}

export function XeroCard({ isAdmin, tz }: { isAdmin: boolean; tz: string }) {
  const { toast } = useToast();
  const { status, reload } = useXeroStatus();
  const [busy, setBusy] = useState(false);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast({ title: "Xero", description: e instanceof Error ? e.message : String(e), variant: "destructive" }); }
    finally { setBusy(false); await reload(); }
  };

  return (
    <Card className="mb-4" id="xero">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">Xero
          {status?.connected && <span className="flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"><CheckCircle2 className="h-3 w-3" />Connected</span>}
        </CardTitle>
        <CardDescription>Approved invoices go straight to Xero as approved sales invoices, and payments recorded in Xero mark them paid here. Syncs every morning and whenever you press Sync.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {status === null ? <div className="h-10 animate-pulse rounded bg-muted" /> : !status.configured ? (
          <p className="flex items-start gap-2 rounded-md bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>Not set up on the server yet. Create a Web app at developer.xero.com with the redirect URI <code className="rounded bg-background px-1">{typeof window !== "undefined" ? window.location.origin : ""}/api/xero/callback</code>, then add XERO_CLIENT_ID, XERO_CLIENT_SECRET and XERO_TOKEN_KEY to the hosting settings. Until then, use the CSV export on the Invoices page.</span>
          </p>
        ) : status.connected ? (
          <>
            <p>Connected to <b>{status.tenant_name}</b>{status.connected_at ? ` since ${formatWhen(status.connected_at, tz)}` : ""}.</p>
            <p className="text-muted-foreground">
              {status.last_sync_at ? `Last synced ${formatWhen(status.last_sync_at, tz)}. ` : "Not synced yet. "}
              {status.unsynced} approved invoice{status.unsynced === 1 ? "" : "s"} waiting to send, {status.awaiting_payment} in Xero awaiting payment.
            </p>
            {status.last_error && <p className="rounded-md bg-red-50 p-2 text-red-800 dark:bg-red-950/30 dark:text-red-200">{status.last_error}</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy} onClick={() => act(async () => {
                const r = await apiJson<SyncResult>("/api/xero/sync", { method: "POST", body: "{}" });
                toast({ title: "Synced with Xero", description: describeSync(r) + (r.errors.length ? ` ${r.errors.length} not accepted: ${r.errors[0].invoice}: ${r.errors[0].message}` : "") });
              })}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />Sync now</Button>
              {isAdmin && <Button size="sm" variant="outline" disabled={busy} onClick={async () => await askConfirm("Disconnect Xero? Invoices already sent stay linked; new ones won't be sent until you connect again.")
                && act(async () => { await apiJson("/api/xero/disconnect", { method: "POST", body: "{}" }); toast({ title: "Xero disconnected" }); })}>
                <Unplug className="mr-1.5 h-3.5 w-3.5" />Disconnect</Button>}
            </div>
          </>
        ) : isAdmin ? (
          <Button disabled={busy} onClick={() => act(async () => {
            const { url } = await apiJson<{ url: string }>("/api/xero/connect", { method: "POST", body: "{}" });
            window.location.assign(url);
          })}><Link2 className="mr-1.5 h-4 w-4" />Connect Xero</Button>
        ) : <p className="text-muted-foreground">Not connected. An administrator can connect Xero here.</p>}
      </CardContent>
    </Card>
  );
}
