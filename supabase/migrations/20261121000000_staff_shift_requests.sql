-- Staff shift requests: support workers ask for new shifts, or changes to their own shifts, from the
-- app. The office approves or declines them in an inbox (or the organisation lets them through
-- automatically). Each client can list the services (support families) they are funded for and which
-- shift type maps to which service, so requests are priced correctly. Optional funding checks warn or
-- block when a shift would go over the client's remaining NDIS plan budget for that support category.

-- ---------------------------------------------------------------------------
-- Organisation settings
-- ---------------------------------------------------------------------------
alter table public.organisation
  add column if not exists staff_shift_edits boolean not null default false,
  add column if not exists staff_shift_create boolean not null default false,
  add column if not exists staff_request_mode text not null default 'review' check (staff_request_mode in ('review', 'auto')),
  add column if not exists staff_choose_service boolean not null default false,
  add column if not exists funding_check text not null default 'off' check (funding_check in ('off', 'warn', 'block'));

-- ---------------------------------------------------------------------------
-- Client services: which support families a client is funded for, the default one, and which
-- shift type picks which service.
-- ---------------------------------------------------------------------------
create table if not exists public.client_services (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients on delete cascade,
  support_family text not null references public.support_families(family_key) on update cascade on delete cascade,
  shift_type_id  uuid references public.shift_types on delete set null,
  is_default     boolean not null default false,
  created_at     timestamptz not null default now(),
  unique (client_id, support_family)
);
create unique index if not exists client_services_one_default on public.client_services (client_id) where is_default;
create unique index if not exists client_services_type on public.client_services (client_id, shift_type_id) where shift_type_id is not null;

alter table public.client_services enable row level security;
drop policy if exists client_services_read on public.client_services;
create policy client_services_read on public.client_services for select to authenticated
  using (public.is_office() or public.can_see_client(client_id));
drop policy if exists client_services_write on public.client_services;
create policy client_services_write on public.client_services for all to authenticated
  using (public.is_office()) with check (public.is_office());

-- ---------------------------------------------------------------------------
-- Requests
-- ---------------------------------------------------------------------------
create table if not exists public.shift_requests (
  id             uuid primary key default gen_random_uuid(),
  kind           text not null check (kind in ('new', 'edit')),
  shift_id       uuid references public.shifts on delete cascade,
  caregiver_id   uuid not null references public.caregivers on delete cascade,
  client_id      uuid not null references public.clients on delete cascade,
  start_time     timestamptz not null,
  end_time       timestamptz not null,
  shift_type_id  uuid references public.shift_types on delete set null,
  support_family text references public.support_families(family_key) on update cascade on delete set null,
  address        text check (char_length(address) <= 300),
  note           text check (char_length(note) <= 500),
  -- for a change: the shift as it was when the request was made
  before         jsonb,
  -- funding position when it was sent: checked, over, hours_left, hours, category (no dollar amounts)
  funding        jsonb not null default '{}'::jsonb,
  status         text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'withdrawn', 'cancelled')),
  decided_by     uuid references auth.users on delete set null,
  decided_at     timestamptz,
  decision_note  text check (char_length(decision_note) <= 500),
  created_by     uuid references auth.users on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint shift_requests_times check (end_time > start_time),
  constraint shift_requests_edit_has_shift check (kind = 'new' or shift_id is not null)
);
create unique index if not exists shift_requests_one_pending on public.shift_requests (shift_id) where status = 'pending' and kind = 'edit';
create index if not exists shift_requests_status_idx on public.shift_requests (status, created_at desc);
create index if not exists shift_requests_worker_idx on public.shift_requests (caregiver_id, created_at desc);

alter table public.shift_requests enable row level security;
drop policy if exists shift_requests_read on public.shift_requests;
create policy shift_requests_read on public.shift_requests for select to authenticated
  using (public.is_office() or caregiver_id = public.current_caregiver_id());
