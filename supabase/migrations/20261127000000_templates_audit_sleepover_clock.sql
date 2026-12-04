-- Round 15: account-wide activity log, shift templates, sleepover auto clock-over and
-- next-day blocks (an evening, sleepover and morning chain created in one go).

-- ---------------------------------------------------------------------------
-- Activity log: every change to people, settings and money records, not just shifts.
-- Rows are written by triggers and security-definer functions. Office staff can read them;
-- nobody can edit or delete them from the app, so the trail can be trusted.
-- ---------------------------------------------------------------------------
alter table public.activity_log add column if not exists entity text;
alter table public.activity_log add column if not exists entity_id text;
create index if not exists activity_log_created_idx on public.activity_log (created_at desc);
create index if not exists activity_log_entity_idx on public.activity_log (entity, entity_id, created_at desc);
create index if not exists activity_log_shift_idx on public.activity_log (shift_id, created_at desc);
create index if not exists activity_log_user_idx on public.activity_log (user_id, created_at desc);

drop policy if exists activity_log_office on public.activity_log;
drop policy if exists activity_log_read on public.activity_log;
drop policy if exists activity_log_add on public.activity_log;
create policy activity_log_read on public.activity_log for select to authenticated using (public.is_office());
-- The web still notes a few shift actions directly: only as yourself, and never as an audit row.
create policy activity_log_add on public.activity_log for insert to authenticated
  with check (public.is_office() and entity is null and (user_id is null or user_id = auth.uid()));

