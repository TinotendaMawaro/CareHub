-- Smart matching, open shift rules, client health and risks, care plan strategies and reporting.

-- ===========================================================================
-- 1. Qualifications and support needs
-- ===========================================================================
alter table public.organisation
  add column match_default text not null default 'none' check (match_default in ('strict', 'partial', 'none')),
  add column match_editors text not null default 'admin' check (match_editors in ('admin', 'office'));

create function public.can_edit_match()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin() or (public.is_office() and exists (select 1 from public.organisation where match_editors = 'office'))
$$;

create table public.qualifications (
  id                uuid primary key default gen_random_uuid(),
  name              text not null check (char_length(trim(name)) between 1 and 80),
  description       text check (char_length(description) <= 300),
  -- Staff hold it for as long as an approved document of this category is current.
  document_category text check (char_length(document_category) <= 80),
  created_at        timestamptz not null default now()
);
create unique index qualifications_name on public.qualifications (lower(trim(name)));
insert into public.qualifications (name, document_category)
select n, n from unnest(array['NDIS Worker Screening Check', 'Working With Children Check', 'Police Check', 'First Aid', 'CPR',
  'NDIS Worker Orientation Module', 'Driver Licence', 'Vaccination Record']) n;

create table public.staff_qualifications (
  caregiver_id     uuid not null references public.caregivers on delete cascade,
  qualification_id uuid not null references public.qualifications on delete cascade,
  expires_on       date,
  note             text check (char_length(note) <= 300),
  primary key (caregiver_id, qualification_id)
);
-- Kept apart from the staff record because some of it is sensitive: only the office reads it.
create table public.staff_match_profiles (
  caregiver_id uuid primary key references public.caregivers on delete cascade,
  gender       text check (char_length(gender) <= 40),
  religion     text check (char_length(religion) <= 60),
  languages    text[] not null default '{}' check (cardinality(languages) <= 20),
  home_lat     double precision check (home_lat between -90 and 90),
  home_lng     double precision check (home_lng between -180 and 180),
  check ((home_lat is null) = (home_lng is null))
);

create table public.support_needs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(trim(name)) between 1 and 80),
  description text check (char_length(description) <= 500),
  created_at  timestamptz not null default now()
);
create unique index support_needs_name on public.support_needs (lower(trim(name)));
create table public.support_need_qualifications (
  need_id          uuid not null references public.support_needs on delete cascade,
  qualification_id uuid not null references public.qualifications on delete cascade,
  primary key (need_id, qualification_id)
);
create table public.client_support_needs (
  client_id uuid not null references public.clients on delete cascade,
  need_id   uuid not null references public.support_needs on delete cascade,
  primary key (client_id, need_id)
);
create table public.client_qualifications (
  client_id        uuid not null references public.clients on delete cascade,
  qualification_id uuid not null references public.qualifications on delete cascade,
  primary key (client_id, qualification_id)
);
-- One match per list is enough: a client who asks for English or Chinese suits someone who speaks either.
create table public.client_match_preferences (
  client_id uuid primary key references public.clients on delete cascade,
  genders   text[] not null default '{}' check (cardinality(genders) <= 10),
  religions text[] not null default '{}' check (cardinality(religions) <= 20),
  languages text[] not null default '{}' check (cardinality(languages) <= 20)
);
create table public.client_excluded_staff (
  client_id    uuid not null references public.clients on delete cascade,
  caregiver_id uuid not null references public.caregivers on delete cascade,
  reason       text check (char_length(reason) <= 300),
  created_at   timestamptz not null default now(),
  primary key (client_id, caregiver_id)
);

create function public.staff_holds(p_caregiver uuid, p_qualification uuid, p_on date)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_qualifications s where s.caregiver_id = p_caregiver and s.qualification_id = p_qualification
                    and (s.expires_on is null or s.expires_on >= p_on))
      or exists (select 1 from public.qualifications q join public.documents d on lower(d.category) = lower(q.document_category)
                  where q.id = p_qualification and d.caregiver_id = p_caregiver and not d.archived and d.status = 'approved'
                    and (d.expiry_date is null or d.expiry_date >= p_on))
$$;

-- How well staff meet everything these clients need between them, as at a date.
create function public.requirement_match(p_clients uuid[], p_on date, p_caregiver uuid default null)
returns table (caregiver_id uuid, met text[], missing text[], percent int)
language sql stable security definer set search_path = public as $$
  with quals as (
    select q.id, q.name from public.qualifications q where q.id in (
      select cq.qualification_id from public.client_qualifications cq where cq.client_id = any (p_clients)
      union select nq.qualification_id from public.client_support_needs cn join public.support_need_qualifications nq on nq.need_id = cn.need_id where cn.client_id = any (p_clients))
  ), wishes as (
    select distinct w.kind, w.vals from public.client_match_preferences p,
      lateral (values ('Gender', p.genders), ('Religion', p.religions), ('Language', p.languages)) w(kind, vals)
     where p.client_id = any (p_clients) and cardinality(w.vals) > 0
  ), checks as (
    select c.id, q.name as label, public.staff_holds(c.id, q.id, p_on) as ok
      from public.caregivers c cross join quals q where p_caregiver is null or c.id = p_caregiver
    union all
    select c.id, w.kind || ': ' || array_to_string(w.vals, ' or '),
           exists (select 1 from unnest(w.vals) v where lower(trim(v)) in (
             select lower(trim(h)) from unnest(case w.kind when 'Gender' then array[m.gender] when 'Religion' then array[m.religion] else m.languages end) h where h is not null))
      from public.caregivers c cross join wishes w left join public.staff_match_profiles m on m.caregiver_id = c.id
     where p_caregiver is null or c.id = p_caregiver
  )
  select c.id,
         coalesce(array_agg(k.label order by k.label) filter (where k.ok), '{}'),
         coalesce(array_agg(k.label order by k.label) filter (where not k.ok), '{}'),
         case when count(k.label) = 0 then 100 else floor(100.0 * count(*) filter (where k.ok) / count(k.label))::int end
    from public.caregivers c left join checks k on k.id = c.id
   where p_caregiver is null or c.id = p_caregiver group by c.id
