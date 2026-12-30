"use client";

import { promptDialog } from "@/components/ui/app-dialogs";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Pager, usePaged } from "@/components/ui/pager";
import { ChevronDown, ChevronRight, Download, FilePlus2, RefreshCw, Send } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NdisClaims } from "@/components/invoices/ndis-claims";
import { describeSync, useXeroStatus, type SyncResult } from "@/components/settings/xero-card";
import { apiJson } from "@/lib/api-fetch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useOrganisation } from "@/hooks/use-organisation";
import { formatWhen, money } from "@/lib/format";
import { parseRpcError } from "@/lib/shift-rpc";
import { supabase } from "@/lib/supabase/client";

type Inv = {
  id: string; number: string; status: string; period_start: string; period_end: string; issue_date: string; due_date: string;
  subtotal: number; gst_amount: number; total: number; exported_at: string | null; void_reason: string | null;
  xero_invoice_id: string | null;
  clients: { first_name: string; last_name: string } | null;
};
type Line = { id: string; shift_id: string | null; description: string; quantity: number; unit_price: number; amount: number };
type ProgressNote = { shift_id: string; note: string; author: string | null; written_at: string; edited_at: string | null; edited_by_name: string | null };

const TONE: Record<string, string> = {
  draft: "bg-slate-100 text-slate-700", approved: "bg-blue-100 text-blue-800", sent: "bg-indigo-100 text-indigo-800",
  paid: "bg-emerald-100 text-emerald-800", void: "bg-red-100 text-red-800",
};

function monthRange() {
  const d = new Date();
  const first = new Date(Date.UTC(d.getFullYear(), d.getMonth(), 1)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(d.getFullYear(), d.getMonth() + 1, 0)).toISOString().slice(0, 10);
  return [first, last];
}

