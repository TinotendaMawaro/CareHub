-- Need-to-know at clock-in, facilities, structured care plans, and messages to clients.

-- ===========================================================================
-- 1. Need to know, shown when a worker starts a shift
-- ===========================================================================
alter table public.organisation add column clock_in_need_to_know boolean not null default false;
alter table public.shift_workers add column need_to_know_read_at timestamptz;

create function public.read_need_to_know(p_shift uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.shift_workers set need_to_know_read_at = now()
   where shift_id = p_shift and caregiver_id = public.current_caregiver_id();
  if not found then raise exception 'not_assigned: you are not assigned to this shift' using errcode = '42501'; end if;
end $$;

-- ===========================================================================
-- 2. Facilities (public.sites)
-- ===========================================================================
alter table public.sites drop constraint sites_kind_check;
alter table public.sites
  add constraint sites_kind_check check (kind in ('sil_home', 'group_home', 'respite', 'day_centre', 'school', 'facility', 'community', 'other')),
  add column description   text check (char_length(description) <= 2000),
  add column property_type text check (property_type in ('provider_owned', 'rented')),
  add column external_id   text check (char_length(external_id) <= 80),
  add column max_clients   int check (max_clients > 0),
  add column max_staff     int check (max_staff > 0),
  add column parent_id     uuid references public.sites on delete set null,
  -- [{day: 1..7 (Mon=1), open: "08:00", close: "17:00"}]; empty means open all hours.
  add column hours         jsonb not null default '[]' check (jsonb_typeof(hours) = 'array'),
  -- [{label, value}]
  add column attributes    jsonb not null default '[]' check (jsonb_typeof(attributes) = 'array');

create function public.trg_site_parent()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.parent_id is null then return new; end if;
  if new.parent_id = new.id or exists (select 1 from public.sites where id = new.parent_id and parent_id is not null)
     or exists (select 1 from public.sites where parent_id = new.id) then
    raise exception 'invalid: a sub facility cannot have sub facilities of its own';
  end if;
  return new;
end $$;
create trigger sites_parent before insert or update of parent_id on public.sites
  for each row execute function public.trg_site_parent();

create table public.site_closures (
  id        uuid primary key default gen_random_uuid(),
  site_id   uuid not null references public.sites on delete cascade,
  starts_on date not null,
  ends_on   date not null,
  reason    text check (char_length(reason) <= 200),
  check (ends_on >= starts_on)
);
create index site_closures_site_idx on public.site_closures (site_id, starts_on);
create table public.site_clients (
  site_id   uuid not null references public.sites on delete cascade,
  client_id uuid not null references public.clients on delete cascade,
  primary key (site_id, client_id)
);
create table public.site_staff (
  site_id      uuid not null references public.sites on delete cascade,
  caregiver_id uuid not null references public.caregivers on delete cascade,
  primary key (site_id, caregiver_id)
);
create table public.site_tasks (
  id        uuid primary key default gen_random_uuid(),
  site_id   uuid not null references public.sites on delete cascade,
  label     text not null check (length(trim(label)) between 1 and 200),
  mandatory boolean not null default false,
  sort      int not null default 0,
  unique (site_id, label)
);
-- Questions: [{key, label, type: text|yes_no|number|choice, required, options?: [..]}]
create table public.site_forms (
  id         uuid primary key default gen_random_uuid(),
  site_id    uuid not null references public.sites on delete cascade,
  title      text not null check (length(trim(title)) between 1 and 120),
  mandatory  boolean not null default false,
  questions  jsonb not null check (jsonb_typeof(questions) = 'array' and jsonb_array_length(questions) between 1 and 50),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
create index site_forms_site_idx on public.site_forms (site_id) where active;
-- Answers are copied with their questions, so they still read correctly after the form changes.
create table public.shift_form_responses (
  id           uuid primary key default gen_random_uuid(),
  shift_id     uuid not null references public.shifts on delete cascade,
  form_id      uuid references public.site_forms on delete set null,
  title        text not null,
  answers      jsonb not null,
  caregiver_id uuid references public.caregivers on delete set null,
  submitted_at timestamptz not null default now(),
  unique (shift_id, form_id)
);

insert into public.site_clients (site_id, client_id) select site_id, id from public.clients where site_id is not null;

alter table public.shifts add column use_site_address boolean not null default true;
alter table public.shift_tasks add column site_task_id uuid references public.site_tasks on delete set null;
create index shifts_site_idx on public.shifts (site_id, date) where site_id is not null and not deleted;

-- A facility and, for a sub facility, the one it belongs to.
create function public.site_and_parent(p_site uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select id from public.sites where id = p_site
  union select parent_id from public.sites where id = p_site and parent_id is not null
$$;

create function public.trg_shift_site_before()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.split_from is not null then
    select use_site_address into new.use_site_address from public.shifts where id = new.split_from;
  end if;
  return new;
end $$;
create trigger shifts_site_before before insert on public.shifts
  for each row execute function public.trg_shift_site_before();

-- Facility tasks are copied to the shift when the facility is chosen. Unticked ones leave with it.
create function public.trg_shift_site_tasks()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    delete from public.shift_tasks where shift_id = new.id and site_task_id is not null and done_at is null;
  elsif new.split_from is not null then
    return null;
  end if;
  insert into public.shift_tasks (shift_id, label, mandatory, sort, site_task_id)
    select new.id, t.label, t.mandatory, 1000 + t.sort, t.id
      from public.site_tasks t where t.site_id in (select public.site_and_parent(new.site_id))
  on conflict (shift_id, label) do nothing;
  return null;
end $$;
create trigger shifts_site_tasks_insert after insert on public.shifts
  for each row when (new.site_id is not null) execute function public.trg_shift_site_tasks();
create trigger shifts_site_tasks_update after update of site_id on public.shifts
  for each row when (new.site_id is distinct from old.site_id) execute function public.trg_shift_site_tasks();

-- Moves one or many shifts to a facility (null = none).
create function public.set_shift_site(p_ids uuid[], p_site uuid, p_use_address boolean default true)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public.require_office();
  if p_site is not null and not exists (select 1 from public.sites where id = p_site and active) then
    raise exception 'not_found: that facility no longer exists';
  end if;
  update public.shifts set site_id = p_site, use_site_address = coalesce(p_use_address, true)
   where id = any (p_ids) and not deleted and approved_at is null;
  get diagnostics n = row_count;
  if n > 0 then
    perform public.log_activity(case when cardinality(p_ids) = 1 then p_ids[1] end, 'shift_site_changed', null,
      jsonb_build_object('count', n, 'site', (select name from public.sites where id = p_site)));
  end if;
  return n;
end $$;

-- Replaces a facility's task list. p_apply also updates shifts there that have not started.
create function public.save_site_tasks(p_site uuid, p_tasks jsonb, p_apply boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare t jsonb; i int := 0; n int := 0; ids uuid[];
begin
  perform public.require_office();
  ids := case when p_apply then array(
    select s.id from public.shifts s where not s.deleted and s.approved_at is null and s.status = 'Scheduled' and s.start_time > now()
       and s.site_id in (select id from public.sites where id = p_site or parent_id = p_site)
       and not exists (select 1 from public.shift_workers w where w.shift_id = s.id and w.clock_in_time is not null)) else '{}' end;
  delete from public.shift_tasks st using public.site_tasks d
   where st.site_task_id = d.id and d.site_id = p_site and st.shift_id = any (ids) and st.done_at is null
     and not exists (select 1 from jsonb_array_elements(p_tasks) e where trim(e->>'label') = d.label);
  delete from public.site_tasks d where d.site_id = p_site
     and not exists (select 1 from jsonb_array_elements(p_tasks) e where trim(e->>'label') = d.label);
  for t in select * from jsonb_array_elements(p_tasks) loop
    continue when coalesce(trim(t->>'label'), '') = '';
    insert into public.site_tasks (site_id, label, mandatory, sort)
    values (p_site, trim(t->>'label'), coalesce((t->>'mandatory')::boolean, false), i)
    on conflict (site_id, label) do update set mandatory = excluded.mandatory, sort = excluded.sort;
    i := i + 1;
  end loop;
  insert into public.shift_tasks (shift_id, label, mandatory, sort, site_task_id)
    select s, k.label, k.mandatory, 1000 + k.sort, k.id from unnest(ids) s cross join public.site_tasks k where k.site_id = p_site
  on conflict (shift_id, label) do update set mandatory = excluded.mandatory where shift_tasks.site_task_id is not null;
  return cardinality(ids);
end $$;

-- Same as before, except a shift can belong to a facility and still start at the client's address.
create or replace function public.shift_geofence_target(p_shift uuid)
returns table (lat double precision, lng double precision, radius_m int, label text)
language sql stable security definer set search_path = public as $$
  with s as (select * from public.shifts where id = p_shift),
  org as (select default_geofence_radius_m r from public.organisation limit 1),
  cands as (
    select 1 as pri, false as secondary, st.lat, st.lng, coalesce(st.geofence_radius_m, org.r) as radius_m,
           st.name as label
      from s join public.sites st on st.id = s.site_id, org
     where st.lat is not null and st.lng is not null and s.use_site_address
    union all
    select 2, (c.id <> s.client_id), c.lat, c.lng, coalesce(c.geofence_radius_m, org.r),
           c.first_name || ' ' || c.last_name
      from s join public.shift_clients sc on sc.shift_id = s.id
             join public.clients c on c.id = sc.client_id, org
     where c.lat is not null and c.lng is not null
  )
  select cands.lat, cands.lng, cands.radius_m, cands.label from cands order by pri, secondary, label limit 1
$$;

-- Facility documents live with every other document. "Visible to staff" attaches them to shifts there.
alter table public.documents
  add column site_id uuid references public.sites on delete cascade,
  add constraint documents_site_owner check (site_id is null or (caregiver_id is null and client_id is null));
create index documents_site_idx on public.documents (site_id) where site_id is not null;

create function public.worker_at_site(p_site uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.shifts s join public.shift_workers sw on sw.shift_id = s.id
     where sw.caregiver_id = public.current_caregiver_id() and not s.deleted and s.status <> 'Cancelled'
       and p_site in (select public.site_and_parent(s.site_id))
       and s.start_time between now() - interval '7 days' and now() + interval '14 days')
$$;
drop policy documents_worker_read on public.documents;
create policy documents_worker_read on public.documents for select to authenticated
  using (
    not archived and (
      caregiver_id = public.current_caregiver_id()
      or (visible_to_staff and status = 'approved' and caregiver_id is null and client_id is null and site_id is null)
      or (visible_to_staff and status = 'approved' and client_id is not null and public.worker_supports_client(client_id))
      or (visible_to_staff and status = 'approved' and site_id is not null and public.worker_at_site(site_id))
    )
  );
drop policy documents_worker_insert on public.documents;
create policy documents_worker_insert on public.documents for insert to authenticated
  with check (caregiver_id = public.current_caregiver_id() and client_id is null and site_id is null);

-- Forms for a shift are looked up, not copied, so one added after booking still appears.
create function public.shift_forms(p_shift uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_office() or public.is_worker_on(p_shift)) then
    raise exception 'forbidden: you are not on this shift' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'mandatory', x.mandatory, 'questions', x.questions, 'added_later', x.added_later,
             'response', case when x.answers is not null then jsonb_build_object('answers', x.answers, 'by', x.by, 'at', x.at) end) order by x.title)
      from (
        select f.id, f.title, f.mandatory, f.questions, f.created_at > s.created_at as added_later, r.answers, c.name as by, r.submitted_at as at
          from public.shifts s join public.site_forms f on f.active and f.site_id in (select public.site_and_parent(s.site_id))
          left join public.shift_form_responses r on r.shift_id = s.id and r.form_id = f.id
          left join public.caregivers c on c.id = r.caregiver_id
         where s.id = p_shift
        union all
        -- Answered before the facility or its forms changed.
        select null, r.title, false, '[]', false, r.answers, c.name, r.submitted_at
          from public.shift_form_responses r join public.shifts s on s.id = r.shift_id left join public.caregivers c on c.id = r.caregiver_id
         where r.shift_id = p_shift and not exists (select 1 from public.site_forms f
                 where f.id = r.form_id and f.active and f.site_id in (select public.site_and_parent(s.site_id)))) x), '[]');
