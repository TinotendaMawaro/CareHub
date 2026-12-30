"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "./use-auth";
import type { CostingAccess, Organisation } from "@/lib/types";

const DEFAULT_ORG: Organisation = {
  name: "CareHub",
  brandColor: "#64B5F6",
  accentColor: "#4DB6AC",
  timezone: "Australia/Sydney",
  currency: "AUD",
  invoicePrefix: "INV",
  invoiceTermsDays: 14,
  gstRate: 0,
  xeroAccountCode: "200",
  xeroTaxType: "GST Free Income",
  defaultGeofenceRequired: true,
  defaultGeofenceRadiusM: 150,
  enforceGeofenceOnEnd: false,
  clockInEarlyMinutes: 15,
  requireNoteOnEnd: true,
  requireMfa: false,
  minuteInterval: 15,
  showTypeTags: true,
  clockInNeedToKnow: false,
  matchDefault: "none",
  matchEditors: "admin",
  staffShiftEdits: false,
  staffShiftCreate: false,
  staffRequestMode: "review",
  staffChooseService: false,
  fundingCheck: "off",
  staffPastDays: 0,
  emailNotices: [],
  clientTypes: [],
  jobTitles: [],
  advertAutoAssign: false,
  draftRostering: false,
  handbackEnabled: false,
  handbackHours: 48,
  handbackToBoard: false,
  tripOdometerRequired: false,
  autoClockSleepover: false,
  allowStaffOverlap: false,
  officeShifts: true,
  lowMarginPct: 15,
  lossMarginPct: 0,
  costingAccess: { manager: "full", office: "indicator" },
};

export function mapOrganisation(r: any): Organisation {
  return {
    name: r.name ?? DEFAULT_ORG.name,
    legalName: r.legal_name ?? undefined,
    abn: r.abn ?? undefined,
    email: r.email ?? undefined,
    phone: r.phone ?? undefined,
    address: r.address ?? undefined,
    website: r.website ?? undefined,
    logoUrl: r.logo_url ?? undefined,
    brandColor: r.brand_color ?? DEFAULT_ORG.brandColor,
    accentColor: r.accent_color ?? DEFAULT_ORG.accentColor,
    timezone: r.timezone ?? DEFAULT_ORG.timezone,
    state: r.state ?? undefined,
    currency: r.currency ?? DEFAULT_ORG.currency,
    invoicePrefix: r.invoice_prefix ?? DEFAULT_ORG.invoicePrefix,
    invoiceTermsDays: Number(r.invoice_terms_days ?? DEFAULT_ORG.invoiceTermsDays),
    gstRate: Number(r.gst_rate ?? 0),
    invoiceFooter: r.invoice_footer ?? undefined,
    bankDetails: r.bank_details ?? undefined,
    xeroAccountCode: r.xero_account_code ?? DEFAULT_ORG.xeroAccountCode,
    xeroTaxType: r.xero_tax_type ?? DEFAULT_ORG.xeroTaxType,
    ndisRegistrationNumber: r.ndis_registration_number ?? undefined,
    defaultGeofenceRequired: r.default_geofence_required ?? DEFAULT_ORG.defaultGeofenceRequired,
    defaultGeofenceRadiusM: Number(r.default_geofence_radius_m ?? DEFAULT_ORG.defaultGeofenceRadiusM),
    enforceGeofenceOnEnd: !!r.enforce_geofence_on_end,
    clockInEarlyMinutes: Number(r.clock_in_early_minutes ?? DEFAULT_ORG.clockInEarlyMinutes),
    requireNoteOnEnd: r.require_note_on_end ?? DEFAULT_ORG.requireNoteOnEnd,
    requireMfa: !!r.require_mfa,
    minuteInterval: ([1, 5, 15].includes(Number(r.minute_interval)) ? Number(r.minute_interval) : 15) as 1 | 5 | 15,
    showTypeTags: r.show_type_tags ?? true,
    clockInNeedToKnow: !!r.clock_in_need_to_know,
    matchDefault: r.match_default ?? "none",
    matchEditors: r.match_editors ?? "admin",
    staffShiftEdits: !!r.staff_shift_edits,
    staffShiftCreate: !!r.staff_shift_create,
    staffRequestMode: r.staff_request_mode === "auto" ? "auto" : "review",
    staffChooseService: !!r.staff_choose_service,
    fundingCheck: (["warn", "block"].includes(r.funding_check) ? r.funding_check : "off") as Organisation["fundingCheck"],
    staffPastDays: Math.max(0, Math.min(31, Number(r.staff_past_days) || 0)),
    emailNotices: (Array.isArray(r.email_notices) ? r.email_notices : []).filter((x: string) =>
      ["requests", "cancellations", "shifts"].includes(x)) as Organisation["emailNotices"],
    clientTypes: Array.isArray(r.client_types) ? r.client_types : [],
    jobTitles: Array.isArray(r.job_titles) ? r.job_titles : [],
    advertAutoAssign: !!r.advert_auto_assign,
    draftRostering: !!r.draft_rostering,
    handbackEnabled: !!r.handback_enabled,
    handbackHours: Math.max(0, Math.min(720, Number(r.handback_hours ?? 48))),
    handbackToBoard: !!r.handback_to_board,
    tripOdometerRequired: !!r.trip_odometer_required,
    autoClockSleepover: !!r.auto_clock_sleepover,
    allowStaffOverlap: !!r.allow_staff_overlap,
    officeShifts: r.office_shifts !== false,
    lowMarginPct: r.low_margin_pct == null ? 15 : Number(r.low_margin_pct),
    lossMarginPct: r.loss_margin_pct == null ? 0 : Number(r.loss_margin_pct),
    costingAccess: {
      manager: access(r.costing_access?.manager, "full"),
      office: access(r.costing_access?.office, "indicator"),
    },
  };
}

