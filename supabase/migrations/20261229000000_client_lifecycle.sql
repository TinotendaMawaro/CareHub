-- Client lifecycle: statuses with dates and a history, archive / restore, and structured
-- information for staff ("need to know" / "good to know" headings set by the organisation).

-- ---------------------------------------------------------------------------
-- Statuses
-- ---------------------------------------------------------------------------
alter table public.clients
  add column if not exists status_changed_at timestamptz,
  add column if not exists status_start      date,   -- hospitalised / on hold from; date of passing
  add column if not exists status_end        date,   -- expected return
  add column if not exists archived_at       timestamptz,
  add column if not exists archived_by       uuid references auth.users on delete set null,
  add column if not exists gender            text,
  add column if not exists next_review_date  date,
  add column if not exists general_info      text;

-- Status was free text until now. Anything unrecognised stays bookable, as it was.
alter table public.clients disable trigger clients_touch;
update public.clients set
  status = case when lower(trim(status)) in ('referral','prospect','waitlist','active','inactive','lost','hospitalised','deceased','on_hold')
                then lower(trim(status)) else 'active' end,
  status_changed_at = coalesce(status_changed_at, created_at);
-- These need dates that older rows do not have.
update public.clients set status = 'inactive' where status in ('hospitalised','deceased','on_hold') and status_start is null;
alter table public.clients enable trigger clients_touch;

alter table public.clients
  alter column status_changed_at set default now(),
  alter column status_changed_at set not null,
  add constraint clients_status_check check (status in
    ('referral','prospect','waitlist','active','inactive','lost','hospitalised','deceased','on_hold')),
  add constraint clients_status_dates_check check (
    (status not in ('hospitalised','on_hold','deceased') or status_start is not null)
    and (status <> 'hospitalised' or status_end is not null)
    and (status_end is null or status_start is null or status_end >= status_start));
create index if not exists clients_status_idx on public.clients (status) where archived_at is null;

create table public.client_status_history (
  id          bigint generated always as identity primary key,
  client_id   uuid not null references public.clients on delete cascade,
  from_status text,
  to_status   text not null,
  starts_on   date,
  ends_on     date,
  note        text,
  changed_by  uuid references auth.users on delete set null,
  changed_at  timestamptz not null default now()
);
create index client_status_history_client_idx on public.client_status_history (client_id, changed_at desc);
alter table public.client_status_history enable row level security;
-- Office only: notes here can be sensitive. Rows are written by the triggers below, never directly.
create policy client_status_history_read on public.client_status_history for select to authenticated
  using (public.is_office());

insert into public.client_status_history (client_id, to_status, starts_on, ends_on, changed_at)
  select id, status, status_start, status_end, status_changed_at from public.clients;

create or replace function public.trg_client_status_before()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status in ('hospitalised', 'on_hold', 'deceased') and new.status_start is null then
    raise exception 'dates_required: %', case new.status when 'deceased' then 'enter the date of passing' else 'enter a start date' end;
  end if;
  if new.status = 'hospitalised' and new.status_end is null then
    raise exception 'dates_required: enter the expected end date of the hospital stay';
  end if;
  if new.status not in ('hospitalised', 'on_hold', 'deceased') then new.status_start := null; end if;
  if new.status not in ('hospitalised', 'on_hold') then new.status_end := null; end if;
  if new.status_end < new.status_start then
    raise exception 'invalid: the end date must be on or after the start date';
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status then new.status_changed_at := now(); end if;
  return new;
end $$;
create trigger clients_status_before before insert or update of status, status_start, status_end on public.clients
  for each row execute function public.trg_client_status_before();

create or replace function public.trg_client_status_history()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and (new.status, new.status_start, new.status_end) is not distinct from (old.status, old.status_start, old.status_end) then
    return null;
  end if;
  insert into public.client_status_history (client_id, from_status, to_status, starts_on, ends_on, note, changed_by)
  values (new.id, case when tg_op = 'UPDATE' then old.status end, new.status, new.status_start, new.status_end,
          nullif(trim(current_setting('carehub.status_note', true)), ''), auth.uid());
  return null;
