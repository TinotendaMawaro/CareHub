"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle, Ban, Blend, Building2, BriefcaseBusiness, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CircleDollarSign, Clock3, Contact, Copy, EyeOff, FilePen, Filter, Gift, HeartHandshake, Home, Hourglass, Lock, Megaphone, Moon,
  LayoutTemplate, MoreHorizontal, MousePointerClick, Plus, Printer, Receipt, Repeat, Scissors, Search, SlidersHorizontal, UserRound, UserX, Users, X,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CopyRosterDialog, PublishDialog, ShiftPreview } from "@/components/scheduling/roster-publish";
import { BulkBar, BulkEditDialog, FindShiftsDialog, bulkEditable } from "@/components/scheduling/bulk-edit";
import { CostBadge, CostingStrip, RowCost } from "@/components/scheduling/costing-ui";
import { HousePlannerDialog } from "@/components/scheduling/house-planner";
import { ShiftTemplatesDialog } from "@/components/scheduling/shift-templates-dialog";
import { CancelShiftDialog } from "@/components/shifts/cancel-shift-dialog";
import CreateShiftsDialog from "@/components/shifts/create-shifts-dialog";
import ShiftDetailSheet from "@/components/shifts/shift-detail-sheet";
import { useCaregivers } from "@/hooks/use-caregivers";
import { useFacilities } from "@/hooks/use-facilities";
import { useClients } from "@/hooks/use-clients";
import { useOrganisation } from "@/hooks/use-organisation";
import { useRosterMeta } from "@/hooks/use-roster-meta";
import { shiftsVersion, useRosterInsights, type RosterInsights } from "@/hooks/use-roster-insights";
import { COST_LABEL, summarise } from "@/lib/costing";
import { useStaffTeams } from "@/hooks/use-staff-teams";
import { useShifts } from "@/hooks/use-shifts";
import { useShiftTypes } from "@/hooks/use-shift-types";
import { useToast } from "@/hooks/use-toast";
import { billingRpc } from "@/lib/billing-rpc";
import { isBookable, statusMeta } from "@/lib/client-lifecycle";
import { plainError } from "@/lib/document-files";
import { facilityApi, facilityTree, kindLabel, withSubs, type Closure } from "@/lib/facilities";
import { initials } from "@/lib/avatar";
import { formatTime, isoToZonedInput, money } from "@/lib/format";
import {
  EMPTY_FILTERS, STATUS_GROUPS, attentionReasons, clientsOf, filterCount, hhmm, layoutLanes, matchesFilters, rangeDays, rangeTitle,
  shiftHours, snapMinutes, staffShort, stepAnchor, workersOf,
  type BillingFilter, type PersonRef, type QuickFilter, type RangeKind, type ResourceMode, type RosterFilters,
} from "@/lib/roster";
import { parseRpcError, shiftRpc } from "@/lib/shift-rpc";
import { resolveShiftType } from "@/lib/shift-type";
import type { Shift } from "@/lib/types";
import { cn } from "@/lib/utils";
import { dayLabel } from "@/lib/week";

/* ------------------------------------------------------------------------------------------------
 * View state: kept for the browser session, so leaving and coming back keeps your place and filters.
 * ---------------------------------------------------------------------------------------------- */
type ViewState = {
  range: RangeKind;
  mode: ResourceMode;
  anchor: string;
  sort: "az" | "busiest";
  compact: boolean;
  expand: boolean;
  hideOpen: boolean;
  onlyRostered: boolean;
  /** Show cost, revenue and margin (for roles allowed to see it). */
  costing: boolean;
  filters: RosterFilters;
};
const OPEN = "__open";
const NO_SITE = "none";

const RANGES: { id: RangeKind; label: string; key: string }[] = [
  { id: "day", label: "Day", key: "D" },
  { id: "week", label: "Week", key: "W" },
  { id: "fortnight", label: "2 weeks", key: "F" },
  { id: "month", label: "Month", key: "M" },
];
const MODES: { id: ResourceMode; label: string; icon: React.ElementType }[] = [
  { id: "staff", label: "Staff", icon: UserRound },
  { id: "client", label: "Clients", icon: Users },
  { id: "site", label: "Facilities", icon: Building2 },
];

/* ------------------------------------------------------------------------------------------------
 * Shift colours. Status reads at a glance; anything that needs a person gets a rose edge and dot.
 * ---------------------------------------------------------------------------------------------- */
const TONE: Record<string, string> = {
  Scheduled: "bg-sky-50/90 text-sky-950 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-50 dark:ring-sky-900",
  Late: "bg-amber-50 text-amber-950 ring-amber-300 dark:bg-amber-950/40 dark:text-amber-50 dark:ring-amber-800",
  "In Progress": "bg-emerald-50 text-emerald-950 ring-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-50 dark:ring-emerald-800",
  Completed: "bg-slate-50 text-slate-700 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700",
  "No Show": "bg-rose-50 text-rose-900 ring-rose-300 dark:bg-rose-950/40 dark:text-rose-100 dark:ring-rose-900",
  cancelClient: "bg-amber-100/70 text-amber-900 ring-amber-300 dark:bg-amber-950/50 dark:text-amber-100",
  cancelUs: "bg-orange-50/70 text-orange-800 ring-orange-200 line-through decoration-orange-400/60 dark:bg-orange-950/30 dark:text-orange-200",
  approved: "bg-indigo-50 text-indigo-950 ring-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-50 dark:ring-indigo-900",
  billing: "bg-violet-50/80 text-violet-950 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-50 dark:ring-violet-900",
};
function toneOf(s: Shift) {
  if (s.status === "Cancelled") return (s.cancelledBy ?? (s.cancelPay ? "client" : "provider")) === "client" ? TONE.cancelClient : TONE.cancelUs;
  if (s.approvedAt) return TONE.approved;
  if (s.billing === "billing") return TONE.billing;
  return TONE[s.status] ?? TONE.Scheduled;
}
const LEGEND: [string, string][] = [
  ["Booked", TONE.Scheduled], ["Running late", TONE.Late], ["Happening now", TONE["In Progress"]], ["Finished", TONE.Completed],
  ["Approved", TONE.approved], ["No show", TONE["No Show"]], ["Cancelled, client billed", TONE.cancelClient], ["Cancelled, no charge", TONE.cancelUs],
  ["Billing only (nobody works it)", TONE.billing],
];
const DRAFT_BG = "repeating-linear-gradient(135deg, transparent 0 6px, rgba(100,116,139,0.10) 6px 12px)";
const movable = (s: Shift) => !s.approvedAt && !s.clockInTime && !["Cancelled", "Completed", "In Progress", "No Show"].includes(s.status);

type Row = { id: string; name: string; avatar?: string | null; sub?: string; kind: "staff" | "client" | "site" | "open"; note?: boolean; indent?: boolean; closures?: Closure[] };
const closedOn = (row: Row, day: string) => row.closures?.find((c) => c.starts_on <= day && c.ends_on >= day);
const CLOSED_BG = "bg-[repeating-linear-gradient(135deg,transparent_0_6px,hsl(var(--muted-foreground)/0.14)_6px_8px)]";

/* ================================================================================================ */

