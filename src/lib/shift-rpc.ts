import { supabase } from "@/lib/supabase/client";

/** Database errors are raised as "code: message"; split them so the UI can show the message and branch on the code. */
export function parseRpcError(e: unknown): { code: string; message: string } {
  const raw = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as any).message) : String(e);
  const m = /^([a-z_]+): ([\s\S]*)$/.exec(raw);
  return m ? { code: m[1], message: m[2] } : { code: "error", message: raw };
}

async function call<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export type Scope = "this" | "following" | "all";

export type NdisCancelReason = "health" | "family" | "transport" | "other";
export const NDIS_CANCEL_REASONS: { value: NdisCancelReason; label: string }[] = [
  { value: "health", label: "No show due to health reasons" },
  { value: "family", label: "No show due to family issues" },
  { value: "transport", label: "No show due to unavailability of transport" },
  { value: "other", label: "Other" },
];

export type ShiftTask = { label: string; mandatory?: boolean };
/** Only the keys you pass are changed. */
export type ShiftDetails = Partial<{
  shift_type_id: string | null;
  bonus_amount: number;
  planned_break_minutes: number;
  break_paid: boolean;
  address: string | null;
  dropoff_address: string | null;
  notes: string | null;
  tasks: ShiftTask[];
  require_client_signature: boolean;
  require_worker_signature: boolean;
  confirmation_required: boolean;
}>;

export type TripKind = "to_shift" | "in_shift" | "return";
export const TRIP_KINDS: { value: TripKind; label: string }[] = [
  { value: "to_shift", label: "Travel to the shift" },
  { value: "in_shift", label: "During the shift" },
  { value: "return", label: "Return travel" },
];

export type ShiftBlock = {
  start_time: string; // "HH:MM" in the organisation's timezone
  end_time: string; // earlier than start_time means it ends the next day
  support_family?: string | null;
  item_number?: string | null; // explicit cost code; null = resolve from time band
  is_sleepover?: boolean;
  /** Starts the day after the chosen date (the morning after a sleepover). */
  next_day?: boolean;
  notes?: string;
};

export type ActivityFilter = { from?: string; to?: string; entity?: string; entityId?: string; userId?: string; search?: string; before?: number; limit?: number };
export type ActivityEntry = {
  id: number; created_at: string; entity: string; entity_id: string | null; action: string; label: string | null; reason: string | null;
  user_id: string | null; user_name: string; meta: { changes?: Record<string, unknown>; label?: string; staff_id?: string; client_id?: string; [k: string]: unknown } | null; shift_id: string | null;
};

export type RepeatRule = {
  freq: "none" | "daily" | "weekly";
  interval?: number;
  weekdays?: number[]; // ISO: Monday = 1 ... Sunday = 7
  until?: string; // YYYY-MM-DD
  count?: number;
};

export type CreateShiftsInput = {
  client_ids: string[];
  worker_ids: string[];
  site_id?: string | null;
  ratio?: string;
  required_workers?: number;
  geofence_required?: boolean | null;
  notes?: string;
  allow_overlap?: boolean;
  skip_conflicts?: boolean;
  service_type?: string;
  support_family?: string | null;
  date: string;
  blocks: ShiftBlock[];
  repeat?: RepeatRule;
  /** standard (default), cover (worked, not billed) or billing (billed, nobody works it). */
  billing?: "standard" | "cover" | "billing";
  /** office: internal work with no client (client_ids must be empty). */
  kind?: "client" | "office";
  /** Rotate staff on a repeating shift: one list per turn (week by week; an empty list leaves that turn unassigned). */
  rotation?: string[][];
};

export type ShiftOverlap = {
  shift_id: string; caregiver_id: string; other_id: string; other_start: string; other_end: string; other_label: string; other_office: boolean;
};

