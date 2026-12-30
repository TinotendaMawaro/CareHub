"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore, Mail, Columns3, MessageSquareText, PlusCircle, Search, Tags, X } from "lucide-react";
import { archiveClients, restoreClients } from "@/components/clients/client-actions";
import ClientDetailsModal from "@/components/clients/client-details-modal";
import ClientModal from "@/components/clients/client-modal";
import ClientScheduleModal from "@/components/clients/client-schedule-modal";
import { HealthInsights } from "@/components/clients/health-insights";
import { ComposeDialog } from "@/components/messages/compose-dialog";
import { ClientStatusDialog } from "@/components/clients/client-status-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { confirmDialog } from "@/components/ui/app-dialogs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { useClients } from "@/hooks/use-clients";
import { useOrganisation } from "@/hooks/use-organisation";
import { ageFrom, ageGroup, turnsAdultSoon } from "@/lib/age";
import { COLUMNS, readColumns, saveColumns, type ColumnKey, DEFAULT_COLUMNS } from "@/lib/client-columns";
import { HEALTH, HEALTH_GROUPS, flagged, healthInsights, type HealthGroup, type HealthKey, type HealthRow, type Snapshot } from "@/lib/client-health";
import { CLIENT_STATUSES, profileHealth, type ClientAttention, type ClientStatus } from "@/lib/client-lifecycle";
import { clientRpc } from "@/lib/client-rpc";
import { isoToZonedInput } from "@/lib/format";
import type { Channel } from "@/lib/messages";
import type { Client } from "@/lib/types";
import { mondayOf } from "@/lib/week";
import { cn } from "@/lib/utils";
import ClientTable from "./client-table";

const AGE_FILTERS = [
  { key: "all", label: "Everyone", hint: undefined },
  { key: "adult", label: "Adults", hint: "18 and over" },
  { key: "child", label: "Children", hint: "Under 18" },
  { key: "soon", label: "Turning 18 soon", hint: "Within 6 months" },
  { key: "unknown", label: "No date of birth", hint: "Add a date of birth to sort these clients" },
] as const;
type AgeFilter = (typeof AGE_FILTERS)[number]["key"];

type Sort = "name" | "age" | "status" | "health";

