-- Brings two lines of work together. The rostering upgrades (overlaps, overtime, awake time, care cover, split
-- billing, drafts, office shifts) and the later funding, matching and family portal upgrades each redefined some
-- of the same functions, so whichever ran last won. These versions do both jobs. Safe to run more than once.

-- ===========================================================================
-- 1. Overlaps and pay
-- ===========================================================================
-- The account's overlap setting applies again. Family logins get no answer.
create or replace function public.worker_overlap(p_caregiver uuid, p_start timestamptz, p_end timestamptz, p_ignore uuid default null)
returns timestamptz language sql stable security definer set search_path = public as $$
  select s.start_time from public.shift_workers sw join public.shifts s on s.id = sw.shift_id
  where sw.caregiver_id = p_caregiver and not s.deleted and s.status <> 'Cancelled'
    and not s.allow_overlap
    and s.start_time < p_end and s.end_time > p_start
    and (p_ignore is null or s.id <> p_ignore)
    and (auth.uid() is null or public.my_role() is not null)
  order by s.start_time limit 1
$$;
create or replace function public.worker_clash(p_caregiver uuid, p_start timestamptz, p_end timestamptz, p_ignore uuid default null)
returns timestamptz language sql stable security definer set search_path = public as $$
  select case
    when coalesce((select o.allow_staff_overlap from public.organisation o limit 1), false)
      or coalesce(current_setting('carehub.allow_overlap', true), '') = 'on' then null
    else public.worker_overlap(p_caregiver, p_start, p_end, p_ignore) end
$$;

-- Overtime, approved awake time and bonuses count again.
create or replace function public.compute_worker_pay(p_shift uuid, p_caregiver uuid, p_hours numeric)
returns numeric language plpgsql stable security definer set search_path = public as $$
declare
  s public.shifts%rowtype; w public.shift_workers%rowtype; lvl text; st text;
  v_start timestamptz; v_end timestamptz; seg record; rate public.pay_rates; total numeric := 0; raw numeric := 0;
  v_pct numeric; aw record;
begin
  if auth.uid() is not null and public.my_role() is null then return null; end if;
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

-- ===========================================================================
-- 2. Pricing: care cover, billing in parts, attendance and per-client cost codes together
-- ===========================================================================
-- A fixed cost code is counted in its own unit: hours, days, or once.
create or replace function public.price_lines(p_client uuid, p_start timestamptz, p_end timestamptz, p_item text,
                                   p_family text, p_ratio text, p_sleepover boolean)
returns table (item_number text, band text, seg_start timestamptz, seg_end timestamptz, units numeric, bill_rate numeric, problem text)
language plpgsql stable security definer set search_path = public as $$
declare v_region text; v_state text; seg record;
begin
  select cl.price_region, coalesce(cl.state, (select o.state from public.organisation o limit 1))
    into v_region, v_state from public.clients cl where cl.id = p_client;
  if p_sleepover then
    item_number := coalesce(p_item, public.pick_item(p_family, 'any', p_ratio, true));
    band := 'any'; seg_start := p_start; seg_end := p_end; units := 1;
    bill_rate := public.item_rate(item_number, v_region);
    if item_number is null then problem := 'no sleepover price-guide item for ' || coalesce(p_family, 'this shift'); end if;
    return next;
  elsif p_item is not null then
    -- An explicit cost code bills the whole shift under that code (no band splitting).
    item_number := p_item; band := 'fixed'; seg_start := p_start; seg_end := p_end;
    units := public.item_units(p_item, p_start, p_end);
    bill_rate := public.item_rate(p_item, v_region);
    return next;
  else
    for seg in select * from public.band_segments(p_start, p_end, v_state) loop
      item_number := public.pick_item(p_family, seg.band, p_ratio, false);
      band := seg.band; seg_start := seg.seg_start; seg_end := seg.seg_end;
      units := round(extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0, 2);
      bill_rate := public.item_rate(item_number, v_region);
      problem := case when item_number is null then 'no price-guide item for ' || coalesce(p_family, 'no family') || ' / ' || seg.band end;
      return next;
    end loop;
  end if;
end $$;