export type CostState = "profitable" | "low" | "loss" | "not_costed" | "cover" | "billing" | "office" | "cancelled";
export type CostWorker = {
  caregiver_id: string; name: string; hours: number; base: number; bonus: number; ot15_hours: number; ot2_hours: number;
  overtime: number; manual_overtime: boolean; travel: number; rate_missing: boolean;
};
export type CostLine = { kind: "line" | "charge"; client: string; item: string; name: string | null; band?: string | null; start: string; units: number; rate: number; amount: number };
export type ShiftCost = {
  id: string; state: CostState; reason: string | null; overtime: boolean;
  /** Only with full access. */
  revenue?: number; cost?: number; margin?: number | null; margin_pct?: number | null; actual?: boolean; super_pct?: number;
  workers?: CostWorker[]; lines?: CostLine[] | null;
};
export type RosterCosting = { access: "full" | "indicator"; low_pct: number; loss_pct: number; shifts: ShiftCost[] };

export type BulkChanges = {
  staff?: { mode: "replace" | "add" | "remove" | "unassign"; ids?: string[] };
  client?: string;
  shift_type_id?: string | null;
  time?: { start: string; end: string };
  address?: string;
  notes?: string;
  published?: boolean;
};
export type BulkRow = {
  id: string; date: string; start: string; end: string; ok: boolean; blocked: string | null; error: string | null;
  conflicts: { kind: "overlap" | "leave"; caregiver_id: string; text: string }[];
};
export type BulkResult = { applied: boolean; ok: number; skipped: number; clients: number; rows: BulkRow[] };

export type AwakePeriod = {
  id: string; shift_id: string; caregiver_id: string; started_at: string; ended_at: string; note: string | null;
  status: "pending" | "approved" | "declined"; decision_note: string | null; billed: boolean; decided_at: string | null;
};

export type CreateShiftsResult = {
  shift_ids: string[];
  series_ids: string[];
  skipped: { date: string; block: number; worker: string; reason: string }[];
};

export type ShiftTravel = {
  mmm: number | null;
  /** Most minutes claimable per worker per trip; null when there is no set limit (MMM 6-7). */
  cap: number | null;
  clients: number;
  billed: boolean;
  trips: { id: string; kind: "to_shift" | "return"; km: number; minutes: number | null; claimable: number; worker: string }[];
};

export type CopyRosterResult = {
  created: number; duplicates: number; recurring: number; hours: number; draft: boolean; staff_told: number; dry_run: boolean;
  shift_ids: string[];
  dropped: { date: string; staff: string; client: string; reason: "busy" | "leave" | "inactive" }[];
};

/** One block of a house day: who is needed then and what the residents are billed for it. */
export type HouseBlock = {
  start: string; end: string; label?: string; staff: number; sleepover?: boolean;
  ratio?: string | null; item_number?: string | null; support_family?: string | null;
};
export type HousePlanInput = {
  site_id: string; client_ids: string[]; from: string; to: string; blocks: HouseBlock[];
  billing: boolean; cover: boolean; dry_run?: boolean; notes?: string; cover_type_id?: string | null;
};
export type HousePlanResult = {
  days: number; billing: number; cover: number; duplicates: number; staff_hours: number; billed_hours: number;
  shift_ids: string[]; dry_run: boolean;
};
export type HouseDay = {
  date: string; billed_hours: number; residents: number; cover_needed: number; cover_filled: number; open_shifts: number;
  /** minutes of billed time with nobody rostered at the house */
  uncovered: number;
};
export type StaffSuggestion = {
  caregiver_id: string; name: string; avatar_url: string | null; on_team: boolean; past_shifts: number;
  hours_this_week: number; score: number; reasons: string[];
};
export type TravelTrip = {
  id: string; date: string; kind: "to_shift" | "in_shift" | "return" | null; km: number; minutes: number | null;
  worker: string; caregiver_id: string; client: string | null; shift_id: string | null; shift_start: string | null;
  approved: boolean; vehicle: string; company: boolean; rego: string | null; reimburse: number;
  odometer_start: number | null; odometer_end: number | null; purpose: string | null;
  corrected_from: number | null; correction_reason: string | null; usual: number | null;
  flags: ("unusual" | "long" | "unregistered" | "corrected")[];
};

