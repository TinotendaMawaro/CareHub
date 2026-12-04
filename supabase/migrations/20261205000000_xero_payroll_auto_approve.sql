-- Xero payroll (AU), contact links, account codes per support category, and auto-approval.
--
-- 1. Staff link to Xero employees and clients to Xero contacts (matched by email, then exact name;
--    linking never overwrites anything on either side).
-- 2. One settings row: payroll on/off, which Xero earnings rate each kind of hours goes to, and
--    which Xero leave type each CareHub leave type goes to.
-- 3. timesheet_pay_units(): a timesheet as units per day per pay category, built from the same
--    rules as pay (time bands, overtime, sleepovers and approved awake time, travel).
-- 4. A sync log, and what has been sent for each timesheet and each leave.
-- 5. Account code per support category (falls back to the organisation default).
-- 6. Auto-approval: completed shifts whose clock-in and clock-out are within N minutes of the
--    roster are approved at the rostered hours, by the shift clock that already runs every 5 minutes.

-- ------------------------------------------------------------------------------------------------
-- Links and account codes
-- ------------------------------------------------------------------------------------------------
alter table public.caregivers add column if not exists xero_employee_id text;
create unique index if not exists caregivers_xero_employee_idx on public.caregivers (xero_employee_id) where xero_employee_id is not null;
alter table public.clients add column if not exists xero_contact_id text;
create unique index if not exists clients_xero_contact_idx on public.clients (xero_contact_id) where xero_contact_id is not null;

alter table public.support_families add column if not exists xero_account_code text;
alter table public.support_families drop constraint if exists support_families_xero_account_check;
alter table public.support_families add constraint support_families_xero_account_check
  check (xero_account_code is null or xero_account_code ~ '^[A-Za-z0-9._-]{1,10}$');

alter table public.xero_connection add column if not exists scopes text;

-- ------------------------------------------------------------------------------------------------
-- Settings
-- ------------------------------------------------------------------------------------------------
create table if not exists public.xero_settings (
  id              boolean primary key default true check (id),
  payroll_enabled boolean not null default false,
  leave_sync      boolean not null default false,
  earnings_map    jsonb not null default '{}'::jsonb check (jsonb_typeof(earnings_map) = 'object'),
  leave_map       jsonb not null default '{}'::jsonb check (jsonb_typeof(leave_map) = 'object'),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references auth.users on delete set null
);
insert into public.xero_settings (id) values (true) on conflict do nothing;
alter table public.xero_settings enable row level security;
drop policy if exists xero_settings_read on public.xero_settings;
create policy xero_settings_read on public.xero_settings for select to authenticated using (public.is_office());
revoke insert, update, delete on public.xero_settings from anon, authenticated;

-- The kinds of hours a timesheet is broken into. Keep in step with timesheet_pay_units().
create or replace function public.xero_pay_categories()
returns text[] language sql immutable as $$
  select array['weekday_day', 'weekday_evening', 'weekday_night', 'saturday', 'sunday', 'public_holiday',
               'overtime', 'sleepover', 'travel_time', 'km']
$$;

