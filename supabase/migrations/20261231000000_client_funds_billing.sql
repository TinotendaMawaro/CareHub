-- Client funds and the client billing report.
--
-- Money is still derived, never stored twice: a shift's cost comes from its billing lines and
-- charges, exactly as the invoice will show it, and a fund's balance is its amount less whatever
-- is booked against it. price_lines() is the one place a shift is priced, so a forecast, the
-- shift itself and the invoice always agree.

-- ---------------------------------------------------------------------------
-- Funds, optionally released in periods (NDIS funding periods). Unspent money rolls forward.
-- ---------------------------------------------------------------------------
create table public.client_funds (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients on delete cascade,
  name        text not null check (length(trim(name)) between 1 and 80),
  starts_on   date not null,
  expires_on  date not null,
  amount      numeric(12,2) not null check (amount >= 0),
  is_default  boolean not null default false,
  created_by  uuid references auth.users on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  check (expires_on >= starts_on)
);
create unique index client_funds_name_idx on public.client_funds (client_id, lower(trim(name)), starts_on, expires_on);
create unique index client_funds_one_default on public.client_funds (client_id) where is_default;

create table public.client_fund_periods (
  fund_id    uuid not null references public.client_funds on delete cascade,
  starts_on  date not null,
  ends_on    date not null check (ends_on >= starts_on),
  amount     numeric(12,2) not null check (amount >= 0),
  primary key (fund_id, starts_on)
);

-- ---------------------------------------------------------------------------
-- How one client is billed for one shift. Office only, so staff never see it.
-- ---------------------------------------------------------------------------
create table public.shift_billing (
  shift_id     uuid not null,
  client_id    uuid not null,
  fund_id      uuid references public.client_funds on delete set null,
  item_number  text references public.support_items(item_number) on update cascade,
  attendance   text not null default 'present' check (attendance in ('present', 'absent_billed', 'absent')),
  attend_start timestamptz,
  attend_end   timestamptz,
  comment      text check (char_length(comment) <= 1000),
  primary key (shift_id, client_id),
  foreign key (shift_id, client_id) references public.shift_clients(shift_id, client_id) on delete cascade,
  check ((attend_start is null) = (attend_end is null) and (attend_end is null or attend_end > attend_start))
);
create index shift_billing_fund_idx on public.shift_billing (fund_id) where fund_id is not null;

-- Travel, transport and expenses are charges like any other, one of each per client and shift.
alter table public.shift_charges
  alter column item_number drop not null,
  add column kind text not null default 'other' check (kind in ('other', 'travel_km', 'transport_km', 'travel_time', 'expense'));
create unique index shift_charges_kind_idx on public.shift_charges (shift_id, client_id, kind) where kind <> 'other';
create index shift_charges_client_idx on public.shift_charges (client_id);

-- ---------------------------------------------------------------------------
-- Billing that is not tied to a shift: fixed amounts (weekly SIL) and one-off billable tasks.
-- ---------------------------------------------------------------------------
create table public.client_billing_items (
  id              uuid primary key default gen_random_uuid(),
  series_id       uuid,
  client_id       uuid not null references public.clients on delete cascade,
  kind            text not null check (kind in ('fixed', 'task')),
  due_on          date not null,
  frequency       text not null default 'once' check (frequency in ('once', 'weekly', 'fortnightly', 'monthly')),
  description     text not null check (length(trim(description)) between 1 and 200),
  item_number     text references public.support_items(item_number) on update cascade,
  quantity        numeric(8,2) not null default 1 check (quantity > 0),
  unit_price      numeric(10,2) not null check (unit_price >= 0),
  amount          numeric(12,2) generated always as (round(quantity * unit_price, 2)) stored,
  caregiver_id    uuid references public.caregivers on delete set null,
  fund_id         uuid references public.client_funds on delete set null,
  status          text not null default 'open' check (status in ('open', 'done', 'skipped')),
  invoice_line_id uuid references public.invoice_lines on delete set null,
  created_by      uuid references auth.users on delete set null default auth.uid(),
  created_at      timestamptz not null default now()
);
create index client_billing_items_client_idx on public.client_billing_items (client_id, due_on);
create index client_billing_items_fund_idx on public.client_billing_items (fund_id) where fund_id is not null;

alter table public.client_funds         enable row level security;
alter table public.client_fund_periods  enable row level security;
alter table public.shift_billing        enable row level security;
alter table public.client_billing_items enable row level security;
create policy client_funds_read on public.client_funds for select to authenticated using (public.is_office());
create policy client_funds_delete on public.client_funds for delete to authenticated using (public.is_office());
create policy client_fund_periods_read on public.client_fund_periods for select to authenticated using (public.is_office());
create policy shift_billing_read on public.shift_billing for select to authenticated using (public.is_office());
create policy client_billing_items_read on public.client_billing_items for select to authenticated using (public.is_office());

