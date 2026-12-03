-- Round 14: shared living (SIL) and respite rosters, smarter staff suggestions, overtime, bonuses
-- that are actually paid, and company vehicles with a travel review.
-- Run after 20261125000000_publish_copy_handback_kiosk.sql.
--
--   Billing modes   A shift is 'standard' (staff work it and the client is billed), 'cover' (staff
--                   work it, nobody is billed: care cover in a shared house) or 'billing' (the client
--                   is billed, nobody works it: the day's invoice lines). No placeholder staff, no
--                   "no charge" price lists.
--   House planner   Builds a house's days in one go: per client a billing shift split into the day's
--                   supports, and care cover shifts per time block with the staff each block needs.
--                   House check compares what is billed with what is staffed, day by day.
--   Units           Supports sold per day, each or week bill one unit, not hours (STA daily rates,
--                   accommodation, sleepovers on a split).
--   Suggestions     Ranked staff for a shift that isn't saved yet, respecting weekly hour limits.
--   Pay             Bonuses are paid to each person on the shift; overtime adds a premium.
--   Travel          Company vehicles (registration and service dates), trips in a company vehicle
--                   aren't reimbursed, own-car trips are at the org's per-km rate, and the office
--                   reviews and corrects trips with a reason.

-- ---------------------------------------------------------------------------
-- Billing modes
-- ---------------------------------------------------------------------------
alter table public.shifts
  add column if not exists billing text not null default 'standard' check (billing in ('standard', 'cover', 'billing'));
alter table public.shifts drop constraint if exists shifts_required_workers_check;
alter table public.shifts add constraint shifts_required_workers_check check (required_workers >= 0);
create index if not exists shifts_billing_idx on public.shifts (site_id, start_time) where billing <> 'standard' and not deleted;

-- A billing shift never needs staff, is never offered and is always "published" (staff can't see it
-- anyway: nobody is on it). Leaving billing mode puts the staff requirement back.
-- Named to run after shifts_draft (before-insert triggers fire in name order).
create or replace function public.trg_shifts_billing()
returns trigger language plpgsql as $$
begin
  if new.billing = 'billing' then
    new.required_workers := 0;
    new.caregiver_id := null;
    new.shift_publish_state := null;
    if not new.published then new.published := true; new.published_at := coalesce(new.published_at, now()); end if;
  elsif new.required_workers < 1 then
    new.required_workers := 1;
  end if;
  return new;
end $$;
drop trigger if exists shifts_z_billing on public.shifts;
create trigger shifts_z_billing before insert or update of billing, required_workers, shift_publish_state on public.shifts
  for each row execute function public.trg_shifts_billing();

create or replace function public.trg_shift_workers_billing_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.shifts where id = new.shift_id and billing = 'billing') then
    raise exception 'billing_only: this is a billing shift, so nobody works it. Put staff on the care cover shifts.';
  end if;
  return new;
end $$;
drop trigger if exists shift_workers_billing_guard on public.shift_workers;
create trigger shift_workers_billing_guard before insert on public.shift_workers
  for each row execute function public.trg_shift_workers_billing_guard();

create or replace function public.trg_shift_offers_billing_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.shifts where id = new.shift_id and billing = 'billing') then
    raise exception 'billing_only: a billing shift can''t be offered to staff.';
  end if;
  return new;
end $$;
drop trigger if exists shift_offers_billing_guard on public.shift_offers;
create trigger shift_offers_billing_guard before insert on public.shift_offers
  for each row execute function public.trg_shift_offers_billing_guard();