end $$;
create trigger clients_status_history after insert or update on public.clients
  for each row execute function public.trg_client_status_history();

-- ---------------------------------------------------------------------------
-- Only active, unarchived clients can be booked. Existing shifts stay in place and can still be
-- edited, restaffed or split.
-- ---------------------------------------------------------------------------
create or replace function public.trg_shift_client_bookable()
returns trigger language plpgsql security definer set search_path = public as $$
declare c record;
begin
  -- The primary client is re-asserted whenever a shift's worker changes; that is not a new booking.
  if exists (select 1 from public.shift_clients where shift_id = new.shift_id and client_id = new.client_id) then return new; end if;
  if exists (select 1 from public.shifts s join public.shift_clients p on p.shift_id = s.split_from
              where s.id = new.shift_id and p.client_id = new.client_id) then return new; end if;
  select first_name || ' ' || last_name as name, status, archived_at into c from public.clients where id = new.client_id;
  if c.archived_at is not null then
    raise exception 'client_not_active: % is archived. Restore them before booking shifts.', c.name;
  elsif c.status <> 'active' then
    raise exception 'client_not_active: % is not an active client (%). Change their status to Active to book shifts.',
      c.name, replace(c.status, '_', ' ');
  end if;
  return new;
end $$;
create trigger shift_clients_bookable before insert on public.shift_clients
  for each row execute function public.trg_shift_client_bookable();

-- Shifts that have not started, been approved or been cancelled, from p_from until p_to (exclusive).
create or replace function public.client_open_shifts(p_client uuid, p_from timestamptz, p_to timestamptz)
returns table (shift_id uuid, is_group boolean)
language sql stable security definer set search_path = public as $$
  select s.id, (select count(*) from public.shift_clients x where x.shift_id = s.id) > 1
    from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
   where sc.client_id = p_client and not s.deleted and s.approved_at is null
     and s.status in ('Scheduled', 'Late')
     and s.start_time >= p_from and (p_to is null or s.start_time < p_to)
     and not exists (select 1 from public.shift_workers w where w.shift_id = s.id and w.clock_in_time is not null)
$$;
revoke execute on function public.client_open_shifts(uuid, timestamptz, timestamptz) from public, anon, authenticated;

