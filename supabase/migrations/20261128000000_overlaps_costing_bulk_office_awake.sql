-- Round 16: intentional double bookings, live shift costing with margin, bulk shift edits, office
-- shifts, awake time on sleepovers, and staff rotations on repeating shifts.
-- Run after 20261127000000_templates_audit_sleepover_clock.sql.
--
--   Overlaps     "Allow staff to be scheduled for overlapping shifts" lets the office double-book on
--                purpose. Overlaps are never hidden: shift_overlaps() lists every one, and the roster,
--                shift details, timesheets and reports mark them. Office shifts never overlap
--                published client work, whatever the setting.
--   Costing      roster_costing() works out cost (pay by time band, overtime estimate, super, bonus,
--                travel reimbursed) against revenue (priced lines and charges) for each shift, live,
--                so nothing needs "recalculating". Who sees dollars is set per role: full figures,
--                profit indicator only, or nothing.
--   Bulk edit    bulk_edit_shifts() previews a change across many shifts (what changes, conflicts,
--                what can't change and why) and applies it with the same rules as a single edit.
--   Office       Shifts with no client: internal work such as training or admin. Never billed;
--                clocked in and out automatically at their rostered times.
--   Awake time   Staff log the time they were woken on a sleepover; the office approves it, it is
--                paid at the hourly rate for when it happened and, if chosen, billed as a charge.
--   Rotation     A repeating shift can rotate staff week by week (A, B, A, B or A, B, C, unassigned).

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
alter table public.organisation
  add column if not exists allow_staff_overlap boolean not null default false,
  add column if not exists office_shifts boolean not null default true,
  add column if not exists low_margin_pct numeric(5,2) not null default 15,
  add column if not exists loss_margin_pct numeric(5,2) not null default 0,
  add column if not exists costing_access jsonb not null default '{"manager":"full","office":"indicator"}'::jsonb;
alter table public.organisation drop constraint if exists organisation_margins_check;
alter table public.organisation add constraint organisation_margins_check
  check (low_margin_pct between -100 and 100 and loss_margin_pct between -100 and 100 and loss_margin_pct <= low_margin_pct);
alter table public.organisation drop constraint if exists organisation_costing_access_check;
alter table public.organisation add constraint organisation_costing_access_check
  check (jsonb_typeof(costing_access) = 'object'
     and coalesce(costing_access->>'manager', 'none') in ('full', 'indicator', 'none')
     and coalesce(costing_access->>'office', 'none') in ('full', 'indicator', 'none'));

alter table public.settings_payroll
  add column if not exists super_percent numeric(5,2) not null default 12,
  add column if not exists daily_ot_hours numeric(5,2) not null default 10,
  add column if not exists weekly_ot_hours numeric(5,2) not null default 38,
  add column if not exists ot_first_hours numeric(5,2) not null default 2,
  add column if not exists estimate_overtime boolean not null default true;
alter table public.settings_payroll drop constraint if exists settings_payroll_costing_check;
alter table public.settings_payroll add constraint settings_payroll_costing_check
  check (super_percent between 0 and 30 and daily_ot_hours between 1 and 24 and weekly_ot_hours between 1 and 168
     and ot_first_hours between 0 and 24);

-- ---------------------------------------------------------------------------
-- Office shifts: a shift with no client
-- ---------------------------------------------------------------------------
alter table public.shifts add column if not exists kind text not null default 'client';
alter table public.shifts drop constraint if exists shifts_kind_check;
alter table public.shifts add constraint shifts_kind_check check (kind in ('client', 'office'));
alter table public.shifts alter column client_id drop not null;
alter table public.shifts drop constraint if exists shifts_kind_client;
alter table public.shifts add constraint shifts_kind_client
  check ((kind = 'office') = (client_id is null) and (kind = 'client' or (billing = 'standard' and not is_sleepover)));
create index if not exists shifts_office_idx on public.shifts (start_time) where kind = 'office' and not deleted;

-- The primary client row is only kept for client shifts.
create or replace function public.trg_shift_sync_primary()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.client_id is not null then
    insert into public.shift_clients (shift_id, client_id) values (new.id, new.client_id)
      on conflict do nothing;
  end if;
  if tg_op = 'UPDATE' and old.client_id is not null and old.client_id is distinct from new.client_id then
    delete from public.shift_clients where shift_id = new.id and client_id = old.client_id;
  end if;

  if new.caregiver_id is not null then
    insert into public.shift_workers (shift_id, caregiver_id, role) values (new.id, new.caregiver_id, 'primary')
      on conflict do nothing;
  end if;
  if tg_op = 'UPDATE' and old.caregiver_id is not null and old.caregiver_id is distinct from new.caregiver_id then
    delete from public.shift_workers
     where shift_id = new.id and caregiver_id = old.caregiver_id and clock_in_time is null;
  end if;
  return null;
end $$;

-- A shift is client work or office work for life.
create or replace function public.trg_shift_kind_guard()
returns trigger language plpgsql as $$
begin
  if new.kind is distinct from old.kind then
    raise exception 'office_shift: a shift can''t switch between client work and office work. Delete it and make a new one.';
  end if;
  return new;
end $$;
drop trigger if exists shifts_kind_guard on public.shifts;
create trigger shifts_kind_guard before update of kind on public.shifts
  for each row execute function public.trg_shift_kind_guard();

create or replace function public.trg_shift_clients_office_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.shifts where id = new.shift_id and kind = 'office') then
    raise exception 'office_shift: office shifts have no client';
  end if;
  return new;
end $$;
drop trigger if exists shift_clients_office_guard on public.shift_clients;
create trigger shift_clients_office_guard before insert on public.shift_clients
  for each row execute function public.trg_shift_clients_office_guard();

-- ---------------------------------------------------------------------------
-- Overlaps
-- ---------------------------------------------------------------------------
-- Any overlap for this person, whatever the setting (suggestions and conflict checks use this).
create or replace function public.worker_overlap(p_caregiver uuid, p_start timestamptz, p_end timestamptz, p_ignore uuid default null)
returns timestamptz language sql stable security definer set search_path = public as $$
  select s.start_time from public.shift_workers sw join public.shifts s on s.id = sw.shift_id
  where sw.caregiver_id = p_caregiver and not s.deleted and s.status <> 'Cancelled'
    and not s.allow_overlap
    and s.start_time < p_end and s.end_time > p_start
    and (p_ignore is null or s.id <> p_ignore)
  order by s.start_time limit 1
$$;

-- The blocking check used when rostering. With overlapping shifts allowed for the account, or for
-- this transaction (a confirmed bulk edit), it never blocks. Office shifts are guarded separately.
create or replace function public.worker_clash(p_caregiver uuid, p_start timestamptz, p_end timestamptz, p_ignore uuid default null)
returns timestamptz language sql stable security definer set search_path = public as $$
  select case
    when coalesce((select o.allow_staff_overlap from public.organisation o limit 1), false)
      or coalesce(current_setting('carehub.allow_overlap', true), '') = 'on' then null
    else public.worker_overlap(p_caregiver, p_start, p_end, p_ignore) end
$$;