-- Long text and big objects are shortened so the log stays readable and small.
create or replace function public.audit_value(v jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select case
    when v is null then null
    when jsonb_typeof(v) = 'string' and length(v #>> '{}') > 160 then to_jsonb(left(v #>> '{}', 157) || '...')
    when jsonb_typeof(v) in ('object', 'array') and length(v::text) > 300 then to_jsonb('(long value changed)'::text)
    else v end
$$;

-- trg_audit(entity, 'ignored,columns'): one row per insert, delete, or update that changed something.
create or replace function public.trg_audit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  r jsonb := coalesce(to_jsonb(new), to_jsonb(old));
  skip text[] := array['updated_at', 'created_at', 'modified_at', 'modified_by']
                 || string_to_array(coalesce(nullif(tg_argv[1], ''), '-'), ',');
  ch jsonb;
  v_label text;
begin
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(k, jsonb_build_array(public.audit_value(o -> k), public.audit_value(n -> k)))
      into ch
      from jsonb_object_keys(n) k
     where k <> all (skip) and (o -> k) is distinct from (n -> k);
    if ch is null then return null; end if;
  else
    select jsonb_object_agg(k, public.audit_value(r -> k))
      into ch
      from jsonb_object_keys(r) k
     where k <> all (skip) and k <> 'id' and jsonb_typeof(r -> k) <> 'null';
  end if;
  v_label := coalesce(
    nullif(trim(coalesce(r ->> 'first_name', '') || ' ' || coalesce(r ->> 'last_name', '')), ''),
    r ->> 'name', r ->> 'rego', r ->> 'title', r ->> 'number', r ->> 'email', r ->> 'reason');
  insert into public.activity_log (action, user_id, entity, entity_id, meta)
  values (tg_argv[0] || '_' || case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end,
          auth.uid(), tg_argv[0], coalesce(r ->> 'id', r ->> 'team_id', r ->> 'date'),
          jsonb_strip_nulls(jsonb_build_object(
            'label', v_label, 'changes', ch,
            'staff_id', r ->> 'caregiver_id', 'client_id', r ->> 'client_id')));
  return null;
end $$;

do $audit$
declare t record;
begin
  for t in select * from (values
    ('clients', 'client', 'lat,lng,mmm'),
    ('caregivers', 'staff', 'availability,current_shift_id,push_token,clients_worked_with,evv_compliance'),
    ('profiles', 'user', ''),
    ('organisation', 'account', 'onboarding_complete'),
    ('settings_payroll', 'payroll_settings', ''),
    ('shift_types', 'shift_type', ''),
    ('staff_teams', 'team', ''),
    ('staff_team_members', 'team_member', 'added_at'),
    ('sites', 'site', 'lat,lng'),
    ('vehicles', 'vehicle', ''),
    ('pay_rates', 'pay_rate', ''),
    ('legal_documents', 'policy', ''),
    ('participant_plans', 'plan', ''),
    ('plan_budgets', 'plan_budget', ''),
    ('time_off_requests', 'leave', ''),
    ('invoices', 'invoice', ''),
    ('timesheets', 'timesheet', ''),
    ('public_holidays', 'holiday', '')
  ) as x(tbl, entity, ignored)
  loop
    execute format('drop trigger if exists audit_%1$s on public.%1$I', t.tbl);
    execute format('create trigger audit_%1$s after insert or update or delete on public.%1$I for each row execute function public.trg_audit(%2$L, %3$L)',
                   t.tbl, t.entity, t.ignored);
  end loop;
end $audit$;

-- The account-wide feed: newest first, filterable, with names resolved.
create or replace function public.activity_feed(
  p_from date default null, p_to date default null, p_entity text default null, p_entity_id text default null,
  p_user uuid default null, p_search text default null, p_before bigint default null, p_limit int default 100)
returns table (id bigint, created_at timestamptz, entity text, entity_id text, action text, label text, reason text,
               user_id uuid, user_name text, meta jsonb, shift_id uuid)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare tz text := public.org_tz(); q text := nullif(trim(p_search), '');
begin
  perform public.require_office();
  return query
  select a.id, a.created_at,
         coalesce(a.entity, case when a.shift_id is not null then 'shift' else 'other' end),
         coalesce(a.entity_id, a.shift_id::text),
         a.action,
         coalesce(a.meta ->> 'label',
                  (select string_agg(c.first_name || ' ' || c.last_name, ', ' order by c.first_name)
                     from public.shift_clients sc join public.clients c on c.id = sc.client_id where sc.shift_id = a.shift_id)
                  || coalesce(' · ' || to_char(s.start_time at time zone tz, 'Dy DD Mon HH24:MI'), '')),
         a.reason, a.user_id,
         coalesce(nullif(trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email,
                  case when a.user_id is null then 'CareHub (automatic)' else 'Former user' end),
         a.meta, a.shift_id
    from public.activity_log a
    left join public.shifts s on s.id = a.shift_id
    left join public.profiles p on p.id = a.user_id
   where (p_from is null or a.created_at >= (p_from::timestamp at time zone tz))
     and (p_to is null or a.created_at < ((p_to + 1)::timestamp at time zone tz))
     and (p_entity is null or coalesce(a.entity, case when a.shift_id is not null then 'shift' else 'other' end) = p_entity)
     and (p_entity_id is null or coalesce(a.entity_id, a.shift_id::text) = p_entity_id)
     and (p_user is null or a.user_id = p_user)
     and (p_before is null or a.id < p_before)
     and (q is null or a.action ilike '%' || q || '%' or a.meta::text ilike '%' || q || '%' or coalesce(a.reason, '') ilike '%' || q || '%'
          or exists (select 1 from public.shift_clients sc join public.clients c on c.id = sc.client_id
                      where sc.shift_id = a.shift_id and (c.first_name || ' ' || c.last_name) ilike '%' || q || '%'))
   order by a.id desc
   limit least(greatest(coalesce(p_limit, 100), 1), 500);
end $$;

-- ---------------------------------------------------------------------------
-- Shift templates: saved setups the office starts new shifts from.
-- body holds the create-shift form: clients, staff, blocks, billing, site, setup and so on.
-- ---------------------------------------------------------------------------
create table if not exists public.shift_templates (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (length(trim(name)) between 1 and 80),
  description   text check (description is null or length(description) <= 300),
  shift_type_id uuid references public.shift_types on delete set null,
  site_id       uuid references public.sites on delete set null,
  body          jsonb not null default '{}'::jsonb check (jsonb_typeof(body) = 'object'),
  use_count     int not null default 0,
  last_used_at  timestamptz,
  active        boolean not null default true,
  created_by    uuid default auth.uid() references auth.users on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists shift_templates_name_uq on public.shift_templates (lower(trim(name))) where active;
alter table public.shift_templates enable row level security;
drop policy if exists shift_templates_office on public.shift_templates;
create policy shift_templates_office on public.shift_templates for all to authenticated
  using (public.is_office()) with check (public.is_office());
drop trigger if exists audit_shift_templates on public.shift_templates;
create trigger audit_shift_templates after insert or update or delete on public.shift_templates
  for each row execute function public.trg_audit('shift_template', 'use_count,last_used_at');

create or replace function public.use_shift_template(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_office();
  update public.shift_templates set use_count = use_count + 1, last_used_at = now() where id = p_id and active;
end $$;

-- ---------------------------------------------------------------------------
-- Sleepover auto clock-over. When it is on, staff clock in once at the start of an evening shift;
-- at each rostered changeover into or out of a sleepover with the same client, CareHub clocks them
-- out of one shift and into the next, so nobody is woken to tap their phone.
--   two shifts (evening, sleepover):        the final clock-out happens at the rostered end if missed
--   three shifts (evening, sleepover, AM):  the final clock-out is always manual
-- A time the worker records themselves always wins; approved shifts are never touched.
-- ---------------------------------------------------------------------------
alter table public.organisation add column if not exists auto_clock_sleepover boolean not null default false;
alter table public.shift_workers add column if not exists auto_clock_in boolean not null default false;
alter table public.shift_workers add column if not exists auto_clock_out boolean not null default false;

create or replace function public.advance_shift_chains()
returns int language plpgsql security definer set search_path = public as $$
declare
  r record; nxt uuid; n int := 0; moved int; pass int := 0; tz text := public.org_tz(); missing boolean;
begin
  if not coalesce((select auto_clock_sleepover from public.organisation limit 1), false) then return 0; end if;
  loop
    pass := pass + 1; moved := 0;
    for r in
      select w.shift_id, w.caregiver_id, w.auto_clock_in, s.end_time, s.is_sleepover, c.user_id
        from public.shift_workers w
        join public.shifts s on s.id = w.shift_id
        join public.caregivers c on c.id = w.caregiver_id
       where w.clock_in_time is not null and w.clock_out_time is null and w.approved_at is null
         and not s.deleted and s.status <> 'Cancelled'
         and s.end_time <= now() and s.end_time > now() - interval '2 days'
       order by s.end_time
    loop
      select s2.id into nxt
        from public.shifts s2
        join public.shift_workers w2 on w2.shift_id = s2.id and w2.caregiver_id = r.caregiver_id
       where s2.start_time = r.end_time and not s2.deleted and s2.status <> 'Cancelled'
         and w2.clock_in_time is null and w2.clock_out_time is null and w2.approved_at is null
         and (r.is_sleepover or s2.is_sleepover)
         and exists (select 1 from public.shift_clients a join public.shift_clients b on b.client_id = a.client_id
                      where a.shift_id = r.shift_id and b.shift_id = s2.id)
       limit 1;
      if nxt is not null then
        update public.shift_workers set clock_out_time = r.end_time, auto_clock_out = true
         where shift_id = r.shift_id and caregiver_id = r.caregiver_id;
        update public.shift_workers set clock_in_time = r.end_time, auto_clock_in = true
         where shift_id = nxt and caregiver_id = r.caregiver_id;
        update public.caregivers set current_shift_id = nxt, availability = 'On Shift' where id = r.caregiver_id;
        insert into public.activity_log (shift_id, action, reason, meta)
        values (r.shift_id, 'auto_clock_out', 'Moved to the next connected shift at the rostered time',
                jsonb_build_object('staff_id', r.caregiver_id, 'next_shift', nxt)),
               (nxt, 'auto_clock_in', 'Carried over from the connected shift before it',
                jsonb_build_object('staff_id', r.caregiver_id, 'previous_shift', r.shift_id));
        moved := moved + 1;
      elsif r.is_sleepover and r.auto_clock_in and now() >= r.end_time + interval '15 minutes' then
        -- Last shift of a two-shift sleepover that was entered automatically: finish it at the rostered end.
        update public.shift_workers set clock_out_time = r.end_time, auto_clock_out = true
         where shift_id = r.shift_id and caregiver_id = r.caregiver_id;
        update public.caregivers set current_shift_id = null, availability = 'Available'
         where id = r.caregiver_id and current_shift_id = r.shift_id;
        insert into public.activity_log (shift_id, action, reason, meta)
        values (r.shift_id, 'auto_clock_out', 'Clocked out at the rostered end of the sleepover',
                jsonb_build_object('staff_id', r.caregiver_id));
        missing := exists (select 1 from public.shift_clients sc
                            where sc.shift_id = r.shift_id
                              and not exists (select 1 from public.shift_notes sn where sn.shift_id = r.shift_id
                                                and sn.client_id = sc.client_id and sn.caregiver_id = r.caregiver_id))
                   or exists (select 1 from public.shift_tasks t where t.shift_id = r.shift_id and t.mandatory and t.done_at is null);
        if missing and r.user_id is not null then
          insert into public.notifications (user_id, title, message, type, data)
          values (r.user_id, 'Your sleepover has ended',
                  'You were clocked out at ' || to_char(r.end_time at time zone tz, 'HH24:MI') || '. Add your shift notes and tick off any tasks that are still open.',
                  'shift', jsonb_build_object('shift_id', r.shift_id));
        end if;
        moved := moved + 1;
      end if;
    end loop;
    n := n + moved;
    exit when moved = 0 or pass >= 3;
  end loop;
  return n;
end $$;

-- What the scheduler runs every few minutes: changeovers first, then late and no-show statuses.
create or replace function public.run_shift_clock()
returns jsonb language plpgsql security definer set search_path = public as $$
declare a int; b int;
begin
  a := public.advance_shift_chains();
  b := public.sync_shift_statuses();
  return jsonb_build_object('changeovers', a, 'statuses', b);
end $$;

-- ---------------------------------------------------------------------------
-- create_shifts: a block can start on the next day (evening, sleepover, then the morning after).
-- Same as round 14 otherwise.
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
      -- next_day: the block starts the day after (the morning after a sleepover)
      s_l := (d + case when coalesce((b->>'next_day')::boolean, false) then 1 else 0 end) + (b->>'start_time')::time;
      e_l := (d + case when coalesce((b->>'next_day')::boolean, false) then 1 else 0 end) + (b->>'end_time')::time;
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

-- Run the shift clock every five minutes where pg_cron is available (Supabase). Elsewhere the
-- dashboard calls run_shift_clock() when the roster opens.
do $cron$
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    raise notice 'pg_cron is not available here: %', sqlerrm;
    return;
  end;
  begin
    execute $q$select cron.unschedule('carehub-shift-clock')$q$;
  exception when others then null;
  end;
  execute $q$select cron.schedule('carehub-shift-clock', '*/5 * * * *', 'select public.run_shift_clock()')$q$;
exception when others then
  raise notice 'shift clock schedule skipped: %', sqlerrm;
end $cron$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function public.trg_audit() from public, anon, authenticated;
revoke all on function public.advance_shift_chains() from public, anon, authenticated;
revoke all on function public.activity_feed(date, date, text, text, uuid, text, bigint, int) from public, anon;
revoke all on function public.use_shift_template(uuid) from public, anon;
revoke all on function public.run_shift_clock() from public, anon;
revoke execute on function public.create_shifts(jsonb) from public, anon;
grant execute on function public.audit_value(jsonb) to authenticated;
grant execute on function public.activity_feed(date, date, text, text, uuid, text, bigint, int) to authenticated;
grant execute on function public.use_shift_template(uuid) to authenticated;
grant execute on function public.run_shift_clock() to authenticated, service_role;
grant execute on function public.create_shifts(jsonb) to authenticated, service_role;
grant select, insert, update, delete on public.shift_templates to authenticated;