create or replace function public.resolve_segments(p_shift uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s public.shifts%rowtype; c record; part record; l record; v_warn text; v_unpriced boolean := false; v_from timestamptz; v_to timestamptz;
begin
  select * into s from public.shifts where id = p_shift;
  if not found then return; end if;
  if exists (select 1 from public.shift_segments where shift_id = p_shift and invoice_line_id is not null) then
    raise exception 'shift_invoiced: this shift has already been invoiced and cannot be repriced'
      using errcode = 'P0001';
  end if;
  delete from public.shift_segments where shift_id = p_shift;

  -- Care cover: staff are paid, the client is billed on the billing shift instead.
  if s.billing = 'cover' then
    update public.shifts set pricing_warning = null where id = p_shift and pricing_warning is not null;
    return;
  end if;

  for c in select sc.client_id, b.item_number, coalesce(b.attend_start, s.start_time) as attend_start, coalesce(b.attend_end, s.end_time) as attend_end,
                  not s.is_sleepover and exists (select 1 from public.shift_splits x where x.shift_id = p_shift and x.client_id = sc.client_id) as in_parts
             from public.shift_clients sc
             left join public.shift_billing b on b.shift_id = sc.shift_id and b.client_id = sc.client_id
            where sc.shift_id = p_shift and coalesce(b.attendance, 'present') <> 'absent' loop
    v_unpriced := v_unpriced or (not c.in_parts and c.item_number is null and s.item_number is null and s.support_family is null);
    -- One row for the whole visit, or one for each part it is billed in. A part outside the client's attendance is not billed.
    for part in
      select c.attend_start as a, c.attend_end as b, coalesce(c.item_number, s.item_number) as item, s.support_family as family, s.ratio as ratio where not c.in_parts
      union all
      select greatest(x.start_time, c.attend_start), least(x.end_time, c.attend_end), x.item_number, x.support_family, coalesce(x.ratio, s.ratio)
        from public.shift_splits x where c.in_parts and x.shift_id = p_shift and x.client_id = c.client_id
      order by 1
    loop
      v_from := part.a; v_to := part.b;
      continue when v_to <= v_from;
      for l in select * from public.price_lines(c.client_id, v_from, v_to, part.item, part.family, part.ratio, s.is_sleepover) loop
        if l.problem is not null then
          v_warn := coalesce(v_warn || '; ', '') || l.problem;
          continue;
        end if;
        insert into public.shift_segments (shift_id, client_id, item_number, band, seg_start, seg_end, units, bill_rate)
        values (p_shift, c.client_id, l.item_number, l.band, l.seg_start, l.seg_end, l.units, l.bill_rate);
      end loop;
    end loop;
  end loop;

  if s.kind = 'office' then
    v_warn := null;
  elsif v_unpriced or (s.item_number is null and s.support_family is null
                    and not exists (select 1 from public.shift_segments where shift_id = p_shift)
                    and not exists (select 1 from public.shift_splits where shift_id = p_shift)) then
    v_warn := 'choose a support family or a cost code to price this shift';
  end if;
  update public.shifts set pricing_warning = v_warn where id = p_shift and pricing_warning is distinct from v_warn;
end $$;

-- Care cover bills nobody, so it needs no fund and adds no hours to the client's reports.
create or replace view public.shift_client_cost with (security_invoker = true) as
select sc.shift_id, sc.client_id, s.date as on_date, s.start_time, b.fund_id, s.approved_at is not null as approved,
       coalesce(seg.amount, 0) as support_amount, coalesce(ch.amount, 0) as charges_amount,
       coalesce(seg.amount, 0) + coalesce(ch.amount, 0) as total,
       case when f.pct = 0 or b.attendance = 'absent' then 0
            else round(extract(epoch from (coalesce(b.attend_end, s.end_time) - coalesce(b.attend_start, s.start_time))) / 3600.0, 2) end as hours,
       f.pct as billed_percent
from public.shift_clients sc
join public.shifts s on s.id = sc.shift_id and not s.deleted
left join public.shift_billing b on b.shift_id = sc.shift_id and b.client_id = sc.client_id
cross join lateral (select case when s.billing = 'cover' then 0
                                when s.status <> 'Cancelled' then 100
                                when s.cancel_pay then (select cancellation_billable_percent from public.settings_payroll limit 1)
                                else 0 end as pct) f
left join lateral (select sum(round(g.units * case when f.pct = 100 then g.bill_rate else round(g.bill_rate * f.pct / 100, 2) end, 2)) as amount
                     from public.shift_segments g where g.shift_id = sc.shift_id and g.client_id = sc.client_id) seg on true
left join lateral (select sum(round(c.quantity * c.unit_price, 2)) as amount
                     from public.shift_charges c where c.shift_id = sc.shift_id and c.client_id = sc.client_id and s.status <> 'Cancelled') ch on true;

-- Forecasts understand blocks that start the next day (the morning after a sleepover).
create or replace function public.fund_forecast(p jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  f public.client_funds%rowtype; tz text := public.org_tz(); v_client uuid := (p->>'client_id')::uuid;
  v_ignore uuid[] := case when nullif(p->>'ignore_shift', '') is null then '{}'::uuid[] else array[(p->>'ignore_shift')::uuid] end;
  ends date[]; rooms numeric[]; b jsonb; d date; bi int; i int; s_l timestamp; e_l timestamp;
  cost numeric; hrs numeric; bad int; room numeric; v_balance numeric;
  n int := 0; t_cost numeric := 0; t_hours numeric := 0; unpriced int := 0; early int := 0; late int := 0; short int := 0; runs_out date;
begin
  perform public.require_office();
  select * into f from public.client_funds where id = (p->>'fund_id')::uuid and client_id = v_client;
  if not found then raise exception 'not_found: that fund does not belong to this client'; end if;
  select array_agg(h.ends_on order by h.ends_on), array_agg(h.room order by h.ends_on) into ends, rooms from public.fund_headroom(f.id, v_ignore) h;
  select f.amount - coalesce(sum(amount), 0) into v_balance from public.fund_ledger where fund_id = f.id and not (source_id = any (v_ignore));
  if jsonb_array_length(coalesce(p->'dates', '[]')) * jsonb_array_length(coalesce(p->'blocks', '[]')) > 2000 then
    raise exception 'invalid: too many shifts to forecast at once';
  end if;

  for d in select x::date from jsonb_array_elements_text(coalesce(p->'dates', '[]')) x order by 1 loop
    for bi in 0 .. jsonb_array_length(coalesce(p->'blocks', '[]')) - 1 loop
      b := p->'blocks'->bi;
      continue when nullif(b->>'start_time', '') is null or nullif(b->>'end_time', '') is null;
      s_l := d + case when coalesce((b->>'next_day')::boolean, false) then 1 else 0 end + (b->>'start_time')::time;
      e_l := s_l::date + (b->>'end_time')::time;
      if e_l <= s_l then e_l := e_l + interval '1 day'; end if;
      if coalesce((p->>'absent')::boolean, false) then
        cost := 0; bad := 0;
      else
        select coalesce(sum(round(l.units * l.bill_rate, 2)), 0), count(*) filter (where l.problem is not null) into cost, bad
          from public.price_lines(v_client, s_l at time zone tz, e_l at time zone tz, nullif(b->>'item_number', ''),
                 coalesce(nullif(b->>'support_family', ''), nullif(p->>'support_family', '')), coalesce(p->>'ratio', '1:1'),
                 coalesce((b->>'is_sleepover')::boolean, false)) l;
      end if;
      cost := cost + coalesce((p->>'extra')::numeric, 0);
      hrs := extract(epoch from ((e_l at time zone tz) - (s_l at time zone tz))) / 3600.0;
      n := n + 1; t_cost := t_cost + cost; t_hours := t_hours + hrs;
      if bad > 0 then unpriced := unpriced + 1; end if;
      if s_l::date < f.starts_on then early := early + 1;
      elsif s_l::date > f.expires_on then late := late + 1;
      else
        select min(rooms[j]) into room from generate_subscripts(ends, 1) j where ends[j] >= s_l::date;
        if cost > room then
          short := short + 1; runs_out := coalesce(runs_out, d);
        else
          for i in 1 .. cardinality(ends) loop if ends[i] >= d then rooms[i] := rooms[i] - cost; end if; end loop;
        end if;
      end if;
    end loop;
  end loop;
  return jsonb_build_object('count', n, 'hours', round(t_hours, 2), 'cost', t_cost, 'balance', v_balance, 'after', v_balance - t_cost,
    'expires_on', f.expires_on, 'unpriced', unpriced, 'before_start', early, 'after_expiry', late, 'short', short, 'runs_out_on', runs_out);
end $$;

-- ===========================================================================
-- 3. Matching: people already booked always show as booked, and weekly hour limits count
-- ===========================================================================
drop function if exists public.match_staff(uuid[], timestamptz[], timestamptz[], uuid, uuid);
create function public.match_staff(p_clients uuid[], p_starts timestamptz[], p_ends timestamptz[], p_shift uuid default null, p_site uuid default null)
returns table (caregiver_id uuid, name text, avatar_url text, percent int, met text[], missing text[], clashes int, leave_days int,
               unavailable boolean, on_team boolean, past_shifts int, hours_this_week numeric, distance_km numeric, over_hours boolean)
language plpgsql stable security definer set search_path = public as $$
declare v_tz text := public.org_tz(); v_last date; v_week timestamptz;
begin
  perform public.require_office();
  if cardinality(p_starts) is distinct from cardinality(p_ends) or coalesce(cardinality(p_starts), 0) not between 1 and 400 then
    raise exception 'invalid: choose when the shift is first';
  end if;
  select max(e at time zone v_tz)::date into v_last from unnest(p_ends) e;
  select (date_trunc('week', min(s) at time zone v_tz)) at time zone v_tz into v_week from unnest(p_starts) s;
  return query
  with times as (select * from unnest(p_starts, p_ends) t(a, b)), found as (
    select c.id, c.name as cname, coalesce(p.avatar_url, c.profile_picture_url) as pic, r.percent as pct, r.met as ok, r.missing as gaps,
      (select count(*)::int from times t where public.worker_overlap(c.id, t.a, t.b, p_shift) is not null) as busy,
      (select count(*)::int from times t where exists (select 1 from public.time_off_requests o where o.caregiver_id = c.id and o.status = 'Approved'
          and (t.a at time zone v_tz)::date <= o.end_date and ((t.b - interval '1 minute') at time zone v_tz)::date >= o.start_date)) as away,
      c.availability = 'Unavailable' as off,
      exists (select 1 from public.client_caregivers cc where cc.caregiver_id = c.id and cc.client_id = any (p_clients) and cc.unassigned_at is null) as team,
      (select count(distinct s.id)::int from public.shift_workers sw join public.shifts s on s.id = sw.shift_id join public.shift_clients sc on sc.shift_id = s.id
        where sw.caregiver_id = c.id and sc.client_id = any (p_clients) and not s.deleted and s.status = 'Completed') as past,
      coalesce((select round(sum(extract(epoch from (s.end_time - s.start_time)) / 3600.0)::numeric, 1) from public.shift_workers sw join public.shifts s on s.id = sw.shift_id
        where sw.caregiver_id = c.id and not s.deleted and s.status <> 'Cancelled' and s.start_time >= v_week and s.start_time < v_week + interval '7 days'), 0) as hrs,
      public.staff_distance_km(c.id, p_clients[1], p_site) as km, c.max_weekly_hours as cap,
      coalesce((select sum(extract(epoch from (t.b - t.a)) / 3600.0) from times t where t.a < v_week + interval '7 days'), 0) as extra
    from public.caregivers c join public.requirement_match(p_clients, v_last) r on r.caregiver_id = c.id
      left join public.profiles p on p.id = c.user_id
    where coalesce(p.active, true) and c.contract_status = 'Active'
      and not exists (select 1 from public.client_excluded_staff x where x.caregiver_id = c.id and x.client_id = any (p_clients))
      and (p_shift is null or not exists (select 1 from public.shift_workers sw where sw.shift_id = p_shift and sw.caregiver_id = c.id))
  )
  select f.id, f.cname, f.pic, f.pct, f.ok, f.gaps, f.busy, f.away, f.off, f.team, f.past, f.hrs, f.km,
         coalesce(f.hrs + f.extra > f.cap, false) from found f
   order by f.pct desc, (f.busy + f.away > 0 or f.off or coalesce(f.hrs + f.extra > f.cap, false)), f.busy + f.away,
            (case when f.team then 100 else 0 end) + least(f.past, 10) * 3 - least(f.hrs, 40) * 0.5 desc, f.cname;
end $$;
revoke execute on function public.match_staff(uuid[], timestamptz[], timestamptz[], uuid, uuid) from public, anon;
grant execute on function public.match_staff(uuid[], timestamptz[], timestamptz[], uuid, uuid) to authenticated;

create or replace function public.suggest_staff(p_shift uuid, p_limit int default 10)
returns table (caregiver_id uuid, name text, avatar_url text, on_team boolean, past_shifts int, hours_this_week numeric, score numeric, reasons text[])
language plpgsql stable security definer set search_path = public as $$
declare s public.shifts%rowtype;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift;
  if not found then raise exception 'not_found: shift does not exist'; end if;
  if s.billing = 'billing' then return; end if; -- nobody works a billing shift
  return query
    select m.caregiver_id, m.name, m.avatar_url, m.on_team, m.past_shifts, m.hours_this_week,
           round(m.percent + (case when m.on_team then 100 else 0 end) + least(m.past_shifts, 10) * 3 - least(m.hours_this_week, 40) * 0.5, 1),
           array_remove(array[
             case when cardinality(m.missing) > 0 then 'Missing ' || array_to_string(m.missing, ', ') when cardinality(m.met) > 0 then 'Meets every requirement' end,
             case when m.on_team then 'On the client''s team' end,
             case when m.past_shifts > 0 then 'Worked with this client ' || m.past_shifts || case when m.past_shifts = 1 then ' time' else ' times' end end,
             m.hours_this_week || ' h rostered this week'], null)
      from public.match_staff(array(select sc.client_id from public.shift_clients sc where sc.shift_id = p_shift order by sc.client_id <> s.client_id),
                              array[s.start_time], array[s.end_time], p_shift, s.site_id) m
     where m.clashes = 0 and m.leave_days = 0 and not m.over_hours
     limit greatest(1, least(p_limit, 50));
end $$;

-- A draft is never an open shift.
create or replace function public.posting_visible(p_shift uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.shifts s left join public.shift_postings p on p.shift_id = s.id
    where s.id = p_shift and s.published and not s.deleted and s.status = 'Scheduled' and s.start_time > now()
      and ((s.caregiver_id is null and s.shift_publish_state = 'offered') or (s.caregiver_id is not null and coalesce(p.waitlist, false)))
      and public.posting_open_to(s.id, public.current_caregiver_id()))
$$;

-- Only people who are free are told about an open shift, even where double booking is allowed.
create or replace function public.post_shifts(p_shifts uuid[], p jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = public as $$
declare ids uuid[]; told int; km int := nullif(p->>'max_km', '')::int;
begin
  perform public.require_office();
  ids := array(select id from public.shifts where id = any (p_shifts) and caregiver_id is null and status = 'Scheduled' and not deleted and start_time > now() for update);
  if cardinality(ids) = 0 then raise exception 'invalid: only an unassigned shift that has not started can be offered'; end if;
  insert into public.shift_postings (shift_id, match_mode, approval, audience, max_km, waitlist, posted_by)
    select i, coalesce(p->>'match_mode', (select match_default from public.organisation limit 1), 'none'), coalesce(p->>'approval', 'auto'),
           coalesce(p->>'audience', 'all'), km, coalesce((p->>'waitlist')::boolean, false), auth.uid() from unnest(ids) i
  on conflict (shift_id) do update set match_mode = excluded.match_mode, approval = excluded.approval, audience = excluded.audience, max_km = excluded.max_km,
    waitlist = excluded.waitlist, posted_by = excluded.posted_by, posted_at = now();
  insert into public.shift_offers (shift_id, offered_by) select id, auth.uid() from public.shifts where id = any (ids) and shift_publish_state is distinct from 'offered';
  -- Only people who can take it are told, once each however many shifts are posted.
  with fits as (
    select c.user_id, s.id, s.start_time from public.shifts s cross join public.caregivers c join public.profiles u on u.id = c.user_id and u.active
     where s.id = any (ids) and s.shift_publish_state is distinct from 'offered' and c.contract_status = 'Active'
       and public.posting_open_to(s.id, c.id) and public.worker_overlap(c.id, s.start_time, s.end_time, s.id) is null
  ), sent as (
    insert into public.notifications (user_id, title, message, type, data)
    select user_id, case when count(*) = 1 then 'Open shift' else count(*) || ' open shifts' end,
           case when count(*) = 1 then to_char(min(start_time) at time zone public.org_tz(), 'Dy DD Mon HH24:MI') || '. Open the app to ask for it.'
                else 'From ' || to_char(min(start_time) at time zone public.org_tz(), 'Dy DD Mon') || '. Open the app to see them.' end,
           'shift', jsonb_build_object('shift_id', min(id::text)) from fits group by user_id returning 1)
  select count(*) into told from sent;
  update public.shifts set shift_publish_state = 'offered' where id = any (ids);
  perform public.log_activity(i, 'shift_offered', null, p) from unnest(ids) i;
  return jsonb_build_object('posted', cardinality(ids), 'told', told);
end $$;

-- ===========================================================================
-- 4. Family portal: drafts and billing-only shifts are office business
-- ===========================================================================
create or replace function public.trg_family_shift_changed()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record; v_off boolean := new.deleted or new.status = 'Cancelled'; n int;
begin
  if old.deleted or old.status = 'Cancelled' or new.end_time <= now() or not new.published or new.billing = 'billing' then return null; end if;
  if not v_off and new.start_time = old.start_time and new.end_time = old.end_time then return null; end if;
  for r in select l.contact_id, l.client_id, c.first_name, f.user_id from public.shift_clients sc join public.family_links l on l.client_id = sc.client_id
             join public.clients c on c.id = l.client_id and c.archived_at is null join public.family_contacts f on f.id = l.contact_id
            where sc.shift_id = new.id and l.contact_id::text is distinct from current_setting('carehub.family_request', true) loop
    -- Many visits changed in one go become one notification.
    update public.notifications set data = data || jsonb_build_object('count', coalesce((data->>'count')::int, 1) + 1),
           title = coalesce((data->>'count')::int, 1) + 1 || ' visits changed', message = 'Several of ' || r.first_name || '''s visits were changed or cancelled. See the schedule.'
     where user_id = r.user_id and type = 'visit_changed' and "timestamp" = now() and data->>'client_id' = r.client_id::text;
    get diagnostics n = row_count;
    if n = 0 then
      perform public.tell_family(r.contact_id, 'visit_changed', case when v_off then 'Visit cancelled' else 'Visit time changed' end,
        r.first_name || ': ' || public.family_when(old.start_time, old.end_time) || case when v_off then ' will not go ahead.' else ' is now ' || public.family_when(new.start_time, new.end_time) || '.' end,
        jsonb_build_object('shift_id', new.id, 'client_id', r.client_id));
    end if;
  end loop;
  return null;
end $$;
create or replace function public.portal_home()
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.family_contacts%rowtype; r record;
begin
  select * into me from public.family_contacts where user_id = auth.uid() and active;
  if not found then return null; end if;
  update public.family_contacts set last_seen_at = now() where id = me.id and (last_seen_at is null or last_seen_at < now() - interval '5 minutes');
  for r in
    with due as (
      insert into public.family_reminders (contact_id, shift_id)
      select distinct me.id, s.id from public.family_links l join public.clients c on c.id = l.client_id and c.archived_at is null join public.shift_clients sc on sc.client_id = l.client_id
        join public.shifts s on s.id = sc.shift_id where l.contact_id = me.id and not s.deleted and s.published and s.billing <> 'billing' and s.status = 'Scheduled' and s.start_time between now() and now() + interval '3 days'
      on conflict do nothing returning shift_id)
    select s.id, s.start_time, s.end_time, c.id as client_id, c.first_name from due join public.shifts s on s.id = due.shift_id join public.shift_clients sc on sc.shift_id = s.id
      join public.family_links l on l.client_id = sc.client_id and l.contact_id = me.id join public.clients c on c.id = sc.client_id order by s.start_time
  loop
    perform public.tell_family(me.id, 'visit_upcoming', 'Visit coming up', r.first_name || ': ' || public.family_when(r.start_time, r.end_time), jsonb_build_object('shift_id', r.id, 'client_id', r.client_id));
  end loop;
  return jsonb_build_object(
    'me', jsonb_build_object('id', me.id, 'email', me.email, 'full_name', me.full_name, 'phone', me.phone, 'address', me.address, 'unit', me.unit, 'avatar_url', me.avatar_url, 'muted', to_jsonb(me.muted)),
    'org', (select jsonb_build_object('name', name, 'logo_url', logo_url, 'brand_color', brand_color, 'accent_color', accent_color, 'timezone', timezone, 'currency', currency, 'phone', phone, 'email', email) from public.organisation limit 1),
    'clients', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'photo', c.profile_picture_url, 'address', c.address,
        'relationship', l.relationship, 'see_notes', l.see_notes, 'see_files', l.see_files, 'see_goals', l.see_goals, 'can_request', l.can_request) order by c.first_name, c.last_name)
      from public.family_links l join public.clients c on c.id = l.client_id and c.archived_at is null where l.contact_id = me.id), '[]'),
    'shift_types', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'colour', colour) order by sort, name) from public.shift_types where active), '[]'),
    'unread', (select count(*) from public.notifications where user_id = auth.uid() and not read));
end $$;
create or replace function public.family_visit(p_shift uuid, p_client uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', s.id, 'start_time', s.start_time, 'end_time', s.end_time, 'type', t.name, 'colour', t.colour, 'type_id', t.id, 'repeats', s.series_id is not null,
    'state', case when s.status = 'Cancelled' then 'cancelled' when s.status = 'Completed' then 'done' when s.status = 'In Progress' then 'now' when s.end_time < now() then 'unconfirmed' else 'upcoming' end,
    'address', coalesce(s.address, case when s.use_site_address or s.site_id is null then nullif(concat_ws(', ', g.name, g.address), '') end, c.address), 'dropoff', s.dropoff_address,
    'shared', (select count(*) > 1 from public.shift_clients x where x.shift_id = s.id),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'photo', coalesce(p.avatar_url, w.profile_picture_url)) order by (sw.role = 'primary') desc, w.name)
        from public.shift_workers sw join public.caregivers w on w.id = sw.caregiver_id left join public.profiles p on p.id = w.user_id where sw.shift_id = s.id), '[]'),
    -- A shared visit's tasks may be about someone else, so they are left out.
    'tasks', case when (select count(*) from public.shift_clients x where x.shift_id = s.id) = 1 then coalesce((select jsonb_agg(jsonb_build_object('label', k.label, 'mandatory', k.mandatory, 'done', k.done_at is not null) order by k.sort, k.label) from public.shift_tasks k where k.shift_id = s.id), '[]') else '[]' end,
    'notes', case when public.family_can(p_client, 'notes') then coalesce((select jsonb_agg(jsonb_build_object('text', n.note, 'at', n."timestamp", 'by', w.name) order by n."timestamp")
        from public.shift_notes n left join public.caregivers w on w.id = n.caregiver_id where n.shift_id = s.id and n.client_id = p_client and n.category <> 'handover'), '[]') else '[]' end,
    'files', case when public.family_can(p_client, 'files') then coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'path', f.path, 'name', f.name, 'mime', f.mime) order by f.created_at)
        from public.visit_files f where f.shift_id = s.id and f.client_id = p_client), '[]') else '[]' end,
    'thanked', coalesce((select h.given from public.visit_thanks h where h.shift_id = s.id and h.contact_id = public.current_family_id()), false),
    'request', (select jsonb_build_object('id', q.id, 'kind', q.kind) from public.service_requests q where q.shift_id = s.id and q.client_id = p_client and q.state = 'pending' and q.kind in ('change', 'cancel') limit 1))
    from public.shifts s join public.clients c on c.id = p_client left join public.shift_types t on t.id = s.shift_type_id left join public.sites g on g.id = s.site_id
   where s.id = p_shift and not s.deleted and s.published and s.billing <> 'billing' and exists (select 1 from public.shift_clients x where x.shift_id = s.id and x.client_id = p_client)
$$;
create or replace function public.portal_visits(p_client uuid, p_from timestamptz default null, p_to timestamptz default null, p_before uuid default null, p_limit int default 20)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b timestamptz;
begin
  perform public.require_family(p_client);
  select start_time into b from public.shifts where id = p_before;
  return coalesce((select jsonb_agg(public.family_visit(x.id, p_client) order by x.start_time desc, x.id desc) from (
    select s.id, s.start_time from public.shift_clients sc join public.shifts s on s.id = sc.shift_id
     where sc.client_id = p_client and not s.deleted and s.published and s.billing <> 'billing' and (p_from is null or s.start_time >= p_from) and (p_to is null or s.start_time < p_to)
       and (b is null or (s.start_time, s.id) < (b, p_before))
     order by s.start_time desc, s.id desc limit least(greatest(p_limit, 1), 400)) x), '[]');
end $$;
create or replace function public.portal_staff(p_client uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_family(p_client);
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.visits desc, x.name) from (
    select w.id, w.name, coalesce(p.avatar_url, w.profile_picture_url) as photo, w.about, w.experience, to_jsonb(w.skills) as skills, coalesce(to_jsonb(m.languages), '[]') as languages,
      (select count(*)::int from public.shift_workers sw join public.shifts s on s.id = sw.shift_id join public.shift_clients sc on sc.shift_id = s.id
        where sw.caregiver_id = w.id and sc.client_id = p_client and not s.deleted and s.status = 'Completed') as visits,
      (select min(s.start_time) from public.shift_workers sw join public.shifts s on s.id = sw.shift_id join public.shift_clients sc on sc.shift_id = s.id
        where sw.caregiver_id = w.id and sc.client_id = p_client and not s.deleted and s.published and s.status = 'Scheduled' and s.start_time > now()) as next_visit
    from public.caregivers w left join public.profiles p on p.id = w.user_id left join public.staff_match_profiles m on m.caregiver_id = w.id
    where w.contract_status = 'Active' and coalesce(p.active, true)
      and not exists (select 1 from public.client_excluded_staff e where e.client_id = p_client and e.caregiver_id = w.id)
      and (exists (select 1 from public.client_caregivers cc where cc.client_id = p_client and cc.caregiver_id = w.id and cc.unassigned_at is null)
        or exists (select 1 from public.shift_workers sw join public.shifts s on s.id = sw.shift_id join public.shift_clients sc on sc.shift_id = s.id
             where sw.caregiver_id = w.id and sc.client_id = p_client and not s.deleted and s.published and s.status <> 'Cancelled' and s.start_time > now() - interval '180 days'))) x), '[]');
end $$;
create or replace function public.portal_request(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_client uuid := (p->>'client_id')::uuid; me uuid := public.require_family((p->>'client_id')::uuid, 'requests');
  tz text := public.org_tz(); k text := p->>'kind'; s public.shifts%rowtype; v_note text := nullif(trim(p->>'note'), '');
  a timestamptz; b timestamptz; v_type uuid := nullif(p->>'shift_type_id', '')::uuid; v_cg uuid := nullif(p->>'caregiver_id', '')::uuid;
  v_addr text := nullif(trim(p->>'address'), ''); v_tasks jsonb; ch jsonb := '[]'; v_old text; v_id uuid; v_who text; v_name text;
begin
  if k not in ('new', 'change', 'cancel', 'message') then raise exception 'invalid: unknown request'; end if;
  if (select count(*) from public.service_requests where contact_id = me and state = 'pending') >= 20 then raise exception 'invalid: you have 20 requests waiting. Your provider needs to answer some first.'; end if;
  if nullif(p->>'shift_id', '') is not null then
    select * into s from public.shifts where id = (p->>'shift_id')::uuid and not deleted and published and billing <> 'billing' and exists (select 1 from public.shift_clients where shift_id = (p->>'shift_id')::uuid and client_id = v_client);
    if not found then raise exception 'not_found: that visit no longer exists'; end if;
  end if;
  if k in ('change', 'cancel') then
    if s.id is null then raise exception 'invalid: choose a visit'; end if;
    if s.status = 'Cancelled' then raise exception 'invalid: this visit is already cancelled'; end if;
    if s.start_time <= now() or s.status in ('In Progress', 'Completed') then raise exception 'invalid: this visit has already started. Call your provider instead.'; end if;
    if exists (select 1 from public.service_requests where shift_id = s.id and client_id = v_client and state = 'pending' and kind in ('change', 'cancel')) then
      raise exception 'invalid: a request about this visit is already waiting for an answer';
    end if;
  end if;
  if k = 'cancel' and v_note is null then raise exception 'invalid: say why you want to cancel'; end if;
  if k = 'message' and v_note is null then raise exception 'invalid: write a message first'; end if;

  if k in ('new', 'change') then
    if coalesce(p->>'date', '') = '' or coalesce(p->>'start', '') = '' or coalesce(p->>'end', '') = '' then raise exception 'invalid: choose a date, a start and an end'; end if;
    a := ((p->>'date')::date + (p->>'start')::time) at time zone tz;
    b := ((p->>'date')::date + case when coalesce((p->>'next_day')::boolean, false) then 1 else 0 end + (p->>'end')::time) at time zone tz;
    if b <= a then raise exception 'invalid: the end must be after the start'; end if;
    if b - a > interval '24 hours' then raise exception 'invalid: a visit can be up to 24 hours'; end if;
    if a <= now() then raise exception 'invalid: choose a time in the future'; end if;
    if a > now() + interval '1 year' then raise exception 'invalid: choose a date within the next year'; end if;
    if v_type is not null and not exists (select 1 from public.shift_types where id = v_type and active) then raise exception 'invalid: choose a type from the list'; end if;
    if v_cg is not null and not exists (select 1 from jsonb_array_elements(public.portal_staff(v_client)) x where x->>'id' = v_cg::text) then raise exception 'invalid: choose someone from the team'; end if;
    if exists (select 1 from public.shift_clients sc join public.shifts x on x.id = sc.shift_id where sc.client_id = v_client and not x.deleted and x.published and x.billing <> 'billing' and x.status <> 'Cancelled' and x.id is distinct from s.id and x.start_time < b and x.end_time > a) then
      raise exception 'overlap: there is already a visit at that time';
    end if;
    if p ? 'tasks' then
      if jsonb_typeof(p->'tasks') <> 'array' or jsonb_array_length(p->'tasks') > 20 then raise exception 'invalid: add up to 20 tasks'; end if;
      select coalesce(jsonb_agg(jsonb_build_object('label', left(trim(x->>'label'), 200), 'mandatory', coalesce((x->>'mandatory')::boolean, false))), '[]') into v_tasks
        from jsonb_array_elements(p->'tasks') x where trim(coalesce(x->>'label', '')) <> '';
    end if;
  end if;

  if k = 'change' then
    if a <> s.start_time or b <> s.end_time then ch := ch || jsonb_build_object('field', 'Time', 'from', public.family_when(s.start_time, s.end_time), 'to', public.family_when(a, b)); else a := null; b := null; end if;
    if v_type is distinct from s.shift_type_id and v_type is not null then
      ch := ch || jsonb_build_object('field', 'Type', 'from', (select name from public.shift_types where id = s.shift_type_id), 'to', (select name from public.shift_types where id = v_type));
    else v_type := null; end if;
    if v_cg is not null and not exists (select 1 from public.shift_workers where shift_id = s.id and caregiver_id = v_cg) then
      ch := ch || jsonb_build_object('field', 'Staff', 'from', (select string_agg(w.name, ', ') from public.shift_workers sw join public.caregivers w on w.id = sw.caregiver_id where sw.shift_id = s.id), 'to', (select name from public.caregivers where id = v_cg));
    else v_cg := null; end if;
    v_old := public.family_visit(s.id, v_client)->>'address';
    if v_addr is distinct from v_old and v_addr is not null then ch := ch || jsonb_build_object('field', 'Address', 'from', v_old, 'to', v_addr); else v_addr := null; end if;
    if v_tasks is not null then
      if (select count(*) from public.shift_clients where shift_id = s.id) > 1 then v_tasks := null;
      else
        select string_agg(k.label || case when k.mandatory then ' (required)' else '' end, ', ' order by k.label) into v_old from public.shift_tasks k where k.shift_id = s.id;
        select string_agg((x->>'label') || case when (x->>'mandatory')::boolean then ' (required)' else '' end, ', ' order by x->>'label') into v_who from jsonb_array_elements(v_tasks) x;
        if v_old is distinct from v_who then ch := ch || jsonb_build_object('field', 'Tasks', 'from', v_old, 'to', v_who); else v_tasks := null; end if;
      end if;
    end if;
    if jsonb_array_length(ch) = 0 then raise exception 'invalid: nothing is different yet'; end if;
  end if;

  select full_name into v_who from public.family_contacts where id = me;
  insert into public.service_requests (client_id, contact_id, contact_name, kind, shift_id, shift_type_id, caregiver_id, start_time, end_time, address, tasks, note, changes)
  values (v_client, me, v_who, k, s.id, v_type, v_cg, a, b, v_addr, v_tasks, v_note, ch) returning id into v_id;
  select first_name || ' ' || last_name into v_name from public.clients where id = v_client;
  insert into public.notifications (user_id, title, message, type, data)
  select u.id, case k when 'new' then 'New visit requested' when 'change' then 'Change requested' when 'cancel' then 'Cancellation requested' else 'Message from family' end,
         v_who || case k when 'new' then ' asked for a visit for ' when 'change' then ' asked to change a visit for ' when 'cancel' then ' asked to cancel a visit for ' else ' wrote about ' end || v_name
           || case when coalesce(a, s.start_time) is null then '.' else ': ' || public.family_when(coalesce(a, s.start_time), coalesce(b, s.end_time)) || '.' end,
         'service_request', jsonb_build_object('request_id', v_id)
    from public.profiles u where u.active and u.role in ('admin', 'manager', 'office');
  return v_id;
exception when unique_violation then raise exception 'invalid: a request about this visit is already waiting for an answer';
end $$;
-- A visit the family asked for goes straight onto the roster, as approved staff requests do.
create or replace function public.decide_request(p_request uuid, p_accept boolean, p_reply text default null, p_apply boolean default true)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  q public.service_requests%rowtype; s public.shifts%rowtype; last public.shifts%rowtype; tz text := public.org_tz(); v_reply text := nullif(trim(p_reply), '');
  v_shift uuid; n int; w uuid; v_days int;
begin
  perform public.require_office();
  select * into q from public.service_requests where id = p_request for update;
  if not found or q.state <> 'pending' then raise exception 'not_found: this request was withdrawn or already answered'; end if;
  if (q.kind = 'message' or not p_accept) and v_reply is null then raise exception 'invalid: write a reply so the family knows'; end if;
  v_shift := q.shift_id;
  perform set_config('carehub.family_request', coalesce(q.contact_id::text, ''), true);
  if p_accept and p_apply and q.kind <> 'message' then
    v_days := (q.end_time at time zone tz)::date - (q.start_time at time zone tz)::date;
    if q.kind = 'new' then
      -- Charged the way this client's latest visit of the same type was.
      select x.* into last from public.shifts x join public.shift_clients sc on sc.shift_id = x.id where sc.client_id = q.client_id and not x.deleted and x.item_number is not null
         and (select count(*) from public.shift_clients c2 where c2.shift_id = x.id) = 1 order by (x.shift_type_id is not distinct from q.shift_type_id) desc, x.start_time desc limit 1;
      perform set_config('carehub.publish_now', '1', true);
      v_shift := (public.create_shifts(jsonb_strip_nulls(jsonb_build_object('client_ids', jsonb_build_array(q.client_id), 'worker_ids', case when q.caregiver_id is null then '[]' else jsonb_build_array(q.caregiver_id) end,
        'date', (q.start_time at time zone tz)::date, 'blocks', jsonb_build_array(jsonb_build_object('start_time', to_char(q.start_time at time zone tz, 'HH24:MI'), 'end_time', to_char(q.end_time at time zone tz, 'HH24:MI'))),
        'ratio', '1:1', 'support_family', last.support_family, 'item_number', case when last.support_family is null then last.item_number end, 'service_type', last.service_type)))->'shift_ids'->>0)::uuid;
      perform set_config('carehub.publish_now', '', true);
      perform public.set_shift_details(array[v_shift], jsonb_strip_nulls(jsonb_build_object('shift_type_id', q.shift_type_id, 'address', q.address, 'tasks', q.tasks, 'notes', q.note)));
    else
      select * into s from public.shifts where id = q.shift_id for update;
      if s.id is null or s.deleted or s.status = 'Cancelled' then raise exception 'not_found: the visit is no longer on the schedule. Decline this request or mark it as done.'; end if;
      select count(*) into n from public.shift_clients where shift_id = s.id;
      if q.kind = 'cancel' then
        if n > 1 then perform public.remove_shift_client(s.id, q.client_id);
        elsif public.cancel_shifts(array[s.id], q.note, false, 'client', null, true) = 0 then raise exception 'invalid: the visit has started or is approved, so it cannot be cancelled'; end if;
      else
        if n > 1 then raise exception 'shared: other clients are on this shift too. Make the change in the schedule, then mark this as done.'; end if;
        if q.start_time is not null then
          if q.caregiver_id is not null then delete from public.shift_workers where shift_id = s.id and caregiver_id <> q.caregiver_id and clock_in_time is null; end if;
          perform public.reschedule_shift(s.id, to_char(q.start_time at time zone tz, 'HH24:MI'), to_char(q.end_time at time zone tz, 'HH24:MI'), 'this', (q.start_time at time zone tz)::date);
        end if;
        if q.caregiver_id is not null then
          for w in select caregiver_id from public.shift_workers where shift_id = s.id and caregiver_id <> q.caregiver_id loop perform public.remove_shift_worker(s.id, w); end loop;
          if not exists (select 1 from public.shift_workers where shift_id = s.id and caregiver_id = q.caregiver_id) then perform public.add_shift_worker(s.id, q.caregiver_id, 'this', 'primary'); end if;
        end if;
        perform public.set_shift_details(array[s.id], jsonb_strip_nulls(jsonb_build_object('shift_type_id', q.shift_type_id, 'address', q.address, 'tasks', q.tasks)));
      end if;
    end if;
  end if;
  update public.service_requests set state = case when p_accept then 'approved' else 'declined' end, reply = v_reply, decided_by = auth.uid(), decided_at = now(), shift_id = v_shift where id = q.id;
  if q.contact_id is not null then
    perform public.tell_family(q.contact_id, 'request_update', case when q.kind = 'message' then 'Your provider replied' when p_accept then 'Request approved' else 'Request declined' end,
      case q.kind when 'new' then 'Visit on ' || public.family_when(q.start_time, q.end_time) when 'change' then 'Your change to a visit' when 'cancel' then 'Your cancellation' else 'About your message' end
        || case when v_reply is null then '.' else ': ' || v_reply end, jsonb_strip_nulls(jsonb_build_object('request_id', q.id, 'client_id', q.client_id, 'shift_id', case when p_accept and not (q.kind = 'cancel') then v_shift end)));
  end if;
  perform set_config('carehub.family_request', '', true);
  return v_shift;
end $$;

-- Open chat channels are for staff; family logins could see their names.
alter policy chat_channels_read on public.chat_channels
  using (public.is_channel_member(id) or (kind = 'channel' and not is_private and (select public.my_role()) is not null));

-- Tell the API about the changed functions straight away.
notify pgrst, 'reload schema';