end $$;

-- A worker records things only on a shift of theirs that they have started and nobody has approved.
create function public.require_on_shift(p_shift uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare cg uuid := public.current_caregiver_id();
begin
  if cg is null or not exists (select 1 from public.shift_workers where shift_id = p_shift and caregiver_id = cg) then
    raise exception 'not_assigned: you are not assigned to this shift' using errcode = '42501';
  end if;
  if not exists (select 1 from public.shift_workers where shift_id = p_shift and caregiver_id = cg and clock_in_time is not null) then
    raise exception 'not_started: start the shift first';
  end if;
  if exists (select 1 from public.shifts where id = p_shift and approved_at is not null) then
    raise exception 'shift_locked: this shift is approved';
  end if;
  return cg;
end $$;

-- p_answers: {question key: answer}
create function public.submit_shift_form(p_shift uuid, p_form uuid, p_answers jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare cg uuid := public.require_on_shift(p_shift); f public.site_forms%rowtype; missing text;
begin
  select * into f from public.site_forms where id = p_form and active
     and site_id in (select public.site_and_parent(s.site_id) from public.shifts s where s.id = p_shift);
  if not found then raise exception 'not_found: this form is no longer needed for the shift'; end if;
  select string_agg(q->>'label', ', ') into missing from jsonb_array_elements(f.questions) q
   where coalesce((q->>'required')::boolean, false) and coalesce(trim(p_answers->>(q->>'key')), '') = '';
  if missing is not null then raise exception 'answers_required: please answer: %', missing; end if;
  insert into public.shift_form_responses (shift_id, form_id, title, answers, caregiver_id)
  values (p_shift, f.id, f.title,
          (select jsonb_agg(jsonb_build_object('key', q->>'key', 'label', q->>'label', 'value', left(coalesce(p_answers->>(q->>'key'), ''), 4000))) from jsonb_array_elements(f.questions) q), cg)
  on conflict (shift_id, form_id) do update set title = excluded.title, answers = excluded.answers, caregiver_id = excluded.caregiver_id, submitted_at = now();
end $$;

-- Hours and pay per worker at chosen facilities (their sub facilities included) in a pay period.
create function public.timesheet_site_totals(p_period uuid, p_sites uuid[])
returns table (caregiver_id uuid, shifts int, pending int, hours numeric, pay numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_office();
  return query
    select sw.caregiver_id, count(*) filter (where sw.approved_at is not null)::int, count(*) filter (where sw.approved_at is null)::int,
           coalesce(sum(sw.approved_hours), 0), coalesce(sum(sw.pay_amount), 0)
      from public.pay_periods p join public.shifts s on s.date between p.period_start and p.period_end
      join public.shift_workers sw on sw.shift_id = s.id
     where p.id = p_period and not s.deleted and (s.status <> 'Cancelled' or s.cancel_pay)
       and s.site_id in (select x.id from public.sites x where x.id = any (p_sites) or x.parent_id = any (p_sites))
     group by sw.caregiver_id;
end $$;

-- ===========================================================================
-- 3. Care plans: focus areas > goals > tasks, recorded on shifts
-- ===========================================================================
-- The old table was never used by a screen. Anything in it becomes a draft, so nothing reaches staff unchecked.
alter table public.care_plans alter column status drop default;
update public.care_plans set status = 'draft';
alter table public.care_plans
  alter column status set default 'draft',
  -- Planned, active and completed follow from an enabled plan's dates.
  add constraint care_plans_status_check check (status in ('draft', 'enabled', 'archived')),
  add constraint care_plans_dates_check check (end_date is null or end_date >= start_date) not valid,
  add constraint care_plans_enabled_check check (status <> 'enabled' or end_date is not null),
  add column review_date date,
  add column reviewed_at timestamptz,
  add column reviewed_by uuid references auth.users on delete set null;
create index care_plans_client_idx on public.care_plans (client_id, start_date);

create table public.care_plan_focus (
  id          uuid primary key default gen_random_uuid(),
  plan_id     uuid not null references public.care_plans on delete cascade,
  name        text not null check (length(trim(name)) between 1 and 120),
  description text check (char_length(description) <= 2000),
  created_at  timestamptz not null default clock_timestamp()
);
create table public.care_plan_goals (
  id               uuid primary key default gen_random_uuid(),
  plan_id          uuid not null references public.care_plans on delete cascade,
  focus_id         uuid not null references public.care_plan_focus,
  name             text not null check (length(trim(name)) between 1 and 160),
  description      text check (char_length(description) <= 2000),
  colour           text not null default '#0EA5E9' check (colour ~ '^#[0-9A-Fa-f]{6}$'),
  tracking         text not null default 'none' check (tracking in ('none', 'percent', 'per_shift')),
  comment_required boolean not null default false,
  progress         int not null default 0 check (progress between 0 and 100),
  updated_at       timestamptz not null default now(),
  created_at       timestamptz not null default clock_timestamp()
);
create table public.care_plan_tasks (
  id             uuid primary key default gen_random_uuid(),
  plan_id        uuid not null references public.care_plans on delete cascade,
  goal_id        uuid not null references public.care_plan_goals,
  name           text not null check (length(trim(name)) between 1 and 160),
  description    text check (char_length(description) <= 2000),
  -- Empty means any time / any day.
  times          text[] not null default '{}' check (times <@ array['morning', 'afternoon', 'evening', 'night']),
  weekdays       int[] not null default '{}' check (weekdays <@ array[1, 2, 3, 4, 5, 6, 7]),
  every_weeks    int not null default 1 check (every_weeks between 1 and 12),
  mandatory      boolean not null default false,
  allow_multiple boolean not null default false,
  created_at     timestamptz not null default clock_timestamp()
);
create index care_plan_focus_plan_idx on public.care_plan_focus (plan_id);
create index care_plan_goals_plan_idx on public.care_plan_goals (plan_id);
create index care_plan_tasks_plan_idx on public.care_plan_tasks (plan_id);

-- What staff recorded. Names are copied so history still reads after the plan changes.
create table public.care_entries (
  id           uuid primary key default gen_random_uuid(),
  plan_id      uuid not null references public.care_plans on delete cascade,
  client_id    uuid not null references public.clients on delete cascade,
  goal_id      uuid references public.care_plan_goals on delete set null,
  task_id      uuid references public.care_plan_tasks on delete set null,
  kind         text not null check (kind in ('task', 'goal')),
  name         text not null,
  shift_id     uuid references public.shifts on delete set null,
  caregiver_id uuid references public.caregivers on delete set null,
  outcome      text check (outcome in ('done', 'not_done')),
  progress     int check (progress between 0 and 100),
  note         text check (char_length(note) <= 2000),
  recorded_at  timestamptz not null default now()
);
create index care_entries_plan_idx on public.care_entries (plan_id, recorded_at desc);
create index care_entries_shift_idx on public.care_entries (shift_id);

create table public.care_plan_log (
  id      bigint generated always as identity primary key,
  plan_id uuid not null references public.care_plans on delete cascade,
  action  text not null,
  detail  jsonb not null default '{}',
  user_id uuid references auth.users on delete set null default auth.uid(),
  at      timestamptz not null default now()
);
create index care_plan_log_plan_idx on public.care_plan_log (plan_id, at desc);

create function public.today_local()
returns date language sql stable set search_path = public as $$ select (now() at time zone public.org_tz())::date $$;

create function public.log_care_plan(p_plan uuid, p_action text, p_detail jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into public.care_plan_log (plan_id, action, detail) values (p_plan, p_action, p_detail)
$$;

-- Finished and archived plans are a record: nothing in them changes. Goals and tasks stay inside one plan.
create function public.trg_care_plan_part()
returns trigger language plpgsql security definer set search_path = public as $$
declare p public.care_plans%rowtype; r jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end); v_what text;
begin
  select * into p from public.care_plans where id = (r->>'plan_id')::uuid;
  if not found then return case when tg_op = 'DELETE' then old else new end; end if;
  -- Staff recording progress is not an edit of the plan.
  if tg_op = 'UPDATE' and current_setting('carehub.care_progress', true) = 'on' then return new; end if;
  if p.status = 'archived' or (p.status = 'enabled' and p.end_date < public.today_local()) then
    raise exception 'plan_closed: this care plan has finished, so it can no longer be changed';
  end if;
  if tg_op <> 'DELETE' then
    if tg_table_name = 'care_plan_goals' and not exists (select 1 from public.care_plan_focus where id = (r->>'focus_id')::uuid and plan_id = p.id) then
      raise exception 'invalid: choose a focus area from this care plan';
    elsif tg_table_name = 'care_plan_tasks' and not exists (select 1 from public.care_plan_goals where id = (r->>'goal_id')::uuid and plan_id = p.id) then
      raise exception 'invalid: choose a goal from this care plan';
    end if;
  elsif tg_table_name = 'care_plan_focus' and exists (select 1 from public.care_plan_goals where focus_id = old.id) then
    raise exception 'in_use: remove the goals under this focus area first';
  elsif tg_table_name = 'care_plan_goals' and exists (select 1 from public.care_plan_tasks where goal_id = old.id) then
    raise exception 'in_use: remove the tasks under this goal first';
  end if;
  if p.status = 'enabled' then
    v_what := case tg_table_name when 'care_plan_focus' then 'focus area' when 'care_plan_goals' then 'goal' else 'task' end;
    perform public.log_care_plan(p.id, 'plan_edited', jsonb_build_object('what', v_what, 'name', r->>'name', 'change', lower(tg_op)));
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger care_plan_focus_guard before insert or update or delete on public.care_plan_focus for each row execute function public.trg_care_plan_part();
create trigger care_plan_goals_guard before insert or update or delete on public.care_plan_goals for each row execute function public.trg_care_plan_part();
create trigger care_plan_tasks_guard before insert or update or delete on public.care_plan_tasks for each row execute function public.trg_care_plan_part();

-- p: { id?, client_id, title, start_date, end_date, review_date, copy_active }
create function public.save_care_plan(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p->>'id', '')::uuid; c public.care_plans%rowtype; src uuid; o record; n uuid;
  v_title text := trim(p->>'title'); a date := nullif(p->>'start_date', '')::date; b date := nullif(p->>'end_date', '')::date; r date := nullif(p->>'review_date', '')::date;
begin
  perform public.require_office();
  if v_id is not null then
    select * into c from public.care_plans where id = v_id for update;
    if not found then raise exception 'not_found: that care plan no longer exists'; end if;
    if c.status <> 'draft' then raise exception 'invalid: only a draft can be renamed or have its dates changed'; end if;
  end if;
  if coalesce(v_title, '') = '' then raise exception 'invalid: give the plan a name'; end if;
  if a is null or b is null then raise exception 'invalid: choose a start and end date'; end if;
  if b < a then raise exception 'invalid: the end date is before the start date'; end if;
  if r is not null and (r < a or r > b) then raise exception 'invalid: the review date must fall inside the plan'; end if;
  if v_id is not null then
    update public.care_plans set title = v_title, start_date = a, end_date = b, review_date = r, modified_by = auth.uid(), modified_at = now() where id = v_id;
    return v_id;
  end if;
  insert into public.care_plans (client_id, title, start_date, end_date, review_date, status, created_by)
  values ((p->>'client_id')::uuid, v_title, a, b, r, 'draft', auth.uid()) returning id into v_id;
  if coalesce((p->>'copy_active')::boolean, false) then
    select id into src from public.care_plans where client_id = (p->>'client_id')::uuid and status = 'enabled' and start_date <= public.today_local()
     order by end_date desc limit 1;
    create temp table if not exists care_copy (old_id uuid primary key, new_id uuid not null) on commit drop;
    truncate care_copy;
    insert into care_copy select id, gen_random_uuid() from public.care_plan_focus where plan_id = src
      union all select id, gen_random_uuid() from public.care_plan_goals where plan_id = src;
    insert into public.care_plan_focus (id, plan_id, name, description, created_at)
      select m.new_id, v_id, f.name, f.description, f.created_at from public.care_plan_focus f join care_copy m on m.old_id = f.id where f.plan_id = src;
    insert into public.care_plan_goals (id, plan_id, focus_id, name, description, colour, tracking, comment_required, progress, created_at)
      select m.new_id, v_id, fm.new_id, g.name, g.description, g.colour, g.tracking, g.comment_required, g.progress, g.created_at
        from public.care_plan_goals g join care_copy m on m.old_id = g.id join care_copy fm on fm.old_id = g.focus_id where g.plan_id = src;
    insert into public.care_plan_tasks (plan_id, goal_id, name, description, times, weekdays, every_weeks, mandatory, allow_multiple, created_at)
      select v_id, gm.new_id, t.name, t.description, t.times, t.weekdays, t.every_weeks, t.mandatory, t.allow_multiple, t.created_at
        from public.care_plan_tasks t join care_copy gm on gm.old_id = t.goal_id where t.plan_id = src;
  end if;
  perform public.log_care_plan(v_id, 'plan_created', jsonb_build_object('copied_from', src));
  return v_id;
end $$;

-- What enabling a plan would do to others it overlaps:
--   covered completely: archived; started earlier: ends the day before; starts inside: starts the day after.
create function public.care_plan_overlaps(p_plan uuid)
returns table (id uuid, title text, start_date date, end_date date, change text, new_start date, new_end date)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_office();
  return query
    select o.id, o.title, o.start_date, o.end_date,
           case when o.start_date >= n.start_date and o.end_date <= n.end_date then 'archive' when o.start_date < n.start_date then 'shorten' else 'delay' end,
           case when o.start_date >= n.start_date and o.end_date > n.end_date then n.end_date + 1 else o.start_date end,
           case when o.start_date < n.start_date then n.start_date - 1 else o.end_date end
      from public.care_plans n join public.care_plans o on o.client_id = n.client_id and o.id <> n.id and o.status = 'enabled'
       and o.start_date <= n.end_date and o.end_date >= n.start_date
     where n.id = p_plan and o.end_date >= public.today_local()
     order by o.start_date;
end $$;

create function public.enable_care_plan(p_plan uuid, p_adjust boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare p public.care_plans%rowtype; o record;
begin
  perform public.require_office();
  select * into p from public.care_plans where id = p_plan;
  if not found then raise exception 'not_found: that care plan no longer exists'; end if;
  -- One plan for a client is enabled at a time, so two people cannot create an overlap.
  perform 1 from public.clients where id = p.client_id for update;
  select * into p from public.care_plans where id = p_plan for update;
  if p.status <> 'draft' then raise exception 'invalid: only a draft can be enabled'; end if;
  if p.end_date is null then raise exception 'invalid: add an end date first'; end if;
  if p.end_date < public.today_local() then raise exception 'invalid: this plan has already ended. Change its dates first.'; end if;
  if not exists (select 1 from public.care_plan_goals where plan_id = p_plan) then raise exception 'invalid: add at least one goal first'; end if;
  for o in select * from public.care_plan_overlaps(p_plan) loop
    if not p_adjust then raise exception 'overlap: this plan overlaps "%"', o.title; end if;
    update public.care_plans set status = case when o.change = 'archive' then 'archived' else status end, start_date = o.new_start, end_date = o.new_end,
           review_date = case when review_date between o.new_start and o.new_end then review_date end, modified_by = auth.uid(), modified_at = now() where id = o.id;
    perform public.log_care_plan(o.id, case when o.change = 'archive' then 'plan_archived' else 'dates_changed' end,
      jsonb_build_object('because', p.title, 'old_start', o.start_date, 'old_end', o.end_date, 'new_start', o.new_start, 'new_end', o.new_end));
  end loop;
  update public.care_plans set status = 'enabled', modified_by = auth.uid(), modified_at = now() where id = p_plan;
  perform public.log_care_plan(p_plan, 'plan_enabled');
end $$;

create function public.archive_care_plan(p_plan uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  perform public.require_office();
  select status into v_status from public.care_plans where id = p_plan for update;
  if v_status = 'draft' then delete from public.care_plans where id = p_plan; return; end if;
  update public.care_plans set status = 'archived', modified_by = auth.uid(), modified_at = now() where id = p_plan and status = 'enabled';
  if found then perform public.log_care_plan(p_plan, 'plan_archived'); end if;
end $$;

-- p_reviewed records a completed review; otherwise only the date moves.
create function public.review_care_plan(p_plan uuid, p_next date default null, p_reviewed boolean default true)
returns void language plpgsql security definer set search_path = public as $$
declare p public.care_plans%rowtype;
begin
  perform public.require_office();
  select * into p from public.care_plans where id = p_plan for update;
  if not found then raise exception 'not_found: that care plan no longer exists'; end if;
  if p.status <> 'enabled' or p.end_date < public.today_local() then raise exception 'plan_closed: only a planned or active care plan can be reviewed'; end if;
  if p_next is not null and (p_next <= public.today_local() or p_next > p.end_date) then
    raise exception 'invalid: the next review must be after today and before the plan ends';
  end if;
  update public.care_plans set review_date = p_next, reviewed_at = case when p_reviewed then now() end, reviewed_by = case when p_reviewed then auth.uid() end where id = p_plan;
  perform public.log_care_plan(p_plan, case when p_reviewed then 'plan_reviewed' else 'review_date_changed' end, jsonb_build_object('old_date', p.review_date, 'new_date', p_next));
end $$;

-- Tasks due on a shift: right day, and a time of day the shift touches.
create function public.care_tasks_due(p_shift uuid)
returns table (client_id uuid, plan_id uuid, task_id uuid)
language sql stable security definer set search_path = public as $$
  select sc.client_id, p.id, t.id
    from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
    join public.care_plans p on p.client_id = sc.client_id and p.status = 'enabled' and s.date between p.start_date and p.end_date
    join public.care_plan_tasks t on t.plan_id = p.id
   where s.id = p_shift and s.status <> 'Cancelled'
     and (cardinality(t.weekdays) = 0 or extract(isodow from s.date)::int = any (t.weekdays))
     and (date_trunc('week', s.date)::date - date_trunc('week', p.start_date)::date) / 7 % t.every_weeks = 0
     and (cardinality(t.times) = 0 or exists (
       select 1 from generate_series(s.start_time, s.end_time - interval '1 minute', interval '15 minutes') g,
              lateral (select extract(hour from g at time zone public.org_tz())::int as h) x
        where case when x.h between 5 and 11 then 'morning' when x.h between 12 and 16 then 'afternoon' when x.h between 17 and 21 then 'evening' else 'night' end = any (t.times)))
$$;

-- Everything a worker needs from the care plans on one shift.
create function public.shift_care(p_shift uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_office() or public.is_worker_on(p_shift)) then
    raise exception 'forbidden: you are not on this shift' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('client_id', p.client_id, 'plan_id', p.id, 'title', p.title,
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'description', t.description, 'times', t.times, 'mandatory', t.mandatory,
                    'allow_multiple', t.allow_multiple, 'goal', g.name, 'colour', g.colour,
                    'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'outcome', e.outcome, 'note', e.note, 'at', e.recorded_at, 'by', c.name) order by e.recorded_at)
                        from public.care_entries e left join public.caregivers c on c.id = e.caregiver_id where e.shift_id = p_shift and e.task_id = t.id), '[]')) order by t.mandatory desc, t.created_at)
          from public.care_tasks_due(p_shift) d join public.care_plan_tasks t on t.id = d.task_id join public.care_plan_goals g on g.id = t.goal_id where d.plan_id = p.id), '[]'),
      'goals', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description, 'colour', g.colour, 'tracking', g.tracking,
                    'comment_required', g.comment_required, 'progress', g.progress, 'focus', f.name,
                    'entry', (select jsonb_build_object('outcome', e.outcome, 'progress', e.progress, 'note', e.note, 'at', e.recorded_at, 'by', c.name) from public.care_entries e
                        left join public.caregivers c on c.id = e.caregiver_id where e.shift_id = p_shift and e.goal_id = g.id and e.kind = 'goal' order by e.recorded_at desc limit 1)) order by g.created_at)
          from public.care_plan_goals g join public.care_plan_focus f on f.id = g.focus_id where g.plan_id = p.id), '[]')))
      from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
      join public.care_plans p on p.client_id = sc.client_id and p.status = 'enabled' and s.date between p.start_date and p.end_date
     where s.id = p_shift), '[]');
