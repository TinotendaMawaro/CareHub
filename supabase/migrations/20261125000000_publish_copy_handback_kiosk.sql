-- Round 13: draft rosters and publishing, copying a roster forward, staff handing back shifts,
-- and site display (kiosk) accounts.
-- Run after 20261124000000_teams_adverts_categories.sql.
--
--   Draft rosters   With draft rostering on, new shifts start as drafts that only the office can see.
--                   Publishing sends each staff member ONE summary message, not one per shift.
--   Copy roster     Copy a day, week or fortnight to new dates. Checks first (dry run): duplicates are
--                   skipped, staff who are busy, on leave or inactive are left off and listed.
--   Hand back       Staff can hand back a shift they can no longer do, with a reason, up to a cut-off
--                   before it starts. Optionally it goes straight onto the job board and the client's
--                   regular team is told.
--   Site display    A shared screen at a house or facility: read-only roster for its sites, and notes
--                   (progress, enquiry, feedback, incident, injury, handover) signed by whoever writes them.

-- ---------------------------------------------------------------------------
-- Settings and columns
-- ---------------------------------------------------------------------------
alter table public.organisation
  add column if not exists draft_rostering boolean not null default false,
  add column if not exists handback_enabled boolean not null default false,
  add column if not exists handback_hours int not null default 48 check (handback_hours between 0 and 720),
  add column if not exists handback_to_board boolean not null default false;

alter table public.shifts
  add column if not exists published boolean not null default true,
  add column if not exists published_at timestamptz,
  add column if not exists allow_handback boolean not null default true;
create index if not exists shifts_draft_idx on public.shifts (start_time) where not published and not deleted;

-- ---------------------------------------------------------------------------
-- Drafts: new shifts made by the office start unpublished while draft rostering is on. Shifts
-- approved from a staff request stay published (the worker asked for them), and a split keeps
-- the published state of the shift it came from.
-- ---------------------------------------------------------------------------
create or replace function public.trg_shifts_draft()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.split_from is not null then
    new.published := coalesce((select published from public.shifts where id = new.split_from), true);
  elsif coalesce((select draft_rostering from public.organisation limit 1), false)
        and coalesce(current_setting('carehub.applying_request', true), '') <> '1'
        and coalesce(current_setting('carehub.publish_now', true), '') <> '1'
        and public.is_office() then
    new.published := false;
  end if;
  new.published := coalesce(new.published, true);
  new.published_at := case when new.published then coalesce(new.published_at, now()) end;
  return new;
end $$;
drop trigger if exists shifts_draft on public.shifts;
create trigger shifts_draft before insert on public.shifts
  for each row execute function public.trg_shifts_draft();

-- Offering a shift to everyone publishes it (staff can't take what they can't see).
create or replace function public.trg_shifts_offer_publishes()
returns trigger language plpgsql as $$
begin
  if new.shift_publish_state = 'offered' and old.shift_publish_state is distinct from 'offered' and not new.published then
    new.published := true;
    new.published_at := now();
  end if;
  return new;
end $$;
drop trigger if exists shifts_offer_publishes on public.shifts;
create trigger shifts_offer_publishes before update of shift_publish_state on public.shifts
  for each row execute function public.trg_shifts_offer_publishes();

-- Advertising a shift to people publishes it too.
create or replace function public.trg_offers_publish()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.state = 'offered' then
    update public.shifts set published = true, published_at = now() where id = new.shift_id and not published;
  end if;
  return null;
end $$;
drop trigger if exists shift_offers_publish on public.shift_offers;
create trigger shift_offers_publish after insert or update of state on public.shift_offers
  for each row execute function public.trg_offers_publish();

-- Staff never get messages about a draft shift. The office still does.
create or replace function public.trg_notifications_draft_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_shift uuid;
begin
  if new.data is null or not (new.data ? 'shift_id') then return new; end if;
  begin
    v_shift := (new.data->>'shift_id')::uuid;
  exception when others then
    return new;
  end;
  if exists (select 1 from public.shifts where id = v_shift and not published)
     and not exists (select 1 from public.profiles p where p.id = new.user_id and p.role in ('admin', 'manager', 'office')) then
    return null;
  end if;
  return new;