$$;

-- Straight-line distance from home to where the work is. Null when either place has no coordinates.
create function public.staff_distance_km(p_caregiver uuid, p_client uuid, p_site uuid default null)
returns numeric language sql stable security definer set search_path = public as $$
  select round((public.haversine_m(m.home_lat, m.home_lng, w.lat, w.lng) / 1000)::numeric, 1)
    from public.staff_match_profiles m,
         lateral (select s.lat, s.lng, 1 as pri from public.sites s where s.id = p_site and s.lat is not null and s.lng is not null
                  union all select c.lat, c.lng, 2 from public.clients c where c.id = p_client and c.lat is not null and c.lng is not null
                  order by pri limit 1) w
   where m.caregiver_id = p_caregiver and m.home_lat is not null
$$;

-- Ranked staff for one or many times. Best match first, then who is free, then the client's team, familiarity and fewest hours.
create function public.match_staff(p_clients uuid[], p_starts timestamptz[], p_ends timestamptz[], p_shift uuid default null, p_site uuid default null)
returns table (caregiver_id uuid, name text, avatar_url text, percent int, met text[], missing text[], clashes int, leave_days int,
               unavailable boolean, on_team boolean, past_shifts int, hours_this_week numeric, distance_km numeric)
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
      (select count(*)::int from times t where public.worker_clash(c.id, t.a, t.b, p_shift) is not null) as busy,
      (select count(*)::int from times t where exists (select 1 from public.time_off_requests o where o.caregiver_id = c.id and o.status = 'Approved'
          and (t.a at time zone v_tz)::date <= o.end_date and ((t.b - interval '1 minute') at time zone v_tz)::date >= o.start_date)) as away,
      c.availability = 'Unavailable' as off,
      exists (select 1 from public.client_caregivers cc where cc.caregiver_id = c.id and cc.client_id = any (p_clients) and cc.unassigned_at is null) as team,
      (select count(distinct s.id)::int from public.shift_workers sw join public.shifts s on s.id = sw.shift_id join public.shift_clients sc on sc.shift_id = s.id
        where sw.caregiver_id = c.id and sc.client_id = any (p_clients) and not s.deleted and s.status = 'Completed') as past,
      coalesce((select round(sum(extract(epoch from (s.end_time - s.start_time)) / 3600.0)::numeric, 1) from public.shift_workers sw join public.shifts s on s.id = sw.shift_id
        where sw.caregiver_id = c.id and not s.deleted and s.status <> 'Cancelled' and s.start_time >= v_week and s.start_time < v_week + interval '7 days'), 0) as hrs,
      public.staff_distance_km(c.id, p_clients[1], p_site) as km
    from public.caregivers c join public.requirement_match(p_clients, v_last) r on r.caregiver_id = c.id
      left join public.profiles p on p.id = c.user_id
    where coalesce(p.active, true) and c.contract_status = 'Active'
      and not exists (select 1 from public.client_excluded_staff x where x.caregiver_id = c.id and x.client_id = any (p_clients))
      and (p_shift is null or not exists (select 1 from public.shift_workers sw where sw.shift_id = p_shift and sw.caregiver_id = c.id))
  )
  select f.id, f.cname, f.pic, f.pct, f.ok, f.gaps, f.busy, f.away, f.off, f.team, f.past, f.hrs, f.km from found f
   order by f.pct desc, (f.busy + f.away > 0 or f.off), f.busy + f.away,
            (case when f.team then 100 else 0 end) + least(f.past, 10) * 3 - least(f.hrs, 40) * 0.5 desc, f.cname;
end $$;

-- Older screens ask for one saved shift and only want people who are free.
create or replace function public.suggest_staff(p_shift uuid, p_limit int default 10)
returns table (caregiver_id uuid, name text, avatar_url text, on_team boolean, past_shifts int, hours_this_week numeric, score numeric, reasons text[])
language plpgsql stable security definer set search_path = public as $$
declare s public.shifts%rowtype;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift;
  if not found then raise exception 'not_found: shift does not exist'; end if;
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
     where m.clashes = 0 and m.leave_days = 0
     limit greatest(1, least(p_limit, 50));
end $$;

