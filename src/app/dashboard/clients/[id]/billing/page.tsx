"use client";

import { Fragment, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowLeft, Car, Check, Copy, DollarSign, Download, FileText, Pencil, Plus, ReceiptText, Wallet } from "lucide-react";
import { fundLabel, selectCls } from "@/components/billing/billing-bits";
import { BillingItemDialog, FREQUENCY } from "@/components/billing/billing-item-dialog";
import { ShiftBillingDialog } from "@/components/billing/shift-billing-dialog";
import ShiftDetailSheet from "@/components/shifts/shift-detail-sheet";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Pager, usePaged } from "@/components/ui/pager";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useClients } from "@/hooks/use-clients";
import { useOrganisation } from "@/hooks/use-organisation";
import { useShiftTypes } from "@/hooks/use-shift-types";
import { useToast } from "@/hooks/use-toast";
import { canInvoice, dailyTotals, isUnfunded, itemCanInvoice, needsFixing, reportCsv, rowFlags, rowStatus, sum, type BillingItem, type BillingRow, type FundOption } from "@/lib/billing";
import { billingRpc } from "@/lib/billing-rpc";
import { downloadCsv } from "@/lib/csv";
import { plainError } from "@/lib/document-files";
import { ymdIn } from "@/lib/documents";
import { formatTime, money } from "@/lib/format";
import { shiftRpc } from "@/lib/shift-rpc";
import { resolveShiftType } from "@/lib/shift-type";
import { cn } from "@/lib/utils";
import { addDays, dayLabel } from "@/lib/week";

type Tab = "shifts" | "tasks" | "fixed";
type View = "all" | "fix" | "ready" | "unfunded";

const STATUS_TONE = {
  muted: "text-muted-foreground", pending: "border-amber-300 text-amber-800 dark:text-amber-300", ok: "border-emerald-300 text-emerald-700 dark:text-emerald-300", done: "bg-secondary",
};
const monthOf = (today: string): [string, string] => [`${today.slice(0, 7)}-01`, new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 0)).toISOString().slice(0, 10)];
const dateText = (ymd: string) => { const d = dayLabel(ymd); return `${d.weekday}, ${d.day} ${d.month} ${ymd.slice(0, 4)}`; };
const validYmd = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export default function BillingReportPage() {
  return <Suspense fallback={null}><BillingReport /></Suspense>;
}