-- Change the billing mode of shifts. Approved or invoiced shifts stay as they are; a shift with
-- staff on it can't become a billing shift.
create or replace function public.set_billing_mode(p_ids uuid[], p_mode text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ids uuid[]; v_staffed int; i uuid;
begin
  perform public.require_office();
  if p_mode not in ('standard', 'cover', 'billing') then raise exception 'invalid: unknown billing mode'; end if;
  select count(*) into v_staffed from public.shifts s
   where s.id = any (coalesce(p_ids, '{}')) and p_mode = 'billing'
     and exists (select 1 from public.shift_workers w where w.shift_id = s.id);
  if v_staffed > 0 then
    raise exception 'billing_only: take the staff off first (% shift(s) have people on them)', v_staffed;
  end if;
  select coalesce(array_agg(s.id), '{}') into v_ids from public.shifts s
   where s.id = any (coalesce(p_ids, '{}')) and not s.deleted and s.approved_at is null and s.billing <> p_mode
     and not exists (select 1 from public.shift_segments g where g.shift_id = s.id and g.invoice_line_id is not null);
  update public.shifts set billing = p_mode where id = any (v_ids);
  foreach i in array v_ids loop
    perform public.resolve_segments(i);
    perform public.log_activity(i, 'billing_mode', p_mode, '{}');
  end loop;
  return jsonb_build_object('changed', cardinality(v_ids));
end $$;

-- Quantity for a support: hours for hourly items, whole units for daily / each / weekly items.
create or replace function public.item_units(p_item text, p_start timestamptz, p_end timestamptz)
returns numeric language sql stable security definer set search_path = public as $$
  select case coalesce((select unit from public.support_items where item_number = p_item), 'Hour')
           when 'Hour' then round(extract(epoch from (p_end - p_start)) / 3600.0, 2)
           when 'Day'  then greatest(1, round(extract(epoch from (p_end - p_start)) / 86400.0))
           else 1 end
$$;

create or replace function public.resolve_segments(p_shift uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  s       public.shifts%rowtype;
  c       record;
  seg     record;
  sp      record;
  v_item  text;
  v_rate  numeric;
  v_warn  text;
  v_unit  text;
begin
  select * into s from public.shifts where id = p_shift;
  if not found then return; end if;

  if exists (select 1 from public.shift_segments where shift_id = p_shift and invoice_line_id is not null) then
    raise exception 'shift_invoiced: this shift has already been invoiced and cannot be repriced'
      using errcode = 'P0001';
  end if;
  delete from public.shift_segments where shift_id = p_shift;

  -- care cover: staff are paid, the client is billed on the billing shift instead
  if s.billing = 'cover' then
    update public.shifts set pricing_warning = null where id = p_shift and pricing_warning is not null;
    return;
  end if;

  for c in select cl.id, cl.price_region, coalesce(cl.state, (select state from public.organisation limit 1)) as state
           from public.shift_clients sc join public.clients cl on cl.id = sc.client_id
           where sc.shift_id = p_shift loop
    if s.is_sleepover then
      v_item := coalesce(s.item_number, public.pick_item(s.support_family, 'any', s.ratio, true));
      if v_item is null then
        v_warn := coalesce(v_warn || '; ', '') || 'no sleepover price-guide item for ' || coalesce(s.support_family, 'this shift');
        continue;
      end if;
      v_rate := public.item_rate(v_item, c.price_region);
      insert into public.shift_segments (shift_id, client_id, item_number, band, seg_start, seg_end, units, bill_rate)
      values (p_shift, c.id, v_item, 'any', s.start_time, s.end_time, 1, v_rate);
    elsif exists (select 1 from public.shift_splits where shift_id = p_shift and client_id = c.id) then
      for sp in select * from public.shift_splits where shift_id = p_shift and client_id = c.id order by start_time loop
        if sp.item_number is not null then
          v_rate := public.item_rate(sp.item_number, c.price_region);
          insert into public.shift_segments (shift_id, client_id, item_number, band, seg_start, seg_end, units, bill_rate)
          values (p_shift, c.id, sp.item_number, 'fixed', sp.start_time, sp.end_time,
                  public.item_units(sp.item_number, sp.start_time, sp.end_time), v_rate);
        else
          for seg in select * from public.band_segments(sp.start_time, sp.end_time, c.state) loop
            v_item := public.pick_item(sp.support_family, seg.band, coalesce(sp.ratio, s.ratio), false);
            if v_item is null then
              v_warn := coalesce(v_warn || '; ', '') || 'no price-guide item for ' || sp.support_family || ' / ' || seg.band;
              continue;
            end if;
            v_rate := public.item_rate(v_item, c.price_region);
            insert into public.shift_segments (shift_id, client_id, item_number, band, seg_start, seg_end, units, bill_rate)
            values (p_shift, c.id, v_item, seg.band, seg.seg_start, seg.seg_end,
                    round(extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0, 2), v_rate);
          end loop;
        end if;
      end loop;
    elsif s.item_number is not null then
      -- An explicit cost code bills the whole shift under that code (no band splitting).
      v_rate := public.item_rate(s.item_number, c.price_region);
      insert into public.shift_segments (shift_id, client_id, item_number, band, seg_start, seg_end, units, bill_rate)
      values (p_shift, c.id, s.item_number, 'fixed', s.start_time, s.end_time,
              public.item_units(s.item_number, s.start_time, s.end_time), v_rate);
    else
      for seg in select * from public.band_segments(s.start_time, s.end_time, c.state) loop
        v_item := public.pick_item(s.support_family, seg.band, s.ratio, false);
        if v_item is null then
          v_warn := coalesce(v_warn || '; ', '') || 'no price-guide item for ' || coalesce(s.support_family, 'no family') || ' / ' || seg.band;
          continue;
        end if;
        v_rate := public.item_rate(v_item, c.price_region);
        insert into public.shift_segments (shift_id, client_id, item_number, band, seg_start, seg_end, units, bill_rate)
        values (p_shift, c.id, v_item, seg.band, seg.seg_start, seg.seg_end,
                round(extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0, 2), v_rate);
      end loop;
    end if;
  end loop;

  if s.item_number is null and s.support_family is null
     and not exists (select 1 from public.shift_splits where shift_id = p_shift) then
    v_warn := 'choose a support family or a cost code to price this shift';
  end if;
  update public.shifts set pricing_warning = v_warn where id = p_shift and pricing_warning is distinct from v_warn;
end $$;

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
begin
  perform public.require_office();

  clients := array(select jsonb_array_elements_text(coalesce(p->'client_ids', '[]'))::uuid);
  workers := array(select jsonb_array_elements_text(coalesce(p->'worker_ids', '[]'))::uuid);
  if cardinality(clients) = 0 then raise exception 'invalid: choose at least one participant'; end if;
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
  if v_billing <> 'billing' then perform public.check_ratio(v_ratio, cardinality(clients), cardinality(workers)); end if;
  v_req := case when v_billing = 'billing' then 0
                else greatest(coalesce(nullif(p->>'required_workers','')::int, cardinality(workers)), 1) end;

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
      s_l := d + (b->>'start_time')::time;
      e_l := d + (b->>'end_time')::time;
      if e_l <= s_l then e_l := e_l + interval '1 day'; end if;
      s_ts := s_l at time zone tz;  e_ts := e_l at time zone tz;
      skip_occ := false;

      if not v_ovl then
        foreach w in array workers loop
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
                                 geofence_required, notes, allow_overlap, billing)
      values (cur_series, clients[1], workers[1], nullif(p->>'site_id','')::uuid,
              coalesce(p->>'service_type', 'ndis'), s_ts, e_ts, fam, itm, slp, v_ratio, v_req,
              (p->>'geofence_required')::boolean, coalesce(b->>'notes', p->>'notes'), v_ovl, v_billing)
      returning id into new_id;

      insert into public.shift_clients (shift_id, client_id) select new_id, unnest(clients) on conflict do nothing;
      insert into public.shift_workers (shift_id, caregiver_id, role)
        select new_id, w2, case when w2 = workers[1] then 'primary' else 'support' end from unnest(workers) w2
        on conflict do nothing;
      ids := ids || new_id;
    end loop;
  end loop;

  perform public.log_activity(null, 'shifts_created', null,
    jsonb_build_object('count', cardinality(ids), 'clients', cardinality(clients), 'workers', cardinality(workers)));
  return jsonb_build_object('shift_ids', to_jsonb(ids), 'series_ids', to_jsonb(series), 'skipped', skipped);
end $$;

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
                               require_client_signature, require_worker_signature, confirmation_required, allow_handback, billing)
    values (s.client_id, s.site_id, s.service_type, ns, ne, s.support_family, s.item_number,
            s.is_sleepover, s.ratio, s.required_workers, s.geofence_required, s.notes, s.allow_overlap,
            s.shift_type_id, s.bonus_amount, s.planned_break_minutes, s.break_paid, s.address, s.dropoff_address,
            s.require_client_signature, s.require_worker_signature, s.confirmation_required, s.allow_handback, s.billing)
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
       where s.site_id = any (v_sites) and not s.deleted and s.published and s.status <> 'Cancelled' and s.billing <> 'billing'
         and s.start_time < ((p_to + 1)::timestamp at time zone tz) and s.end_time > (p_from::timestamp at time zone tz)) q));