-- ===========================================================================
-- 2. Open shifts: who may see them, and applying
-- ===========================================================================
create table public.shift_postings (
  shift_id   uuid primary key references public.shifts on delete cascade,
  match_mode text not null default 'none' check (match_mode in ('strict', 'partial', 'none')),
  approval   text not null default 'auto' check (approval in ('auto', 'manual')),
  audience   text not null default 'all' check (audience in ('all', 'client_team', 'site_staff')),
  max_km     int check (max_km between 1 and 1000),
  waitlist   boolean not null default false,
  posted_by  uuid references auth.users on delete set null default auth.uid(),
  posted_at  timestamptz not null default now()
);
create table public.shift_applications (
  shift_id     uuid not null references public.shifts on delete cascade,
  caregiver_id uuid not null references public.caregivers on delete cascade,
  state        text not null check (state in ('applied', 'waitlisted', 'accepted', 'declined', 'withdrawn')),
  applied_at   timestamptz not null default now(),
  decided_at   timestamptz,
  primary key (shift_id, caregiver_id)
);

-- May this worker see and ask for this shift? Shifts offered before these rules existed stay open to everyone.
create function public.posting_open_to(p_shift uuid, p_caregiver uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare s public.shifts%rowtype; p public.shift_postings%rowtype; ids uuid[]; m record;
begin
  select * into s from public.shifts where id = p_shift;
  if not found or p_caregiver is null then return false; end if;
  ids := array(select client_id from public.shift_clients where shift_id = p_shift order by client_id <> s.client_id);
  if exists (select 1 from public.client_excluded_staff where caregiver_id = p_caregiver and client_id = any (ids))
     or exists (select 1 from public.shift_applications where shift_id = p_shift and caregiver_id = p_caregiver and state = 'declined') then return false; end if;
  select * into p from public.shift_postings where shift_id = p_shift;
  if not found then return true; end if;
  if p.audience = 'client_team' and not exists (select 1 from public.client_caregivers where caregiver_id = p_caregiver and client_id = any (ids) and unassigned_at is null) then return false; end if;
  if p.audience = 'site_staff' and not exists (select 1 from public.site_staff where caregiver_id = p_caregiver and site_id in (select public.site_and_parent(s.site_id))) then return false; end if;
  if p.max_km is not null and coalesce(public.staff_distance_km(p_caregiver, ids[1], case when s.use_site_address then s.site_id end) > p.max_km, true) then return false; end if;
  if p.match_mode = 'none' then return true; end if;
  select * into m from public.requirement_match(ids, (s.end_time at time zone public.org_tz())::date, p_caregiver);
  return case when p.match_mode = 'strict' then cardinality(m.missing) = 0 else m.percent > 0 end;
end $$;

create function public.posting_visible(p_shift uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.shifts s left join public.shift_postings p on p.shift_id = s.id
    where s.id = p_shift and not s.deleted and s.status = 'Scheduled' and s.start_time > now()
      and ((s.caregiver_id is null and s.shift_publish_state = 'offered') or (s.caregiver_id is not null and coalesce(p.waitlist, false)))
      and public.posting_open_to(s.id, public.current_caregiver_id()))
$$;
drop policy shifts_read on public.shifts;
create policy shifts_read on public.shifts for select to authenticated
  using (public.is_office() or public.is_worker_on(id)
         or case when shift_publish_state is not null and not deleted then public.posting_visible(id) else false end);

-- p: { match_mode, approval, audience, max_km, waitlist }
create function public.post_shifts(p_shifts uuid[], p jsonb default '{}')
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
       and public.posting_open_to(s.id, c.id) and public.worker_clash(c.id, s.start_time, s.end_time, s.id) is null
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

create or replace function public.publish_shift(p_shift uuid)
returns void language plpgsql security definer set search_path = public as $$
begin perform public.post_shifts(array[p_shift]); end $$;

create function public.unpost_shift(p_shift uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_office();
  update public.shifts set shift_publish_state = null where id = p_shift and caregiver_id is null;
  delete from public.shift_applications where shift_id = p_shift;
  delete from public.shift_postings where shift_id = p_shift;
  perform public.log_activity(p_shift, 'shift_offer_ended');
end $$;

-- Returns assigned, applied or waitlisted.
create function public.apply_for_shift(p_shift uuid)
returns text language plpgsql security definer set search_path = public as $$
declare cg uuid := public.current_caregiver_id(); s public.shifts%rowtype; p public.shift_postings%rowtype; v_state text;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  select * into s from public.shifts where id = p_shift for update;
  select * into p from public.shift_postings where shift_id = p_shift;
  if s.id is null or not public.posting_visible(p_shift) or public.is_worker_on(p_shift) then
    raise exception 'unavailable: this shift is no longer available';
  end if;
  if public.worker_clash(cg, s.start_time, s.end_time, s.id) is not null then
    raise exception 'worker_clash: you already have a shift that overlaps this one';
  end if;
  v_state := case when s.caregiver_id is not null then 'waitlisted' when p.approval = 'manual' then 'applied' else 'assigned' end;
  if v_state <> 'assigned' then
    insert into public.shift_applications (shift_id, caregiver_id, state) values (p_shift, cg, v_state)
      on conflict (shift_id, caregiver_id) do update set state = excluded.state, applied_at = now(), decided_at = null where shift_applications.state <> excluded.state;
    if found then
      insert into public.notifications (user_id, title, message, type, data)
      select u.id, case v_state when 'applied' then 'Shift application' else 'Shift waitlist' end,
             (select name from public.caregivers where id = cg) || case v_state when 'applied' then ' asked for' else ' joined the waitlist for' end || ' the shift on ' || to_char(s.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI') || '.',
             'shift', jsonb_build_object('shift_id', p_shift)
        from public.profiles u where u.active and (u.id = p.posted_by or (p.posted_by is null and u.role in ('admin', 'manager', 'office')));
    end if;
    return v_state;
  end if;
  -- Taking an open shift is itself a confirmation.
  insert into public.shift_workers (shift_id, caregiver_id, role, confirmation, responded_at)
  values (p_shift, cg, 'primary', case when s.confirmation_required then 'confirmed' end, case when s.confirmation_required then now() end);
  update public.shift_offers set state = 'accepted', responded_at = now(), caregiver_id = cg where shift_id = p_shift and state = 'offered';
  return v_state;
end $$;
-- The name older versions of the staff app use.
create or replace function public.accept_offered_shift(p_shift uuid)
returns void language plpgsql security definer set search_path = public as $$
begin perform public.apply_for_shift(p_shift); end $$;

create function public.withdraw_application(p_shift uuid)
returns void language sql security definer set search_path = public as $$
  update public.shift_applications set state = 'withdrawn', decided_at = now()
   where shift_id = p_shift and caregiver_id = public.current_caregiver_id() and state in ('applied', 'waitlisted')
$$;

create function public.decide_application(p_shift uuid, p_caregiver uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = public as $$
declare s public.shifts%rowtype;
begin
  perform public.require_office();
  select * into s from public.shifts where id = p_shift for update;
  if not exists (select 1 from public.shift_applications where shift_id = p_shift and caregiver_id = p_caregiver and state in ('applied', 'waitlisted')) then
    raise exception 'not_found: this application was withdrawn or already decided';
  end if;
  if p_accept then
    if s.deleted or s.status <> 'Scheduled' then raise exception 'unavailable: this shift can no longer be filled'; end if;
    if exists (select 1 from public.shift_workers where shift_id = p_shift) then raise exception 'filled: someone is already on this shift'; end if;
    perform public.add_shift_worker(p_shift, p_caregiver, 'this', 'primary');
  else
    update public.shift_applications set state = 'declined', decided_at = now() where shift_id = p_shift and caregiver_id = p_caregiver;
    insert into public.notifications (user_id, title, message, type, data)
    select c.user_id, 'Shift not offered', 'The shift on ' || to_char(s.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI') || ' went another way. Thanks for asking.', 'shift', '{}'
      from public.caregivers c where c.id = p_caregiver and c.user_id is not null;
  end if;
end $$;

-- Keeps applications in step however a shift is filled or emptied.
create function public.trg_shift_posting()
returns trigger language plpgsql security definer set search_path = public as $$
declare s public.shifts%rowtype; p public.shift_postings%rowtype; n int;
begin
  if tg_op = 'INSERT' then
    update public.shifts set shift_publish_state = 'accepted' where id = new.shift_id and shift_publish_state = 'offered';
    select * into p from public.shift_postings where shift_id = new.shift_id;
    if not found then return null; end if;
    update public.shift_applications set state = 'accepted', decided_at = now() where shift_id = new.shift_id and caregiver_id = new.caregiver_id;
    update public.shift_applications set state = case when p.waitlist then 'waitlisted' else 'declined' end, decided_at = now()
     where shift_id = new.shift_id and caregiver_id <> new.caregiver_id and state = 'applied';
    return null;
  end if;
  update public.shift_applications set state = 'withdrawn', decided_at = now() where shift_id = old.shift_id and caregiver_id = old.caregiver_id and state = 'accepted';
  select * into s from public.shifts where id = old.shift_id;
  if s.id is null or s.deleted or s.status <> 'Scheduled' or s.start_time <= now() or exists (select 1 from public.shift_workers where shift_id = s.id) then return null; end if;
  select count(*) into n from public.shift_applications where shift_id = s.id and state = 'waitlisted';
  if n > 0 then
    insert into public.notifications (user_id, title, message, type, data)
    select u.id, 'Shift needs someone', 'The shift on ' || to_char(s.start_time at time zone public.org_tz(), 'Dy DD Mon HH24:MI') || ' is empty again. ' || n || ' on the waitlist.', 'shift', jsonb_build_object('shift_id', s.id)
      from public.profiles u where u.active and u.role in ('admin', 'manager', 'office');
  end if;
  return null;
end $$;
create trigger shift_workers_posting after insert or delete on public.shift_workers for each row execute function public.trg_shift_posting();

-- What the staff app shows beside each open shift.
create function public.open_shifts_for_me()
returns table (shift_id uuid, needs_approval boolean, filled boolean, my_state text, missing text[])
language sql stable security definer set search_path = public as $$
  select s.id, coalesce(p.approval = 'manual', false), s.caregiver_id is not null, a.state,
         (select m.missing from public.requirement_match(array(select client_id from public.shift_clients where shift_id = s.id), (s.end_time at time zone public.org_tz())::date, public.current_caregiver_id()) m)
    from public.shifts s left join public.shift_postings p on p.shift_id = s.id
      left join public.shift_applications a on a.shift_id = s.id and a.caregiver_id = public.current_caregiver_id() and a.state in ('applied', 'waitlisted')
   where s.shift_publish_state is not null and s.start_time between now() and now() + interval '30 days'
     and public.posting_visible(s.id) and not public.is_worker_on(s.id)
$$;

-- ===========================================================================
-- 3. Risks, and the documents that show each one is managed
-- ===========================================================================
create table public.client_risks (
  client_id  uuid not null references public.clients on delete cascade,
  field      text not null check (field ~ '^[a-z_]{2,40}$'),
  score      int not null check (score between 1 and 5),
  note       text check (char_length(note) <= 1000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users on delete set null default auth.uid(),
  primary key (client_id, field)
);
create table public.client_risk_history (
  id        bigint generated always as identity primary key,
  client_id uuid not null references public.clients on delete cascade,
  field     text not null,
  score     int,
  note      text,
  user_id   uuid references auth.users on delete set null default auth.uid(),
  at        timestamptz not null default now()
);
create index client_risk_history_idx on public.client_risk_history (client_id, at desc);
create function public.trg_client_risk_stamp()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
create trigger client_risks_stamp before insert or update on public.client_risks for each row execute function public.trg_client_risk_stamp();
-- After the row is written, so saving over an existing answer is logged once.
create function public.trg_client_risk()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.clients where id = old.client_id) then
      insert into public.client_risk_history (client_id, field) values (old.client_id, old.field);
    end if;
  elsif tg_op = 'INSERT' or new.score <> old.score or new.note is distinct from old.note then
    insert into public.client_risk_history (client_id, field, score, note) values (new.client_id, new.field, new.score, new.note);
  end if;
  return null;
end $$;
create trigger client_risks_track after insert or update or delete on public.client_risks for each row execute function public.trg_client_risk();

create table public.client_body (
  client_id   uuid primary key references public.clients on delete cascade,
  height_cm   numeric(5,1) not null check (height_cm between 30 and 260),
  weight_kg   numeric(5,1) not null check (weight_kg between 1 and 500),
  measured_on date not null default current_date
);

-- Every document type listed for a risk must be on file. Administrators can change the list.
create table public.risk_documents (
  field   text not null check (field ~ '^[a-z_]{2,40}$'),
  type_id uuid not null references public.client_document_types on delete cascade,
  primary key (field, type_id)
);
create temp table risk_seed (field text, type_name text) on commit drop;
insert into risk_seed values
  ('aggression', 'Behaviour Support Plan'), ('falls', 'Falls Risk Assessment'), ('falls', 'Home Safety Checklist'),
  ('wandering', 'Home Risk Assessment'), ('wandering', 'Individual Risk Assessment'), ('safeguarding', 'Individual Risk Assessment'), ('medication', 'Medication Chart'),
  ('mental_health', 'Psychologist Report'), ('medication_knowledge', 'Medication Chart'), ('motivation', 'Psychologist Report'), ('sleep', 'Psychologist Report'),
  ('takes_medicine', 'Medication Chart'), ('eating', 'Nutrition and Swallowing Plan'), ('eating', 'Personal Care Plan'), ('personal_care', 'Personal Care Plan'),
  ('swallowing', 'Nutrition and Swallowing Plan'), ('swallowing', 'Personal Care Plan'), ('mobility', 'Occupational Therapy Report'), ('mobility', 'Personal Care Plan'),
  ('vision', 'Sensory Report'), ('hearing', 'Sensory Report'), ('speech', 'Speech Pathologist Report'),
  ('home_security', 'Home Risk Assessment'), ('home_security', 'Home Safety Checklist'), ('smoke', 'Home Risk Assessment'),
  ('domestic', 'Domestic Assistance Plan'), ('domestic', 'Personal Care Plan'), ('breathing', 'Nursing Assessment'), ('breathing', 'Personal Care Plan'),
  ('skin', 'Nursing Assessment'), ('skin', 'Personal Care Plan'), ('bmi', 'Nutrition and Swallowing Plan'), ('bmi', 'Personal Care Plan');
insert into public.client_document_types (name)
  select distinct s.type_name from risk_seed s where not exists (select 1 from public.client_document_types t where lower(trim(t.name)) = lower(s.type_name));
insert into public.risk_documents (field, type_id)
  select s.field, t.id from risk_seed s join public.client_document_types t on lower(trim(t.name)) = lower(s.type_name);

-- ===========================================================================
-- 4. Client health: extra figures for the client list, and a weekly snapshot to compare with
-- ===========================================================================
create function public.client_health()
returns table (client_id uuid, docs_expired int, docs_expiring int, medication_due text, unpaid numeric, overdue numeric, unpriced_shifts int,
               forms_missing int, tasks_missed int, risk_gaps int)
language sql stable security definer set search_path = public as $$
  with t as (select public.today_local() as d),
  docs as (select x.client_id, x.type_id, x.category, x.expiry_date from public.documents x where x.client_id is not null and not x.archived and x.status = 'approved'),
  high as (
    select r.client_id, r.field from public.client_risks r where r.score >= 4
    union all select b.client_id, 'bmi' from public.client_body b where b.weight_kg / (b.height_cm / 100) ^ 2 < 18.5 or b.weight_kg / (b.height_cm / 100) ^ 2 >= 40),
  recent as (select s.id, s.site_id, s.date, s.end_time from public.shifts s where not s.deleted and s.status = 'Completed' and s.end_time > now() - interval '30 days'),
  forms as (
    select sc.client_id, count(*)::int as n from recent r join public.shift_clients sc on sc.shift_id = r.id
      join public.site_forms f on f.active and f.mandatory and f.created_at < r.end_time and f.site_id in (select public.site_and_parent(r.site_id))
     where r.site_id is not null and not exists (select 1 from public.shift_form_responses a where a.shift_id = r.id and a.form_id = f.id) group by 1),
  tasks as (
    select d.client_id, count(*)::int as n from recent r cross join lateral public.care_tasks_due(r.id) d join public.care_plan_tasks k on k.id = d.task_id and k.created_at < r.end_time
     where r.end_time > now() - interval '7 days' and not exists (select 1 from public.care_entries e where e.shift_id = r.id and e.task_id = d.task_id) group by 1)
  select c.id,
    (select count(*)::int from docs x where x.client_id = c.id and x.expiry_date < t.d),
    (select count(*)::int from docs x where x.client_id = c.id and x.expiry_date between t.d and t.d + 30),
    (select case when min(x.expiry_date) < t.d then 'expired' when min(x.expiry_date) <= t.d + 30 then 'due' end from docs x where x.client_id = c.id and x.category ilike '%medication%'),
    coalesce((select sum(i.total) from public.invoices i where i.client_id = c.id and i.status = 'sent'), 0),
    coalesce((select sum(i.total) from public.invoices i where i.client_id = c.id and i.status = 'sent' and i.due_date < t.d), 0),
    (select count(*)::int from public.shift_clients sc join public.shifts s on s.id = sc.shift_id
      where sc.client_id = c.id and not s.deleted and s.status <> 'Cancelled' and s.date between t.d - 14 and t.d + 30
        and not exists (select 1 from public.shift_segments g where g.shift_id = s.id and g.client_id = c.id)),
    coalesce(forms.n, 0), coalesce(tasks.n, 0),
    (select count(*)::int from high h where h.client_id = c.id and exists (select 1 from public.risk_documents q where q.field = h.field
        and not exists (select 1 from docs x where x.client_id = c.id and x.type_id = q.type_id and (x.expiry_date is null or x.expiry_date >= t.d))))
  from public.clients c cross join t left join forms on forms.client_id = c.id left join tasks on tasks.client_id = c.id
  where c.archived_at is null and public.is_office()
$$;

create table public.client_health_snapshots (
  week     date primary key,
  metrics  jsonb not null,
  taken_at timestamptz not null default now()
);
-- Keeps the first figures seen each week, and returns recent weeks to compare with. p_metrics: {name: count}
create function public.health_snapshots(p_metrics jsonb)
returns setof public.client_health_snapshots language plpgsql security definer set search_path = public as $$
begin
  perform public.require_office();
  if jsonb_typeof(p_metrics) is distinct from 'object' or (select count(*) from jsonb_object_keys(p_metrics)) not between 1 and 40
     or exists (select 1 from jsonb_each(p_metrics) where jsonb_typeof(value) <> 'number') then raise exception 'invalid: unexpected figures'; end if;
  insert into public.client_health_snapshots (week, metrics) values (date_trunc('week', public.today_local())::date, p_metrics) on conflict (week) do nothing;
  return query select * from public.client_health_snapshots order by week desc limit 12;
end $$;

-- ===========================================================================
-- 5. Care plans: goal dates, strategies with star ratings, and figures for reports
-- ===========================================================================
alter table public.care_plan_goals
  add column started_on  date,
  add column achieved_on date,
  add column closed_on   date,
  add constraint care_plan_goals_dates check (achieved_on >= started_on and closed_on >= started_on);

create table public.care_plan_strategies (
  id          uuid primary key default gen_random_uuid(),
  plan_id     uuid not null references public.care_plans on delete cascade,
  goal_id     uuid not null references public.care_plan_goals,
  name        text not null check (length(trim(name)) between 1 and 160),
  description text check (char_length(description) <= 2000),
  created_at  timestamptz not null default clock_timestamp()
);
create index care_plan_strategies_plan_idx on public.care_plan_strategies (plan_id);
alter table public.care_entries drop constraint care_entries_kind_check;
alter table public.care_entries
  add constraint care_entries_kind_check check (kind in ('task', 'goal', 'strategy')),
  add column strategy_id uuid references public.care_plan_strategies on delete set null,
  add column rating int check (rating between 1 and 5);

-- A goal that is achieved or closed leaves the shifts after that day.
create function public.goal_open(p_achieved date, p_closed date, p_on date)
returns boolean language sql immutable set search_path = public as $$ select coalesce(least(p_achieved, p_closed) >= p_on, true) $$;

-- The functions below are as before, with strategies and finished goals taken into account.

create or replace function public.trg_care_plan_part()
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
    elsif tg_table_name in ('care_plan_tasks', 'care_plan_strategies') and not exists (select 1 from public.care_plan_goals where id = (r->>'goal_id')::uuid and plan_id = p.id) then
      raise exception 'invalid: choose a goal from this care plan';
    end if;
  elsif tg_table_name = 'care_plan_focus' and exists (select 1 from public.care_plan_goals where focus_id = old.id) then
    raise exception 'in_use: remove the goals under this focus area first';
  elsif tg_table_name = 'care_plan_goals' and exists (select 1 from public.care_plan_tasks where goal_id = old.id) then
    raise exception 'in_use: remove the tasks under this goal first';
  elsif tg_table_name = 'care_plan_goals' and exists (select 1 from public.care_plan_strategies where goal_id = old.id) then
    raise exception 'in_use: remove the strategies under this goal first';
  end if;
  if p.status = 'enabled' then
    v_what := case tg_table_name when 'care_plan_focus' then 'focus area' when 'care_plan_goals' then 'goal' when 'care_plan_strategies' then 'strategy' else 'task' end;
    perform public.log_care_plan(p.id, 'plan_edited', jsonb_build_object('what', v_what, 'name', r->>'name', 'change', lower(tg_op)));
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

create or replace function public.save_care_plan(p jsonb)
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
      union all select id, gen_random_uuid() from public.care_plan_goals where plan_id = src and achieved_on is null and closed_on is null;
    insert into public.care_plan_focus (id, plan_id, name, description, created_at)
      select m.new_id, v_id, f.name, f.description, f.created_at from public.care_plan_focus f join care_copy m on m.old_id = f.id where f.plan_id = src;
    insert into public.care_plan_goals (id, plan_id, focus_id, name, description, colour, tracking, comment_required, progress, started_on, created_at)
      select m.new_id, v_id, fm.new_id, g.name, g.description, g.colour, g.tracking, g.comment_required, g.progress, g.started_on, g.created_at
        from public.care_plan_goals g join care_copy m on m.old_id = g.id join care_copy fm on fm.old_id = g.focus_id where g.plan_id = src;
    insert into public.care_plan_tasks (plan_id, goal_id, name, description, times, weekdays, every_weeks, mandatory, allow_multiple, created_at)
      select v_id, gm.new_id, t.name, t.description, t.times, t.weekdays, t.every_weeks, t.mandatory, t.allow_multiple, t.created_at
        from public.care_plan_tasks t join care_copy gm on gm.old_id = t.goal_id where t.plan_id = src;
    insert into public.care_plan_strategies (plan_id, goal_id, name, description, created_at)
      select v_id, gm.new_id, t.name, t.description, t.created_at from public.care_plan_strategies t join care_copy gm on gm.old_id = t.goal_id where t.plan_id = src;
  end if;
  perform public.log_care_plan(v_id, 'plan_created', jsonb_build_object('copied_from', src));
  return v_id;
end $$;

create or replace function public.care_tasks_due(p_shift uuid)
returns table (client_id uuid, plan_id uuid, task_id uuid)
language sql stable security definer set search_path = public as $$
  select sc.client_id, p.id, t.id
    from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
    join public.care_plans p on p.client_id = sc.client_id and p.status = 'enabled' and s.date between p.start_date and p.end_date
    join public.care_plan_tasks t on t.plan_id = p.id
    join public.care_plan_goals g on g.id = t.goal_id and public.goal_open(g.achieved_on, g.closed_on, s.date)
   where s.id = p_shift and s.status <> 'Cancelled'
     and (cardinality(t.weekdays) = 0 or extract(isodow from s.date)::int = any (t.weekdays))
     and (date_trunc('week', s.date)::date - date_trunc('week', p.start_date)::date) / 7 % t.every_weeks = 0
     and (cardinality(t.times) = 0 or exists (
       select 1 from generate_series(s.start_time, s.end_time - interval '1 minute', interval '15 minutes') q,
              lateral (select extract(hour from q at time zone public.org_tz())::int as h) x
        where case when x.h between 5 and 11 then 'morning' when x.h between 12 and 16 then 'afternoon' when x.h between 17 and 21 then 'evening' else 'night' end = any (t.times)))
$$;

create or replace function public.shift_care(p_shift uuid)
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
                        left join public.caregivers c on c.id = e.caregiver_id where e.shift_id = p_shift and e.goal_id = g.id and e.kind = 'goal' order by e.recorded_at desc limit 1),
                    'strategies', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'description', k.description,
                        'entry', (select jsonb_build_object('rating', e.rating, 'note', e.note, 'at', e.recorded_at, 'by', c.name) from public.care_entries e left join public.caregivers c on c.id = e.caregiver_id
                                   where e.shift_id = p_shift and e.strategy_id = k.id order by e.recorded_at desc limit 1)) order by k.created_at)
                      from public.care_plan_strategies k where k.goal_id = g.id), '[]')) order by g.created_at)
          from public.care_plan_goals g join public.care_plan_focus f on f.id = g.focus_id where g.plan_id = p.id and public.goal_open(g.achieved_on, g.closed_on, s.date)), '[]')))
      from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
      join public.care_plans p on p.client_id = sc.client_id and p.status = 'enabled' and s.date between p.start_date and p.end_date
     where s.id = p_shift), '[]');