const access = (v: unknown, fallback: CostingAccess): CostingAccess =>
  v === "full" || v === "indicator" || v === "none" ? v : fallback;

export function toOrganisationRow(d: Partial<Organisation>): Record<string, unknown> {
  const map: Record<string, string> = {
    name: "name", legalName: "legal_name", abn: "abn", email: "email", phone: "phone", address: "address",
    website: "website", logoUrl: "logo_url", brandColor: "brand_color", accentColor: "accent_color",
    timezone: "timezone", state: "state", currency: "currency", invoicePrefix: "invoice_prefix",
    invoiceTermsDays: "invoice_terms_days", gstRate: "gst_rate", invoiceFooter: "invoice_footer",
    bankDetails: "bank_details", xeroAccountCode: "xero_account_code", xeroTaxType: "xero_tax_type",
    ndisRegistrationNumber: "ndis_registration_number",
    defaultGeofenceRequired: "default_geofence_required", defaultGeofenceRadiusM: "default_geofence_radius_m",
    enforceGeofenceOnEnd: "enforce_geofence_on_end", clockInEarlyMinutes: "clock_in_early_minutes",
    requireNoteOnEnd: "require_note_on_end", requireMfa: "require_mfa",
    minuteInterval: "minute_interval", showTypeTags: "show_type_tags",
    clockInNeedToKnow: "clock_in_need_to_know", matchDefault: "match_default", matchEditors: "match_editors",
    staffShiftEdits: "staff_shift_edits", staffShiftCreate: "staff_shift_create", staffRequestMode: "staff_request_mode",
    staffChooseService: "staff_choose_service", fundingCheck: "funding_check",
    staffPastDays: "staff_past_days", emailNotices: "email_notices",
    clientTypes: "client_types", jobTitles: "job_titles", advertAutoAssign: "advert_auto_assign",
    // draftRostering is changed only through set_draft_rostering, which also publishes or holds back shifts
    handbackEnabled: "handback_enabled", handbackHours: "handback_hours", handbackToBoard: "handback_to_board",
    tripOdometerRequired: "trip_odometer_required", autoClockSleepover: "auto_clock_sleepover",
    allowStaffOverlap: "allow_staff_overlap", officeShifts: "office_shifts", lowMarginPct: "low_margin_pct",
    lossMarginPct: "loss_margin_pct", costingAccess: "costing_access",
  };
  const row: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d)) if (map[k] && v !== undefined) row[map[k]] = v === "" ? null : v;
  return row;
}

/** "#64B5F6" -> "207 89% 68%" (the space-separated HSL triple the theme tokens use). */
export function hexToHslTriple(hex: string): string | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  const d = max - min;
  let h = 0, s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  return `${h} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

/** Text colour (as an HSL triple) that stays readable on the given brand colour. */
function readableOn(hex: string): string {
  const n = parseInt(hex.replace("#", ""), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? "222 47% 11%" : "0 0% 100%";
}

type Ctx = {
  org: Organisation;
  loaded: boolean;
  reload: () => Promise<void>;
  save: (patch: Partial<Organisation>) => Promise<void>;
};

const OrganisationContext = createContext<Ctx>({
  org: DEFAULT_ORG, loaded: false, reload: async () => {}, save: async () => {},
});

export function OrganisationProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [org, setOrg] = useState<Organisation>(DEFAULT_ORG);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    // Signed in: the full row. Signed out (login screen): just name, logo and colours.
    const { data } = user
      ? await supabase.from("organisation").select("*").maybeSingle()
      : await supabase.from("organisation_public").select("*").maybeSingle();
    if (data) setOrg(mapOrganisation(data));
    setLoaded(true);
  }, [user]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Apply brand colours to the theme tokens.
  useEffect(() => {
    const root = document.documentElement;
    const primary = hexToHslTriple(org.brandColor);
    if (primary) {
      root.style.setProperty("--primary", primary);
      root.style.setProperty("--ring", primary);
      root.style.setProperty("--sidebar-primary", primary);
      root.style.setProperty("--primary-foreground", readableOn(org.brandColor));
    }
    const accent = hexToHslTriple(org.accentColor);
    if (accent) root.style.setProperty("--chart-2", accent);
    document.title = org.name;
  }, [org.brandColor, org.accentColor, org.name]);

  const save = useCallback(
    async (patch: Partial<Organisation>) => {
      const row = toOrganisationRow(patch);
      let { error } = await supabase.from("organisation").update(row).eq("id", true);
      // A database without the need-to-know update does not have this column yet. Everything else can still be saved.
      if (error?.code === "PGRST204" && !patch.clockInNeedToKnow) {
        delete row.clock_in_need_to_know;
        ({ error } = await supabase.from("organisation").update(row).eq("id", true));
      }
      if (error) throw new Error(error.message);
      await reload();
    },
    [reload]
  );

  const value = useMemo(() => ({ org, loaded, reload, save }), [org, loaded, reload, save]);
  return <OrganisationContext.Provider value={value}>{children}</OrganisationContext.Provider>;
}

export const useOrganisation = () => useContext(OrganisationContext);
