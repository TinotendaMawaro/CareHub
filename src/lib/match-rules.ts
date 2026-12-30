export type Qualification = { id: string; name: string; description: string | null; document_category: string | null };
export type SupportNeed = { id: string; name: string; description: string | null };
export type HeldRow = { caregiver_id: string; qualification_id: string; expires_on: string | null; note: string | null };
export type StaffDoc = { caregiver_id: string; category: string; expiry_date: string | null };
export type MatchMode = "strict" | "partial" | "none";
export type Audience = "all" | "client_team" | "site_staff";
export type Posting = { match_mode: MatchMode; approval: "auto" | "manual"; audience: Audience; max_km: number | null; waitlist: boolean };
export type StaffMatch = {
  caregiver_id: string; name: string; avatar_url: string | null; percent: number; met: string[]; missing: string[]; clashes: number; leave_days: number;
  unavailable: boolean; on_team: boolean; past_shifts: number; hours_this_week: number; distance_km: number | null;
  /** These shifts would take them past the most hours a week set on their profile. */
  over_hours?: boolean;
};

export const MATCH_MODES: { value: MatchMode; label: string; hint: string }[] = [
  { value: "strict", label: "Fully matched staff only", hint: "They meet every requirement." },
  { value: "partial", label: "Partly matched staff too", hint: "They meet at least one requirement." },
  { value: "none", label: "Everyone", hint: "Requirements are ignored." },
];
export const AUDIENCES: { value: Audience; label: string }[] = [
  { value: "all", label: "All staff" }, { value: "client_team", label: "The client's team" }, { value: "site_staff", label: "Staff at the facility" },
];

/** Suggestions people can type over. */
export const GENDERS = ["Female", "Male", "Non-binary"];
export const LANGUAGES = ["English", "Arabic", "Auslan", "Cantonese", "Croatian", "Filipino", "French", "German", "Greek", "Hindi", "Indonesian", "Italian", "Japanese", "Korean", "Macedonian", "Malayalam", "Mandarin", "Nepali", "Persian", "Portuguese", "Punjabi", "Samoan", "Serbian", "Shona", "Sinhala", "Spanish", "Tamil", "Thai", "Turkish", "Urdu", "Vietnamese"];
export const RELIGIONS = ["Buddhist", "Christian", "Hindu", "Jewish", "Muslim", "No religion", "Sikh"];

export type HeldState = { state: "held" | "expiring" | "expired" | "missing"; until: string | null; via: "document" | "office" | null };
/** Whether someone holds a qualification, from their documents and what the office added. The longest-lasting proof wins. */
export function heldState(q: Qualification, staff: string, rows: HeldRow[], docs: StaffDoc[], today: string, soon: string): HeldState {
  const proof = [
    ...rows.filter((r) => r.caregiver_id === staff && r.qualification_id === q.id).map((r) => ({ until: r.expires_on, via: "office" as const })),
    ...docs.filter((d) => d.caregiver_id === staff && !!q.document_category && d.category.toLowerCase() === q.document_category.toLowerCase()).map((d) => ({ until: d.expiry_date, via: "document" as const })),
  ].sort((a, b) => (b.until ?? "9999").localeCompare(a.until ?? "9999"))[0];
  if (!proof) return { state: "missing", until: null, via: null };
  return { ...proof, state: !proof.until || proof.until > soon ? "held" : proof.until >= today ? "expiring" : "expired" };
}

type Standing = Pick<StaffMatch, "clashes" | "leave_days" | "unavailable" | "over_hours">;
export const isFree = (m: Standing) => m.clashes === 0 && m.leave_days === 0 && !m.unavailable && !m.over_hours;
/** What stands in the way of assigning someone, in words. `total` is how many shifts were asked about. */
export function conflicts(m: Standing, total: number): string[] {
  const of = (n: number) => (total > 1 ? ` for ${n} of ${total} shifts` : "");
  return [m.clashes > 0 && `Already on another shift${of(m.clashes)}`, m.leave_days > 0 && `On leave${of(m.leave_days)}`, m.unavailable && "Marked unavailable", !!m.over_hours && "Goes over their weekly hours"].filter((x): x is string => !!x);
}
/** Who a posting would reach, judged the same way the database does. */
export function reaches(p: Posting, list: StaffMatch[], siteStaff: string[]): StaffMatch[] {
  return list.filter((m) => (p.match_mode === "none" || (p.match_mode === "strict" ? m.missing.length === 0 : m.percent > 0))
    && (p.audience === "all" || (p.audience === "client_team" ? m.on_team : siteStaff.includes(m.caregiver_id)))
    && (p.max_km === null || (m.distance_km !== null && m.distance_km <= p.max_km)));
}
/** "-33.8688, 151.2093" as copied from a map. Null when it is not a place. */
export function parsePlace(text: string): { lat: number; lng: number } | null {
  const m = /^\s*\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*\)?\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}
