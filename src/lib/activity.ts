/** Words for the activity log, shared by the shift history and the account-wide Activity log page. */

export const SHIFT_ACTIONS: Record<string, string> = {
  shifts_created: "Shift created",
  rescheduled: "Time changed",
  shift_split: "Split",
  shift_details_updated: "Setup changed",
  shift_cancelled: "Cancelled",
  shift_rebooked: "Rebooked",
  shift_approved: "Approved",
  shift_unapproved: "Approval removed",
  shift_rejected: "Sent back to staff",
  times_adjusted: "Recorded times corrected",
  assigned: "Staff assigned",
  unassigned: "Staff unassigned",
  sms_sent: "SMS sent",
  shift_confirmed: "Staff confirmed",
  shift_declined: "Staff declined",
  worker_times_set: "Staff times changed",
  billing_changed: "Billing changed",
  shift_site_changed: "Facility changed",
  shift_offered: "Offered to staff",
  shift_offer_ended: "Stopped offering to staff",
  charge_added: "Charge added",
  charge_removed: "Charge removed",
  note_edited: "Progress note corrected",
  shift_requested: "Requested by staff in the app",
  travel_billed: "Provider travel billed",
  billing_split: "Billing split into parts",
  shift_advertised: "Advertised",
  advert_interested: "Replied: can do it",
  advert_declined: "Replied: can't do it",
  advert_taken: "Took the advertised shift",
  advert_withdrawn: "Advert withdrawn",
  split_removed: "Billing split removed",
  shift_change_approved: "Staff change approved",
  shift_change_declined: "Staff change declined",
  shift_request_withdrawn: "Staff withdrew their change request",
  shift_published: "Published to staff",
  shift_unpublished: "Taken back to draft",
  shift_handed_back: "Handed back by staff",
  shift_listed: "Put on the job board",
  roster_copied: "Copied from another shift",
  kiosk_note: "Note from the site display",
  billing_mode: "Billing changed",
  house_planned: "Made by the house planner",
  overtime_on: "Tagged as overtime",
  overtime_off: "Overtime tag removed",
  trip_corrected: "Trip distance corrected",
  auto_clock_in: "Clocked in automatically (sleepover changeover)",
  auto_clock_out: "Clocked out automatically (sleepover changeover)",
  draft_rostering_on: "Draft rostering turned on",
  draft_rostering_off: "Draft rostering turned off",
  client_changed: "Client changed",
  bulk_edited: "Changed in a bulk edit",
  auto_approved: "Approved automatically (clocked on time)",
  awake_logged: "Awake time logged",
  awake_approved: "Awake time approved",
  awake_declined: "Awake time declined",
  awake_removed: "Awake time removed",
};

/** Resource types, in the order the filter lists them. */
export const ENTITIES: { id: string; label: string; one: string }[] = [
  { id: "shift", label: "Shifts", one: "shift" },
  { id: "client", label: "Clients", one: "client" },
  { id: "staff", label: "Staff", one: "staff member" },
  { id: "user", label: "Users and access", one: "user" },
  { id: "leave", label: "Leave", one: "leave request" },
  { id: "account", label: "Organisation settings", one: "organisation settings" },
  { id: "payroll_settings", label: "Payroll settings", one: "payroll settings" },
  { id: "shift_type", label: "Shift types", one: "shift type" },
  { id: "shift_template", label: "Shift templates", one: "shift template" },
  { id: "team", label: "Teams", one: "team" },
  { id: "team_member", label: "Team members", one: "team membership" },
  { id: "site", label: "Sites and houses", one: "site" },
  { id: "vehicle", label: "Vehicles", one: "vehicle" },
  { id: "pay_rate", label: "Pay rates", one: "pay rate" },
  { id: "plan", label: "NDIS plans", one: "plan" },
  { id: "plan_budget", label: "Plan budgets", one: "plan budget" },
  { id: "invoice", label: "Invoices", one: "invoice" },
  { id: "timesheet", label: "Timesheets", one: "timesheet" },
  { id: "holiday", label: "Public holidays", one: "public holiday" },
  { id: "policy", label: "Policies and terms", one: "policy" },
  { id: "other", label: "Other", one: "record" },
];

