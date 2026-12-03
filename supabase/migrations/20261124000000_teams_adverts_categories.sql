-- Staff teams, advertising a shift to chosen people or teams (replies come back to whoever sent it),
-- client types and job titles, and richer shift types (external ID, sleepover flag, built-in types).

-- ---------------------------------------------------------------------------
-- Categories the organisation defines: client types and job titles
-- ---------------------------------------------------------------------------
alter table public.organisation
  add column if not exists client_types text[] not null default '{}' check (cardinality(client_types) <= 100),
  add column if not exists job_titles text[] not null default '{}' check (cardinality(job_titles) <= 100),
  -- when on, the first person to say yes to an advert is put on the shift straight away
  add column if not exists advert_auto_assign boolean not null default false;

alter table public.clients
  add column if not exists client_type text check (client_type is null or length(client_type) between 1 and 60);
alter table public.caregivers
  add column if not exists job_title text check (job_title is null or length(job_title) between 1 and 60);

-- ---------------------------------------------------------------------------
-- Shift types: external ID (for payroll or accounting exports), a sleepover flag, and built-in
-- types that cannot be archived
-- ---------------------------------------------------------------------------
alter table public.shift_types
  add column if not exists external_id text check (external_id is null or length(trim(external_id)) between 1 and 40),
  add column if not exists sleepover boolean not null default false,
  add column if not exists is_system boolean not null default false,
  add column if not exists updated_at timestamptz not null default now();
create unique index if not exists shift_types_external_idx on public.shift_types (lower(external_id))
  where external_id is not null and active;

-- One built-in Sleepover type: the existing one if there is one (restored if archived), else a new one.
do $$
declare v uuid;
begin
  select id into v from public.shift_types where lower(name) = 'sleepover' order by active desc, created_at limit 1;
  if v is null then
    insert into public.shift_types (name, colour, sleepover, is_system, sort) values ('Sleepover', '#8B5CF6', true, true, 90);
  else
    update public.shift_types set sleepover = true, is_system = true, active = true where id = v;
  end if;
end $$;

create or replace function public.trg_shift_types_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if old.is_system then raise exception 'invalid: built-in shift types cannot be removed'; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null then new.is_system := false; end if;
    return new;
  end if;
  if old.is_system then
    if not new.active then raise exception 'invalid: built-in shift types cannot be archived'; end if;
    new.sleepover := old.sleepover;
  end if;
  new.is_system := old.is_system;
  if not new.active then new.is_default := false; end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists shift_types_guard on public.shift_types;
create trigger shift_types_guard before insert or update or delete on public.shift_types
  for each row execute function public.trg_shift_types_guard();

-- ---------------------------------------------------------------------------
-- Staff teams
-- ---------------------------------------------------------------------------
create table if not exists public.staff_teams (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) between 1 and 60),
  colour     text not null default '#6366F1' check (colour ~ '^#[0-9A-Fa-f]{6}$'),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists staff_teams_name_idx on public.staff_teams (lower(name)) where active;

create table if not exists public.staff_team_members (
  team_id      uuid not null references public.staff_teams on delete cascade,
  caregiver_id uuid not null references public.caregivers on delete cascade,
  added_at     timestamptz not null default now(),
  primary key (team_id, caregiver_id)
);
create index if not exists staff_team_members_cg_idx on public.staff_team_members (caregiver_id);

alter table public.staff_teams enable row level security;
alter table public.staff_team_members enable row level security;
drop policy if exists staff_teams_read on public.staff_teams;
create policy staff_teams_read on public.staff_teams for select to authenticated using (true);
drop policy if exists staff_teams_write on public.staff_teams;
create policy staff_teams_write on public.staff_teams for all to authenticated
  using (public.is_office()) with check (public.is_office());
drop policy if exists staff_team_members_read on public.staff_team_members;
create policy staff_team_members_read on public.staff_team_members for select to authenticated
  using (public.is_office() or caregiver_id = public.current_caregiver_id());
drop policy if exists staff_team_members_write on public.staff_team_members;
create policy staff_team_members_write on public.staff_team_members for all to authenticated
  using (public.is_office()) with check (public.is_office());

-- ---------------------------------------------------------------------------
-- Adverts: a shift offered to chosen people, with a message. States on shift_offers:
--   offered -> interested | declined (the person replies) -> accepted (put on the shift)
--   filled (someone else got it), withdrawn (the office took the advert down)
-- Rows with no caregiver are the older "offer to everyone" kind (publish_shift).
-- ---------------------------------------------------------------------------
alter table public.shift_offers
  add column if not exists message  text check (message is null or length(message) <= 480),
  add column if not exists reply    text check (reply is null or length(reply) <= 300),
  add column if not exists via_team uuid references public.staff_teams on delete set null;