end $$;

-- p_outcome null removes a single answer again.
create function public.record_care_task(p_shift uuid, p_task uuid, p_outcome text, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare cg uuid := public.require_on_shift(p_shift); t public.care_plan_tasks%rowtype; d record; v_note text := nullif(trim(p_note), '');
begin
  select * into d from public.care_tasks_due(p_shift) x where x.task_id = p_task;
  if not found then raise exception 'not_found: this task is no longer part of the shift'; end if;
  select * into t from public.care_plan_tasks where id = p_task for update;
  if p_outcome is null then
    delete from public.care_entries where shift_id = p_shift and task_id = p_task and caregiver_id = cg and not t.allow_multiple;
    return;
  end if;
  if p_outcome not in ('done', 'not_done') then raise exception 'invalid: unknown outcome'; end if;
  if p_outcome = 'not_done' and v_note is null then raise exception 'note_required: say why it could not be done'; end if;
  if not t.allow_multiple then delete from public.care_entries where shift_id = p_shift and task_id = p_task; end if;
  insert into public.care_entries (plan_id, client_id, goal_id, task_id, kind, name, shift_id, caregiver_id, outcome, note)
  values (t.plan_id, d.client_id, t.goal_id, t.id, 'task', t.name, p_shift, cg, p_outcome, v_note);
end $$;

create function public.record_care_goal(p_shift uuid, p_goal uuid, p_progress int default null, p_achieved boolean default null, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare cg uuid := public.require_on_shift(p_shift); g public.care_plan_goals%rowtype; p public.care_plans%rowtype; v_note text := nullif(trim(p_note), '');
begin
  select * into g from public.care_plan_goals where id = p_goal for update;
  select * into p from public.care_plans where id = g.plan_id;
  if g.id is null or p.status <> 'enabled' or not exists (select 1 from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
       where s.id = p_shift and sc.client_id = p.client_id and s.date between p.start_date and p.end_date) then
    raise exception 'not_found: this goal is no longer part of the shift';
  end if;
  if g.tracking = 'none' then raise exception 'invalid: progress is not recorded for this goal'; end if;
  if g.tracking = 'percent' and (p_progress is null or p_progress not between 0 and 100) then raise exception 'invalid: progress must be between 0 and 100'; end if;
  if g.tracking = 'per_shift' and p_achieved is null then raise exception 'invalid: say whether the goal was worked on'; end if;
  if g.comment_required and v_note is null then raise exception 'note_required: add a comment for this goal'; end if;
  delete from public.care_entries where shift_id = p_shift and goal_id = p_goal and kind = 'goal' and caregiver_id = cg;
  insert into public.care_entries (plan_id, client_id, goal_id, kind, name, shift_id, caregiver_id, outcome, progress, note)
  values (g.plan_id, p.client_id, g.id, 'goal', g.name, p_shift, cg, case when g.tracking = 'per_shift' then case when p_achieved then 'done' else 'not_done' end end,
          case when g.tracking = 'percent' then p_progress end, v_note);
  perform set_config('carehub.care_progress', 'on', true);
  update public.care_plan_goals set progress = coalesce(case when g.tracking = 'percent' then p_progress end, progress), updated_at = now() where id = p_goal;
  perform set_config('carehub.care_progress', '', true);
end $$;

-- Required facility forms and care tasks must be answered before a worker ends their own shift.
create function public.shift_end_needs_records()
returns trigger language plpgsql security definer set search_path = public as $$
declare missing text;
begin
  if new.caregiver_id is distinct from public.current_caregiver_id() or public.is_office() then return new; end if;
  select string_agg(x->>'title', ', ') into missing from jsonb_array_elements(public.shift_forms(new.shift_id)) x
   where (x->>'mandatory')::boolean and x->'response' = 'null';
  if missing is not null then raise exception 'forms_required: fill in this form first: %', missing; end if;
  select string_agg(t.name, ', ' order by t.created_at) into missing
    from public.care_tasks_due(new.shift_id) d join public.care_plan_tasks t on t.id = d.task_id
   where t.mandatory and not exists (select 1 from public.care_entries e where e.shift_id = new.shift_id and e.task_id = t.id);
  if missing is not null then raise exception 'care_tasks_required: record these care plan tasks first: %', missing; end if;
  return new;
end $$;
create trigger shift_end_needs_records before update of clock_out_time on public.shift_workers
  for each row when (old.clock_out_time is null and new.clock_out_time is not null) execute function public.shift_end_needs_records();

-- The client list also flags care plan reviews.
drop function public.client_attention();
create function public.client_attention()
returns table (client_id uuid, docs_due int, docs_missing int, info_gaps int, fund_issue text, next_shift_at timestamptz, care_issue text)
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
      where sc.client_id = c.id and not s.deleted and s.status <> 'Cancelled' and s.start_time > now()),
    (select case when k.review_date < t.d then 'Care plan review overdue' when k.review_date <= t.d + 7 then 'Care plan review due ' || to_char(k.review_date, 'FMDD Mon')
                 when k.end_date <= t.d + 30 and not exists (select 1 from public.care_plans n where n.client_id = c.id and n.status = 'enabled' and n.start_date > k.end_date)
                   then 'Care plan ends ' || to_char(k.end_date, 'FMDD Mon') end
       from public.care_plans k where k.client_id = c.id and k.status = 'enabled' and t.d between k.start_date and k.end_date limit 1)
  from public.clients c cross join (select (now() at time zone public.org_tz())::date as d) t
  where c.archived_at is null and public.is_office()
$$;

-- ===========================================================================
-- 4. Messages to and from clients. Sending happens on the server, which writes these rows.
-- ===========================================================================
create table public.client_messages (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid references public.clients on delete cascade,
  channel     text not null check (channel in ('email', 'sms')),
  direction   text not null check (direction in ('out', 'in')),
  address     text not null,
  subject     text,
  body        text not null,
  attachments jsonb not null default '[]',
  status      text not null check (status in ('sending', 'sent', 'failed', 'received')),
  error       text,
  provider_id text,
  batch_id    uuid,
  sent_by     uuid references auth.users on delete set null,
  read_at     timestamptz,
  created_at  timestamptz not null default now(),
  -- Pressing Send twice cannot message someone twice.
  unique (batch_id, client_id)
);
create unique index client_messages_provider_idx on public.client_messages (channel, provider_id) where provider_id is not null;
create index client_messages_client_idx on public.client_messages (client_id, created_at desc);

create function public.mark_client_messages_read(p_client uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_office();
  update public.client_messages set read_at = now() where client_id = p_client and direction = 'in' and read_at is null;
end $$;

-- A text arriving from the phone company. Matched on the last nine digits, so 04.. and +614.. are the same number.
create function public.receive_client_sms(p_from text, p_body text, p_sid text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_client uuid; v_id uuid; v_name text; v_to uuid; tail text := right(regexp_replace(coalesce(p_from, ''), '\D', '', 'g'), 9);
begin
  if length(tail) = 9 then
    select c.id, trim(c.first_name || ' ' || coalesce(c.last_name, '')) into v_client, v_name from public.clients c
     where right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 9) = tail
     order by (select max(m.created_at) from public.client_messages m where m.client_id = c.id and m.channel = 'sms' and m.direction = 'out') desc nulls last, c.archived_at nulls first limit 1;
  end if;
  insert into public.client_messages (client_id, channel, direction, address, body, status, provider_id)
  values (v_client, 'sms', 'in', p_from, coalesce(p_body, ''), 'received', p_sid) on conflict do nothing returning id into v_id;
  if v_id is null then return null; end if;
  select m.sent_by into v_to from public.client_messages m join public.profiles p on p.id = m.sent_by and p.active
   where m.client_id = v_client and m.channel = 'sms' and m.direction = 'out' order by m.created_at desc limit 1;
  insert into public.notifications (user_id, title, message, type, data)
    select p.id, 'Text from ' || coalesce(v_name, p_from), left(coalesce(p_body, ''), 300), 'client_message', jsonb_build_object('client_id', v_client)
      from public.profiles p where p.active and (p.id = v_to or (v_to is null and p.role in ('admin', 'manager', 'office')));
  return v_id;
end $$;

-- ===========================================================================
-- Access
-- ===========================================================================
do $$
declare t text;
begin
  foreach t in array array['site_closures', 'site_clients', 'site_staff', 'site_tasks', 'site_forms'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_office()) with check (public.is_office())', t || '_office', t);
  end loop;
  foreach t in array array['care_plan_focus', 'care_plan_goals', 'care_plan_tasks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_office()) with check (public.is_office())', t || '_office', t);
  end loop;
  foreach t in array array['shift_form_responses', 'care_entries', 'care_plan_log', 'client_messages'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_office())', t || '_read', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
  end loop;
end $$;
-- Workers read plans through shift_care, for the shifts they are on. Plans themselves change only through the functions above.
drop policy care_plans_read on public.care_plans;
drop policy care_plans_write on public.care_plans;
create policy care_plans_office on public.care_plans for select to authenticated using (public.is_office());
revoke insert, update, delete on public.care_plans from anon, authenticated;

revoke execute on function public.site_and_parent(uuid), public.trg_site_parent(), public.trg_shift_site_before(), public.trg_shift_site_tasks(), public.trg_care_plan_part(),
  public.shift_end_needs_records(), public.require_on_shift(uuid), public.log_care_plan(uuid, text, jsonb), public.care_tasks_due(uuid),
  public.receive_client_sms(text, text, text) from public, anon, authenticated;
grant execute on function public.receive_client_sms(text, text, text) to service_role;
revoke execute on function public.read_need_to_know(uuid), public.set_shift_site(uuid[], uuid, boolean), public.save_site_tasks(uuid, jsonb, boolean), public.shift_forms(uuid),
  public.submit_shift_form(uuid, uuid, jsonb), public.timesheet_site_totals(uuid, uuid[]), public.save_care_plan(jsonb), public.care_plan_overlaps(uuid),
  public.enable_care_plan(uuid, boolean), public.archive_care_plan(uuid), public.review_care_plan(uuid, date, boolean), public.shift_care(uuid),
  public.record_care_task(uuid, uuid, text, text), public.record_care_goal(uuid, uuid, int, boolean, text), public.client_attention(), public.mark_client_messages_read(uuid) from public, anon;
grant execute on function public.read_need_to_know(uuid), public.set_shift_site(uuid[], uuid, boolean), public.save_site_tasks(uuid, jsonb, boolean), public.shift_forms(uuid),
  public.submit_shift_form(uuid, uuid, jsonb), public.timesheet_site_totals(uuid, uuid[]), public.save_care_plan(jsonb), public.care_plan_overlaps(uuid),
  public.enable_care_plan(uuid, boolean), public.archive_care_plan(uuid), public.review_care_plan(uuid, date, boolean), public.shift_care(uuid),
  public.record_care_task(uuid, uuid, text, text), public.record_care_goal(uuid, uuid, int, boolean, text), public.client_attention(), public.mark_client_messages_read(uuid),
  public.worker_at_site(uuid), public.today_local() to authenticated;
grant select, insert, update, delete on public.site_closures, public.site_clients, public.site_staff, public.site_tasks, public.site_forms,
  public.care_plan_focus, public.care_plan_goals, public.care_plan_tasks to authenticated;
grant select on public.care_plans, public.shift_form_responses, public.care_entries, public.care_plan_log, public.client_messages to authenticated;
grant all on public.client_messages to service_role;

do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  foreach t in array array['client_messages', 'care_entries', 'shift_form_responses'] loop
    begin execute format('alter publication supabase_realtime add table public.%I', t); exception when duplicate_object then null; end;
  end loop;
end $$;
notify pgrst, 'reload schema';