export default function ClientsPage() {
  const { clients, loading, error, success, addClient, updateClient, deleteClient, reload } = useClients();
  const { org } = useOrganisation();
  const today = isoToZonedInput(new Date(), org.timezone).slice(0, 10);

  const [archivedView, setArchivedView] = useState(false);
  const [statuses, setStatuses] = useState<ClientStatus[]>(["active"]); // empty = every status
  const [age, setAge] = useState<AgeFilter>("all");
  const [flag, setFlag] = useState<HealthKey | null>(null);
  const [group, setGroup] = useState<HealthGroup | "all">("all");
  const [health, setHealth] = useState<Map<string, HealthRow> | null>(null);
  const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null);
  const [columns, setColumns] = useState<ColumnKey[]>(DEFAULT_COLUMNS);
  useEffect(() => setColumns(readColumns()), []);
  const [searchTerm, setSearchTerm] = useState("");
  const [sortBy, setSortBy] = useState<Sort>("name");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  const [attention, setAttention] = useState<Map<string, ClientAttention> | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [detailsClient, setDetailsClient] = useState<Client | null>(null);
  const [scheduleClient, setScheduleClient] = useState<Client | null>(null);
  const { isAdmin } = useAuth();
  const [writing, setWriting] = useState<{ channel: Channel; to: Client[] } | null>(null);
  const [statusFor, setStatusFor] = useState<Client[] | null>(null);

  const loadAttention = useCallback(() => {
    clientRpc.attention().then(setAttention).catch(() => setAttention(null));
    clientRpc.health().then(setHealth).catch(() => setHealth(null));
  }, []);
  useEffect(loadAttention, [loadAttention, clients]);

  const current = useMemo(() => clients.filter((c) => !c.archivedAt), [clients]);
  const archived = useMemo(() => clients.filter((c) => c.archivedAt), [clients]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    current.forEach((c) => m.set(c.status, (m.get(c.status) ?? 0) + 1));
    return m;
  }, [current]);

  // Counted across everyone, whatever is filtered below. The week's first full count is kept to compare with later.
  const metrics = useMemo(() => (loading || !attention || !health ? null : Object.fromEntries(HEALTH.map((m) => [m.key, current.filter((c) => flagged(m.key, c, attention.get(c.id), health.get(c.id), today)).length]))), [loading, attention, health, current, today]);
  const counted = !!metrics && current.length > 0;
  useEffect(() => {
    if (counted) clientRpc.snapshots(metrics!).then(setSnapshots).catch(() => setSnapshots(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counted]);
  const insights = metrics && snapshots ? healthInsights(metrics, snapshots, mondayOf(today)) : null;

  const byStatus = useMemo(
    () => (archivedView ? archived : current.filter((c) => statuses.length === 0 || statuses.includes(c.status as ClientStatus))),
    [archivedView, archived, current, statuses],
  );
  const { inView, ageCounts } = useMemo(() => {
    const is = (c: Client, f: AgeFilter) => f === "all" || (f === "soon" ? turnsAdultSoon(c.dateOfBirth, today) : ageGroup(c.dateOfBirth, today) === f);
    return {
      inView: byStatus.filter((c) => is(c, age)),
      ageCounts: new Map(AGE_FILTERS.map((f) => [f.key, byStatus.filter((c) => is(c, f.key)).length])),
    };
  }, [byStatus, age, today]);

  const rows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const value = (c: Client): string | number =>
      sortBy === "age" ? ageFrom(c.dateOfBirth) ?? -1
      : sortBy === "status" ? -(c.statusChangedAt?.getTime() ?? 0)
      : sortBy === "health" ? profileHealth(c, attention?.get(c.id)).percent
      : c.fullName.toLowerCase();
    return inView
      .filter((c) => !flag || archivedView || flagged(flag, c, attention?.get(c.id), health?.get(c.id), today))
      .filter((c) => !q || [c.fullName, c.email, c.address, c.phone, c.ndisNumber].some((v) => v?.toLowerCase().includes(q)))
      .sort((a, b) => {
        const [x, y] = [value(a), value(b)];
        return (x < y ? -1 : x > y ? 1 : 0) * (sortOrder === "asc" ? 1 : -1);
      });
  }, [inView, flag, archivedView, attention, health, today, searchTerm, sortBy, sortOrder]);

  // Only what is on screen can be acted on in bulk.
  const picked = rows.filter((c) => selected.has(c.id));
  const refresh = () => { setSelected(new Set()); reload(); };
  const show = (view: boolean) => { setArchivedView(view); setFlag(null); setSelected(new Set()); };
  const toggleStatus = (s: ClientStatus) => { setStatuses((l) => (l.includes(s) ? l.filter((x) => x !== s) : [...l, s])); setSelected(new Set()); };

  const list = (v: string) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);
  const fields = (data: any) => ({
    firstName: data.firstName, lastName: data.lastName, email: data.email, phone: data.phone, gender: data.gender,
    ndisNumber: data.ndisNumber, nextReviewDate: data.nextReviewDate, dateOfBirth: data.dateOfBirth, diagnosis: data.diagnosis,
    allergies: list(data.allergies), carePlan: data.carePlan, notes: data.notes, emergencyContact: data.emergencyContact, address: data.address,
    assignedCaregivers: list(data.assignedCaregivers), preferredCaregivers: list(data.preferredCaregivers),
  });

  const handleAddClient = async (data: any) => {
    await addClient({ ...fields(data), profilePictureUrl: data.avatarUrl || "", location: { latitude: 0, longitude: 0 }, status: data.status });
    if (statuses.length && !statuses.includes(data.status)) setStatuses([...statuses, data.status]);
    reload();
  };

  // Status is changed on its own, so dates and booked shifts are always dealt with.
  const handleEditClient = async (data: any) => {
    if (!editingClient) return;
    await updateClient(editingClient.id, { ...fields(data), profilePictureUrl: data.avatarUrl || editingClient.profilePictureUrl });
    reload();
  };

  const handleDeleteClient = async (c: Client) => {
    const ok = await confirmDialog({
      title: `Permanently delete ${c.fullName}?`, confirmLabel: "Delete forever", destructive: true,
      description: "This also deletes their shifts, notes and documents, and cannot be undone. Care records usually have to be kept, so leaving them archived is safer.",
    });
    if (ok) await deleteClient(c.id).then(reload).catch(() => {});
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-headline text-3xl font-bold">Clients</h1>
          <p className="text-muted-foreground">From first referral to every shift, in one place.</p>
        </div>
        <Button onClick={() => { setEditingClient(null); setIsModalOpen(true); }}><PlusCircle className="mr-2 h-4 w-4" /> Add client</Button>
      </div>

      {success && <Alert className="border-green-200 bg-green-50"><AlertDescription className="text-green-800">{success}</AlertDescription></Alert>}
      {error && <Alert className="border-red-200 bg-red-50"><AlertDescription className="text-red-800">{error}</AlertDescription></Alert>}

      {!archivedView && insights && <HealthInsights data={insights} onPick={(k) => { setGroup("all"); setFlag(k); setStatuses([]); setAge("all"); setSelected(new Set()); }} />}

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
        <Chip on={!archivedView && statuses.length === 0} onClick={() => { show(false); setStatuses([]); }} label="All" count={current.length} />
        {CLIENT_STATUSES.map((s) => (
          <Chip key={s.key} on={!archivedView && statuses.includes(s.key)} dot={s.dot} label={s.label} count={counts.get(s.key) ?? 0}
            onClick={() => { if (archivedView) { show(false); setStatuses([s.key]); } else toggleStatus(s.key); }} />
        ))}
        <span aria-hidden className="mx-1 h-5 w-px bg-border" />
        <Chip on={archivedView} onClick={() => show(!archivedView)} label="Archived" count={archived.length} />
      </div>

      <div className="flex flex-wrap items-center gap-1 rounded-xl border bg-card p-1 sm:w-fit" role="group" aria-label="Filter by age">
        {AGE_FILTERS.map((f) => {
          const n = ageCounts.get(f.key) ?? 0;
          const on = age === f.key;
          // The two follow-up groups only appear when somebody is in them.
          if ((f.key === "soon" || f.key === "unknown") && n === 0 && !on) return null;
          return (
            <button key={f.key} type="button" aria-pressed={on} title={f.hint} onClick={() => { setAge(f.key); setSelected(new Set()); }}
              className={cn("flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm transition-colors hover:bg-accent/60", on && "bg-primary/15 font-medium")}>
              {f.label}<span className="text-xs tabular-nums text-muted-foreground">{n}</span>
            </button>
          );
        })}
      </div>

      {!archivedView && attention && (
        <div className="space-y-3">
        {health && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-b text-sm" role="tablist" aria-label="Client health">
            {[{ key: "all" as const, label: "Needs attention" }, ...HEALTH_GROUPS].map((g) => <button key={g.key} type="button" role="tab" aria-selected={group === g.key} onClick={() => { setGroup(g.key); setFlag(null); }} className={cn("-mb-px border-b-2 pb-2", group === g.key ? "border-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground")}>{g.label}</button>)}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
          {HEALTH.filter((a) => (group === "all" || a.group === group) && (health || !["overdue", "unpriced", "medication", "tasks", "forms", "risks"].includes(a.key))).map((a) => {
            const n = inView.filter((c) => flagged(a.key, c, attention.get(c.id), health?.get(c.id), today)).length;
            const on = flag === a.key;
            if (group === "all" && n === 0 && !on) return null;
            return (
              <button key={a.key} type="button" aria-pressed={on} disabled={n === 0 && !on} onClick={() => { setFlag(on ? null : a.key); setSelected(new Set()); }} className="text-left disabled:cursor-default">
                <Card className={cn("h-full p-4 transition-all", n > 0 && "hover:shadow-md", on && "border-primary ring-1 ring-primary")}>
                  <p className={cn("text-2xl font-bold tabular-nums", n === 0 && "text-muted-foreground")}>{n}</p>
                  <p className="text-xs text-muted-foreground">{a.label}</p>
                </Card>
              </button>
            );
          })}
        </div>
        {group === "all" && !flag && inView.length > 0 && HEALTH.every((a) => !inView.some((c) => flagged(a.key, c, attention.get(c.id), health?.get(c.id), today))) && <p className="text-sm text-muted-foreground">Nothing needs attention for these clients.</p>}
        </div>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b p-4">
          {picked.length > 0 ? (
            <>
              <span className="mr-2 text-sm font-medium">{picked.length} selected</span>
              {archivedView ? (
                <Button size="sm" onClick={async () => { if (await restoreClients(picked)) refresh(); }}><ArchiveRestore className="mr-1.5 h-4 w-4" />Restore</Button>
              ) : (
                <>
                  {picked.length < rows.length && <Button size="sm" variant="ghost" onClick={() => setSelected(new Set(rows.map((c) => c.id)))}>Select all {rows.length}</Button>}
                  <Button size="sm" variant="outline" onClick={() => setWriting({ channel: "email", to: picked })}><Mail className="mr-1.5 h-4 w-4" />Email</Button>
                  <Button size="sm" variant="outline" disabled={!isAdmin && picked.length > 1} title={!isAdmin && picked.length > 1 ? "Only an administrator can text several clients at once" : undefined} onClick={() => setWriting({ channel: "sms", to: picked })}><MessageSquareText className="mr-1.5 h-4 w-4" />Text</Button>
                  <Button size="sm" variant="outline" onClick={() => setStatusFor(picked)}><Tags className="mr-1.5 h-4 w-4" />Change status</Button>
                  <Button size="sm" variant="outline" onClick={async () => { if (await archiveClients(picked)) refresh(); }}><Archive className="mr-1.5 h-4 w-4" />Archive</Button>
                </>
              )}
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}><X className="mr-1.5 h-4 w-4" />Clear</Button>
            </>
          ) : (
            <>
              <div className="relative min-w-[12rem] flex-1 sm:max-w-sm">
                <Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" />
                <Input aria-label="Search clients" placeholder="Name, phone, NDIS number..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="pl-8" />
              </div>
              <select value={sortBy} onChange={(e) => setSortBy(e.target.value as Sort)} className="h-10 rounded-md border border-input bg-background px-3 text-sm" aria-label="Sort clients by">
                <option value="name">Name</option>
                <option value="age">Age</option>
                <option value="status">Time in status</option>
                <option value="health">Profile completeness</option>
              </select>
              <Button variant="outline" size="icon" aria-label={sortOrder === "asc" ? "Sorted ascending" : "Sorted descending"} onClick={() => setSortOrder(sortOrder === "asc" ? "desc" : "asc")}>{sortOrder === "asc" ? "↑" : "↓"}</Button>
              {!archivedView && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="outline" className="hidden md:inline-flex"><Columns3 className="mr-1.5 h-4 w-4" />Columns</Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuLabel>Columns to show</DropdownMenuLabel>
                    {COLUMNS.filter((c) => health || !["unpaid", "unpriced", "documents", "medication", "tasks", "risks"].includes(c.key)).map((c) => (
                      <DropdownMenuCheckboxItem key={c.key} checked={columns.includes(c.key)} onSelect={(e) => e.preventDefault()} onCheckedChange={(v) => { const next = v ? COLUMNS.map((x) => x.key).filter((k) => k === c.key || columns.includes(k)) : columns.filter((k) => k !== c.key); setColumns(next); saveColumns(next); }}>{c.label}</DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {flag && <Button size="sm" variant="secondary" onClick={() => setFlag(null)}>{HEALTH.find((a) => a.key === flag)!.label}<X className="ml-1.5 h-3.5 w-3.5" /></Button>}
            </>
          )}
        </div>
        {loading ? (
          <div className="py-8 text-center text-muted-foreground">Loading clients...</div>
        ) : (
          <ClientTable
            clients={rows} attention={attention} health={health} columns={columns} archivedView={archivedView} timeZone={org.timezone}
            selected={selected} onSelected={setSelected}
            emptyText={archivedView && !searchTerm && age === "all" ? "Nobody is archived." : searchTerm || flag || age !== "all" ? "No clients match." : "No clients with this status."}
            onEdit={(c) => { setEditingClient(c); setIsModalOpen(true); }}
            onViewDetails={setDetailsClient}
            onViewSchedule={setScheduleClient}
            onStatus={(c) => setStatusFor([c])}
            onArchive={async (c) => { if (await archiveClients([c])) refresh(); }}
            onRestore={async (c) => { if (await restoreClients([c])) refresh(); }}
            onDelete={(c) => void handleDeleteClient(c)}
          />
        )}
      </Card>

      <ClientModal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} onSubmit={editingClient ? handleEditClient : handleAddClient} client={editingClient} loading={loading} />
      <ClientDetailsModal isOpen={!!detailsClient} onClose={() => setDetailsClient(null)} client={detailsClient} />
      <ClientScheduleModal isOpen={!!scheduleClient} onClose={() => setScheduleClient(null)} client={scheduleClient} />
      {writing && <ComposeDialog channel={writing.channel} clients={writing.to} onClose={() => setWriting(null)} onSent={() => setSelected(new Set())} />}
      {statusFor && <ClientStatusDialog clients={statusFor} today={today} onClose={() => setStatusFor(null)} onSaved={refresh} />}
    </div>
  );
}

function Chip({ on, onClick, label, count, dot }: { on: boolean; onClick: () => void; label: string; count: number; dot?: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cn("inline-flex h-9 items-center gap-2 rounded-full border bg-card px-3 text-sm transition-colors hover:bg-accent/60", on && "border-primary bg-primary/15 font-medium")}>
      {dot && <span aria-hidden className={cn("h-2 w-2 rounded-full", dot)} />}
      {label}<span className="text-xs tabular-nums text-muted-foreground">{count}</span>
    </button>
  );
}
