-- Email notices, requests for time already worked, and provider travel (MMM).
--
-- 1. Email: notifications of the kinds the organisation picks are also queued as emails. A server
--    route (/api/email/flush) sends the queue through the email provider set in its environment.
-- 2. Past requests: staff can tell the office about time they already worked (a shift that was not
--    on the roster, or different hours on one that was), up to N days back. These always wait for
--    the office, and approving one records the hours as worked.
-- 3. Provider travel: each client has a Modified Monash Model (MMM) area. Staff log travel minutes
--    on their trips, and the office bills travel time, capped at 30 minutes (MMM 1-3) or 60 minutes
--    (MMM 4-5) per worker per trip.
-- Run after 20261121000000_staff_shift_requests.sql.

-- ---------------------------------------------------------------------------
-- Settings and columns
-- ---------------------------------------------------------------------------
alter table public.organisation
  add column if not exists email_notices text[] not null default '{}',
  add column if not exists staff_past_days int not null default 0 check (staff_past_days between 0 and 31);

alter table public.organisation drop constraint if exists organisation_email_notices_check;
alter table public.organisation add constraint organisation_email_notices_check
  check (email_notices <@ array['requests', 'cancellations', 'shifts']::text[]);

alter table public.shift_requests
  add column if not exists past boolean not null default false;

alter table public.clients
  add column if not exists mmm smallint check (mmm between 1 and 7);

alter table public.mileage
  add column if not exists travel_minutes int check (travel_minutes between 1 and 600);

alter table public.shift_charges
  add column if not exists charge_kind text not null default 'other' check (charge_kind in ('other', 'travel'));

-- ---------------------------------------------------------------------------
-- Email queue
-- ---------------------------------------------------------------------------
create table if not exists public.email_outbox (
  id              uuid primary key default gen_random_uuid(),
  notification_id uuid references public.notifications(id) on delete set null,
  user_id         uuid references auth.users on delete cascade,
  to_email        text not null,
  category        text not null,
  subject         text not null,
  body            text not null,
  status          text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'skipped')),
  attempts        int not null default 0,
  last_error      text,
  created_at      timestamptz not null default now(),
  claimed_at      timestamptz,
  sent_at         timestamptz
);
create index if not exists email_outbox_queue_idx on public.email_outbox (status, created_at);
alter table public.email_outbox enable row level security;
drop policy if exists email_outbox_read on public.email_outbox;
create policy email_outbox_read on public.email_outbox for select to authenticated using (public.is_office());

-- Which notification kinds go out by email as well.
create or replace function public.email_category(p_type text)
returns text language sql immutable as $$
  select case p_type
    when 'shift_request' then 'requests'
    when 'shift_cancelled' then 'cancellations'
    when 'shift' then 'shifts'
    when 'approval' then 'shifts'
  end
$$;

create or replace function public.trg_notifications_email()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_on text[]; v_cat text := public.email_category(new.type); v_email text;
begin
  if v_cat is null then return null; end if;
  select email_notices into v_on from public.organisation limit 1;
  if not (v_cat = any (coalesce(v_on, '{}'))) then return null; end if;
  select email into v_email from auth.users where id = new.user_id;
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return null; end if;
  insert into public.email_outbox (notification_id, user_id, to_email, category, subject, body)
  values (new.id, new.user_id, v_email, v_cat, new.title, new.message);
  return null;
end $$;

drop trigger if exists notifications_email on public.notifications;
create trigger notifications_email after insert on public.notifications
  for each row execute function public.trg_notifications_email();

-- The sender takes a batch: queued ones, and ones stuck "sending" for 10 minutes. Old ones (2 days)
-- are skipped rather than sent late. Server only (service role).
create or replace function public.claim_emails(p_limit int default 25)
returns setof public.email_outbox language plpgsql security definer set search_path = public as $$
begin
  update public.email_outbox set status = 'skipped', last_error = 'Too old to send'
   where status in ('queued', 'sending') and created_at < now() - interval '2 days';
  return query
  update public.email_outbox e set status = 'sending', attempts = e.attempts + 1, claimed_at = now()
   where e.id in (select q.id from public.email_outbox q
                   where q.status = 'queued' or (q.status = 'sending' and q.claimed_at < now() - interval '10 minutes')
                   order by q.created_at
                   limit greatest(1, least(coalesce(p_limit, 25), 100))
                   for update skip locked)
  returning e.*;