-- ---------------------------------------------------------------------------
-- Pricing one client on one shift. Nothing is written.
-- ---------------------------------------------------------------------------
create function public.price_lines(p_client uuid, p_start timestamptz, p_end timestamptz, p_item text,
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
    units := round(extract(epoch from (p_end - p_start)) / 3600.0, 2);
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
declare s public.shifts%rowtype; c record; l record; v_warn text; v_unpriced boolean := false;
begin
  select * into s from public.shifts where id = p_shift;
  if not found then return; end if;
  if exists (select 1 from public.shift_segments where shift_id = p_shift and invoice_line_id is not null) then
    raise exception 'shift_invoiced: this shift has already been invoiced and cannot be repriced'
      using errcode = 'P0001';
  end if;
  delete from public.shift_segments where shift_id = p_shift;

  for c in select sc.client_id, b.item_number, b.attend_start, b.attend_end
             from public.shift_clients sc
             left join public.shift_billing b on b.shift_id = sc.shift_id and b.client_id = sc.client_id
            where sc.shift_id = p_shift and coalesce(b.attendance, 'present') <> 'absent' loop
    v_unpriced := v_unpriced or (c.item_number is null and s.item_number is null and s.support_family is null);
    for l in select * from public.price_lines(c.client_id, coalesce(c.attend_start, s.start_time), coalesce(c.attend_end, s.end_time),
                                              coalesce(c.item_number, s.item_number), s.support_family, s.ratio, s.is_sleepover) loop
      if l.problem is not null then
        v_warn := coalesce(v_warn || '; ', '') || l.problem;
        continue;
      end if;
      insert into public.shift_segments (shift_id, client_id, item_number, band, seg_start, seg_end, units, bill_rate)
      values (p_shift, c.client_id, l.item_number, l.band, l.seg_start, l.seg_end, l.units, l.bill_rate);
    end loop;
  end loop;

  if v_unpriced or (s.item_number is null and s.support_family is null
                    and not exists (select 1 from public.shift_segments where shift_id = p_shift)) then
    v_warn := 'choose a support family or a cost code to price this shift';
  end if;
  update public.shifts set pricing_warning = v_warn where id = p_shift and pricing_warning is distinct from v_warn;
end $$;

-- ---------------------------------------------------------------------------
-- What each client is billed for each shift, by the same rules as generate_invoices.
-- ---------------------------------------------------------------------------
create view public.shift_client_cost with (security_invoker = true) as
select sc.shift_id, sc.client_id, s.date as on_date, s.start_time, b.fund_id, s.approved_at is not null as approved,
       coalesce(seg.amount, 0) as support_amount, coalesce(ch.amount, 0) as charges_amount,
       coalesce(seg.amount, 0) + coalesce(ch.amount, 0) as total,
       case when f.pct = 0 or b.attendance = 'absent' then 0
            else round(extract(epoch from (coalesce(b.attend_end, s.end_time) - coalesce(b.attend_start, s.start_time))) / 3600.0, 2) end as hours,
       f.pct as billed_percent
from public.shift_clients sc
join public.shifts s on s.id = sc.shift_id and not s.deleted
left join public.shift_billing b on b.shift_id = sc.shift_id and b.client_id = sc.client_id
cross join lateral (select case when s.status <> 'Cancelled' then 100
                                when s.cancel_pay then (select cancellation_billable_percent from public.settings_payroll limit 1)
                                else 0 end as pct) f
left join lateral (select sum(round(g.units * case when f.pct = 100 then g.bill_rate else round(g.bill_rate * f.pct / 100, 2) end, 2)) as amount
                     from public.shift_segments g where g.shift_id = sc.shift_id and g.client_id = sc.client_id) seg on true
left join lateral (select sum(round(c.quantity * c.unit_price, 2)) as amount
                     from public.shift_charges c where c.shift_id = sc.shift_id and c.client_id = sc.client_id and s.status <> 'Cancelled') ch on true;

-- Everything drawn from a fund, booked or done.
create view public.fund_ledger with (security_invoker = true) as
select 'shift'::text as source, c.shift_id as source_id, c.client_id, c.fund_id, c.on_date, c.start_time as at,
       c.total as amount, c.hours, c.approved as settled
  from public.shift_client_cost c where c.fund_id is not null
union all
select i.kind, i.id, i.client_id, i.fund_id, i.due_on, i.due_on::timestamp at time zone public.org_tz(),
       i.amount, 0, i.invoice_line_id is not null or i.status = 'done'
  from public.client_billing_items i where i.fund_id is not null and i.status <> 'skipped';

-- Money still free at the end of each release period (one period when the fund is not split).
-- A shift on date D fits when every period ending on or after D has room for it.
create function public.fund_headroom(p_fund uuid, p_ignore uuid[] default '{}')
returns table (ends_on date, room numeric)
language sql stable security definer set search_path = public as $$
  with p as (
    select x.ends_on, sum(x.amount) over (order by x.starts_on) as released from public.client_fund_periods x where x.fund_id = p_fund
    union all
    select f.expires_on, f.amount from public.client_funds f
     where f.id = p_fund and not exists (select 1 from public.client_fund_periods x where x.fund_id = p_fund)),
  l as (select on_date, amount from public.fund_ledger where fund_id = p_fund and not (source_id = any (p_ignore)))
  select p.ends_on, p.released - coalesce((select sum(l.amount) from l where l.on_date <= p.ends_on), 0) from p order by p.ends_on
$$;

create function public.check_fund(p_fund uuid, p_client uuid, p_date date)
returns void language plpgsql stable security definer set search_path = public as $$
declare f public.client_funds%rowtype;
begin
  if p_fund is null then return; end if;
  select * into f from public.client_funds where id = p_fund and client_id = p_client;
  if not found then raise exception 'not_found: that fund does not belong to this client'; end if;
  if p_date > f.expires_on then
    raise exception 'fund_expired: % is after the fund expires (%)', to_char(p_date, 'FMDD Mon YYYY'), to_char(f.expires_on, 'FMDD Mon YYYY');
  elsif p_date < f.starts_on then
    raise exception 'fund_not_started: % is before the fund starts (%)', to_char(p_date, 'FMDD Mon YYYY'), to_char(f.starts_on, 'FMDD Mon YYYY');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Triggers: the default fund (or the original's fund, when a shift is split) applies on booking;
-- moving a shift clears attendance that no longer fits and any fund that no longer covers it.
-- ---------------------------------------------------------------------------
create function public.trg_shift_client_fund()
returns trigger language plpgsql security definer set search_path = public as $$
declare s record; v_fund uuid; v_item text;
begin
  select date, split_from, item_number into s from public.shifts where id = new.shift_id;
  if s.split_from is not null then
    select b.fund_id, b.item_number into v_fund, v_item from public.shift_billing b
     where b.shift_id = s.split_from and b.client_id = new.client_id;
    -- A split may give the second part its own cost code; that wins over the client's.
    if s.item_number is distinct from (select item_number from public.shifts where id = s.split_from) then v_item := null; end if;
  else
    select id into v_fund from public.client_funds
     where client_id = new.client_id and is_default and s.date between starts_on and expires_on;
  end if;
  if v_fund is not null or v_item is not null then
    insert into public.shift_billing (shift_id, client_id, fund_id, item_number) values (new.shift_id, new.client_id, v_fund, v_item)
      on conflict do nothing;
  end if;
  return null;
end $$;
create trigger shift_clients_billing after insert on public.shift_clients
  for each row execute function public.trg_shift_client_fund();

create function public.trg_shift_moved_billing()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.start_time is distinct from old.start_time or new.end_time is distinct from old.end_time then
    update public.shift_billing set attend_start = null, attend_end = null where shift_id = new.id and attend_start is not null;
    update public.shift_billing b set fund_id = null from public.client_funds f
     where b.shift_id = new.id and f.id = b.fund_id and new.date not between f.starts_on and f.expires_on;
  end if;
  return null;
end $$;
-- Named to run before shifts_reprice (same-event triggers fire in name order).
create trigger shifts_moved_billing after update of start_time, end_time on public.shifts
  for each row execute function public.trg_shift_moved_billing();

-- ---------------------------------------------------------------------------
-- Funds: save, forecast, assign
-- ---------------------------------------------------------------------------
-- p: { id?, client_id, name, starts_on, expires_on, amount, is_default, periods: [{starts_on, ends_on, amount}], release? }
create function public.save_fund(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := nullif(p->>'id', '')::uuid; v_client uuid := (p->>'client_id')::uuid; v_name text := trim(p->>'name');
  v_from date := (p->>'starts_on')::date; v_to date := (p->>'expires_on')::date; v_amount numeric := (p->>'amount')::numeric;
  v_default boolean := coalesce((p->>'is_default')::boolean, false); per jsonb := coalesce(p->'periods', '[]'::jsonb);
  r record; v_next date; v_sum numeric := 0; n int;
begin
  perform public.require_office();
  if coalesce(v_name, '') = '' then raise exception 'invalid: give the fund a name'; end if;
  if v_from is null or v_to is null or v_to < v_from then raise exception 'invalid: the expiry date must be on or after the start date'; end if;
  if v_amount is null or v_amount < 0 then raise exception 'invalid: enter the fund amount'; end if;
  if v_id is not null then select client_id into v_client from public.client_funds where id = v_id for update; end if;
  if v_client is null then raise exception 'not_found: that fund or client no longer exists'; end if;
  if exists (select 1 from public.client_funds where client_id = v_client and lower(trim(name)) = lower(v_name)
              and starts_on = v_from and expires_on = v_to and id is distinct from v_id) then
    raise exception 'fund_exists: this client already has a fund with that name and those dates';
  end if;

  if jsonb_array_length(per) > 0 then
    v_next := v_from;
    for r in select (e->>'starts_on')::date a, (e->>'ends_on')::date b, (e->>'amount')::numeric amt from jsonb_array_elements(per) e order by 1 loop
      if r.a is distinct from v_next or r.b is null or r.b < r.a then raise exception 'invalid: funding periods must follow each other with no gaps'; end if;
      if r.amt is null or r.amt < 0 then raise exception 'invalid: every funding period needs an amount'; end if;
      v_next := r.b + 1; v_sum := v_sum + r.amt;
    end loop;
    if v_next <> v_to + 1 then raise exception 'invalid: the funding periods must end on the day the fund expires'; end if;
    if v_sum <> v_amount then raise exception 'invalid: the funding periods add up to %, not %', v_sum, v_amount; end if;
  end if;

  if v_id is not null then
    select count(*) into n from public.fund_ledger where fund_id = v_id and on_date not between v_from and v_to;
    if n > 0 and not coalesce((p->>'release')::boolean, false) then
      raise exception 'fund_dates: % booking% outside the new dates and would have no fund', n, case when n = 1 then ' is' else 's are' end;
    end if;
    update public.shift_billing b set fund_id = null from public.shifts s
     where b.fund_id = v_id and s.id = b.shift_id and s.date not between v_from and v_to;
    update public.client_billing_items set fund_id = null where fund_id = v_id and due_on not between v_from and v_to;
  end if;

  if v_default then update public.client_funds set is_default = false where client_id = v_client and is_default and id is distinct from v_id; end if;
  if v_id is null then
    insert into public.client_funds (client_id, name, starts_on, expires_on, amount, is_default)
    values (v_client, v_name, v_from, v_to, v_amount, v_default) returning id into v_id;
  else
    update public.client_funds set name = v_name, starts_on = v_from, expires_on = v_to, amount = v_amount, is_default = v_default where id = v_id;
  end if;
  delete from public.client_fund_periods where fund_id = v_id;
  insert into public.client_fund_periods (fund_id, starts_on, ends_on, amount)
    select v_id, (e->>'starts_on')::date, (e->>'ends_on')::date, (e->>'amount')::numeric from jsonb_array_elements(per) e;
  return v_id;
end $$;

-- p: { client_id, fund_id, dates: [date], blocks: [{start_time, end_time, item_number?, support_family?, is_sleepover?}],
--      ratio?, support_family?, extra? (charges per date), absent?, ignore_shift? }
-- Walks the shifts in order, the way assign_fund does, without saving anything.
create function public.fund_forecast(p jsonb)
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
      s_l := d + (b->>'start_time')::time; e_l := d + (b->>'end_time')::time;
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
      if d < f.starts_on then early := early + 1;
      elsif d > f.expires_on then late := late + 1;
      else
        select min(rooms[j]) into room from generate_subscripts(ends, 1) j where ends[j] >= d;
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

-- Puts one client's shifts on a fund in date order. Shifts outside its dates, or that it cannot
-- pay for (unless forced), are left as they were and counted. A null fund clears the fund.
create function public.assign_fund(p_shifts uuid[], p_client uuid, p_fund uuid, p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f public.client_funds%rowtype; ends date[]; rooms numeric[]; r record; room numeric; i int; ok int := 0; outside int := 0; short int := 0;
begin
  perform public.require_office();
  if p_fund is null then
    update public.shift_billing set fund_id = null where shift_id = any (p_shifts) and client_id = p_client and fund_id is not null;
    get diagnostics ok = row_count;
    return jsonb_build_object('assigned', ok, 'outside', 0, 'short', 0);
  end if;
  select * into f from public.client_funds where id = p_fund and client_id = p_client for update;
  if not found then raise exception 'not_found: that fund does not belong to this client'; end if;
  select array_agg(h.ends_on order by h.ends_on), array_agg(h.room order by h.ends_on) into ends, rooms from public.fund_headroom(p_fund, p_shifts) h;
  for r in select * from public.shift_client_cost where shift_id = any (p_shifts) and client_id = p_client order by start_time, shift_id loop
    if r.on_date not between f.starts_on and f.expires_on then outside := outside + 1; continue; end if;
    select min(rooms[j]) into room from generate_subscripts(ends, 1) j where ends[j] >= r.on_date;
    if r.total > room and not p_force then short := short + 1; continue; end if;
    for i in 1 .. cardinality(ends) loop if ends[i] >= r.on_date then rooms[i] := rooms[i] - r.total; end if; end loop;
    insert into public.shift_billing (shift_id, client_id, fund_id) values (r.shift_id, p_client, p_fund)
      on conflict (shift_id, client_id) do update set fund_id = excluded.fund_id;
    ok := ok + 1;
  end loop;
  return jsonb_build_object('assigned', ok, 'outside', outside, 'short', short);
end $$;

-- Create shifts and fund them in one go. p_funds: { "<client id>": "<fund id>" | null }.
create function public.create_shifts_funded(p jsonb, p_funds jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb := public.create_shifts(p); ids uuid[]; e record; x jsonb; unfunded int := 0;
begin
  ids := array(select jsonb_array_elements_text(r->'shift_ids')::uuid);
  for e in select key::uuid as client, nullif(value, '')::uuid as fund from jsonb_each_text(coalesce(p_funds, '{}')) loop
    perform public.assign_fund(ids, e.client, null);
    if e.fund is not null then
      x := public.assign_fund(ids, e.client, e.fund);
      unfunded := unfunded + (x->>'outside')::int + (x->>'short')::int;
    end if;
  end loop;
  return r || jsonb_build_object('unfunded', unfunded);
end $$;

-- ---------------------------------------------------------------------------
-- Edit how a client is billed for a shift. Only the keys present are changed.
--   p: { item_number, fund_id, attendance, start, end, update_shift, comment,
--        travel: {km, item, rate}, transport: {km, item, rate}, travel_minutes, expense: {amount, note} }
-- ---------------------------------------------------------------------------
create function public.put_billing_charge(p_shift uuid, p_client uuid, p_kind text, p_item text, p_qty numeric, p_price numeric, p_desc text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p_qty, 0) = 0 or (p_kind = 'expense' and coalesce(p_price, 0) = 0) then
    delete from public.shift_charges where shift_id = p_shift and client_id = p_client and kind = p_kind;
    return;
  end if;
  if p_qty < 0 or p_price < 0 then raise exception 'invalid: amounts cannot be negative'; end if;
  if p_price is null then raise exception 'invalid: choose a price guide item, or enter a rate, for %', lower(p_desc); end if;
  insert into public.shift_charges (shift_id, client_id, kind, item_number, quantity, unit_price, description)
  values (p_shift, p_client, p_kind, p_item, p_qty, p_price, p_desc)
  on conflict (shift_id, client_id, kind) where kind <> 'other' do update
    set item_number = excluded.item_number, quantity = excluded.quantity, unit_price = excluded.unit_price, description = excluded.description;
end $$;

create function public.set_shift_billing(p_shift uuid, p_client uuid, p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  s public.shifts%rowtype; tz text := public.org_tz(); v_region text; v_day date; v_start timestamptz; v_end timestamptz;
  v_item text; v_rate numeric; v_mins numeric; k text;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift for update;
  if not found or s.deleted then raise exception 'not_found: that shift no longer exists'; end if;
  if not exists (select 1 from public.shift_clients where shift_id = p_shift and client_id = p_client) then
    raise exception 'not_found: that client is not on this shift';
  end if;
  if s.approved_at is not null and p ?| array['item_number','attendance','start','end','update_shift','travel','transport','travel_minutes','expense'] then
    raise exception 'shift_locked: this shift is approved. Remove the approval to change what is billed.';
  end if;
  insert into public.shift_billing (shift_id, client_id) values (p_shift, p_client) on conflict do nothing;

  if p ? 'start' and p ? 'end' then
    if coalesce((p->>'update_shift')::boolean, false) then
      perform public.reschedule_shift(p_shift, p->>'start', p->>'end', 'this');
      update public.shift_billing set attend_start = null, attend_end = null where shift_id = p_shift and client_id = p_client;
      select * into s from public.shifts where id = p_shift;
    else
      v_day := (s.start_time at time zone tz)::date;
      v_start := (v_day + (p->>'start')::time) at time zone tz;
      if v_start < s.start_time then v_start := (v_day + 1 + (p->>'start')::time) at time zone tz; end if;
      v_day := (v_start at time zone tz)::date;
      v_end := (v_day + (p->>'end')::time) at time zone tz;
      if v_end <= v_start then v_end := (v_day + 1 + (p->>'end')::time) at time zone tz; end if;
      if v_start < s.start_time or v_end > s.end_time then
        raise exception 'invalid: attendance must fall inside the shift (% to %)',
          to_char(s.start_time at time zone tz, 'HH24:MI'), to_char(s.end_time at time zone tz, 'HH24:MI');
      end if;
      if v_start = s.start_time and v_end = s.end_time then v_start := null; v_end := null; end if;
      update public.shift_billing set attend_start = v_start, attend_end = v_end where shift_id = p_shift and client_id = p_client;
    end if;
  end if;
  -- After any move, so the fund is checked against the date the shift is really on.
  if p ? 'fund_id' then perform public.check_fund(nullif(p->>'fund_id', '')::uuid, p_client, s.date); end if;
  update public.shift_billing b set
      item_number = case when p ? 'item_number' then nullif(p->>'item_number', '') else b.item_number end,
      attendance = case when p ? 'attendance' then p->>'attendance' else b.attendance end,
      fund_id = case when p ? 'fund_id' then nullif(p->>'fund_id', '')::uuid else b.fund_id end,
      comment = case when p ? 'comment' then nullif(trim(p->>'comment'), '') else b.comment end
   where shift_id = p_shift and client_id = p_client;
  if p ?| array['item_number', 'attendance', 'start'] then perform public.resolve_segments(p_shift); end if;

  select price_region into v_region from public.clients where id = p_client;
  foreach k in array array['travel', 'transport'] loop
    continue when not p ? k;
    v_item := nullif(p->k->>'item', '');
    perform public.put_billing_charge(p_shift, p_client, k || '_km', v_item, nullif(p->k->>'km', '')::numeric,
      coalesce(nullif(p->k->>'rate', '')::numeric, public.item_rate(v_item, v_region)),
      case k when 'travel' then 'Provider travel' else 'Client transport' end);
  end loop;
  if p ? 'travel_minutes' then
    v_mins := coalesce(nullif(p->>'travel_minutes', '')::numeric, 0);
    if v_mins > 0 then
      if s.is_sleepover then raise exception 'invalid: a sleepover has no hourly rate, so add travel time as an additional charge'; end if;
      select item_number, bill_rate into v_item, v_rate from public.shift_segments
       where shift_id = p_shift and client_id = p_client order by seg_start limit 1;
      if v_rate is null then raise exception 'invalid: choose a price for the shift before adding travel time'; end if;
    end if;
    perform public.put_billing_charge(p_shift, p_client, 'travel_time', v_item, round(v_mins / 60, 2), v_rate, 'Provider travel time');
  end if;
  if p ? 'expense' then
    perform public.put_billing_charge(p_shift, p_client, 'expense', null, 1, nullif(p->'expense'->>'amount', '')::numeric,
      left(coalesce(nullif(trim(p->'expense'->>'note'), ''), 'Expense'), 200));
  end if;
  perform public.log_activity(p_shift, 'billing_changed', null,
    jsonb_build_object('client_id', p_client, 'fields', (select jsonb_agg(x) from jsonb_object_keys(p) x)));
end $$;

-- ---------------------------------------------------------------------------
-- Fixed billing and billable tasks
--   p: { id?, scope?: this|following, client_id, kind, description, item_number, quantity, unit_price,
--        due_on, frequency, ends_on, fund_id, caregiver_id, status }
-- ---------------------------------------------------------------------------
create function public.save_billing_item(p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare
  cur public.client_billing_items%rowtype; f public.client_funds%rowtype; v_id uuid := nullif(p->>'id', '')::uuid;
  v_client uuid := (p->>'client_id')::uuid; v_due date := (p->>'due_on')::date; v_end date := nullif(p->>'ends_on', '')::date;
  v_freq text := coalesce(p->>'frequency', 'once'); v_series uuid; d date; i int := 0; n int := 0;
begin
  perform public.require_office();
  if v_id is not null then
    select * into cur from public.client_billing_items where id = v_id for update;
    if not found then raise exception 'not_found: that item no longer exists'; end if;
    if cur.invoice_line_id is not null then raise exception 'invoiced: this item is on an invoice. Void the invoice first.'; end if;
    v_client := cur.client_id;
  end if;
  if coalesce(trim(p->>'description'), '') = '' then raise exception 'invalid: add a description'; end if;
  if v_due is null then raise exception 'invalid: choose a date'; end if;
  if nullif(p->>'fund_id', '') is not null then
    select * into f from public.client_funds where id = (p->>'fund_id')::uuid and client_id = v_client;
    if not found then raise exception 'not_found: that fund does not belong to this client'; end if;
    if v_due not between f.starts_on and f.expires_on then perform public.check_fund(f.id, v_client, v_due); end if;
  end if;

  if v_id is not null then
    update public.client_billing_items t set
        description = trim(p->>'description'), item_number = nullif(p->>'item_number', ''), quantity = coalesce((p->>'quantity')::numeric, 1),
        unit_price = (p->>'unit_price')::numeric, caregiver_id = nullif(p->>'caregiver_id', '')::uuid,
        due_on = case when t.id = v_id then v_due else t.due_on end,
        status = case when t.id = v_id then coalesce(p->>'status', t.status) else t.status end,
        fund_id = case when (case when t.id = v_id then v_due else t.due_on end) between f.starts_on and f.expires_on then f.id end
     where t.invoice_line_id is null
       and (t.id = v_id or (p->>'scope' = 'following' and t.series_id = cur.series_id and t.due_on >= cur.due_on));
    get diagnostics n = row_count;
    return n;
  end if;

  if v_freq <> 'once' then
    if v_end is null or v_end < v_due then raise exception 'invalid: choose when the billing ends'; end if;
    if v_end > v_due + 1100 then raise exception 'invalid: set up at most three years at a time'; end if;
    v_series := gen_random_uuid();
  end if;
  loop
    d := case v_freq when 'weekly' then v_due + 7 * i when 'fortnightly' then v_due + 14 * i
                     when 'monthly' then (v_due + make_interval(months => i))::date else v_due end;
    exit when i > 0 and (v_freq = 'once' or d > v_end);
    insert into public.client_billing_items (series_id, client_id, kind, due_on, frequency, description, item_number, quantity, unit_price,
                                             caregiver_id, fund_id, status)
    values (v_series, v_client, p->>'kind', d, v_freq, trim(p->>'description'), nullif(p->>'item_number', ''), coalesce((p->>'quantity')::numeric, 1),
            (p->>'unit_price')::numeric, nullif(p->>'caregiver_id', '')::uuid,
            case when d between f.starts_on and f.expires_on then f.id end, coalesce(p->>'status', 'open'));
    n := n + 1; i := i + 1;
  end loop;
  return n;
end $$;

create function public.remove_billing_item(p_id uuid, p_scope text default 'this')
returns int language plpgsql security definer set search_path = public as $$
declare cur public.client_billing_items%rowtype; n int;
begin
  perform public.require_office();
  select * into cur from public.client_billing_items where id = p_id;
  if not found then return 0; end if;
  if cur.invoice_line_id is not null then raise exception 'invoiced: this item is on an invoice. Void the invoice first.'; end if;
  delete from public.client_billing_items t where t.invoice_line_id is null
     and (t.id = p_id or (p_scope = 'following' and t.series_id = cur.series_id and t.due_on >= cur.due_on));
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Reading: fund balances, the billing report, shifts with no fund
-- ---------------------------------------------------------------------------
create function public.client_fund_summary(p_client uuid)
returns table (id uuid, name text, starts_on date, expires_on date, amount numeric, is_default boolean, settled numeric, booked numeric,
               balance numeric, hours numeric, bookings int, last_28 numeric, runs_out_on date, periods jsonb, split jsonb)
language sql stable security invoker set search_path = public as $$
  with today as (select (now() at time zone public.org_tz())::date as d),
  l as (select * from public.fund_ledger where client_id = p_client),
  p as (select x.* from public.client_fund_periods x join public.client_funds f on f.id = x.fund_id where f.client_id = p_client)
  select f.id, f.name, f.starts_on, f.expires_on, f.amount, f.is_default, u.settled, u.booked, f.amount - u.settled - u.booked, u.hours, u.n, u.last_28,
    (select min(r.on_date) from (select l.on_date, sum(l.amount) over (order by l.on_date) as spent from l where l.fund_id = f.id) r
      where r.spent > case when s.n = 0 then f.amount else (select coalesce(sum(p.amount), 0) from p where p.fund_id = f.id and p.starts_on <= r.on_date) end),
    s.list,
    case when s.n > 0 then (
      select jsonb_build_object(
        'carried', (select coalesce(sum(p.amount), 0) from p where p.fund_id = f.id and p.ends_on < c.a) - (select coalesce(sum(l.amount), 0) from l where l.fund_id = f.id and l.on_date < c.a),
        'current', (select coalesce(sum(p.amount), 0) from p where p.fund_id = f.id and p.starts_on <= c.b and p.ends_on >= c.a) - (select coalesce(sum(l.amount), 0) from l where l.fund_id = f.id and l.on_date between c.a and c.b),
        'future', (select coalesce(sum(p.amount), 0) from p where p.fund_id = f.id and p.starts_on > c.b) - (select coalesce(sum(l.amount), 0) from l where l.fund_id = f.id and l.on_date > c.b),
        'ends_on', c.b)
      from (select coalesce(min(p.starts_on), t.d) a, coalesce(min(p.ends_on), t.d) b from p where p.fund_id = f.id and t.d between p.starts_on and p.ends_on) c) end
  from public.client_funds f cross join today t
  cross join lateral (select coalesce(sum(l.amount) filter (where l.settled), 0) as settled, coalesce(sum(l.amount) filter (where not l.settled), 0) as booked,
      coalesce(sum(l.hours), 0) as hours, count(*)::int as n,
      coalesce(sum(l.amount) filter (where l.on_date > t.d - 28 and l.on_date <= t.d), 0) as last_28 from l where l.fund_id = f.id) u
  cross join lateral (select count(*) as n, coalesce(jsonb_agg(jsonb_build_object('starts_on', p.starts_on, 'ends_on', p.ends_on, 'amount', p.amount) order by p.starts_on), '[]') as list
      from p where p.fund_id = f.id) s
  where f.client_id = p_client
  order by f.expires_on < t.d, f.is_default desc, f.starts_on, f.name
$$;

create function public.client_billing_report(p_client uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_office();
  if p_from is null or p_to is null or p_to < p_from then raise exception 'invalid: choose a valid date range'; end if;
  if p_to - p_from > 400 then raise exception 'invalid: choose a range of up to 13 months'; end if;
  return coalesce((
    with led as (
      select l.source_id, sum(l.amount) over (partition by l.fund_id order by l.at, l.source_id) as fund_spent,
             sum(l.amount) over (order by l.at, l.source_id) as all_spent
        from public.fund_ledger l where l.client_id = p_client)
    select jsonb_agg(jsonb_build_object(
      'shift_id', s.id, 'date', s.date, 'start_time', s.start_time, 'end_time', s.end_time,
      'attend_start', coalesce(b.attend_start, s.start_time), 'attend_end', coalesce(b.attend_end, s.end_time),
      'attendance', coalesce(b.attendance, 'present'), 'status', s.status, 'approved', s.approved_at is not null,
      'approval_status', s.approval_status, 'cancelled_by', s.cancelled_by, 'billed_percent', c.billed_percent,
      'shift_type_id', s.shift_type_id, 'is_sleepover', s.is_sleepover, 'ratio', s.ratio, 'support_family', s.support_family,
      'shift_item', s.item_number, 'item_number', b.item_number, 'pricing_warning', s.pricing_warning,
      'clients', (select count(*) from public.shift_clients x where x.shift_id = s.id),
      'staff', (select coalesce(jsonb_agg(cg.name order by cg.name), '[]') from public.shift_workers w join public.caregivers cg on cg.id = w.caregiver_id where w.shift_id = s.id),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('item', g.item_number, 'name', si.name, 'units', g.units,
                  'rate', case when c.billed_percent = 100 then g.bill_rate else round(g.bill_rate * c.billed_percent / 100, 2) end) order by g.seg_start), '[]')
                  from public.shift_segments g join public.support_items si on si.item_number = g.item_number
                 where g.shift_id = s.id and g.client_id = p_client),
      'charges', (select coalesce(jsonb_agg(jsonb_build_object('kind', h.kind, 'item', h.item_number, 'quantity', h.quantity, 'rate', h.unit_price,
                  'description', h.description, 'amount', round(h.quantity * h.unit_price, 2)) order by h.created_at), '[]')
                  from public.shift_charges h where h.shift_id = s.id and h.client_id = p_client and s.status <> 'Cancelled'),
      'hours', c.hours, 'total', c.total, 'comment', b.comment, 'fund_id', b.fund_id, 'fund_name', f.name,
      'fund_balance', f.amount - led.fund_spent,
      'all_balance', (select sum(x.amount) from public.client_funds x where x.client_id = p_client) - led.all_spent,
      'invoice', (select i.number from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                   where il.shift_id = s.id and i.client_id = p_client and i.status <> 'void' limit 1),
      'notes', (select coalesce(jsonb_agg(n.note order by n.timestamp), '[]') from public.shift_notes n where n.shift_id = s.id and n.client_id = p_client),
      'logged_km', (select coalesce(sum(m.distance), 0) from public.mileage m where m.shift_id = s.id),
      'logged_expense', (select coalesce(sum(e.amount), 0) from public.expenses e where e.shift_id = s.id and e.client_id = p_client and e.status <> 'rejected'),
      'overlaps', (select coalesce(jsonb_agg(jsonb_build_object('shift_id', o.id, 'start_time', o.start_time, 'end_time', o.end_time) order by o.start_time), '[]')
                     from public.shifts o join public.shift_clients oc on oc.shift_id = o.id and oc.client_id = p_client
                    where o.id <> s.id and not o.deleted and o.status <> 'Cancelled' and s.status <> 'Cancelled'
                      and o.start_time < s.end_time and o.end_time > s.start_time)
      ) order by s.start_time, s.id)
    from public.shift_client_cost c
    join public.shifts s on s.id = c.shift_id
    left join public.shift_billing b on b.shift_id = s.id and b.client_id = p_client
    left join public.client_funds f on f.id = b.fund_id
    left join led on led.source_id = s.id
    where c.client_id = p_client and s.date between p_from and p_to), '[]'::jsonb);
end $$;

-- Booked or delivered shifts that no fund is paying for, with a fund that could.
create function public.unfunded_shifts(p_from date, p_to date, p_client uuid default null)
returns table (shift_id uuid, client_id uuid, client_name text, on_date date, start_time timestamptz, end_time timestamptz, status text,
               shift_type_id uuid, is_sleepover boolean, price text, cost numeric, has_funds boolean, suggested_fund uuid, suggested_name text)
language sql stable security invoker set search_path = public as $$
  select c.shift_id, c.client_id, cl.first_name || ' ' || cl.last_name, c.on_date, s.start_time, s.end_time, s.status, s.shift_type_id, s.is_sleepover,
    (select string_agg(distinct si.name, ', ') from public.shift_segments g join public.support_items si on si.item_number = g.item_number
      where g.shift_id = c.shift_id and g.client_id = c.client_id),
    c.total, exists (select 1 from public.client_funds f where f.client_id = c.client_id), sug.id, sug.name
  from public.shift_client_cost c
  join public.shifts s on s.id = c.shift_id
  join public.clients cl on cl.id = c.client_id
  left join lateral (select f.id, f.name from public.client_funds f where f.client_id = c.client_id and c.on_date between f.starts_on and f.expires_on
      order by f.is_default desc, f.expires_on limit 1) sug on true
  where public.is_office() and c.fund_id is null and c.billed_percent > 0
    and c.on_date between p_from and p_to and (p_client is null or c.client_id = p_client)
  order by s.start_time, 3
$$;

-- ---------------------------------------------------------------------------
-- Invoices: a date range as before, or just the shifts and items picked on the billing report.
-- Fixed billing falls due by date; tasks are billed once done.
-- ---------------------------------------------------------------------------
drop function public.generate_invoices(date, date, uuid[]);
create function public.generate_invoices(p_from date, p_to date, p_client_ids uuid[] default null,
                                         p_shift_ids uuid[] default null, p_item_ids uuid[] default null)
returns uuid[] language plpgsql security definer set search_path = public as $$
declare
  o public.organisation%rowtype; cancel_pct numeric; tz text; c record; inv uuid; ids uuid[] := '{}'; picked boolean;
  seg record; ch record; line uuid; v_sub numeric; v_gst numeric; amt numeric; price numeric; nm text;
begin
  perform public.require_office();
  picked := p_shift_ids is not null or p_item_ids is not null;
  if picked then
    p_shift_ids := coalesce(p_shift_ids, '{}'); p_item_ids := coalesce(p_item_ids, '{}');
    select min(x), max(x) into p_from, p_to from (
      select date as x from public.shifts where id = any (p_shift_ids)
      union all select due_on from public.client_billing_items where id = any (p_item_ids)) y;
    if p_from is null then raise exception 'invalid: nothing was selected'; end if;
  end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'invalid: choose a valid date range'; end if;
  select * into o from public.organisation limit 1;
  select cancellation_billable_percent into cancel_pct from public.settings_payroll;
  tz := o.timezone;

  for c in
    select ss.client_id from public.shift_segments ss join public.shifts s on s.id = ss.shift_id
    where ss.invoice_line_id is null and s.approved_at is not null and not s.deleted
      and (s.status <> 'Cancelled' or (s.cancel_pay and cancel_pct > 0))
      and case when picked then s.id = any (p_shift_ids) else (ss.seg_start at time zone tz)::date between p_from and p_to end
      and (p_client_ids is null or ss.client_id = any (p_client_ids))
    union
    select sc.client_id from public.shift_charges sc join public.shifts s on s.id = sc.shift_id
    where sc.invoice_line_id is null and s.approved_at is not null and not s.deleted and s.status <> 'Cancelled'
      and case when picked then s.id = any (p_shift_ids) else (s.start_time at time zone tz)::date between p_from and p_to end
      and (p_client_ids is null or sc.client_id = any (p_client_ids))
    union
    select bi.client_id from public.client_billing_items bi
    where bi.invoice_line_id is null and (bi.status = 'done' or (bi.kind = 'fixed' and bi.status = 'open'))
      and case when picked then bi.id = any (p_item_ids) else bi.due_on between p_from and p_to end
      and (p_client_ids is null or bi.client_id = any (p_client_ids))
  loop
    insert into public.invoices (number, client_id, period_start, period_end, due_date, created_by)
    values (o.invoice_prefix || '-' || lpad(nextval('public.invoice_number_seq')::text, 5, '0'),
            c.client_id, p_from, p_to, current_date + o.invoice_terms_days, auth.uid())
    returning id into inv;

    v_sub := 0;
    for seg in
      select ss.*, s.status, si.name as item_name from public.shift_segments ss
      join public.shifts s on s.id = ss.shift_id join public.support_items si on si.item_number = ss.item_number
      where ss.client_id = c.client_id and ss.invoice_line_id is null and s.approved_at is not null and not s.deleted
        and (s.status <> 'Cancelled' or (s.cancel_pay and cancel_pct > 0))
        and case when picked then s.id = any (p_shift_ids) else (ss.seg_start at time zone tz)::date between p_from and p_to end
      order by ss.seg_start
    loop
      price := case when seg.status = 'Cancelled' then round(seg.bill_rate * cancel_pct / 100, 2) else seg.bill_rate end;
      amt := round(seg.units * price, 2);
      nm := to_char(seg.seg_start at time zone tz, 'DD Mon YYYY HH24:MI') || '-' ||
            to_char(seg.seg_end at time zone tz, 'HH24:MI') || ' ' || seg.item_name ||
            case when seg.status = 'Cancelled' then ' (short-notice cancellation)' else '' end;
      insert into public.invoice_lines (invoice_id, shift_id, segment_id, item_number, description, quantity, unit_price, amount)
      values (inv, seg.shift_id, seg.id, seg.item_number, nm, seg.units, price, amt) returning id into line;
      update public.shift_segments set invoice_line_id = line where id = seg.id;
      v_sub := v_sub + amt;
    end loop;

    for ch in
      select sc.*, s.start_time, si.name as item_name from public.shift_charges sc
      join public.shifts s on s.id = sc.shift_id left join public.support_items si on si.item_number = sc.item_number
      where sc.client_id = c.client_id and sc.invoice_line_id is null and s.approved_at is not null and not s.deleted
        and s.status <> 'Cancelled'
        and case when picked then s.id = any (p_shift_ids) else (s.start_time at time zone tz)::date between p_from and p_to end
      order by s.start_time, sc.created_at
    loop
      amt := round(ch.quantity * ch.unit_price, 2);
      nm := to_char(ch.start_time at time zone tz, 'DD Mon YYYY') || ' ' || coalesce(ch.description, ch.item_name) ||
            case ch.kind when 'other' then ' (additional charge)' when 'travel_time' then ' (hours)' when 'expense' then '' else ' (km)' end;
      insert into public.invoice_lines (invoice_id, shift_id, item_number, description, quantity, unit_price, amount)
      values (inv, ch.shift_id, ch.item_number, nm, ch.quantity, ch.unit_price, amt) returning id into line;
      update public.shift_charges set invoice_line_id = line where id = ch.id;
      v_sub := v_sub + amt;
    end loop;

    for ch in
      select * from public.client_billing_items bi
      where bi.client_id = c.client_id and bi.invoice_line_id is null and (bi.status = 'done' or (bi.kind = 'fixed' and bi.status = 'open'))
        and case when picked then bi.id = any (p_item_ids) else bi.due_on between p_from and p_to end
      order by bi.due_on, bi.created_at
    loop
      insert into public.invoice_lines (invoice_id, item_number, description, quantity, unit_price, amount)
      values (inv, ch.item_number, to_char(ch.due_on, 'DD Mon YYYY') || ' ' || ch.description, ch.quantity, ch.unit_price, ch.amount) returning id into line;
      update public.client_billing_items set invoice_line_id = line where id = ch.id;
      v_sub := v_sub + ch.amount;
    end loop;

    v_gst := round(v_sub * o.gst_rate, 2);
    update public.invoices set subtotal = v_sub, gst_amount = v_gst, total = v_sub + v_gst where id = inv;
    ids := ids || inv;
  end loop;
  return ids;
end $$;

create or replace function public.void_invoice(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare i public.invoices%rowtype;
begin
  perform public.require_office();
  if coalesce(trim(p_reason), '') = '' then raise exception 'invalid: give a reason for voiding'; end if;
  select * into i from public.invoices where id = p_id for update;
  if not found then raise exception 'not_found: invoice does not exist'; end if;
  if i.status = 'void' then return; end if;
  if i.status = 'paid' then raise exception 'invalid: a paid invoice cannot be voided'; end if;
  update public.shift_segments set invoice_line_id = null
   where invoice_line_id in (select id from public.invoice_lines where invoice_id = p_id);
  update public.shift_charges set invoice_line_id = null
   where invoice_line_id in (select id from public.invoice_lines where invoice_id = p_id);
  update public.client_billing_items set invoice_line_id = null
   where invoice_line_id in (select id from public.invoice_lines where invoice_id = p_id);
  update public.invoices set status = 'void', voided_at = now(), void_reason = p_reason where id = p_id;
end $$;

-- A shift can now be invoiced for charges alone (client absent, travel still billed).
create or replace function public.unapprove_shift(p_shift uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_office();
  if exists (select 1 from public.shift_segments where shift_id = p_shift and invoice_line_id is not null)
     or exists (select 1 from public.shift_charges where shift_id = p_shift and invoice_line_id is not null) then
    raise exception 'shift_invoiced: this shift is on an invoice. Void the invoice first.';
  end if;
  if public.shift_in_locked_timesheet(p_shift) then
    raise exception 'timesheet_locked: this shift is on an approved timesheet. Reopen the timesheet first.';
  end if;
  update public.shift_workers set approved_at = null, approved_hours = null, pay_amount = null where shift_id = p_shift;
  update public.shifts set approved_at = null, approved_by = null, approval_status = 'pending' where id = p_shift;
  perform public.log_activity(p_shift, 'shift_unapproved');
end $$;

-- ---------------------------------------------------------------------------
-- NDIS plan budgets now also count shift charges and items billed outside shifts.
-- ---------------------------------------------------------------------------
create or replace view public.budget_ledger with (security_invoker = true) as
select ss.id as source_id, 'shift_segment'::text as source_table, ss.shift_id, ss.client_id, si.support_category as category_no,
       pp.id as plan_id,
       case when s.approved_at is not null then 'spent' else 'committed' end as state,
       ss.bill_amount as amount, ss.seg_start::date as occurred_on
from public.shift_segments ss
join public.shifts s on s.id = ss.shift_id and not s.deleted and s.status <> 'Cancelled'
join public.support_items si on si.item_number = ss.item_number
join public.participant_plans pp on pp.client_id = ss.client_id and pp.status = 'active'
  and ss.seg_start::date between pp.start_date and pp.end_date
union all
select e.id, 'expense', e.shift_id, e.client_id, e.category_no, e.plan_id,
       case when e.status = 'approved' then 'spent' else 'committed' end, e.amount, e.incurred_on
from public.expenses e where e.status <> 'rejected' and e.plan_id is not null
union all
select ba.id, 'budget_adjustment', null, null, ba.category_no, ba.plan_id, 'spent', ba.amount, ba.created_at::date
from public.budget_adjustments ba
union all
select ch.id, 'shift_charge', ch.shift_id, ch.client_id, si.support_category, pp.id,
       case when s.approved_at is not null then 'spent' else 'committed' end, round(ch.quantity * ch.unit_price, 2), s.date
from public.shift_charges ch
join public.shifts s on s.id = ch.shift_id and not s.deleted and s.status <> 'Cancelled'
join public.support_items si on si.item_number = ch.item_number
join public.participant_plans pp on pp.client_id = ch.client_id and pp.status = 'active' and s.date between pp.start_date and pp.end_date
union all
select bi.id, 'billing_item', null, bi.client_id, si.support_category, pp.id,
       case when bi.invoice_line_id is not null or bi.status = 'done' then 'spent' else 'committed' end, bi.amount, bi.due_on
from public.client_billing_items bi
join public.support_items si on si.item_number = bi.item_number
join public.participant_plans pp on pp.client_id = bi.client_id and pp.status = 'active' and bi.due_on between pp.start_date and pp.end_date
where bi.status <> 'skipped';

-- The client list's "needs attention" flags also watch funds.
create or replace function public.client_attention()
returns table (client_id uuid, docs_due int, docs_missing int, info_gaps int, fund_issue text, next_shift_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select c.id,
    (select count(*)::int from public.documents d where d.client_id = c.id and not d.archived and d.status <> 'rejected'
        and d.expiry_date <= t.d + 30),
    (select count(*)::int from public.client_document_types dt where dt.mandatory and not exists (
        select 1 from public.documents d where d.client_id = c.id and d.type_id = dt.id and not d.archived and d.status <> 'rejected')),
    (select count(*)::int from public.client_info_headings h where h.mandatory and not exists (
        select 1 from public.client_info i where i.client_id = c.id and i.heading_id = h.id and trim(i.body) <> '')),
    coalesce(
      (select i.issue from (select f.expires_on, case when f.spent > f.amount then f.name || ' is overspent'
                   when f.expires_on <= t.d + 30 and not exists (select 1 from public.client_funds n where n.client_id = c.id and n.expires_on > f.expires_on)
                     then f.name || ' ends ' || to_char(f.expires_on, 'FMDD Mon')
                   when f.amount > 0 and f.spent >= f.amount * 0.9 then f.name || ' over 90% booked' end as issue
         from (select x.*, (select coalesce(sum(l.amount), 0) from public.fund_ledger l where l.fund_id = x.id) as spent
                 from public.client_funds x where x.client_id = c.id and t.d between x.starts_on and x.expires_on) f
        ) i where i.issue is not null order by i.expires_on limit 1),
      (select case when p.end_date < t.d then 'Plan has ended'
                   when p.end_date <= t.d + 30 then 'Plan ends ' || to_char(p.end_date, 'DD Mon')
                   when exists (select 1 from public.budget_summary b where b.plan_id = p.id and b.percent_used >= 90) then 'Budget over 90% used' end
         from public.participant_plans p where p.client_id = c.id and p.status = 'active' order by p.end_date desc limit 1)),
    (select min(s.start_time) from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
      where sc.client_id = c.id and not s.deleted and s.status <> 'Cancelled' and s.start_time > now())
  from public.clients c cross join (select (now() at time zone public.org_tz())::date as d) t
  where c.archived_at is null and public.is_office()
$$;

-- ---------------------------------------------------------------------------
-- Grants and realtime
-- ---------------------------------------------------------------------------
revoke execute on function public.price_lines(uuid, timestamptz, timestamptz, text, text, text, boolean),
  public.fund_headroom(uuid, uuid[]), public.check_fund(uuid, uuid, date),
  public.put_billing_charge(uuid, uuid, text, text, numeric, numeric, text) from public, anon, authenticated;
revoke execute on function public.save_fund(jsonb), public.fund_forecast(jsonb), public.assign_fund(uuid[], uuid, uuid, boolean),
  public.create_shifts_funded(jsonb, jsonb), public.set_shift_billing(uuid, uuid, jsonb), public.save_billing_item(jsonb),
  public.remove_billing_item(uuid, text), public.client_fund_summary(uuid), public.client_billing_report(uuid, date, date),
  public.unfunded_shifts(date, date, uuid), public.generate_invoices(date, date, uuid[], uuid[], uuid[]) from public, anon;
grant execute on function public.save_fund(jsonb), public.fund_forecast(jsonb), public.assign_fund(uuid[], uuid, uuid, boolean),
  public.create_shifts_funded(jsonb, jsonb), public.set_shift_billing(uuid, uuid, jsonb), public.save_billing_item(jsonb),
  public.remove_billing_item(uuid, text), public.client_fund_summary(uuid), public.client_billing_report(uuid, date, date),
  public.unfunded_shifts(date, date, uuid), public.generate_invoices(date, date, uuid[], uuid[], uuid[]) to authenticated;
revoke all on public.client_funds, public.client_fund_periods, public.shift_billing, public.client_billing_items,
  public.shift_client_cost, public.fund_ledger from anon, authenticated;
grant select on public.client_funds, public.client_fund_periods, public.shift_billing, public.client_billing_items,
  public.shift_client_cost, public.fund_ledger to authenticated;
grant delete on public.client_funds to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  begin alter publication supabase_realtime add table public.shift_billing; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.client_funds; exception when duplicate_object then null; end;
end $$;

-- Tell the API about the new functions straight away.
notify pgrst, 'reload schema';