end $$;

create or replace function public.sync_shift_statuses()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with upd as (
    update public.shifts s set status = case when now() >= s.end_time then 'No Show' else 'Late' end
     where not s.deleted and s.status in ('Scheduled','Late')
       and exists (select 1 from public.shift_workers w where w.shift_id = s.id)
       and now() >= s.start_time
       and s.status is distinct from case when now() >= s.end_time then 'No Show' else 'Late' end
    returning 1)
  select count(*) into n from upd;
  update public.shifts s set status = 'Completed'
   where not s.deleted and s.billing = 'billing' and s.status in ('Scheduled', 'Late', 'No Show') and now() >= s.end_time;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- House planner: one call builds a house's days.
--   p = { site_id, client_ids, from, to, billing: bool, cover: bool, dry_run: bool, notes,
--         cover_type_id, blocks: [{ start, end, label, staff, sleepover, ratio, item_number, support_family }] }
-- Blocks follow each other through the day (06:00-08:00, 08:00-18:00, ... 22:00-06:00), 24 hours at most.
-- Billing: per client per day, one shift from the first block to the last, split into the blocks.
-- Cover:   per block with staff > 0, one shift for everyone in the house needing that many staff.
-- Days that already have the same billing shift or cover shift are skipped, so it is safe to re-run.
-- ---------------------------------------------------------------------------
create or replace function public.plan_house_roster(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  tz text := public.org_tz();
  v_site uuid := nullif(p->>'site_id', '')::uuid;
  v_clients uuid[];
  v_from date := nullif(p->>'from', '')::date;
  v_to date := nullif(p->>'to', '')::date;
  v_blocks jsonb := p->'blocks';
  v_bill boolean := coalesce((p->>'billing')::boolean, true);
  v_cover boolean := coalesce((p->>'cover')::boolean, true);
  v_dry boolean := coalesce((p->>'dry_run')::boolean, false);
  v_type uuid := nullif(p->>'cover_type_id', '')::uuid;
  v_notes text := nullif(trim(p->>'notes'), '');
  n int; nb int; i int; b jsonb; d date; c uuid;
  t0 time; t1 time; prev time; span interval := interval '0';
  cur timestamp; bs timestamp; be timestamp; first_s timestamptz; last_e timestamptz;
  v_item text; v_fam text; v_ratio text; v_staff int; v_slp boolean; v_id uuid;
  r_days int := 0; r_bill int := 0; r_cover int := 0; r_dupes int := 0; r_staff_hours numeric := 0; r_bill_hours numeric := 0;
  v_ids uuid[] := '{}';
  starts timestamptz[]; ends timestamptz[];
begin
  perform public.require_office();
  if v_site is null or not exists (select 1 from public.sites where id = v_site and active) then
    raise exception 'invalid: choose the house';
  end if;
  v_clients := array(select distinct jsonb_array_elements_text(coalesce(p->'client_ids', '[]'))::uuid);
  n := cardinality(v_clients);
  if n = 0 or n > 20 then raise exception 'invalid: choose between 1 and 20 residents'; end if;
  if (select count(*) from public.clients where id = any (v_clients)) <> n then raise exception 'invalid: one of the residents does not exist'; end if;
  if v_from is null or v_to is null or v_to < v_from then raise exception 'invalid: choose the dates'; end if;
  if v_to - v_from > 27 then raise exception 'invalid: plan up to 28 days at a time'; end if;
  if v_from < (now() at time zone tz)::date then raise exception 'invalid: plan from today onwards'; end if;
  if not v_bill and not v_cover then raise exception 'invalid: choose billing shifts, care cover, or both'; end if;
  if v_type is not null and not exists (select 1 from public.shift_types where id = v_type) then raise exception 'invalid: unknown shift type'; end if;
  if v_blocks is null or jsonb_typeof(v_blocks) <> 'array' then raise exception 'invalid: add the day''s time blocks'; end if;
  nb := jsonb_array_length(v_blocks);
  if nb = 0 or nb > 8 then raise exception 'invalid: use between 1 and 8 time blocks'; end if;

  -- check the blocks once
  for i in 0 .. nb - 1 loop
    b := v_blocks -> i;
    begin
      t0 := (b->>'start')::time; t1 := (b->>'end')::time;
    exception when others then
      raise exception 'invalid: block % needs a start and end time', i + 1;
    end;
    if t0 is null or t1 is null then raise exception 'invalid: block % needs a start and end time', i + 1; end if;
    if i > 0 and t0 <> prev then
      raise exception 'invalid: block % should start at % when block % ends', i + 1, to_char(prev, 'HH24:MI'), i;
    end if;
    span := span + case when t1 > t0 then t1 - t0 else (t1 - t0) + interval '24 hours' end;
    prev := t1;
    v_staff := coalesce(nullif(b->>'staff', '')::int, 1);
    if v_staff < 0 or v_staff > 10 then raise exception 'invalid: block % needs between 0 and 10 staff', i + 1; end if;
    v_ratio := nullif(b->>'ratio', '');
    if v_ratio is not null and v_ratio !~ '^[1-9]:[1-9]$' then raise exception 'invalid: block % has an unknown ratio', i + 1; end if;
    v_item := nullif(b->>'item_number', ''); v_fam := nullif(b->>'support_family', '');
    if v_item is not null and not exists (select 1 from public.support_items where item_number = v_item and active) then
      raise exception 'invalid: block % has an unknown support item %', i + 1, v_item;
    end if;
    if v_fam is not null and not exists (select 1 from public.support_families where family_key = v_fam) then
      raise exception 'invalid: block % has an unknown support family', i + 1;
    end if;
    if v_bill and v_item is null and v_fam is null then
      raise exception 'invalid: block % needs a support item or family so it can be billed', i + 1;
    end if;
    if v_bill and v_item is null and coalesce((b->>'sleepover')::boolean, false)
       and public.pick_item(v_fam, 'any', coalesce(v_ratio, '1:1'), true) is null then
      raise exception 'invalid: no sleepover item in that family for block %. Pick the item instead.', i + 1;
    end if;
  end loop;
  if span > interval '24 hours' then raise exception 'invalid: the blocks add up to more than 24 hours'; end if;

  perform set_config('carehub.quiet_assign', '1', true);
  for d in select g::date from generate_series(v_from, v_to, interval '1 day') g loop
    r_days := r_days + 1;
    -- the day's block times
    starts := '{}'; ends := '{}';
    cur := d + (v_blocks->0->>'start')::time;
    for i in 0 .. nb - 1 loop
      bs := cur;
      be := bs::date + (v_blocks->i->>'end')::time;
      if be <= bs then be := be + interval '1 day'; end if;
      starts := starts || (bs at time zone tz);
      ends := ends || (be at time zone tz);
      cur := be;
    end loop;
    first_s := starts[1]; last_e := ends[nb];

    -- care cover
    if v_cover then
      for i in 0 .. nb - 1 loop
        b := v_blocks -> i;
        v_staff := coalesce(nullif(b->>'staff', '')::int, 1);
        continue when v_staff = 0;
        if exists (select 1 from public.shifts x where x.site_id = v_site and x.billing = 'cover' and not x.deleted
                    and x.status <> 'Cancelled' and x.start_time = starts[i + 1] and x.end_time = ends[i + 1]) then
          r_dupes := r_dupes + 1;
          continue;
        end if;
        r_cover := r_cover + 1;
        r_staff_hours := r_staff_hours + v_staff * extract(epoch from (ends[i + 1] - starts[i + 1])) / 3600.0;
        continue when v_dry;
        insert into public.shifts (client_id, site_id, service_type, start_time, end_time, is_sleepover, ratio,
                                   required_workers, notes, billing, shift_type_id)
        values (v_clients[1], v_site, 'ndis', starts[i + 1], ends[i + 1], coalesce((b->>'sleepover')::boolean, false),
                '1:' || least(9, greatest(1, ceil(n::numeric / v_staff)))::int, v_staff,
                concat_ws(E'\n', nullif(trim(b->>'label'), ''), v_notes), 'cover', v_type)
        returning id into v_id;
        insert into public.shift_clients (shift_id, client_id) select v_id, unnest(v_clients) on conflict do nothing;
        perform public.log_activity(v_id, 'house_planned', null, jsonb_build_object('kind', 'cover'));
        v_ids := v_ids || v_id;
      end loop;
    end if;

    -- billing, per resident
    if v_bill then
      foreach c in array v_clients loop
        if exists (select 1 from public.shifts x where x.client_id = c and x.billing = 'billing' and not x.deleted
                    and x.status <> 'Cancelled' and x.start_time = first_s and x.end_time = last_e) then
          r_dupes := r_dupes + 1;
          continue;
        end if;
        r_bill := r_bill + 1;
        r_bill_hours := r_bill_hours + extract(epoch from (last_e - first_s)) / 3600.0;
        continue when v_dry;
        insert into public.shifts (client_id, site_id, service_type, start_time, end_time, ratio, required_workers, notes, billing)
        values (c, v_site, 'ndis', first_s, last_e, '1:1', 0, v_notes, 'billing')
        returning id into v_id;
        insert into public.shift_clients (shift_id, client_id) values (v_id, c) on conflict do nothing;
        for i in 0 .. nb - 1 loop
          b := v_blocks -> i;
          v_ratio := coalesce(nullif(b->>'ratio', ''), '1:1');
          v_item := nullif(b->>'item_number', '');
          v_fam := nullif(b->>'support_family', '');
          if v_item is null and coalesce((b->>'sleepover')::boolean, false) then
            v_item := public.pick_item(v_fam, 'any', v_ratio, true);
          end if;
          insert into public.shift_splits (shift_id, client_id, start_time, end_time, support_family, item_number, ratio, label, sort)
          values (v_id, c, starts[i + 1], ends[i + 1], v_fam, v_item, v_ratio, nullif(trim(b->>'label'), ''), i);
        end loop;
        perform public.resolve_segments(v_id);
        perform public.log_activity(v_id, 'house_planned', null, jsonb_build_object('kind', 'billing'));
        v_ids := v_ids || v_id;
      end loop;
    end if;
  end loop;
  perform set_config('carehub.quiet_assign', '', true);

  if not v_dry and cardinality(v_ids) > 0 then
    perform public.log_activity(null, 'house_planned', null, jsonb_build_object(
      'site', v_site, 'from', v_from, 'to', v_to, 'billing', r_bill, 'cover', r_cover));
  end if;
  return jsonb_build_object('days', r_days, 'billing', r_bill, 'cover', r_cover, 'duplicates', r_dupes,
    'staff_hours', round(r_staff_hours, 1), 'billed_hours', round(r_bill_hours, 1),
    'shift_ids', to_jsonb(v_ids), 'dry_run', v_dry);
end $$;

-- House check: for each day at a house, what is billed against what is staffed.
--   billed_hours   hours on billing (and standard) shifts at the house, all residents
--   cover_needed   staff hours the cover shifts ask for; cover_filled what is rostered
--   uncovered      minutes of billed time with nobody rostered at the house
create or replace function public.house_check(p_site uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare tz text := public.org_tz();
begin
  perform public.require_office();
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 41 then
    raise exception 'invalid: check up to six weeks at a time';
  end if;
  return (
    with days as (select g::date as d from generate_series(p_from, p_to, interval '1 day') g),
    sh as (
      select s.*, (s.start_time at time zone tz)::date as d,
             (select count(*) from public.shift_workers w where w.shift_id = s.id) as staffed
        from public.shifts s
       where s.site_id = p_site and not s.deleted and s.status <> 'Cancelled'
         and s.start_time < ((p_to + 1)::timestamp at time zone tz) and s.start_time >= (p_from::timestamp at time zone tz)),
    slots as (
      select distinct sh.d, g as slot
        from sh, generate_series(sh.start_time, sh.end_time - interval '15 minutes', interval '15 minutes') g
       where sh.billing in ('billing', 'standard')),
    gaps as (
      select sl.d, count(*) * 15 as mins from slots sl
       where not exists (select 1 from public.shifts x
                          where x.site_id = p_site and not x.deleted and x.status <> 'Cancelled' and x.billing <> 'billing'
                            and x.start_time <= sl.slot and x.end_time > sl.slot
                            and exists (select 1 from public.shift_workers w where w.shift_id = x.id))
       group by sl.d)
    select coalesce(jsonb_agg(jsonb_build_object(
      'date', days.d,
      'billed_hours', coalesce((select round(sum(extract(epoch from (end_time - start_time)) / 3600.0)::numeric, 1)
                                  from sh where sh.d = days.d and sh.billing in ('billing', 'standard')), 0),
      'residents', (select count(distinct client_id) from sh where sh.d = days.d and sh.billing = 'billing'),
      'cover_needed', coalesce((select round(sum(required_workers * extract(epoch from (end_time - start_time)) / 3600.0)::numeric, 1)
                                  from sh where sh.d = days.d and sh.billing <> 'billing'), 0),
      'cover_filled', coalesce((select round(sum(least(staffed, required_workers) * extract(epoch from (end_time - start_time)) / 3600.0)::numeric, 1)
                                  from sh where sh.d = days.d and sh.billing <> 'billing'), 0),
      'open_shifts', (select count(*) from sh where sh.d = days.d and sh.billing <> 'billing' and sh.staffed < sh.required_workers),
      'uncovered', coalesce((select mins from gaps where gaps.d = days.d), 0)
    ) order by days.d), '[]') from days);
end $$;

-- ---------------------------------------------------------------------------
-- Staff suggestions for any time, saved or not. Excludes people who are double-booked (drafts
-- count), on approved leave, inactive, already chosen, or who would go over their weekly hours.
-- Ranks the clients' standing team, then familiarity, sleepover experience, then fewest hours.
-- ---------------------------------------------------------------------------
alter table public.caregivers
  add column if not exists max_weekly_hours numeric(5,1) check (max_weekly_hours between 1 and 100);

create or replace function public.suggest_staff_for(
  p_start timestamptz, p_end timestamptz, p_clients uuid[] default '{}', p_sleepover boolean default false,
  p_ignore uuid default null, p_exclude uuid[] default '{}', p_limit int default 8)
returns table (caregiver_id uuid, name text, avatar_url text, on_team boolean, past_shifts int,
               hours_this_week numeric, score numeric, reasons text[])
language plpgsql stable security definer set search_path = public as $$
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
       and public.worker_clash(c.id, p_start, p_end, p_ignore) is null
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
end $$;

create or replace function public.suggest_staff(p_shift uuid, p_limit int default 10)
returns table (caregiver_id uuid, name text, avatar_url text, on_team boolean, past_shifts int,
               hours_this_week numeric, score numeric, reasons text[])
language plpgsql stable security definer set search_path = public as $$
declare s public.shifts%rowtype;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift;
  if not found then raise exception 'not_found: shift does not exist'; end if;
  if s.billing = 'billing' then return; end if;
  return query select * from public.suggest_staff_for(
    s.start_time, s.end_time,
    array(select sc.client_id from public.shift_clients sc where sc.shift_id = p_shift),
    s.is_sleepover, p_shift,
    array(select sw.caregiver_id from public.shift_workers sw where sw.shift_id = p_shift),
    p_limit);
end $$;

-- ---------------------------------------------------------------------------
-- Overtime and bonuses
-- ---------------------------------------------------------------------------
alter table public.settings_payroll
  add column if not exists overtime_percent numeric(5,2) not null default 50 check (overtime_percent between 0 and 200),
  add column if not exists overtime_code text,
  add column if not exists km_rate numeric(6,3) not null default 0.88 check (km_rate between 0 and 5);
alter table public.shift_workers add column if not exists overtime boolean not null default false;

create or replace function public.compute_worker_pay(p_shift uuid, p_caregiver uuid, p_hours numeric)
returns numeric language plpgsql stable security definer set search_path = public as $$
declare
  s public.shifts%rowtype; w public.shift_workers%rowtype; lvl text; st text;
  v_start timestamptz; v_end timestamptz; seg record; rate public.pay_rates; total numeric := 0; raw numeric := 0;
  v_pct numeric;
begin
  select * into s from public.shifts where id = p_shift;
  select * into w from public.shift_workers where shift_id = p_shift and caregiver_id = p_caregiver;
  select worker_level into lvl from public.caregivers where id = p_caregiver;
  select coalesce(cl.state, (select state from public.organisation limit 1)) into st
    from public.clients cl where cl.id = s.client_id;

  if s.is_sleepover then
    rate := public.pay_rate_for(lvl, 'any', s.date);
    total := coalesce(rate.each_rate, rate.hourly_rate * p_hours, 0);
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

create or replace function public.set_worker_overtime(p_shift uuid, p_caregiver uuid, p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_office();
  if public.shift_is_locked(p_shift) then raise exception 'shift_locked: this shift is approved. Remove the approval to change it.'; end if;
  update public.shift_workers set overtime = coalesce(p_on, false)
   where shift_id = p_shift and caregiver_id = p_caregiver and overtime is distinct from coalesce(p_on, false);
  if not found then
    if not exists (select 1 from public.shift_workers where shift_id = p_shift and caregiver_id = p_caregiver) then
      raise exception 'not_found: that person is not on this shift';
    end if;
    return;
  end if;
  perform public.log_activity(p_shift, case when p_on then 'overtime_on' else 'overtime_off' end, null,
    jsonb_build_object('caregiver_id', p_caregiver));
end $$;


-- ---------------------------------------------------------------------------
-- Company vehicles and travel
-- ---------------------------------------------------------------------------
create table if not exists public.vehicles (
  id           uuid primary key default gen_random_uuid(),
  rego         text not null check (char_length(trim(rego)) between 2 and 12),
  description  text check (char_length(description) <= 80),
  rego_expiry  date,
  service_due  date,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);
create unique index if not exists vehicles_rego_uq on public.vehicles (upper(trim(rego))) where active;
alter table public.vehicles enable row level security;
drop policy if exists vehicles_read on public.vehicles;
create policy vehicles_read on public.vehicles for select to authenticated
  using (public.is_office() or (active and public.current_caregiver_id() is not null));
drop policy if exists vehicles_write on public.vehicles;
create policy vehicles_write on public.vehicles for all to authenticated
  using (public.is_office()) with check (public.is_office());
grant select, insert, update, delete on public.vehicles to authenticated;

alter table public.organisation
  add column if not exists trip_odometer_required boolean not null default false;

alter table public.mileage
  add column if not exists vehicle_id uuid references public.vehicles(id) on delete set null,
  add column if not exists reimburse_amount numeric(10,2) not null default 0,
  add column if not exists corrected_from numeric(10,2),
  add column if not exists correction_reason text,
  add column if not exists corrected_by uuid references public.profiles(id) on delete set null;

-- What a trip pays back: own car at the per-km rate, company vehicles nothing.
create or replace function public.trg_mileage_reimburse()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.distance is distinct from old.distance or new.vehicle_id is distinct from old.vehicle_id then
    new.reimburse_amount := case when new.vehicle_id is null
      then round(new.distance * coalesce((select km_rate from public.settings_payroll limit 1), 0), 2) else 0 end;
  end if;
  return new;
end $$;
drop trigger if exists mileage_reimburse on public.mileage;
create trigger mileage_reimburse before insert or update of distance, vehicle_id on public.mileage
  for each row execute function public.trg_mileage_reimburse();

-- trips not yet paid pick up the rate; paid ones stay as they were
update public.mileage m set reimburse_amount = round(m.distance * (select km_rate from public.settings_payroll limit 1), 2)
 where m.vehicle_id is null and m.reimburse_amount = 0
   and not exists (select 1 from public.shifts s where s.id = m.shift_id and s.approved_at is not null);

-- staff log trips through log_trip only (it checks the shift, the vehicle and the readings)
drop policy if exists mileage_insert on public.mileage;
create policy mileage_insert on public.mileage for insert to authenticated with check (public.is_office());

drop function if exists public.log_trip(uuid, text, numeric, text, text, numeric, numeric, int);
create or replace function public.log_trip(p_shift uuid, p_kind text, p_km numeric default null,
                                           p_vehicle text default null, p_purpose text default null,
                                           p_odometer_start numeric default null, p_odometer_end numeric default null,
                                           p_minutes int default null, p_vehicle_id uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  cg uuid := public.current_caregiver_id(); s public.shifts%rowtype; v_km numeric := p_km; v_id uuid;
  v public.vehicles%rowtype; v_label text;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  if not public.is_worker_on(p_shift) then raise exception 'not_assigned: you are not assigned to this shift'; end if;
  if public.shift_is_locked(p_shift) then raise exception 'shift_locked: this shift is approved. Ask the office to add the trip.'; end if;
  if p_kind not in ('to_shift', 'in_shift', 'return') then raise exception 'invalid: choose when the trip happened'; end if;
  select * into s from public.shifts where id = p_shift;
  if p_vehicle_id is not null then
    select * into v from public.vehicles where id = p_vehicle_id and active;
    if not found then raise exception 'invalid: that vehicle is not in the fleet any more'; end if;
    if v.rego_expiry is not null and v.rego_expiry < s.date then
      raise exception 'vehicle_unregistered: % is unregistered (expired %). Don''t drive it, and tell the office.',
        v.rego, to_char(v.rego_expiry, 'DD Mon YYYY');
    end if;
    v_label := 'Company: ' || upper(v.rego);
  end if;
  if coalesce((select trip_odometer_required from public.organisation limit 1), false)
     and (p_odometer_start is null or p_odometer_end is null) then
    raise exception 'odometer_required: add the odometer reading at the start and end of the trip';
  end if;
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
  insert into public.mileage (caregiver_id, client_id, shift_id, distance, unit, date, purpose, vehicle_type,
                              trip_kind, odometer_start, odometer_end, travel_minutes, vehicle_id)
  values (cg, s.client_id, p_shift, round(v_km, 1), 'km', s.date, nullif(trim(p_purpose), ''),
          coalesce(v_label, nullif(trim(p_vehicle), ''), 'Own car'), p_kind, p_odometer_start, p_odometer_end,
          case when p_kind = 'in_shift' then null else p_minutes end, p_vehicle_id)
  returning id into v_id;
  return v_id;
end $$;

-- The office corrects a trip's distance, with a reason. The first figure is kept.
create or replace function public.correct_trip(p_id uuid, p_km numeric, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare m public.mileage%rowtype; v_reason text := nullif(trim(p_reason), '');
begin
  perform public.require_office();
  select * into m from public.mileage where id = p_id for update;
  if not found then raise exception 'not_found: trip not found'; end if;
  if p_km is null or p_km <= 0 or p_km > 2000 then raise exception 'invalid: enter a distance between 0 and 2000 km'; end if;
  if v_reason is null or char_length(v_reason) < 3 then raise exception 'reason_required: say why it changed'; end if;
  if char_length(v_reason) > 300 then raise exception 'invalid: keep the reason under 300 characters'; end if;
  if m.shift_id is not null and public.shift_in_locked_timesheet(m.shift_id) then
    raise exception 'timesheet_locked: the timesheet with this trip is approved. Reopen it first.';
  end if;
  update public.mileage set distance = round(p_km, 1), corrected_from = coalesce(corrected_from, m.distance),
         correction_reason = v_reason, corrected_by = auth.uid(), modified_at = now()
   where id = p_id;
  if m.shift_id is not null then
    perform public.log_activity(m.shift_id, 'trip_corrected', v_reason, jsonb_build_object('from', m.distance, 'to', round(p_km, 1)));
  end if;
end $$;

-- Every trip in a period, with what to look at:
--   unusual        much longer than this person's usual trip of the same kind
--   long           200 km or more
--   unregistered   a company vehicle used after its registration expired
--   corrected      the office changed the distance
create or replace function public.travel_review(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_office();
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 92 then
    raise exception 'invalid: review up to three months at a time';
  end if;
  return (
    with t as (
      select m.*, c.name as worker, v.rego, v.rego_expiry,
             s.start_time as shift_start, s.approved_at,
             (select first_name || ' ' || last_name from public.clients where id = m.client_id) as client,
             (select percentile_cont(0.5) within group (order by h.distance) from public.mileage h
               where h.caregiver_id = m.caregiver_id and h.trip_kind is not distinct from m.trip_kind and h.id <> m.id
                 and h.date between m.date - 120 and m.date) as usual,
             (select count(*) from public.mileage h
               where h.caregiver_id = m.caregiver_id and h.trip_kind is not distinct from m.trip_kind and h.id <> m.id
                 and h.date between m.date - 120 and m.date) as history
        from public.mileage m
        join public.caregivers c on c.id = m.caregiver_id
        left join public.vehicles v on v.id = m.vehicle_id
        left join public.shifts s on s.id = m.shift_id
       where m.date between p_from and p_to)
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'date', t.date, 'kind', t.trip_kind, 'km', t.distance, 'minutes', t.travel_minutes,
      'worker', t.worker, 'caregiver_id', t.caregiver_id, 'client', t.client, 'shift_id', t.shift_id, 'shift_start', t.shift_start,
      'approved', t.approved_at is not null, 'vehicle', coalesce(t.vehicle_type, 'Own car'), 'company', t.vehicle_id is not null,
      'rego', t.rego, 'reimburse', t.reimburse_amount, 'odometer_start', t.odometer_start, 'odometer_end', t.odometer_end,
      'purpose', t.purpose, 'corrected_from', t.corrected_from, 'correction_reason', t.correction_reason,
      'usual', round(t.usual::numeric, 1),
      'flags', to_jsonb(array_remove(array[
        case when t.history >= 3 and t.distance > greatest(3 * t.usual, 30) then 'unusual' end,
        case when t.distance >= 200 then 'long' end,
        case when t.rego_expiry is not null and t.rego_expiry < t.date then 'unregistered' end,
        case when t.corrected_from is not null then 'corrected' end], null))
    ) order by t.date desc, t.created_at desc), '[]') from t);
end $$;

-- ---------------------------------------------------------------------------
-- Timesheets: own-car travel is paid back with the shifts it belongs to.
-- ---------------------------------------------------------------------------
create or replace view public.timesheet_totals with (security_invoker = true) as
select
  ts.id as timesheet_id, ts.caregiver_id, ts.pay_period_id, ts.status,
  coalesce(x.approved_shifts, 0)  as completed_shifts,
  coalesce(x.in_progress, 0)      as in_progress_shifts,
  coalesce(x.pending, 0)          as pending_shifts,
  coalesce(x.approved_hours, 0)   as approved_hours,
  coalesce(x.gross, 0)            as gross_pay_segments,
  coalesce(a.adj, 0)              as adjustments,
  coalesce(x.gross, 0) + coalesce(a.adj, 0) + coalesce(k.pay, 0) as total_gross,
  coalesce(k.km, 0)               as travel_km,
  coalesce(k.pay, 0)              as travel_pay
from public.timesheets ts
join public.pay_periods pp on pp.id = ts.pay_period_id
left join lateral (
  select count(*) filter (where s.approved_at is not null)                              as approved_shifts,
         count(*) filter (where s.status = 'In Progress')                               as in_progress,
         count(*) filter (where s.approved_at is null and s.status = 'Completed')       as pending,
         sum(sw.approved_hours) filter (where s.approved_at is not null)                as approved_hours,
         sum(sw.pay_amount)     filter (where s.approved_at is not null)                as gross
  from public.shift_workers sw join public.shifts s on s.id = sw.shift_id
  where sw.caregiver_id = ts.caregiver_id and not s.deleted
    and s.date between pp.period_start and pp.period_end
    and (s.status <> 'Cancelled' or s.cancel_pay)
) x on true
left join lateral (
  select sum(amount) as adj from public.timesheet_adjustments ta where ta.timesheet_id = ts.id
) a on true
left join lateral (
  select sum(m.distance) as km, sum(m.reimburse_amount) as pay
    from public.mileage m join public.shifts s on s.id = m.shift_id
   where m.caregiver_id = ts.caregiver_id and not s.deleted and s.approved_at is not null
     and s.date between pp.period_start and pp.period_end
) k on true;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function public.trg_shifts_billing() from public, anon, authenticated;
revoke all on function public.trg_shift_workers_billing_guard() from public, anon, authenticated;
revoke all on function public.trg_shift_offers_billing_guard() from public, anon, authenticated;
revoke all on function public.trg_mileage_reimburse() from public, anon, authenticated;
revoke all on function public.set_billing_mode(uuid[], text) from public, anon;
revoke all on function public.plan_house_roster(jsonb) from public, anon;
revoke all on function public.house_check(uuid, date, date) from public, anon;
revoke all on function public.suggest_staff_for(timestamptz, timestamptz, uuid[], boolean, uuid, uuid[], int) from public, anon;
revoke all on function public.set_worker_overtime(uuid, uuid, boolean) from public, anon;
revoke all on function public.log_trip(uuid, text, numeric, text, text, numeric, numeric, int, uuid) from public, anon;
revoke all on function public.correct_trip(uuid, numeric, text) from public, anon;
revoke all on function public.travel_review(date, date) from public, anon;
revoke execute on function public.create_shifts(jsonb) from public, anon;
grant execute on function public.set_billing_mode(uuid[], text) to authenticated;
grant execute on function public.plan_house_roster(jsonb) to authenticated;
grant execute on function public.house_check(uuid, date, date) to authenticated;
grant execute on function public.suggest_staff_for(timestamptz, timestamptz, uuid[], boolean, uuid, uuid[], int) to authenticated;
grant execute on function public.set_worker_overtime(uuid, uuid, boolean) to authenticated;
grant execute on function public.log_trip(uuid, text, numeric, text, text, numeric, numeric, int, uuid) to authenticated;
grant execute on function public.correct_trip(uuid, numeric, text) to authenticated;
grant execute on function public.travel_review(date, date) to authenticated;
grant execute on function public.item_units(text, timestamptz, timestamptz) to authenticated;
grant execute on function public.create_shifts(jsonb) to authenticated, service_role;