end $$;

create or replace function public.record_care_goal(p_shift uuid, p_goal uuid, p_progress int default null, p_achieved boolean default null, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare cg uuid := public.require_on_shift(p_shift); g public.care_plan_goals%rowtype; p public.care_plans%rowtype; v_note text := nullif(trim(p_note), '');
begin
  select * into g from public.care_plan_goals where id = p_goal for update;
  select * into p from public.care_plans where id = g.plan_id;
  if g.id is null or p.status <> 'enabled' or not exists (select 1 from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
       where s.id = p_shift and sc.client_id = p.client_id and s.date between p.start_date and p.end_date) then
    raise exception 'not_found: this goal is no longer part of the shift';
  end if;
  if not public.goal_open(g.achieved_on, g.closed_on, (select date from public.shifts where id = p_shift)) then raise exception 'not_found: this goal is finished'; end if;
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

create trigger care_plan_strategies_guard before insert or update or delete on public.care_plan_strategies for each row execute function public.trg_care_plan_part();

-- p_rating null removes this worker's rating again.
create function public.record_care_strategy(p_shift uuid, p_strategy uuid, p_rating int, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare cg uuid := public.require_on_shift(p_shift); t public.care_plan_strategies%rowtype; p public.care_plans%rowtype;
begin
  select * into t from public.care_plan_strategies where id = p_strategy for update;
  select * into p from public.care_plans where id = t.plan_id;
  if t.id is null or p.status <> 'enabled' or not exists (select 1 from public.shifts s join public.shift_clients sc on sc.shift_id = s.id
       join public.care_plan_goals g on g.id = t.goal_id and public.goal_open(g.achieved_on, g.closed_on, s.date)
       where s.id = p_shift and sc.client_id = p.client_id and s.date between p.start_date and p.end_date) then
    raise exception 'not_found: this strategy is no longer part of the shift';
  end if;
  if p_rating is not null and p_rating not between 1 and 5 then raise exception 'invalid: choose one to five stars'; end if;
  delete from public.care_entries where shift_id = p_shift and strategy_id = p_strategy and caregiver_id = cg;
  if p_rating is not null then
    insert into public.care_entries (plan_id, client_id, goal_id, strategy_id, kind, name, shift_id, caregiver_id, rating, note)
    values (t.plan_id, p.client_id, t.goal_id, t.id, 'strategy', t.name, p_shift, cg, p_rating, nullif(trim(p_note), ''));
  end if;
end $$;

-- Every time a task was due between two dates, and what came of it, counted per day.
create function public.care_due(p_from date, p_to date, p_plan uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_office();
  if p_to < p_from or p_to - p_from > 400 then raise exception 'invalid: choose up to a year'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x)) from (
    select d.plan_id, d.client_id, d.task_id, s.date as on_date,
           coalesce(e.outcome, case when s.end_time < now() then 'missed' else 'pending' end) as result, count(*)::int as n
      from public.shifts s cross join lateral public.care_tasks_due(s.id) d
      join public.care_plan_tasks t on t.id = d.task_id and t.created_at < s.end_time
      left join lateral (select outcome from public.care_entries e where e.shift_id = s.id and e.task_id = d.task_id order by (e.outcome = 'done') desc limit 1) e on true
     where s.date between p_from and p_to and not s.deleted and s.status <> 'Cancelled' and (p_plan is null or d.plan_id = p_plan)
       and (p_plan is null or exists (select 1 from public.shift_clients sc join public.care_plans p on p.client_id = sc.client_id where sc.shift_id = s.id and p.id = p_plan))
     group by 1, 2, 3, 4, 5 order by 4) x), '[]');