-- The first shift that clashes with an office shift for this person (office vs published client work).
create or replace function public.office_overlap(p_caregiver uuid, p_shift uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select o.id
    from public.shifts me
    join public.shift_workers sw on sw.caregiver_id = p_caregiver and sw.shift_id <> me.id
    join public.shifts o on o.id = sw.shift_id
   where me.id = p_shift and not me.deleted and me.status <> 'Cancelled'
     and not o.deleted and o.status <> 'Cancelled'
     and o.start_time < me.end_time and o.end_time > me.start_time
     and (me.kind = 'office') <> (o.kind = 'office')
     and case when me.kind = 'office' then o.published else me.published end
   order by o.start_time limit 1
$$;

create or replace function public.trg_office_overlap_workers()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_other uuid; nm text;
begin
  v_other := public.office_overlap(new.caregiver_id, new.shift_id);
  if v_other is not null then
    select name into nm from public.caregivers where id = new.caregiver_id;
    raise exception 'office_clash: % has client work at % that overlaps. Office shifts can''t overlap published client shifts.',
      coalesce(nm, 'This person'),
      (select to_char(start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI') from public.shifts where id = v_other);
  end if;
  return new;
end $$;
drop trigger if exists shift_workers_office_overlap on public.shift_workers;
create trigger shift_workers_office_overlap after insert on public.shift_workers
  for each row execute function public.trg_office_overlap_workers();

-- Moving or publishing a shift re-checks the office rule, and keeps an office shift's automatic
-- clock times in step with its new times (no hand-fixing the timesheet).
create or replace function public.trg_office_overlap_shifts()
returns trigger language plpgsql security definer set search_path = public as $$
declare w record; v_other uuid;
begin
  for w in select sw.caregiver_id, c.name from public.shift_workers sw join public.caregivers c on c.id = sw.caregiver_id
            where sw.shift_id = new.id loop
    v_other := public.office_overlap(w.caregiver_id, new.id);
    if v_other is not null then
      raise exception 'office_clash: % has % at that time. Office shifts can''t overlap published client shifts.',
        w.name, case when new.kind = 'office' then 'a client shift' else 'an office shift' end;
    end if;
  end loop;
  if new.kind = 'office' and (new.start_time, new.end_time) is distinct from (old.start_time, old.end_time) then
    update public.shift_workers set
        clock_in_time = case when auto_clock_in then coalesce(planned_start, new.start_time) else clock_in_time end,
        clock_out_time = case when auto_clock_out then
                           case when now() >= coalesce(planned_end, new.end_time) then coalesce(planned_end, new.end_time) end
                         else clock_out_time end,
        auto_clock_out = auto_clock_out and now() >= coalesce(planned_end, new.end_time)
     where shift_id = new.id and approved_at is null and (auto_clock_in or auto_clock_out);
  end if;
  return null;
end $$;
drop trigger if exists shifts_office_overlap on public.shifts;
create trigger shifts_office_overlap after update of start_time, end_time, published, status, deleted on public.shifts
  for each row execute function public.trg_office_overlap_shifts();

-- Every overlap in a date range (or for one shift): who, and the other shift.
create or replace function public.shift_overlaps(p_from date, p_to date, p_shift uuid default null)
returns table (shift_id uuid, caregiver_id uuid, other_id uuid, other_start timestamptz, other_end timestamptz,
               other_label text, other_office boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_office() then raise exception 'forbidden: office only' using errcode = '42501'; end if;
  return query
  select a.shift_id, a.caregiver_id, b.shift_id, sb.start_time, sb.end_time,
         case when sb.kind = 'office' then 'Office shift'
              else coalesce((select string_agg(trim(coalesce(cl.first_name, '') || ' ' || coalesce(cl.last_name, '')), ', ')
                               from public.shift_clients sc join public.clients cl on cl.id = sc.client_id
                              where sc.shift_id = sb.id), 'Client') end,
         sb.kind = 'office'
    from public.shift_workers a
    join public.shifts sa on sa.id = a.shift_id
    join public.shift_workers b on b.caregiver_id = a.caregiver_id and b.shift_id <> a.shift_id
    join public.shifts sb on sb.id = b.shift_id
   where not sa.deleted and not sb.deleted and sa.status <> 'Cancelled' and sb.status <> 'Cancelled'
     and sa.start_time < sb.end_time and sa.end_time > sb.start_time
     and case when p_shift is not null then a.shift_id = p_shift else sa.date between p_from and p_to end
   order by sa.start_time, sb.start_time;
end $$;

-- ---------------------------------------------------------------------------
-- Office shifts clock themselves in and out at their rostered times
-- ---------------------------------------------------------------------------
create or replace function public.run_office_clock()
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; r record;
begin
  for r in
    select sw.shift_id, sw.caregiver_id,
           coalesce(sw.planned_start, s.start_time) as ws, coalesce(sw.planned_end, s.end_time) as we
      from public.shift_workers sw join public.shifts s on s.id = sw.shift_id
     where s.kind = 'office' and not s.deleted and s.status <> 'Cancelled' and sw.approved_at is null
       and now() >= coalesce(sw.planned_start, s.start_time)
       and (sw.clock_in_time is null or (sw.clock_out_time is null and now() >= coalesce(sw.planned_end, s.end_time)))
  loop
    update public.shift_workers set
        clock_in_time = coalesce(clock_in_time, r.ws),
        auto_clock_in = auto_clock_in or clock_in_time is null,
        clock_out_time = case when now() >= r.we then coalesce(clock_out_time, r.we) else clock_out_time end,
        auto_clock_out = auto_clock_out or (clock_out_time is null and now() >= r.we)
     where shift_id = r.shift_id and caregiver_id = r.caregiver_id;
    perform public.refresh_shift_state(r.shift_id);
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.run_shift_clock()
returns jsonb language plpgsql security definer set search_path = public as $$
declare a int; b int; c int;
begin
  c := public.run_office_clock();
  a := public.advance_shift_chains();
  b := public.sync_shift_statuses();
  return jsonb_build_object('changeovers', a, 'statuses', b, 'office', c);
end $$;

-- ---------------------------------------------------------------------------
-- Awake time on sleepovers
-- ---------------------------------------------------------------------------
create table if not exists public.shift_awake (
  id            uuid primary key default gen_random_uuid(),
  shift_id      uuid not null references public.shifts on delete cascade,
  caregiver_id  uuid not null references public.caregivers on delete cascade,
  started_at    timestamptz not null,
  ended_at      timestamptz not null,
  note          text check (char_length(note) <= 500),
  status        text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decided_by    uuid references auth.users on delete set null,
  decided_at    timestamptz,
  decision_note text check (char_length(decision_note) <= 300),
  billed        boolean not null default false,
  created_by    uuid references auth.users on delete set null default auth.uid(),
  created_at    timestamptz not null default now(),
  check (ended_at > started_at)
);
create index if not exists shift_awake_shift_idx on public.shift_awake (shift_id);
create index if not exists shift_awake_pending_idx on public.shift_awake (created_at) where status = 'pending';
alter table public.shift_awake enable row level security;
drop policy if exists shift_awake_read on public.shift_awake;
create policy shift_awake_read on public.shift_awake for select to authenticated
  using (public.is_office() or caregiver_id = public.current_caregiver_id());

-- Staff log their own awake time; the office can log it for someone (then it is approved at once).
create or replace function public.log_awake(p_shift uuid, p_start timestamptz, p_end timestamptz,
                                            p_note text default null, p_caregiver uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_office boolean := public.is_office();
  cg uuid := case when public.is_office() and p_caregiver is not null then p_caregiver else public.current_caregiver_id() end;
  s public.shifts%rowtype; v_id uuid;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into s from public.shifts where id = p_shift;
  if not found or s.deleted then raise exception 'not_found: shift does not exist'; end if;
  if not s.is_sleepover then raise exception 'invalid: awake time is only recorded on sleepover shifts'; end if;
  if not exists (select 1 from public.shift_workers where shift_id = p_shift and caregiver_id = cg) then
    raise exception 'not_assigned: that person is not on this shift';
  end if;
  if s.approved_at is not null then raise exception 'shift_locked: this shift is approved. Remove the approval to add awake time.'; end if;
  if p_start is null or p_end is null or p_end <= p_start then raise exception 'invalid: the awake time must end after it starts'; end if;
  if p_start < s.start_time or p_end > s.end_time then
    raise exception 'invalid: awake time must be within the sleepover (% to %)',
      to_char(s.start_time at time zone public.org_tz(), 'HH24:MI'), to_char(s.end_time at time zone public.org_tz(), 'HH24:MI');
  end if;
  if exists (select 1 from public.shift_awake a where a.shift_id = p_shift and a.caregiver_id = cg and a.status <> 'declined'
               and a.started_at < p_end and a.ended_at > p_start) then
    raise exception 'invalid: that overlaps awake time already recorded';
  end if;
  if (select count(*) from public.shift_awake where shift_id = p_shift and caregiver_id = cg) >= 20 then
    raise exception 'invalid: at most 20 awake periods on one shift';
  end if;
  insert into public.shift_awake (shift_id, caregiver_id, started_at, ended_at, note, status, decided_by, decided_at)
  values (p_shift, cg, p_start, p_end, nullif(trim(p_note), ''),
          case when v_office then 'approved' else 'pending' end,
          case when v_office then auth.uid() end, case when v_office then now() end)
  returning id into v_id;
  perform public.log_activity(p_shift, 'awake_logged', null, jsonb_build_object('caregiver_id', cg,
    'minutes', round(extract(epoch from (p_end - p_start)) / 60.0), 'approved', v_office));
  return v_id;
end $$;

-- Approve or decline. Approving can also bill the client for it, as a charge on the shift.
create or replace function public.decide_awake(p_id uuid, p_approve boolean, p_note text default null, p_bill_item text default null)
returns void language plpgsql security definer set search_path = public as $$
declare a public.shift_awake%rowtype; s public.shifts%rowtype; v_clients uuid[]; hrs numeric; tz text := public.org_tz();
begin
  perform public.require_office();
  select * into a from public.shift_awake where id = p_id for update;
  if not found then raise exception 'not_found: that awake time no longer exists'; end if;
  select * into s from public.shifts where id = a.shift_id;
  if s.approved_at is not null then raise exception 'shift_locked: this shift is approved. Remove the approval first.'; end if;
  if a.status <> 'pending' and not (p_approve and a.status = 'approved' and p_bill_item is not null and not a.billed) then
    raise exception 'invalid: this awake time has already been %', a.status;
  end if;
  update public.shift_awake set status = case when p_approve then 'approved' else 'declined' end,
         decided_by = auth.uid(), decided_at = now(), decision_note = nullif(trim(p_note), '')
   where id = p_id;
  if p_approve and nullif(p_bill_item, '') is not null then
    v_clients := array(select client_id from public.shift_clients where shift_id = a.shift_id);
    hrs := round(extract(epoch from (a.ended_at - a.started_at)) / 3600.0, 2);
    perform public.add_shift_charge(a.shift_id, v_clients, p_bill_item, hrs,
      format('Awake support %s-%s', to_char(a.started_at at time zone tz, 'HH24:MI'), to_char(a.ended_at at time zone tz, 'HH24:MI')),
      null);
    update public.shift_awake set billed = true where id = p_id;
  end if;
  perform public.log_activity(a.shift_id, case when p_approve then 'awake_approved' else 'awake_declined' end, nullif(trim(p_note), ''),
    jsonb_build_object('caregiver_id', a.caregiver_id, 'billed', p_approve and nullif(p_bill_item, '') is not null));
  perform public.notify_worker(a.caregiver_id,
    case when p_approve then 'Awake time approved' else 'Awake time declined' end,
    format('%s-%s on %s%s', to_char(a.started_at at time zone tz, 'HH24:MI'), to_char(a.ended_at at time zone tz, 'HH24:MI'),
           to_char(s.date, 'Dy DD Mon'), coalesce(': ' || nullif(trim(p_note), ''), '')),
    jsonb_build_object('shift_id', a.shift_id));
end $$;

create or replace function public.remove_awake(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare a public.shift_awake%rowtype;
begin
  select * into a from public.shift_awake where id = p_id;
  if not found then return; end if;
  if public.is_office() then
    if exists (select 1 from public.shifts where id = a.shift_id and approved_at is not null) then
      raise exception 'shift_locked: this shift is approved. Remove the approval first.';
    end if;
  elsif a.caregiver_id is distinct from public.current_caregiver_id() or a.status <> 'pending' then
    raise exception 'forbidden: you can only remove your own awake time before the office decides' using errcode = '42501';
  end if;
  delete from public.shift_awake where id = p_id;
  perform public.log_activity(a.shift_id, 'awake_removed', null, jsonb_build_object('caregiver_id', a.caregiver_id));
end $$;

-- Pay: approved awake time is paid on top of the sleepover rate, at the hourly rate for when it
-- happened. Office shifts (no client) use the organisation's state for public holidays.
create or replace function public.compute_worker_pay(p_shift uuid, p_caregiver uuid, p_hours numeric)
returns numeric language plpgsql stable security definer set search_path = public as $$
declare
  s public.shifts%rowtype; w public.shift_workers%rowtype; lvl text; st text;
  v_start timestamptz; v_end timestamptz; seg record; rate public.pay_rates; total numeric := 0; raw numeric := 0;
  v_pct numeric; aw record;
begin
  select * into s from public.shifts where id = p_shift;
  select * into w from public.shift_workers where shift_id = p_shift and caregiver_id = p_caregiver;
  select worker_level into lvl from public.caregivers where id = p_caregiver;
  st := coalesce((select cl.state from public.clients cl where cl.id = s.client_id),
                 (select o.state from public.organisation o limit 1));

  if s.is_sleepover then
    rate := public.pay_rate_for(lvl, 'any', s.date);
    total := coalesce(rate.each_rate, rate.hourly_rate * p_hours, 0);
    for aw in select * from public.shift_awake where shift_id = p_shift and caregiver_id = p_caregiver and status = 'approved' loop
      for seg in select * from public.band_segments(aw.started_at, aw.ended_at, st) loop
        rate := public.pay_rate_for(lvl, seg.band, (seg.seg_start at time zone public.org_tz())::date);
        total := total + extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0 * coalesce(rate.hourly_rate, 0);
      end loop;
    end loop;
  else
    v_start := coalesce(w.clock_in_time, w.planned_start, s.start_time);
    v_end   := coalesce(w.clock_out_time, w.planned_end, s.end_time);
    for seg in select * from public.band_segments(v_start, v_end, st) loop
      rate := public.pay_rate_for(lvl, seg.band, (seg.seg_start at time zone public.org_tz())::date);
      total := total + extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0 * coalesce(rate.hourly_rate, 0);
      raw   := raw   + extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0;
    end loop;
    if raw > 0 and p_hours is not null then total := total * (p_hours / raw); end if;
  end if;

  if coalesce(w.overtime, false) then
    select overtime_percent into v_pct from public.settings_payroll limit 1;
    total := total * (1 + coalesce(v_pct, 50) / 100.0);
  end if;
  if s.status <> 'Cancelled' then total := total + coalesce(s.bonus_amount, 0); end if;
  return round(total, 2);
end $$;

-- ---------------------------------------------------------------------------
-- Shift costing
-- ---------------------------------------------------------------------------
-- 'full' (dollars), 'indicator' (profit colour only) or 'none'. Admins always see full figures.
create or replace function public.costing_access()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((
    select case when p.role = 'admin' then 'full'
                when p.role in ('manager', 'office') then coalesce((select o.costing_access->>p.role from public.organisation o limit 1), 'none')
                else 'none' end
      from public.profiles p where p.id = auth.uid() and coalesce(p.active, true)), 'none')
$$;

-- Cost against revenue for every shift in a date range (or the given shifts). Estimates until the
-- shift is worked; then actual hours are used. Live: change a rate, a time or a person and the next
-- call reflects it.
create or replace function public.roster_costing(p_from date, p_to date, p_ids uuid[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_access text := public.costing_access();
  o record; sp record; r record; v_out jsonb := '[]'::jsonb;
  v_rev numeric; v_cost numeric; v_state text; v_reason text; v_pct numeric; v_workers jsonb; v_lines jsonb;
  v_missing text; v_ot boolean; v_n int;
begin
  if v_access = 'none' then raise exception 'forbidden: you don''t have access to shift costing' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'invalid: choose a date range'; end if;
  if p_to - p_from > 62 then raise exception 'invalid: cost at most two months at a time'; end if;
  select low_margin_pct, loss_margin_pct into o from public.organisation limit 1;
  select coalesce(super_percent, 12) as super_pct, coalesce(daily_ot_hours, 10) as d_thr, coalesce(weekly_ot_hours, 38) as w_thr,
         coalesce(ot_first_hours, 2) as first_h, coalesce(estimate_overtime, true) as est
    into sp from public.settings_payroll limit 1;

  -- per person per shift, with hours so far that day and week for the overtime estimate
  create temp table if not exists _cost_rows (shift_id uuid, caregiver_id uuid, name text, level text, hours numeric,
    base numeric, ot15 numeric, ot2 numeric, travel numeric, manual_ot boolean, bonus numeric) on commit drop;
  truncate _cost_rows;
  insert into _cost_rows
  with w as (
    select sw.shift_id, sw.caregiver_id, c.name, c.worker_level, s.date, s.is_sleepover, coalesce(sw.overtime, false) as manual_ot,
           coalesce(sw.planned_start, s.start_time) as ws, s.id as sid, s.bonus_amount,
           greatest(coalesce(sw.approved_hours, sw.hours_worked,
             extract(epoch from (coalesce(sw.planned_end, s.end_time) - coalesce(sw.planned_start, s.start_time))) / 3600.0
               - case when coalesce(s.break_paid, false) then 0 else coalesce(s.planned_break_minutes, 0) / 60.0 end), 0) as hrs,
           (s.date between p_from and p_to and (p_ids is null or s.id = any (p_ids))) as wanted
      from public.shift_workers sw
      join public.shifts s on s.id = sw.shift_id
      join public.caregivers c on c.id = sw.caregiver_id
     where not s.deleted and s.status <> 'Cancelled'
       and s.date between (date_trunc('week', p_from::timestamp))::date and p_to
       and sw.caregiver_id in (select sw2.caregiver_id from public.shift_workers sw2 join public.shifts s2 on s2.id = sw2.shift_id
                                where s2.date between p_from and p_to and (p_ids is null or s2.id = any (p_ids)))
  ), c as (
    select w.*,
      coalesce(sum(case when not is_sleepover then hrs end) over (partition by caregiver_id, date order by ws, shift_id
               rows between unbounded preceding and 1 preceding), 0) as day_before,
      coalesce(sum(case when not is_sleepover then hrs end) over (partition by caregiver_id, date_trunc('week', date::timestamp)
               order by ws, shift_id rows between unbounded preceding and 1 preceding), 0) as week_before
    from w
  ), ot as (
    select c.*,
      case when not sp.est or is_sleepover or manual_ot then 0 else
        greatest(0, day_before + hrs - (sp.d_thr + sp.first_h)) - greatest(0, day_before - (sp.d_thr + sp.first_h)) end as d2,
      case when not sp.est or is_sleepover or manual_ot then 0 else
        greatest(0, day_before + hrs - sp.d_thr) - greatest(0, day_before - sp.d_thr) end as d_all,
      case when not sp.est or is_sleepover or manual_ot then 0 else
        greatest(0, week_before + hrs - sp.w_thr) - greatest(0, week_before - sp.w_thr) end as wk
    from c
  )
  select ot.shift_id, ot.caregiver_id, ot.name, ot.worker_level, round(ot.hrs, 2),
         public.compute_worker_pay(ot.shift_id, ot.caregiver_id, ot.hrs),
         round(least(ot.hrs - ot.d2, greatest(ot.d_all - ot.d2, ot.wk)), 2),
         round(ot.d2, 2),
         coalesce((select sum(m.reimburse_amount) from public.mileage m where m.shift_id = ot.shift_id and m.caregiver_id = ot.caregiver_id), 0),
         ot.manual_ot, coalesce(ot.bonus_amount, 0)
    from ot where ot.wanted;

  for r in
    select s.* from public.shifts s
     where not s.deleted and s.date between p_from and p_to and (p_ids is null or s.id = any (p_ids))
     order by s.start_time
  loop
    v_rev := coalesce((select sum(g.bill_amount) from public.shift_segments g where g.shift_id = r.id), 0)
           + coalesce((select sum(round(ch.quantity * ch.unit_price, 2)) from public.shift_charges ch where ch.shift_id = r.id), 0);
    select count(*),
           coalesce(jsonb_agg(jsonb_build_object(
             'caregiver_id', x.caregiver_id, 'name', x.name, 'hours', x.hours,
             'base', x.base - x.bonus, 'bonus', x.bonus,
             'ot15_hours', x.ot15, 'ot2_hours', x.ot2,
             'overtime', round(case when x.hours > 0 then (x.base - x.bonus) / x.hours else 0 end * (x.ot15 * 0.5 + x.ot2 * 1.0), 2),
             'manual_overtime', x.manual_ot,
             'travel', x.travel,
             'rate_missing', x.hours > 0 and x.base - x.bonus <= 0) order by x.name), '[]'::jsonb),
           min(case when x.hours > 0 and x.base - x.bonus <= 0 then coalesce(x.level, 'no pay level') end),
           bool_or(x.ot15 + x.ot2 > 0 or x.manual_ot)
      into v_n, v_workers, v_missing, v_ot
      from _cost_rows x where x.shift_id = r.id;
    -- super on pay (not on travel reimbursements)
    select coalesce(sum(round(((e->>'base')::numeric + (e->>'bonus')::numeric + (e->>'overtime')::numeric) * (1 + sp.super_pct / 100.0), 2)
                        + (e->>'travel')::numeric), 0)
      into v_cost from jsonb_array_elements(v_workers) e;

    v_state := null; v_reason := null; v_pct := null;
    if r.status = 'Cancelled' then
      v_state := 'cancelled'; v_reason := 'Cancelled';
    elsif r.kind = 'office' then
      v_state := 'office'; v_reason := 'Office shift: cost only, never billed';
    elsif r.billing = 'billing' then
      v_state := 'billing'; v_reason := 'Billing only: revenue, nobody is paid';
    elsif r.billing = 'cover' then
      v_state := 'cover'; v_reason := 'Care cover: cost only, the client is billed on the billing shift';
    elsif v_n = 0 then
      v_state := 'not_costed'; v_reason := 'No staff selected';
    elsif v_missing is not null then
      v_state := 'not_costed'; v_reason := format('No pay rate found (%s)', v_missing);
    elsif v_rev <= 0 then
      v_state := 'not_costed'; v_reason := 'Not priced: no billable support item';
    else
      v_pct := round((v_rev - v_cost) / v_rev * 100, 1);
      v_state := case when v_pct < o.loss_margin_pct then 'loss' when v_pct < o.low_margin_pct then 'low' else 'profitable' end;
    end if;

    if cardinality(coalesce(p_ids, '{}')) between 1 and 20 and v_access = 'full' then
      select coalesce(jsonb_agg(l order by l->>'kind', l->>'start'), '[]'::jsonb) into v_lines from (
        select jsonb_build_object('kind', 'line', 'client', trim(coalesce(cl.first_name, '') || ' ' || coalesce(cl.last_name, '')),
                 'item', g.item_number, 'name', si.name, 'band', g.band, 'start', g.seg_start, 'units', g.units, 'rate', g.bill_rate,
                 'amount', g.bill_amount) as l
          from public.shift_segments g join public.clients cl on cl.id = g.client_id
          left join public.support_items si on si.item_number = g.item_number
         where g.shift_id = r.id
        union all
        select jsonb_build_object('kind', 'charge', 'client', trim(coalesce(cl.first_name, '') || ' ' || coalesce(cl.last_name, '')),
                 'item', ch.item_number, 'name', coalesce(ch.description, si.name), 'start', ch.created_at, 'units', ch.quantity,
                 'rate', ch.unit_price, 'amount', round(ch.quantity * ch.unit_price, 2))
          from public.shift_charges ch join public.clients cl on cl.id = ch.client_id
          left join public.support_items si on si.item_number = ch.item_number
         where ch.shift_id = r.id) q;
    else
      v_lines := null;
    end if;

    v_out := v_out || case when v_access = 'full' then jsonb_build_object(
      'id', r.id, 'state', v_state, 'reason', v_reason, 'overtime', coalesce(v_ot, false),
      'revenue', round(v_rev, 2), 'cost', round(v_cost, 2),
      'margin', case when v_state in ('profitable', 'low', 'loss', 'cover', 'billing', 'office') then round(v_rev - v_cost, 2) end,
      'margin_pct', v_pct, 'actual', r.status = 'Completed' or r.approved_at is not null,
      'super_pct', sp.super_pct, 'workers', v_workers, 'lines', v_lines)
    else jsonb_build_object('id', r.id, 'state', v_state, 'reason', v_reason, 'overtime', coalesce(v_ot, false)) end;
  end loop;

  return jsonb_build_object('access', v_access, 'low_pct', o.low_margin_pct, 'loss_pct', o.loss_margin_pct, 'shifts', v_out);
end $$;

-- ---------------------------------------------------------------------------
-- Bulk edit
-- ---------------------------------------------------------------------------
-- Preview (p_apply false) or apply one set of changes to many shifts. Each shift is changed through
-- the same functions as a single edit, inside its own savepoint, so a shift that can't change is
-- skipped with the reason and the rest still go through. A preview rolls every change back.
--   changes: staff {mode: replace|add|remove|unassign, ids}, client (uuid), shift_type_id, time
--            {start, end} (HH:MM, keeps each shift's date), address, notes, published (bool)
create or replace function public.bulk_edit_shifts(p_ids uuid[], p_changes jsonb, p_apply boolean default false,
                                                   p_allow_conflicts boolean default false, p_notify boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  tz text := public.org_tz();
  v_allow boolean := coalesce((select o.allow_staff_overlap from public.organisation o limit 1), false);
  s public.shifts%rowtype;
  v_rows jsonb := '[]'::jsonb; v_blocked text; v_conf jsonb; v_err text;
  v_staff jsonb := p_changes->'staff'; v_mode text; v_pick uuid[] := '{}'; cur uuid[]; fin uuid[]; w uuid;
  ns timestamptz; ne timestamptz; s_l timestamp; e_l timestamp; v_client uuid; v_details jsonb;
  v_ok int := 0; v_skip int := 0; v_clients uuid[] := '{}'; v_told jsonb := '{}'::jsonb; ov record; k text;
  v_has_overlap boolean;
begin
  perform public.require_office();
  if p_ids is null or cardinality(p_ids) = 0 then raise exception 'invalid: choose at least one shift'; end if;
  if cardinality(p_ids) > 500 then raise exception 'invalid: edit at most 500 shifts at a time'; end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' or p_changes = '{}'::jsonb then
    raise exception 'invalid: add at least one change';
  end if;
  for k in select jsonb_object_keys(p_changes) loop
    if k not in ('staff', 'client', 'shift_type_id', 'time', 'address', 'notes', 'published') then
      raise exception 'invalid: unknown change "%"', k;
    end if;
  end loop;
  if v_staff is not null then
    v_mode := v_staff->>'mode';
    if coalesce(v_mode, '') not in ('replace', 'add', 'remove', 'unassign') then
      raise exception 'invalid: a staff change must replace, add, remove or unassign';
    end if;
    v_pick := array(select distinct jsonb_array_elements_text(coalesce(v_staff->'ids', '[]'))::uuid);
    if v_mode <> 'unassign' and cardinality(v_pick) = 0 then raise exception 'invalid: choose the staff'; end if;
    if (select count(*) from public.caregivers where id = any (v_pick)) <> cardinality(v_pick) then
      raise exception 'invalid: one of those staff members does not exist';
    end if;
  end if;
  if p_changes ? 'client' then
    v_client := nullif(p_changes->>'client', '')::uuid;
    if v_client is null or not exists (select 1 from public.clients where id = v_client) then raise exception 'invalid: choose a client'; end if;
  end if;
  if p_changes ? 'time' then
    if coalesce(p_changes->'time'->>'start', '') !~ '^\d{2}:\d{2}$' or coalesce(p_changes->'time'->>'end', '') !~ '^\d{2}:\d{2}$' then
      raise exception 'bad_time: use HH:MM for start and end times';
    end if;
  end if;
  if nullif(p_changes->>'shift_type_id', '') is not null
     and not exists (select 1 from public.shift_types where id = (p_changes->>'shift_type_id')::uuid) then
    raise exception 'invalid: that shift type does not exist';
  end if;
  v_details := (select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(p_changes)
                 where key in ('shift_type_id', 'address', 'notes'));

  for s in select * from public.shifts where id = any (p_ids) order by start_time loop
    v_conf := '[]'::jsonb; v_err := null; v_has_overlap := false;
    v_blocked := case
      when s.deleted then 'Deleted'
      when s.status = 'Cancelled' then 'Cancelled'
      when s.approved_at is not null then 'Approved: remove the approval first'
      when exists (select 1 from public.shift_segments g where g.shift_id = s.id and g.invoice_line_id is not null)
        or exists (select 1 from public.shift_charges ch where ch.shift_id = s.id and ch.invoice_line_id is not null) then 'Already invoiced'
      when s.clock_in_time is not null or s.status in ('In Progress', 'Completed') then 'Already started'
      when s.kind = 'office' and p_changes ? 'client' then 'Office shifts have no client'
      when s.billing = 'billing' and v_staff is not null and v_mode <> 'unassign' then 'Billing only: nobody works it'
      when (p_changes->>'published') = 'false' and s.start_time <= now() then 'Already begun: can''t go back to draft'
    end;

    if v_blocked is null then
      ns := s.start_time; ne := s.end_time;
      if p_changes ? 'time' then
        s_l := s.date + (p_changes->'time'->>'start')::time;
        e_l := s.date + (p_changes->'time'->>'end')::time;
        if e_l <= s_l then e_l := e_l + interval '1 day'; end if;
        ns := s_l at time zone tz; ne := e_l at time zone tz;
      end if;
      cur := array(select caregiver_id from public.shift_workers where shift_id = s.id order by created_at);
      fin := case v_mode
        when 'replace' then v_pick
        when 'add' then cur || array(select x from unnest(v_pick) x where not (x = any (cur)))
        when 'remove' then array(select x from unnest(cur) x where not (x = any (v_pick)))
        when 'unassign' then '{}'::uuid[]
        else cur end;

      -- conflicts for everyone on the shift afterwards: any overlap (even ones allowed before) and approved leave
      foreach w in array fin loop
        for ov in
          select o.start_time, o.kind, c.name,
                 coalesce((select string_agg(trim(coalesce(cl.first_name, '') || ' ' || coalesce(cl.last_name, '')), ', ')
                             from public.shift_clients sc join public.clients cl on cl.id = sc.client_id where sc.shift_id = o.id), 'Office shift') as label
            from public.shift_workers ow join public.shifts o on o.id = ow.shift_id join public.caregivers c on c.id = ow.caregiver_id
           where ow.caregiver_id = w and o.id <> s.id and not o.deleted and o.status <> 'Cancelled'
             and o.start_time < ne and o.end_time > ns
           order by o.start_time limit 3
        loop
          v_has_overlap := true;
          v_conf := v_conf || jsonb_build_object('kind', 'overlap', 'caregiver_id', w,
            'text', format('%s is booked %s (%s)', ov.name, to_char(ov.start_time at time zone tz, 'Dy DD Mon HH24:MI'), ov.label));
        end loop;
        if exists (select 1 from public.time_off_requests t where t.caregiver_id = w and t.status = 'Approved'
                     and (ns at time zone tz)::date <= t.end_date and (ne at time zone tz)::date >= t.start_date) then
          v_conf := v_conf || jsonb_build_object('kind', 'leave', 'caregiver_id', w,
            'text', format('%s is on approved leave', (select name from public.caregivers where id = w)));
        end if;
      end loop;

      if v_has_overlap and not (v_allow or p_allow_conflicts) then
        v_err := 'Double booking. Allow double bookings to go ahead, or pick someone else.';
      else
        begin
          if p_allow_conflicts then perform set_config('carehub.allow_overlap', 'on', true); end if;
          if p_changes ? 'time' and (ns, ne) is distinct from (s.start_time, s.end_time) then
            perform public.reschedule_shift(s.id, p_changes->'time'->>'start', p_changes->'time'->>'end', 'this', s.date);
          end if;
          if v_client is not null and s.client_id is distinct from v_client then
            update public.shifts set client_id = v_client where id = s.id;
            perform public.log_activity(s.id, 'client_changed', null, jsonb_build_object('from', s.client_id, 'to', v_client));
          end if;
          if v_staff is not null then
            foreach w in array cur loop
              if not (w = any (fin)) then
                perform public.remove_shift_worker(s.id, w, 'this');
                if exists (select 1 from public.shift_workers where shift_id = s.id and caregiver_id = w) then
                  raise exception 'started: % has already started this shift', (select name from public.caregivers where id = w);
                end if;
                perform public.log_activity(s.id, 'unassigned', null, jsonb_build_object('caregiver_id', w));
              end if;
            end loop;
            foreach w in array fin loop
              if not (w = any (cur)) then
                perform public.add_shift_worker(s.id, w, 'this',
                  case when not exists (select 1 from public.shift_workers where shift_id = s.id) then 'primary' else 'support' end);
                perform public.log_activity(s.id, 'assigned', null, jsonb_build_object('caregiver_id', w));
              end if;
            end loop;
          end if;
          if v_details <> '{}'::jsonb then perform public.set_shift_details(array[s.id], v_details); end if;
          if p_changes ? 'published' then
            if (p_changes->>'published')::boolean then perform public.publish_roster(array[s.id]);
            else perform public.unpublish_roster(array[s.id]); end if;
          end if;
          if v_has_overlap then update public.shifts set allow_overlap = true where id = s.id and not allow_overlap; end if;
          perform public.log_activity(s.id, 'bulk_edited', null,
            jsonb_build_object('changes', (select jsonb_agg(x) from jsonb_object_keys(p_changes) x)));
          perform set_config('carehub.allow_overlap', 'off', true);
          if not p_apply then raise exception 'bulk_preview_ok'; end if;
        exception when others then
          perform set_config('carehub.allow_overlap', 'off', true);
          if sqlerrm <> 'bulk_preview_ok' then v_err := sqlerrm; end if;
        end;
      end if;
    end if;

    if v_blocked is null and v_err is null then
      v_ok := v_ok + 1;
      v_clients := v_clients || array(select client_id from public.shift_clients where shift_id = s.id);
      if p_apply and p_notify then
        foreach w in array array(select distinct x from unnest(cur || fin) x) loop
          v_told := jsonb_set(v_told, array[w::text], to_jsonb(coalesce((v_told->>w::text)::int, 0) + 1));
        end loop;
      end if;
    else
      v_skip := v_skip + 1;
    end if;
    v_rows := v_rows || jsonb_build_object('id', s.id, 'date', s.date, 'start', s.start_time, 'end', s.end_time,
      'ok', v_blocked is null and v_err is null, 'blocked', v_blocked,
      'error', case when v_err is null then null when v_err ~ '^[a-z_]+: ' then regexp_replace(v_err, '^[a-z_]+: ', '') else v_err end,
      'conflicts', v_conf);
  end loop;

  if p_apply and p_notify then
    for k in select jsonb_object_keys(v_told) loop
      perform public.notify_worker(k::uuid, 'Your roster changed',
        format('%s of your shifts changed. Open the app to see them.', v_told->>k), jsonb_build_object('kind', 'bulk_edit'));
    end loop;
  end if;

  return jsonb_build_object('applied', p_apply, 'ok', v_ok, 'skipped', v_skip,
    'clients', (select count(distinct x) from unnest(v_clients) x), 'rows', v_rows);
end $$;

-- ---------------------------------------------------------------------------
-- create_shifts: office shifts (kind = office, no client) and staff rotations. Same as round 15 otherwise.
-- ---------------------------------------------------------------------------
create or replace function public.create_shifts(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  tz       text := public.org_tz();
  clients  uuid[]; workers uuid[];
  blocks   jsonb := p->'blocks';
  rep      jsonb := coalesce(p->'repeat', '{"freq":"none"}'::jsonb);
  freq     text := coalesce(rep->>'freq', 'none');
  intv     int  := greatest(coalesce(nullif(rep->>'interval','')::int, 1), 1);
  wdays    int[];
  d0       date := (p->>'date')::date;
  d_until  date;
  v_count  int  := nullif(rep->>'count','')::int;
  v_ratio  text := coalesce(p->>'ratio', '1:1');
  v_req    int;
  v_skip   boolean := coalesce((p->>'skip_conflicts')::boolean, false);
  v_ovl    boolean := coalesce((p->>'allow_overlap')::boolean, false);
  d        date; occ int := 0;
  bi       int; b jsonb;
  series   uuid[] := '{}';  cur_series uuid;
  ids      uuid[] := '{}';  skipped jsonb := '[]'::jsonb;
  s_ts     timestamptz; e_ts timestamptz; s_l timestamp; e_l timestamp;
  w        uuid; clash timestamptz; new_id uuid; wname text;
  fam      text; itm text; slp boolean;
  matches  boolean; dates date[] := '{}'; skip_occ boolean;
  v_billing text := coalesce(nullif(p->>'billing', ''), 'standard');
  v_kind   text := coalesce(nullif(p->>'kind', ''), 'client');
  rot      jsonb := p->'rotation';
  n_rot    int := 0; v_wn int; idx int; occ_workers uuid[];
begin
  perform public.require_office();

  clients := array(select jsonb_array_elements_text(coalesce(p->'client_ids', '[]'))::uuid);
  workers := array(select jsonb_array_elements_text(coalesce(p->'worker_ids', '[]'))::uuid);
  if v_kind not in ('client', 'office') then raise exception 'invalid: a shift is client work or office work'; end if;
  if v_kind = 'office' then
    if not coalesce((select o.office_shifts from public.organisation o limit 1), true) then
      raise exception 'office_shift: office shifts are turned off in Settings';
    end if;
    if cardinality(clients) > 0 then raise exception 'office_shift: office shifts have no client'; end if;
    if v_billing <> 'standard' then raise exception 'office_shift: office shifts are never billed'; end if;
  elsif cardinality(clients) = 0 then raise exception 'invalid: choose at least one participant'; end if;
  -- rotation: one group of staff per turn (week by week, or occurrence by occurrence when daily)
  if rot is not null and jsonb_typeof(rot) = 'array' and jsonb_array_length(rot) > 1 then
    n_rot := jsonb_array_length(rot);
    if n_rot > 8 then raise exception 'invalid: a rotation has at most 8 turns'; end if;
    if exists (select 1 from jsonb_array_elements(rot) g where jsonb_typeof(g) <> 'array') then
      raise exception 'invalid: each turn of a rotation is a list of staff';
    end if;
    workers := array(select distinct x::uuid from jsonb_array_elements(rot) g, jsonb_array_elements_text(g) x);
  end if;
  if exists (select 1 from unnest(clients) c where c is null) or exists (select 1 from unnest(workers) x where x is null) then
    raise exception 'invalid: a participant or worker id is empty';
  end if;
  if (select count(*) from public.clients pc where pc.id = any (clients)) <> cardinality(array(select distinct unnest(clients))) then
    raise exception 'invalid: one of the participants does not exist';
  end if;
  if (select count(*) from public.caregivers pw where pw.id = any (workers)) <> cardinality(array(select distinct unnest(workers))) then
    raise exception 'invalid: one of the support workers does not exist';
  end if;
  if blocks is null or jsonb_typeof(blocks) <> 'array' or jsonb_array_length(blocks) = 0 then
    raise exception 'invalid: add at least one shift block (e.g. morning 06:00-14:00)';
  end if;
  if d0 is null then raise exception 'invalid: start date is required'; end if;
  if freq not in ('none','daily','weekly') then raise exception 'invalid: repeat must be none, daily or weekly'; end if;
  if v_billing not in ('standard', 'cover', 'billing') then raise exception 'invalid: unknown billing mode'; end if;
  if v_billing = 'billing' and cardinality(workers) > 0 then
    raise exception 'billing_only: a billing shift has no staff. Roster staff on care cover shifts instead.';
  end if;
  v_wn := case when n_rot > 0 then (select max(jsonb_array_length(g)) from jsonb_array_elements(rot) g) else cardinality(workers) end;
  if v_kind = 'office' and v_wn = 0 then raise exception 'office_shift: choose who works the office shift'; end if;
  if v_billing <> 'billing' and v_kind = 'client' then perform public.check_ratio(v_ratio, cardinality(clients), v_wn); end if;
  v_req := case when v_billing = 'billing' then 0
                else greatest(coalesce(nullif(p->>'required_workers','')::int, v_wn), 1) end;

  wdays := case when rep ? 'weekdays'
                then array(select jsonb_array_elements_text(rep->'weekdays')::int)
                else array[extract(isodow from d0)::int] end;
  d_until := case when freq = 'none' then d0 else coalesce(nullif(rep->>'until','')::date, d0 + 90) end;
  if d_until < d0 then raise exception 'invalid: repeat end date is before the start date'; end if;
  if d_until - d0 > 366 then raise exception 'invalid: repeats can span at most 366 days'; end if;

  for d in select g::date from generate_series(d0, d_until, interval '1 day') g loop
    matches := case freq
      when 'none'   then d = d0
      when 'daily'  then (d - d0) % intv = 0
      else extract(isodow from d)::int = any (wdays)
           and ((d - extract(isodow from d)::int) - (d0 - extract(isodow from d0)::int)) / 7 % intv = 0
    end;
    if matches then
      occ := occ + 1;
      exit when v_count is not null and occ > v_count;
      dates := dates || d;
    end if;
  end loop;
  if cardinality(dates) = 0 then raise exception 'invalid: the repeat rule produces no dates'; end if;
  if n_rot > 0 and cardinality(dates) < 2 then raise exception 'invalid: a rotation needs a repeating shift'; end if;

  for bi in 0 .. jsonb_array_length(blocks) - 1 loop
    b := blocks -> bi;
    if (b->>'start_time') is null or (b->>'end_time') is null then
      raise exception 'invalid: every block needs a start_time and end_time';
    end if;
    cur_series := null;
    if cardinality(dates) > 1 then
      insert into public.shift_series (rule, created_by) values (rep, auth.uid()) returning id into cur_series;
      series := series || cur_series;
    end if;
    fam := coalesce(b->>'support_family', p->>'support_family');
    itm := coalesce(b->>'item_number', p->>'item_number');
    slp := coalesce((b->>'is_sleepover')::boolean, (p->>'is_sleepover')::boolean, false);

    foreach d in array dates loop
      -- next_day: the block starts the day after (the morning after a sleepover)
      s_l := (d + case when coalesce((b->>'next_day')::boolean, false) then 1 else 0 end) + (b->>'start_time')::time;
      e_l := (d + case when coalesce((b->>'next_day')::boolean, false) then 1 else 0 end) + (b->>'end_time')::time;
      if e_l <= s_l then e_l := e_l + interval '1 day'; end if;
      s_ts := s_l at time zone tz;  e_ts := e_l at time zone tz;
      skip_occ := false;
      occ_workers := workers;
      if n_rot > 0 then
        idx := case freq when 'daily' then (d - d0) / intv
               else (((d - extract(isodow from d)::int) - (d0 - extract(isodow from d0)::int)) / 7) / intv end;
        occ_workers := array(select x::uuid from jsonb_array_elements_text(rot -> (idx % n_rot)) x);
      end if;

      if not v_ovl then
        foreach w in array occ_workers loop
          clash := public.worker_clash(w, s_ts, e_ts);
          if clash is not null then
            select name into wname from public.caregivers where id = w;
            if v_skip then
              skipped := skipped || jsonb_build_object('date', d, 'block', bi, 'worker', wname, 'reason', 'worker_clash');
              skip_occ := true;
              exit;
            end if;
            raise exception 'worker_clash: % already has a shift overlapping % (%)', wname, d,
              to_char(clash at time zone tz, 'HH24:MI');
          end if;
        end loop;
      end if;

      continue when skip_occ;

      insert into public.shifts (series_id, client_id, caregiver_id, site_id, service_type, start_time, end_time,
                                 support_family, item_number, is_sleepover, ratio, required_workers,
                                 geofence_required, notes, allow_overlap, billing, kind)
      values (cur_series, clients[1], occ_workers[1], nullif(p->>'site_id','')::uuid,
              case when v_kind = 'office' then 'other' else coalesce(p->>'service_type', 'ndis') end, s_ts, e_ts,
              case when v_kind = 'office' then null else fam end, case when v_kind = 'office' then null else itm end,
              case when v_kind = 'office' then false else slp end, v_ratio, v_req,
              (p->>'geofence_required')::boolean, coalesce(b->>'notes', p->>'notes'), v_ovl, v_billing, v_kind)
      returning id into new_id;

      insert into public.shift_clients (shift_id, client_id) select new_id, unnest(clients) on conflict do nothing;
      insert into public.shift_workers (shift_id, caregiver_id, role)
        select new_id, w2, case when w2 = occ_workers[1] then 'primary' else 'support' end from unnest(occ_workers) w2
        on conflict do nothing;
      ids := ids || new_id;
    end loop;
  end loop;

  perform public.log_activity(null, 'shifts_created', null,
    jsonb_build_object('count', cardinality(ids), 'clients', cardinality(clients), 'workers', cardinality(workers),
                       'kind', v_kind, 'rotation', n_rot));
  return jsonb_build_object('shift_ids', to_jsonb(ids), 'series_ids', to_jsonb(series), 'skipped', skipped);
end $$;

-- Office shifts are clocked automatically, so staff can't start or end them by hand.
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
  if s.kind = 'office' then raise exception 'office_shift: office shifts clock in and out automatically at their rostered times'; end if;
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

create or replace function public.end_shift(p_shift uuid, p_lat double precision default null,
                                            p_lng double precision default null, p_break_minutes integer default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  cg uuid := public.current_caregiver_id();
  s public.shifts%rowtype; w public.shift_workers%rowtype; o public.organisation%rowtype;
  tgt record; dist double precision; missing text; hrs numeric;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into s from public.shifts where id = p_shift;
  select * into w from public.shift_workers where shift_id = p_shift and caregiver_id = cg for update;
  if not found then raise exception 'not_assigned: you are not assigned to this shift'; end if;
  if s.kind = 'office' then raise exception 'office_shift: office shifts clock in and out automatically at their rostered times'; end if;
  if w.clock_in_time is null then raise exception 'not_started: start the shift before ending it'; end if;
  if w.clock_out_time is not null then raise exception 'already_ended: you have already ended this shift'; end if;
  if coalesce(p_break_minutes, 0) < 0 then raise exception 'invalid: break minutes cannot be negative'; end if;
  select * into o from public.organisation limit 1;

  select * into tgt from public.shift_geofence_target(p_shift);
  if tgt.lat is not null and p_lat is not null and p_lng is not null then
    dist := public.haversine_m(p_lat, p_lng, tgt.lat, tgt.lng);
  end if;
  if o.enforce_geofence_on_end and coalesce(s.geofence_required, o.default_geofence_required)
     and s.dropoff_address is null then
    if dist is null then raise exception 'location_required: turn on location services to end this shift'; end if;
    if dist > tgt.radius_m then
      raise exception 'outside_geofence: you are % m from % (must be within % m)', round(dist), tgt.label, tgt.radius_m;
    end if;
  end if;

  select string_agg(t.label, ', ' order by t.sort) into missing
    from public.shift_tasks t where t.shift_id = p_shift and t.mandatory and t.done_at is null;
  if missing is not null then
    raise exception 'tasks_required: tick off the required tasks first: %', missing;
  end if;

  -- Client sign-off applies to 1:1 shifts only.
  if s.require_client_signature and (select count(*) from public.shift_clients where shift_id = p_shift) = 1
     and not exists (select 1 from public.shift_signatures where shift_id = p_shift and caregiver_id = cg and signer = 'client') then
    raise exception 'signature_required: ask the client to sign before ending the shift';
  end if;
  if s.require_worker_signature
     and not exists (select 1 from public.shift_signatures where shift_id = p_shift and caregiver_id = cg and signer = 'worker') then
    raise exception 'signature_required: sign the shift yourself before ending it';
  end if;

  if o.require_note_on_end then
    select string_agg(c.first_name || ' ' || c.last_name, ', ') into missing
      from public.shift_clients sc join public.clients c on c.id = sc.client_id
     where sc.shift_id = p_shift
       and not exists (select 1 from public.shift_notes n
                       where n.shift_id = p_shift and n.client_id = sc.client_id and n.caregiver_id = cg);
    if missing is not null then
      raise exception 'notes_required: write a shift note for % before ending the shift', missing;
    end if;
  end if;

  if now() - w.clock_in_time < make_interval(mins => coalesce(p_break_minutes, 0)) then
    raise exception 'invalid: break is longer than the time worked';
  end if;

  update public.shift_workers set clock_out_time = now(), clock_out_lat = p_lat, clock_out_lng = p_lng,
         clock_out_distance_m = round(dist)::int, break_minutes = coalesce(p_break_minutes, 0)
   where shift_id = p_shift and caregiver_id = cg
   returning hours_worked into hrs;

  update public.caregivers set current_shift_id = null, availability = 'Available'
   where id = cg and current_shift_id = p_shift;
  return jsonb_build_object('clock_out_time', now(), 'hours_worked', hrs);
end $$;

-- Reinstalled: the live database still had older versions of end_shift and set_shift_details,
-- so required signatures could not be set or enforced. These are the current definitions.
create or replace function public.set_shift_details(p_ids uuid[], p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int; sid uuid; t jsonb; i int;
begin
  perform public.require_office();
  if p ? 'bonus_amount' and coalesce(nullif(p->>'bonus_amount','')::numeric, 0) < 0 then
    raise exception 'invalid: the bonus cannot be negative';
  end if;
  if p ? 'planned_break_minutes' and coalesce(nullif(p->>'planned_break_minutes','')::int, 0) not between 0 and 720 then
    raise exception 'invalid: breaks must be between 0 and 720 minutes';
  end if;
  if p ? 'notes' and char_length(coalesce(p->>'notes', '')) > 10000 then
    raise exception 'invalid: instructions are limited to 10,000 characters';
  end if;

  with u as (
    update public.shifts s set
      shift_type_id = case when p ? 'shift_type_id' then nullif(p->>'shift_type_id','')::uuid else s.shift_type_id end,
      bonus_amount = case when p ? 'bonus_amount' then coalesce(nullif(p->>'bonus_amount','')::numeric, 0) else s.bonus_amount end,
      planned_break_minutes = case when p ? 'planned_break_minutes' then coalesce(nullif(p->>'planned_break_minutes','')::int, 0) else s.planned_break_minutes end,
      break_paid = case when p ? 'break_paid' then coalesce((p->>'break_paid')::boolean, false) else s.break_paid end,
      address = case when p ? 'address' then nullif(trim(p->>'address'), '') else s.address end,
      dropoff_address = case when p ? 'dropoff_address' then nullif(trim(p->>'dropoff_address'), '') else s.dropoff_address end,
      notes = case when p ? 'notes' then nullif(p->>'notes', '') else s.notes end,
      require_client_signature = case when p ? 'require_client_signature' then coalesce((p->>'require_client_signature')::boolean, false) else s.require_client_signature end,
      require_worker_signature = case when p ? 'require_worker_signature' then coalesce((p->>'require_worker_signature')::boolean, false) else s.require_worker_signature end,
      confirmation_required = case when p ? 'confirmation_required' then coalesce((p->>'confirmation_required')::boolean, false) else s.confirmation_required end
     where s.id = any (p_ids) and not s.deleted and s.approved_at is null
    returning s.id)
  select count(*) into n from u;

  if p ? 'confirmation_required' then
    if coalesce((p->>'confirmation_required')::boolean, false) then
      -- staff already on the shift who have not started are asked to confirm
      with asked as (
        update public.shift_workers w set confirmation = 'pending', responded_at = null
          from public.shifts s
         where s.id = w.shift_id and s.id = any (p_ids) and not s.deleted and s.approved_at is null
           and w.confirmation is null and w.clock_in_time is null
        returning w.caregiver_id, s.id as shift_id, s.start_time)
      insert into public.notifications (user_id, title, message, type, data)
      select c.user_id, 'Please confirm a shift',
             'You have a shift on ' || to_char(a.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI') ||
             '. Open the app to confirm or decline.', 'shift', jsonb_build_object('shift_id', a.shift_id, 'confirm', true)
        from asked a join public.caregivers c on c.id = a.caregiver_id where c.user_id is not null;
    else
      update public.shift_workers set confirmation = null
       where shift_id = any (p_ids) and confirmation = 'pending';
    end if;
  end if;

  if p ? 'tasks' and jsonb_typeof(p->'tasks') = 'array' then
    foreach sid in array p_ids loop
      continue when not exists (select 1 from public.shifts where id = sid and not deleted and approved_at is null);
      delete from public.shift_tasks st
       where st.shift_id = sid
         and not exists (select 1 from jsonb_array_elements(p->'tasks') e where trim(e->>'label') = st.label);
      i := 0;
      for t in select * from jsonb_array_elements(p->'tasks') loop
        continue when coalesce(trim(t->>'label'), '') = '';
        insert into public.shift_tasks (shift_id, label, mandatory, sort)
        values (sid, trim(t->>'label'), coalesce((t->>'mandatory')::boolean, false), i)
        on conflict (shift_id, label) do update set mandatory = excluded.mandatory, sort = excluded.sort;
        i := i + 1;
      end loop;
    end loop;
  end if;

  if n > 0 then
    perform public.log_activity(case when cardinality(p_ids) = 1 then p_ids[1] end, 'shift_details_updated', null,
      jsonb_build_object('count', n, 'fields', (select jsonb_agg(k) from jsonb_object_keys(p) k)));
  end if;
  return n;
end $$;

-- Suggestions never offer someone who is already booked, even when double booking is allowed.
CREATE OR REPLACE FUNCTION public.suggest_staff_for(p_start timestamp with time zone, p_end timestamp with time zone, p_clients uuid[] DEFAULT '{}'::uuid[], p_sleepover boolean DEFAULT false, p_ignore uuid DEFAULT NULL::uuid, p_exclude uuid[] DEFAULT '{}'::uuid[], p_limit integer DEFAULT 8)
 RETURNS TABLE(caregiver_id uuid, name text, avatar_url text, on_team boolean, past_shifts integer, hours_this_week numeric, score numeric, reasons text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tz text := public.org_tz();
  v_day date; v_week_start timestamptz; v_len numeric;
begin
  perform public.require_office();
  if p_start is null or p_end is null or p_end <= p_start then raise exception 'invalid: choose a start and end time'; end if;
  if p_end - p_start > interval '24 hours' then raise exception 'invalid: a shift is 24 hours at most'; end if;
  v_day := (p_start at time zone v_tz)::date;
  v_week_start := (date_trunc('week', (p_start at time zone v_tz)::timestamp)) at time zone v_tz;
  v_len := round((extract(epoch from (p_end - p_start)) / 3600.0)::numeric, 1);

  return query
  with cl as (
    select c2.id as client_id, trim(coalesce(c2.first_name, '') || ' ' || coalesce(c2.last_name, '')) as client_name
      from public.clients c2 where c2.id = any (coalesce(p_clients, '{}'))),
  pool as (
    select c.id, c.name, p.avatar_url, c.max_weekly_hours
      from public.caregivers c left join public.profiles p on p.id = c.user_id
     where coalesce(p.active, true) and c.contract_status = 'Active'
       and coalesce(p.role, 'caregiver') = 'caregiver'
       and not (c.id = any (coalesce(p_exclude, '{}')))
       and public.worker_overlap(c.id, p_start, p_end, p_ignore) is null
       and not exists (select 1 from public.time_off_requests t
                        where t.caregiver_id = c.id and t.status = 'Approved' and v_day between t.start_date and t.end_date)),
  facts as (
    select pool.id, pool.name, pool.avatar_url, pool.max_weekly_hours,
      (select string_agg(cl.client_name, ', ')
         from public.client_caregivers cc join cl on cl.client_id = cc.client_id
        where cc.caregiver_id = pool.id and cc.unassigned_at is null) as team_of,
      (select count(distinct sh.id)::int
         from public.shift_workers sw join public.shifts sh on sh.id = sw.shift_id
         join public.shift_clients sc2 on sc2.shift_id = sh.id
        where sw.caregiver_id = pool.id and sc2.client_id in (select cl.client_id from cl)
          and not sh.deleted and sh.status = 'Completed') as past,
      (select count(*)::int from public.shift_workers sw join public.shifts sh on sh.id = sw.shift_id
        where sw.caregiver_id = pool.id and sh.is_sleepover and sh.status = 'Completed' and not sh.deleted) as sleeps,
      coalesce((select round(sum(extract(epoch from (sh.end_time - sh.start_time)) / 3600.0)::numeric, 1)
         from public.shift_workers sw join public.shifts sh on sh.id = sw.shift_id
        where sw.caregiver_id = pool.id and not sh.deleted and sh.status <> 'Cancelled'
          and (p_ignore is null or sh.id <> p_ignore)
          and sh.start_time >= v_week_start and sh.start_time < v_week_start + interval '7 days'), 0) as hours
    from pool)
  select f.id, f.name, f.avatar_url, f.team_of is not null, f.past, f.hours,
    round((case when f.team_of is not null then 100 else 0 end) + least(f.past, 10) * 3
          + case when p_sleepover and f.sleeps > 0 then 5 else 0 end - least(f.hours, 40) * 0.5, 1),
    array_remove(array[
      case when f.team_of is not null then 'On ' || f.team_of || '''s team' end,
      case when f.past > 0 then 'Worked with this client ' || f.past || case when f.past = 1 then ' time' else ' times' end end,
      case when p_sleepover and f.sleeps > 0 then 'Has done sleepovers' end,
      case when f.max_weekly_hours is not null then f.hours || ' of ' || f.max_weekly_hours || ' h this week'
           else f.hours || ' h rostered this week' end
    ], null)
  from facts f
  where f.max_weekly_hours is null or f.hours + v_len <= f.max_weekly_hours
  order by 7 desc, f.name
  limit greatest(1, least(p_limit, 50));
end $function$
;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function public.trg_shift_kind_guard() from public, anon, authenticated;
revoke all on function public.trg_shift_clients_office_guard() from public, anon, authenticated;
revoke all on function public.trg_office_overlap_workers() from public, anon, authenticated;
revoke all on function public.trg_office_overlap_shifts() from public, anon, authenticated;
revoke all on function public.run_office_clock() from public, anon, authenticated;
revoke all on function public.worker_overlap(uuid, timestamptz, timestamptz, uuid) from public, anon;
revoke all on function public.office_overlap(uuid, uuid) from public, anon;
revoke all on function public.shift_overlaps(date, date, uuid) from public, anon;
revoke all on function public.costing_access() from public, anon;
revoke all on function public.roster_costing(date, date, uuid[]) from public, anon;
revoke all on function public.bulk_edit_shifts(uuid[], jsonb, boolean, boolean, boolean) from public, anon;
revoke all on function public.log_awake(uuid, timestamptz, timestamptz, text, uuid) from public, anon;
revoke all on function public.decide_awake(uuid, boolean, text, text) from public, anon;
revoke all on function public.remove_awake(uuid) from public, anon;
revoke all on function public.run_shift_clock() from public, anon;
revoke execute on function public.create_shifts(jsonb) from public, anon;
grant execute on function public.worker_overlap(uuid, timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.office_overlap(uuid, uuid) to authenticated;
grant execute on function public.shift_overlaps(date, date, uuid) to authenticated;
grant execute on function public.costing_access() to authenticated;
grant execute on function public.roster_costing(date, date, uuid[]) to authenticated;
grant execute on function public.bulk_edit_shifts(uuid[], jsonb, boolean, boolean, boolean) to authenticated;
grant execute on function public.log_awake(uuid, timestamptz, timestamptz, text, uuid) to authenticated;
grant execute on function public.decide_awake(uuid, boolean, text, text) to authenticated;
grant execute on function public.remove_awake(uuid) to authenticated;
grant execute on function public.run_shift_clock() to authenticated, service_role;
grant execute on function public.create_shifts(jsonb) to authenticated, service_role;
grant select on public.shift_awake to authenticated;