end $$;
drop trigger if exists notifications_a_draft_guard on public.notifications;
create trigger notifications_a_draft_guard before insert on public.notifications
  for each row execute function public.trg_notifications_draft_guard();

-- ---------------------------------------------------------------------------
-- Visibility: staff only see published shifts, and only through them their clients.
-- ---------------------------------------------------------------------------
create or replace function public.shift_published(p_shift uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select published from public.shifts where id = p_shift), false)
$$;

create or replace function public.is_worker_on(p_shift uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.shift_workers sw join public.shifts s on s.id = sw.shift_id
                 where sw.shift_id = p_shift and sw.caregiver_id = public.current_caregiver_id() and s.published)
$$;

create or replace function public.can_see_client(p_client uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_office()
      or exists (select 1 from public.shift_clients sc
                 join public.shifts s on s.id = sc.shift_id
                 join public.shift_workers sw on sw.shift_id = s.id
                 where sc.client_id = p_client and not s.deleted and s.published
                   and sw.caregiver_id = public.current_caregiver_id()
                   and s.end_time > now() - interval '90 days')
      or exists (select 1 from public.client_caregivers cc
                 where cc.client_id = p_client and cc.unassigned_at is null
                   and cc.caregiver_id = public.current_caregiver_id())
$$;

drop policy if exists shifts_read on public.shifts;
create policy shifts_read on public.shifts for select to authenticated
  using (public.is_office() or public.is_worker_on(id)
         or (shift_publish_state = 'offered' and caregiver_id is null and not deleted and published
             and public.current_caregiver_id() is not null));

drop policy if exists shift_workers_read on public.shift_workers;
create policy shift_workers_read on public.shift_workers for select to authenticated
  using (public.is_office() or (caregiver_id = public.current_caregiver_id() and public.shift_published(shift_id)));

-- ---------------------------------------------------------------------------
-- Publishing
-- ---------------------------------------------------------------------------
-- One message per staff member for a batch of newly visible shifts. Internal.
create or replace function public.roster_digest(p_ids uuid[])
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into public.notifications (user_id, title, message, type, data)
  select c.user_id,
         case when count(*) = 1 then 'New shift' else 'Your roster is out' end,
         case when count(*) = 1
              then 'You have a shift on ' || to_char(min(s.start_time) at time zone public.org_tz(), 'Dy DD Mon HH24:MI') || '.'
              else 'You have ' || count(*) || ' shifts from ' || to_char(min(s.start_time) at time zone public.org_tz(), 'Dy DD Mon')
                   || ' to ' || to_char(max(s.start_time) at time zone public.org_tz(), 'Dy DD Mon') || '.' end
         || case when bool_or(sw.confirmation = 'pending') then ' Some need you to confirm.' else '' end,
         'shift',
         jsonb_build_object('shift_id', (array_agg(s.id order by s.start_time))[1], 'count', count(*),
                            'confirm', bool_or(sw.confirmation = 'pending'))
    from public.shifts s
    join public.shift_workers sw on sw.shift_id = s.id
    join public.caregivers c on c.id = sw.caregiver_id
   where s.id = any (p_ids) and s.published and not s.deleted and s.status <> 'Cancelled' and c.user_id is not null
   group by c.user_id;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.publish_roster(p_ids uuid[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ids uuid[]; v_staff int; v_open int; i uuid;
begin
  perform public.require_office();
  with up as (
    update public.shifts set published = true, published_at = now()
     where id = any (coalesce(p_ids, '{}')) and not published and not deleted
    returning id)
  select coalesce(array_agg(id), '{}') into v_ids from up;
  if cardinality(v_ids) = 0 then return jsonb_build_object('published', 0, 'staff', 0, 'unassigned', 0); end if;
  v_staff := public.roster_digest(v_ids);
  select count(*) into v_open from public.shifts s
   where s.id = any (v_ids) and (select count(*) from public.shift_workers w where w.shift_id = s.id) < s.required_workers;
  foreach i in array v_ids loop
    perform public.log_activity(i, 'shift_published', null, jsonb_build_object('batch', cardinality(v_ids)));
  end loop;
  return jsonb_build_object('published', cardinality(v_ids), 'staff', v_staff, 'unassigned', v_open);
end $$;

-- Take shifts back into draft. Started, finished, approved or cancelled shifts stay as they are.
-- Staff who could see them are told (the message carries no link to the hidden shift).
create or replace function public.unpublish_roster(p_ids uuid[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ids uuid[]; v_told int := 0; i uuid;
begin
  perform public.require_office();
  select coalesce(array_agg(s.id), '{}') into v_ids from public.shifts s
   where s.id = any (coalesce(p_ids, '{}')) and s.published and not s.deleted and s.status = 'Scheduled'
     and s.approved_at is null and s.start_time > now()
     and not exists (select 1 from public.shift_workers w where w.shift_id = s.id and w.clock_in_time is not null);
  if cardinality(v_ids) = 0 then
    raise exception 'invalid: only upcoming shifts that have not started can go back to draft';
  end if;

  insert into public.notifications (user_id, title, message, type, data)
  select c.user_id, 'Shift taken back for changes',
         case when count(*) = 1
              then 'The office is changing your shift on ' || to_char(min(s.start_time) at time zone public.org_tz(), 'Dy DD Mon HH24:MI')
              else 'The office is changing ' || count(*) || ' of your shifts from ' || to_char(min(s.start_time) at time zone public.org_tz(), 'Dy DD Mon') end
         || '. You''ll get a message when it''s ready.',
         'shift', jsonb_build_object('unpublished', true)
    from public.shifts s join public.shift_workers sw on sw.shift_id = s.id join public.caregivers c on c.id = sw.caregiver_id
   where s.id = any (v_ids) and c.user_id is not null
   group by c.user_id;
  get diagnostics v_told = row_count;

  update public.shifts set published = false, published_at = null,
         shift_publish_state = case when shift_publish_state = 'offered' then null else shift_publish_state end
   where id = any (v_ids);
  update public.shift_offers set state = 'withdrawn', responded_at = now()
   where shift_id = any (v_ids) and state in ('offered', 'interested');
  foreach i in array v_ids loop
    perform public.log_activity(i, 'shift_unpublished', null, '{}');
  end loop;
  return jsonb_build_object('unpublished', cardinality(v_ids), 'staff', v_told);
end $$;

-- Turn draft rostering on (optionally sending upcoming shifts from a date back to draft, quietly)
-- or off (publishing every upcoming draft, with one message per staff member).
create or replace function public.set_draft_rostering(p_on boolean, p_from date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ids uuid[]; v_n int := 0; v_staff int := 0;
begin
  perform public.require_office();
  update public.organisation set draft_rostering = p_on;
  if p_on then
    if p_from is not null then
      if p_from < (now() at time zone public.org_tz())::date then
        raise exception 'invalid: pick today or a later date';
      end if;
      with up as (
        update public.shifts s set published = false, published_at = null,
               shift_publish_state = case when shift_publish_state = 'offered' then null else shift_publish_state end
         where s.published and not s.deleted and s.status = 'Scheduled' and s.approved_at is null
           and s.start_time >= (p_from::timestamp at time zone public.org_tz()) and s.start_time > now()
           and not exists (select 1 from public.shift_workers w where w.shift_id = s.id and w.clock_in_time is not null)
        returning s.id)
      select count(*) into v_n from up;
    end if;
    perform public.log_activity(null, 'draft_rostering_on', null, jsonb_build_object('from', p_from, 'unpublished', v_n));
    return jsonb_build_object('on', true, 'unpublished', v_n);
  end if;
  with up as (
    update public.shifts set published = true, published_at = now()
     where not published and not deleted and end_time > now()
    returning id)
  select coalesce(array_agg(id), '{}') into v_ids from up;
  if cardinality(v_ids) > 0 then v_staff := public.roster_digest(v_ids); end if;
  perform public.log_activity(null, 'draft_rostering_off', null, jsonb_build_object('published', cardinality(v_ids)));
  return jsonb_build_object('on', false, 'published', cardinality(v_ids), 'staff', v_staff);
end $$;

-- ---------------------------------------------------------------------------
-- Copy roster. p_dry_run = true only reports what would happen.
--   Skips: recurring shifts (they already continue), cancelled shifts, and copies that would land on
--   an identical shift (same client, same times). Staff who would clash, are on approved leave or are
--   no longer active are left off; the shift is copied unassigned and they are listed.
-- ---------------------------------------------------------------------------
create or replace function public.copy_roster(
  p_from date, p_to date, p_target date,
  p_keep_staff boolean default true, p_dry_run boolean default false,
  p_clients uuid[] default null, p_staff uuid[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  tz text := public.org_tz();
  v_off int := p_target - p_from;
  v_len int := p_to - p_from;
  s public.shifts%rowtype;
  ns timestamptz; ne timestamptz; new_id uuid;
  w record; v_keep uuid[]; v_why text;
  v_created int := 0; v_dupes int := 0; v_recurring int := 0; v_hours numeric := 0;
  v_ids uuid[] := '{}'; v_dropped jsonb := '[]'; v_digest int := 0; v_draft boolean;
begin
  perform public.require_office();
  if p_from is null or p_to is null or p_target is null then raise exception 'invalid: choose the dates to copy'; end if;
  if v_len < 0 or v_len > 27 then raise exception 'invalid: copy between 1 and 28 days at a time'; end if;
  if v_off = 0 then raise exception 'invalid: pick different dates to copy to'; end if;
  if p_target <= p_to and p_target + v_len >= p_from then
    raise exception 'invalid: the dates you copy to overlap the dates you copy from';
  end if;
  if p_target < (now() at time zone tz)::date then raise exception 'invalid: you can only copy to today or later'; end if;
  v_draft := coalesce((select draft_rostering from public.organisation limit 1), false);

  select count(*) into v_recurring from public.shifts x
   where not x.deleted and x.status <> 'Cancelled' and x.series_id is not null
     and x.start_time >= (p_from::timestamp at time zone tz) and x.start_time < ((p_to + 1)::timestamp at time zone tz)
     and (p_clients is null or exists (select 1 from public.shift_clients c where c.shift_id = x.id and c.client_id = any (p_clients)))
     and (p_staff is null or exists (select 1 from public.shift_workers c where c.shift_id = x.id and c.caregiver_id = any (p_staff)));

  -- the copy is quiet: staff get one summary at the end (or when it's published)
  perform set_config('carehub.quiet_assign', '1', true);

  for s in
    select x.* from public.shifts x
     where not x.deleted and x.status <> 'Cancelled' and x.series_id is null
       and x.start_time >= (p_from::timestamp at time zone tz) and x.start_time < ((p_to + 1)::timestamp at time zone tz)
       and (p_clients is null or exists (select 1 from public.shift_clients c where c.shift_id = x.id and c.client_id = any (p_clients)))
       and (p_staff is null or exists (select 1 from public.shift_workers c where c.shift_id = x.id and c.caregiver_id = any (p_staff)))
     order by x.start_time
  loop
    ns := ((s.start_time at time zone tz) + make_interval(days => v_off)) at time zone tz;
    ne := ((s.end_time at time zone tz) + make_interval(days => v_off)) at time zone tz;
    if exists (select 1 from public.shifts d where not d.deleted and d.status <> 'Cancelled'
                and d.client_id = s.client_id and d.start_time = ns and d.end_time = ne) then
      v_dupes := v_dupes + 1;
      continue;
    end if;

    v_keep := '{}';
    for w in select sw.caregiver_id, c.name, c.contract_status from public.shift_workers sw
               join public.caregivers c on c.id = sw.caregiver_id where sw.shift_id = s.id order by sw.created_at loop
      v_why := case
        when not p_keep_staff then null
        when coalesce(w.contract_status, 'Active') <> 'Active' then 'inactive'
        when exists (select 1 from public.time_off_requests t where t.caregiver_id = w.caregiver_id and t.status = 'Approved'
                      and t.start_date <= (ne at time zone tz)::date and t.end_date >= (ns at time zone tz)::date) then 'leave'
        when not s.allow_overlap and public.worker_clash(w.caregiver_id, ns, ne) is not null then 'busy'
      end;
      if p_keep_staff and v_why is null then
        v_keep := v_keep || w.caregiver_id;
      elsif p_keep_staff then
        v_dropped := v_dropped || jsonb_build_object('date', (ns at time zone tz)::date, 'staff', w.name, 'reason', v_why,
          'client', (select first_name || ' ' || last_name from public.clients where id = s.client_id));
      end if;
    end loop;

    v_created := v_created + 1;
    v_hours := v_hours + extract(epoch from (ne - ns)) / 3600.0;
    continue when p_dry_run;

    insert into public.shifts (client_id, site_id, service_type, start_time, end_time, support_family, item_number,
                               is_sleepover, ratio, required_workers, geofence_required, notes, allow_overlap,
                               shift_type_id, bonus_amount, planned_break_minutes, break_paid, address, dropoff_address,
                               require_client_signature, require_worker_signature, confirmation_required, allow_handback)
    values (s.client_id, s.site_id, s.service_type, ns, ne, s.support_family, s.item_number,
            s.is_sleepover, s.ratio, s.required_workers, s.geofence_required, s.notes, s.allow_overlap,
            s.shift_type_id, s.bonus_amount, s.planned_break_minutes, s.break_paid, s.address, s.dropoff_address,
            s.require_client_signature, s.require_worker_signature, s.confirmation_required, s.allow_handback)
    returning id into new_id;

    insert into public.shift_clients (shift_id, client_id)
      select new_id, client_id from public.shift_clients where shift_id = s.id on conflict do nothing;
    insert into public.shift_workers (shift_id, caregiver_id, role, planned_start, planned_end)
      select new_id, sw.caregiver_id, sw.role,
             ((sw.planned_start at time zone tz) + make_interval(days => v_off)) at time zone tz,
             ((sw.planned_end at time zone tz) + make_interval(days => v_off)) at time zone tz
        from public.shift_workers sw where sw.shift_id = s.id and sw.caregiver_id = any (v_keep)
      on conflict do nothing;
    insert into public.shift_tasks (shift_id, label, mandatory, sort)
      select new_id, label, mandatory, sort from public.shift_tasks where shift_id = s.id on conflict do nothing;
    insert into public.shift_splits (shift_id, client_id, start_time, end_time, support_family, item_number, ratio, label, sort)
      select new_id, sp.client_id,
             ((sp.start_time at time zone tz) + make_interval(days => v_off)) at time zone tz,
             ((sp.end_time at time zone tz) + make_interval(days => v_off)) at time zone tz,
             sp.support_family, sp.item_number, sp.ratio, sp.label, sp.sort
        from public.shift_splits sp where sp.shift_id = s.id;
    if exists (select 1 from public.shift_splits where shift_id = new_id) then perform public.resolve_segments(new_id); end if;
    perform public.log_activity(new_id, 'roster_copied', null, jsonb_build_object('from_shift', s.id));
    v_ids := v_ids || new_id;
  end loop;

  perform set_config('carehub.quiet_assign', '', true);
  if not p_dry_run and cardinality(v_ids) > 0 then
    -- with draft rostering on the copies are drafts; otherwise staff get one summary each
    if not v_draft then v_digest := public.roster_digest(v_ids); end if;
    perform public.log_activity(null, 'roster_copied', null, jsonb_build_object(
      'from', p_from, 'to', p_to, 'target', p_target, 'created', cardinality(v_ids), 'duplicates', v_dupes));
  end if;

  return jsonb_build_object(
    'created', v_created, 'duplicates', v_dupes, 'recurring', v_recurring, 'hours', round(v_hours, 1),
    'dropped', v_dropped, 'draft', v_draft, 'staff_told', v_digest, 'shift_ids', to_jsonb(v_ids), 'dry_run', p_dry_run);
end $$;

-- ---------------------------------------------------------------------------
-- Hand back: a worker gives up a shift they can no longer do.
-- ---------------------------------------------------------------------------
create or replace function public.hand_back_shift(p_shift uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  cg uuid := public.current_caregiver_id();
  o public.organisation%rowtype; s public.shifts%rowtype; w public.shift_workers%rowtype;
  v_name text; v_reason text := nullif(trim(p_reason), ''); v_board boolean := false; v_told int := 0;
  v_when text; v_client text;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into o from public.organisation limit 1;
  if not coalesce(o.handback_enabled, false) then
    raise exception 'not_allowed: your organisation doesn''t take hand-backs in the app. Please call the office.';
  end if;
  select * into s from public.shifts where id = p_shift for update;
  if not found or s.deleted or not s.published then raise exception 'not_found: shift not found'; end if;
  select * into w from public.shift_workers where shift_id = p_shift and caregiver_id = cg for update;
  if not found then raise exception 'not_assigned: you are not on this shift'; end if;
  if s.status = 'Cancelled' then raise exception 'cancelled: this shift was cancelled'; end if;
  if w.clock_in_time is not null or s.start_time <= now() then raise exception 'started: this shift has already started'; end if;
  if not s.allow_handback then
    raise exception 'locked: the office needs you on this shift. Please call them if you can''t make it.';
  end if;
  if v_reason is null or char_length(v_reason) < 3 then raise exception 'reason_required: tell the office why'; end if;
  if char_length(v_reason) > 500 then raise exception 'invalid: keep the reason under 500 characters'; end if;
  if s.start_time - now() < make_interval(hours => o.handback_hours) then
    raise exception 'too_late: shifts can be handed back up to % hours before they start. Please call the office.', o.handback_hours;
  end if;

  select name into v_name from public.caregivers where id = cg;
  v_when := to_char(s.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI');
  delete from public.shift_workers where shift_id = p_shift and caregiver_id = cg;
  perform public.log_activity(p_shift, 'shift_handed_back', v_reason, jsonb_build_object('caregiver_id', cg));
  update public.shift_offers set state = 'withdrawn', responded_at = now()
   where shift_id = p_shift and caregiver_id = cg and state in ('accepted');

  select * into s from public.shifts where id = p_shift;
  if o.handback_to_board and s.caregiver_id is null and s.status = 'Scheduled' then
    update public.shifts set shift_publish_state = 'offered' where id = p_shift;
    if not exists (select 1 from public.shift_offers where shift_id = p_shift and caregiver_id is null and state = 'offered') then
      insert into public.shift_offers (shift_id, offered_by) values (p_shift, null);
    end if;
    v_board := true;
    perform public.log_activity(p_shift, 'shift_listed', 'Handed back', '{}');
    -- the client's regular team hears first, if they're free
    select first_name into v_client from public.clients where id = s.client_id;
    insert into public.notifications (user_id, title, message, type, data)
    select distinct c.user_id, 'Shift up for grabs',
           v_when || coalesce(' with ' || v_client, '') || ' needs someone. Open the app to take it.',
           'shift', jsonb_build_object('shift_id', p_shift, 'open', true)
      from public.client_caregivers cc join public.caregivers c on c.id = cc.caregiver_id
     where cc.client_id = s.client_id and cc.unassigned_at is null and c.id <> cg and c.user_id is not null
       and coalesce(c.contract_status, 'Active') = 'Active'
       and public.worker_clash(c.id, s.start_time, s.end_time, p_shift) is null;
    get diagnostics v_told = row_count;
  end if;

  insert into public.notifications (user_id, title, message, type, data)
  select p.id, 'Shift handed back',
         coalesce(v_name, 'A support worker') || ' can''t do ' || v_when || ': ' || v_reason || '. '
         || case when v_board then 'It''s on the job board' || case when v_told > 0 then ' and ' || v_told || ' of the client''s regular staff were told.' else '.' end
                 else 'It needs someone new.' end,
         'handback', jsonb_build_object('shift_id', p_shift)
    from public.profiles p where p.role in ('admin', 'manager', 'office') and coalesce(p.active, true);

  return jsonb_build_object('board', v_board, 'told', v_told);
end $$;

create or replace function public.email_category(p_type text)
returns text language sql immutable as $$
  select case p_type
    when 'shift_request' then 'requests'
    when 'advert_reply' then 'requests'
    when 'handback' then 'cancellations'
    when 'shift_cancelled' then 'cancellations'
    when 'kiosk_alert' then 'cancellations'
    when 'shift' then 'shifts'
    when 'approval' then 'shifts'
    when 'advert' then 'shifts'
  end
$$;

-- ---------------------------------------------------------------------------
-- Site display (kiosk) accounts
-- ---------------------------------------------------------------------------
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin', 'manager', 'office', 'caregiver', 'kiosk'));

create table if not exists public.kiosk_sites (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  site_id    uuid not null references public.sites(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (profile_id, site_id)
);
alter table public.kiosk_sites enable row level security;
drop policy if exists kiosk_sites_read on public.kiosk_sites;
create policy kiosk_sites_read on public.kiosk_sites for select to authenticated
  using (public.is_office() or profile_id = auth.uid());
drop policy if exists kiosk_sites_write on public.kiosk_sites;
create policy kiosk_sites_write on public.kiosk_sites for all to authenticated
  using (public.is_office()) with check (public.is_office());

-- "Wendy Lee" -> "Wendy L."
create or replace function public.short_name(p text)
returns text language sql immutable as $$
  select case when p is null then null
              when position(' ' in trim(p)) = 0 then trim(p)
              else split_part(trim(p), ' ', 1) || ' ' || left(regexp_replace(trim(p), '^.*\s', ''), 1) || '.' end
$$;

create or replace function public.kiosk_site_ids()
returns uuid[] language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(public.my_role(), '') <> 'kiosk' then
    raise exception 'forbidden: this is for site display accounts' using errcode = '42501';
  end if;
  return coalesce((select array_agg(site_id) from public.kiosk_sites where profile_id = auth.uid()), '{}');
end $$;

create or replace function public.kiosk_board(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_sites uuid[] := public.kiosk_site_ids(); tz text := public.org_tz();
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 41 then
    raise exception 'invalid: show up to six weeks at a time';
  end if;
  return jsonb_build_object(
    'display', (select coalesce(nullif(trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''), email) from public.profiles where id = auth.uid()),
    'sites', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'address', address) order by name), '[]')
                from public.sites where id = any (v_sites)),
    'shifts', (select coalesce(jsonb_agg(x order by x->>'start'), '[]') from (
      select jsonb_build_object(
        'id', s.id, 'start', s.start_time, 'end', s.end_time, 'status', s.status, 'site_id', s.site_id,
        'sleepover', s.is_sleepover, 'type', t.name, 'colour', t.colour, 'instructions', s.notes,
        'clients', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', public.short_name(c.first_name || ' ' || coalesce(c.last_name, '')))
                                              order by c.first_name), '[]')
                      from public.shift_clients sc join public.clients c on c.id = sc.client_id where sc.shift_id = s.id),
        'staff', (select coalesce(jsonb_agg(jsonb_build_object('name', public.short_name(cg.name), 'in', w.clock_in_time, 'out', w.clock_out_time)
                                            order by cg.name), '[]')
                    from public.shift_workers w join public.caregivers cg on cg.id = w.caregiver_id where w.shift_id = s.id),
        'needed', greatest(s.required_workers - (select count(*) from public.shift_workers w2 where w2.shift_id = s.id), 0),
        'notes', (select count(*) from public.activity_log a where a.shift_id = s.id and a.action = 'kiosk_note')) x
        from public.shifts s left join public.shift_types t on t.id = s.shift_type_id
       where s.site_id = any (v_sites) and not s.deleted and s.published and s.status <> 'Cancelled'
         and s.start_time < ((p_to + 1)::timestamp at time zone tz) and s.end_time > (p_from::timestamp at time zone tz)) q));
end $$;

create or replace function public.kiosk_notes(p_shift uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_sites uuid[] := public.kiosk_site_ids();
begin
  if not exists (select 1 from public.shifts where id = p_shift and site_id = any (v_sites) and published and not deleted) then
    raise exception 'not_found: shift not found';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('at', a.created_at, 'kind', a.meta->>'kind', 'author', a.meta->>'author', 'text', a.reason)
                                    order by a.created_at desc), '[]')
            from public.activity_log a where a.shift_id = p_shift and a.action = 'kiosk_note');
end $$;

create or replace function public.kiosk_add_note(p_shift uuid, p_kind text, p_author text, p_text text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_sites uuid[] := public.kiosk_site_ids();
  v_author text := nullif(trim(p_author), ''); v_text text := nullif(trim(p_text), '');
  v_site text; v_shift public.shifts%rowtype;
begin
  if p_kind not in ('progress', 'handover', 'enquiry', 'feedback', 'incident', 'injury') then
    raise exception 'invalid: pick what kind of note this is';
  end if;
  if v_author is null or char_length(v_author) < 2 or char_length(v_author) > 60 then
    raise exception 'invalid: add your name so the office knows who wrote it';
  end if;
  if v_text is null or char_length(v_text) < 2 or char_length(v_text) > 2000 then
    raise exception 'invalid: write a note of up to 2000 characters';
  end if;
  select * into v_shift from public.shifts where id = p_shift and site_id = any (v_sites) and published and not deleted;
  if not found then raise exception 'not_found: shift not found'; end if;
  if (select count(*) from public.activity_log where user_id = auth.uid() and action = 'kiosk_note'
        and created_at > now() - interval '1 hour') >= 60 then
    raise exception 'too_many: too many notes from this display in the last hour. Try again soon.';
  end if;
  perform public.log_activity(p_shift, 'kiosk_note', v_text, jsonb_build_object('kind', p_kind, 'author', v_author));
  if p_kind in ('incident', 'injury') then
    select name into v_site from public.sites where id = v_shift.site_id;
    insert into public.notifications (user_id, title, message, type, data)
    select p.id, initcap(p_kind) || ' reported at ' || coalesce(v_site, 'a site'),
           v_author || ' on the site display: ' || left(v_text, 200) || case when char_length(v_text) > 200 then '...' else '' end,
           'kiosk_alert', jsonb_build_object('shift_id', p_shift)
      from public.profiles p where p.role in ('admin', 'manager', 'office') and coalesce(p.active, true);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function public.roster_digest(uuid[]) from public, anon, authenticated;
revoke all on function public.trg_shifts_draft() from public, anon, authenticated;
revoke all on function public.trg_offers_publish() from public, anon, authenticated;
revoke all on function public.trg_notifications_draft_guard() from public, anon, authenticated;
revoke all on function public.publish_roster(uuid[]) from public, anon;
revoke all on function public.unpublish_roster(uuid[]) from public, anon;
revoke all on function public.set_draft_rostering(boolean, date) from public, anon;
revoke all on function public.copy_roster(date, date, date, boolean, boolean, uuid[], uuid[]) from public, anon;
revoke all on function public.hand_back_shift(uuid, text) from public, anon;
revoke all on function public.kiosk_site_ids() from public, anon;
revoke all on function public.kiosk_board(date, date) from public, anon;
revoke all on function public.kiosk_notes(uuid) from public, anon;
revoke all on function public.kiosk_add_note(uuid, text, text, text) from public, anon;
grant execute on function public.publish_roster(uuid[]) to authenticated;
grant execute on function public.unpublish_roster(uuid[]) to authenticated;
grant execute on function public.set_draft_rostering(boolean, date) to authenticated;
grant execute on function public.copy_roster(date, date, date, boolean, boolean, uuid[], uuid[]) to authenticated;
grant execute on function public.hand_back_shift(uuid, text) to authenticated;
grant execute on function public.kiosk_site_ids() to authenticated;
grant execute on function public.kiosk_board(date, date) to authenticated;
grant execute on function public.kiosk_notes(uuid) to authenticated;
grant execute on function public.kiosk_add_note(uuid, text, text, text) to authenticated;
grant execute on function public.shift_published(uuid) to authenticated;
grant execute on function public.short_name(text) to authenticated;
grant select on public.kiosk_sites to authenticated;
grant insert, update, delete on public.kiosk_sites to authenticated;
