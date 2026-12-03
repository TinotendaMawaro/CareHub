-- Split shifts: bill one client's time on a shift in parts, each with its own service (support
-- family), price guide item or ratio. For example 9-11 community access, then 11-1 therapy.
-- Staff work the shift as one block; only billing follows the parts. Staff can see the parts in the
-- app so they know what each part of the visit is for.
-- Run after 20261122000000_email_past_travel.sql.

create table if not exists public.shift_splits (
  id             uuid primary key default gen_random_uuid(),
  shift_id       uuid not null references public.shifts on delete cascade,
  client_id      uuid not null references public.clients on delete cascade,
  start_time     timestamptz not null,
  end_time       timestamptz not null,
  support_family text references public.support_families(family_key) on update cascade on delete restrict,
  item_number    text references public.support_items(item_number) on update cascade on delete restrict,
  ratio          text check (ratio ~ '^[1-9]:[1-9]$'),
  label          text check (char_length(label) <= 80),
  sort           int not null default 0,
  created_at     timestamptz not null default now(),
  constraint shift_splits_times check (end_time > start_time),
  constraint shift_splits_priced check (support_family is not null or item_number is not null)
);
create index if not exists shift_splits_shift_idx on public.shift_splits (shift_id, client_id, start_time);
alter table public.shift_splits enable row level security;
drop policy if exists shift_splits_read on public.shift_splits;
create policy shift_splits_read on public.shift_splits for select to authenticated
  using (public.is_office() or public.is_worker_on(shift_id));

-- ---------------------------------------------------------------------------
-- Billing lines. A client with parts on a shift is billed part by part; everyone else as before.
-- ---------------------------------------------------------------------------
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
begin
  select * into s from public.shifts where id = p_shift;
  if not found then return; end if;

  if exists (select 1 from public.shift_segments where shift_id = p_shift and invoice_line_id is not null) then
    raise exception 'shift_invoiced: this shift has already been invoiced and cannot be repriced'
      using errcode = 'P0001';
  end if;
  delete from public.shift_segments where shift_id = p_shift;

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
                  round(extract(epoch from (sp.end_time - sp.start_time)) / 3600.0, 2), v_rate);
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
              round(extract(epoch from (s.end_time - s.start_time)) / 3600.0, 2), v_rate);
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

-- ---------------------------------------------------------------------------
-- Parts follow the shift: moving the whole shift moves them; changing its length trims them.
-- Named so it runs before shifts_reprice (triggers fire in name order).
-- ---------------------------------------------------------------------------
create or replace function public.trg_shift_splits_follow()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.shift_splits where shift_id = new.id) then return null; end if;
  if new.start_time - old.start_time = new.end_time - old.end_time then
    update public.shift_splits set start_time = start_time + (new.start_time - old.start_time),
                                   end_time = end_time + (new.start_time - old.start_time)
     where shift_id = new.id;
  else
    delete from public.shift_splits where shift_id = new.id and (end_time <= new.start_time or start_time >= new.end_time);
    update public.shift_splits set start_time = greatest(start_time, new.start_time), end_time = least(end_time, new.end_time)
     where shift_id = new.id;
  end if;
  return null;
end $$;
drop trigger if exists shifts_a_splits_follow on public.shifts;
create trigger shifts_a_splits_follow after update of start_time, end_time on public.shifts
  for each row when (old.start_time is distinct from new.start_time or old.end_time is distinct from new.end_time)
  execute function public.trg_shift_splits_follow();

-- A client leaving the shift takes their parts with them.
create or replace function public.trg_shift_clients_splits_cleanup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.shift_splits where shift_id = old.shift_id and client_id = old.client_id;
  return null;
end $$;
drop trigger if exists shift_clients_splits_cleanup on public.shift_clients;
create trigger shift_clients_splits_cleanup after delete on public.shift_clients
  for each row execute function public.trg_shift_clients_splits_cleanup();