end $$;

create or replace function public.finish_email(p_id uuid, p_ok boolean, p_error text default null)
returns void language sql security definer set search_path = public as $$
  update public.email_outbox
     set status = case when p_ok then 'sent' when attempts >= 3 then 'failed' else 'queued' end,
         sent_at = case when p_ok then now() end,
         last_error = case when p_ok then null else left(p_error, 500) end
   where id = p_id
$$;

-- ---------------------------------------------------------------------------
-- What a worker may request (now with how far back they can go)
-- ---------------------------------------------------------------------------
create or replace function public.staff_shift_options()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare cg uuid := public.current_caregiver_id(); o public.organisation%rowtype;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into o from public.organisation limit 1;
  return jsonb_build_object(
    'edits', o.staff_shift_edits, 'create', o.staff_shift_create, 'mode', o.staff_request_mode,
    'choose_service', o.staff_choose_service, 'funding_check', o.funding_check,
    'interval', o.minute_interval, 'past_days', o.staff_past_days,
    'clients', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', trim(c.first_name || ' ' || c.last_name), 'address', c.address,
        'services', coalesce((select jsonb_agg(jsonb_build_object('family', cs.support_family, 'label', f.label,
                                                                  'is_default', cs.is_default, 'shift_type_id', cs.shift_type_id)
                                               order by cs.is_default desc, f.label)
                                from public.client_services cs join public.support_families f on f.family_key = cs.support_family
                               where cs.client_id = c.id), '[]'::jsonb))
        order by c.first_name, c.last_name)
        from public.clients c
       where c.id in (select public.worker_clients(cg)) and coalesce(c.status, 'active') = 'active'), '[]'::jsonb),
    'types', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'colour', t.colour, 'is_default', t.is_default) order by t.sort, t.name)
                         from public.shift_types t where t.active), '[]'::jsonb),
    'families', case when o.staff_choose_service then coalesce((
                  select jsonb_agg(jsonb_build_object('family', f.family_key, 'label', f.label) order by f.label)
                    from public.support_families f), '[]'::jsonb) else '[]'::jsonb end);
end $$;

-- ---------------------------------------------------------------------------
-- Applying a request. Past ones also record the hours as worked (clock in and out), so they go
-- through timesheet approval like any other finished shift.
-- ---------------------------------------------------------------------------
create or replace function public.apply_shift_request(p_id uuid, p_by uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.shift_requests%rowtype; s public.shifts%rowtype; w public.shift_workers%rowtype; v_shift uuid;
begin
  select * into r from public.shift_requests where id = p_id for update;
  if not found then raise exception 'not_found: that request no longer exists'; end if;
  if public.worker_clash(r.caregiver_id, r.start_time, r.end_time, r.shift_id) is not null then
    raise exception 'worker_clash: the staff member already has a shift at that time';
  end if;
  perform set_config('carehub.applying_request', '1', true);
  if r.kind = 'new' then
    -- the worker asked for it, so they are not sent a "new shift" message as well
    perform set_config('carehub.quiet_assign', '1', true);
    insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family, shift_type_id, address, created_by)
    values (r.client_id, r.caregiver_id, r.start_time, r.end_time, r.support_family, r.shift_type_id, r.address, r.created_by)
    returning id into v_shift;
    perform set_config('carehub.quiet_assign', '', true);
    perform public.log_activity(v_shift, 'shift_requested', r.note,
      jsonb_build_object('request_id', r.id, 'caregiver_id', r.caregiver_id, 'auto', p_by is null, 'past', r.past));
  else
    select * into s from public.shifts where id = r.shift_id for update;
    if not found or s.deleted or s.status = 'Cancelled' then raise exception 'cancelled: this shift was cancelled'; end if;
    if s.approved_at is not null then raise exception 'approved: this shift is approved. Remove the approval to change it'; end if;
    select * into w from public.shift_workers where shift_id = s.id and caregiver_id = r.caregiver_id;
    if not found then raise exception 'not_assigned: the staff member is no longer on this shift'; end if;
    if not r.past and exists (select 1 from public.shift_workers where shift_id = s.id and clock_in_time is not null) then
      raise exception 'started: this shift has already started';
    end if;
    if r.past and w.clock_in_time is not null and w.clock_out_time is null then
      raise exception 'started: the staff member is still clocked in to this shift';
    end if;
    update public.shifts set start_time = r.start_time, end_time = r.end_time, shift_type_id = r.shift_type_id,
           support_family = r.support_family, address = r.address,
           item_number = case when r.support_family is distinct from s.support_family then null else s.item_number end
     where id = s.id;
    v_shift := s.id;
    perform public.log_activity(v_shift, 'shift_change_approved', r.note, jsonb_build_object(
      'request_id', r.id, 'caregiver_id', r.caregiver_id, 'auto', p_by is null, 'past', r.past,
      'from_start', coalesce(r.before->>'start_time', s.start_time::text), 'from_end', coalesce(r.before->>'end_time', s.end_time::text),
      'to_start', r.start_time, 'to_end', r.end_time));
  end if;
  if r.past then
    update public.shift_workers set clock_in_time = r.start_time, clock_out_time = r.end_time
     where shift_id = v_shift and caregiver_id = r.caregiver_id;
  end if;
  perform set_config('carehub.applying_request', '', true);
  update public.shift_requests set status = 'approved', shift_id = v_shift, decided_by = p_by, decided_at = now(), updated_at = now()
   where id = p_id;
  return v_shift;