-- no write policies: every change goes through the functions below

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Clients a worker may ask for shifts with: their standing support team, plus anyone they have
-- worked with in the last 90 days or are booked with.
create or replace function public.worker_clients(p_caregiver uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select cc.client_id from public.client_caregivers cc
   where cc.caregiver_id = p_caregiver and cc.unassigned_at is null
  union
  select sc.client_id from public.shift_clients sc
    join public.shifts s on s.id = sc.shift_id
    join public.shift_workers sw on sw.shift_id = s.id
   where sw.caregiver_id = p_caregiver and not s.deleted and s.end_time > now() - interval '90 days'
$$;

-- Local date + "HH:MM" times to a start and end; an end at or before the start finishes next day.
create or replace function public.request_times(p_date date, p_start text, p_end text,
                                                out o_start timestamptz, out o_end timestamptz)
language plpgsql stable set search_path = public as $$
declare v_tz text := public.org_tz(); s time; e time;
begin
  if p_date is null then raise exception 'invalid: choose a date'; end if;
  begin
    s := p_start::time; e := p_end::time;
  exception when others then
    raise exception 'bad_time: use HH:MM for start and end times';
  end;
  o_start := (p_date + s) at time zone v_tz;
  o_end := ((p_date + case when e <= s then 1 else 0 end) + e) at time zone v_tz;
  if o_end - o_start < interval '15 minutes' then raise exception 'invalid: a shift must be at least 15 minutes long'; end if;
  if o_end - o_start > interval '24 hours' then raise exception 'too_long: a shift cannot be longer than 24 hours'; end if;
end $$;

-- Which service (support family) a request is priced under.
--   1. the one the worker picked, when the organisation allows it and the client is funded for it
--   2. the service the client has mapped to the chosen shift type
--   3. the client's default service, or their only one
--   4. otherwise the service on the client's most recent shift
create or replace function public.request_service(p_client uuid, p_type uuid, p_family text, p_allow_choice boolean)
returns text language plpgsql stable security definer set search_path = public as $$
declare v text; n int;
begin
  select count(*) into n from public.client_services where client_id = p_client;
  if p_allow_choice and p_family is not null then
    if (n > 0 and exists (select 1 from public.client_services where client_id = p_client and support_family = p_family))
       or (n = 0 and exists (select 1 from public.support_families where family_key = p_family)) then
      return p_family;
    end if;
  end if;
  if p_type is not null then
    select support_family into v from public.client_services where client_id = p_client and shift_type_id = p_type;
    if v is not null then return v; end if;
  end if;
  select support_family into v from public.client_services where client_id = p_client
   order by is_default desc, created_at limit 1;
  if v is not null and (n = 1 or exists (select 1 from public.client_services where client_id = p_client and is_default)) then
    return v;
  end if;
  select s.support_family into v from public.shifts s
    join public.shift_clients sc on sc.shift_id = s.id and sc.client_id = p_client
   where not s.deleted and s.support_family is not null
   order by s.start_time desc limit 1;
  return v;
end $$;

-- 1.50 -> "1.5", 2.00 -> "2"
create or replace function public.fmt_hours(n numeric)
returns text language sql immutable as $$
  select case when position('.' in round(n, 2)::text) > 0
              then rtrim(rtrim(round(n, 2)::text, '0'), '.') else round(n, 2)::text end
$$;

-- Where a client's plan budget stands for one shift. Dollar amounts stay inside the database:
-- callers outside get hours. p_ignore_shift leaves that shift's own booking out (it is being
-- replaced or is the one being checked).
create or replace function public.funding_position(p_client uuid, p_family text, p_item text,
                                                   p_start timestamptz, p_end timestamptz, p_ignore_shift uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_region text; v_state text; seg record; v_item text; v_cat int; v_cat_name text;
  v_cost numeric := 0; v_hours numeric; v_plan uuid; v_alloc numeric; v_used numeric; v_rem numeric; v_rate numeric;
begin
  v_hours := round(extract(epoch from (p_end - p_start)) / 3600.0, 2);
  if p_family is null and p_item is null then
    return jsonb_build_object('checked', false, 'reason', 'no_service', 'hours', v_hours);
  end if;
  select c.price_region, coalesce(c.state, (select state from public.organisation limit 1))
    into v_region, v_state from public.clients c where c.id = p_client;
  for seg in select * from public.band_segments(p_start, p_end, v_state) loop
    v_item := coalesce(p_item, public.pick_item(p_family, seg.band, '1:1', false));
    continue when v_item is null;
    if v_cat is null then select support_category into v_cat from public.support_items where item_number = v_item; end if;
    v_cost := v_cost + round(extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0
                             * coalesce(public.item_rate(v_item, v_region), 0), 2);
  end loop;
  if v_cat is null then
    return jsonb_build_object('checked', false, 'reason', 'no_category', 'hours', v_hours);
  end if;
  select name into v_cat_name from public.support_categories where category_no = v_cat;

  select pp.id into v_plan from public.participant_plans pp
   where pp.client_id = p_client and pp.status = 'active'
     and (p_start at time zone public.org_tz())::date between pp.start_date and pp.end_date
   order by pp.start_date desc limit 1;
  if v_plan is null then
    return jsonb_build_object('checked', false, 'reason', 'no_plan', 'hours', v_hours, 'category', v_cat_name);
  end if;
  select allocated into v_alloc from public.plan_budgets where plan_id = v_plan and category_no = v_cat;
  if v_alloc is null then
    return jsonb_build_object('checked', false, 'reason', 'no_budget', 'hours', v_hours, 'category', v_cat_name);
  end if;
  select coalesce(sum(l.amount), 0) into v_used from public.budget_ledger l
   where l.plan_id = v_plan and l.category_no = v_cat
     and (p_ignore_shift is null or l.shift_id is distinct from p_ignore_shift);
  v_rem := v_alloc - v_used;
  v_rate := case when v_hours > 0 and v_cost > 0 then v_cost / v_hours end;
  return jsonb_build_object(
    'checked', true, 'over', v_cost > v_rem, 'hours', v_hours, 'category', v_cat_name,
    -- whole quarter hours of support the remaining budget still pays for at this shift's rate
    'hours_left', case when v_rate is not null then round(floor(greatest(v_rem, 0) / v_rate * 4) / 4, 2) end,
    'estimate', v_cost, 'remaining', v_rem);
end $$;

-- What a worker may do, and who for. Used by the app to build the request form.
create or replace function public.staff_shift_options()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare cg uuid := public.current_caregiver_id(); o public.organisation%rowtype;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into o from public.organisation limit 1;
  return jsonb_build_object(
    'edits', o.staff_shift_edits, 'create', o.staff_shift_create, 'mode', o.staff_request_mode,
    'choose_service', o.staff_choose_service, 'funding_check', o.funding_check,
    'interval', o.minute_interval,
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

-- Shared by the hint and the request: resolve a request's client, times, type and service.
-- Raises the same friendly errors either way.
create or replace function public.resolve_request(p jsonb, p_caregiver uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  o public.organisation%rowtype; s public.shifts%rowtype;
  v_client uuid; v_start timestamptz; v_end timestamptz; v_type uuid; v_family text; v_addr text; v_shift uuid;
begin
  select * into o from public.organisation limit 1;
  v_shift := nullif(p->>'shift_id', '')::uuid;
  if v_shift is not null then
    select * into s from public.shifts where id = v_shift;
    if not found or s.deleted or not exists (select 1 from public.shift_workers where shift_id = v_shift and caregiver_id = p_caregiver) then
      raise exception 'not_assigned: you are not assigned to this shift';
    end if;
    v_client := s.client_id;
  else
    v_client := nullif(p->>'client_id', '')::uuid;
    if v_client is null then raise exception 'invalid: choose a client'; end if;
    if v_client not in (select public.worker_clients(p_caregiver)) then
      raise exception 'not_your_client: you can only ask for shifts with clients you support';
    end if;
  end if;

  select o_start, o_end into v_start, v_end
    from public.request_times(nullif(p->>'date', '')::date, p->>'start', p->>'end');

  if p ? 'shift_type_id' then
    v_type := nullif(p->>'shift_type_id', '')::uuid;
    if v_type is not null and not exists (select 1 from public.shift_types where id = v_type and active) then
      raise exception 'invalid: that shift type is no longer available';
    end if;
  else
    v_type := case when v_shift is not null then s.shift_type_id end;
  end if;

  if v_shift is not null then
    v_family := case
      when o.staff_choose_service and nullif(p->>'support_family', '') is not null
        then public.request_service(v_client, null, p->>'support_family', true)
      when v_type is distinct from s.shift_type_id and v_type is not null
        then coalesce((select support_family from public.client_services where client_id = v_client and shift_type_id = v_type), s.support_family)
      else s.support_family end;
    v_addr := case when p ? 'address' then nullif(trim(p->>'address'), '') else s.address end;
  else
    v_family := public.request_service(v_client, v_type, nullif(p->>'support_family', ''), o.staff_choose_service);
    v_addr := case when p ? 'address' then nullif(trim(p->>'address'), '')
                   else (select address from public.clients where id = v_client) end;
  end if;
  if char_length(coalesce(v_addr, '')) > 300 then raise exception 'invalid: the address is too long'; end if;

  return jsonb_build_object('shift_id', v_shift, 'client_id', v_client, 'start_time', v_start, 'end_time', v_end,
    'shift_type_id', v_type, 'support_family', v_family, 'address', v_addr,
    'item_number', case when v_shift is not null and v_family is not distinct from s.support_family then s.item_number end);
end $$;

-- The "hours left" hint under the client in the app, and the service the request will use.
create or replace function public.staff_request_preview(p jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  cg uuid := public.current_caregiver_id(); o public.organisation%rowtype; r jsonb; f jsonb;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into o from public.organisation limit 1;
  r := public.resolve_request(p, cg);
  if o.funding_check <> 'off' then
    f := public.funding_position((r->>'client_id')::uuid, r->>'support_family', r->>'item_number',
                                 (r->>'start_time')::timestamptz, (r->>'end_time')::timestamptz, (r->>'shift_id')::uuid);
  end if;
  return jsonb_build_object(
    'mode', o.funding_check,
    'support_family', r->>'support_family',
    'service', (select label from public.support_families where family_key = r->>'support_family'),
    'hours', round(extract(epoch from ((r->>'end_time')::timestamptz - (r->>'start_time')::timestamptz)) / 3600.0, 2),
    'checked', coalesce((f->>'checked')::boolean, false),
    'over', coalesce((f->>'over')::boolean, false),
    'hours_left', f->'hours_left',
    'clash', public.worker_clash(cg, (r->>'start_time')::timestamptz, (r->>'end_time')::timestamptz, (r->>'shift_id')::uuid) is not null);
end $$;

create or replace function public.notify_office(p_title text, p_message text, p_data jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, title, message, type, data)
  select p.id, p_title, p_message, 'shift_request', p_data
    from public.profiles p where p.role in ('admin', 'manager', 'office') and coalesce(p.active, true)
$$;

create or replace function public.notify_worker(p_caregiver uuid, p_title text, p_message text, p_data jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, title, message, type, data)
  select c.user_id, p_title, p_message, 'shift_request', p_data
    from public.caregivers c where c.id = p_caregiver and c.user_id is not null
$$;

-- Turn a request into a shift (new) or into the shift's new details (change). Internal only.
create or replace function public.apply_shift_request(p_id uuid, p_by uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.shift_requests%rowtype; s public.shifts%rowtype; v_shift uuid;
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
      jsonb_build_object('request_id', r.id, 'caregiver_id', r.caregiver_id, 'auto', p_by is null));
  else
    select * into s from public.shifts where id = r.shift_id for update;
    if not found or s.deleted or s.status = 'Cancelled' then raise exception 'cancelled: this shift was cancelled'; end if;
    if s.approved_at is not null then raise exception 'approved: this shift is approved. Remove the approval to change it'; end if;
    if exists (select 1 from public.shift_workers where shift_id = s.id and clock_in_time is not null) then
      raise exception 'started: this shift has already started';
    end if;
    update public.shifts set start_time = r.start_time, end_time = r.end_time, shift_type_id = r.shift_type_id,
           support_family = r.support_family, address = r.address,
           item_number = case when r.support_family is distinct from s.support_family then null else s.item_number end
     where id = s.id;
    v_shift := s.id;
    perform public.log_activity(v_shift, 'shift_change_approved', r.note, jsonb_build_object(
      'request_id', r.id, 'caregiver_id', r.caregiver_id, 'auto', p_by is null,
      'from_start', s.start_time, 'from_end', s.end_time, 'to_start', r.start_time, 'to_end', r.end_time));
  end if;
  perform set_config('carehub.applying_request', '', true);
  update public.shift_requests set status = 'approved', shift_id = v_shift, decided_by = p_by, decided_at = now(), updated_at = now()
   where id = p_id;
  return v_shift;
end $$;

-- A worker asks for a new shift, or a change to one of their shifts.
-- p: shift_id (a change) or client_id (a new shift), request_id (to update a pending new-shift
-- request), date, start, end ("HH:MM"), shift_type_id, support_family, address, note.
create or replace function public.request_shift(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  cg uuid := public.current_caregiver_id(); o public.organisation%rowtype; s public.shifts%rowtype;
  r jsonb; f jsonb; v_kind text; v_id uuid; v_note text; v_status text; v_shift uuid; v_existing public.shift_requests%rowtype;
  v_before jsonb; v_name text; v_client_name text; v_over boolean; v_warning text; v_when text;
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
    if not found or s.deleted or not exists (select 1 from public.shift_workers where shift_id = v_shift and caregiver_id = cg) then
      raise exception 'not_assigned: you are not assigned to this shift';
    end if;
    if s.status = 'Cancelled' then raise exception 'cancelled: this shift was cancelled'; end if;
    if s.approved_at is not null then raise exception 'approved: this shift is already approved. Contact the office to change it.'; end if;
    if exists (select 1 from public.shift_workers where shift_id = v_shift and clock_in_time is not null) then
      raise exception 'started: this shift has started. Ask the office to correct the times.';
    end if;
    if (select count(*) from public.shift_clients where shift_id = v_shift) > 1 then
      raise exception 'group_shift: shifts with more than one client are changed by the office';
    end if;
    if (select count(*) from public.shift_workers where shift_id = v_shift) > 1 then
      raise exception 'shared_shift: other staff are on this shift too, so ask the office to change it';
    end if;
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
  if (r->>'start_time')::timestamptz < now() - interval '5 minutes' then
    raise exception 'in_past: choose a time that has not started yet';
  end if;
  if v_kind = 'edit' and (r->>'start_time')::timestamptz = s.start_time and (r->>'end_time')::timestamptz = s.end_time
     and (r->>'shift_type_id')::uuid is not distinct from s.shift_type_id
     and (r->>'support_family') is not distinct from s.support_family
     and (r->>'address') is not distinct from s.address then
    raise exception 'no_change: change something before sending the request';
  end if;
  if public.worker_clash(cg, (r->>'start_time')::timestamptz, (r->>'end_time')::timestamptz, v_shift) is not null then
    raise exception 'worker_clash: you already have a shift at that time';
  end if;

  f := public.funding_position((r->>'client_id')::uuid, r->>'support_family', r->>'item_number',
                               (r->>'start_time')::timestamptz, (r->>'end_time')::timestamptz, v_shift);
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
    v_before := jsonb_build_object('start_time', s.start_time, 'end_time', s.end_time, 'shift_type_id', s.shift_type_id,
                                   'support_family', s.support_family, 'address', s.address);
  end if;

  if v_existing.id is not null then
    update public.shift_requests set start_time = (r->>'start_time')::timestamptz, end_time = (r->>'end_time')::timestamptz,
           shift_type_id = (r->>'shift_type_id')::uuid, support_family = r->>'support_family', address = r->>'address',
           note = v_note, funding = f, before = coalesce(v_before, before), updated_at = now()
     where id = v_existing.id returning id into v_id;
  else
    insert into public.shift_requests (kind, shift_id, caregiver_id, client_id, start_time, end_time, shift_type_id,
                                       support_family, address, note, before, funding, created_by)
    values (v_kind, v_shift, cg, (r->>'client_id')::uuid, (r->>'start_time')::timestamptz, (r->>'end_time')::timestamptz,
            (r->>'shift_type_id')::uuid, r->>'support_family', r->>'address', v_note, v_before, f, auth.uid())
    returning id into v_id;
  end if;

  if o.staff_request_mode = 'auto' then
    v_shift := public.apply_shift_request(v_id, null);
    v_status := 'approved';
  else
    v_status := 'pending';
    select name into v_name from public.caregivers where id = cg;
    v_when := to_char((r->>'start_time')::timestamptz at time zone public.org_tz(), 'Dy DD Mon HH24:MI');
    perform public.notify_office(
      case when v_existing.id is not null then 'Shift request updated' when v_kind = 'new' then 'New shift request' else 'Shift change request' end,
      coalesce(v_name, 'A support worker') || case when v_kind = 'new' then ' asked for a shift with ' else ' asked to change their shift with ' end ||
        coalesce(v_client_name, 'a client') || ' (' || v_when || ').' || case when v_over then ' It goes over the client''s funding.' else '' end,
      jsonb_build_object('request_id', v_id, 'shift_id', v_shift));
  end if;
  return jsonb_build_object('id', v_id, 'status', v_status, 'shift_id', v_shift, 'warning', v_warning);
end $$;

create or replace function public.withdraw_shift_request(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare cg uuid := public.current_caregiver_id(); r public.shift_requests%rowtype;
begin
  select * into r from public.shift_requests where id = p_id for update;
  if not found or cg is null or r.caregiver_id <> cg then raise exception 'not_found: that request no longer exists'; end if;
  if r.status <> 'pending' then raise exception 'not_pending: the office has already dealt with this request'; end if;
  update public.shift_requests set status = 'withdrawn', decided_at = now(), decided_by = auth.uid(), updated_at = now() where id = p_id;
  if r.shift_id is not null then perform public.log_activity(r.shift_id, 'shift_request_withdrawn', null, jsonb_build_object('request_id', p_id)); end if;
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
      case when r.kind = 'new' then 'Your shift with ' || coalesce(v_client, 'your client') || ' on ' || v_when || ' is on the schedule.'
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
      case when r.kind = 'new' then 'Your request for a shift with ' || coalesce(v_client, 'your client') || ' on ' || v_when || ' was declined.'
           else 'Your change to the shift with ' || coalesce(v_client, 'your client') || ' was declined. The shift stays as it was.' end ||
      coalesce(' Reason: ' || v_note, ''),
      jsonb_build_object('request_id', p_id, 'shift_id', r.shift_id));
  end if;
  return v_shift;
end $$;

-- ---------------------------------------------------------------------------
-- When the office changes, cancels or re-staffs a shift itself, an open change request for it is
-- closed and the worker is told.
-- ---------------------------------------------------------------------------
create or replace function public.trg_shift_requests_supersede()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record; v_cancel boolean;
begin
  if coalesce(current_setting('carehub.applying_request', true), '') = '1' then return null; end if;
  v_cancel := (new.deleted and not old.deleted) or (new.status = 'Cancelled' and old.status is distinct from 'Cancelled');
  if not (v_cancel or new.start_time is distinct from old.start_time or new.end_time is distinct from old.end_time
          or new.shift_type_id is distinct from old.shift_type_id or new.support_family is distinct from old.support_family
          or new.address is distinct from old.address) then
    return null;
  end if;
  for r in
    update public.shift_requests set status = 'cancelled', decided_at = now(), decided_by = auth.uid(), updated_at = now(),
           decision_note = case when v_cancel then 'The shift was cancelled.' else 'The office changed the shift.' end
     where shift_id = new.id and status = 'pending' and kind = 'edit'
    returning caregiver_id, id
  loop
    perform public.notify_worker(r.caregiver_id, 'Shift request closed',
      case when v_cancel then 'The shift you asked to change was cancelled.'
           else 'The office updated your shift on ' || to_char(new.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI') ||
                ', so your change request was closed. Check the new details.' end,
      jsonb_build_object('request_id', r.id, 'shift_id', new.id));
  end loop;
  return null;
end $$;
drop trigger if exists shifts_requests_supersede on public.shifts;
create trigger shifts_requests_supersede after update on public.shifts
  for each row execute function public.trg_shift_requests_supersede();

create or replace function public.trg_shift_workers_request_cleanup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.shifts where id = old.shift_id) then return null; end if;
  update public.shift_requests set status = 'cancelled', decided_at = now(), updated_at = now(),
         decision_note = 'You were taken off the shift.'
   where shift_id = old.shift_id and caregiver_id = old.caregiver_id and status = 'pending';
  return null;
end $$;
drop trigger if exists shift_workers_request_cleanup on public.shift_workers;
create trigger shift_workers_request_cleanup after delete on public.shift_workers
  for each row execute function public.trg_shift_workers_request_cleanup();

-- Assignment message: skipped when a worker's own request created the shift.
create or replace function public.trg_notify_assignment()
returns trigger language plpgsql security definer set search_path = public as $$
declare uid uuid; s public.shifts%rowtype;
begin
  if coalesce(current_setting('carehub.quiet_assign', true), '') = '1' then return null; end if;
  select user_id into uid from public.caregivers where id = new.caregiver_id;
  if uid is null then return null; end if;
  select * into s from public.shifts where id = new.shift_id;
  insert into public.notifications (user_id, title, message, type, data)
  values (uid, case when new.confirmation = 'pending' then 'Please confirm a shift' else 'New shift' end,
          'You have a shift on ' || to_char(s.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI') ||
          case when new.confirmation = 'pending' then '. Open the app to confirm or decline.' else '' end,
          'shift', jsonb_build_object('shift_id', new.shift_id, 'confirm', new.confirmation = 'pending'));
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Starting a shift: not while the worker's own change request is open, and (when the organisation
-- blocks over-budget shifts) not when it would go over any client's remaining funding.
-- ---------------------------------------------------------------------------
create or replace function public.start_shift(p_shift uuid, p_lat double precision default null,
                                              p_lng double precision default null, p_accuracy numeric default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  cg uuid := public.current_caregiver_id();
  s public.shifts%rowtype; w public.shift_workers%rowtype; o public.organisation%rowtype;
  tgt record; v_req boolean; dist double precision; v_start timestamptz; v_end timestamptz; c record; f jsonb;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into s from public.shifts where id = p_shift;
  select * into w from public.shift_workers where shift_id = p_shift and caregiver_id = cg for update;
  if not found or s.deleted then raise exception 'not_assigned: you are not assigned to this shift'; end if;
  if s.status = 'Cancelled' then raise exception 'cancelled: this shift was cancelled'; end if;
  if w.clock_in_time is not null then raise exception 'already_started: you have already started this shift'; end if;
  if exists (select 1 from public.shift_requests where shift_id = p_shift and caregiver_id = cg and status = 'pending') then
    raise exception 'request_pending: you asked to change this shift. Wait for the office, or withdraw the request, before starting.';
  end if;
  select * into o from public.organisation limit 1;
  v_start := coalesce(w.planned_start, s.start_time);
  v_end := coalesce(w.planned_end, s.end_time);

  if now() < v_start - make_interval(mins => o.clock_in_early_minutes) then
    raise exception 'too_early: you can start this shift from % (% minutes before it begins)',
      to_char((v_start - make_interval(mins => o.clock_in_early_minutes)) at time zone o.timezone, 'HH24:MI'),
      o.clock_in_early_minutes;
  end if;
  if now() > v_end then
    raise exception 'too_late: this shift has already ended. Ask the office to record your time.';
  end if;

  if o.funding_check = 'block' then
    for c in select cl.id, cl.first_name from public.shift_clients sc join public.clients cl on cl.id = sc.client_id
              where sc.shift_id = p_shift loop
      f := public.funding_position(c.id, s.support_family, s.item_number, s.start_time, s.end_time, s.id);
      if coalesce((f->>'over')::boolean, false) then
        raise exception 'funding_exceeded: this shift would go over %''s remaining funding. Contact the office before starting.', c.first_name;
      end if;
    end loop;
  end if;

  v_req := coalesce(s.geofence_required, o.default_geofence_required);
  select * into tgt from public.shift_geofence_target(p_shift);
  if tgt.lat is not null and p_lat is not null and p_lng is not null then
    dist := public.haversine_m(p_lat, p_lng, tgt.lat, tgt.lng);
  end if;
  if v_req then
    if tgt.lat is null then
      raise exception 'no_client_location: the participant has no address coordinates saved. Ask the office to fix this or turn off location checks for this shift.';
    end if;
    if p_lat is null or p_lng is null then
      raise exception 'location_required: turn on location services so we can confirm you are at %', tgt.label;
    end if;
    if dist > tgt.radius_m then
      raise exception 'outside_geofence: you are % m from % (must be within % m)',
        round(dist), tgt.label, tgt.radius_m;
    end if;
  end if;

  -- turning up is a confirmation
  update public.shift_workers set clock_in_time = now(), clock_in_lat = p_lat, clock_in_lng = p_lng,
         clock_in_distance_m = round(dist)::int,
         confirmation = case when confirmation = 'pending' then 'confirmed' else confirmation end,
         responded_at = case when confirmation = 'pending' then now() else responded_at end
   where shift_id = p_shift and caregiver_id = cg;
  if p_lat is not null then
    insert into public.locations (caregiver_id, lat, lng, accuracy) values (cg, p_lat, p_lng, p_accuracy);
  end if;
  update public.caregivers set current_shift_id = p_shift, availability = 'On Shift',
         evv_compliance = case when v_req and dist is not null then 'On Location' else evv_compliance end
   where id = cg;
  return jsonb_build_object('clock_in_time', now(), 'distance_m', round(dist), 'geofence_checked', v_req);
end $$;

-- Office view of a shift's funding position (dollar amounts included).
create or replace function public.shift_funding(p_shift uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s public.shifts%rowtype;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift;
  if not found then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(public.funding_position(sc.client_id, s.support_family, s.item_number, s.start_time, s.end_time, s.id)
                                    || jsonb_build_object('client_id', sc.client_id))
                     from public.shift_clients sc where sc.shift_id = p_shift), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- Grants and realtime
-- ---------------------------------------------------------------------------
revoke all on function public.worker_clients(uuid) from public, anon, authenticated;
revoke all on function public.request_service(uuid, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.funding_position(uuid, text, text, timestamptz, timestamptz, uuid) from public, anon, authenticated;
revoke all on function public.resolve_request(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.apply_shift_request(uuid, uuid) from public, anon, authenticated;
revoke all on function public.notify_office(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.notify_worker(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.staff_shift_options() from public, anon;
revoke all on function public.staff_request_preview(jsonb) from public, anon;
revoke all on function public.request_shift(jsonb) from public, anon;
revoke all on function public.withdraw_shift_request(uuid) from public, anon;
revoke all on function public.decide_shift_request(uuid, boolean, text) from public, anon;
revoke all on function public.shift_funding(uuid) from public, anon;
grant execute on function public.staff_shift_options() to authenticated;
grant execute on function public.staff_request_preview(jsonb) to authenticated;
grant execute on function public.request_shift(jsonb) to authenticated;
grant execute on function public.withdraw_shift_request(uuid) to authenticated;
grant execute on function public.decide_shift_request(uuid, boolean, text) to authenticated;
grant execute on function public.shift_funding(uuid) to authenticated;
grant select on public.shift_requests to authenticated;
grant select, insert, update, delete on public.client_services to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  begin alter publication supabase_realtime add table public.shift_requests; exception when duplicate_object then null; end;
end $$;