end $$;

-- ===========================================================================
-- Access
-- ===========================================================================
do $$
declare t text;
begin
  foreach t in array array['qualifications', 'support_needs', 'support_need_qualifications'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_office())', t || '_read', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.can_edit_match()) with check (public.can_edit_match())', t || '_edit', t);
  end loop;
  foreach t in array array['staff_qualifications', 'staff_match_profiles', 'client_support_needs', 'client_qualifications', 'client_match_preferences', 'client_excluded_staff',
                           'client_risks', 'client_body', 'care_plan_strategies'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_office()) with check (public.is_office())', t || '_office', t);
  end loop;
  foreach t in array array['shift_postings', 'shift_applications', 'client_risk_history', 'client_health_snapshots'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_office())', t || '_read', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
  end loop;
end $$;
alter table public.risk_documents enable row level security;
create policy risk_documents_read on public.risk_documents for select to authenticated using (public.is_office());
create policy risk_documents_edit on public.risk_documents for all to authenticated using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete on public.qualifications, public.support_needs, public.support_need_qualifications, public.staff_qualifications, public.staff_match_profiles,
  public.client_support_needs, public.client_qualifications, public.client_match_preferences, public.client_excluded_staff, public.client_risks, public.client_body,
  public.care_plan_strategies, public.risk_documents to authenticated;