create index if not exists shift_offers_shift_idx on public.shift_offers (shift_id);
create index if not exists shift_offers_cg_idx on public.shift_offers (caregiver_id, state);

-- Which notification kinds go out by email as well (adverts to staff, replies to the office).
create or replace function public.email_category(p_type text)
returns text language sql immutable as $$
  select case p_type
    when 'shift_request' then 'requests'
    when 'advert_reply' then 'requests'
    when 'shift_cancelled' then 'cancellations'
    when 'shift' then 'shifts'
    when 'approval' then 'shifts'
    when 'advert' then 'shifts'
  end
$$;

create or replace function public.advertise_shift(p_shift uuid, p_staff uuid[], p_teams uuid[], p_message text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.shifts%rowtype;
  v_msg text := nullif(trim(p_message), '');
  v_on int; v_sent int := 0; v_busy int := 0; v_row uuid; r record;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift for update;
  if not found or s.deleted then raise exception 'not_found: shift does not exist'; end if;
  if s.status not in ('Scheduled', 'Late') or s.approved_at is not null or s.end_time <= now() then
    raise exception 'invalid: only an upcoming shift can be advertised';
  end if;
  if v_msg is null or length(v_msg) > 480 then raise exception 'invalid: write a message of up to 480 characters'; end if;
  select count(*) into v_on from public.shift_workers where shift_id = p_shift;
  if v_on >= s.required_workers then raise exception 'invalid: this shift already has all the staff it needs'; end if;

  for r in
    with picked as (
      select unnest(coalesce(p_staff, '{}'::uuid[])) as cg, null::uuid as team
      union all
      select m.caregiver_id, m.team_id
        from public.staff_team_members m join public.staff_teams t on t.id = m.team_id and t.active
       where m.team_id = any (coalesce(p_teams, '{}'::uuid[]))
    )
    select distinct on (p.cg) p.cg, p.team, c.user_id
      from picked p
      join public.caregivers c on c.id = p.cg
      left join public.profiles pr on pr.id = c.user_id
     where c.contract_status = 'Active' and coalesce(pr.active, true)
       and not exists (select 1 from public.shift_workers w where w.shift_id = p_shift and w.caregiver_id = p.cg)
     order by p.cg, p.team nulls first
  loop
    if public.worker_clash(r.cg, s.start_time, s.end_time, p_shift) is not null then
      v_busy := v_busy + 1;
      continue;
    end if;
    -- one advert per person per shift: sending again refreshes it
    select id into v_row from public.shift_offers
     where shift_id = p_shift and caregiver_id = r.cg and state in ('offered', 'interested', 'declined')
     order by offered_at desc limit 1;
    if v_row is null then
      insert into public.shift_offers (shift_id, caregiver_id, offered_by, state, message, via_team)
      values (p_shift, r.cg, auth.uid(), 'offered', v_msg, r.team);
    else
      update public.shift_offers
         set message = v_msg, offered_at = now(), offered_by = auth.uid(), state = 'offered', reply = null, responded_at = null
       where id = v_row;
    end if;
    if r.user_id is not null then
      insert into public.notifications (user_id, title, message, type, data)
      values (r.user_id, 'Shift available', v_msg, 'advert', jsonb_build_object('shift_id', p_shift, 'advert', true));
    end if;
    v_sent := v_sent + 1;
  end loop;

  if v_sent = 0 then
    raise exception 'no_recipients: nobody to send it to. Everyone picked is already on the shift, busy at that time or inactive';
  end if;
  perform public.log_activity(p_shift, 'shift_advertised', v_msg, jsonb_build_object('sent', v_sent, 'busy', v_busy));
  return jsonb_build_object('sent', v_sent, 'busy', v_busy);
end $$;

-- A worker answers an advert. "Yes" either tells the office (who then picks someone) or, when the
-- organisation allows it, puts the worker on the shift straight away.
create or replace function public.answer_advert(p_shift uuid, p_yes boolean, p_reply text default null)
returns text language plpgsql security definer set search_path = public as $$
declare
  cg uuid := public.current_caregiver_id();
  o public.shift_offers%rowtype; s public.shifts%rowtype;
  v_reply text := left(nullif(trim(p_reply), ''), 300);
  v_on int; v_auto boolean; v_name text; v_when text; v_title text; v_msg text;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into o from public.shift_offers
   where shift_id = p_shift and caregiver_id = cg and state in ('offered', 'interested', 'declined')
   order by offered_at desc limit 1 for update;
  if not found then raise exception 'unavailable: this advert is no longer open'; end if;
  select * into s from public.shifts where id = p_shift for update;
  select count(*) into v_on from public.shift_workers where shift_id = p_shift;
  if s.deleted or s.status not in ('Scheduled', 'Late') or s.end_time <= now() or v_on >= s.required_workers then
    raise exception 'unavailable: this shift has been filled or changed';
  end if;

  select name into v_name from public.caregivers where id = cg;
  select advert_auto_assign into v_auto from public.organisation limit 1;
  v_when := to_char(s.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI');

  if p_yes and coalesce(v_auto, false) then
    if public.worker_clash(cg, s.start_time, s.end_time, s.id) is not null then
      raise exception 'worker_clash: you already have a shift that overlaps this one';
    end if;
    update public.shift_offers set reply = v_reply, responded_at = now() where id = o.id;
    -- taking the shift is itself a confirmation; the advert trigger marks this offer accepted
    insert into public.shift_workers (shift_id, caregiver_id, role, confirmation, responded_at)
    values (p_shift, cg, case when v_on = 0 then 'primary' else 'support' end,
            case when s.confirmation_required then 'confirmed' end,
            case when s.confirmation_required then now() end);
    perform public.log_activity(p_shift, 'advert_taken', v_reply, jsonb_build_object('caregiver_id', cg));
    v_title := coalesce(v_name, 'A support worker') || ' took an advertised shift';
    v_msg := 'They are now on the shift on ' || v_when || coalesce(': "' || v_reply || '"', '.');
  else
    update public.shift_offers
       set state = case when p_yes then 'interested' else 'declined' end, reply = v_reply, responded_at = now()
     where id = o.id;
    perform public.log_activity(p_shift, case when p_yes then 'advert_interested' else 'advert_declined' end, v_reply,
                                jsonb_build_object('caregiver_id', cg));
    -- a plain "no" with nothing to say is not worth a notification
    if not p_yes and v_reply is null then return 'declined'; end if;
    v_title := coalesce(v_name, 'A support worker') || case when p_yes then ' can take a shift' else ' can''t take a shift' end;
    v_msg := 'Reply to your advert for ' || v_when || coalesce(': "' || v_reply || '"', '.')
             || case when p_yes then ' Open the shift to put them on it.' else '' end;
  end if;

  -- to whoever sent the advert, or the whole office if they no longer can act on it
  insert into public.notifications (user_id, title, message, type, data)
  select p.id, v_title, v_msg, 'advert_reply', jsonb_build_object('shift_id', p_shift, 'caregiver_id', cg)
    from public.profiles p
   where p.role in ('admin', 'manager', 'office') and coalesce(p.active, true)
     and p.id = coalesce((select q.id from public.profiles q
                           where q.id = o.offered_by and q.role in ('admin', 'manager', 'office') and coalesce(q.active, true)), p.id);
  return case when p_yes and coalesce(v_auto, false) then 'assigned' when p_yes then 'interested' else 'declined' end;
end $$;

create or replace function public.withdraw_advert(p_shift uuid)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public.require_office();
  update public.shift_offers set state = 'withdrawn'
   where shift_id = p_shift and caregiver_id is not null and state in ('offered', 'interested', 'declined');
  get diagnostics n = row_count;
  if n > 0 then perform public.log_activity(p_shift, 'advert_withdrawn', null, jsonb_build_object('count', n)); end if;
  return n;
end $$;

-- Adverts open to the signed-in worker, with what they need to decide (client first names only).
create or replace function public.my_adverts()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare cg uuid := public.current_caregiver_id(); v_auto boolean;
begin
  if cg is null then return '[]'::jsonb; end if;
  select advert_auto_assign into v_auto from public.organisation limit 1;
  return coalesce((
    select jsonb_agg(q.x order by q.x->>'start_time')
      from (
        select jsonb_build_object(
          'shift_id', s.id, 'start_time', s.start_time, 'end_time', s.end_time, 'is_sleepover', s.is_sleepover,
          'message', o.message, 'state', o.state, 'reply', o.reply, 'offered_at', o.offered_at,
          'auto', coalesce(v_auto, false),
          'type', (select jsonb_build_object('name', t.name, 'colour', t.colour) from public.shift_types t where t.id = s.shift_type_id),
          'site', (select si.name from public.sites si where si.id = s.site_id),
          'clients', (select string_agg(cl.first_name, ', ' order by cl.first_name)
                        from public.shift_clients sc join public.clients cl on cl.id = sc.client_id where sc.shift_id = s.id)
        ) as x
          from public.shift_offers o
          join public.shifts s on s.id = o.shift_id
         where o.caregiver_id = cg and o.state in ('offered', 'interested', 'declined')
           and not s.deleted and s.status in ('Scheduled', 'Late') and s.end_time > now()
           and (select count(*) from public.shift_workers w where w.shift_id = s.id) < s.required_workers
           and not exists (select 1 from public.shift_workers w where w.shift_id = s.id and w.caregiver_id = cg)
      ) q
  ), '[]'::jsonb);
end $$;

-- When someone is put on a shift: their advert is accepted; once the shift is full, everyone else's
-- closes, and anyone who said yes is told it has been filled.
create or replace function public.trg_adverts_close()
returns trigger language plpgsql security definer set search_path = public as $$
declare s public.shifts%rowtype; v_on int;
begin
  update public.shift_offers set state = 'accepted', responded_at = coalesce(responded_at, now())
   where shift_id = new.shift_id and caregiver_id = new.caregiver_id and state in ('offered', 'interested', 'declined');
  select * into s from public.shifts where id = new.shift_id;
  select count(*) into v_on from public.shift_workers where shift_id = new.shift_id;
  if v_on >= s.required_workers then
    insert into public.notifications (user_id, title, message, type, data)
    select c.user_id, 'Shift filled',
           'Thanks for replying. The shift on ' || to_char(s.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI') || ' has been filled.',
           'advert', jsonb_build_object('shift_id', s.id)
      from public.shift_offers o join public.caregivers c on c.id = o.caregiver_id
     where o.shift_id = s.id and o.state = 'interested' and c.user_id is not null;
    update public.shift_offers set state = 'filled'
     where shift_id = s.id and caregiver_id is not null and state in ('offered', 'interested', 'declined');
  end if;
  return null;
end $$;
drop trigger if exists shift_workers_adverts on public.shift_workers;
create trigger shift_workers_adverts after insert on public.shift_workers
  for each row execute function public.trg_adverts_close();

-- Taking an "open to everyone" shift: only the everyone-row is accepted; named adverts close via
-- the trigger above (the old version stamped every offered row with the taker).
create or replace function public.accept_offered_shift(p_shift uuid)
returns void language plpgsql security definer set search_path = public as $$
declare cg uuid := public.current_caregiver_id(); s public.shifts%rowtype;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into s from public.shifts where id = p_shift for update;
  if not found or s.deleted or s.shift_publish_state is distinct from 'offered' or s.caregiver_id is not null then
    raise exception 'unavailable: this shift is no longer available';
  end if;
  if public.worker_clash(cg, s.start_time, s.end_time, s.id) is not null then
    raise exception 'worker_clash: you already have a shift that overlaps this one';
  end if;
  insert into public.shift_workers (shift_id, caregiver_id, role, confirmation, responded_at)
  values (p_shift, cg, 'primary', case when s.confirmation_required then 'confirmed' end,
          case when s.confirmation_required then now() end);
  update public.shifts set shift_publish_state = 'accepted' where id = p_shift;
  update public.shift_offers set state = 'accepted', responded_at = now(), caregiver_id = cg
   where shift_id = p_shift and state = 'offered' and caregiver_id is null;
end $$;

-- ---------------------------------------------------------------------------
-- Grants and realtime
-- ---------------------------------------------------------------------------
revoke all on function public.trg_shift_types_guard() from public, anon, authenticated;
revoke all on function public.trg_adverts_close() from public, anon, authenticated;
revoke all on function public.advertise_shift(uuid, uuid[], uuid[], text) from public, anon;
revoke all on function public.answer_advert(uuid, boolean, text) from public, anon;
revoke all on function public.withdraw_advert(uuid) from public, anon;
revoke all on function public.my_adverts() from public, anon;
grant execute on function public.advertise_shift(uuid, uuid[], uuid[], text) to authenticated;
grant execute on function public.answer_advert(uuid, boolean, text) to authenticated;
grant execute on function public.withdraw_advert(uuid) to authenticated;
grant execute on function public.my_adverts() to authenticated;
grant select, insert, update, delete on public.staff_teams, public.staff_team_members to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  begin alter publication supabase_realtime add table public.staff_teams; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.staff_team_members; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.shift_offers; exception when duplicate_object then null; end;
end $$;