-- What a status change or archive would touch, so the office can decide before confirming.
create or replace function public.client_shift_impact(p_clients uuid[], p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare tz text := public.org_tz(); v_today date := (now() at time zone tz)::date;
begin
  perform public.require_office();
  return jsonb_build_object(
    'affected', (select count(distinct o.shift_id) from unnest(p_clients) c,
       lateral public.client_open_shifts(c, greatest(now(), coalesce(p_from, v_today)::timestamp at time zone tz),
                                         (p_to + 1)::timestamp at time zone tz) o),
    'today', (select count(distinct o.shift_id) from unnest(p_clients) c,
       lateral public.client_open_shifts(c, v_today::timestamp at time zone tz, (v_today + 1)::timestamp at time zone tz) o),
    'after_today', (select count(distinct o.shift_id) from unnest(p_clients) c,
       lateral public.client_open_shifts(c, (v_today + 1)::timestamp at time zone tz, null) o));
end $$;

create or replace function public.set_client_status(p_clients uuid[], p_status text, p_start date default null, p_end date default null,
                                                    p_note text default null, p_cancel_shifts boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  tz text := public.org_tz(); c uuid; r record; n int := 0; v_cancelled int := 0; v_left int := 0; ids uuid[] := '{}';
  v_from timestamptz; v_to timestamptz;
begin
  perform public.require_office();
  if p_status not in ('referral','prospect','waitlist','active','inactive','lost','hospitalised','deceased','on_hold') then
    raise exception 'invalid: unknown client status';
  end if;
  if exists (select 1 from public.clients where id = any (p_clients) and archived_at is not null) then
    raise exception 'archived: restore the client before changing their status';
  end if;
  perform set_config('carehub.status_note', coalesce(p_note, ''), true);
  update public.clients set status = p_status, status_start = p_start, status_end = p_end where id = any (p_clients);
  get diagnostics n = row_count;
  perform set_config('carehub.status_note', '', true);

  if p_cancel_shifts and p_status <> 'active' then
    v_from := greatest(now(), coalesce(p_start, (now() at time zone tz)::date)::timestamp at time zone tz);
    if p_status in ('hospitalised', 'on_hold') then v_to := (p_end + 1)::timestamp at time zone tz; end if;
    foreach c in array p_clients loop
      for r in select * from public.client_open_shifts(c, v_from, v_to) loop
        -- Someone else is still on a group shift: only this client leaves it.
        if r.is_group then
          perform public.remove_shift_client(r.shift_id, c);
          v_left := v_left + 1;
        else
          ids := ids || r.shift_id;
        end if;
      end loop;
    end loop;
    if cardinality(ids) > 0 then
      v_cancelled := public.cancel_shifts(ids, 'The client is not available', false, 'provider', null, true);
    end if;
  end if;
  return jsonb_build_object('updated', n, 'cancelled', v_cancelled, 'left_group', v_left);
end $$;

-- ---------------------------------------------------------------------------
-- Archive: off every list, future shifts from tomorrow removed, workers told. Nothing else is lost.
-- ---------------------------------------------------------------------------
create or replace function public.archive_clients(p_clients uuid[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  tz text := public.org_tz(); v_tomorrow date := (now() at time zone tz)::date + 1;
  c uuid; r record; n int; ids uuid[] := '{}'; v_left int := 0; v_impact jsonb;
begin
  perform public.require_office();
  v_impact := public.client_shift_impact(p_clients);
  foreach c in array p_clients loop
    continue when exists (select 1 from public.clients where id = c and archived_at is not null);
    for r in select * from public.client_open_shifts(c, v_tomorrow::timestamp at time zone tz, null) loop
      if r.is_group then
        perform public.remove_shift_client(r.shift_id, c);
        v_left := v_left + 1;
      else
        ids := ids || r.shift_id;
      end if;
    end loop;
  end loop;

  insert into public.notifications (user_id, title, message, type, data)
    select cg.user_id, 'Shift removed',
           'Your shift on ' || to_char(s.start_time at time zone tz, 'Dy DD Mon, HH24:MI') || ' is no longer needed.',
           'shift_cancelled', jsonb_build_object('shift_id', s.id)
      from public.shifts s join public.shift_workers w on w.shift_id = s.id join public.caregivers cg on cg.id = w.caregiver_id
     where s.id = any (ids) and cg.user_id is not null;
  update public.shifts set deleted = true where id = any (ids);

  update public.clients set archived_at = now(), archived_by = auth.uid() where id = any (p_clients) and archived_at is null;
  get diagnostics n = row_count;
  perform public.log_activity(null, 'clients_archived', null,
    jsonb_build_object('clients', to_jsonb(p_clients), 'shifts_removed', cardinality(ids)));
  return jsonb_build_object('archived', n, 'removed', cardinality(ids), 'left_group', v_left, 'today', v_impact->'today');
end $$;

create or replace function public.unarchive_clients(p_clients uuid[])
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public.require_office();
  update public.clients set archived_at = null, archived_by = null where id = any (p_clients) and archived_at is not null;
  get diagnostics n = row_count;
  perform public.log_activity(null, 'clients_restored', null, jsonb_build_object('clients', to_jsonb(p_clients)));
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Information for staff
-- ---------------------------------------------------------------------------
create table public.client_info_headings (
  id         uuid primary key default gen_random_uuid(),
  section    text not null check (section in ('need_to_know', 'good_to_know')),
  label      text not null check (length(trim(label)) between 1 and 80),
  mandatory  boolean not null default false,
  sort       int not null default 0,
  created_at timestamptz not null default now()
);
create unique index client_info_headings_label_idx on public.client_info_headings (section, lower(trim(label)));

create table public.client_info (
  client_id  uuid not null references public.clients on delete cascade,
  heading_id uuid not null references public.client_info_headings on delete cascade,
  body       text not null default '' check (length(body) <= 5000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users on delete set null default auth.uid(),
  primary key (client_id, heading_id)
);
create index client_info_heading_idx on public.client_info (heading_id);

create or replace function public.trg_client_info_stamp()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
create trigger client_info_stamp before update on public.client_info
  for each row when (old.body is distinct from new.body) execute function public.trg_client_info_stamp();

alter table public.client_info_headings enable row level security;
alter table public.client_info enable row level security;
create policy client_info_headings_read on public.client_info_headings for select to authenticated using (true);
create policy client_info_headings_write on public.client_info_headings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
-- Same reach as the client record: the office, and workers on the client's shifts or team.
create policy client_info_read on public.client_info for select to authenticated using (public.can_see_client(client_id));
create policy client_info_write on public.client_info for all to authenticated
  using (public.is_office()) with check (public.is_office());

insert into public.client_info_headings (section, label, mandatory, sort) values
  ('need_to_know', 'In an emergency', true, 0),
  ('need_to_know', 'Medications', false, 1),
  ('need_to_know', 'Mobility and transfers', false, 2),
  ('need_to_know', 'Communication', false, 3),
  ('good_to_know', 'Likes and dislikes', false, 0),
  ('good_to_know', 'Pets at home', false, 1),
  ('good_to_know', 'If nobody answers the door', false, 2);

-- ---------------------------------------------------------------------------
-- One row per unarchived client with what the client list flags. Runs under the caller's own access.
-- ---------------------------------------------------------------------------
create or replace function public.client_attention()
returns table (client_id uuid, docs_due int, info_gaps int, fund_issue text, next_shift_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select c.id,
    (select count(*)::int from public.documents d where d.client_id = c.id and not d.archived and d.status <> 'rejected'
        and d.expiry_date <= (now() at time zone public.org_tz())::date + 30),
    (select count(*)::int from public.client_info_headings h where h.mandatory and not exists (
        select 1 from public.client_info i where i.client_id = c.id and i.heading_id = h.id and trim(i.body) <> '')),
    (select case when p.end_date < (now() at time zone public.org_tz())::date then 'Plan has ended'
                 when p.end_date <= (now() at time zone public.org_tz())::date + 30 then 'Plan ends ' || to_char(p.end_date, 'DD Mon')
                 when exists (select 1 from public.budget_summary b where b.plan_id = p.id and b.percent_used >= 90) then 'Budget over 90% used' end
       from public.participant_plans p where p.client_id = c.id and p.status = 'active' order by p.end_date desc limit 1),
    (select min(s.start_time) from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
      where sc.client_id = c.id and not s.deleted and s.status <> 'Cancelled' and s.start_time > now())
  from public.clients c where c.archived_at is null and public.is_office()
$$;

-- ---------------------------------------------------------------------------
-- Grants and realtime
-- ---------------------------------------------------------------------------
revoke execute on function public.client_shift_impact(uuid[], date, date) from public, anon;
revoke execute on function public.set_client_status(uuid[], text, date, date, text, boolean) from public, anon;
revoke execute on function public.archive_clients(uuid[]) from public, anon;
revoke execute on function public.unarchive_clients(uuid[]) from public, anon;
revoke execute on function public.client_attention() from public, anon;
grant execute on function public.client_shift_impact(uuid[], date, date) to authenticated;
grant execute on function public.set_client_status(uuid[], text, date, date, text, boolean) to authenticated;
grant execute on function public.archive_clients(uuid[]) to authenticated;
grant execute on function public.unarchive_clients(uuid[]) to authenticated;
grant execute on function public.client_attention() to authenticated;
revoke insert, update, delete on public.client_status_history from anon, authenticated;
grant select on public.client_status_history to authenticated;
grant select, insert, update, delete on public.client_info_headings, public.client_info to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  begin alter publication supabase_realtime add table public.client_info; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.client_info_headings; exception when duplicate_object then null; end;
end $$;