export function RosterBoard({ defaultMode = "staff", title = "Roster", description }: {
  defaultMode?: ResourceMode; title?: string; description?: string;
}) {
  const STORE = "carehub-roster-v2";
  const params = useSearchParams();
  const { org } = useOrganisation();
  const tz = org.timezone;
  const step = org.minuteInterval;
  const { toast } = useToast();
  const { shifts, loading } = useShifts();
  const { caregivers } = useCaregivers();
  const { clients } = useClients();
  const { types } = useShiftTypes();
  const { facilities } = useFacilities();
  const sites = useMemo(() => facilityTree(facilities), [facilities]);
  const [closures, setClosures] = useState<Closure[]>([]);
  const [linked, setLinked] = useState<{ clients: { site_id: string; client_id: string }[]; staff: { site_id: string; caregiver_id: string }[] }>({ clients: [], staff: [] });
  useEffect(() => {
    facilityApi.closures().then(setClosures).catch(() => {});
    facilityApi.people().then(setLinked).catch(() => {});
  }, []);
  const { teams, membersOf } = useStaffTeams();
  const today = isoToZonedInput(new Date(), tz).slice(0, 10);

  const [view, setView] = useState<ViewState>(() => ({
    range: "week", mode: defaultMode, anchor: today, sort: "az", compact: false, expand: false, hideOpen: false, onlyRostered: false, costing: false, filters: EMPTY_FILTERS,
  }));
  const restored = useRef(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORE) ?? "null") as Partial<ViewState> | null;
      if (saved) setView((v) => ({ ...v, ...saved, filters: { ...EMPTY_FILTERS, ...(saved.filters ?? {}) } }));
    } catch {}
    // links from the dashboard: ?rows=staff|client|site and ?show=unassigned; facility pages add ?site=
    const rows = params.get("rows");
    if (rows === "staff" || rows === "client" || rows === "site") setView((v) => ({ ...v, mode: rows }));
    if (params.get("show") === "unassigned") setView((v) => ({ ...v, filters: { ...v.filters, quick: "open" } }));
    const site = params.get("site");
    if (site) setView((v) => ({ ...v, filters: { ...EMPTY_FILTERS, sites: [site] } }));
    restored.current = true;
    // changeovers, late and no-show statuses are current when the roster opens
    void shiftRpc.runShiftClock().catch(() => {});
  }, [STORE]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!restored.current) return;
    try { sessionStorage.setItem(STORE, JSON.stringify(view)); } catch {}
  }, [view, STORE]);
  const set = <K extends keyof ViewState>(k: K, v: ViewState[K]) => setView((s) => ({ ...s, [k]: v }));
  // Day view hours: kept in this browser across visits and sign-ins.
  const [dayHours, setDayHoursState] = useState<DayHours>(DEFAULT_DAY_HOURS);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(DAY_HOURS_KEY) ?? "null") as DayHours | null;
      if (saved && ["fit", "custom", "full"].includes(saved.mode)) setDayHoursState({ ...DEFAULT_DAY_HOURS, ...saved });
    } catch {}
  }, []);
  const setDayHours = (h: DayHours) => { setDayHoursState(h); try { localStorage.setItem(DAY_HOURS_KEY, JSON.stringify(h)); } catch {} };
  const setFilters = (f: Partial<RosterFilters>) => setView((s) => ({ ...s, filters: { ...s.filters, ...f } }));

  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [create, setCreate] = useState<{ date: string; clientIds?: string[]; workerIds?: string[]; siteId?: string; times?: { start: string; end: string }; templateId?: string; kind?: "office" } | null>(null);
  // bulk edit: pick shifts on the board (or find them by criteria), then change them in one go
  const [bulk, setBulk] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [finding, setFinding] = useState(false);
  const [bulkEditing, setBulkEditing] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  // Keyboard: left/right to move, T for today, D W F M for the view.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || !t || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) return;
      if (document.querySelector("[role=dialog]")) return;
      if (e.key === "Escape") { setBulk(false); setSelected(new Set()); return; }
      if (e.key === "ArrowLeft") setView((v) => ({ ...v, anchor: stepAnchor(v.range, v.anchor, -1) }));
      else if (e.key === "ArrowRight") setView((v) => ({ ...v, anchor: stepAnchor(v.range, v.anchor, 1) }));
      else if (e.key.toLowerCase() === "t") setView((v) => ({ ...v, anchor: today }));
      else {
        const r = RANGES.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
        if (r) setView((v) => ({ ...v, range: r.id }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [today]);

  const days = useMemo(() => rangeDays(view.range, view.anchor), [view.range, view.anchor]);
  const typeOf = useCallback((s: Shift) => resolveShiftType(s, types).id, [types]);
  const inRange = useMemo(() => shifts.filter((s) => s.date >= days[0] && s.date <= days[days.length - 1]), [shifts, days]);
  const insights = useRosterInsights(days[0], days[days.length - 1], useMemo(() => shiftsVersion(inRange), [inRange]), view.costing);
  const overlapping = useMemo(() => new Set(insights.overlaps.keys()), [insights.overlaps]);
  // Choosing a facility includes the units inside it.
  const siteIds = useMemo(() => [...new Set(view.filters.sites.flatMap((id) => (id === NO_SITE ? [id] : withSubs(facilities, id))))], [view.filters.sites, facilities]);
  // Which shifts lack a fund is worked out by the database, only when someone asks.
  const funding = view.filters.funding ?? "all";
  const [unfunded, setUnfunded] = useState<Set<string> | null>(null);
  const version = useMemo(() => shiftsVersion(inRange), [inRange]);
  const firstDay = days[0], lastDay = days[days.length - 1];
  useEffect(() => {
    if (funding === "all") { setUnfunded(null); return; }
    let live = true;
    billingRpc.unfunded(firstDay, lastDay).then(
      (r) => live && setUnfunded(new Set(r.map((x) => x.shift_id))),
      (e) => {
        if (!live) return;
        setView((v) => ({ ...v, filters: { ...v.filters, funding: "all" } }));
        toast({ title: "Could not check funding", description: plainError(e), variant: "destructive" });
      },
    );
    return () => { live = false; };
  }, [funding, firstDay, lastDay, version, toast]);
  const visible = useMemo(() => inRange.filter((s) => matchesFilters(s, { ...view.filters, sites: siteIds }, typeOf, membersOf, {
    overlapping, unfunded: unfunded ?? undefined, costState: view.costing && insights.costs ? (id) => insights.costs?.get(id)?.state : undefined,
  })), [inRange, view.filters, siteIds, typeOf, membersOf, overlapping, unfunded, view.costing, insights.costs]);
  const meta = useRosterMeta(useMemo(() => visible.map((s) => s.id), [visible]));

  const staffName = useMemo(() => new Map(caregivers.map((c) => [c.id, c.name])), [caregivers]);
  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);
  const clientName = (id: string) => clientById.get(id)?.fullName ?? "Client";
  const hasNote = (id: string) => !!clientById.get(id)?.notes?.trim();
  const siteName = useMemo(() => new Map(sites.map((s) => [s.id, s.name])), [sites]);

  const filtering = filterCount(view.filters) > 0;

  /* rows for the resource views ------------------------------------------------------------------ */
  const rows: Row[] = useMemo(() => {
    let base: Row[];
    if (view.mode === "staff") base = caregivers.map((c) => ({ id: c.id, name: c.name, avatar: c.profilePictureUrl ?? null, kind: "staff" as const }));
    else if (view.mode === "client") {
      // Clients who are not active stay on the roster only for the dates they still have shifts.
      const booked = new Set(visible.flatMap(clientsOf));
      base = clients.filter((c) => isBookable(c) || booked.has(c.id)).map((c) => ({
        id: c.id, name: c.fullName, avatar: c.profilePictureUrl || null, kind: "client" as const, note: hasNote(c.id),
        sub: isBookable(c) ? undefined : c.archivedAt ? "Archived" : statusMeta(c.status).label,
      }));
    }
    else base = [...sites.map((f) => ({ id: f.id, name: f.name, sub: kindLabel(f.kind), kind: "site" as const, indent: f.sub, closures: closures.filter((c) => c.site_id === f.id || c.site_id === f.parent_id) })), { id: NO_SITE, name: "No facility", sub: "Home visits and community", kind: "site" as const }];

    const keyOf = (s: Shift) => (view.mode === "staff" ? workersOf(s) : view.mode === "client" ? clientsOf(s) : [s.siteId ?? NO_SITE]);
    const count = new Map<string, number>();
    for (const s of visible) for (const k of keyOf(s)) count.set(k, (count.get(k) ?? 0) + 1);
    const chosen = new Set(view.filters.people.filter((p) => p.kind === view.mode).map((p) => p.id));
    // picking a team keeps its members' rows on the staff view even when they have nothing on
    if (view.mode === "staff") for (const p of view.filters.people) if (p.kind === "team") (membersOf[p.id] ?? []).forEach((m) => chosen.add(m));
    // Filtered to a facility, everyone who belongs there is shown, with or without a shift.
    if (view.mode === "site") siteIds.forEach((id) => chosen.add(id));
    if (view.mode === "client") linked.clients.forEach((x) => siteIds.includes(x.site_id) && chosen.add(x.client_id));
    if (view.mode === "staff") linked.staff.forEach((x) => siteIds.includes(x.site_id) && chosen.add(x.caregiver_id));
    const term = q.trim().toLowerCase();
    let list = base.filter((r) => !term || r.name.toLowerCase().includes(term));
    // with filters on (or "only rostered"), rows with nothing to show are hidden, except people you picked
    if (filtering || view.onlyRostered) list = list.filter((r) => count.has(r.id) || chosen.has(r.id));
    list.sort((a, b) => (view.sort === "busiest" ? (count.get(b.id) ?? 0) - (count.get(a.id) ?? 0) : 0) || (view.mode === "site" ? 0 : a.name.localeCompare(b.name))); // facilities stay in their own order, units under their parent
    const openCount = visible.filter((s) => staffShort(s) > 0).length;
    const showOpen = view.mode === "staff" && !view.hideOpen;
    return showOpen ? [{ id: OPEN, name: "Unassigned shifts", sub: openCount ? `${openCount} unassigned` : "Every shift is assigned", kind: "open" as const }, ...list] : list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.mode, view.sort, view.onlyRostered, view.hideOpen, view.filters.people, caregivers, clients, sites, closures, linked, siteIds, visible, q, filtering, membersOf]);

  /** rowId -> shifts in the view, sorted by start */
  const byRow = useMemo(() => {
    const m = new Map<string, Shift[]>();
    const put = (k: string, s: Shift) => m.set(k, [...(m.get(k) ?? []), s]);
    for (const s of visible) {
      if (view.mode === "staff") {
        if (staffShort(s) > 0) put(OPEN, s);
        workersOf(s).forEach((w) => put(w, s));
      } else if (view.mode === "client") clientsOf(s).forEach((c) => put(c, s));
      else put(s.siteId ?? NO_SITE, s);
    }
    for (const list of m.values()) list.sort((a, b) => a.startTime.localeCompare(b.startTime));
    return m;
  }, [visible, view.mode]);

  /** What a chip says, depending on whose row it sits in. */
  const who = (s: Shift, row: Row | null) => {
    const ws = workersOf(s).map((w) => staffName.get(w) ?? "Staff");
    const cs = clientsOf(s).map(clientName);
    if (s.kind === "office") return row?.kind === "staff" || row?.kind === "open" ? "Office shift" : `Office · ${ws.length ? ws.join(", ") : "unassigned"}`;
    if (s.billing === "billing") return row?.kind === "client" ? "Billing" : `${cs.join(", ")} · billing`;
    if (!row) return `${cs.join(", ")}${ws.length ? ` · ${ws.join(", ")}` : " · unassigned"}`;
    if (row.kind === "client") return ws.length ? ws.join(", ") : "Unassigned";
    if (row.kind === "site") return `${cs.join(", ")} · ${ws.length ? ws.join(", ") : "unassigned"}`;
    const short = staffShort(s);
    return cs.join(", ") + (row.kind === "open" && ws.length ? ` (needs ${short} more)` : "");
  };

  /* moving shifts (drag between people or days, and resizing on the timeline) ------------------- */
  async function move(s: Shift, fromRow: string, toRow: string, toDay: string, times?: { start: string; end: string }) {
    if (!movable(s)) {
      toast({ title: "This shift can't be moved", description: "It has started, finished, been approved or cancelled.", variant: "destructive" });
      return;
    }
    if (fromRow !== toRow && view.mode === "client") {
      toast({ title: "Open the shift to change its client", description: "Dragging here only changes the day, so billing never changes by accident." });
      return;
    }
    if (view.mode === "staff" && fromRow !== toRow && toRow !== OPEN && workersOf(s).includes(toRow)) {
      toast({ title: `${staffName.get(toRow)} is already on this shift` });
      return;
    }
    setBusyId(s.id);
    try {
      if (toDay !== s.date || times) {
        const st = times?.start ?? isoToZonedInput(s.startTime, tz).slice(11, 16);
        const en = times?.end ?? isoToZonedInput(s.endTime, tz).slice(11, 16);
        await shiftRpc.reschedule(s.id, st, en, "this", toDay);
      }
      if (fromRow !== toRow && view.mode === "site") {
        await facilityApi.setShiftSite([s.id], toRow === NO_SITE ? null : toRow, true);
      } else if (fromRow !== toRow) {
        if (fromRow !== OPEN) await shiftRpc.removeWorker(s.id, fromRow);
        if (toRow !== OPEN) {
          try {
            await shiftRpc.addWorker(s.id, toRow);
          } catch (e) {
            if (fromRow !== OPEN) await shiftRpc.addWorker(s.id, fromRow).catch(() => {});
            throw e;
          }
        }
      }
      const l = dayLabel(toDay);
      toast({
        title: "Shift updated",
        description: [
          toDay !== s.date ? `Moved to ${l.weekday} ${l.day} ${l.month}` : "",
          times ? `${times.start}-${times.end}` : "",
          fromRow !== toRow ? view.mode === "site" ? `Now at ${toRow === NO_SITE ? "no facility" : siteName.get(toRow)}` : (toRow === OPEN ? "Now unassigned" : `Now with ${staffName.get(toRow)}`) : "",
        ].filter(Boolean).join(" · "),
      });
    } catch (e) {
      const { code, message } = parseRpcError(e);
      toast({ title: code === "worker_clash" ? "Double booking" : "Could not move the shift", description: message, variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  }

  const newShift = (row: Row | null, date: string, times?: { start: string; end: string }) =>
    setCreate({
      date, times,
      ...(row?.kind === "staff" ? { workerIds: [row.id] } : {}),
      ...(row?.kind === "client" ? { clientIds: [row.id] } : {}),
      ...(row?.kind === "site" ? (row.id !== NO_SITE ? { siteId: row.id } : {}) : houseSite ? { siteId: houseSite } : {}),
    });

  /* insights ------------------------------------------------------------------------------------- */
  const live = visible.filter((s) => s.status !== "Cancelled");
  // staff hours: billing-only shifts are invoice lines, nobody works them
  const totalHours = live.filter((s) => s.billing !== "billing").reduce((a, s) => a + shiftHours(s), 0);
  const cancellable = visible.filter((s) => s.status !== "Cancelled" && !s.approvedAt && !s.clockInTime && !["Completed", "In Progress"].includes(s.status));
  const houseSite = view.filters.sites.length === 1 && view.filters.sites[0] !== NO_SITE ? view.filters.sites[0] : null;
  const openShifts = visible.filter((s) => staffShort(s) > 0).length;
  const attention = visible.filter((s) => attentionReasons(s).length > 0).length;
  const billed = visible.reduce((a, s) => a + (meta.billed[s.id] ?? 0), 0);
  const staffOn = new Set(live.flatMap(workersOf)).size;

  const drafts = visible.filter((s) => s.published === false && s.status !== "Cancelled");
  const describe = (s: Shift) => ({
    staff: workersOf(s).map((w) => staffName.get(w) ?? "Staff"),
    clients: clientsOf(s).map(clientName),
    site: s.siteId ? siteName.get(s.siteId) ?? null : null,
  });
  // what the copy dialog can narrow to: the people picked in the filter (teams count as their members)
  const pickedClients = view.filters.people.filter((p) => p.kind === "client").map((p) => p.id);
  const pickedStaff = [...new Set(view.filters.people.flatMap((p) => (p.kind === "staff" ? [p.id] : p.kind === "team" ? membersOf[p.id] ?? [] : [])))];
  const pickedLabel = view.filters.people.length
    ? view.filters.people.map((p) => (p.kind === "staff" ? staffName.get(p.id) : p.kind === "client" ? clientName(p.id) : teams.find((t) => t.id === p.id)?.name)).filter(Boolean).join(", ")
    : null;
  const periodName = view.range === "fortnight" ? "fortnight" : view.range;

  const toggleSel = (id: string) => setSelected((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const chipProps: ChipCtx = {
    tz, compact: view.compact, types, meta, hasNote, busyId, onOpen: setOpenId, describe, insights,
    staffName: (id: string) => staffName.get(id) ?? "Staff", showCost: view.costing,
    selecting: bulk, selected, onToggle: toggleSel,
  };
  const costSummary = useMemo(() => summarise(visible.map((s) => insights.costs?.get(s.id))), [visible, insights.costs]);
  const byId = useMemo(() => new Map(shifts.map((s) => [s.id, s])), [shifts]);
  const describeBulk = (id: string) => {
    const s = byId.get(id);
    if (!s) return null;
    const d = describe(s);
    return { when: `${formatTime(s.startTime, tz)}-${formatTime(s.endTime, tz)}`, what: [s.kind === "office" ? "Office shift" : d.clients.join(", "), d.staff.length ? d.staff.join(", ") : "Unassigned"].join(" · ") };
  };

  return (
    <div className="space-y-4">
      {/* heading */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>
          <p className="text-sm text-muted-foreground">{description ?? `Plan the ${view.range === "fortnight" ? "fortnight" : view.range} by staff, client or facility. Drag to reassign, click to edit.`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant={view.costing ? "default" : "outline"} onClick={() => set("costing", !view.costing)} aria-pressed={view.costing}
            title="Show cost, revenue and margin on the roster"><CircleDollarSign className="mr-1.5 h-4 w-4" />Costing</Button>
          <Button variant={bulk ? "default" : "outline"} aria-pressed={bulk} onClick={() => { setBulk(!bulk); setSelected(new Set()); }}
            title="Pick several shifts and change them together"><MousePointerClick className="mr-1.5 h-4 w-4" />Bulk edit</Button>
          {view.range !== "month" && (
            <Button variant="outline" onClick={() => setCopying(true)} title={`Copy this ${periodName} to another ${periodName}`}><Copy className="mr-1.5 h-4 w-4" />Copy {periodName}</Button>
          )}
          {drafts.length > 0 ? (
            <Button variant="secondary" onClick={() => setPublishing(true)} className="border border-primary/30 bg-primary/10 text-primary hover:bg-primary/15">
              <Megaphone className="mr-1.5 h-4 w-4" />Publish {drafts.length}
            </Button>
          ) : org.draftRostering ? (
            <span className="flex h-10 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4 text-emerald-600" />All published</span>
          ) : null}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="icon" aria-label="More roster actions"><MoreHorizontal className="h-4 w-4" /></Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-1.5">
              <button type="button" onClick={() => setTemplatesOpen(true)} className="flex w-full items-start gap-2.5 rounded-md p-2 text-left hover:bg-muted">
                <LayoutTemplate className="mt-0.5 h-4 w-4 text-primary" />
                <span><span className="block text-sm font-medium">Shift templates</span><span className="block text-xs text-muted-foreground">Saved setups for shifts you roster again and again</span></span>
              </button>
              <button type="button" onClick={() => setPlanning(true)} className="flex w-full items-start gap-2.5 rounded-md p-2 text-left hover:bg-muted">
                <Home className="mt-0.5 h-4 w-4 text-primary" />
                <span><span className="block text-sm font-medium">Plan a house</span><span className="block text-xs text-muted-foreground">Shared living or respite: billing and care cover in one go</span></span>
              </button>
              <button type="button" disabled={cancellable.length === 0} onClick={() => setCancelling(true)} className="flex w-full items-start gap-2.5 rounded-md p-2 text-left hover:bg-muted disabled:opacity-50">
                <Ban className="mt-0.5 h-4 w-4 text-orange-600" />
                <span><span className="block text-sm font-medium">Cancel {cancellable.length} shift{cancellable.length === 1 ? "" : "s"} in view</span><span className="block text-xs text-muted-foreground">{filtering ? "The filtered shifts" : "Everything"} in {rangeTitle(view.range, view.anchor)} that hasn&apos;t started</span></span>
              </button>
            </PopoverContent>
          </Popover>
          <div className="flex">
            <Button onClick={() => newShift(null, days.includes(today) ? today : days[0])} className={cn("shadow-sm", org.officeShifts && "rounded-r-none")}><Plus className="mr-1 h-4 w-4" />New shift</Button>
            {org.officeShifts && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button className="rounded-l-none border-l border-primary-foreground/25 px-2 shadow-sm" aria-label="More kinds of shift"><ChevronDown className="h-4 w-4" /></Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-72 p-1.5">
                  <button type="button" onClick={() => setCreate({ date: days.includes(today) ? today : days[0] })} className="flex w-full items-start gap-2.5 rounded-md p-2 text-left hover:bg-muted">
                    <Users className="mt-0.5 h-4 w-4 text-primary" /><span><span className="block text-sm font-medium">Client shift</span><span className="block text-xs text-muted-foreground">Care for one or more clients</span></span>
                  </button>
                  <button type="button" onClick={() => setCreate({ date: days.includes(today) ? today : days[0], kind: "office" })} className="flex w-full items-start gap-2.5 rounded-md p-2 text-left hover:bg-muted">
                    <BriefcaseBusiness className="mt-0.5 h-4 w-4 text-primary" /><span><span className="block text-sm font-medium">Office shift</span><span className="block text-xs text-muted-foreground">Training, admin or meetings: paid, never billed, clocked automatically</span></span>
                  </button>
                </PopoverContent>
              </Popover>
            )}
          </div>
        </div>
      </div>

      {/* toolbar */}
      <div className="sticky top-0 z-20 -mx-1 rounded-2xl border bg-card/80 p-2 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-card/70">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-xl border bg-background p-0.5">
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Previous" title="Previous (←)" onClick={() => set("anchor", stepAnchor(view.range, view.anchor, -1))}><ChevronLeft className="h-4 w-4" /></Button>
            <Button variant="ghost" size="sm" className="h-8 px-2.5" title="Today (T)" onClick={() => set("anchor", today)}>Today</Button>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Next" title="Next (→)" onClick={() => set("anchor", stepAnchor(view.range, view.anchor, 1))}><ChevronRight className="h-4 w-4" /></Button>
          </div>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" className="h-9 gap-2 px-2 text-base font-semibold tabular-nums" aria-label={`Jump to a date. Showing ${rangeTitle(view.range, view.anchor)}`}>
                <CalendarDays className="h-4 w-4 text-primary" />{rangeTitle(view.range, view.anchor)}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar
                mode="single"
                weekStartsOn={1}
                selected={new Date(`${view.anchor}T12:00:00`)}
                defaultMonth={new Date(`${view.anchor}T12:00:00`)}
                onSelect={(d) => d && set("anchor", `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)}
                initialFocus
              />
            </PopoverContent>
          </Popover>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {view.range === "day" && <DayHoursMenu value={dayHours} onChange={setDayHours} />}
            <Segmented label="Time range" value={view.range} onChange={(v) => set("range", v as RangeKind)}
              options={RANGES.map((r) => ({ id: r.id, label: r.label, title: `${r.label} (${r.key})` }))} />
            {view.range !== "month" && (
              <Segmented label="Rows" value={view.mode} onChange={(v) => set("mode", v as ResourceMode)}
                options={MODES.map((m) => ({ id: m.id, label: m.label, icon: m.icon }))} />
            )}
            <FilterPanel filters={view.filters} onChange={setFilters} onClear={() => set("filters", EMPTY_FILTERS)}
              caregivers={caregivers.map((c) => ({ id: c.id, name: c.name }))} clients={clients.map((c) => ({ id: c.id, name: c.fullName }))}
              teams={teams.map((t) => ({ id: t.id, name: `${t.name} (${t.members.length})` }))}
              types={types} sites={sites.map((s) => ({ id: s.id, name: s.name }))} />
            <ViewMenu view={view} set={set} />
          </div>
        </div>

        {/* filter pills */}
        {filtering && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs">
            <span className="text-muted-foreground">Showing only:</span>
            {view.filters.quick !== "all" && <Pill onRemove={() => setFilters({ quick: "all" })}>{view.filters.quick === "open" ? "Unassigned shifts" : "Needs attention"}</Pill>}
            {view.filters.people.map((p) => (
              <Pill key={`${p.kind}:${p.id}`} onRemove={() => setFilters({ people: view.filters.people.filter((x) => !(x.kind === p.kind && x.id === p.id)) })}>
                {p.kind === "staff" ? `Staff: ${staffName.get(p.id) ?? "?"}` : p.kind === "client" ? `Client: ${clientName(p.id)}` : `Team: ${teams.find((t) => t.id === p.id)?.name ?? "?"}`}
              </Pill>
            ))}
            {view.filters.statuses.map((id) => <Pill key={id} onRemove={() => setFilters({ statuses: view.filters.statuses.filter((x) => x !== id) })}>Status: {STATUS_GROUPS.find((g) => g.id === id)?.label}</Pill>)}
            {view.filters.types.map((id) => <Pill key={id} onRemove={() => setFilters({ types: view.filters.types.filter((x) => x !== id) })}>Type: {types.find((t) => t.id === id)?.name ?? "?"}</Pill>)}
            {view.filters.sites.map((id) => <Pill key={id} onRemove={() => setFilters({ sites: view.filters.sites.filter((x) => x !== id) })}>Facility: {id === NO_SITE ? "No facility" : siteName.get(id) ?? "?"}</Pill>)}
            {view.filters.billing && view.filters.billing !== "all" && <Pill onRemove={() => setFilters({ billing: "all" })}>{view.filters.billing === "work" ? "Hiding billing shifts" : "Billing shifts only"}</Pill>}
            {view.filters.overlap && view.filters.overlap !== "all" && <Pill onRemove={() => setFilters({ overlap: "all" })}>{view.filters.overlap === "only" ? "Double-booked only" : "Hiding double bookings"}</Pill>}
            {view.filters.kind && view.filters.kind !== "all" && <Pill onRemove={() => setFilters({ kind: "all" })}>{view.filters.kind === "office" ? "Office shifts only" : "Client shifts only"}</Pill>}
            {view.filters.funding && view.filters.funding !== "all" && <Pill onRemove={() => setFilters({ funding: "all" })}>{view.filters.funding === "unfunded" ? "Without a fund" : "Funded only"}</Pill>}
            {(view.filters.cost ?? []).map((c) => <Pill key={c} onRemove={() => setFilters({ cost: (view.filters.cost ?? []).filter((x) => x !== c) })}>{COST_LABEL[c as keyof typeof COST_LABEL] ?? c}{view.costing ? "" : " (turn on Costing)"}</Pill>)}
            <button type="button" className="ml-1 font-medium text-primary hover:underline" onClick={() => set("filters", EMPTY_FILTERS)}>Clear all</button>
          </div>
        )}
      </div>

      {/* insights */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Insight label="Shifts" value={String(live.length)} hint={`${visible.length - live.length} cancelled`} />
        <Insight label="Staff hours" value={totalHours.toFixed(1)} hint={`${staffOn} staff rostered`} />
        <Insight label="Unassigned shifts" value={String(openShifts)} tone={openShifts ? "warn" : "ok"} active={view.filters.quick === "open"}
          onClick={() => setFilters({ quick: view.filters.quick === "open" ? "all" : "open" })} hint={openShifts ? "Click to show them" : "Every shift is assigned"} />
        <Insight label="Needs attention" value={String(attention)} tone={attention ? "bad" : "ok"} active={view.filters.quick === "attention"}
          onClick={() => setFilters({ quick: view.filters.quick === "attention" ? "all" : "attention" })} hint={attention ? "Unassigned, unpriced or unconfirmed" : "Nothing to fix"} />
        <Insight label="Billed (ex GST)" value={meta.ready ? money(billed) : "..."} hint="From priced shifts in view" />
        <Insight label="Double-booked" value={String(visible.filter((s) => overlapping.has(s.id)).length)} tone={visible.some((s) => overlapping.has(s.id)) ? "warn" : "ok"}
          active={view.filters.overlap === "only"} onClick={() => setFilters({ overlap: view.filters.overlap === "only" ? "all" : "only" })}
          hint={org.allowStaffOverlap ? "Allowed for your account; click to see them" : "Shifts where someone overlaps"} />
      </div>
      {view.costing && (
        <CostingStrip summary={costSummary} access={insights.access} lowPct={insights.lowPct} lossPct={insights.lossPct} error={insights.costingError}
          active={view.filters.cost ?? []} onToggle={(st) => setFilters({ cost: (view.filters.cost ?? []).includes(st) ? (view.filters.cost ?? []).filter((x) => x !== st) : [...(view.filters.cost ?? []), st] })} />
      )}

      {/* the board */}
      <TooltipProvider delayDuration={450} skipDelayDuration={150}>
      <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
        {loading ? (
          <div className="p-10 text-center text-muted-foreground">Loading the roster...</div>
        ) : view.range === "month" ? (
          <MonthView days={days} anchor={view.anchor} today={today} shifts={visible} expand={view.expand} who={(s) => who(s, null)}
            onDay={(d) => setView((v) => ({ ...v, range: "day", anchor: d }))} onNew={(d) => newShift(null, d)} chip={chipProps} />
        ) : (
          <>
            <div className="flex items-center gap-2 border-b px-3 py-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="h-8 w-56 pl-8" placeholder={`Find ${view.mode === "staff" ? "staff" : view.mode === "client" ? "a client" : "a facility"}`} aria-label="Find a row" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <span className="text-xs text-muted-foreground">{rows.filter((r) => r.kind !== "open").length} {view.mode === "staff" ? "staff" : view.mode === "client" ? "clients" : "facilities"}</span>
            </div>
            {view.range === "day" ? (
              <DayView day={days[0]} today={today} rows={rows} byRow={byRow} tz={tz} step={step} who={who} move={move} onNew={newShift} chip={chipProps}
                hoursPref={dayHours} onShowAll={() => setDayHours({ ...dayHours, mode: "full" })} />
            ) : (
              <GridView days={days} today={today} rows={rows} byRow={byRow} mode={view.mode} expand={view.expand} who={who} move={move}
                onNew={newShift} onDay={(d) => setView((v) => ({ ...v, range: "day", anchor: d }))} anchor={view.anchor} chip={chipProps} visible={visible} />
            )}
            {rows.length === 0 && <div className="p-10 text-center text-sm text-muted-foreground">{q ? "No one matches that search." : "Nothing matches these filters."}</div>}
          </>
        )}
      </div>
      </TooltipProvider>

      {/* legend */}
      <details className="group rounded-xl border bg-card/60 px-3 py-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none font-medium text-foreground/80">Colours, icons and shortcuts</summary>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5">
          {LEGEND.map(([k, cls]) => <span key={k} className="flex items-center gap-1.5"><span className={cn("h-3.5 w-6 rounded ring-1", cls)} />{k}</span>)}
          <span className="flex items-center gap-1.5"><span className="h-3.5 w-6 rounded border border-dashed border-slate-400" style={{ backgroundImage: DRAFT_BG }} />Draft (staff can't see it yet)</span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-rose-500" />Needs attention</span>
          <span className="flex items-center gap-1"><Repeat className="h-3 w-3" />Repeats</span>
          <span className="flex items-center gap-1"><Scissors className="h-3 w-3" />Billed in parts</span>
          <span className="flex items-center gap-1"><Lock className="h-3 w-3" />Approved</span>
          <span className="flex items-center gap-1"><EyeOff className="h-3 w-3" />Office note on the client</span>
          <span className="flex items-center gap-1"><Hourglass className="h-3 w-3" />Waiting for staff to confirm</span>
          <span className="flex items-center gap-1"><Moon className="h-3 w-3" />Sleepover</span>
          <span className="flex items-center gap-1"><Gift className="h-3 w-3" />Bonus</span>
          <span className="flex items-center gap-1"><Receipt className="h-3 w-3" />Billing only</span>
          <span className="flex items-center gap-1"><HeartHandshake className="h-3 w-3" />Care cover (not billed)</span>
          <span className="flex items-center gap-1"><Blend className="h-3 w-3 text-orange-600" />Someone is double-booked</span>
          <span className="flex items-center gap-1"><BriefcaseBusiness className="h-3 w-3" />Office shift (no client, clocked automatically)</span>
          {org.showTypeTags && types.map((t) => <span key={t.id} className="flex items-center gap-1.5"><span className="h-1.5 w-4 rounded-full" style={{ background: t.colour }} />{t.name}</span>)}
        </div>
        <p className="mt-2">Keys: ← → move, T today, D W F M change the view, Esc leaves bulk edit. Day view: drag across a row to add a shift, drag a shift&apos;s edge to change its times.</p>
      </details>

      <ShiftDetailSheet shiftId={openId} onClose={() => setOpenId(null)} />
      {bulk && (
        <BulkBar count={selected.size} onFind={() => setFinding(true)} onClear={() => setSelected(new Set())}
          onEdit={() => setBulkEditing(true)} onDone={() => { setBulk(false); setSelected(new Set()); }} />
      )}
      {finding && (
        <FindShiftsDialog open onClose={() => setFinding(false)} shifts={shifts} from={days[0]} to={days[days.length - 1]}
          staff={caregivers.map((c) => ({ id: c.id, name: c.name }))} clients={clients.map((c) => ({ id: c.id, name: c.fullName }))}
          types={types.map((t) => ({ id: t.id, name: t.name }))} sites={sites.map((s) => ({ id: s.id, name: s.name }))}
          teams={teams.map((t) => ({ id: t.id, name: t.name }))} membersOf={membersOf} typeOf={typeOf}
          onSelect={(ids) => setSelected(new Set(ids))} />
      )}
      <BulkEditDialog open={bulkEditing} onClose={() => setBulkEditing(false)} ids={[...selected]}
        staff={caregivers.map((c) => ({ id: c.id, name: c.name }))} clients={clients.map((c) => ({ id: c.id, name: c.fullName }))}
        types={types.map((t) => ({ id: t.id, name: t.name }))} describe={describeBulk} allowOverlap={org.allowStaffOverlap}
        onDone={() => setSelected(new Set())} />
      <PublishDialog open={publishing} onClose={() => setPublishing(false)} drafts={drafts} staffName={(id) => staffName.get(id) ?? "Staff"}
        rangeLabel={`${rangeTitle(view.range, view.anchor)}${filtering ? ", filtered" : ""}`} />
      <CopyRosterDialog open={copying} onClose={() => setCopying(false)} from={days[0]} to={days[days.length - 1]} periodName={periodName}
        filterClients={pickedClients} filterStaff={pickedStaff} filterLabel={pickedLabel}
        onCopied={(target) => set("anchor", target)} />
      <HousePlannerDialog open={planning} onClose={() => setPlanning(false)} from={days[0]} to={days[days.length - 1]} today={today} siteId={houseSite}
        onPlanned={(d) => { if (!days.includes(d)) set("anchor", d); }} />
      <CancelShiftDialog open={cancelling} count={cancellable.length} onOpenChange={setCancelling}
        summary={`Every shift in ${rangeTitle(view.range, view.anchor)}${filtering ? " that matches your filters" : ""} that hasn't started. Started, finished or approved shifts are left as they are.`}
        onConfirm={async (c) => {
          try {
            const n = await shiftRpc.cancel(cancellable.map((s) => s.id), c.reason, c.by, { ndisReason: c.ndisReason, notify: c.notify });
            toast({ title: `${n} shift${n === 1 ? "" : "s"} cancelled`, description: c.by === "client" ? "The client is billed and staff are paid." : "No charge, no pay." });
            setCancelling(false);
          } catch (e) {
            toast({ title: "Could not cancel", description: parseRpcError(e).message, variant: "destructive" });
          }
        }} />
      {create && (
        <CreateShiftsDialog key={JSON.stringify(create)} isOpen onClose={() => setCreate(null)}
          defaults={{ date: create.date, clientIds: create.clientIds, workerIds: create.workerIds, siteId: create.siteId, times: create.times, templateId: create.templateId, kind: create.kind }} />
      )}
      <ShiftTemplatesDialog open={templatesOpen} onClose={() => setTemplatesOpen(false)}
        onUse={(t) => { setTemplatesOpen(false); setCreate({ date: days.includes(today) ? today : days[0], templateId: t.id }); }}
        onNew={() => { setTemplatesOpen(false); setCreate({ date: days.includes(today) ? today : days[0] }); }} />
    </div>
  );
}

/* ================================================================================================
 * Small building blocks
 * ============================================================================================== */

function Segmented({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void;
  options: { id: string; label: string; title?: string; icon?: React.ElementType }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-xl border bg-muted/50 p-0.5">
      {options.map((o) => {
        const on = o.id === value;
        const Icon = o.icon;
        return (
          <button key={o.id} type="button" role="radio" aria-checked={on} title={o.title} onClick={() => onChange(o.id)}
            className={cn("flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-all",
              on ? "bg-card text-foreground shadow-sm ring-1 ring-border" : "text-muted-foreground hover:text-foreground")}>
            {Icon && <Icon className="h-3.5 w-3.5" />}<span className={cn(Icon && "hidden sm:inline")}>{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function Pill({ children, onRemove }: { children: React.ReactNode; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-primary/20 bg-primary/5 py-0.5 pl-2.5 pr-1 font-medium text-foreground">
      {children}
      <button type="button" onClick={onRemove} aria-label={`Remove filter ${typeof children === "string" ? children : ""}`} className="rounded-full p-0.5 hover:bg-primary/15"><X className="h-3 w-3" /></button>
    </span>
  );
}

function Insight({ label, value, hint, tone, active, onClick }: {
  label: string; value: string; hint?: string; tone?: "ok" | "warn" | "bad"; active?: boolean; onClick?: () => void;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp type={onClick ? "button" : undefined} onClick={onClick} aria-pressed={onClick ? !!active : undefined}
      className={cn("relative overflow-hidden rounded-xl border bg-card p-3 text-left shadow-sm transition-all",
        onClick && "hover:-translate-y-px hover:shadow-md", active && "ring-2 ring-primary")}>
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-0.5",
        tone === "bad" ? "bg-rose-500" : tone === "warn" ? "bg-amber-500" : tone === "ok" ? "bg-emerald-500" : "bg-primary/40")} />
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="truncate text-[11px] text-muted-foreground">{hint}</p>}
    </Comp>
  );
}

type DayHours = { mode: "fit" | "custom" | "full"; start: number; end: number };
const DAY_HOURS_KEY = "carehub-day-hours";
const DEFAULT_DAY_HOURS: DayHours = { mode: "fit", start: 7 * 60, end: 19 * 60 };
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Which hours the day timeline shows. */
function DayHoursMenu({ value, onChange }: { value: DayHours; onChange: (h: DayHours) => void }) {
  const [start, setStart] = useState(hhmm(value.start));
  const [end, setEnd] = useState(value.end === 1440 ? "23:59" : hhmm(value.end));
  useEffect(() => { setStart(hhmm(value.start)); setEnd(value.end === 1440 ? "23:59" : hhmm(value.end)); }, [value.start, value.end]);
  const s = toMin(start || "00:00"), e = end === "23:59" ? 1440 : toMin(end || "00:00");
  const bad = !start || !end || e - s < 60;
  const label = value.mode === "full" ? "24 hours" : value.mode === "custom" ? `${hhmm(value.start)}-${value.end === 1440 ? "24:00" : hhmm(value.end)}` : "Fit to shifts";
  const opt = (mode: DayHours["mode"], title: string, hint: string) => (
    <button type="button" role="radio" aria-checked={value.mode === mode} onClick={() => mode === "custom" ? !bad && onChange({ mode, start: s, end: e }) : onChange({ ...value, mode })}
      className={cn("w-full rounded-md p-2 text-left", value.mode === mode ? "bg-primary/10 ring-1 ring-primary/40" : "hover:bg-muted")}>
      <span className="block text-sm font-medium">{title}</span><span className="block text-xs text-muted-foreground">{hint}</span>
    </button>
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-9 gap-1.5" aria-label={`Hours shown: ${label}`}><Clock3 className="h-4 w-4" />{label}</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-1 p-1.5" role="radiogroup" aria-label="Hours shown on the day view">
        {opt("fit", "Fit to shifts", "07:00 to 19:00, widened to include every shift that day")}
        {opt("full", "24 hours", "Midnight to midnight")}
        <div className={cn("rounded-md p-2", value.mode === "custom" && "bg-primary/10 ring-1 ring-primary/40")}>
          <p className="text-sm font-medium">Your operating hours</p>
          <div className="mt-1.5 flex items-center gap-1.5">
            <Input type="time" step={1800} className="h-8" value={start} onChange={(ev) => setStart(ev.target.value)} aria-label="From" />
            <span className="text-xs text-muted-foreground">to</span>
            <Input type="time" step={1800} className="h-8" value={end} onChange={(ev) => setEnd(ev.target.value)} aria-label="To" />
          </div>
          {bad && <p className="mt-1 text-xs text-destructive">Show at least an hour.</p>}
          <Button size="sm" className="mt-2 w-full" disabled={bad} onClick={() => onChange({ mode: "custom", start: s, end: e })}>Use these hours</Button>
          <p className="mt-1.5 text-[11px] text-muted-foreground">Remembered on this browser. Shifts outside these hours are counted, never hidden without a note.</p>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ViewMenu({ view, set }: { view: ViewState; set: <K extends keyof ViewState>(k: K, v: ViewState[K]) => void }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-9" aria-label="View options"><SlidersHorizontal className="mr-1.5 h-4 w-4" />View</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 space-y-3">
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Order rows by</p>
          <Segmented label="Order rows by" value={view.sort} onChange={(v) => set("sort", v as ViewState["sort"])}
            options={[{ id: "az", label: "A-Z" }, { id: "busiest", label: "Busiest" }]} />
        </div>
        {[
          { k: "compact" as const, label: "Compact", hint: "Fit more rows on screen" },
          { k: "expand" as const, label: "Show every shift", hint: "Don't fold busy days into \"+ more\"" },
          { k: "onlyRostered" as const, label: "Only rows with shifts", hint: "Hide people with nothing on" },
          { k: "hideOpen" as const, label: "Hide the unassigned shifts row", hint: "They still show on the Unassigned shifts card above" },
        ].map((o) => (
          <label key={o.k} className="flex items-start gap-2 text-sm">
            <Checkbox checked={view[o.k]} onCheckedChange={(v) => set(o.k, !!v)} className="mt-0.5" />
            <span><span className="font-medium">{o.label}</span><span className="block text-xs text-muted-foreground">{o.hint}</span></span>
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function FilterPanel({ filters, onChange, onClear, caregivers, clients, teams, types, sites }: {
  filters: RosterFilters; onChange: (f: Partial<RosterFilters>) => void; onClear: () => void;
  caregivers: { id: string; name: string }[]; clients: { id: string; name: string }[]; teams: { id: string; name: string }[];
  types: { id: string; name: string; colour: string }[]; sites: { id: string; name: string }[];
}) {
  const [term, setTerm] = useState("");
  const n = filterCount(filters);
  const people: (PersonRef & { name: string })[] = useMemo(() => [
    ...caregivers.map((c) => ({ kind: "staff" as const, id: c.id, name: c.name })),
    ...clients.map((c) => ({ kind: "client" as const, id: c.id, name: c.name })),
    ...teams.map((t) => ({ kind: "team" as const, id: t.id, name: t.name })),
  ], [caregivers, clients, teams]);
  const t = term.trim().toLowerCase();
  const isOn = (p: PersonRef) => filters.people.some((x) => x.kind === p.kind && x.id === p.id);
  const shown = people.filter((p) => isOn(p) || (t && p.name.toLowerCase().includes(t))).slice(0, 40);
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant={n ? "default" : "outline"} size="sm" className="h-9" aria-label={n ? `Filters, ${n} on` : "Filters"}>
          <Filter className="mr-1.5 h-4 w-4" />Filter{n ? <span className="ml-1.5 rounded-full bg-primary-foreground/20 px-1.5 text-xs">{n}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(92vw,26rem)] space-y-4">
        <section>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Staff, clients and teams</p>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-9 pl-8" placeholder="Type a name or team" aria-label="Find staff, clients or teams" value={term} onChange={(e) => setTerm(e.target.value)} autoFocus />
          </div>
          {shown.length > 0 && (
            <ul className="mt-1.5 max-h-48 overflow-y-auto rounded-lg border">
              {shown.map((p) => (
                <li key={`${p.kind}:${p.id}`}>
                  <label className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-sm hover:bg-muted/60">
                    <Checkbox checked={isOn(p)} onCheckedChange={() => onChange({ people: isOn(p) ? filters.people.filter((x) => !(x.kind === p.kind && x.id === p.id)) : [...filters.people, { kind: p.kind, id: p.id }] })} />
                    <span className="flex-1 truncate">{p.name}</span>
                    <span className={cn("rounded-full px-1.5 text-[10px] font-semibold uppercase",
                      p.kind === "staff" ? "bg-sky-100 text-sky-800" : p.kind === "client" ? "bg-violet-100 text-violet-800" : "bg-emerald-100 text-emerald-800")}>
                      {p.kind === "staff" ? <span className="flex items-center gap-0.5"><UserRound className="h-2.5 w-2.5" />staff</span>
                        : p.kind === "client" ? <span className="flex items-center gap-0.5"><Contact className="h-2.5 w-2.5" />client</span>
                        : <span className="flex items-center gap-0.5"><Users className="h-2.5 w-2.5" />team</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {!t && filters.people.length === 0 && <p className="mt-1 text-xs text-muted-foreground">Pick any mix of staff, clients and teams.</p>}
        </section>
        <ChipGroup title="Status" items={STATUS_GROUPS.map((g) => ({ id: g.id, label: g.label }))} on={filters.statuses} onToggle={(id) => onChange({ statuses: toggle(filters.statuses, id) })} />
        {types.length > 0 && (
          <ChipGroup title="Shift type" items={types.map((x) => ({ id: x.id, label: x.name, colour: x.colour }))} on={filters.types} onToggle={(id) => onChange({ types: toggle(filters.types, id) })} />
        )}
        {sites.length > 0 && (
          <ChipGroup title="Facility" items={[...sites.map((s) => ({ id: s.id, label: s.name })), { id: NO_SITE, label: "No facility" }]} on={filters.sites} onToggle={(id) => onChange({ sites: toggle(filters.sites, id) })} />
        )}
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Quick</p>
          <Segmented label="Quick filter" value={filters.quick} onChange={(v) => onChange({ quick: v as QuickFilter })}
            options={[{ id: "all", label: "Everything" }, { id: "open", label: "Unassigned" }, { id: "attention", label: "Needs attention" }]} />
        </div>
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Double bookings</p>
          <Segmented label="Double bookings" value={filters.overlap ?? "all"} onChange={(v) => onChange({ overlap: v as RosterFilters["overlap"] })}
            options={[{ id: "all", label: "Show" }, { id: "hide", label: "Hide" }, { id: "only", label: "Only these" }]} />
        </div>
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Kind</p>
          <Segmented label="Kind of shift" value={filters.kind ?? "all"} onChange={(v) => onChange({ kind: v as RosterFilters["kind"] })}
            options={[{ id: "all", label: "All" }, { id: "client", label: "Client" }, { id: "office", label: "Office" }]} />
        </div>
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Billing shifts</p>
          <Segmented label="Billing shifts" value={filters.billing ?? "all"} onChange={(v) => onChange({ billing: v as BillingFilter })}
            options={[{ id: "all", label: "Show" }, { id: "work", label: "Hide" }, { id: "billing", label: "Only these" }]} />
        </div>
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Funding</p>
          <Segmented label="Funding" value={filters.funding ?? "all"} onChange={(v) => onChange({ funding: v as RosterFilters["funding"] })}
            options={[{ id: "all", label: "All" }, { id: "funded", label: "Funded" }, { id: "unfunded", label: "No fund" }]} />
        </div>
        {n > 0 && <Button variant="ghost" size="sm" className="w-full" onClick={onClear}>Clear all filters</Button>}
      </PopoverContent>
    </Popover>
  );
}

function ChipGroup({ title, items, on, onToggle }: { title: string; items: { id: string; label: string; colour?: string }[]; on: string[]; onToggle: (id: string) => void }) {
  return (
    <section>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      <div className="flex flex-wrap gap-1.5">
        {items.map((it) => {
          const active = on.includes(it.id);
          return (
            <button key={it.id} type="button" aria-pressed={active} onClick={() => onToggle(it.id)}
              className={cn("flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                active ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}>
              {it.colour && <span className="h-2 w-2 rounded-full ring-1 ring-white/60" style={{ background: it.colour }} />}{it.label}
            </button>
          );
        })}
      </div>
    </section>
  );
}

/* ================================================================================================
 * Shift chip
 * ============================================================================================== */
type ChipCtx = {
  tz: string; compact: boolean; types: ReturnType<typeof useShiftTypes>["types"];
  meta: ReturnType<typeof useRosterMeta>; hasNote: (clientId: string) => boolean; busyId: string | null; onOpen: (id: string) => void;
  describe: (s: Shift) => { staff: string[]; clients: string[]; site: string | null };
  insights: RosterInsights; staffName: (id: string) => string; showCost: boolean;
  selecting: boolean; selected: Set<string>; onToggle: (id: string) => void;
};

function ShiftChip({ s, label, ctx, dragFrom, className, style, children }: {
  s: Shift; label: string; ctx: ChipCtx; dragFrom?: string; className?: string; style?: React.CSSProperties; children?: React.ReactNode;
}) {
  const type = resolveShiftType(s, ctx.types);
  const reasons = attentionReasons(s);
  const canDrag = !!dragFrom && movable(s) && !ctx.selecting;
  const note = clientsOf(s).some(ctx.hasNote);
  const draft = s.published === false;
  const d = ctx.describe(s);
  const overlaps = ctx.insights.overlaps.get(s.id);
  const cost = ctx.showCost ? ctx.insights.costs?.get(s.id) : undefined;
  const picked = ctx.selecting && ctx.selected.has(s.id);
  const pickable = ctx.selecting && bulkEditable(s);
  const overlapText = overlaps?.length ? overlaps.map((o) => `${ctx.staffName(o.caregiver_id)} is also booked ${formatTime(o.other_start, ctx.tz)}-${formatTime(o.other_end, ctx.tz)} (${o.other_label})`).join("; ") : "";
  return (
    <Tooltip>
    <TooltipTrigger asChild>
    <button
      type="button"
      draggable={canDrag}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", `${s.id}|${dragFrom}`); e.dataTransfer.effectAllowed = "move"; }}
      onClick={() => (ctx.selecting ? pickable && ctx.onToggle(s.id) : ctx.onOpen(s.id))}
      aria-pressed={ctx.selecting ? picked : undefined}
      aria-label={[
        `${formatTime(s.startTime, ctx.tz)}-${formatTime(s.endTime, ctx.tz)}`, type.name, label, draft ? "Draft" : "",
        s.status === "Cancelled" ? "Cancelled" : s.approvedAt ? "Approved" : s.status,
        ...reasons, ctx.meta.split.has(s.id) ? "Billed in parts" : "", note ? "Client has an office note" : "", overlapText,
        cost ? COST_LABEL[cost.state] : "", picked ? "Selected" : "",
      ].filter(Boolean).join(", ")}
      style={draft ? { ...style, backgroundImage: DRAFT_BG } : style}
      className={cn(
        "group/chip relative block w-full min-w-0 overflow-hidden rounded-lg text-left text-xs shadow-[0_1px_0_rgba(0,0,0,0.04)] ring-1 ring-inset transition-all",
        "hover:z-10 hover:-translate-y-px hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
        toneOf(s), ctx.compact ? "px-1.5 py-0.5" : "px-2 py-1",
        canDrag ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
        ctx.busyId === s.id && "animate-pulse",
        draft && "opacity-80 outline-dashed outline-1 -outline-offset-1 outline-slate-400 ring-transparent",
        ctx.selecting && !pickable && "cursor-not-allowed opacity-40",
        picked && "ring-2 ring-primary ring-offset-1 ring-offset-background",
        className,
      )}
    >
      {/* the shift type runs down the left edge like a spine */}
      <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: type.colour }} />
      {reasons.length > 0 && !ctx.selecting && <span aria-hidden className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-rose-500 ring-2 ring-white/70" />}
      {pickable && (
        <span aria-hidden className={cn("absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded border bg-background", picked && "border-primary bg-primary text-primary-foreground")}>
          {picked && <Check className="h-3 w-3" />}
        </span>
      )}
      <span className="block pl-1.5">
        <span className="flex items-center gap-1 font-semibold tabular-nums">
          {s.status === "In Progress" && <span className="relative flex h-1.5 w-1.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" /><span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" /></span>}
          {formatTime(s.startTime, ctx.tz)}-{formatTime(s.endTime, ctx.tz)}
          <span className="ml-auto flex shrink-0 items-center gap-0.5 pr-2 opacity-70">
            {!!overlaps?.length && <Blend className="h-3 w-3 text-orange-600" aria-label="Double-booked" />}
            {s.kind === "office" && <BriefcaseBusiness className="h-3 w-3" aria-label="Office shift" />}
            {s.seriesId && <Repeat className="h-3 w-3" aria-label="Repeats" />}
            {ctx.meta.split.has(s.id) && <Scissors className="h-3 w-3" aria-label="Billed in parts" />}
            {s.approvedAt && <Lock className="h-3 w-3" aria-label="Approved" />}
            {note && <EyeOff className="h-3 w-3" aria-label="Office note on the client" />}
            {s.awaitingConfirmation && <Hourglass className="h-3 w-3 text-amber-600" aria-label="Waiting for confirmation" />}
            {s.isSleepover && <Moon className="h-3 w-3" aria-label="Sleepover" />}
            {!!s.bonusAmount && <Gift className="h-3 w-3 text-emerald-600" aria-label="Bonus" />}
            {draft && <FilePen className="h-3 w-3" aria-label="Draft" />}
            {s.billing === "billing" && <Receipt className="h-3 w-3 text-violet-700" aria-label="Billing only" />}
            {s.billing === "cover" && <HeartHandshake className="h-3 w-3" aria-label="Care cover, not billed" />}
          </span>
        </span>
        <span className="block truncate font-medium opacity-90">{label}</span>
        {!ctx.compact && (
          <span className="flex items-center gap-1">
            <span className="min-w-0 flex-1 truncate opacity-60">{reasons[0] ?? (s.kind === "office" ? `Office · ${type.name}` : s.billing === "billing" ? "Billing only" : s.billing === "cover" ? `Care cover · ${type.name}` : type.name)}</span>
            {cost && cost.state !== "not_costed" && <CostBadge cost={cost} />}
          </span>
        )}
        {cost?.state === "not_costed" && !ctx.compact && <CostBadge cost={cost} />}
        {ctx.compact && cost && cost.state !== "not_costed" && <span className="absolute bottom-0.5 right-1"><CostBadge cost={cost} /></span>}
      </span>
      {children}
    </button>
    </TooltipTrigger>
    <TooltipContent side="right" align="start" className="hidden sm:block">
      <ShiftPreview s={s} tz={ctx.tz} typeName={type.name} typeColour={type.colour} staff={d.staff} clients={s.kind === "office" ? ["Office shift"] : d.clients} site={d.site}
        reasons={[...reasons, ...(overlaps ?? []).map((o) => `${ctx.staffName(o.caregiver_id)} is also booked ${formatTime(o.other_start, ctx.tz)}-${formatTime(o.other_end, ctx.tz)}: ${o.other_label}`)]} />
    </TooltipContent>
    </Tooltip>
  );
}

/* ================================================================================================
 * Week and fortnight: rows by person or site, a column per day
 * ============================================================================================== */
const FOLD = 3;

function GridView({ days, today, rows, byRow, mode, expand, who, move, onNew, onDay, anchor, chip, visible }: {
  days: string[]; today: string; rows: Row[]; byRow: Map<string, Shift[]>; mode: ResourceMode; expand: boolean;
  who: (s: Shift, r: Row) => string; move: (s: Shift, from: string, to: string, day: string) => Promise<void>;
  onNew: (r: Row | null, d: string) => void; onDay: (d: string) => void; anchor: string; chip: ChipCtx; visible: Shift[];
}) {
  const [drop, setDrop] = useState<string | null>(null);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const wide = days.length > 7;

  const onDrop = (row: Row, day: string) => (e: React.DragEvent) => {
    e.preventDefault();
    setDrop(null);
    const [id, from] = e.dataTransfer.getData("text/plain").split("|");
    const s = visible.find((x) => x.id === id);
    if (!s || (from === row.id && day === s.date)) return;
    void move(s, from, row.id, day);
  };

  return (
    <div className="overflow-x-auto">
      <table className={cn("w-full table-fixed border-collapse text-sm", wide ? "min-w-[1500px]" : "min-w-[980px]")}>
        <thead>
          <tr>
            <th className="sticky left-0 z-10 w-52 border-b border-r bg-card px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {mode === "staff" ? "Staff" : mode === "client" ? "Client" : "Facility"}
            </th>
            {days.map((d) => {
              const l = dayLabel(d);
              const isToday = d === today;
              const weekend = l.weekday === "Sat" || l.weekday === "Sun";
              return (
                <th key={d} className={cn("border-b border-r px-1 py-1.5 text-center", weekend && "bg-muted/30", isToday && "bg-primary/5")}>
                  <button type="button" onClick={() => onDay(d)} className="mx-auto flex flex-col items-center rounded-lg px-2 py-0.5 hover:bg-muted" aria-label={`Open ${l.weekday} ${l.day} ${l.month} in day view`}>
                    <span className={cn("text-[11px] font-semibold uppercase tracking-wide", isToday ? "text-primary" : "text-muted-foreground")}>{l.weekday}</span>
                    <span className={cn("flex h-7 min-w-7 items-center justify-center rounded-full px-1 text-sm font-semibold tabular-nums", isToday && "bg-primary text-primary-foreground")}>{l.day}</span>
                  </button>
                </th>
              );
            })}
            <th className={cn("border-b px-2 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-muted-foreground", chip.showCost ? "w-24" : "w-16")}>{chip.showCost ? "Hours · margin" : "Hours"}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const list = byRow.get(row.id) ?? [];
            const hrs = list.filter((s) => s.status !== "Cancelled").reduce((a, s) => a + shiftHours(s), 0);
            return (
              <tr key={row.id} className={cn("group/row", row.kind === "open" && "bg-rose-50/40 dark:bg-rose-950/10")}>
                <th scope="row" className={cn("sticky left-0 z-[5] border-b border-r px-2.5 py-2 text-left align-top font-normal", row.kind === "open" ? "bg-rose-50 dark:bg-rose-950/40" : "bg-card")}>
                  <RowHeader row={row} count={list.length} hours={hrs} anchor={anchor} />
                </th>
                {days.map((d) => {
                  const cell = list.filter((s) => s.date === d);
                  const key = `${row.id}|${d}`;
                  const closed = closedOn(row, d);
                  const show = expand || opened.has(key) ? cell : cell.slice(0, FOLD);
                  return (
                    <td key={d}
                      onDragOver={(e) => { e.preventDefault(); setDrop(key); }}
                      onDragLeave={() => setDrop((k) => (k === key ? null : k))}
                      onDrop={onDrop(row, d)}
                      className={cn("group/cell relative border-b border-r p-1 align-top transition-colors", chip.compact ? "h-12" : "h-20",
                        d === today && "bg-primary/[0.03]", closed && CLOSED_BG, drop === key && "bg-primary/10 ring-2 ring-inset ring-primary/40")}>
                      <div className={chip.compact ? "space-y-0.5" : "space-y-1"}>
                        {closed && <p className="truncate rounded bg-card px-1 text-[11px] font-medium text-muted-foreground" title={closed.reason ?? "Closed"}>Closed{closed.reason ? `: ${closed.reason}` : ""}</p>}
                        {show.map((s) => <ShiftChip key={s.id} s={s} label={who(s, row)} ctx={chip} dragFrom={row.id} />)}
                        {cell.length > show.length && (
                          <button type="button" onClick={() => setOpened((o) => new Set(o).add(key))} className="w-full rounded-md py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/10">
                            + {cell.length - show.length} more
                          </button>
                        )}
                      </div>
                      {row.kind !== "open" && (
                        <button type="button" aria-label={`New shift on ${d} for ${row.name}`} onClick={() => onNew(row, d)}
                          className="absolute bottom-1 right-1 flex h-6 w-6 items-center justify-center rounded-md bg-card/80 text-muted-foreground opacity-0 shadow-sm ring-1 ring-border transition-opacity hover:text-foreground focus:opacity-100 group-hover/cell:opacity-100">
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </td>
                  );
                })}
                <td className="border-b px-2 py-2 text-right align-top text-sm tabular-nums text-muted-foreground">
                  <span className="block">{hrs ? hrs.toFixed(1) : "-"}</span>
                  {chip.showCost && chip.insights.costs && row.kind !== "open" && (
                    <RowCost costs={list.map((s) => chip.insights.costs?.get(s.id)).filter((c): c is NonNullable<typeof c> => !!c)} lowPct={chip.insights.lowPct} lossPct={chip.insights.lossPct} />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RowHeader({ row, count, hours, anchor, note }: { row: Row; count: number; hours: number; anchor: string; note?: string }) {
  return (
    <div className={cn("flex min-w-0 items-center gap-2", row.indent && "pl-4")}>
      {row.kind === "open" ? (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-700"><UserX className="h-4 w-4" /></span>
      ) : row.kind === "site" ? (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Building2 className="h-4 w-4" /></span>
      ) : (
        <Avatar className="h-8 w-8 shrink-0">
          {row.avatar && <AvatarImage src={row.avatar} alt="" className="object-cover" />}
          <AvatarFallback className="text-[11px]">{initials(row.name)}</AvatarFallback>
        </Avatar>
      )}
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1 truncate font-medium" title={row.name}>
          <span className="truncate">{row.name}</span>
          {row.note && <EyeOff className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Office note on file" />}
        </p>
        <p className="truncate text-[11px] text-muted-foreground">{note ?? row.sub ?? (count ? `${count} shift${count === 1 ? "" : "s"} · ${hours.toFixed(1)} h` : "Nothing on")}</p>
      </div>
      {row.kind !== "open" && row.id !== NO_SITE && (
        <Link href={`/print/calendar?kind=${row.kind}&id=${row.id}&month=${anchor.slice(0, 7)}`} aria-label={`Printable calendar for ${row.name}`} title="Printable month calendar"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus:opacity-100 group-hover/row:opacity-100">
          <Printer className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  );
}

/* ================================================================================================
 * Day: a timeline per row. Drag across empty space to add a shift; drag a shift's edges to change
 * its times; drag the shift itself to another row to reassign it.
 * ============================================================================================== */
const LANE = 46;
const LANE_COMPACT = 30;

function DayView({ day, today, rows, byRow, tz, step, who, move, onNew, chip, hoursPref, onShowAll }: {
  day: string; today: string; rows: Row[]; byRow: Map<string, Shift[]>; tz: string; step: number;
  hoursPref: DayHours; onShowAll: () => void;
  who: (s: Shift, r: Row) => string; move: (s: Shift, from: string, to: string, day: string, times?: { start: string; end: string }) => Promise<void>;
  onNew: (r: Row | null, d: string, times?: { start: string; end: string }) => void; chip: ChipCtx;
}) {
  // minutes after this day's midnight (overnight shifts run past 1440)
  const mins = useCallback((iso: string) => {
    const l = isoToZonedInput(iso, tz);
    const base = Number(l.slice(11, 13)) * 60 + Number(l.slice(14, 16));
    return l.slice(0, 10) === day ? base : l.slice(0, 10) > day ? base + 1440 : base - 1440;
  }, [tz, day]);

  const all = rows.flatMap((r) => byRow.get(r.id) ?? []);
  // fit: 07:00-19:00 widened to every shift; custom: your hours; full: midnight to midnight
  const from = hoursPref.mode === "full" ? 0 : hoursPref.mode === "custom" ? hoursPref.start
    : Math.max(0, Math.min(7 * 60, ...all.map((s) => Math.floor(mins(s.startTime) / 60) * 60)));
  const to = hoursPref.mode === "full" ? 1440 : hoursPref.mode === "custom" ? hoursPref.end
    : Math.min(24 * 60, Math.max(19 * 60, ...all.map((s) => Math.ceil(Math.min(mins(s.endTime), 1440) / 60) * 60)));
  // shifts entirely outside a custom range are called out, never silently hidden
  const outside = hoursPref.mode === "custom" ? all.filter((s) => mins(s.endTime) <= from || mins(s.startTime) >= to).length : 0;
  const span = Math.max(60, to - from);
  const hours = Array.from({ length: span / 60 + 1 }, (_, i) => from + i * 60);
  const pct = (m: number) => ((Math.min(Math.max(m, from), to) - from) / span) * 100;

  // current time line
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date().getTime());
    tick();
    const t = setInterval(tick, 60_000);
    return () => clearInterval(t);
  }, []);
  const nowMins = now != null && day === today ? mins(new Date(now).toISOString()) : null;

  const [ghost, setGhost] = useState<{ row: string; a: number; b: number } | null>(null);
  const [resize, setResize] = useState<{ id: string; start: number; end: number } | null>(null);
  const [drop, setDrop] = useState<string | null>(null);

  const posToMins = (el: HTMLElement, clientX: number) => {
    const r = el.getBoundingClientRect();
    return from + ((clientX - r.left) / r.width) * span;
  };

  function startCreate(row: Row, e: React.PointerEvent<HTMLDivElement>) {
    if (row.kind === "open" || e.button !== 0 || e.target !== e.currentTarget) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const a = snapMinutes(posToMins(el, e.clientX), step);
    setGhost({ row: row.id, a, b: a });
    const onMove = (ev: PointerEvent) => setGhost({ row: row.id, a, b: snapMinutes(posToMins(el, ev.clientX), step) });
    const onUp = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      const b = snapMinutes(posToMins(el, ev.clientX), step);
      setGhost(null);
      let lo = Math.min(a, b);
      let hi = Math.max(a, b);
      if (hi - lo < Math.max(step, 15)) { lo = a; hi = a + 60; } // a click: one hour from there
      onNew(row, day, { start: hhmm(lo), end: hhmm(hi) });
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
  }

  function startResize(s: Shift, row: Row, edge: "start" | "end", e: React.PointerEvent<HTMLSpanElement>) {
    e.stopPropagation();
    e.preventDefault();
    const track = (e.currentTarget.closest("[data-track]") as HTMLElement | null);
    if (!track) return;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const s0 = mins(s.startTime);
    const s1 = mins(s.endTime);
    let cur = { id: s.id, start: s0, end: s1 };
    setResize(cur);
    const onMove = (ev: PointerEvent) => {
      const m = snapMinutes(posToMins(track, ev.clientX), step);
      cur = edge === "start" ? { ...cur, start: Math.min(m, s1 - step) } : { ...cur, end: Math.max(m, s0 + step) };
      setResize(cur);
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      setResize(null);
      if (cur.start !== s0 || cur.end !== s1) void move(s, row.id, row.id, day, { start: hhmm(cur.start), end: hhmm(cur.end) });
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
  }

  const onDrop = (row: Row) => (e: React.DragEvent) => {
    e.preventDefault();
    setDrop(null);
    const [id, fromRow] = e.dataTransfer.getData("text/plain").split("|");
    const s = all.find((x) => x.id === id);
    if (!s || fromRow === row.id) return;
    void move(s, fromRow, row.id, day);
  };

  const laneH = chip.compact ? LANE_COMPACT : LANE;

  return (
    <div className="overflow-x-auto">
      {outside > 0 && (
        <div className="sticky left-0 flex items-center gap-2 border-b bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          <EyeOff className="h-3.5 w-3.5" />
          {outside} shift{outside === 1 ? " is" : "s are"} outside {hhmm(from)}-{to === 1440 ? "24:00" : hhmm(to)} and not shown.
          <button type="button" className="font-semibold underline-offset-2 hover:underline" onClick={onShowAll}>Show 24 hours</button>
        </div>
      )}
      <div className="min-w-[1100px]">
        {/* hour ruler */}
        <div className="flex border-b">
          <div className="sticky left-0 z-10 w-52 shrink-0 border-r bg-card px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Time</div>
          <div className="relative h-8 flex-1">
            {hours.map((h) => (
              <span key={h} className="absolute top-2 -translate-x-1/2 text-[11px] tabular-nums text-muted-foreground" style={{ left: `${pct(h)}%` }}>
                {h === 1440 ? "24:00" : hhmm(h)}
              </span>
            ))}
          </div>
        </div>
        {rows.map((row) => {
          const list = byRow.get(row.id) ?? [];
          const { lane, lanes } = layoutLanes(list.map((s) => ({ id: s.id, start: mins(s.startTime), end: mins(s.endTime) })));
          const hrs = list.filter((s) => s.status !== "Cancelled").reduce((a, s) => a + shiftHours(s), 0);
          return (
            <div key={row.id} className={cn("group/row flex border-b", row.kind === "open" && "bg-rose-50/40 dark:bg-rose-950/10")}>
              <div className={cn("sticky left-0 z-10 w-52 shrink-0 border-r px-2.5 py-2", row.kind === "open" ? "bg-rose-50 dark:bg-rose-950/40" : "bg-card")}>
                <RowHeader row={row} count={list.length} hours={hrs} anchor={day} note={closedOn(row, day) ? `Closed${closedOn(row, day)?.reason ? `: ${closedOn(row, day)?.reason}` : ""}` : undefined} />
              </div>
              <div
                data-track
                role="presentation"
                onPointerDown={(e) => startCreate(row, e)}
                onDragOver={(e) => { e.preventDefault(); setDrop(row.id); }}
                onDragLeave={() => setDrop((k) => (k === row.id ? null : k))}
                onDrop={onDrop(row)}
                className={cn("relative flex-1 select-none", row.kind !== "open" && "cursor-crosshair", drop === row.id && "bg-primary/10")}
                style={{ height: lanes * laneH + 10, backgroundImage: `repeating-linear-gradient(to right, hsl(var(--border)) 0 1px, transparent 1px calc(100% / ${span / 60}))` }}
              >
                {nowMins != null && nowMins >= from && nowMins <= to && (
                  <span aria-hidden className="pointer-events-none absolute inset-y-0 z-[3] w-px bg-rose-500" style={{ left: `${pct(nowMins)}%` }}>
                    <span className="absolute -left-1 -top-0.5 h-2 w-2 rounded-full bg-rose-500" />
                  </span>
                )}
                {ghost?.row === row.id && (
                  <span aria-hidden className="pointer-events-none absolute inset-y-1 z-[2] rounded-lg border-2 border-dashed border-primary bg-primary/10 text-center text-[11px] font-semibold text-primary"
                    style={{ left: `${pct(Math.min(ghost.a, ghost.b))}%`, width: `${Math.max(0.5, pct(Math.max(ghost.a, ghost.b)) - pct(Math.min(ghost.a, ghost.b)))}%` }}>
                    {hhmm(Math.min(ghost.a, ghost.b))}-{hhmm(Math.max(ghost.a, ghost.b))}
                  </span>
                )}
                {list.map((s) => {
                  const r = resize?.id === s.id ? resize : null;
                  const a = r ? r.start : mins(s.startTime);
                  const b = r ? r.end : mins(s.endTime);
                  const canEdit = movable(s) && row.kind !== "open";
                  return (
                    <div key={s.id} className="absolute z-[4]" style={{ left: `${pct(a)}%`, width: `max(2.5rem, ${pct(b) - pct(a)}%)`, top: 5 + (lane[s.id] ?? 0) * laneH, height: laneH - 4 }}>
                      <ShiftChip s={s} label={who(s, row)} ctx={{ ...chip, compact: true }} dragFrom={row.id} className="h-full">
                        {r && <span className="absolute inset-0 flex items-center justify-center bg-primary/85 text-[11px] font-semibold text-primary-foreground">{hhmm(a)}-{hhmm(b)}</span>}
                      </ShiftChip>
                      {canEdit && (
                        <>
                          <span role="slider" aria-label={`Change start of ${who(s, row)}`} aria-valuetext={hhmm(a)} tabIndex={-1}
                            onPointerDown={(e) => startResize(s, row, "start", e)} className="absolute inset-y-0 left-0 z-[5] w-2 cursor-ew-resize rounded-l-lg hover:bg-primary/40" />
                          <span role="slider" aria-label={`Change end of ${who(s, row)}`} aria-valuetext={hhmm(b)} tabIndex={-1}
                            onPointerDown={(e) => startResize(s, row, "end", e)} className="absolute inset-y-0 right-0 z-[5] w-2 cursor-ew-resize rounded-r-lg hover:bg-primary/40" />
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ================================================================================================
 * Month: a calendar of the whole month. Click a date to open that day.
 * ============================================================================================== */
function MonthView({ days, anchor, today, shifts, expand, who, onDay, onNew, chip }: {
  days: string[]; anchor: string; today: string; shifts: Shift[]; expand: boolean; who: (s: Shift) => string;
  onDay: (d: string) => void; onNew: (d: string) => void; chip: ChipCtx;
}) {
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const month = anchor.slice(0, 7);
  const byDay = useMemo(() => {
    const m = new Map<string, Shift[]>();
    for (const s of shifts) m.set(s.date, [...(m.get(s.date) ?? []), s]);
    for (const l of m.values()) l.sort((a, b) => a.startTime.localeCompare(b.startTime));
    return m;
  }, [shifts]);
  const weeks = Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7));
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[900px]">
        <div className="grid grid-cols-7 border-b bg-muted/30">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="px-2 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{d}</div>)}
        </div>
        {weeks.map((w) => (
          <div key={w[0]} className="grid grid-cols-7">
            {w.map((d) => {
              const list = byDay.get(d) ?? [];
              const show = expand || opened.has(d) ? list : list.slice(0, 3);
              const out = d.slice(0, 7) !== month;
              const open = list.filter((s) => staffShort(s) > 0).length;
              return (
                <div key={d} className={cn("group/cell relative min-h-32 border-b border-r p-1.5", out && "bg-muted/30", d === today && "bg-primary/[0.04]")}>
                  <div className="mb-1 flex items-center justify-between">
                    <button type="button" onClick={() => onDay(d)} aria-label={`Open ${d} in day view`}
                      className={cn("flex h-7 min-w-7 items-center justify-center rounded-full px-1.5 text-sm font-semibold tabular-nums hover:bg-muted",
                        d === today && "bg-primary text-primary-foreground hover:bg-primary/90", out && "text-muted-foreground")}>
                      {Number(d.slice(8, 10))}
                    </button>
                    <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                      {open > 0 && <span className="flex items-center gap-0.5 rounded-full bg-rose-100 px-1.5 font-semibold text-rose-700"><AlertTriangle className="h-2.5 w-2.5" />{open}</span>}
                      {list.length > 0 && <span>{list.length}</span>}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {show.map((s) => <ShiftChip key={s.id} s={s} label={who(s)} ctx={{ ...chip, compact: true }} />)}
                    {list.length > show.length && (
                      <button type="button" onClick={() => setOpened((o) => new Set(o).add(d))} className="w-full rounded-md py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/10">
                        + {list.length - show.length} more
                      </button>
                    )}
                  </div>
                  <button type="button" aria-label={`New shift on ${d}`} onClick={() => onNew(d)}
                    className="absolute right-1.5 top-1.5 hidden h-6 w-6 items-center justify-center rounded-md bg-card text-muted-foreground shadow-sm ring-1 ring-border hover:text-foreground group-hover/cell:flex focus:flex">
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