export default function InvoicesPage() {
  const { toast } = useToast();
  const [range, setRange] = useState(monthRange);
  const [rows, setRows] = useState<Inv[]>([]);
  const [lines, setLines] = useState<Record<string, Line[]>>({});
  const [progress, setProgress] = useState<Record<string, ProgressNote[]>>({});
  const { org } = useOrganisation();
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("invoices");
  const { status: xero, reload: reloadXero } = useXeroStatus();
  const xeroOn = !!xero?.connected;

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("invoices").select("*, clients(first_name,last_name)").order("created_at", { ascending: false }).limit(300);
    if (error) toast({ title: "Could not load invoices", description: error.message, variant: "destructive" });
    setRows((data ?? []) as unknown as Inv[]);
    setLoading(false);
  }, [toast]);
  useEffect(() => { void load(); }, [load]);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try { await fn(); toast({ title: label }); await load(); }
    catch (e) { toast({ title: "Could not do that", description: parseRpcError(e).message, variant: "destructive" }); }
    finally { setBusy(false); }
  }

  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data;
  };

  const generate = () => run("Invoices generated", async () => {
    const ids = (await rpc("generate_invoices", { p_from: range[0], p_to: range[1] })) as string[];
    if (!ids.length) throw new Error("nothing: nothing to invoice in that range. Shifts must be approved first.");
    toast({ title: `${ids.length} draft invoice${ids.length === 1 ? "" : "s"} created` });
  });

  async function toggleOpen(id: string) {
    if (open === id) return setOpen(null);
    setOpen(id);
    if (!lines[id]) {
      const { data } = await supabase.from("invoice_lines").select("id,shift_id,description,quantity,unit_price,amount").eq("invoice_id", id).order("description");
      setLines((l) => ({ ...l, [id]: (data ?? []) as Line[] }));
    }
    // Always re-read the notes: a correction made on the shift shows here straight away.
    const { data: notes } = await supabase.rpc("invoice_progress_notes", { p_invoice: id });
    setProgress((p) => ({ ...p, [id]: (notes ?? []) as ProgressNote[] }));
  }

  async function exportXero() {
    const ids = [...picked];
    if (ids.length === 0) return;
    setBusy(true);
    try {
      const { data: s } = await supabase.auth.getSession();
      const res = await fetch(`/api/invoices/export?ids=${ids.join(",")}`, { headers: { Authorization: `Bearer ${s.session?.access_token}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Export failed (${res.status})`);
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: `carehub-xero-invoices-${new Date().toISOString().slice(0, 10)}.csv` });
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      toast({ title: "Xero file downloaded", description: "In Xero: Business > Invoices > Import. Draft invoices must be approved here first." });
      setPicked(new Set());
      await load();
    } catch (e) {
      toast({ title: "Export failed", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally { setBusy(false); }
  }

  async function syncXero(ids?: string[]) {
    setBusy(true);
    try {
      const r = await apiJson<SyncResult>("/api/xero/sync", { method: "POST", body: JSON.stringify(ids ? { ids } : {}) });
      toast({ title: "Synced with Xero", description: describeSync(r) + (r.errors.length ? ` ${r.errors.length} not accepted: ${r.errors[0].invoice}: ${r.errors[0].message}` : ""),
        variant: r.errors.length ? "destructive" : undefined });
      setPicked(new Set());
      await load();
    } catch (e) {
      toast({ title: "Xero sync failed", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally { setBusy(false); void reloadXero(); }
  }

  const totals = useMemo(() => rows.filter((r) => r.status !== "void").reduce((a, r) => a + Number(r.total), 0), [rows]);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const paged = usePaged(rows, 20, rows.length);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Invoices</h1>
          <p className="text-sm text-muted-foreground">Built from approved shifts, fixed billing that is due and finished tasks, one invoice per client. {xeroOn ? `Sent straight to Xero (${xero?.tenant_name}).` : "Connect Xero in Settings to send them directly, or export a CSV."} NDIA-managed participants are claimed under NDIS claims.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div><Label className="text-xs">From</Label><Input type="date" value={range[0]} onChange={(e) => setRange([e.target.value, range[1]])} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" value={range[1]} onChange={(e) => setRange([range[0], e.target.value])} /></div>
          <Button onClick={generate} disabled={busy}><FilePlus2 className="mr-1 h-4 w-4" />Generate invoices</Button>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="invoices">Invoices</TabsTrigger>
          <TabsTrigger value="claims">NDIS claims</TabsTrigger>
        </TabsList>
        <TabsContent value="claims"><NdisClaims range={range as [string, string]} tz={org.timezone} /></TabsContent>
        <TabsContent value="invoices">
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <div>
            <CardTitle>All invoices</CardTitle>
            <CardDescription>{rows.length} invoices, {money(totals)} excluding void</CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            {xeroOn && <>
              <Button disabled={picked.size === 0 || busy} onClick={() => syncXero([...picked])}><Send className="mr-1 h-4 w-4" />Send {picked.size || ""} to Xero</Button>
              <Button variant="outline" disabled={busy} onClick={() => syncXero()} title="Send every approved invoice not yet in Xero, and bring back payments"><RefreshCw className="mr-1 h-4 w-4" />Sync with Xero</Button>
            </>}
            <Button variant={xeroOn ? "ghost" : "outline"} disabled={picked.size === 0 || busy} onClick={exportXero}>
              <Download className="mr-1 h-4 w-4" />Export {picked.size || ""} as Xero CSV
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" /><TableHead className="w-8" />
                <TableHead>Number</TableHead><TableHead>Client</TableHead><TableHead>Period</TableHead>
                <TableHead>Due</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Total</TableHead><TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">Loading...</TableCell></TableRow>}
              {!loading && rows.length === 0 && <TableRow><TableCell colSpan={9} className="py-10 text-center text-muted-foreground">No invoices yet. Approve shifts, then generate.</TableCell></TableRow>}
              {paged.rows.map((r) => (
                <Fragment key={r.id}>
                  <TableRow>
                    <TableCell>{["approved", "sent", "paid"].includes(r.status) && <Checkbox checked={picked.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label="Select invoice" />}</TableCell>
                    <TableCell><Button size="icon" variant="ghost" onClick={() => toggleOpen(r.id)}>{open === r.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</Button></TableCell>
                    <TableCell className="font-medium">{r.number}</TableCell>
                    <TableCell>{r.clients?.first_name} {r.clients?.last_name}</TableCell>
                    <TableCell className="whitespace-nowrap">{r.period_start} to {r.period_end}</TableCell>
                    <TableCell>{r.due_date}</TableCell>
                    <TableCell>
                      <Badge className={TONE[r.status]} variant="secondary">{r.status}</Badge>
                      {r.xero_invoice_id ? <span className="ml-1 text-xs font-medium text-sky-700">in Xero</span> : r.exported_at && <span className="ml-1 text-xs text-muted-foreground">exported</span>}
                    </TableCell>
                    <TableCell className="text-right">{money(r.total)}</TableCell>
                    <TableCell className="space-x-1 whitespace-nowrap text-right">
                      {r.status === "draft" && <Button size="sm" disabled={busy} onClick={() => run("Invoice approved", () => rpc("set_invoice_status", { p_id: r.id, p_status: "approved" }))}>Approve</Button>}
                      {r.status === "approved" && <Button size="sm" variant="outline" disabled={busy} onClick={() => run("Marked as sent", () => rpc("set_invoice_status", { p_id: r.id, p_status: "sent" }))}>Mark sent</Button>}
                      {["approved", "sent"].includes(r.status) && <Button size="sm" variant="outline" disabled={busy} onClick={() => run("Marked as paid", () => rpc("set_invoice_status", { p_id: r.id, p_status: "paid" }))}>Mark paid</Button>}
                      {["draft", "approved", "sent"].includes(r.status) && !r.xero_invoice_id && (
                        <Button size="sm" variant="ghost" disabled={busy} onClick={async () => {
                          const reason = await promptDialog({ title: "Why is this invoice being voided?", description: "Its shifts become available to invoice again.", confirmLabel: "Void invoice", destructive: true });
                          if (reason) void run("Invoice voided", () => rpc("void_invoice", { p_id: r.id, p_reason: reason }));
                        }}>Void</Button>
                      )}
                    </TableCell>
                  </TableRow>
                  {open === r.id && (
                    <TableRow>
                      <TableCell />
                      <TableCell colSpan={8}>
                        <div className="space-y-1 py-1 text-sm">
                          {(lines[r.id] ?? []).map((l, i, all) => {
                            // progress notes follow the last line of each shift
                            const lastOfShift = l.shift_id && all[i + 1]?.shift_id !== l.shift_id;
                            const notes = lastOfShift ? (progress[r.id] ?? []).filter((n) => n.shift_id === l.shift_id) : [];
                            return (
                              <Fragment key={l.id}>
                                <div className="flex flex-wrap justify-between gap-x-3"><span>{l.description}</span><span className="tabular-nums">{Number(l.quantity)} x {money(l.unit_price)} = {money(l.amount)}</span></div>
                                {notes.map((n, j) => (
                                  <div key={j} className="ml-3 border-l-2 pl-2 text-xs text-muted-foreground">
                                    <span className="whitespace-pre-wrap text-foreground">{n.note}</span>
                                    <span className="block">
                                      {n.author ?? "Staff"} · {formatWhen(n.written_at, org.timezone)}
                                      {n.edited_at && ` · corrected ${formatWhen(n.edited_at, org.timezone)}${n.edited_by_name ? ` by ${n.edited_by_name}` : ""}`}
                                    </span>
                                  </div>
                                ))}
                              </Fragment>
                            );
                          })}
                          {Number(r.gst_amount) > 0 && <div className="flex justify-between text-muted-foreground"><span>GST</span><span>{money(r.gst_amount)}</span></div>}
                          {r.void_reason && <div className="text-red-700">Voided: {r.void_reason}</div>}
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              ))}
            </TableBody>
          </Table>
          <Pager {...paged.pager} />
        </CardContent>
      </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
