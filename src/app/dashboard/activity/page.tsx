"use client";

import { Fragment, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, ChevronDown, Download, History, Loader2, Search, X } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { ENTITIES, describeAction, fieldLabel, recordHref, showValue } from "@/lib/activity";
import { initials } from "@/lib/avatar";
import { isoToZonedInput } from "@/lib/format";
import { parseRpcError, shiftRpc, type ActivityEntry } from "@/lib/shift-rpc";
import { supabase } from "@/lib/supabase/client";
import { addDays, dayLabel } from "@/lib/week";
import { cn } from "@/lib/utils";

const PAGE = 100;
const selectCls = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export default function ActivityPage() {
  return (
    <Suspense fallback={null}>
      <ActivityLog />
    </Suspense>
  );
}

/**
 * Everything that changed in the account: who did it, when, and the before and after of each field.
 * Rows are written by the database itself, so they can't be edited or removed from the app.
 */
function ActivityLog() {
  const params = useSearchParams();
  const router = useRouter();
  const { org } = useOrganisation();
  const { toast } = useToast();
  const tz = org.timezone;
  const today = isoToZonedInput(new Date(), tz).slice(0, 10);

  const entity = params.get("entity") ?? "";
  const entityId = params.get("id") ?? "";
  const userId = params.get("by") ?? "";
  const from = params.get("from") ?? addDays(today, -29);
  const to = params.get("to") ?? today;
  const [search, setSearch] = useState(params.get("q") ?? "");
  const q = params.get("q") ?? "";

  const [rows, setRows] = useState<ActivityEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);

  const setParam = useCallback((patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    router.replace(`/dashboard/activity?${next.toString()}`, { scroll: false });
  }, [params, router]);

  useEffect(() => {
    void supabase.from("profiles").select("id, first_name, last_name, email, role").neq("role", "caregiver").order("first_name")
      .then(({ data }) => setPeople((data ?? []).map((p: any) => ({ id: p.id, name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || p.email }))));
  }, []);

  const load = useCallback(async (before?: number) => {
    setBusy(true);
    try {
      const r = await shiftRpc.activityFeed({
        from, to, entity: entity || undefined, entityId: entityId || undefined, userId: userId || undefined,
        search: q || undefined, before, limit: PAGE,
      });
      setRows((prev) => (before ? [...(prev ?? []), ...r] : r));
      setMore(r.length === PAGE);
    } catch (e) {
      toast({ title: "Could not load the activity log", description: parseRpcError(e).message, variant: "destructive" });
      if (!before) setRows([]);
    } finally {
      setBusy(false);
    }
  }, [from, to, entity, entityId, userId, q, toast]);
  useEffect(() => { setRows(null); void load(); }, [load]);

  // search as you type, without a request per key
  useEffect(() => {
    const t = setTimeout(() => { if (search.trim() !== q) setParam({ q: search.trim() || null }); }, 400);
    return () => clearTimeout(t);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  const byDay = useMemo(() => {
    const m = new Map<string, ActivityEntry[]>();
    for (const r of rows ?? []) {
      const d = isoToZonedInput(r.created_at, tz).slice(0, 10);
      m.set(d, [...(m.get(d) ?? []), r]);
    }
    return [...m.entries()];
  }, [rows, tz]);

  const toggle = (id: number) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  function exportCsv() {
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["When", "Who", "What", "Record", "Type", "Changes", "Reason"].map(esc).join(",")];
    for (const r of rows ?? []) {
      const ch = r.meta?.changes && r.action.endsWith("_updated")
        ? Object.entries(r.meta.changes).map(([k, v]) => `${fieldLabel(k)}: ${showValue((v as unknown[])[0])} -> ${showValue((v as unknown[])[1])}`).join("; ")
        : "";
      lines.push([isoToZonedInput(r.created_at, tz).replace("T", " "), r.user_name, describeAction(r.entity, r.action), r.label ?? "",
        ENTITIES.find((e) => e.id === r.entity)?.label ?? r.entity, ch, r.reason ?? ""].map(esc).join(","));
    }
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `activity-${from}-to-${to}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  const filtered = !!(entity || entityId || userId || q);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 font-headline text-2xl font-bold tracking-tight sm:text-3xl"><History className="h-6 w-6 text-primary" />Activity log</h1>
          <p className="text-sm text-muted-foreground">Every change across the account: who made it, when, and what it was before. The log can&apos;t be edited, so it stands up in an audit.</p>
        </div>
        <Button variant="outline" onClick={exportCsv} disabled={!rows?.length}><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>
      </div>

      <Card className="flex flex-wrap items-center gap-2 p-2">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-9 pl-8" placeholder="Search names, values and reasons" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search the activity log" />
        </div>
        <select className={selectCls} value={entity} onChange={(e) => setParam({ entity: e.target.value || null, id: null })} aria-label="What changed">
          <option value="">Everything</option>
          {ENTITIES.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
        </select>
        <select className={selectCls} value={userId} onChange={(e) => setParam({ by: e.target.value || null })} aria-label="Changed by">
          <option value="">Anyone</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <div className="flex items-center gap-1">
          <Input type="date" className="h-9 w-[9.5rem]" value={from} max={to} onChange={(e) => e.target.value && setParam({ from: e.target.value })} aria-label="From" />
          <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
          <Input type="date" className="h-9 w-[9.5rem]" value={to} min={from} onChange={(e) => e.target.value && setParam({ to: e.target.value })} aria-label="To" />
        </div>
        {filtered && (
          <Button variant="ghost" size="sm" onClick={() => { setSearch(""); setParam({ entity: null, id: null, by: null, q: null }); }}><X className="mr-1 h-3.5 w-3.5" />Clear</Button>
        )}
      </Card>
      {entityId && <p className="text-xs text-muted-foreground">Showing the history of one record. <button className="font-medium text-primary hover:underline" onClick={() => setParam({ id: null })}>Show all {ENTITIES.find((e) => e.id === entity)?.label.toLowerCase() ?? "records"}</button></p>}

      {rows === null ? (
        <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-14 animate-pulse rounded-xl bg-muted" />)}</div>
      ) : rows.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted-foreground">Nothing changed in this period{filtered ? " that matches these filters" : ""}.</Card>
      ) : (
        <div className="space-y-5">
          {byDay.map(([day, list]) => {
            const l = dayLabel(day);
            return (
              <section key={day}>
                <h2 className="sticky top-0 z-10 mb-1.5 bg-background/90 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur">
                  {day === today ? "Today" : day === addDays(today, -1) ? "Yesterday" : `${l.weekday} ${l.day} ${l.month}`} · {list.length}
                </h2>
                <Card className="divide-y overflow-hidden">
                  {list.map((r) => {
                    const changes = r.meta?.changes && typeof r.meta.changes === "object" ? Object.entries(r.meta.changes) : [];
                    const isUpdate = r.action.endsWith("_updated");
                    const href = recordHref(r.entity, r.entity_id, r.shift_id);
                    const auto = r.user_id == null;
                    const isOpen = open.has(r.id);
                    const summary = isUpdate && changes.length ? changes.slice(0, 3).map(([k]) => fieldLabel(k)).join(", ") + (changes.length > 3 ? ` and ${changes.length - 3} more` : "") : null;
                    return (
                      <Fragment key={r.id}>
                        <div className="flex items-start gap-3 px-3 py-2.5">
                          <Avatar className="mt-0.5 h-8 w-8 shrink-0">
                            <AvatarFallback className={cn("text-[11px]", auto && "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200")}>{auto ? "CH" : initials(r.user_name)}</AvatarFallback>
                          </Avatar>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm">
                              <span className="font-medium">{r.user_name}</span>
                              <span className="text-muted-foreground"> · {describeAction(r.entity, r.action)}</span>
                              {r.label && <>{" "}{href ? <Link href={href} className="font-medium text-primary hover:underline">{r.label}</Link> : <span className="font-medium">{r.label}</span>}</>}
                            </p>
                            {(summary || r.reason) && <p className="truncate text-xs text-muted-foreground">{summary ?? r.reason}</p>}
                          </div>
                          <span className="shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground" title={new Date(r.created_at).toLocaleString("en-AU")}>{isoToZonedInput(r.created_at, tz).slice(11, 16)}</span>
                          {changes.length > 0 && (
                            <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs" aria-expanded={isOpen} onClick={() => toggle(r.id)}>
                              Details<ChevronDown className={cn("ml-1 h-3.5 w-3.5 transition-transform", isOpen && "rotate-180")} />
                            </Button>
                          )}
                        </div>
                        {isOpen && (
                          <div className="bg-muted/30 px-3 py-2 pl-14">
                            <table className="w-full text-xs">
                              <thead><tr className="text-left text-muted-foreground"><th className="w-1/4 py-1 pr-3 font-medium">Field</th>{isUpdate ? <><th className="py-1 pr-3 font-medium">Before</th><th className="py-1 font-medium">After</th></> : <th className="py-1 font-medium">Value</th>}</tr></thead>
                              <tbody>
                                {changes.map(([k, v]) => (
                                  <tr key={k} className="border-t align-top">
                                    <td className="py-1 pr-3 font-medium">{fieldLabel(k)}</td>
                                    {isUpdate && Array.isArray(v) ? (
                                      <>
                                        <td className="break-all py-1 pr-3 text-muted-foreground line-through decoration-rose-400/70">{showValue(v[0])}</td>
                                        <td className="break-all py-1">{showValue(v[1])}</td>
                                      </>
                                    ) : <td className="break-all py-1">{showValue(v)}</td>}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                            {r.entity_id && r.entity !== "shift" && (
                              <button className="mt-1.5 text-xs font-medium text-primary hover:underline" onClick={() => setParam({ entity: r.entity, id: r.entity_id })}>Full history of this {ENTITIES.find((e) => e.id === r.entity)?.one ?? "record"}</button>
                            )}
                          </div>
                        )}
                      </Fragment>
                    );
                  })}
                </Card>
              </section>
            );
          })}
          {more && (
            <div className="flex justify-center">
              <Button variant="outline" disabled={busy} onClick={() => void load(rows[rows.length - 1].id)}>
                {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Show older
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
