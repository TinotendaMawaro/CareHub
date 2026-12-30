"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, CircleAlert, Download, FileSpreadsheet, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { apiFetch, downloadResponse } from "@/lib/api-fetch";
import { formatWhen, money } from "@/lib/format";
import { CLAIM_TYPE_LABEL } from "@/lib/ndis-claims";
import { parseRpcError } from "@/lib/shift-rpc";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { askText } from "@/components/ui/ask";

type Claimable = {
  invoice_line_id: string; invoice_number: string; client_name: string; ndis_number: string | null; delivered: string;
  support_number: string | null; description: string; quantity: number; unit_price: number; amount: number;
  claim_type: string; cancellation_reason: string | null; problem: string | null;
};
type Batch = { id: string; filename: string; line_count: number; total: number; created_at: string };
type ClaimLine = {
  id: string; batch_id: string; claim_reference: string; ndis_number: string; delivered_from: string; support_number: string;
  quantity: number; unit_price: number; claim_type: string; status: "submitted" | "paid" | "rejected"; status_note: string | null;
};

const STATUS_TONE = {
  submitted: "bg-blue-100 text-blue-800", paid: "bg-emerald-100 text-emerald-800", rejected: "bg-red-100 text-red-800",
} as const;

export function NdisClaims({ range, tz }: { range: [string, string]; tz: string }) {
  const { toast } = useToast();
  const [from, setFrom] = useState(range[0]);
  const [to, setTo] = useState(range[1]);
  const [rows, setRows] = useState<Claimable[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [batches, setBatches] = useState<Batch[]>([]);
  const [lines, setLines] = useState<ClaimLine[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [c, b, l] = await Promise.all([
      supabase.rpc("ndis_claimable", { p_from: from, p_to: to }),
      supabase.from("ndis_claim_batches").select("*").order("created_at", { ascending: false }).limit(30),
      supabase.from("ndis_claim_lines").select("id,batch_id,claim_reference,ndis_number,delivered_from,support_number,quantity,unit_price,claim_type,status,status_note")
        .order("claim_reference").limit(5000),
    ]);
    if (c.error) toast({ title: "Could not load claims", description: parseRpcError(c.error).message, variant: "destructive" });
    setRows((c.data ?? []) as Claimable[]);
    setBatches((b.data ?? []) as Batch[]);
    setLines((l.data ?? []) as ClaimLine[]);
    setPicked(new Set());
  }, [from, to, toast]);
  useEffect(() => { void load(); }, [load]);

  const ready = useMemo(() => (rows ?? []).filter((r) => !r.problem), [rows]);
  const chosen = useMemo(() => ready.filter((r) => picked.has(r.invoice_line_id)), [ready, picked]);
  const chosenTotal = chosen.reduce((t, r) => t + Number(r.amount), 0);
  const problems = (rows ?? []).filter((r) => r.problem);
  const firstProblems = [...new Set(problems.map((p) => p.problem!))];

  async function download(batch: string, name: string) {
    await downloadResponse(await apiFetch(`/api/ndis/claims/${batch}`), name);
  }

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try { await fn(); toast({ title: label }); await load(); }
    catch (e) { toast({ title: "Could not do that", description: parseRpcError(e).message, variant: "destructive" }); }
    finally { setBusy(false); }
  }

  const createFile = () => act("Claim file created", async () => {
    const { data, error } = await supabase.rpc("create_ndis_claim", { p_from: from, p_to: to, p_line_ids: [...picked] });
    if (error) throw new Error(error.message);
    const b = data as string;
    const { data: meta } = await supabase.from("ndis_claim_batches").select("filename").eq("id", b).single();
    await download(b, meta?.filename ?? "claim.csv");
    setOpen(b);
  });

  const setStatus = (ids: string[], status: "paid" | "rejected" | "submitted", note: string | null = null) =>
    act(status === "paid" ? "Marked paid" : status === "rejected" ? "Marked rejected. Fix it and claim it again." : "Back to submitted", async () => {
      const { error } = await supabase.rpc("set_ndis_claim_status", { p_line_ids: ids, p_status: status, p_note: note });
      if (error) throw new Error(error.message);
    });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row flex-wrap items-end justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2"><FileSpreadsheet className="h-5 w-5 text-primary" />Ready to claim from the NDIA</CardTitle>
            <CardDescription>Approved invoice lines for participants whose plan is NDIA-managed, by the date the support was delivered.</CardDescription>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div><Label className="text-xs" htmlFor="claim-from">Delivered from</Label><Input id="claim-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div><Label className="text-xs" htmlFor="claim-to">To</Label><Input id="claim-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
            <Button disabled={busy || chosen.length === 0} onClick={createFile}>
              <Download className="mr-1 h-4 w-4" />Create claim file{chosen.length ? ` (${chosen.length}, ${money(chosenTotal)})` : ""}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {firstProblems.length > 0 && (
            <div className="flex items-start gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div><b>{problems.length} line{problems.length === 1 ? "" : "s"} can&apos;t be claimed yet.</b>
                <ul className="list-disc pl-4">{firstProblems.map((p) => <li key={p}>{p}</li>)}</ul></div>
            </div>
          )}
          {rows === null ? <div className="h-24 animate-pulse rounded bg-muted" /> : rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Nothing to claim in these dates. Approve invoices first, and check each participant&apos;s plan is set to NDIA-managed.</p>
          ) : (
            <Table>
              <TableHeader><TableRow>
                <TableHead className="w-8">
                  <Checkbox aria-label="Select all ready lines" checked={ready.length > 0 && chosen.length === ready.length}
                    onCheckedChange={(v) => setPicked(v ? new Set(ready.map((r) => r.invoice_line_id)) : new Set())} />
                </TableHead>
                <TableHead>Delivered</TableHead><TableHead>Participant</TableHead><TableHead>Support</TableHead>
                <TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Price</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Type</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.invoice_line_id} className={cn(r.problem && "opacity-70")}>
                    <TableCell>
                      <Checkbox aria-label={`Claim ${r.description}`} disabled={!!r.problem} checked={picked.has(r.invoice_line_id)}
                        onCheckedChange={() => setPicked((p) => { const n = new Set(p); n.has(r.invoice_line_id) ? n.delete(r.invoice_line_id) : n.add(r.invoice_line_id); return n; })} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{r.delivered}</TableCell>
                    <TableCell>{r.client_name}<span className="block text-xs text-muted-foreground">{r.ndis_number ?? "No NDIS number"} · {r.invoice_number}</span></TableCell>
                    <TableCell className="max-w-[260px]"><span className="block truncate" title={r.description}>{r.support_number ?? "?"}</span>
                      {r.problem && <span className="block text-xs text-destructive">{r.problem}</span>}</TableCell>
                    <TableCell className="text-right tabular-nums">{Number(r.quantity).toFixed(2)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.unit_price)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.amount)}</TableCell>
                    <TableCell>{CLAIM_TYPE_LABEL[r.claim_type] ?? r.claim_type}{r.cancellation_reason ? <span className="block text-xs text-muted-foreground">{r.cancellation_reason}</span> : null}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="text-xs text-muted-foreground">
            Upload the file as downloaded in the my NDIS provider portal, under Payment requests, Bulk payment request. Don&apos;t rename it: the portal refuses a name it has already seen. Then record the result below.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Claim files</CardTitle><CardDescription>Record what the portal paid or rejected. Rejected lines come back to the list above to fix and claim again; fully paid invoices are marked paid.</CardDescription></CardHeader>
        <CardContent>
          {batches.length === 0 ? <p className="text-sm text-muted-foreground">No claim files yet.</p> : (
            <Table>
              <TableHeader><TableRow><TableHead className="w-8" /><TableHead>File</TableHead><TableHead>Created</TableHead><TableHead className="text-right">Lines</TableHead><TableHead className="text-right">Total</TableHead><TableHead>Result</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {batches.map((b) => {
                  const ls = lines.filter((l) => l.batch_id === b.id);
                  const count = (s: ClaimLine["status"]) => ls.filter((l) => l.status === s).length;
                  const waiting = ls.filter((l) => l.status === "submitted");
                  return (
                    <Fragment key={b.id}>
                      <TableRow>
                        <TableCell><Button size="icon" variant="ghost" aria-label={open === b.id ? "Hide lines" : "Show lines"} onClick={() => setOpen(open === b.id ? null : b.id)}>
                          {open === b.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</Button></TableCell>
                        <TableCell className="font-mono text-xs">{b.filename}</TableCell>
                        <TableCell>{formatWhen(b.created_at, tz)}</TableCell>
                        <TableCell className="text-right">{b.line_count}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(b.total)}</TableCell>
                        <TableCell className="space-x-1">
                          {(["submitted", "paid", "rejected"] as const).filter((s) => count(s)).map((s) => (
                            <Badge key={s} variant="secondary" className={STATUS_TONE[s]}>{count(s)} {s}</Badge>
                          ))}
                        </TableCell>
                        <TableCell className="space-x-1 whitespace-nowrap text-right">
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void download(b.id, b.filename).catch((e) => toast({ title: "Download failed", description: String(e?.message ?? e), variant: "destructive" }))}>
                            <Download className="mr-1 h-3.5 w-3.5" />File</Button>
                          {waiting.length > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={() => setStatus(waiting.map((l) => l.id), "paid")}><Check className="mr-1 h-3.5 w-3.5" />All paid</Button>}
                        </TableCell>
                      </TableRow>
                      {open === b.id && ls.map((l) => (
                        <TableRow key={l.id} className="bg-muted/30 text-sm">
                          <TableCell />
                          <TableCell className="font-mono text-xs">{l.claim_reference}</TableCell>
                          <TableCell>{String(l.delivered_from).slice(0, 10)} · {l.support_number}</TableCell>
                          <TableCell className="text-right tabular-nums">{Number(l.quantity).toFixed(2)}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(Number(l.quantity) * Number(l.unit_price))}</TableCell>
                          <TableCell><Badge variant="secondary" className={STATUS_TONE[l.status]}>{l.status}</Badge>
                            {l.status_note && <span className="block text-xs text-muted-foreground">{l.status_note}</span>}</TableCell>
                          <TableCell className="space-x-1 whitespace-nowrap text-right">
                            {l.status === "submitted" && <>
                              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStatus([l.id], "paid")}><Check className="mr-1 h-3.5 w-3.5" />Paid</Button>
                              <Button size="sm" variant="ghost" disabled={busy} onClick={async () => { const n = await askText("What did the portal say? (error message or reason)"); if (n?.trim()) void setStatus([l.id], "rejected", n); }}>
                                <X className="mr-1 h-3.5 w-3.5" />Rejected</Button>
                            </>}
                            {l.status !== "submitted" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStatus([l.id], "submitted")}>Undo</Button>}
                          </TableCell>
                        </TableRow>
                      ))}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