export type FundingPosition = {
  client_id: string; checked: boolean; reason?: string; over?: boolean; hours: number; hours_left?: number | null;
  estimate?: number; remaining?: number; category?: string;
};

export const shiftRpc = {
  create: (input: CreateShiftsInput) => call<CreateShiftsResult>("create_shifts", { p: input }),
  split: (shiftId: string, at: string, opts: { itemNumber?: string | null; family?: string | null; sleepover?: boolean | null } = {}) =>
    call<string>("split_shift", {
      p_shift: shiftId, p_at: at, p_item_number: opts.itemNumber ?? null,
      p_support_family: opts.family ?? null, p_is_sleepover: opts.sleepover ?? null,
    }),
  splitSeries: (shiftId: string, time: string, scope: Scope, opts: { itemNumber?: string | null; family?: string | null; sleepover?: boolean | null } = {}) =>
    call<{ new_shift_ids: string[]; skipped: { shift_id: string; date: string; reason: string }[] }>("split_series", {
      p_shift: shiftId, p_time: time, p_scope: scope, p_item_number: opts.itemNumber ?? null,
      p_support_family: opts.family ?? null, p_is_sleepover: opts.sleepover ?? null,
    }),
  addWorker: (shiftId: string, caregiverId: string, scope: Scope = "this") =>
    call<{ added: number; skipped: unknown[] }>("add_shift_worker", { p_shift: shiftId, p_caregiver: caregiverId, p_scope: scope }),
  removeWorker: (shiftId: string, caregiverId: string, scope: Scope = "this") =>
    call<number>("remove_shift_worker", { p_shift: shiftId, p_caregiver: caregiverId, p_scope: scope }),
  addClient: (shiftId: string, clientId: string, scope: Scope = "this") =>
    call<{ added: number; skipped: unknown[] }>("add_shift_client", { p_shift: shiftId, p_client: clientId, p_scope: scope }),
  removeClient: (shiftId: string, clientId: string) => call<void>("remove_shift_client", { p_shift: shiftId, p_client: clientId }),
  /** by "client" = client is billed and staff are paid; "provider" = no charge, no pay. */
  cancel: (ids: string[], reason: string | null, by: "client" | "provider", opts: { ndisReason?: NdisCancelReason | null; notify?: boolean } = {}) =>
    call<number>("cancel_shifts", { p_ids: ids, p_reason: reason, p_pay: by === "client", p_by: by, p_ndis_reason: opts.ndisReason ?? null, p_notify: !!opts.notify }),
  rebook: (shiftId: string) => call<void>("rebook_shift", { p_shift: shiftId }),
  setDetails: (ids: string[], details: ShiftDetails) => call<number>("set_shift_details", { p_ids: ids, p: details }),
  completeTask: (taskId: string, done: boolean) => call<void>("complete_shift_task", { p_task: taskId, p_done: done }),
  /** Own start/end for one worker on the shift; pass nulls to follow the shift's times again. */
  setWorkerTimes: (shiftId: string, caregiverId: string, start: string | null, end: string | null) =>
    call<void>("set_worker_times", { p_shift: shiftId, p_caregiver: caregiverId, p_start: start, p_end: end }),
  addCharge: (shiftId: string, clientIds: string[], item: string, quantity: number, description?: string | null, unitPrice?: number | null) =>
    call<number>("add_shift_charge", { p_shift: shiftId, p_clients: clientIds, p_item: item, p_quantity: quantity, p_description: description ?? null, p_unit_price: unitPrice ?? null }),
  removeCharge: (id: string) => call<void>("remove_shift_charge", { p_id: id }),
  deleteTrip: (id: string) => call<void>("delete_trip", { p_id: id }),
  editNote: (id: string, note: string) => call<void>("edit_shift_note", { p_id: id, p_note: note }),
  /** Approve or decline a staff member's shift request. Returns the shift id when approved. */
  decideRequest: (id: string, approve: boolean, note?: string | null) =>
    call<string | null>("decide_shift_request", { p_id: id, p_approve: approve, p_note: note ?? null }),
  /** Bill one client's time on a shift in parts (an empty list removes the split). Returns the number of parts. */
  setSplits: (shiftId: string, clientId: string, parts: Record<string, unknown>[]) =>
    call<number>("set_client_splits", { p_shift: shiftId, p_client: clientId, p_splits: parts }),
  /** Travel minutes logged on the shift and how much can be billed under the client's MMM area (office only). */
  travel: (shiftId: string) => call<ShiftTravel>("shift_travel", { p_shift: shiftId }),
  /** Bill the claimable travel time as a charge per client. Returns the hours billed per client. */
  billTravel: (shiftId: string, includeReturn: boolean) =>
    call<number>("bill_shift_travel", { p_shift: shiftId, p_include_return: includeReturn }),
  /** The shift's cost against each client's remaining plan budget (office only). */
  funding: (shiftId: string) => call<FundingPosition[]>("shift_funding", { p_shift: shiftId }),
  remove: (shiftId: string, scope: Scope = "this") => call<number>("delete_shifts", { p_shift: shiftId, p_scope: scope }),
  publish: (shiftId: string) => call<void>("publish_shift", { p_shift: shiftId }),
  /** Send a shift to chosen staff and every member of chosen teams. People already working then are skipped. */
  advertise: (shiftId: string, staffIds: string[], teamIds: string[], message: string) =>
    call<{ sent: number; busy: number }>("advertise_shift", { p_shift: shiftId, p_staff: staffIds, p_teams: teamIds, p_message: message }),
  withdrawAdvert: (shiftId: string) => call<number>("withdraw_advert", { p_shift: shiftId }),
  publishRoster: (ids: string[]) => call<{ published: number; staff: number; unassigned: number }>("publish_roster", { p_ids: ids }),
  unpublishRoster: (ids: string[]) => call<{ unpublished: number; staff: number }>("unpublish_roster", { p_ids: ids }),
  setDraftRostering: (on: boolean, from: string | null = null) =>
    call<{ on: boolean; unpublished?: number; published?: number; staff?: number }>("set_draft_rostering", { p_on: on, p_from: from }),
  copyRoster: (p: { from: string; to: string; target: string; keepStaff: boolean; dryRun: boolean; clients?: string[] | null; staff?: string[] | null }) =>
    call<CopyRosterResult>("copy_roster", {
      p_from: p.from, p_to: p.to, p_target: p.target, p_keep_staff: p.keepStaff, p_dry_run: p.dryRun,
      p_clients: p.clients?.length ? p.clients : null, p_staff: p.staff?.length ? p.staff : null,
    }),
  approve: (shiftId: string, useScheduled = false) => call<void>("approve_shift", { p_shift: shiftId, p_use_scheduled: useScheduled }),
  approveMany: (ids: string[], useScheduled = false) =>
    call<{ approved: number; failed: { shift_id: string; error: string }[] }>("approve_shifts", { p_ids: ids, p_use_scheduled: useScheduled }),
  reject: (shiftId: string, reason: string) => call<void>("reject_shift", { p_shift: shiftId, p_reason: reason }),
  unapprove: (shiftId: string) => call<void>("unapprove_shift", { p_shift: shiftId }),
  adjust: (shiftId: string, caregiverId: string, clockIn: string | null, clockOut: string | null, breakMinutes = 0) =>
    call<void>("adjust_shift_worker", { p_shift: shiftId, p_caregiver: caregiverId, p_in: clockIn, p_out: clockOut, p_break: breakMinutes }),
  /** New local times ("HH:MM"); an end at or before the start finishes next day. `date` moves a single shift. */
  reschedule: (shiftId: string, start: string, end: string, scope: Scope = "this", date: string | null = null) =>
    call<{ updated: number; skipped: { shift_id: string; date: string; reason: string }[] }>("reschedule_shift", {
      p_shift: shiftId, p_start: start, p_end: end, p_scope: scope, p_date: date,
    }),
  syncStatuses: () => call<number>("sync_shift_statuses"),
  /** Sleepover changeovers, then late and no-show statuses. Also runs every 5 minutes on the server. */
  runShiftClock: () => call<{ changeovers: number; statuses: number; office: number }>("run_shift_clock"),
  overlaps: (from: string, to: string, shiftId: string | null = null) =>
    call<ShiftOverlap[]>("shift_overlaps", { p_from: from, p_to: to, p_shift: shiftId }),
  costing: (from: string, to: string, ids: string[] | null = null) =>
    call<RosterCosting>("roster_costing", { p_from: from, p_to: to, p_ids: ids }),
  bulkEdit: (ids: string[], changes: BulkChanges, opts: { apply?: boolean; allowConflicts?: boolean; notify?: boolean } = {}) =>
    call<BulkResult>("bulk_edit_shifts", { p_ids: ids, p_changes: changes, p_apply: !!opts.apply, p_allow_conflicts: !!opts.allowConflicts, p_notify: !!opts.notify }),
  logAwake: (shiftId: string, start: string, end: string, note: string | null, caregiverId: string | null = null) =>
    call<string>("log_awake", { p_shift: shiftId, p_start: start, p_end: end, p_note: note, p_caregiver: caregiverId }),
  decideAwake: (id: string, approve: boolean, note: string | null = null, billItem: string | null = null) =>
    call<void>("decide_awake", { p_id: id, p_approve: approve, p_note: note, p_bill_item: billItem }),
  removeAwake: (id: string) => call<void>("remove_awake", { p_id: id }),
  useTemplate: (id: string) => call<void>("use_shift_template", { p_id: id }),
  activityFeed: (f: ActivityFilter = {}) => call<ActivityEntry[]>("activity_feed", {
    p_from: f.from ?? null, p_to: f.to ?? null, p_entity: f.entity ?? null, p_entity_id: f.entityId ?? null,
    p_user: f.userId ?? null, p_search: f.search ?? null, p_before: f.before ?? null, p_limit: f.limit ?? 100,
  }),
  setBillingMode: (ids: string[], mode: "standard" | "cover" | "billing") =>
    call<{ changed: number }>("set_billing_mode", { p_ids: ids, p_mode: mode }),
  planHouse: (p: HousePlanInput) => call<HousePlanResult>("plan_house_roster", { p }),
  houseCheck: (siteId: string, from: string, to: string) => call<HouseDay[]>("house_check", { p_site: siteId, p_from: from, p_to: to }),
  /** Ranked staff for times that aren't saved yet (ISO instants). */
  suggestFor: (p: { start: string; end: string; clients: string[]; sleepover?: boolean; exclude?: string[]; limit?: number }) =>
    call<StaffSuggestion[]>("suggest_staff_for", {
      p_start: p.start, p_end: p.end, p_clients: p.clients, p_sleepover: !!p.sleepover, p_ignore: null,
      p_exclude: p.exclude ?? [], p_limit: p.limit ?? 6,
    }),
  setOvertime: (shiftId: string, caregiverId: string, on: boolean) =>
    call<void>("set_worker_overtime", { p_shift: shiftId, p_caregiver: caregiverId, p_on: on }),
  correctTrip: (id: string, km: number, reason: string) => call<void>("correct_trip", { p_id: id, p_km: km, p_reason: reason }),
  travelReview: (from: string, to: string) => call<TravelTrip[]>("travel_review", { p_from: from, p_to: to }),
};