grant select on public.shift_postings, public.shift_applications, public.client_risk_history, public.client_health_snapshots to authenticated;

revoke execute on function public.staff_holds(uuid, uuid, date), public.requirement_match(uuid[], date, uuid), public.staff_distance_km(uuid, uuid, uuid),
  public.posting_open_to(uuid, uuid), public.trg_shift_posting(), public.trg_client_risk() from public, anon, authenticated;
revoke execute on function public.can_edit_match(), public.match_staff(uuid[], timestamptz[], timestamptz[], uuid, uuid), public.posting_visible(uuid), public.post_shifts(uuid[], jsonb),
  public.unpost_shift(uuid), public.apply_for_shift(uuid), public.withdraw_application(uuid), public.decide_application(uuid, uuid, boolean), public.open_shifts_for_me(),
  public.client_health(), public.health_snapshots(jsonb), public.record_care_strategy(uuid, uuid, int, text), public.care_due(date, date, uuid), public.goal_open(date, date, date) from public, anon;
grant execute on function public.can_edit_match(), public.match_staff(uuid[], timestamptz[], timestamptz[], uuid, uuid), public.posting_visible(uuid), public.post_shifts(uuid[], jsonb),
  public.unpost_shift(uuid), public.apply_for_shift(uuid), public.withdraw_application(uuid), public.decide_application(uuid, uuid, boolean), public.open_shifts_for_me(),
  public.client_health(), public.health_snapshots(jsonb), public.record_care_strategy(uuid, uuid, int, text), public.care_due(date, date, uuid), public.goal_open(date, date, date) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.shift_applications;
  end if;
end $$;
notify pgrst, 'reload schema';
