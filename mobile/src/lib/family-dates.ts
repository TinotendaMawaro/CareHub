import type { Visit } from './family';
import { formatDay, formatTime, localDate } from './format';

/** Moves a YYYY-MM-DD date by whole days, untouched by clock changes. */
export function shiftDate(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** The instant a local date begins in the organisation's timezone. */
export function startOfDay(ymd: string, tz: string): string {
  const utc = new Date(`${ymd}T00:00:00Z`).getTime();
  // Try each quarter hour near it: right in every timezone, and on the day clocks change.
  for (let t = utc - 14 * 36e5; t <= utc + 12 * 36e5; t += 9e5) if (localDate(new Date(t), tz) === ymd) return new Date(t).toISOString();
  return new Date(utc).toISOString();
}
/** "in 9 days", "2 days ago", "Today at 14:00". Counted in calendar days, the way people count them. */
export function whenLabel(v: Pick<Visit, 'start_time' | 'state'>, tz: string, now = new Date()): string {
  if (v.state === 'now') return 'Happening now';
  const n = Math.round((Date.parse(`${localDate(v.start_time, tz)}T12:00:00Z`) - Date.parse(`${localDate(now, tz)}T12:00:00Z`)) / 864e5);
  if (n === 0) return `Today at ${formatTime(v.start_time, tz)}`;
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  return n > 0 ? `In ${n} days` : `${-n} days ago`;
}
export const spanLabel = (start: string, end: string, tz: string) =>
  `${formatDay(start, tz)}, ${formatTime(start, tz)} to ${formatTime(end, tz)}${localDate(start, tz) === localDate(end, tz) ? '' : ' the next day'}`;

/** Every cell of a month, starting on Monday. Null is a blank before the 1st. */
export function monthCells(month: string): (string | null)[] {
  const [y, m] = month.split('-').map(Number);
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  return [...Array<null>(lead).fill(null), ...Array.from({ length: new Date(Date.UTC(y, m, 0)).getUTCDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
}
export function addMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
export const monthName = (month: string) => new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-15T00:00:00Z`));

/** Reads a typed time: 9, 930, 9:30, 9.30pm, 21:30. Null when it is not a time. */
export function readTime(text: string): string | null {
  const m = /^(\d{1,2})(?:[:.]?(\d{2}))?\s*(am|pm|a|p)?$/i.exec(text.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0), half = m[3]?.[0].toLowerCase();
  if (half && (h < 1 || h > 12)) return null;
  if (half === 'p' && h < 12) h += 12;
  if (half === 'a' && h === 12) h = 0;
  return h > 23 || min > 59 ? null : `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export type Draft = { typeId: string | null; staffId: string | null; date: string; start: string; end: string; nextDay: boolean; address: string; tasks: { label: string; mandatory: boolean }[] };
/** What is different between a visit and the form, in words. */
export function draftChanges(v: Visit, d: Draft, names: { type: (id: string | null) => string | null; staff: (id: string | null) => string | null }, tz: string) {
  const out: { field: string; from: string | null; to: string | null }[] = [];
  const day = localDate(v.start_time, tz), over = localDate(v.end_time, tz) !== day;
  const words = (date: string, a: string, b: string, next: boolean) => `${formatDay(`${date}T12:00:00Z`, 'UTC')}, ${a} to ${b}${next ? ' the next day' : ''}`;
  const from = words(day, formatTime(v.start_time, tz), formatTime(v.end_time, tz), over), to = words(d.date, readTime(d.start) ?? d.start, readTime(d.end) ?? d.end, d.nextDay);
  if (from !== to) out.push({ field: 'Time', from, to });
  if (d.typeId && d.typeId !== v.type_id) out.push({ field: 'Type', from: v.type, to: names.type(d.typeId) });
  if (d.staffId && !v.staff.some((s) => s.id === d.staffId)) out.push({ field: 'Staff', from: v.staff.map((s) => s.name).join(', ') || null, to: names.staff(d.staffId) });
  if (d.address.trim() && d.address.trim() !== (v.address ?? '')) out.push({ field: 'Address', from: v.address, to: d.address.trim() });
  if (!v.shared) {
    const list = (t: { label: string; mandatory: boolean }[]) => t.filter((x) => x.label.trim()).map((x) => x.label.trim() + (x.mandatory ? ' (required)' : '')).sort().join(', ');
    if (list(v.tasks) !== list(d.tasks)) out.push({ field: 'Tasks', from: list(v.tasks) || null, to: list(d.tasks) || 'No tasks' });
  }
  return out;
}
