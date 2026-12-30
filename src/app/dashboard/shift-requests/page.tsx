"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ExternalLink, Inbox, Settings } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Pager, usePaged } from "@/components/ui/pager";
import {
  DecideButtons, FundingBadge, REQUEST_SELECT, RequestDetails, STATUS_LABEL, STATUS_TONE, useRequestLookups,
  type RequestStatus, type ShiftRequest,
} from "@/components/shifts/shift-requests";
import { useAuth } from "@/hooks/use-auth";
import { useOrganisation } from "@/hooks/use-organisation";
import { useToast } from "@/hooks/use-toast";
import { formatWhen } from "@/lib/format";
import { supabase } from "@/lib/supabase/client";
import { subscribeToTable } from "@/lib/supabase/realtime";
import { cn } from "@/lib/utils";

const VIEWS: { id: "pending" | "done" | "all"; label: string }[] = [
  { id: "pending", label: "Waiting" },
  { id: "done", label: "Dealt with" },
  { id: "all", label: "All" },
];

/** Inbox of requests staff send from the app: new shifts and changes to their own shifts. */
export default function ShiftRequestsPage() {
  const { org } = useOrganisation();
  const { isAdmin } = useAuth();
  const { toast } = useToast();
  const lookups = useRequestLookups();
  const [rows, setRows] = useState<ShiftRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<"pending" | "done" | "all">("pending");
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("shift_requests").select(REQUEST_SELECT).order("created_at", { ascending: false }).limit(500);
    if (error) toast({ title: "Could not load requests", description: error.message, variant: "destructive" });
    setRows((data ?? []) as unknown as ShiftRequest[]);
    setLoading(false);
  }, [toast]);

  useEffect(() => {
    void load();
    return subscribeToTable("shift_requests", () => void load());
  }, [load]);

  const pendingCount = rows.filter((r) => r.status === "pending").length;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .filter((r) => (view === "pending" ? r.status === "pending" : view === "done" ? r.status !== "pending" : true))
      .filter((r) => !q || `${r.caregivers?.name ?? ""} ${r.clients?.first_name ?? ""} ${r.clients?.last_name ?? ""}`.toLowerCase().includes(q))
      // oldest first while waiting, so nothing sits at the bottom of the pile
      .sort((a, b) => (view === "pending" ? a.created_at.localeCompare(b.created_at) : b.updated_at.localeCompare(a.updated_at)));
  }, [rows, view, search]);
  const paged = usePaged(shown, 15, `${view}|${search}|${shown.length}`);

  const off = !org.staffShiftCreate && !org.staffShiftEdits;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Shift requests</h1>
          <p className="text-sm text-muted-foreground">
            Staff ask for new shifts, or changes to their own, from the app.{" "}
            {org.staffRequestMode === "auto" ? "Requests go straight on the schedule; this is the record. Hours already worked still wait for you." : "Nothing changes on the schedule until you approve."}
          </p>
        </div>
        {isAdmin && (
          <Button variant="outline" asChild>
            <Link href="/dashboard/settings?tab=scheduling#staff-requests"><Settings className="mr-2 h-4 w-4" />Request settings</Link>
          </Button>
        )}
      </div>

      {off && (
        <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          Staff can't send requests yet. Turn them on in Settings, under Shifts and location.
        </div>
      )}

      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2"><Inbox className="h-5 w-5" />Requests</CardTitle>
            <CardDescription>{pendingCount === 0 ? "Nothing waiting." : `${pendingCount} waiting for a decision.`}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Show" className="inline-flex rounded-md border p-0.5">
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  role="tab"
                  aria-selected={view === v.id}
                  onClick={() => setView(v.id)}
                  className={cn("rounded px-3 py-1 text-sm", view === v.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  {v.label}{v.id === "pending" && pendingCount > 0 ? ` (${pendingCount})` : ""}
                </button>
              ))}
            </div>
            <Input aria-label="Search staff or client" placeholder="Search staff or client" className="w-56" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {loading && <p className="text-sm text-muted-foreground">Loading...</p>}
          {!loading && shown.length === 0 && (
            <p className="py-10 text-center text-sm text-muted-foreground">{view === "pending" ? "No requests waiting. New ones show up here straight away." : "No requests to show."}</p>
          )}
          {paged.rows.map((r) => (
            <article key={r.id} aria-label={`Request from ${r.caregivers?.name ?? "staff"}`} className={cn("grid gap-3 rounded-lg border p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]", r.status === "pending" && "border-amber-300")}>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className={r.kind === "new" ? "border-sky-300 bg-sky-50 text-sky-900" : "border-violet-300 bg-violet-50 text-violet-900"}>
                    {r.kind === "new" ? "New shift" : "Change"}
                  </Badge>
                  {r.past && <Badge variant="outline" className="border-orange-300 bg-orange-50 text-orange-900">Already worked</Badge>}
                  <Badge variant="outline" className={STATUS_TONE[r.status as RequestStatus]}>{STATUS_LABEL[r.status as RequestStatus]}</Badge>
                </div>
                <p className="font-medium">{r.caregivers?.name ?? "Staff member"}</p>
                <p className="text-sm">with {r.clients ? `${r.clients.first_name} ${r.clients.last_name}` : "a client"}</p>
                <p className="text-xs text-muted-foreground">Sent {formatWhen(r.created_at, org.timezone)}{r.updated_at > r.created_at && r.status === "pending" ? ` · updated ${formatWhen(r.updated_at, org.timezone)}` : ""}</p>
              </div>
              <div className="min-w-0 space-y-2">
                <RequestDetails r={r} tz={org.timezone} lookups={lookups} />
                {r.note && <p className="text-sm"><span className="text-muted-foreground">Note:</span> {r.note}</p>}
                <FundingBadge funding={r.funding} />
              </div>
              <div className="flex flex-col items-start gap-2 md:items-end">
                {r.status === "pending" ? (
                  <DecideButtons r={r} onDone={() => void load()} />
                ) : (
                  <p className="text-xs text-muted-foreground md:text-right">
                    {STATUS_LABEL[r.status as RequestStatus]} {r.decided_at ? formatWhen(r.decided_at, org.timezone) : ""}
                    {r.decision_note && <span className="block">{r.decision_note}</span>}
                  </p>
                )}
                {r.shift_id && (
                  <Button size="sm" variant="ghost" asChild>
                    <Link href={`/dashboard/scheduling?shift=${r.shift_id}`}><ExternalLink className="mr-1 h-4 w-4" />Open shift</Link>
                  </Button>
                )}
              </div>
            </article>
          ))}
          <Pager {...paged.pager} />
        </CardContent>
      </Card>
    </div>
  );
}