function BillingReport() {
  const clientId = useParams().id as string;
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { toast } = useToast();
  const { org } = useOrganisation();
  const { clients } = useClients();
  const { types } = useShiftTypes();
  const tz = org.timezone;
  const today = ymdIn(new Date(), tz);
  const client = clients.find((c) => c.id === clientId);
  const name = client?.fullName ?? "this client";
  const time = useCallback((iso: string) => formatTime(iso, tz), [tz]);

  const month = monthOf(today);
  const from = validYmd(params.get("from")) ? params.get("from")! : month[0];
  const to = validYmd(params.get("to")) ? params.get("to")! : month[1];
  const fundId = params.get("fund") ?? "";
  const tab = (["shifts", "tasks", "fixed"].includes(params.get("tab") ?? "") ? params.get("tab") : "shifts") as Tab;
  const go = (p: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(p)) v ? next.set(k, v) : next.delete(k);
    router.replace(`${pathname}?${next}`, { scroll: false });
  };

  const [rows, setRows] = useState<BillingRow[] | null>(null);
  const [items, setItems] = useState<BillingItem[]>([]);
  const [funds, setFunds] = useState<FundOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("all");
  const [daily, setDaily] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<BillingRow | null>(null);
  const [item, setItem] = useState<BillingItem | "new" | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [assignTo, setAssignTo] = useState("");
  const [busy, setBusy] = useState(false);

  const rangeOk = from <= to;
  const load = useCallback(async () => {
    if (!rangeOk) return;
    try {
      const [r, i, f] = await Promise.all([billingRpc.report(clientId, from, to), billingRpc.items(clientId, from, to), billingRpc.options([clientId])]);
      setRows(r); setItems(i); setFunds(f); setError(null);
    } catch (e) { setError(plainError(e)); }
  }, [clientId, from, to, rangeOk]);
  useEffect(() => { void load(); }, [load]);
  // A selection must never include something no longer on screen.
  useEffect(() => { setPicked(new Set()); }, [from, to, fundId, tab, view]);

  const inFund = useMemo(() => (rows ?? []).filter((r) => !fundId || r.fund_id === fundId), [rows, fundId]);
  const counts = { all: inFund.length, fix: inFund.filter(needsFixing).length, ready: inFund.filter(canInvoice).length, unfunded: inFund.filter(isUnfunded).length };
  const shown = useMemo(() => inFund.filter((r) => (view === "fix" ? needsFixing(r) : view === "ready" ? canInvoice(r) : view === "unfunded" ? isUnfunded(r) : true)), [inFund, view]);
  const totals = useMemo(() => dailyTotals(shown), [shown]);
  const paged = usePaged(shown, 50, `${from}${to}${fundId}${view}`);
  const listed = items.filter((i) => i.kind === (tab === "tasks" ? "task" : "fixed") && (!fundId || i.fund_id === fundId));
  const billed = tab === "shifts" ? sum(shown, (r) => r.total) : sum(listed.filter((i) => i.status !== "skipped"), (i) => i.amount);

  const chosen = shown.filter((r) => picked.has(r.shift_id));
  const chosenItems = listed.filter((i) => picked.has(i.id));
  const ready = chosen.filter(canInvoice);
  const readyItems = chosenItems.filter(itemCanInvoice);
  const toApprove = chosen.filter((r) => !r.approved && r.status !== "Cancelled");
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; });
  const pageIds = tab === "shifts" ? paged.rows.map((r) => r.shift_id) : listed.filter((i) => !i.invoice_line_id).map((i) => i.id);
  const allPicked = pageIds.length > 0 && pageIds.every((id) => picked.has(id));
  const toggleAll = () => setPicked((p) => { const n = new Set(p); pageIds.forEach((id) => (allPicked ? n.delete(id) : n.add(id))); return n; });

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try { await fn(); await load(); setPicked(new Set()); }
    catch (e) { toast({ title: "Could not do that", description: plainError(e), variant: "destructive" }); }
    finally { setBusy(false); }
  }

  const approve = () => run(async () => {
    const ids = toApprove.map((r) => r.shift_id);
    let r = await shiftRpc.approveMany(ids);
    let ok = r.approved;
    const early = r.failed.filter((f) => /^(not_complete|not_clocked)/.test(f.error));
    if (early.length && await confirmDialog({ title: `Approve ${early.length} using the scheduled times?`, description: "Staff did not start or finish these shifts in the app, so there are no recorded times to go by.", confirmLabel: "Approve" })) {
      const others = r.failed.filter((f) => !early.includes(f));
      r = await shiftRpc.approveMany(early.map((f) => f.shift_id), true);
      ok += r.approved;
      r.failed.push(...others);
    }
    toast({ title: `${ok} shift${ok === 1 ? "" : "s"} approved`, description: r.failed.length ? `${r.failed.length} not approved: ${plainError(new Error(r.failed[0].error))}` : undefined });
  });

  const assign = (fund: string) => run(async () => {
    const ids = chosen.map((r) => r.shift_id);
    const r = await billingRpc.assign(ids, clientId, fund === "none" ? null : fund);
    if (r.short && await confirmDialog({ title: `${r.short} shift${r.short === 1 ? " does" : "s do"} not fit`, description: "The fund does not have enough left for them. Assign them anyway and let the fund go over?", confirmLabel: "Assign anyway", cancelLabel: "Leave them" })) {
      const f = await billingRpc.assign(ids, clientId, fund, true);
      r.assigned = f.assigned; r.short = 0;
    }
    const left = [r.short && `${r.short} did not fit in the balance`, r.outside && `${r.outside} fall outside the fund's dates`].filter(Boolean).join(", ");
    toast({ title: fund === "none" ? "Fund cleared" : `${r.assigned} shift${r.assigned === 1 ? "" : "s"} assigned`, description: left ? `${left[0].toUpperCase()}${left.slice(1)}.` : undefined });
    setAssignTo("");
  });

  const invoice = () => run(async () => {
    const [id] = await billingRpc.invoice(clientId, ready.map((r) => r.shift_id), readyItems.map((i) => i.id));
    if (!id) throw new Error("Nothing was left to invoice. Someone may have just invoiced it.");
    toast({ title: "Draft invoice created", description: "Check and approve it under Finance, Invoices." });
  });

  const markDone = (i: BillingItem) => run(async () => { await billingRpc.saveItem({ ...i, status: "done", scope: "this" }); toast({ title: "Marked as done" }); });
  const typeOf = (r: BillingRow) => resolveShiftType({ shiftTypeId: r.shift_type_id ?? undefined, isSleepover: r.is_sleepover }, types);
  const exportCsv = () => {
    const file = `${tab === "shifts" ? "billing" : tab}-${name.replace(/[^\w-]+/g, "-")}-${from}-to-${to}.csv`;
    downloadCsv(file, tab === "shifts" ? reportCsv(shown, time, (r) => typeOf(r).name)
      : [["Due", "Description", "Frequency", "Price guide item", "Staff", "Quantity", "Rate", "Amount", "Fund", "Status", "Invoice"], ...listed.map((i) => [i.due_on, i.description, FREQUENCY[i.frequency], i.item_number ?? "", i.caregivers?.name ?? "", i.quantity, i.unit_price, i.amount, i.client_funds?.name ?? "", itemStatus(i), i.invoice_lines?.invoices?.number ?? ""])]);
  };

  const balanceOf = (r: BillingRow) => (r.fund_id ? r.fund_balance : null);
  const views: [View, string][] = [["all", "All"], ["fix", "Needs fixing"], ["ready", "Ready to invoice"], ["unfunded", "No fund"]];

  return (
    <div className="space-y-4">
      <div className="flex min-w-0 items-center gap-2">
        <Button variant="ghost" size="icon" asChild><Link href={`/dashboard/clients/${clientId}?tab=billing`} aria-label="Back to the client"><ArrowLeft className="h-4 w-4" /></Link></Button>
        <div className="min-w-0"><h1 className="font-headline text-2xl font-semibold">Billing report</h1><p className="truncate text-sm text-muted-foreground">{client?.fullName ?? "Loading client..."}</p></div>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="w-[9.5rem]"><Label htmlFor="br-from" className="text-xs">From</Label><Input id="br-from" type="date" value={from} onChange={(e) => validYmd(e.target.value) && go({ from: e.target.value })} /></div>
        <div className="w-[9.5rem]"><Label htmlFor="br-to" className="text-xs">To</Label><Input id="br-to" type="date" min={from} value={to} onChange={(e) => validYmd(e.target.value) && go({ to: e.target.value })} /></div>
        <div className="flex gap-1">
          {([["This month", month], ["Last month", monthOf(addDays(month[0], -1))]] as [string, [string, string]][]).map(([l, m]) => <Button key={l} size="sm" variant={from === m[0] && to === m[1] ? "secondary" : "outline"} className="h-10" onClick={() => go({ from: m[0], to: m[1] })}>{l}</Button>)}
        </div>
        <div className="min-w-[14rem] flex-1 sm:max-w-xs"><Label htmlFor="br-fund" className="text-xs">Fund</Label>
          <select id="br-fund" className={selectCls} value={fundId} onChange={(e) => go({ fund: e.target.value })}><option value="">All funds and unfunded</option>{funds.map((f) => <option key={f.id} value={f.id}>{fundLabel(f)}</option>)}</select></div>
        <dl className="ml-auto flex gap-6 text-right">
          {tab === "shifts" && <div><dt className="text-xs text-muted-foreground">Hours</dt><dd className="text-xl font-semibold tabular-nums">{sum(shown, (r) => r.hours).toFixed(2)}</dd></div>}
          <div><dt className="text-xs text-muted-foreground">Total</dt><dd className="text-xl font-semibold tabular-nums">{money(billed)}</dd></div>
        </dl>
      </div>
      {!rangeOk && <p role="alert" className="text-sm text-destructive">The end date is before the start date.</p>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={tab} onValueChange={(t) => go({ tab: t })}>
          <TabsList><TabsTrigger value="shifts">Shifts</TabsTrigger><TabsTrigger value="tasks">Tasks</TabsTrigger><TabsTrigger value="fixed">Fixed billing</TabsTrigger></TabsList>
        </Tabs>
        <div className="flex flex-wrap items-center gap-2">
          {tab === "shifts" && <label className="mr-2 flex items-center gap-2 text-sm"><Checkbox checked={daily} onCheckedChange={(c) => setDaily(!!c)} />Daily totals</label>}
          <Button size="sm" variant="outline" disabled={tab === "shifts" ? !shown.length : !listed.length} onClick={exportCsv}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
          {tab !== "shifts" && <Button size="sm" onClick={() => setItem("new")}><Plus className="mr-1.5 h-4 w-4" />Add {tab === "tasks" ? "task" : "fixed billing"}</Button>}
        </div>
      </div>

      {tab === "shifts" && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show">
          {views.map(([k, l]) => (
            <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)} className={cn("rounded-full border px-3 py-1 text-sm", view === k ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground hover:text-foreground", k === "fix" && counts.fix > 0 && "border-destructive/50 text-destructive hover:text-destructive")}>
              {l} <span className="tabular-nums">{counts[k]}</span>
            </button>
          ))}
        </div>
      )}

      {picked.size > 0 && (
        <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2 pl-4 shadow-md">
          <span className="mr-2 text-sm font-medium">{picked.size} selected, {money(sum(chosen, (r) => r.total) + sum(chosenItems, (i) => i.amount))}</span>
          {tab === "shifts" && toApprove.length > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={() => void approve()}><Check className="mr-1.5 h-4 w-4" />Approve {toApprove.length}</Button>}
          {tab === "shifts" && funds.length > 0 && (
            <select aria-label="Assign a fund" className={cn(selectCls, "h-9 w-52 py-1")} disabled={busy} value={assignTo} onChange={(e) => { setAssignTo(e.target.value); if (e.target.value) void assign(e.target.value); }}>
              <option value="">Assign a fund</option>{funds.map((f) => <option key={f.id} value={f.id}>{fundLabel(f)}</option>)}<option value="none">No fund</option>
            </select>
          )}
          <Button size="sm" disabled={busy || ready.length + readyItems.length === 0} onClick={() => void invoice()}><ReceiptText className="mr-1.5 h-4 w-4" />Create invoice{ready.length + readyItems.length > 0 ? ` for ${ready.length + readyItems.length}` : ""}</Button>
          {ready.length + readyItems.length < picked.size && <span className="text-xs text-muted-foreground">{tab === "tasks" ? "Tasks can be invoiced once done." : tab === "shifts" ? "Only approved, priced shifts can be invoiced." : ""}</span>}
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setPicked(new Set())}>Clear</Button>
        </div>
      )}

      {error ? <p role="alert" className="rounded-md bg-destructive/10 p-4 text-sm text-destructive">{error}</p>
        : !rows ? <p className="py-10 text-center text-sm text-muted-foreground">Loading...</p>
        : tab !== "shifts" ? (
          listed.length === 0 ? <Card><EmptyState icon={<ReceiptText className="h-6 w-6" />} title={tab === "tasks" ? "No billable tasks in these dates" : "No fixed billing in these dates"} description={tab === "tasks" ? "Add work you bill on its own, such as writing a report." : "Add a set amount, such as weekly SIL."} /></Card> : (
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground [&>th]:px-3 [&>th]:py-2.5 [&>th]:font-medium">
                  <th className="w-10"><Checkbox aria-label="Select all" checked={allPicked} disabled={!pageIds.length} onCheckedChange={toggleAll} /></th>
                  <th>Due</th><th>Description</th><th>{tab === "tasks" ? "Staff" : "Repeats"}</th><th>Fund</th><th className="text-right">Amount</th><th>Status</th><th className="w-10" />
                </tr></thead>
                <tbody>
                  {listed.map((i) => (
                    <tr key={i.id} className={cn("border-b last:border-0 [&>td]:px-3 [&>td]:py-3 [&>td]:align-top", i.status === "skipped" && "text-muted-foreground")}>
                      <td><Checkbox aria-label={`Select ${i.description}`} disabled={!!i.invoice_line_id} checked={picked.has(i.id)} onCheckedChange={() => toggle(i.id)} /></td>
                      <td className="whitespace-nowrap">{dateText(i.due_on)}</td>
                      <td><span className="font-medium">{i.description}</span>{i.item_number && <span className="block text-xs text-muted-foreground">{i.item_number} {i.support_items?.name}</span>}</td>
                      <td>{tab === "tasks" ? i.caregivers?.name ?? <span className="text-muted-foreground">Nobody</span> : FREQUENCY[i.frequency]}</td>
                      <td>{i.client_funds?.name ?? <span className="text-muted-foreground">No fund</span>}</td>
                      <td className="text-right tabular-nums"><span className={cn("font-medium", i.status === "skipped" && "line-through")}>{money(i.amount)}</span>{Number(i.quantity) !== 1 && <span className="block text-xs text-muted-foreground">{i.quantity} x {money(i.unit_price)}</span>}</td>
                      <td><span className="block whitespace-nowrap">{itemStatus(i)}</span>{i.invoice_lines?.invoices && <span className="block text-xs text-muted-foreground">{i.invoice_lines.invoices.number}</span>}
                        {tab === "tasks" && i.status === "open" && <Button size="sm" variant="outline" className="mt-1 h-7" disabled={busy} onClick={() => void markDone(i)}>Mark done</Button>}</td>
                      <td><Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Edit ${i.description}, ${dateText(i.due_on)}`} onClick={() => setItem(i)}><Pencil className="h-4 w-4" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )
        ) : shown.length === 0 ? <Card><EmptyState icon={<ReceiptText className="h-6 w-6" />} title={view === "fix" ? "Nothing needs fixing" : "No shifts to show"} description={view === "fix" ? "Every shift in these dates has a price and hours." : "Try other dates or another fund."} /></Card> : (
          <Card>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1020px] text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground [&>th]:px-3 [&>th]:py-2.5 [&>th]:font-medium">
                  <th className="w-10"><Checkbox aria-label="Select all on this page" checked={allPicked} onCheckedChange={toggleAll} /></th>
                  <th>Shift</th><th>Staff</th><th className="text-right">Hours</th><th>Support</th><th>Travel and extras</th><th className="text-right">Total</th><th>Fund</th><th>Comment</th><th className="w-10" />
                </tr></thead>
                <tbody>
                  {paged.rows.map((r, n) => {
                    const flags = rowFlags(r, time);
                    const bad = flags.some((f) => f.level === "error");
                    const st = rowStatus(r), type = typeOf(r), left = balanceOf(r), day = totals.get(r.date)!;
                    const km = r.logged_km || sum(r.charges.filter((c) => c.kind.endsWith("_km")), (c) => c.quantity);
                    const spent = r.charges.find((c) => c.kind === "expense")?.amount || r.logged_expense;
                    const label = `${dateText(r.date)}, ${time(r.attend_start)}`;
                    const index = shown.indexOf(r);
                    return (
                      <Fragment key={r.shift_id}>
                        <tr className={cn("border-b [&>td]:px-3 [&>td]:py-3 [&>td]:align-top", bad ? "bg-destructive/10" : flags.some((f) => f.key === "long" || f.key === "short") && "bg-amber-50 dark:bg-amber-950/30", st.tone === "muted" && "text-muted-foreground")}>
                          <td><Checkbox aria-label={`Select ${label}`} checked={picked.has(r.shift_id)} onCheckedChange={() => toggle(r.shift_id)} /></td>
                          <td className="min-w-[13rem]">
                            <button type="button" className="text-left font-medium hover:underline" onClick={() => setSheet(r.shift_id)}>{dateText(r.date)}</button>
                            <span className="block tabular-nums">{time(r.attend_start)} to {time(r.attend_end)}</span>
                            <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><span className="h-2 w-2 rounded-full" style={{ background: type.colour }} />{type.name}{r.clients > 1 && `, group of ${r.clients}`}{r.attendance !== "present" && ", absent"}</span>
                            <span className="mt-1.5 flex flex-wrap gap-1">
                              <Badge variant="outline" className={cn("font-normal", STATUS_TONE[st.tone])}>{st.label}{r.invoice && ` ${r.invoice}`}</Badge>
                              {flags.map((f) => (
                                <button key={f.key} type="button" aria-expanded={open === r.shift_id} title={f.detail} onClick={() => setOpen(open === r.shift_id ? null : r.shift_id)}
                                  className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs", f.level === "error" ? "border-destructive bg-destructive text-destructive-foreground" : "border-amber-400 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200")}>
                                  {f.key === "overlap" ? <Copy className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}{f.label}
                                </button>
                              ))}
                            </span>
                          </td>
                          <td className="min-w-[7rem]">{r.staff.length ? r.staff.join(", ") : <span className="text-muted-foreground">Unassigned</span>}</td>
                          <td className="text-right tabular-nums">{r.hours.toFixed(2)}</td>
                          <td className="min-w-[12rem]">{r.lines.length ? r.lines.map((l, j) => <span key={j} className="mb-1 block"><span className="whitespace-nowrap tabular-nums">{l.units} x {money(l.rate)}</span><span className="block text-xs text-muted-foreground">{l.name}</span></span>) : <span className="text-muted-foreground">{r.attendance === "absent" ? "Not billed" : "None"}</span>}
                            {r.billed_percent > 0 && r.billed_percent < 100 && <span className="text-xs text-muted-foreground">Cancelled by client: billed at {r.billed_percent}%</span>}</td>
                          <td className="min-w-[10rem]">
                            {r.charges.map((c, j) => <span key={j} className="mb-1 block"><span className="whitespace-nowrap tabular-nums">{c.kind === "expense" ? money(c.amount) : `${c.quantity}${c.kind.endsWith("_km") ? " km" : c.kind === "travel_time" ? " h" : ""} x ${money(c.rate)}`}</span><span className="block text-xs text-muted-foreground">{c.description ?? c.item}</span></span>)}
                            <span className="flex gap-2 pt-0.5">
                              <Tracker icon={Car} on={km > 0} text={km > 0 ? `${km} km ${r.logged_km ? "logged by staff" : "billed"}` : "No travel recorded"} />
                              <Tracker icon={DollarSign} on={spent > 0} text={spent > 0 ? `${money(spent)} in expenses` : "No expenses recorded"} />
                              <Tracker icon={FileText} on={r.notes.length > 0} text={r.notes.length ? r.notes.join("\n\n") : "No shift notes"} />
                            </span>
                          </td>
                          <td className="text-right font-medium tabular-nums">{money(r.total)}</td>
                          <td className="min-w-[8rem]">{r.fund_name ?? <span className={cn(isUnfunded(r) && funds.length > 0 ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>No fund</span>}
                            {left != null && <span className={cn("block text-xs tabular-nums", left < 0 ? "text-destructive" : "text-muted-foreground")}>{money(left)} left after</span>}</td>
                          <td className="min-w-[9rem] max-w-[14rem]"><CommentCell row={r} label={label} onSave={async (comment) => { await billingRpc.setShift(r.shift_id, clientId, { comment }); await load(); }} /></td>
                          <td><Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Edit billing for ${label}`} onClick={() => setEditing(r)}><Pencil className="h-4 w-4" /></Button></td>
                        </tr>
                        {open === r.shift_id && flags.length > 0 && (
                          <tr className="border-b bg-muted/30"><td /><td colSpan={9} className="px-3 py-3">
                            <ul className="space-y-2">{flags.map((f) => (
                              <li key={f.key} className="flex flex-wrap items-center gap-3"><span>{f.detail}</span>
                                {f.key === "overlap" ? <Button size="sm" variant="outline" className="h-7" onClick={() => setSheet(r.overlaps[0].shift_id)}>Open the other shift</Button>
                                  : f.key === "long" || f.key === "short" ? <Button size="sm" variant="outline" className="h-7" onClick={() => setSheet(r.shift_id)}>Open shift</Button>
                                  : r.approved && f.key !== "overspent" ? <span className="text-muted-foreground">Remove the approval to change it. <button type="button" className="underline" onClick={() => setSheet(r.shift_id)}>Open shift</button></span>
                                  : <Button size="sm" className="h-7" onClick={() => setEditing(r)}>Fix this</Button>}
                              </li>
                            ))}</ul>
                          </td></tr>
                        )}
                        {daily && shown[index + 1]?.date !== r.date && (
                          <tr className="border-b bg-muted/60 font-medium"><td /><td className="px-3 py-2">{dateText(r.date)} total</td><td className="px-3 py-2 font-normal text-muted-foreground">{day.visits} visit{day.visits === 1 ? "" : "s"}</td><td className="px-3 py-2 text-right tabular-nums">{day.hours.toFixed(2)}</td><td colSpan={2} /><td className="px-3 py-2 text-right tabular-nums">{money(day.total)}</td><td colSpan={3} /></tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pager {...paged.pager} className="px-4 pb-4" />
          </Card>
        )}
      {tab === "shifts" && funds.length === 0 && rows && !error && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Wallet className="h-4 w-4" />{name} has no funds set up. <Link className="underline" href={`/dashboard/clients/${clientId}?tab=billing`}>Add a fund</Link> to track what is left.</p>
      )}

      {editing && <ShiftBillingDialog target={{ shiftId: editing.shift_id, clientId, clientName: name, date: editing.date }} onClose={() => setEditing(null)} onSaved={() => void load()} />}
      {item && <BillingItemDialog clientId={clientId} kind={tab === "tasks" ? "task" : "fixed"} item={item === "new" ? null : item} funds={funds} today={today} onClose={() => setItem(null)} onSaved={() => void load()} />}
      <ShiftDetailSheet shiftId={sheet} onClose={() => { setSheet(null); void load(); }} />
    </div>
  );
}

function itemStatus(i: BillingItem): string {
  if (i.invoice_line_id) return "Invoiced";
  if (i.status === "skipped") return i.kind === "task" ? "Not going ahead" : "Skipped";
  if (i.kind === "task") return i.status === "done" ? "Done" : "To do";
  return "Not invoiced yet";
}

/** Lit when there is something recorded; hover, focus or tap to read it. */
function Tracker({ icon: Icon, on, text }: { icon: typeof Car; on: boolean; text: string }) {
  if (!on) return <span role="img" aria-label={text} title={text} className="text-muted-foreground/40"><Icon className="h-4 w-4" /></span>;
  return (
    <Popover>
      <PopoverTrigger asChild><button type="button" aria-label={text.length > 80 ? "Read the shift notes" : text} title={text} className="text-primary"><Icon className="h-4 w-4" /></button></PopoverTrigger>
      <PopoverContent className="max-h-64 w-72 overflow-y-auto whitespace-pre-line text-sm">{text}</PopoverContent>
    </Popover>
  );
}

function CommentCell({ row, label, onSave }: { row: BillingRow; label: string; onSave: (text: string) => Promise<void> }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await onSave(draft); setOpen(false); } catch (e) { toast({ title: "Comment not saved", description: plainError(e), variant: "destructive" }); }
    setBusy(false);
  };
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); setDraft(row.comment ?? ""); }}>
      <PopoverTrigger asChild><button type="button" aria-label={`${row.comment ? "Edit" : "Add"} comment for ${label}`} className={cn("break-words text-left hover:underline", !row.comment && "text-muted-foreground")}>{row.comment ?? "Add comment"}</button></PopoverTrigger>
      <PopoverContent className="w-72 space-y-2" align="end">
        <Textarea rows={3} maxLength={1000} aria-label="Comment" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <div className="flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button size="sm" disabled={busy || draft.trim() === (row.comment ?? "")} onClick={() => void save()}>Save</Button></div>
      </PopoverContent>
    </Popover>
  );
}