create or replace function public.save_xero_settings(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare k text;
begin
  if not public.is_admin() then raise exception 'forbidden: only administrators can change the Xero settings' using errcode = '42501'; end if;
  if p ? 'earnings_map' then
    for k in select jsonb_object_keys(p->'earnings_map') loop
      if not k = any (public.xero_pay_categories()) then raise exception 'invalid: unknown pay category %', k; end if;
    end loop;
  end if;
  if p ? 'leave_map' then
    for k in select jsonb_object_keys(p->'leave_map') loop
      if k not in ('Annual leave', 'Personal/carer''s leave', 'Sick leave', 'Unpaid leave', 'Other') then
        raise exception 'invalid: unknown leave type %', k;
      end if;
    end loop;
  end if;
  update public.xero_settings set
    payroll_enabled = coalesce((p->>'payroll_enabled')::boolean, payroll_enabled),
    leave_sync      = coalesce((p->>'leave_sync')::boolean, leave_sync),
    earnings_map    = coalesce(jsonb_strip_nulls(p->'earnings_map'), earnings_map),
    leave_map       = coalesce(jsonb_strip_nulls(p->'leave_map'), leave_map),
    updated_at = now(), updated_by = auth.uid()
   where id;
  if (select leave_sync and leave_map = '{}'::jsonb from public.xero_settings) then
    raise exception 'invalid: map at least one leave type before turning on leave sync';
  end if;
end $$;

-- ------------------------------------------------------------------------------------------------
-- Sync records
-- ------------------------------------------------------------------------------------------------
create table if not exists public.xero_sync_log (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('invoice', 'timesheet', 'leave', 'employee', 'contact', 'connection')),
  ref_id     uuid,
  action     text not null check (action in ('created', 'updated', 'linked', 'unlinked', 'imported', 'skipped', 'error')),
  label      text,
  message    text,
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists xero_sync_log_recent on public.xero_sync_log (created_at desc);
alter table public.xero_sync_log enable row level security;
drop policy if exists xero_sync_log_read on public.xero_sync_log;
create policy xero_sync_log_read on public.xero_sync_log for select to authenticated using (public.is_office());
revoke insert, update, delete on public.xero_sync_log from anon, authenticated;

create table if not exists public.xero_timesheet_exports (
  timesheet_id      uuid primary key references public.timesheets on delete cascade,
  xero_timesheet_id text not null,
  units             jsonb not null default '{}'::jsonb,
  sent_at           timestamptz not null default now()
);
create table if not exists public.xero_leave_sync (
  leave_id      uuid primary key references public.time_off_requests on delete cascade,
  xero_leave_id text,
  synced_start  date,
  synced_end    date,
  synced_type   text,
  status        text not null check (status in ('synced', 'error')),
  message       text,
  synced_at     timestamptz not null default now()
);
alter table public.xero_timesheet_exports enable row level security;
alter table public.xero_leave_sync enable row level security;
drop policy if exists xero_timesheet_exports_read on public.xero_timesheet_exports;
create policy xero_timesheet_exports_read on public.xero_timesheet_exports for select to authenticated using (public.is_office());
drop policy if exists xero_leave_sync_read on public.xero_leave_sync;
create policy xero_leave_sync_read on public.xero_leave_sync for select to authenticated using (public.is_office());
revoke insert, update, delete on public.xero_timesheet_exports, public.xero_leave_sync from anon, authenticated;

-- Link or unlink a staff member or client. The id must not already be linked to someone else.
create or replace function public.xero_link(p_kind text, p_id uuid, p_xero_id text)
returns void language plpgsql security definer set search_path = public as $$
declare clash text; nm text;
begin
  if not public.is_admin() then raise exception 'forbidden: only administrators can link Xero records' using errcode = '42501'; end if;
  p_xero_id := nullif(trim(p_xero_id), '');
  if p_xero_id is not null and p_xero_id !~ '^[0-9a-fA-F-]{36}$' then raise exception 'invalid: that is not a Xero id'; end if;
  if p_kind = 'employee' then
    select name into clash from public.caregivers where xero_employee_id = p_xero_id and id <> p_id;
    if clash is not null then raise exception 'invalid: that Xero employee is already linked to %', clash; end if;
    update public.caregivers set xero_employee_id = p_xero_id where id = p_id returning name into nm;
  elsif p_kind = 'contact' then
    select first_name || ' ' || last_name into clash from public.clients where xero_contact_id = p_xero_id and id <> p_id;
    if clash is not null then raise exception 'invalid: that Xero contact is already linked to %', clash; end if;
    update public.clients set xero_contact_id = p_xero_id where id = p_id returning first_name || ' ' || last_name into nm;
  else
    raise exception 'invalid: unknown link kind';
  end if;
  if nm is null then raise exception 'not_found: that record no longer exists'; end if;
  insert into public.xero_sync_log (kind, ref_id, action, label, created_by)
  values (p_kind, p_id, case when p_xero_id is null then 'unlinked' else 'linked' end, nm, auth.uid());
end $$;

-- Server only: write a log line, and record a timesheet or leave that was sent.
create or replace function public.xero_log(p_kind text, p_ref uuid, p_action text, p_label text, p_message text default null)
returns void language sql security definer set search_path = public as $$
  insert into public.xero_sync_log (kind, ref_id, action, label, message) values (p_kind, p_ref, p_action, p_label, left(p_message, 1000));
$$;

create or replace function public.xero_record_timesheet(p_timesheet uuid, p_xero_id text, p_units jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.xero_timesheet_exports (timesheet_id, xero_timesheet_id, units, sent_at) values (p_timesheet, p_xero_id, p_units, now())
  on conflict (timesheet_id) do update set xero_timesheet_id = excluded.xero_timesheet_id, units = excluded.units, sent_at = now();
  update public.timesheets set status = 'exported', exported_at = now(), updated_at = now()
   where id = p_timesheet and status = 'approved';
end $$;

create or replace function public.xero_record_leave(p_leave uuid, p_xero_id text, p_status text, p_message text,
                                                    p_start date, p_end date, p_type text)
returns void language sql security definer set search_path = public as $$
  insert into public.xero_leave_sync (leave_id, xero_leave_id, status, message, synced_start, synced_end, synced_type, synced_at)
  values (p_leave, p_xero_id, p_status, left(p_message, 500), p_start, p_end, p_type, now())
  on conflict (leave_id) do update set
    xero_leave_id = coalesce(excluded.xero_leave_id, xero_leave_sync.xero_leave_id), status = excluded.status, message = excluded.message,
    synced_start = case when excluded.status = 'synced' then excluded.synced_start else xero_leave_sync.synced_start end,
    synced_end   = case when excluded.status = 'synced' then excluded.synced_end else xero_leave_sync.synced_end end,
    synced_type  = case when excluded.status = 'synced' then excluded.synced_type else xero_leave_sync.synced_type end,
    synced_at = now();
$$;

-- ------------------------------------------------------------------------------------------------
-- A timesheet as units per day per pay category
-- ------------------------------------------------------------------------------------------------
create or replace function public.timesheet_pay_units(p_timesheet uuid)
returns table (work_date date, category text, units numeric)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  ts public.timesheets%rowtype; pp public.pay_periods%rowtype; tz text := public.org_tz();
  r record; seg record; st text; v_start timestamptz; v_end timestamptz; raw numeric; scale numeric; h numeric;
begin
  -- the office, or the server (no signed-in user)
  if auth.uid() is not null and not public.is_office() then
    raise exception 'forbidden: office staff only' using errcode = '42501';
  end if;
  select * into ts from public.timesheets where id = p_timesheet;
  if not found then raise exception 'not_found: timesheet does not exist'; end if;
  select * into pp from public.pay_periods where id = ts.pay_period_id;

  create temp table if not exists _units (d date, c text, u numeric) on commit drop;
  delete from _units;

  for r in
    select s.*, sw.clock_in_time, sw.clock_out_time, sw.planned_start, sw.planned_end, sw.approved_hours, sw.overtime as w_overtime
      from public.shift_workers sw join public.shifts s on s.id = sw.shift_id
     where sw.caregiver_id = ts.caregiver_id and not s.deleted and s.approved_at is not null
       and s.date between pp.period_start and pp.period_end
       and (s.status <> 'Cancelled' or s.cancel_pay)
  loop
    st := coalesce((select cl.state from public.clients cl where cl.id = r.client_id), (select o.state from public.organisation o limit 1));
    if r.is_sleepover then
      insert into _units values ((r.start_time at time zone tz)::date, 'sleepover', 1);
      for seg in
        select b.* from public.shift_awake aw, lateral public.band_segments(aw.started_at, aw.ended_at, st) b
         where aw.shift_id = r.id and aw.caregiver_id = ts.caregiver_id and aw.status = 'approved'
      loop
        insert into _units values ((seg.seg_start at time zone tz)::date, seg.band, extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0);
      end loop;
    else
      v_start := case when r.status = 'Cancelled' then coalesce(r.planned_start, r.start_time) else coalesce(r.clock_in_time, r.planned_start, r.start_time) end;
      v_end   := case when r.status = 'Cancelled' then coalesce(r.planned_end, r.end_time) else coalesce(r.clock_out_time, r.planned_end, r.end_time) end;
      raw := extract(epoch from (v_end - v_start)) / 3600.0;
      -- approved hours can differ from the clock span (breaks, corrections): spread the difference evenly
      scale := case when raw > 0 and r.approved_hours is not null then r.approved_hours / raw else 1 end;
      for seg in select * from public.band_segments(v_start, v_end, st) loop
        h := extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0 * scale;
        insert into _units values ((seg.seg_start at time zone tz)::date, case when coalesce(r.w_overtime, false) then 'overtime' else seg.band end, h);
      end loop;
    end if;
  end loop;

  -- travel time added on the timesheet, and own-car kilometres paid back
  insert into _units
  select coalesce((s.start_time at time zone tz)::date, pp.period_start), 'travel_time', ta.hours
    from public.timesheet_adjustments ta left join public.shifts s on s.id = ta.shift_id
   where ta.timesheet_id = p_timesheet and ta.kind = 'travel_time' and ta.hours <> 0;
  insert into _units
  select s.date, 'km', m.distance
    from public.mileage m join public.shifts s on s.id = m.shift_id
   where m.caregiver_id = ts.caregiver_id and not s.deleted and s.approved_at is not null and m.reimburse_amount > 0
     and s.date between pp.period_start and pp.period_end;

  return query
  select d, c, round(sum(u), 2) from _units
   where c = any (public.xero_pay_categories()) and d between pp.period_start and pp.period_end
   group by d, c having round(sum(u), 2) <> 0 order by d, c;
end $$;

-- ------------------------------------------------------------------------------------------------
-- Invoices: per-category account code and the linked Xero contact
-- ------------------------------------------------------------------------------------------------
create or replace view public.xero_invoice_export with (security_invoker = true) as
select i.id as invoice_id,
       trim(c.first_name || ' ' || c.last_name)                       as contact_name,
       c.email                                                       as email_address,
       i.number                                                      as invoice_number,
       coalesce(i.reference, c.ndis_number)                          as reference,
       i.issue_date                                                  as invoice_date,
       i.due_date                                                    as due_date,
       l.item_number                                                 as inventory_item_code,
       l.description                                                 as description,
       l.quantity                                                    as quantity,
       l.unit_price                                                  as unit_amount,
       coalesce(sf.xero_account_code, (select xero_account_code from public.organisation)) as account_code,
       (select xero_tax_type from public.organisation)               as tax_type,
       (select currency from public.organisation)                    as currency,
       c.xero_contact_id                                             as xero_contact_id
from public.invoices i
join public.clients c on c.id = i.client_id
join public.invoice_lines l on l.invoice_id = i.id
left join public.support_items si on si.item_number = l.item_number
left join public.support_families sf on sf.family_key = si.family_key
where i.status in ('approved','sent','paid')
order by i.number, l.description;

-- ------------------------------------------------------------------------------------------------
-- Auto-approval
-- ------------------------------------------------------------------------------------------------
alter table public.settings_payroll add column if not exists auto_approve_minutes int not null default 0;
alter table public.settings_payroll drop constraint if exists settings_payroll_auto_approve_check;
alter table public.settings_payroll add constraint settings_payroll_auto_approve_check check (auto_approve_minutes between 0 and 60);

create or replace function public.run_auto_approve()
returns int language plpgsql security definer set search_path = public as $$
declare thr int; s record; w record; n int := 0; hrs numeric;
begin
  select auto_approve_minutes into thr from public.settings_payroll limit 1;
  if coalesce(thr, 0) = 0 then return 0; end if;
  for s in
    select sh.* from public.shifts sh
     where sh.approved_at is null and not sh.deleted and sh.status = 'Completed'
       and sh.end_time < now() - interval '10 minutes' and sh.end_time > now() - interval '14 days'
       and coalesce(sh.approval_status, '') <> 'rejected'
       and exists (select 1 from public.shift_workers x where x.shift_id = sh.id)
       -- everyone clocked in and out within the threshold of their rostered times
       and not exists (
         select 1 from public.shift_workers x
          where x.shift_id = sh.id
            and (x.clock_in_time is null or x.clock_out_time is null
                 or abs(extract(epoch from (x.clock_in_time - coalesce(x.planned_start, sh.start_time)))) > thr * 60
                 or abs(extract(epoch from (x.clock_out_time - coalesce(x.planned_end, sh.end_time)))) > thr * 60))
       -- nothing waiting on the office: a staff change request, or awake time to review
       and not exists (select 1 from public.shift_requests q where q.shift_id = sh.id and q.status = 'pending')
       and not exists (select 1 from public.shift_awake a where a.shift_id = sh.id and a.status = 'pending')
     order by sh.end_time
     limit 500
     for update skip locked
  loop
    for w in select * from public.shift_workers where shift_id = s.id loop
      -- paid at the rostered hours, less a planned unpaid break
      hrs := round(extract(epoch from (coalesce(w.planned_end, s.end_time) - coalesce(w.planned_start, s.start_time))) / 3600.0
                   - case when coalesce(s.break_paid, false) then 0 else coalesce(s.planned_break_minutes, 0) / 60.0 end, 2);
      update public.shift_workers set approved_hours = hrs, pay_amount = public.compute_worker_pay(s.id, w.caregiver_id, hrs), approved_at = now()
       where shift_id = s.id and caregiver_id = w.caregiver_id;
    end loop;
    update public.shifts set approved_at = now(), approved_by = null, approval_status = 'approved', reject_reason = null where id = s.id;
    perform public.log_activity(s.id, 'auto_approved', format('Clocked within %s minutes of the roster', thr), jsonb_build_object('minutes', thr));
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.run_shift_clock()
returns jsonb language plpgsql security definer set search_path = public as $$
declare a int; b int; c int; d int;
begin
  c := public.run_office_clock();
  a := public.advance_shift_chains();
  b := public.sync_shift_statuses();
  d := public.run_auto_approve();
  return jsonb_build_object('changeovers', a, 'statuses', b, 'office', c, 'approved', d);
end $$;

-- ------------------------------------------------------------------------------------------------
-- Grants
-- ------------------------------------------------------------------------------------------------
revoke all on function public.save_xero_settings(jsonb) from public, anon;
revoke all on function public.xero_link(text, uuid, text) from public, anon;
revoke all on function public.timesheet_pay_units(uuid) from public, anon;
revoke all on function public.xero_log(text, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.xero_record_timesheet(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.xero_record_leave(uuid, text, text, text, date, date, text) from public, anon, authenticated;
revoke all on function public.run_auto_approve() from public, anon, authenticated;
grant execute on function public.save_xero_settings(jsonb) to authenticated;
grant execute on function public.xero_link(text, uuid, text) to authenticated;
grant execute on function public.timesheet_pay_units(uuid) to authenticated, service_role;
grant execute on function public.xero_pay_categories() to authenticated, service_role;
grant execute on function public.xero_log(text, uuid, text, text, text) to service_role;
grant execute on function public.xero_record_timesheet(uuid, text, jsonb) to service_role;
grant execute on function public.xero_record_leave(uuid, text, text, text, date, date, text) to service_role;
grant execute on function public.run_auto_approve() to service_role;
grant execute on function public.run_shift_clock() to authenticated, service_role;
