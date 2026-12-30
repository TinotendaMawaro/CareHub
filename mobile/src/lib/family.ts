import { rpc } from './supabase';

/** What a family member can see. Everything comes from the portal_ functions, never from tables. */
export type FamilyClient = { id: string; first_name: string; last_name: string; photo: string | null; address: string | null; relationship: string | null; see_notes: boolean; see_files: boolean; see_goals: boolean; can_request: boolean };
export type FamilyMe = { id: string; email: string; full_name: string; phone: string | null; address: string | null; unit: string | null; avatar_url: string | null; muted: string[] };
export type ShiftType = { id: string; name: string; colour: string };
export type FamilyHome = {
  me: FamilyMe; clients: FamilyClient[]; shift_types: ShiftType[]; unread: number;
  org: { name: string; logo_url: string | null; brand_color: string | null; accent_color: string | null; timezone: string | null; currency: string | null; phone: string | null; email: string | null };
};
export type VisitFile = { id: string; path: string; name: string; mime: string };
export type VisitTask = { label: string; mandatory: boolean; done: boolean };
export type Visit = {
  id: string; start_time: string; end_time: string; type: string | null; colour: string | null; type_id: string | null; repeats: boolean; state: 'cancelled' | 'done' | 'now' | 'unconfirmed' | 'upcoming'; address: string | null; dropoff: string | null; shared: boolean;
  staff: { id: string; name: string; photo: string | null }[]; tasks: VisitTask[]; notes: { text: string; at: string; by: string | null }[]; files: VisitFile[]; thanked: boolean; request: { id: string; kind: 'change' | 'cancel' } | null;
};
export type TeamMember = { id: string; name: string; photo: string | null; about: string | null; experience: string | null; skills: string[] | null; languages: string[]; visits: number; next_visit: string | null };
export type Goal = { id: string; name: string; colour: string | null; focus: string; tracking: string; progress: number | null; achieved_on: string | null; rating: number | null };
export type Request = {
  id: string; kind: 'new' | 'change' | 'cancel' | 'message'; state: 'pending' | 'approved' | 'declined' | 'withdrawn'; note: string | null; reply: string | null; changes: { field: string; from: string | null; to: string | null }[];
  created_at: string; decided_at: string | null; shift_id: string | null; address: string | null; tasks: { label: string; mandatory: boolean }[] | null; start_time: string | null; end_time: string | null; type: string | null; staff: string | null;
};

export const familyApi = {
  home: () => rpc<FamilyHome | null>('portal_home'),
  visits: (client: string, o: { from?: string; to?: string; before?: string; limit?: number }) => rpc<Visit[]>('portal_visits', { p_client: client, p_from: o.from ?? null, p_to: o.to ?? null, p_before: o.before ?? null, p_limit: o.limit ?? 20 }),
  visit: (client: string, id: string) => rpc<Visit | null>('portal_visit', { p_client: client, p_shift: id }),
  staff: (client: string) => rpc<TeamMember[]>('portal_staff', { p_client: client }),
  goals: (client: string) => rpc<Goal[]>('portal_goals', { p_client: client }),
  thank: (client: string, id: string, on: boolean) => rpc('portal_thank', { p_client: client, p_shift: id, p_on: on }),
  request: (p: Record<string, unknown>) => rpc<string>('portal_request', { p }),
  requests: (client: string) => rpc<Request[]>('portal_requests', { p_client: client }),
  withdraw: (id: string) => rpc('portal_withdraw', { p_request: id }),
  saveProfile: (p: Record<string, unknown>) => rpc('portal_save_profile', { p }),
};

export * from './family-dates';

export const NOTICES = [
  { type: 'visit_upcoming', label: 'Visits coming up' }, { type: 'visit_changed', label: 'Visits changed or cancelled' }, { type: 'visit_files', label: 'New photos and files' }, { type: 'request_update', label: 'Answers to my requests' },
] as const;
