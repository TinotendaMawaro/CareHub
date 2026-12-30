"use client";

import { confirmDialog } from "@/components/ui/app-dialogs";
import { useEffect, useMemo, useRef, useState } from "react";
import { Blend, BookmarkPlus, BriefcaseBusiness, HeartHandshake, LayoutTemplate, Moon, Plus, Receipt, Shuffle, Trash2, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { FundPicker, useForecast } from "@/components/billing/billing-bits";
import { FundGapDialog, type FundGap } from "@/components/billing/fund-gap-dialog";
import { MatchList, useMatch } from "@/components/matching/match-bits";
import { OfferFields, useOfferRules } from "@/components/matching/offer";
import { matchApi, type Posting } from "@/lib/match-api";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useShiftTemplates, type ShiftTemplate, type TemplateBody } from "@/hooks/use-shift-templates";
import { useToast } from "@/hooks/use-toast";
import { defaultFund, hasGap, type FundOption } from "@/lib/billing";
import { billingRpc, type ForecastInput } from "@/lib/billing-rpc";
import { AddressChoice, FacilityOptions } from "@/components/facilities/facility-select";
import { useCatalog } from "@/hooks/use-catalog";
import { useFacilities } from "@/hooks/use-facilities";
import { facilityApi, siteWarnings, type Closure, type SiteTask } from "@/lib/facilities";
import { useClients } from "@/hooks/use-clients";
import { isBookable, statusMeta } from "@/lib/client-lifecycle";
import { useCaregivers } from "@/hooks/use-caregivers";
import { useOrganisation } from "@/hooks/use-organisation";
import { useShiftTypes } from "@/hooks/use-shift-types";
import { useShifts } from "@/hooks/use-shifts";
import { workersOf } from "@/lib/roster";
import type { Shift } from "@/lib/types";
import { EMPTY_SETUP, ShiftSetupFields, setupIsEmpty, setupToDetails, type SetupValue } from "@/components/shifts/shift-setup-fields";
import { minWorkers, occurrenceDates, ratioCapacity } from "@/lib/recurrence";
import { parseRpcError, shiftRpc, type ShiftBlock } from "@/lib/shift-rpc";
import { formatTime, money, zonedToIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import { addDays } from "@/lib/week";

const BILLING = [
  { id: "standard" as const, icon: Receipt, label: "Worked and billed", hint: "The usual: staff work it, the client is billed" },
  { id: "cover" as const, icon: HeartHandshake, label: "Care cover", hint: "Staff work it and are paid; nobody is billed (shared living, respite)" },
  { id: "billing" as const, icon: Receipt, label: "Billing only", hint: "The client is billed; nobody works it" },
];

const WEEKDAYS = [
  [1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [7, "Sun"],
] as const;

const PRESETS: { label: string; block: ShiftBlock }[] = [
  { label: "Morning 06:00-14:00", block: { start_time: "06:00", end_time: "14:00" } },
  { label: "Afternoon 14:00-22:00", block: { start_time: "14:00", end_time: "22:00" } },
  { label: "Sleepover 22:00-06:00", block: { start_time: "22:00", end_time: "06:00", is_sleepover: true } },
  { label: "Active night 22:00-06:00", block: { start_time: "22:00", end_time: "06:00" } },
];

/** A sleepover night as three connected shifts, so the allowance sits only on the sleeping hours. */
const SLEEPOVER_NIGHT: ShiftBlock[] = [
  { start_time: "17:00", end_time: "22:00" },
  { start_time: "22:00", end_time: "06:00", is_sleepover: true },
  { start_time: "06:00", end_time: "09:00", next_day: true },
];

const selectCls =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: () => void;
  defaults?: {
    clientIds?: string[];
    workerIds?: string[];
    date?: string;
    /** Start and end ("HH:MM"), e.g. from dragging across the day timeline. */
    times?: { start: string; end: string };
    siteId?: string | null;
    /** Open with this saved template applied. */
    templateId?: string;
    /** office: internal work with no client (training, admin, meetings). */
    kind?: "office";
    /** Set when copying an existing shift: everything below is prefilled and the title says "Copy shift". */
    copy?: {
      siteId?: string | null;
      useSiteAddress?: boolean;
      ratio?: string;
      family?: string | null;
      block: ShiftBlock;
      geofence?: boolean | null;
      setup: SetupValue;
    };
  };
};

export default function CreateShiftsDialog({ isOpen, onClose, onCreated, defaults }: Props) {
  const { toast } = useToast();
  const { clients } = useClients();
  const { caregivers } = useCaregivers();
  const { families, items } = useCatalog();
  const { facilities, loading: facilitiesLoading } = useFacilities();
  const { org } = useOrganisation();
  const { types } = useShiftTypes();
  const copy = defaults?.copy;
  const office = defaults?.kind === "office";
  const step = org.minuteInterval * 60;
  const { shifts: allShifts } = useShifts();

  const today = new Date().toISOString().slice(0, 10);
  const [clientIds, setClientIds] = useState<string[]>(defaults?.clientIds ?? []);
  const [workerIds, setWorkerIds] = useState<string[]>(defaults?.workerIds ?? []);
  const [clientFilter, setClientFilter] = useState("");
  const [workerFilter, setWorkerFilter] = useState("");
  const [byName, setByName] = useState(false);
  const [offering, setOffering] = useState(false);
  const offerRules = useOfferRules();
  const [offer, setOffer] = useState<Posting | null>(null);
  const [siteId, setSiteId] = useState(copy?.siteId ?? defaults?.siteId ?? "");
  const [useSiteAddress, setUseSiteAddress] = useState(copy?.useSiteAddress ?? true);
  const [ratio, setRatio] = useState(copy?.ratio ?? "1:1");
  const [family, setFamily] = useState(copy?.family ?? "");
  const [date, setDate] = useState(defaults?.date ?? today);
  const [blocks, setBlocks] = useState<ShiftBlock[]>([
    copy ? { ...copy.block }
      : defaults?.times ? { ...PRESETS[0].block, start_time: defaults.times.start, end_time: defaults.times.end }
      : { ...PRESETS[0].block },
  ]);
  const [freq, setFreq] = useState<"none" | "daily" | "weekly">("none");
  const [interval, setIntervalN] = useState(1);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [endMode, setEndMode] = useState<"until" | "count">("count");
  const [until, setUntil] = useState("");
  const [count, setCount] = useState(8);
  const [geofence, setGeofence] = useState<"default" | "yes" | "no">(copy?.geofence == null ? "default" : copy.geofence ? "yes" : "no");
  const [skipConflicts, setSkipConflicts] = useState(false);
  const [setup, setSetup] = useState<SetupValue>(copy?.setup ?? EMPTY_SETUP);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const site = facilities.find((f) => f.id === siteId);
  const [siteInfo, setSiteInfo] = useState<{ id: string; tasks: SiteTask[]; closures: Closure[]; clients: string[]; staff: string[] } | null>(null);
  const parentId = site?.parent_id ?? null;
  // A copied shift may point at a facility that has since been removed.
  useEffect(() => { if (!facilitiesLoading && siteId && !site) setSiteId(""); }, [facilitiesLoading, siteId, site]);
  useEffect(() => {
    if (!siteId || !site) { setSiteInfo(null); return; }
    let live = true;
    const ids = [siteId, ...(parentId ? [parentId] : [])];
    Promise.all([
      facilityApi.tasks(ids).catch(() => [] as SiteTask[]),
      facilityApi.closures(ids).catch(() => []),
      facilityApi.people().catch(() => ({ clients: [], staff: [] })),
    ]).then(([t, closures, people]) => {
      if (live) setSiteInfo({ id: siteId, tasks: t.map(({ label, mandatory }) => ({ label, mandatory })), closures, clients: people.clients.filter((x) => x.site_id === siteId).map((x) => x.client_id), staff: people.staff.filter((x) => x.site_id === siteId).map((x) => x.caregiver_id) });
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, parentId, !!site]);
  // The facility's own tasks go into the list below, where they can be changed. Choosing another facility swaps them.
  const placed = useRef<{ id: string; tasks: SiteTask[] }>({ id: copy?.siteId ?? "", tasks: [] });
  useEffect(() => {
    if (siteId && siteInfo?.id !== siteId) return;
    const tasks = (siteId && siteInfo?.tasks) || [];
    if (placed.current.id === siteId) { placed.current.tasks = tasks; return; } // copied from a shift that already had them
    const old = placed.current.tasks;
    placed.current = { id: siteId, tasks };
    setSetup((s) => {
      const kept = s.tasks.filter((t) => !old.some((o) => o.label === t.label));
      return { ...s, tasks: [...kept, ...tasks.filter((t) => !kept.some((k) => k.label === t.label))] };
    });
  }, [siteId, siteInfo]);
  // Funds belong to one client each. A client follows their default fund until someone picks another.
  const [funds, setFunds] = useState<FundOption[]>([]);
  const [chosenFund, setChosenFund] = useState<Record<string, string>>({});
  const [gap, setGap] = useState<FundGap | null>(null);
  const clientKey = [...clientIds].sort().join(",");
  useEffect(() => {
    let live = true;
    void billingRpc.options(clientKey ? clientKey.split(",") : []).then((f) => live && setFunds(f));
    return () => { live = false; };
  }, [clientKey]);
  const [billing, setBilling] = useState<"standard" | "cover" | "billing">("standard");
  // rotation: a different group of staff each week (or each day when repeating daily)
  const [rotate, setRotate] = useState(false);
  const [turns, setTurns] = useState<string[][]>([[], []]);
  const { templates, save: saveTemplate } = useShiftTemplates(isOpen);
  const [applied, setApplied] = useState<ShiftTemplate | null>(null);
  const [tplName, setTplName] = useState("");
  const [tplDesc, setTplDesc] = useState("");
  const [tplOpen, setTplOpen] = useState(false);

  // Fill the form from a template. Dates are never part of a template.
  function applyTemplate(t: ShiftTemplate) {
    const b = t.body;
    if (b.billing) setBilling(b.billing);
    setClientIds((b.clientIds ?? []).filter((id) => clients.some((c) => c.id === id)));
    setWorkerIds((b.workerIds ?? []).filter((id) => caregivers.some((c) => c.id === id)));
    setSiteId(b.siteId ?? "");
    setRatio(b.ratio ?? "1:1");
    setFamily(b.family ?? "");
    if (b.blocks?.length) setBlocks(b.blocks.map((x) => ({ ...x })));
    setGeofence(b.geofence ?? "default");
    setSetup({ ...EMPTY_SETUP, ...(b.setup ?? {}) });
    if (b.repeat) {
      setFreq(b.repeat.freq); setIntervalN(b.repeat.interval || 1); setWeekdays(b.repeat.weekdays ?? []);
      setEndMode(b.repeat.endMode ?? "count"); setCount(b.repeat.count || 8);
    }
    setApplied(t);
    setTplName(t.name); setTplDesc(t.description ?? "");
    void shiftRpc.useTemplate(t.id).catch(() => {});
  }
  const templateId = defaults?.templateId;
  useEffect(() => {
    if (!isOpen || !templateId || applied?.id === templateId) return;
    const t = templates.find((x) => x.id === templateId);
    if (t && clients.length) applyTemplate(t);
  }, [isOpen, templateId, templates, clients.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentBody = (): TemplateBody => ({
    billing, clientIds, workerIds: billing === "billing" ? [] : workerIds, siteId, ratio, family, blocks, geofence, setup,
    repeat: { freq, interval, weekdays, endMode, count },
  });
  async function storeTemplate(overwrite: boolean) {
    if (!tplName.trim()) return;
    try {
      await saveTemplate({ id: overwrite ? applied?.id : undefined, name: tplName, description: tplDesc, body: currentBody() });
      toast({ title: overwrite ? `Template "${tplName.trim()}" updated` : `Saved as "${tplName.trim()}"`, description: "Find it under Template at the top of New shifts." });
      setTplOpen(false);
    } catch (e) {
      toast({ title: "Could not save the template", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    }
  }


  const rule = useMemo(
    () => ({
      freq, interval, weekdays: freq === "weekly" ? weekdays : undefined,
      until: endMode === "until" && until ? until : endMode === "count" ? undefined : undefined,
      count: endMode === "count" ? count : undefined,
    }),
    [freq, interval, weekdays, endMode, until, count]
  );
  // A count with no end date needs a horizon for the preview; the database applies the same 90-day default.
  const dates = useMemo(() => occurrenceDates(date, rule), [date, rule]);
  const totalShifts = dates.length * blocks.length;
  const warnings = site && dates.length ? siteWarnings({ facility: site, closures: siteInfo?.closures ?? [], dates, blocks, clients: clientIds.length, staff: workerIds.length }) : [];
  const ranges = useMemo(() => dates.flatMap((day) => blocks.filter((b) => b.start_time && b.end_time).map((b) => {
    const d = b.next_day ? addDays(day, 1) : day;
    return { start: zonedToIso(`${d}T${b.start_time}`, org.timezone), end: zonedToIso(`${b.end_time <= b.start_time ? addDays(d, 1) : d}T${b.end_time}`, org.timezone) };
  })).slice(0, 400), [dates, blocks, org.timezone]);
  const matchInput = (clientIds.length || office) && billing !== "billing" && ranges.length ? { clients: office ? [] : clientIds, ranges, site: siteId || null } : null;
  const match = useMatch(byName ? null : matchInput);
  // The people who belong to the chosen facility come first.
  const localFirst = <T extends { id: string }>(list: T[], local: string[] | undefined) => (local?.length ? [...list].sort((a, b) => Number(local.includes(b.id)) - Number(local.includes(a.id))) : list);
  const residents = clients.filter((c) => isBookable(c) && siteInfo?.clients.includes(c.id));
  const fundsOf = (id: string) => funds.filter((f) => f.client_id === id);
  // Care cover and office shifts bill nobody, so no fund is involved.
  const fundedClients = office || billing === "cover" ? [] : clientIds.filter((id) => fundsOf(id).length > 0);
  const fundFor = (id: string) => chosenFund[id] ?? defaultFund(fundsOf(id), date);
  const forecastInput = (id: string): ForecastInput | null => fundFor(id) && dates.length
    ? { client_id: id, fund_id: fundFor(id), dates, blocks: blocks.map(({ start_time, end_time, item_number, support_family, is_sleepover, next_day }) => ({ start_time, end_time, item_number, support_family, is_sleepover, next_day })), ratio, support_family: family || null }
    : null;

  // Who is already booked when the first day's blocks run (the roster marks double bookings too).
  const busyWith = useMemo(() => {
    const m = new Map<string, Shift[]>();
    if (!date) return m;
    const spans = blocks.filter((b) => b.start_time && b.end_time).map((b) => {
      const d0 = b.next_day ? addDays(date, 1) : date;
      const s = new Date(zonedToIso(`${d0}T${b.start_time}`, org.timezone)).getTime();
      let e = new Date(zonedToIso(`${d0}T${b.end_time}`, org.timezone)).getTime();
      if (e <= s) e += 86_400_000;
      return [s, e] as const;
    });
    const ids = new Set(rotate ? turns.flat() : workerIds);
    for (const sh of allShifts) {
      if (sh.status === "Cancelled" || sh.deleted) continue;
      const a = new Date(sh.startTime).getTime(), z = new Date(sh.endTime).getTime();
      if (!spans.some(([s, e]) => a < e && z > s)) continue;
      for (const w of workersOf(sh)) if (ids.has(w)) m.set(w, [...(m.get(w) ?? []), sh]);
    }
    return m;
  }, [allShifts, blocks, date, org.timezone, rotate, turns, workerIds]);
  const bookedText = (id: string) => (busyWith.get(id) ?? []).map((sh) => `${formatTime(sh.startTime, org.timezone)}-${formatTime(sh.endTime, org.timezone)} ${sh.clientName ?? ""}`).join("\n");
  const nameOf = (id: string) => caregivers.find((c) => c.id === id)?.name ?? "Staff";

  const needed = minWorkers(ratio, Math.max(clientIds.length, 1));
  const ratioProblem =
    !office && billing !== "billing" && clientIds.length > ratioCapacity(ratio) * Math.max(workerIds.length, 1)
      ? `${clientIds.length} clients at ${ratio} need at least ${needed} worker${needed > 1 ? "s" : ""} (or a wider ratio).`
      : null;

  const rotating = rotate && freq !== "none" && billing !== "billing";
  const canOffer = workerIds.length === 0 && !office && !rotating && billing !== "billing";

  const toggle = (list: string[], set: (v: string[]) => void, id: string) =>
    set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const visibleItems = (b: ShiftBlock) => {
    const fam = b.support_family || family;
    return items.filter((i) => !fam || i.familyKey === fam);
  };

  // Picking a sleepover type makes every block a sleepover; moving off one undoes it.
  const changeSetup = (v: SetupValue) => {
    if (v.typeId !== setup.typeId) {
      const next = types.find((t) => t.id === v.typeId);
      const prev = types.find((t) => t.id === setup.typeId);
      if (next?.sleepover) setBlocks((bs) => bs.map((b) => ({ ...b, is_sleepover: true })));
      else if (prev?.sleepover) setBlocks((bs) => bs.map((b) => ({ ...b, is_sleepover: false })));
    }
    setSetup(v);
  };

  const updateBlock = (i: number, patch: Partial<ShiftBlock>) =>
    setBlocks((bs) => bs.map((b, idx) => (idx === i ? { ...b, ...patch } : b)));

  async function submit() {
    setError(null);
    if (!office && clientIds.length === 0) return setError("Choose at least one client.");
    if (rotating && turns.every((t) => t.length === 0)) return setError("Put someone on at least one turn of the rotation.");
    if (office && !rotating && workerIds.length === 0) return setError("Choose who works the office shift.");
    if (blocks.some((b) => !b.start_time || !b.end_time)) return setError("Every shift needs a start and end time.");
    if (ratioProblem) return setError(ratioProblem);
    if (freq === "weekly" && weekdays.length === 0) return setError("Pick at least one day of the week.");
    if (siteId && siteInfo?.id !== siteId) return setError("Still loading the facility. Try again in a moment.");
    if (dates.length === 0) return setError("That repeat rule produces no dates. Check the end date.");
    if (!office && billing !== "cover" && !family && blocks.some((b) => !b.item_number && !b.support_family)) {
      if (!(await confirmDialog({ title: "Create these shifts without a price?", description: "Some shifts have no support family or cost code, so they cannot be priced yet.", confirmLabel: "Create anyway" }))) return;
    }
    setBusy(true);
    try {
      // Ask before anything is saved if a fund cannot cover every shift.
      const checks = await Promise.all(fundedClients.map(forecastInput).filter((x): x is ForecastInput => !!x).map((x) => billingRpc.forecast(x)));
      if (checks.some(hasGap)) { setGap({ forecasts: checks, dates, perDay: blocks.length }); return; }
      await save();
    } catch (e) {
      setError(parseRpcError(e).message);
    } finally {
      setBusy(false);
    }
  }

  /** `stopOn` ends the series early so every shift stays funded. */
  async function save(stopOn?: string) {
    setGap(null);
    setBusy(true);
    try {
      const input = {
        client_ids: office ? [] : clientIds, worker_ids: billing === "billing" || rotating ? [] : workerIds, site_id: siteId || null, ratio,
        support_family: office ? null : family || null, billing: office ? "standard" : billing,
        kind: office ? ("office" as const) : undefined, rotation: rotating ? turns : undefined,
        date, blocks: office ? blocks.map((b) => ({ ...b, item_number: null, is_sleepover: false })) : blocks, geofence_required: geofence === "default" ? null : geofence === "yes", notes: setup.instructions.trim() || undefined,
        skip_conflicts: skipConflicts,
        repeat: { freq, interval, weekdays: freq === "weekly" ? weekdays : undefined,
                  until: stopOn ?? (endMode === "until" ? until || undefined : undefined), count: endMode === "count" ? count : undefined },
      };
      const res = fundedClients.length
        ? await billingRpc.createFunded(input, Object.fromEntries(fundedClients.map((id) => [id, fundFor(id) || null])))
        : { ...(await shiftRpc.create(input)), unfunded: 0 };
      if (res.shift_ids.length && siteId && !useSiteAddress) await facilityApi.setShiftSite(res.shift_ids, siteId, false);
      if (res.shift_ids.length && (siteId || !setupIsEmpty(setup))) {
        await shiftRpc.setDetails(res.shift_ids, setupToDetails(setup, { includeNotes: false }));
      }
      let told: number | null = null;
      if (offering && canOffer && res.shift_ids.length) {
        // The shifts are saved by now, so a failure here must not look like nothing was created.
        try { told = (await matchApi.post(res.shift_ids, offer ?? offerRules)).told; }
        catch (e) { toast({ title: "Created, but not offered to staff", description: parseRpcError(e).message, variant: "destructive" }); }
      }
      toast({
        title: `${res.shift_ids.length} shift${res.shift_ids.length === 1 ? "" : "s"} created`,
        description: [told !== null && (told ? `Offered: ${told} staff told.` : "Offered, but nobody free meets the rules."), res.skipped.length && `${res.skipped.length} skipped because a worker was already booked.`, res.unfunded && `${res.unfunded} without a fund. See Finance, Missing funds.`].filter(Boolean).join(" ") || undefined,
      });
      onCreated?.();
      onClose();
    } catch (e) {
      setError(parseRpcError(e).message);
    } finally {
      setBusy(false);
    }
  }

  // Someone already picked (copying a shift, say) stays visible so they can be unticked.
  const filteredClients = localFirst(clients, siteInfo?.clients).filter((c) => (isBookable(c) || clientIds.includes(c.id)) && c.fullName.toLowerCase().includes(clientFilter.toLowerCase()));
  const filteredWorkers = localFirst(caregivers, siteInfo?.staff).filter((c) => c.name.toLowerCase().includes(workerFilter.toLowerCase()));

  return (
    <Dialog open={isOpen} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">{office && <BriefcaseBusiness className="h-5 w-5 text-primary" />}{copy ? "Copy shift" : office ? "New office shift" : "New shifts"}</DialogTitle>
          <DialogDescription>
            {office
              ? "Internal work such as training, admin or meetings. No client, never billed, and staff are clocked in and out automatically at the rostered times."
              : copy
              ? "Everything from the original shift is filled in. Change the date, people or times, then create. Nothing is saved until you do."
              : "Create one or many shifts at once: several time blocks a day, repeating, for one or more clients and workers."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-5">
          {!copy && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed bg-muted/30 px-3 py-2">
              <LayoutTemplate className="h-4 w-4 text-primary" />
              <Label htmlFor="tpl" className="text-sm">Template</Label>
              <select id="tpl" className={cn(selectCls, "h-8 max-w-xs flex-1 py-1")} value={applied?.id ?? ""}
                onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); if (t) applyTemplate(t); }}>
                <option value="">{templates.length ? "Start from a saved template" : "No templates yet"}</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}{t.description ? ` - ${t.description}` : ""}</option>)}
              </select>
              {applied && <span className="text-xs text-muted-foreground">Filled in from &ldquo;{applied.name}&rdquo;. Changes here don&apos;t touch the template.</span>}
            </div>
          )}
          {!office && <div role="radiogroup" aria-label="How these shifts are billed" className="grid gap-1.5 sm:grid-cols-3">
            {BILLING.map((b) => (
              <button key={b.id} type="button" role="radio" aria-checked={billing === b.id} title={b.hint} onClick={() => setBilling(b.id)}
                className={cn("rounded-lg border px-2.5 py-1.5 text-left", billing === b.id ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/60")}>
                <span className="flex items-center gap-1.5 text-sm font-medium"><b.icon className="h-3.5 w-3.5 text-primary" />{b.label}</span>
                <span className="block text-[11px] leading-snug text-muted-foreground">{b.hint}</span>
              </button>
            ))}
          </div>}
          <div className={cn("grid gap-4", !office && "md:grid-cols-2")}>
            {!office && <section className="space-y-2">
              <Label>Participants ({clientIds.length})</Label>
              <Input placeholder="Search clients" value={clientFilter} onChange={(e) => setClientFilter(e.target.value)} />
              <ScrollArea className="h-40 rounded-md border p-2">
                {filteredClients.map((c) => (
                  <label key={c.id} className="flex cursor-pointer items-center gap-2 py-1 text-sm">
                    <Checkbox checked={clientIds.includes(c.id)} onCheckedChange={() => toggle(clientIds, setClientIds, c.id)} />
                    {c.fullName}{siteInfo?.clients.includes(c.id) && <span className="text-xs text-primary">{site?.name}</span>}
                    {!isBookable(c) && <span className="text-xs text-destructive">{c.archivedAt ? "Archived" : statusMeta(c.status).label}: cannot be booked</span>}
                  </label>
                ))}
              </ScrollArea>
              <p className="text-xs text-muted-foreground">Only active clients are listed.</p>
            </section>}
            <section className="space-y-2">
              <Label>{office ? "Staff" : "Support workers"} ({billing === "billing" ? 0 : workerIds.length}) <span className="font-normal text-muted-foreground">{billing === "billing" ? "nobody works a billing shift" : "leave empty to offer later"}</span></Label>
              {billing === "billing" ? (
                <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">Billing shifts carry the client&apos;s supports for the invoice. Roster staff on care cover shifts so they&apos;re paid without billing twice.</p>
              ) : (<>
              {matchInput && !match.error && !byName ? (
                <div className="max-h-72 overflow-y-auto rounded-md border p-2">
                  <MatchList list={match.list} error={null} total={ranges.length} selected={workerIds} onPick={(m) => toggle(workerIds, setWorkerIds, m.caregiver_id)} search />
                </div>
              ) : <>
              <Input placeholder="Search workers" value={workerFilter} onChange={(e) => setWorkerFilter(e.target.value)} />
              <ScrollArea className="h-40 rounded-md border p-2">
                {filteredWorkers.map((c) => (
                  <label key={c.id} className="flex cursor-pointer items-center gap-2 py-1 text-sm">
                    <Checkbox checked={workerIds.includes(c.id)} onCheckedChange={() => toggle(workerIds, setWorkerIds, c.id)} />
                    <span className="flex-1">{c.name}{siteInfo?.staff.includes(c.id) && <span className="ml-2 text-xs text-primary">{site?.name}</span>}</span>
                    {workerIds.includes(c.id) && busyWith.has(c.id) && (
                      <span title={`Also booked:\n${bookedText(c.id)}`} className="flex items-center gap-1 rounded-full bg-amber-100 px-1.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                        <Blend className="h-3 w-3" />Booked for other shifts
                      </span>
                    )}
                  </label>
                ))}
              </ScrollArea>
              </>}
              {!matchInput ? <p className="text-xs text-muted-foreground">{office ? "Choose times" : "Choose a client and times"} to see who fits best.</p>
                : !match.error && <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setByName(!byName)}>{byName ? "Rank by best match" : "List everyone by name"}</Button>}
              </>)}
            </section>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            {!office && <div>
              <Label>Ratio (workers : clients)</Label>
              <select className={selectCls} value={ratio} onChange={(e) => setRatio(e.target.value)}>
                {["1:1", "1:2", "1:3", "1:4", "1:5"].map((r) => <option key={r}>{r}</option>)}
              </select>
            </div>}
            <div>
              <Label htmlFor="new-shift-site">Facility (optional)</Label>
              <select id="new-shift-site" className={selectCls} value={siteId} onChange={(e) => { setSiteId(e.target.value); setUseSiteAddress(true); }}>
                <option value="">{office ? "No facility" : "None, at the client's address"}</option>
                <FacilityOptions facilities={facilities} />
              </select>
            </div>
            {!office && <div>
              <Label>Support family (price guide)</Label>
              <select className={selectCls} value={family} onChange={(e) => setFamily(e.target.value)}>
                <option value="">None - choose a cost code per shift</option>
                {families.map((f) => <option key={f.familyKey} value={f.familyKey}>{f.label}</option>)}
              </select>
            </div>}
          </div>
          {site && (
            <section className="space-y-3 rounded-md border bg-muted/20 p-3">
              <AddressChoice name="new-shift-address" value={useSiteAddress} onChange={setUseSiteAddress} facility={site} clientAddress={clients.find((c) => c.id === clientIds[0])?.address} />
              {residents.some((c) => !clientIds.includes(c.id)) && (
                <Button type="button" size="sm" variant="outline" onClick={() => setClientIds([...new Set([...clientIds, ...residents.map((c) => c.id)])])}>Add everyone at {site.name} ({residents.length})</Button>
              )}
              {warnings.map((w) => <p key={w} className="flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-300"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />{w} You can still book it.</p>)}
            </section>
          )}
          {ratioProblem && <p className="text-sm text-amber-700">{ratioProblem}</p>}

          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>Shifts each day</Label>
              <div className="flex flex-wrap gap-1">
                {!office && <Button type="button" size="sm" variant="outline" className="border-violet-300 text-violet-800 dark:text-violet-200" title="Evening 17:00-22:00, sleepover 22:00-06:00, morning 06:00-09:00 the next day. The sleepover allowance applies only to the sleeping hours."
                  onClick={() => setBlocks(SLEEPOVER_NIGHT.map((b) => ({ ...b })))}>
                  <Moon className="mr-1 h-3 w-3" />Sleepover night (3 shifts)
                </Button>}
                {PRESETS.filter((p) => !office || !p.block.is_sleepover).map((p) => (
                  <Button key={p.label} type="button" size="sm" variant="outline" onClick={() => setBlocks((b) => [...b, { ...p.block }])}>
                    <Plus className="mr-1 h-3 w-3" />{p.label}
                  </Button>
                ))}
              </div>
            </div>
            {blocks.map((b, i) => (
              <div key={i} className="grid gap-2 rounded-md border p-3 md:grid-cols-12">
                <div className="md:col-span-2"><Label className="text-xs">Start</Label><Input type="time" step={step} className="px-2" value={b.start_time} onChange={(e) => updateBlock(i, { start_time: e.target.value })} /></div>
                <div className="md:col-span-2"><Label className="text-xs">End</Label><Input type="time" step={step} className="px-2" value={b.end_time} onChange={(e) => updateBlock(i, { end_time: e.target.value })} /></div>
                {office ? <div className="md:col-span-7" /> : <><div className="md:col-span-5">
                  <Label className="text-xs">Cost code (price guide)</Label>
                  <select className={selectCls} value={b.item_number ?? ""} onChange={(e) => updateBlock(i, { item_number: e.target.value || null })}>
                    <option value="">Automatic by time of day</option>
                    {visibleItems(b).map((it) => (
                      <option key={it.itemNumber} value={it.itemNumber}>{it.itemNumber} - {it.name} ({money(it.priceNational)}/{it.unit.toLowerCase()})</option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col justify-end gap-1 pb-1 text-sm md:col-span-2">
                  <label className="flex items-center gap-2"><Checkbox checked={!!b.is_sleepover} onCheckedChange={(v) => updateBlock(i, { is_sleepover: !!v })} /> Sleepover</label>
                  <label className="flex items-center gap-2" title="For the morning after a sleepover"><Checkbox checked={!!b.next_day} onCheckedChange={(v) => updateBlock(i, { next_day: !!v })} /> Starts next day</label>
                </div></>}
                <div className="flex items-end justify-end md:col-span-1">
                  <Button type="button" size="icon" variant="ghost" disabled={blocks.length === 1} onClick={() => setBlocks((bs) => bs.filter((_, idx) => idx !== i))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                {b.end_time && b.start_time && <BlockLength b={b} />}
              </div>
            ))}
          </section>

          <section className="grid gap-4 rounded-md border p-3 sm:grid-cols-4">
            <div><Label>First date</Label><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
            <div>
              <Label>Repeat</Label>
              <select className={selectCls} value={freq} onChange={(e) => setFreq(e.target.value as any)}>
                <option value="none">Does not repeat</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </select>
            </div>
            {freq !== "none" && (
              <>
                <div><Label>Every</Label><Input type="number" min={1} max={12} value={interval} onChange={(e) => setIntervalN(Math.max(1, Number(e.target.value) || 1))} /></div>
                <div>
                  <Label>Ends</Label>
                  <select className={selectCls} value={endMode} onChange={(e) => setEndMode(e.target.value as any)}>
                    <option value="count">After a number of days</option>
                    <option value="until">On a date</option>
                  </select>
                </div>
                {freq === "weekly" && (
                  <div className="flex flex-wrap gap-1 sm:col-span-4">
                    {WEEKDAYS.map(([n, label]) => (
                      <Button key={n} type="button" size="sm" variant={weekdays.includes(n) ? "default" : "outline"} onClick={() => toggle(weekdays.map(String), (v) => setWeekdays(v.map(Number)), String(n))}>
                        {label}
                      </Button>
                    ))}
                  </div>
                )}
                {billing !== "billing" && (
                  <div className="space-y-2 rounded-md bg-muted/40 p-2.5 sm:col-span-4">
                    <label className="flex items-start gap-2 text-sm">
                      <Checkbox className="mt-0.5" checked={rotate} onCheckedChange={(v) => { setRotate(!!v); if (v && workerIds.length) setTurns([workerIds, []]); }} />
                      <span><span className="flex items-center gap-1 font-medium"><Shuffle className="h-3.5 w-3.5 text-primary" />Rotate staff</span>
                        <span className="block text-xs text-muted-foreground">A different person each {freq === "daily" ? "time" : "week"}, in turn: A, B, A, B. Leave a turn empty to roster it as an unassigned shift.</span></span>
                    </label>
                    {rotate && (
                      <div className="space-y-1.5">
                        {turns.map((t, ti) => (
                          <div key={ti} className="flex flex-wrap items-center gap-1.5 rounded-md border bg-background p-1.5">
                            <span className="w-20 text-xs font-semibold">{freq === "daily" ? `Turn ${ti + 1}` : `Week ${ti + 1}`}</span>
                            {t.map((id) => (
                              <span key={id} className="flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs">
                                {nameOf(id)}{busyWith.has(id) && ti === 0 && <Blend className="h-3 w-3 text-amber-600" aria-label="Booked for other shifts" />}
                                <button type="button" aria-label={`Take ${nameOf(id)} off week ${ti + 1}`} onClick={() => setTurns(turns.map((x, j) => (j === ti ? x.filter((y) => y !== id) : x)))}><X className="h-3 w-3" /></button>
                              </span>
                            ))}
                            <select className="h-7 rounded-md border border-input bg-background px-1.5 text-xs" value="" aria-label={`Add staff to turn ${ti + 1}`}
                              onChange={(e) => e.target.value && setTurns(turns.map((x, j) => (j === ti && !x.includes(e.target.value) ? [...x, e.target.value] : x)))}>
                              <option value="">{t.length ? "Add" : "Unassigned. Add staff"}</option>
                              {caregivers.filter((c) => !t.includes(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                            {turns.length > 2 && <Button type="button" size="icon" variant="ghost" className="ml-auto h-7 w-7" aria-label={`Remove turn ${ti + 1}`} onClick={() => setTurns(turns.filter((_, j) => j !== ti))}><Trash2 className="h-3.5 w-3.5" /></Button>}
                          </div>
                        ))}
                        {turns.length < 8 && <Button type="button" size="sm" variant="ghost" onClick={() => setTurns([...turns, []])}><Plus className="mr-1 h-3.5 w-3.5" />Add a turn</Button>}
                        <p className="text-xs text-muted-foreground">Rotation replaces the {office ? "staff" : "support workers"} picked above. The first date is turn 1.</p>
                      </div>
                    )}
                  </div>
                )}
                <div className="sm:col-span-2">
                  {endMode === "count"
                    ? <><Label>Number of days</Label><Input type="number" min={1} max={366} value={count} onChange={(e) => setCount(Math.max(1, Number(e.target.value) || 1))} /></>
                    : <><Label>Last date</Label><Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></>}
                </div>
              </>
            )}
          </section>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label>Arrival check (location)</Label>
              <select className={selectCls} value={geofence} onChange={(e) => setGeofence(e.target.value as any)}>
                <option value="default">Use organisation setting</option>
                <option value="yes">Worker must be at the address to start</option>
                <option value="no">Do not check location</option>
              </select>
            </div>
          </div>

          {fundedClients.length > 0 && (
            <section className="space-y-4 rounded-md border p-3">
              {fundedClients.map((id) => (
                <ClientFund key={id} name={clients.find((c) => c.id === id)?.fullName ?? "Client"} funds={fundsOf(id)} value={fundFor(id)} date={date} input={forecastInput(id)} onChange={(v) => setChosenFund((m) => ({ ...m, [id]: v }))} id={id} />
              ))}
            </section>
          )}

          <section className="space-y-3 rounded-md border p-3">
            <Label>Shift setup</Label>
            <ShiftSetupFields value={setup} onChange={changeSetup} types={types} clientCount={clientIds.length} />
          </section>

          {canOffer && (
            <section className="space-y-3 rounded-md border p-3">
              <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={offering} onCheckedChange={(v) => setOffering(!!v)} /><span><b className="font-medium">Offer to staff once created</b><span className="block text-muted-foreground">People who qualify are told and can ask for {totalShifts === 1 ? "it" : "them"} in the app.</span></span></label>
              {offering && <OfferFields v={offer ?? offerRules} onChange={setOffer} match={matchInput} siteId={siteId || null} />}
            </section>
          )}

          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={skipConflicts} onCheckedChange={(v) => setSkipConflicts(!!v)} />
            If a worker is already booked, skip that day instead of stopping
          </label>

          {busyWith.size > 0 && (
            <p className="flex items-start gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <Blend className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{[...busyWith.keys()].map(nameOf).join(", ")} {busyWith.size === 1 ? "is" : "are"} booked for other shifts on {date}.{" "}
                {org.allowStaffOverlap ? "Double booking is allowed for your account, so these will save and be marked on the roster." : "Pick someone else, or tick the box above to skip the days they're booked."}</span>
            </p>
          )}
          {error && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        </div>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{totalShifts} shift{totalShifts === 1 ? "" : "s"} will be created</Badge>
          {!copy && (
            <Popover open={tplOpen} onOpenChange={setTplOpen}>
              <PopoverTrigger asChild>
                <Button type="button" variant="ghost" size="sm"><BookmarkPlus className="mr-1 h-4 w-4" />Save as template</Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80 space-y-2">
                <p className="text-sm font-semibold">Save this setup</p>
                <p className="text-xs text-muted-foreground">Clients, staff, times, billing, site, tasks and instructions are saved. Dates are not: you pick them each time.</p>
                <div><Label htmlFor="tpl-name" className="text-xs">Name</Label><Input id="tpl-name" maxLength={80} value={tplName} onChange={(e) => setTplName(e.target.value)} placeholder="e.g. Cara weekday mornings" /></div>
                <div><Label htmlFor="tpl-desc" className="text-xs">Description (optional)</Label><Input id="tpl-desc" maxLength={300} value={tplDesc} onChange={(e) => setTplDesc(e.target.value)} /></div>
                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  {applied && <Button size="sm" variant="outline" disabled={!tplName.trim()} onClick={() => void storeTemplate(true)}>Update &ldquo;{applied.name}&rdquo;</Button>}
                  <Button size="sm" disabled={!tplName.trim()} onClick={() => void storeTemplate(false)}>{applied ? "Save as new" : "Save template"}</Button>
                </div>
              </PopoverContent>
            </Popover>
          )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={submit} disabled={busy}>{busy ? "Creating..." : "Create shifts"}</Button>
          </div>
        </DialogFooter>
        {gap && <FundGapDialog gap={gap} onClose={() => setGap(null)} onChoose={(stopOn) => void save(stopOn)} />}
      </DialogContent>
    </Dialog>
  );
}

function ClientFund({ id, name, funds, value, date, input, onChange }: { id: string; name: string; funds: FundOption[]; value: string; date: string; input: ForecastInput | null; onChange: (v: string) => void }) {
  const forecast = useForecast(input);
  return <FundPicker id={`fund-${id}`} label={`Fund for ${name}`} funds={funds} value={value} date={date} forecast={forecast} onChange={onChange} />;
}

/** How long a block runs, and that it finishes the next day when the end is at or before the start. */
function BlockLength({ b }: { b: ShiftBlock }) {
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  let mins = toMin(b.end_time) - toMin(b.start_time);
  const overnight = mins <= 0;
  if (overnight) mins += 1440;
  const h = Math.round((mins / 60) * 100) / 100;
  return (
    <p className={"text-xs md:col-span-12 " + (overnight ? "text-violet-700 dark:text-violet-300" : "text-muted-foreground")}>
      {b.next_day && "Starts the day after the date below. "}
      {overnight ? `Overnight: finishes the next day at ${b.end_time}. ${h} h in total.` : `${h} h.`}
      {!overnight && b.is_sleepover && " Sleepovers usually run overnight, for example 22:00 to 06:00."}
      {h > 16 && " That is a long shift: check the start and end times."}
    </p>
  );
}