end $$;

-- ---------------------------------------------------------------------------
-- A worker asks for a new shift, or a change to one of their shifts. With past requests on, they can
-- also report time already worked: a shift that was not on the roster, or the real hours of one that
-- was (including one they forgot to clock in to). Those always wait for the office.
-- ---------------------------------------------------------------------------
create or replace function public.request_shift(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  cg uuid := public.current_caregiver_id(); o public.organisation%rowtype; s public.shifts%rowtype; w public.shift_workers%rowtype;
  r jsonb; f jsonb; v_kind text; v_id uuid; v_note text; v_status text; v_shift uuid; v_existing public.shift_requests%rowtype;
  v_before jsonb; v_name text; v_client_name text; v_over boolean; v_warning text; v_when text;
  v_start timestamptz; v_end timestamptz; v_past boolean; v_finished boolean := false; v_was_start timestamptz; v_was_end timestamptz;
  v_earliest timestamptz;
begin
  if cg is null then raise exception 'forbidden: only support workers can send shift requests' using errcode = '42501'; end if;
  select * into o from public.organisation limit 1;
  v_note := nullif(trim(coalesce(p->>'note', '')), '');
  if char_length(coalesce(v_note, '')) > 500 then raise exception 'invalid: keep the note under 500 characters'; end if;
  v_shift := nullif(p->>'shift_id', '')::uuid;
  v_kind := case when v_shift is null then 'new' else 'edit' end;

  if v_kind = 'edit' then
    if not o.staff_shift_edits then raise exception 'disabled: your organisation does not take shift changes in the app. Contact the office.'; end if;
    select * into s from public.shifts where id = v_shift for update;
    if not found or s.deleted then raise exception 'not_assigned: you are not assigned to this shift'; end if;
    select * into w from public.shift_workers where shift_id = v_shift and caregiver_id = cg;
    if not found then raise exception 'not_assigned: you are not assigned to this shift'; end if;
    if s.status = 'Cancelled' then raise exception 'cancelled: this shift was cancelled'; end if;
    if s.approved_at is not null then raise exception 'approved: this shift is already approved. Contact the office to change it.'; end if;
    if (select count(*) from public.shift_clients where shift_id = v_shift) > 1 then
      raise exception 'group_shift: shifts with more than one client are changed by the office';
    end if;
    if (select count(*) from public.shift_workers where shift_id = v_shift) > 1 then
      raise exception 'shared_shift: other staff are on this shift too, so ask the office to change it';
    end if;
    if w.clock_in_time is not null and w.clock_out_time is null then
      raise exception 'started: you are still clocked in. End the shift first, then send the hours you worked.';
    end if;
    -- finished: clocked out, or the end time has passed
    v_finished := w.clock_out_time is not null or s.end_time <= now();
    if v_finished and o.staff_past_days = 0 then
      raise exception 'started: this shift has finished. Ask the office to correct the times.';
    end if;
    if not v_finished and w.clock_in_time is not null then
      raise exception 'started: this shift has started. Ask the office to correct the times.';
    end if;
    v_was_start := case when v_finished then coalesce(w.clock_in_time, s.start_time) else s.start_time end;
    v_was_end := case when v_finished then coalesce(w.clock_out_time, s.end_time) else s.end_time end;
    select * into v_existing from public.shift_requests where shift_id = v_shift and kind = 'edit' and status = 'pending';
  else
    if not o.staff_shift_create then raise exception 'disabled: your organisation does not take new shift requests in the app. Contact the office.'; end if;
    if nullif(p->>'request_id', '') is not null then
      select * into v_existing from public.shift_requests where id = (p->>'request_id')::uuid for update;
      if not found or v_existing.caregiver_id <> cg or v_existing.kind <> 'new' then raise exception 'not_found: that request no longer exists'; end if;
      if v_existing.status <> 'pending' then raise exception 'not_pending: the office has already dealt with that request'; end if;
    end if;
  end if;

  r := public.resolve_request(p, cg);
  v_start := (r->>'start_time')::timestamptz;
  v_end := (r->>'end_time')::timestamptz;
  v_past := v_start < now() - interval '5 minutes';

  if v_past then
    if o.staff_past_days = 0 then raise exception 'in_past: choose a time that has not started yet'; end if;
    if v_end > now() + interval '5 minutes' then
      raise exception 'in_progress: this time has already started. Send it once the shift has finished.';
    end if;
    v_earliest := ((now() at time zone public.org_tz())::date - o.staff_past_days)::timestamp at time zone public.org_tz();
    if v_start < v_earliest then
      raise exception 'too_old: you can only send hours from the last % days. Contact the office about older shifts.', o.staff_past_days;
    end if;
  elsif v_finished then
    raise exception 'invalid: this shift has finished, so enter the times you actually worked';
  end if;

  if v_kind = 'edit' and v_start = v_was_start and v_end = v_was_end
     and (r->>'shift_type_id')::uuid is not distinct from s.shift_type_id
     and (r->>'support_family') is not distinct from s.support_family
     and (r->>'address') is not distinct from s.address
     and not (v_finished and w.clock_in_time is null) then
    raise exception 'no_change: change something before sending the request';
  end if;
  if public.worker_clash(cg, v_start, v_end, v_shift) is not null then
    raise exception 'worker_clash: you already have a shift at that time';
  end if;

  f := public.funding_position((r->>'client_id')::uuid, r->>'support_family', r->>'item_number', v_start, v_end, v_shift);
  v_over := o.funding_check <> 'off' and coalesce((f->>'over')::boolean, false);
  select trim(first_name) into v_client_name from public.clients where id = (r->>'client_id')::uuid;
  if v_over and o.funding_check = 'block' then
    raise exception 'funding_exceeded: this shift would go over %''s remaining funding%. Choose a shorter time or contact the office.',
      v_client_name, coalesce(' (about ' || public.fmt_hours((f->>'hours_left')::numeric) || ' hours left)', '');
  end if;
  if v_over then
    v_warning := 'This shift goes over ' || v_client_name || '''s remaining funding' ||
                 coalesce(' (about ' || public.fmt_hours((f->>'hours_left')::numeric) || ' hours left)', '') || '. The office has been told.';
  end if;
  f := case when o.funding_check = 'off' then jsonb_build_object('checked', false)
            else jsonb_build_object('checked', coalesce((f->>'checked')::boolean, false), 'over', coalesce((f->>'over')::boolean, false),
                                    'hours_left', f->'hours_left', 'hours', f->'hours', 'category', f->'category') end;

  if v_kind = 'edit' then
    v_before := jsonb_build_object('start_time', v_was_start, 'end_time', v_was_end, 'shift_type_id', s.shift_type_id,
                                   'support_family', s.support_family, 'address', s.address,
                                   'worked', v_finished and w.clock_in_time is not null,
                                   'no_clock', v_finished and w.clock_in_time is null);
  end if;

  if v_existing.id is not null then
    update public.shift_requests set start_time = v_start, end_time = v_end,
           shift_type_id = (r->>'shift_type_id')::uuid, support_family = r->>'support_family', address = r->>'address',
           note = v_note, funding = f, before = coalesce(v_before, before), past = v_past, updated_at = now()
     where id = v_existing.id returning id into v_id;
  else
    insert into public.shift_requests (kind, shift_id, caregiver_id, client_id, start_time, end_time, shift_type_id,
                                       support_family, address, note, before, funding, created_by, past)
    values (v_kind, v_shift, cg, (r->>'client_id')::uuid, v_start, v_end,
            (r->>'shift_type_id')::uuid, r->>'support_family', r->>'address', v_note, v_before, f, auth.uid(), v_past)
    returning id into v_id;
  end if;

  -- hours already worked are always checked by the office, even when requests go straight through
  if o.staff_request_mode = 'auto' and not v_past then
    v_shift := public.apply_shift_request(v_id, null);
    v_status := 'approved';
  else
    v_status := 'pending';
    select name into v_name from public.caregivers where id = cg;
    v_when := to_char(v_start at time zone public.org_tz(), 'Dy DD Mon HH24:MI');
    perform public.notify_office(
      case when v_existing.id is not null then 'Shift request updated'
           when v_past then 'Hours worked to check'
           when v_kind = 'new' then 'New shift request' else 'Shift change request' end,
      coalesce(v_name, 'A support worker') ||
        case when v_past and v_kind = 'new' then ' says they worked a shift with '
             when v_past then ' sent the hours they worked with '
             when v_kind = 'new' then ' asked for a shift with '
             else ' asked to change their shift with ' end ||
        coalesce(v_client_name, 'a client') || ' (' || v_when || ').' || case when v_over then ' It goes over the client''s funding.' else '' end,
      jsonb_build_object('request_id', v_id, 'shift_id', v_shift));
  end if;
  return jsonb_build_object('id', v_id, 'status', v_status, 'shift_id', v_shift, 'warning', v_warning, 'past', v_past);
end $$;

create or replace function public.decide_shift_request(p_id uuid, p_approve boolean, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.shift_requests%rowtype; v_shift uuid; v_when text; v_client text; v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  perform public.require_office();
  if char_length(coalesce(v_note, '')) > 500 then raise exception 'invalid: keep the note under 500 characters'; end if;
  select * into r from public.shift_requests where id = p_id for update;
  if not found then raise exception 'not_found: that request no longer exists'; end if;
  if r.status <> 'pending' then raise exception 'not_pending: this request was already %', r.status; end if;
  v_when := to_char(r.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI');
  select first_name into v_client from public.clients where id = r.client_id;

  if p_approve then
    v_shift := public.apply_shift_request(p_id, auth.uid());
    update public.shift_requests set decision_note = v_note where id = p_id;
    perform public.notify_worker(r.caregiver_id, 'Shift request approved',
      case when r.past then 'Your hours with ' || coalesce(v_client, 'your client') || ' on ' || v_when || ' are recorded.'
           when r.kind = 'new' then 'Your shift with ' || coalesce(v_client, 'your client') || ' on ' || v_when || ' is on the schedule.'
           else 'Your shift with ' || coalesce(v_client, 'your client') || ' now starts ' || v_when || '.' end ||
      coalesce(' Note: ' || v_note, ''),
      jsonb_build_object('request_id', p_id, 'shift_id', v_shift));
  else
    update public.shift_requests set status = 'declined', decided_by = auth.uid(), decided_at = now(), decision_note = v_note, updated_at = now()
     where id = p_id;
    if r.shift_id is not null then
      perform public.log_activity(r.shift_id, 'shift_change_declined', v_note, jsonb_build_object('request_id', p_id));
    end if;
    perform public.notify_worker(r.caregiver_id, 'Shift request declined',
      case when r.past then 'The hours you sent for ' || coalesce(v_client, 'your client') || ' on ' || v_when || ' were not accepted.'
           when r.kind = 'new' then 'Your request for a shift with ' || coalesce(v_client, 'your client') || ' on ' || v_when || ' was declined.'
           else 'Your change to the shift with ' || coalesce(v_client, 'your client') || ' was declined. The shift stays as it was.' end ||
      coalesce(' Reason: ' || v_note, ''),
      jsonb_build_object('request_id', p_id, 'shift_id', r.shift_id));
  end if;
  return v_shift;
end $$;

-- ---------------------------------------------------------------------------
-- Provider travel
-- ---------------------------------------------------------------------------
-- Longest travel time that can be claimed per worker per trip: 30 minutes in MMM 1-3, 60 in MMM 4-5.
-- MMM 6-7 has no set limit (agree it with the participant), so null.
create or replace function public.travel_cap_minutes(p_mmm smallint)
returns int language sql immutable as $$
  select case when p_mmm is null or p_mmm <= 3 then 30 when p_mmm <= 5 then 60 else null end
$$;

-- Trips logged by staff (the worker's own, or the office). Re-created to take travel minutes.
drop function if exists public.log_trip(uuid, text, numeric, text, text, numeric, numeric);
create or replace function public.log_trip(p_shift uuid, p_kind text, p_km numeric default null,
                                           p_vehicle text default null, p_purpose text default null,
                                           p_odometer_start numeric default null, p_odometer_end numeric default null,
                                           p_minutes int default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare cg uuid := public.current_caregiver_id(); s public.shifts%rowtype; v_km numeric := p_km; v_id uuid;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  if not public.is_worker_on(p_shift) then raise exception 'not_assigned: you are not assigned to this shift'; end if;
  if public.shift_is_locked(p_shift) then raise exception 'shift_locked: this shift is approved. Ask the office to add the trip.'; end if;
  if p_kind not in ('to_shift', 'in_shift', 'return') then raise exception 'invalid: choose when the trip happened'; end if;
  if p_odometer_start is not null or p_odometer_end is not null then
    if p_odometer_start is null or p_odometer_end is null or p_odometer_end <= p_odometer_start then
      raise exception 'invalid: the end odometer reading must be more than the start';
    end if;
    v_km := p_odometer_end - p_odometer_start;
  end if;
  if coalesce(v_km, 0) <= 0 or v_km > 2000 then raise exception 'invalid: enter a distance between 0 and 2000 km'; end if;
  if p_minutes is not null and (p_minutes < 1 or p_minutes > 600) then
    raise exception 'invalid: enter travel time between 1 and 600 minutes';
  end if;
  select * into s from public.shifts where id = p_shift;
  insert into public.mileage (caregiver_id, client_id, shift_id, distance, unit, date, purpose, vehicle_type,
                              trip_kind, odometer_start, odometer_end, travel_minutes)
  values (cg, s.client_id, p_shift, round(v_km, 1), 'km', s.date, nullif(trim(p_purpose), ''),
          coalesce(nullif(trim(p_vehicle), ''), 'Own car'), p_kind, p_odometer_start, p_odometer_end,
          case when p_kind = 'in_shift' then null else p_minutes end)
  returning id into v_id;
  return v_id;
end $$;

-- What travel time can be billed for a shift: per trip to the shift (and home again, for supports
-- that allow it), capped by the MMM area of the client. Group shifts share the time between clients.
create or replace function public.shift_travel(p_shift uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s public.shifts%rowtype; n int; v_mmm smallint; v_cap int;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift;
  if not found then raise exception 'not_found: shift does not exist'; end if;
  select count(*) into n from public.shift_clients where shift_id = p_shift;
  -- the area where the support happens: the main client's
  select mmm into v_mmm from public.clients where id = s.client_id;
  v_cap := public.travel_cap_minutes(v_mmm);
  return jsonb_build_object(
    'mmm', v_mmm, 'cap', v_cap, 'clients', greatest(n, 1),
    'billed', exists (select 1 from public.shift_charges where shift_id = p_shift and charge_kind = 'travel'),
    'trips', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'kind', m.trip_kind, 'km', m.distance, 'minutes', m.travel_minutes,
        'claimable', case when m.travel_minutes is null then 0 else least(m.travel_minutes, coalesce(v_cap, m.travel_minutes)) end,
        'worker', c.name) order by c.name, m.trip_kind)
        from public.mileage m join public.caregivers c on c.id = m.caregiver_id
       where m.shift_id = p_shift and m.trip_kind in ('to_shift', 'return')), '[]'::jsonb));
end $$;

-- Bill the claimable travel time as a charge on each client's invoice, at the hourly rate of the
-- support they received. Return trips are only billed when asked (capacity-building supports).
create or replace function public.bill_shift_travel(p_shift uuid, p_include_return boolean default false)
returns numeric language plpgsql security definer set search_path = public as $$
declare
  s public.shifts%rowtype; v_mmm smallint; v_cap int; v_mins numeric; n int; cl record; v_item text; v_hours numeric;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift;
  if not found or s.deleted then raise exception 'not_found: shift does not exist'; end if;
  if s.approved_at is not null then raise exception 'shift_locked: this shift is approved. Remove the approval to edit it.'; end if;
  if exists (select 1 from public.shift_charges where shift_id = p_shift and charge_kind = 'travel') then
    raise exception 'already_billed: travel is already on this shift. Remove that charge first.';
  end if;
  select mmm into v_mmm from public.clients where id = s.client_id;
  v_cap := public.travel_cap_minutes(v_mmm);
  select coalesce(sum(least(m.travel_minutes, coalesce(v_cap, m.travel_minutes))), 0) into v_mins
    from public.mileage m
   where m.shift_id = p_shift and m.travel_minutes is not null
     and (m.trip_kind = 'to_shift' or (p_include_return and m.trip_kind = 'return'));
  if v_mins <= 0 then raise exception 'invalid: no travel time has been logged for this shift'; end if;
  select count(*) into n from public.shift_clients where shift_id = p_shift;
  n := greatest(n, 1);
  v_hours := round(v_mins / 60.0 / n, 2);
  if v_hours <= 0 then raise exception 'invalid: the travel time is too short to bill'; end if;

  for cl in select c.id, c.price_region from public.shift_clients sc join public.clients c on c.id = sc.client_id where sc.shift_id = p_shift loop
    select ss.item_number into v_item from public.shift_segments ss
     where ss.shift_id = p_shift and ss.client_id = cl.id and ss.item_number is not null
     order by ss.seg_start limit 1;
    v_item := coalesce(v_item, s.item_number);
    if v_item is null then raise exception 'invalid: this shift has no price guide item yet, so travel cannot be priced'; end if;
    insert into public.shift_charges (shift_id, client_id, item_number, description, quantity, unit_price, charge_kind)
    values (p_shift, cl.id, v_item,
            'Provider travel, labour (' || round(v_mins / n)::int || ' min' ||
              coalesce(', MMM ' || v_mmm, '') || ')',
            v_hours, coalesce(public.item_rate(v_item, cl.price_region), 0), 'travel');
  end loop;
  perform public.log_activity(p_shift, 'travel_billed', null,
    jsonb_build_object('minutes', v_mins, 'mmm', v_mmm, 'cap', v_cap, 'include_return', p_include_return));
  return v_hours;
end $$;

-- ---------------------------------------------------------------------------
-- Grants and realtime
-- ---------------------------------------------------------------------------
revoke all on function public.trg_notifications_email() from public, anon, authenticated;
revoke all on function public.claim_emails(int) from public, anon, authenticated;
revoke all on function public.finish_email(uuid, boolean, text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.claim_emails(int) to service_role;
    grant execute on function public.finish_email(uuid, boolean, text) to service_role;
    grant select, update on public.email_outbox to service_role;
  end if;
end $$;
revoke all on function public.log_trip(uuid, text, numeric, text, text, numeric, numeric, int) from public, anon;
revoke all on function public.shift_travel(uuid) from public, anon;
revoke all on function public.bill_shift_travel(uuid, boolean) from public, anon;
grant execute on function public.log_trip(uuid, text, numeric, text, text, numeric, numeric, int) to authenticated;
grant execute on function public.shift_travel(uuid) to authenticated;
grant execute on function public.bill_shift_travel(uuid, boolean) to authenticated;
grant select on public.email_outbox to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  begin alter publication supabase_realtime add table public.email_outbox; exception when duplicate_object then null; end;
end $$;
