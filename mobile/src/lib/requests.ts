import { rpc, supabase } from '@/lib/supabase';

export type Service = { family: string; label: string; is_default?: boolean; shift_type_id?: string | null };
export type RequestClient = { id: string; name: string; address: string | null; services: Service[] };
export type RequestOptions = {
  edits: boolean;
  create: boolean;
  mode: 'review' | 'auto';
  choose_service: boolean;
  funding_check: 'off' | 'warn' | 'block';
  interval: number;
  /** How many days back staff can send hours already worked (0 = not allowed). */
  past_days?: number;
  clients: RequestClient[];
  types: { id: string; name: string; colour: string; is_default: boolean }[];
  families: Service[];
};

export type RequestPreview = {
  mode: 'off' | 'warn' | 'block';
  support_family: string | null;
  service: string | null;
  hours: number;
  checked: boolean;
  over: boolean;
  hours_left: number | null;
  clash: boolean;
};

export type MyRequest = {
  id: string; kind: 'new' | 'edit'; shift_id: string | null; client_id: string;
  start_time: string; end_time: string; shift_type_id: string | null; support_family: string | null; address: string | null;
  note: string | null; status: 'pending' | 'approved' | 'declined' | 'withdrawn' | 'cancelled';
  decision_note: string | null; created_at: string; updated_at: string;
  clients: { first_name: string; last_name: string } | null;
};

export const MY_REQUEST_SELECT =
  'id,kind,shift_id,client_id,start_time,end_time,shift_type_id,support_family,address,note,status,decision_note,created_at,updated_at,clients(first_name,last_name)';

/** What this worker may request. Null when the database does not have requests yet. */
export async function loadRequestOptions(): Promise<RequestOptions | null> {
  try {
    return await rpc<RequestOptions>('staff_shift_options');
  } catch {
    return null;
  }
}

const WEB_URL = (process.env.EXPO_PUBLIC_WEB_URL || 'https://carehub-web-eight.vercel.app').replace(/\/$/, '');

/**
 * Asks the web server to send any queued notice emails (for example, telling the office about a
 * request). Best effort: if it fails, the dashboard or the daily run sends them later.
 */
export async function flushEmails(): Promise<void> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) return;
  await fetch(`${WEB_URL}/api/email/flush`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${data.session.access_token}` },
  }).catch(() => {});
}

/** Pending requests, plus ones the office answered in the last week. */
export async function loadMyRequests(): Promise<MyRequest[]> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data, error } = await supabase
    .from('shift_requests').select(MY_REQUEST_SELECT)
    .or(`status.eq.pending,and(status.in.(declined,cancelled,approved),updated_at.gte.${since})`)
    .order('start_time');
  if (error) return [];
  return (data ?? []) as unknown as MyRequest[];
}

export const REQUEST_STATUS: Record<MyRequest['status'], { text: string; tone: 'warn' | 'ok' | 'danger' | 'muted' }> = {
  pending: { text: 'Waiting for the office', tone: 'warn' },
  approved: { text: 'Approved', tone: 'ok' },
  declined: { text: 'Declined', tone: 'danger' },
  withdrawn: { text: 'Withdrawn', tone: 'muted' },
  cancelled: { text: 'Closed', tone: 'muted' },
};

/** "HH:MM" <-> minutes after midnight */
export const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
export const fromMinutes = (mins: number) => {
  const m = ((mins % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** A calendar date (YYYY-MM-DD) shown as "Tue 5 May" without timezone surprises. */
export function dayChip(date: string): { dow: string; day: string; month: string } {
  const d = new Date(`${date}T12:00:00Z`);
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-AU', { ...o, timeZone: 'UTC' }).format(d);
  return { dow: f({ weekday: 'short' }), day: f({ day: 'numeric' }), month: f({ month: 'short' }) };
}
