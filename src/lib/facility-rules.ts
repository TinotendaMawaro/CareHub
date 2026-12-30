export const FACILITY_KINDS = [
  { key: "sil_home", label: "SIL home" }, { key: "group_home", label: "Group home" }, { key: "respite", label: "Respite (STA)" }, { key: "day_centre", label: "Day centre" },
  { key: "school", label: "School" }, { key: "community", label: "Community venue" }, { key: "facility", label: "Office or clinic" }, { key: "other", label: "Other" },
] as const;
export const kindLabel = (k: string) => FACILITY_KINDS.find((x) => x.key === k)?.label ?? "Other";

export type OpenHours = { day: number; open: string; close: string };
export type Facility = {
  id: string; name: string; kind: string; description: string | null; property_type: "provider_owned" | "rented" | null; external_id: string | null;
  address: string | null; lat: number | null; lng: number | null; geofence_radius_m: number | null; max_clients: number | null; max_staff: number | null;
  parent_id: string | null; hours: OpenHours[]; attributes: { label: string; value: string }[]; active: boolean;
};
export type FormQuestion = { key: string; label: string; type: "text" | "yes_no" | "number" | "choice"; required: boolean; options?: string[] };

export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const isoDay = (ymd: string) => new Date(`${ymd}T00:00:00Z`).getUTCDay() || 7;
const mins = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);

/** Is a facility open for the whole of start-end that day? Nights carry on into the next day's hours. */
export function openFor(hours: OpenHours[], ymd: string, start: string, end: string): boolean {
  if (!hours.length) return true;
  const from = mins(start), to = mins(end) <= from ? mins(end) + 1440 : mins(end), day = isoDay(ymd);
  const windows = hours.flatMap((h) => [-1, 0, 1].map((k) => {
    const a = (h.day - day + 7 * 2 + 1) % 7 - 1; // -1..5: yesterday is -1
    const o = (a + (k === 0 ? 0 : k * 7)) * 1440 + mins(h.open);
    return [o, o + ((mins(h.close) - mins(h.open) + 1440 - 1) % 1440) + 1] as const;
  })).sort((x, y) => x[0] - y[0]);
  let at = from;
  for (const [o, c] of windows) if (o <= at && c > at) at = c;
  return at >= to;
}

export type SiteCheck = { facility: Facility; closures: { starts_on: string; ends_on: string; reason: string | null }[]; dates: string[]; blocks: { start_time: string; end_time: string }[]; clients: number; staff: number };
/** Things worth telling the person booking. None of them stop the booking. */
export function siteWarnings({ facility: f, closures, dates, blocks, clients, staff }: SiteCheck): string[] {
  const out: string[] = [];
  const shut = dates.filter((d) => closures.some((c) => c.starts_on <= d && c.ends_on >= d));
  if (shut.length) {
    const why = closures.find((c) => c.starts_on <= shut[0] && c.ends_on >= shut[0])?.reason;
    out.push(`${f.name} is closed on ${dates.length === 1 ? "that date" : `${shut.length} of these ${dates.length} dates`}${why ? ` (${why})` : ""}.`);
  }
  const outside = dates.filter((d) => !shut.includes(d) && blocks.some((b) => b.start_time && b.end_time && !openFor(f.hours, d, b.start_time, b.end_time)));
  if (outside.length) out.push(dates.length === 1 ? `This is outside ${f.name}'s opening hours.` : `${outside.length} of these ${dates.length} dates are outside ${f.name}'s opening hours.`);
  if (f.max_clients && clients > f.max_clients) out.push(`${f.name} takes up to ${f.max_clients} client${f.max_clients === 1 ? "" : "s"}.`);
  if (f.max_staff && staff > f.max_staff) out.push(`${f.name} takes up to ${f.max_staff} staff.`);
  return out;
}

/** Main facilities in order, each followed by its sub facilities. */
export function facilityTree<T extends Pick<Facility, "id" | "name" | "parent_id">>(list: T[]): (T & { sub: boolean })[] {
  const ids = new Set(list.map((f) => f.id));
  const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
  return sorted.filter((f) => !f.parent_id || !ids.has(f.parent_id)).flatMap((f) => [{ ...f, sub: false }, ...sorted.filter((s) => s.parent_id === f.id).map((s) => ({ ...s, sub: true }))]);
}
/** A facility and its sub facilities. */
export const withSubs = (list: Pick<Facility, "id" | "parent_id">[], id: string) => list.filter((f) => f.id === id || f.parent_id === id).map((f) => f.id);