const VERB: Record<string, string> = { created: "Added", updated: "Changed", deleted: "Removed" };

/** "Changed client", "Added vehicle", or the shift wording. */
export function describeAction(entity: string, action: string): string {
  if (SHIFT_ACTIONS[action]) return SHIFT_ACTIONS[action];
  const m = action.match(/_(created|updated|deleted)$/);
  const ent = ENTITIES.find((e) => e.id === entity);
  if (m && ent) return `${VERB[m[1]]} ${ent.one}`;
  return action.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

const FIELD: Record<string, string> = {
  first_name: "First name", last_name: "Last name", ndis_number: "NDIS number", date_of_birth: "Date of birth",
  site_id: "Site", price_region: "Price region", client_type: "Client type", profile_picture_url: "Photo",
  worker_level: "Pay level", contract_status: "Status", job_title: "Job title", max_weekly_hours: "Most hours a week",
  role: "Role", active: "Active", avatar_url: "Photo", rego_expiry: "Registration expires", service_due: "Service due",
  hourly_rate: "Hourly rate", each_rate: "Flat rate", effective_from: "Effective from", time_band: "Time band",
  overtime_percent: "Overtime premium %", overtime_code: "Overtime export code", km_rate: "Rate per km",
  start_date: "Start", end_date: "End", leave_type: "Leave type", approved_by: "Decided by", approved_at: "Decided at",
  caregiver_id: "Staff member", client_id: "Client", team_id: "Team", shift_type_id: "Shift type", body: "Contents",
  is_sleepover: "Sleepover", external_id: "External ID", colour: "Colour", geofence_radius_m: "Arrival radius (m)",
  default_geofence_required: "Check location at clock-in", require_note_on_end: "Note required to finish",
  auto_clock_sleepover: "Sleepover auto clock-over", trip_odometer_required: "Odometer readings required",
  draft_rostering: "Draft rostering", handback_enabled: "Staff can hand back shifts", minute_interval: "Time steps (minutes)",
  allow_staff_overlap: "Staff can be double-booked", office_shifts: "Office shifts", low_margin_pct: "Low margin below %",
  loss_margin_pct: "Loss below %", costing_access: "Who sees shift costing", super_percent: "Super %",
  daily_ot_hours: "Daily overtime after (hours)", weekly_ot_hours: "Weekly overtime after (hours)", ot_first_hours: "Time and a half for (hours)", auto_approve_minutes: "Auto-approve within (minutes)",
  estimate_overtime: "Estimate overtime in costing", kind: "Kind",
};

export const fieldLabel = (k: string) => FIELD[k] ?? k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** A short, readable value for a changed field. */
export function showValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "(empty)";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(v).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" });
    return v;
  }
  if (Array.isArray(v)) return v.length ? v.map(showValue).join(", ") : "(none)";
  return JSON.stringify(v);
}

/** Where a log entry's record lives in the app, if it has a page. */
export function recordHref(entity: string, id: string | null, shiftId: string | null): string | null {
  if (shiftId) return `/dashboard/scheduling?shift=${shiftId}`;
  if (!id) return null;
  switch (entity) {
    case "client": return `/dashboard/clients/${id}`;
    case "staff": return `/dashboard/caregivers/${id}`;
    case "timesheet": return `/dashboard/timesheets/${id}`;
    case "invoice": return "/dashboard/invoices";
    case "user": return "/dashboard/users";
    case "account": return "/dashboard/settings?tab=organisation";
    case "payroll_settings": return "/dashboard/settings?tab=payroll";
    case "vehicle": return "/dashboard/settings?tab=scheduling#vehicles";
    case "leave": return "/dashboard?view=leave";
    default: return null;
  }
}