-- ---------------------------------------------------------------------------
-- Set one client's parts on a shift (replaces them). An empty list removes the split.
-- p_splits: [{ start_time, end_time, support_family | item_number, ratio?, label? }, ...]
-- ---------------------------------------------------------------------------
create or replace function public.set_client_splits(p_shift uuid, p_client uuid, p_splits jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare
  s public.shifts%rowtype; e jsonb; n int := 0; v_start timestamptz; v_end timestamptz; v_prev_end timestamptz;
  v_family text; v_item text; v_ratio text; v_label text;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift for update;
  if not found or s.deleted then raise exception 'not_found: shift does not exist'; end if;
  if s.approved_at is not null then raise exception 'shift_locked: this shift is approved. Remove the approval to edit it.'; end if;
  if s.is_sleepover then raise exception 'invalid: sleepover shifts are billed as one item and cannot be split'; end if;
  if not exists (select 1 from public.shift_clients where shift_id = p_shift and client_id = p_client) then
    raise exception 'invalid: that client is not on this shift';
  end if;
  if jsonb_typeof(coalesce(p_splits, '[]'::jsonb)) <> 'array' then raise exception 'invalid: send a list of parts'; end if;
  if jsonb_array_length(coalesce(p_splits, '[]'::jsonb)) > 12 then raise exception 'invalid: a shift can have at most 12 parts per client'; end if;

  delete from public.shift_splits where shift_id = p_shift and client_id = p_client;

  for e in select value from jsonb_array_elements(coalesce(p_splits, '[]'::jsonb)) order by (value->>'start_time')::timestamptz loop
    v_start := (e->>'start_time')::timestamptz;
    v_end := (e->>'end_time')::timestamptz;
    v_family := nullif(e->>'support_family', '');
    v_item := nullif(e->>'item_number', '');
    v_ratio := nullif(e->>'ratio', '');
    v_label := nullif(trim(coalesce(e->>'label', '')), '');
    if v_start is null or v_end is null or v_end <= v_start then
      raise exception 'invalid: each part needs a start and a later end';
    end if;
    if v_start < s.start_time or v_end > s.end_time then
      raise exception 'outside_shift: parts must sit inside the shift (% to %)',
        to_char(s.start_time at time zone public.org_tz(), 'HH24:MI'), to_char(s.end_time at time zone public.org_tz(), 'HH24:MI');
    end if;
    if v_prev_end is not null and v_start < v_prev_end then
      raise exception 'overlap: parts cannot overlap. One starts at % before the last one ends.', to_char(v_start at time zone public.org_tz(), 'HH24:MI');
    end if;
    if v_family is null and v_item is null then raise exception 'invalid: choose a service or a price guide item for each part'; end if;
    if v_item is not null and not exists (select 1 from public.support_items where item_number = v_item and active) then
      raise exception 'invalid: that price guide item is not available';
    end if;
    if v_family is not null and not exists (select 1 from public.support_families where family_key = v_family) then
      raise exception 'invalid: that service does not exist';
    end if;
    if v_ratio is not null and v_ratio !~ '^[1-9]:[1-9]$' then raise exception 'invalid: ratio looks like 1:1 or 1:3'; end if;
    if char_length(coalesce(v_label, '')) > 80 then raise exception 'invalid: keep labels under 80 characters'; end if;
    insert into public.shift_splits (shift_id, client_id, start_time, end_time, support_family, item_number, ratio, label, sort)
    values (p_shift, p_client, v_start, v_end, case when v_item is null then v_family end, v_item, v_ratio, v_label, n);
    n := n + 1;
    v_prev_end := v_end;
  end loop;

  perform public.resolve_segments(p_shift);
  perform public.log_activity(p_shift, case when n = 0 then 'split_removed' else 'billing_split' end, null,
    jsonb_build_object('client_id', p_client, 'parts', n));
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Grants and realtime
-- ---------------------------------------------------------------------------
revoke all on function public.trg_shift_splits_follow() from public, anon, authenticated;
revoke all on function public.trg_shift_clients_splits_cleanup() from public, anon, authenticated;
revoke all on function public.set_client_splits(uuid, uuid, jsonb) from public, anon;
grant execute on function public.set_client_splits(uuid, uuid, jsonb) to authenticated;
grant select on public.shift_splits to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  begin alter publication supabase_realtime add table public.shift_splits; exception when duplicate_object then null; end;
end $$;
