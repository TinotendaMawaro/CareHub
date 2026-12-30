-- Family portal: relatives sign in to follow one client's care and ask for changes. NDIS plan details and payment claims.

-- ===========================================================================
-- 1. Being signed in no longer means being staff
-- ===========================================================================
-- Family logins have no row in profiles, so my_role() is null for them. Anything that was open to every
-- signed-in account is now open to staff accounts only.
do $$
declare p record;
begin
  for p in select tablename, policyname from pg_policies where schemaname = 'public' and cmd = 'SELECT' and qual = 'true' and 'authenticated' = any (roles) loop
    execute format('alter policy %I on public.%I using ((select public.my_role()) is not null)', p.policyname, p.tablename);
  end loop;
end $$;

create or replace view public.staff_directory as
  select id, coalesce(nullif(trim(coalesce(first_name,'') || ' ' || coalesce(last_name,'')), ''), email) as name,
         avatar_url, role
  from public.profiles where active and (select public.my_role()) is not null;

create function public.trg_staff_only()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and public.my_role() is null then raise exception 'forbidden: this is for staff' using errcode = '42501'; end if;
  return new;
end $$;
create trigger chat_channels_staff_only before insert on public.chat_channels for each row execute function public.trg_staff_only();
create trigger chat_members_staff_only before insert on public.chat_members for each row execute function public.trg_staff_only();

-- Used inside other functions only.
revoke execute on function public.shifts_in_scope(uuid, text), public.shift_geofence_target(uuid), public.resolve_segments(uuid),
  public.refresh_shift_state(uuid), public.log_activity(uuid, text, text, jsonb) from public, anon, authenticated;

create or replace function public.worker_clash(p_caregiver uuid, p_start timestamptz, p_end timestamptz, p_ignore uuid default null)
returns timestamptz language sql stable security definer set search_path = public as $$
  select s.start_time from public.shift_workers sw join public.shifts s on s.id = sw.shift_id
  where sw.caregiver_id = p_caregiver and not s.deleted and s.status <> 'Cancelled'
    and not s.allow_overlap
    and s.start_time < p_end and s.end_time > p_start
    and (p_ignore is null or s.id <> p_ignore)
    and (auth.uid() is null or public.my_role() is not null)
  order by s.start_time limit 1
$$;

create or replace function public.compute_worker_pay(p_shift uuid, p_caregiver uuid, p_hours numeric)
returns numeric language plpgsql stable security definer set search_path = public as $$
declare
  s public.shifts%rowtype; w public.shift_workers%rowtype; lvl text; st text;
  v_start timestamptz; v_end timestamptz; seg record; rate public.pay_rates; total numeric := 0; raw numeric := 0;
begin
  if auth.uid() is not null and public.my_role() is null then return null; end if;
  select * into s from public.shifts where id = p_shift;
  select * into w from public.shift_workers where shift_id = p_shift and caregiver_id = p_caregiver;
  select worker_level into lvl from public.caregivers where id = p_caregiver;
  select coalesce(cl.state, (select state from public.organisation limit 1)) into st
    from public.clients cl where cl.id = s.client_id;

  if s.is_sleepover then
    rate := public.pay_rate_for(lvl, 'any', s.date);
    return coalesce(rate.each_rate, rate.hourly_rate * p_hours, 0);
  end if;

  v_start := coalesce(w.clock_in_time, w.planned_start, s.start_time);
  v_end   := coalesce(w.clock_out_time, w.planned_end, s.end_time);
  for seg in select * from public.band_segments(v_start, v_end, st) loop
    rate := public.pay_rate_for(lvl, seg.band, (seg.seg_start at time zone public.org_tz())::date);
    total := total + extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0 * coalesce(rate.hourly_rate, 0);
    raw   := raw   + extract(epoch from (seg.seg_end - seg.seg_start)) / 3600.0;
  end loop;
  if raw > 0 and p_hours is not null then total := total * (p_hours / raw); end if;
  return round(total, 2);
end $$;

-- ===========================================================================
-- 2. Family members, and what each may see for each client
-- ===========================================================================
create table public.family_contacts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid unique references auth.users on delete set null,
  email       text not null check (email = lower(trim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  full_name   text not null check (char_length(trim(full_name)) between 1 and 120),
  phone       text check (char_length(phone) <= 40),
  address     text check (char_length(address) <= 300),
  unit        text check (char_length(unit) <= 40),
  avatar_url  text check (char_length(avatar_url) <= 500),
  muted       text[] not null default '{}',
  active      boolean not null default true,
  last_seen_at timestamptz,
  created_at  timestamptz not null default now()
);
create unique index family_contacts_email on public.family_contacts (email);

create function public.trg_family_contact()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.profiles where lower(email) = new.email) then
    raise exception 'invalid: that email is already used by a staff login. Ask them for a different one.';
  end if;
  if tg_op = 'UPDATE' and old.user_id is not null and new.email <> old.email then
    raise exception 'invalid: the email cannot change once they have a login. Remove them and invite the new address.';
  end if;
  return new;
end $$;
create trigger family_contacts_check before insert or update of email on public.family_contacts for each row execute function public.trg_family_contact();

-- Sharing notes, photos and goals is off until the office turns it on for that person.
create table public.family_links (
  contact_id   uuid not null references public.family_contacts on delete cascade,
  client_id    uuid not null references public.clients on delete cascade,
  relationship text check (char_length(relationship) <= 60),
  see_notes    boolean not null default false,
  see_files    boolean not null default false,
  see_goals    boolean not null default false,
  can_request  boolean not null default true,
  added_by     uuid references auth.users on delete set null default auth.uid(),
  added_at     timestamptz not null default now(),
  primary key (contact_id, client_id)
);
create index family_links_client_idx on public.family_links (client_id);

-- Links for choosing a password. Only the hash is kept, and only the server reads it.
create table public.family_tokens (
  hash       text primary key,
  contact_id uuid not null references public.family_contacts on delete cascade,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);

create function public.current_family_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.family_contacts where user_id = auth.uid() and active
$$;
-- p_need: null, notes, files, goals or requests.
create function public.family_can(p_client uuid, p_need text default null)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.family_links l join public.clients c on c.id = l.client_id and c.archived_at is null
    where l.contact_id = public.current_family_id() and l.client_id = p_client
      and case p_need when 'notes' then l.see_notes when 'files' then l.see_files when 'goals' then l.see_goals when 'requests' then l.can_request else true end)
$$;
create function public.require_family(p_client uuid, p_need text default null)
returns uuid language plpgsql stable security definer set search_path = public as $$
begin
  if not public.family_can(p_client, p_need) then
    raise exception 'forbidden: your provider has not given you access to this' using errcode = '42501';
  end if;
  return public.current_family_id();
end $$;

-- What staff tell families about themselves.
alter table public.caregivers add column about text check (char_length(about) <= 600);

-- ===========================================================================
-- 3. Photos and files shared with one client's family
-- ===========================================================================
create table public.visit_files (
  id           uuid primary key default gen_random_uuid(),
  shift_id     uuid not null references public.shifts on delete cascade,
  client_id    uuid not null references public.clients on delete cascade,
  caregiver_id uuid references public.caregivers on delete set null default public.current_caregiver_id(),
  path         text not null unique,
  name         text not null check (char_length(name) between 1 and 200),
  mime         text not null,
  size_bytes   int not null check (size_bytes between 1 and 15728640),
  added_by     uuid references auth.users on delete set null default auth.uid(),
  created_at   timestamptz not null default now(),
  check (split_part(path, '/', 1) = shift_id::text and split_part(path, '/', 2) = 'family'),
  foreign key (shift_id, client_id) references public.shift_clients (shift_id, client_id) on delete cascade
);
create index visit_files_shift_idx on public.visit_files (shift_id, client_id);
alter table public.visit_files enable row level security;
create policy visit_files_read on public.visit_files for select to authenticated using (public.is_office() or public.is_worker_on(shift_id));
create policy visit_files_add on public.visit_files for insert to authenticated
  with check (public.is_office() or (public.is_worker_on(shift_id) and caregiver_id = public.current_caregiver_id() and not public.shift_is_locked(shift_id)));
create policy visit_files_remove on public.visit_files for delete to authenticated
  using (public.is_office() or (caregiver_id = public.current_caregiver_id() and not public.shift_is_locked(shift_id)));

create function public.family_file(p_path text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.visit_files f join public.shifts s on s.id = f.shift_id and not s.deleted where f.path = p_path and public.family_can(f.client_id, 'files'))
$$;
do $$
begin
  if to_regclass('storage.objects') is null then return; end if;
  execute $p$create policy shift_files_worker_family on storage.objects for insert to authenticated
    with check (bucket_id = 'shift-files' and (storage.foldername(name))[2] = 'family' and exists (
      select 1 from public.shift_workers w where w.shift_id::text = (storage.foldername(objects.name))[1] and w.caregiver_id = public.current_caregiver_id()))$p$;
  execute $p$create policy shift_files_worker_family_remove on storage.objects for delete to authenticated
    using (bucket_id = 'shift-files' and (storage.foldername(name))[2] = 'family' and exists (
      select 1 from public.shift_workers w where w.shift_id::text = (storage.foldername(objects.name))[1] and w.caregiver_id = public.current_caregiver_id())
      and not exists (select 1 from public.visit_files f where f.path = objects.name))$p$;
  execute $p$create policy shift_files_family_read on storage.objects for select to authenticated
    using (bucket_id = 'shift-files' and public.family_file(name))$p$;
end $$;

create table public.visit_thanks (
  shift_id   uuid not null references public.shifts on delete cascade,
  contact_id uuid not null references public.family_contacts on delete cascade,
  given      boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (shift_id, contact_id)
);

-- ===========================================================================
-- 4. Requests: a new visit, a change, a cancellation, or a message
-- ===========================================================================
create table public.service_requests (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.clients on delete cascade,
  contact_id    uuid references public.family_contacts on delete set null,
  contact_name  text not null,
  kind          text not null check (kind in ('new', 'change', 'cancel', 'message')),
  shift_id      uuid references public.shifts on delete set null,
  -- For a change, only what should be different is filled in.
  shift_type_id uuid references public.shift_types on delete set null,
  caregiver_id  uuid references public.caregivers on delete set null,
  start_time    timestamptz,
  end_time      timestamptz,
  address       text check (char_length(address) <= 300),
  tasks         jsonb check (tasks is null or jsonb_typeof(tasks) = 'array'),
  note          text check (char_length(note) <= 2000),
  -- What it was and what it should be, in words: [{field, from, to}]
  changes       jsonb not null default '[]',
  state         text not null default 'pending' check (state in ('pending', 'approved', 'declined', 'withdrawn')),
  reply         text check (char_length(reply) <= 2000),
  decided_by    uuid references auth.users on delete set null,
  decided_at    timestamptz,
  created_at    timestamptz not null default now()
);
create index service_requests_state_idx on public.service_requests (state, created_at desc);
create index service_requests_client_idx on public.service_requests (client_id, created_at desc);
create unique index service_requests_one_open on public.service_requests (shift_id, client_id) where state = 'pending' and kind in ('change', 'cancel');

create table public.family_reminders (
  contact_id uuid not null references public.family_contacts on delete cascade,
  shift_id   uuid not null references public.shifts on delete cascade,
  primary key (contact_id, shift_id)
);

create function public.family_when(p_start timestamptz, p_end timestamptz)
returns text language sql stable security definer set search_path = public as $$
  select to_char(p_start at time zone public.org_tz(), 'FMDy FMDD Mon, HH24:MI') || '-' || to_char(p_end at time zone public.org_tz(), 'HH24:MI')
$$;

-- Tells one person, unless they silenced this kind of notification. p_type: visit_upcoming, visit_changed, visit_files, request_update
create function public.tell_family(p_contact uuid, p_type text, p_title text, p_message text, p_data jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, title, message, type, data)
  select user_id, p_title, p_message, p_type, p_data from public.family_contacts
   where id = p_contact and active and user_id is not null and not p_type = any (muted)
$$;

create function public.trg_family_shift_changed()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record; v_off boolean := new.deleted or new.status = 'Cancelled'; n int;
begin
  if old.deleted or old.status = 'Cancelled' or new.end_time <= now() then return null; end if;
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
create trigger shifts_tell_family after update of start_time, end_time, status, deleted on public.shifts for each row execute function public.trg_family_shift_changed();

create function public.trg_visit_file()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select l.contact_id, c.first_name, f.user_id from public.family_links l join public.clients c on c.id = l.client_id and c.archived_at is null
             join public.family_contacts f on f.id = l.contact_id where l.client_id = new.client_id and l.see_files loop
    -- One notification per visit, however many photos are added.
    if not exists (select 1 from public.notifications where user_id = r.user_id and type = 'visit_files' and data->>'shift_id' = new.shift_id::text and data->>'client_id' = new.client_id::text) then
      perform public.tell_family(r.contact_id, 'visit_files', 'New from ' || r.first_name || '''s visit', 'Photos or files were shared with you.', jsonb_build_object('shift_id', new.shift_id, 'client_id', new.client_id));
    end if;
  end loop;
  return null;
end $$;
create trigger visit_files_tell_family after insert on public.visit_files for each row execute function public.trg_visit_file();

-- ===========================================================================
-- 5. What the family app calls. Families never read tables directly.
-- ===========================================================================
create function public.portal_home()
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
        join public.shifts s on s.id = sc.shift_id where l.contact_id = me.id and not s.deleted and s.status = 'Scheduled' and s.start_time between now() and now() + interval '3 days'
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

create function public.portal_save_profile(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if public.current_family_id() is null then raise exception 'forbidden: sign in again' using errcode = '42501'; end if;
  if p ? 'full_name' and coalesce(trim(p->>'full_name'), '') = '' then raise exception 'invalid: enter your name'; end if;
  -- A photo must be one this person uploaded.
  if nullif(p->>'avatar_url', '') is not null and p->>'avatar_url' !~ ('^https://[^/]+/storage/v1/object/public/avatars/' || auth.uid() || '/[^/?#]+$') then raise exception 'invalid: upload a photo first'; end if;
  update public.family_contacts set
    full_name = case when p ? 'full_name' then trim(p->>'full_name') else full_name end,
    phone = case when p ? 'phone' then nullif(trim(p->>'phone'), '') else phone end,
    address = case when p ? 'address' then nullif(trim(p->>'address'), '') else address end,
    unit = case when p ? 'unit' then nullif(trim(p->>'unit'), '') else unit end,
    avatar_url = case when p ? 'avatar_url' then nullif(p->>'avatar_url', '') else avatar_url end,
    muted = case when p ? 'muted' then array(select distinct x from jsonb_array_elements_text(p->'muted') x where x in ('visit_upcoming', 'visit_changed', 'visit_files', 'request_update')) else muted end
   where id = public.current_family_id();
end $$;

-- One visit as the family may see it.
create function public.family_visit(p_shift uuid, p_client uuid)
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
   where s.id = p_shift and not s.deleted and exists (select 1 from public.shift_clients x where x.shift_id = s.id and x.client_id = p_client)
$$;

-- Newest first. Pass the last visit received to get the ones before it.
create function public.portal_visits(p_client uuid, p_from timestamptz default null, p_to timestamptz default null, p_before uuid default null, p_limit int default 20)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b timestamptz;
begin
  perform public.require_family(p_client);
  select start_time into b from public.shifts where id = p_before;
  return coalesce((select jsonb_agg(public.family_visit(x.id, p_client) order by x.start_time desc, x.id desc) from (
    select s.id, s.start_time from public.shift_clients sc join public.shifts s on s.id = sc.shift_id
     where sc.client_id = p_client and not s.deleted and (p_from is null or s.start_time >= p_from) and (p_to is null or s.start_time < p_to)
       and (b is null or (s.start_time, s.id) < (b, p_before))
     order by s.start_time desc, s.id desc limit least(greatest(p_limit, 1), 400)) x), '[]');
end $$;

create function public.portal_visit(p_client uuid, p_shift uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin perform public.require_family(p_client); return public.family_visit(p_shift, p_client); end $$;

create function public.portal_staff(p_client uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_family(p_client);
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.visits desc, x.name) from (
    select w.id, w.name, coalesce(p.avatar_url, w.profile_picture_url) as photo, w.about, w.experience, to_jsonb(w.skills) as skills, coalesce(to_jsonb(m.languages), '[]') as languages,
      (select count(*)::int from public.shift_workers sw join public.shifts s on s.id = sw.shift_id join public.shift_clients sc on sc.shift_id = s.id
        where sw.caregiver_id = w.id and sc.client_id = p_client and not s.deleted and s.status = 'Completed') as visits,
      (select min(s.start_time) from public.shift_workers sw join public.shifts s on s.id = sw.shift_id join public.shift_clients sc on sc.shift_id = s.id
        where sw.caregiver_id = w.id and sc.client_id = p_client and not s.deleted and s.status = 'Scheduled' and s.start_time > now()) as next_visit
    from public.caregivers w left join public.profiles p on p.id = w.user_id left join public.staff_match_profiles m on m.caregiver_id = w.id
    where w.contract_status = 'Active' and coalesce(p.active, true)
      and not exists (select 1 from public.client_excluded_staff e where e.client_id = p_client and e.caregiver_id = w.id)
      and (exists (select 1 from public.client_caregivers cc where cc.client_id = p_client and cc.caregiver_id = w.id and cc.unassigned_at is null)
        or exists (select 1 from public.shift_workers sw join public.shifts s on s.id = sw.shift_id join public.shift_clients sc on sc.shift_id = s.id
             where sw.caregiver_id = w.id and sc.client_id = p_client and not s.deleted and s.status <> 'Cancelled' and s.start_time > now() - interval '180 days'))) x), '[]');
end $$;

create function public.portal_goals(p_client uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_family(p_client, 'goals');
  return coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'colour', g.colour, 'focus', f.name, 'tracking', g.tracking, 'progress', g.progress,
      'achieved_on', g.achieved_on, 'rating', (select round(avg(e.rating), 1) from public.care_entries e where e.goal_id = g.id and e.rating is not null)) order by f.created_at, g.created_at)
    from public.care_plans p join public.care_plan_goals g on g.plan_id = p.id join public.care_plan_focus f on f.id = g.focus_id
   where p.client_id = p_client and p.status = 'enabled' and public.today_local() between p.start_date and p.end_date and g.closed_on is null), '[]');
end $$;

create function public.portal_thank(p_client uuid, p_shift uuid, p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := public.require_family(p_client); s public.shifts%rowtype;
begin
  select * into s from public.shifts where id = p_shift and not deleted and status = 'Completed' and exists (select 1 from public.shift_clients where shift_id = p_shift and client_id = p_client);
  if not found then raise exception 'invalid: you can say thanks once the visit has finished'; end if;
  update public.visit_thanks set given = p_on where shift_id = p_shift and contact_id = me;
  if found or not p_on then return; end if;
  insert into public.visit_thanks (shift_id, contact_id) values (p_shift, me);
  insert into public.notifications (user_id, title, message, type, data)
  select w.user_id, 'A thank you', (select full_name from public.family_contacts where id = me) || ' says thanks for the shift on ' || to_char(s.start_time at time zone public.org_tz(), 'FMDy FMDD Mon') || '.', 'thanks', jsonb_build_object('shift_id', p_shift)
    from public.shift_workers sw join public.caregivers w on w.id = sw.caregiver_id where sw.shift_id = p_shift and w.user_id is not null;
end $$;

-- p: { client_id, kind, shift_id, shift_type_id, caregiver_id, date, start, end, next_day, address, tasks: [{label, mandatory}], note }
create function public.portal_request(p jsonb)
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
    select * into s from public.shifts where id = (p->>'shift_id')::uuid and not deleted and exists (select 1 from public.shift_clients where shift_id = (p->>'shift_id')::uuid and client_id = v_client);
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
    if exists (select 1 from public.shift_clients sc join public.shifts x on x.id = sc.shift_id where sc.client_id = v_client and not x.deleted and x.status <> 'Cancelled' and x.id is distinct from s.id and x.start_time < b and x.end_time > a) then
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

create function public.portal_requests(p_client uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_family(p_client);
  return coalesce((select jsonb_agg(to_jsonb(x)) from (
    select q.id, q.kind, q.state, q.note, q.reply, q.changes, q.created_at, q.decided_at, q.shift_id, q.address, q.tasks,
           coalesce(q.start_time, s.start_time) as start_time, coalesce(q.end_time, s.end_time) as end_time, t.name as type, w.name as staff
      from public.service_requests q left join public.shifts s on s.id = q.shift_id left join public.shift_types t on t.id = coalesce(q.shift_type_id, s.shift_type_id) left join public.caregivers w on w.id = q.caregiver_id
     where q.client_id = p_client and q.contact_id = public.current_family_id() order by (q.state = 'pending') desc, q.created_at desc limit 50) x), '[]');
end $$;

create function public.portal_withdraw(p_request uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.service_requests set state = 'withdrawn', decided_at = now() where id = p_request and contact_id = public.current_family_id() and state = 'pending';
  if not found then raise exception 'not_found: this request was already answered'; end if;
end $$;

-- ===========================================================================
-- 6. The office answers requests
-- ===========================================================================
-- p_apply false: say yes, but the office makes the change itself. Returns the visit.
create function public.decide_request(p_request uuid, p_accept boolean, p_reply text default null, p_apply boolean default true)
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
      v_shift := (public.create_shifts(jsonb_strip_nulls(jsonb_build_object('client_ids', jsonb_build_array(q.client_id), 'worker_ids', case when q.caregiver_id is null then '[]' else jsonb_build_array(q.caregiver_id) end,
        'date', (q.start_time at time zone tz)::date, 'blocks', jsonb_build_array(jsonb_build_object('start_time', to_char(q.start_time at time zone tz, 'HH24:MI'), 'end_time', to_char(q.end_time at time zone tz, 'HH24:MI'))),
        'ratio', '1:1', 'support_family', last.support_family, 'item_number', case when last.support_family is null then last.item_number end, 'service_type', last.service_type)))->'shift_ids'->>0)::uuid;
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

-- ===========================================================================
-- 7. NDIS plan details and payment claims
-- ===========================================================================
alter table public.participant_plans
  add column plan_type        text check (plan_type in ('pace', 'sap')),
  add column plan_number      text check (char_length(plan_number) <= 40),
  add column first_start_date date,
  add column nominee_name     text check (char_length(nominee_name) <= 120),
  add column nominee_contact  text check (char_length(nominee_contact) <= 200),
  add column consent_on       date,
  -- [{ term: short | long | active, text }]
  add column plan_goals       jsonb not null default '[]' check (jsonb_typeof(plan_goals) = 'array');

create table public.ndis_claims (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.clients on delete cascade,
  claim_number text not null check (char_length(claim_number) between 1 and 80),
  support_item text check (char_length(support_item) <= 200),
  claimed      numeric(12,2),
  paid         numeric(12,2),
  status       text not null check (status in ('paid', 'rejected', 'pending', 'cancelled')),
  service_from date,
  service_to   date,
  invoice_number text check (char_length(invoice_number) <= 80),
  tax_code     text check (char_length(tax_code) <= 40),
  reason_code  text check (char_length(reason_code) <= 80),
  reason       text check (char_length(reason) <= 1000),
  imported_at  timestamptz not null default now(),
  imported_by  uuid references auth.users on delete set null default auth.uid(),
  unique (client_id, claim_number)
);
create index ndis_claims_client_idx on public.ndis_claims (client_id, service_from desc);

-- Rows are matched to clients by NDIS number. Importing the same claim again updates it.
create function public.import_ndis_claims(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n int; missing jsonb;
begin
  perform public.require_office();
  if jsonb_typeof(p) is distinct from 'array' or jsonb_array_length(p) not between 1 and 5000 then raise exception 'invalid: import between 1 and 5000 claims at a time'; end if;
  create temp table if not exists claim_rows (ndis text, r jsonb, client_id uuid) on commit drop;
  truncate claim_rows;
  insert into claim_rows select regexp_replace(coalesce(x->>'ndis_number', ''), '\D', '', 'g'), x from jsonb_array_elements(p) x;
  update claim_rows set client_id = (select c.id from public.clients c where claim_rows.ndis <> '' and regexp_replace(coalesce(c.ndis_number, ''), '\D', '', 'g') = claim_rows.ndis order by c.archived_at nulls first limit 1);
  select coalesce(jsonb_agg(distinct ndis), '[]') into missing from claim_rows where client_id is null;
  insert into public.ndis_claims (client_id, claim_number, support_item, claimed, paid, status, service_from, service_to, invoice_number, tax_code, reason_code, reason)
  select distinct on (client_id, r->>'claim_number') client_id, r->>'claim_number', left(r->>'support_item', 200), (r->>'claimed')::numeric, (r->>'paid')::numeric, r->>'status', (r->>'service_from')::date, (r->>'service_to')::date,
         left(r->>'invoice_number', 80), left(r->>'tax_code', 40), left(r->>'reason_code', 80), left(r->>'reason', 1000) from claim_rows where client_id is not null
  on conflict (client_id, claim_number) do update set support_item = excluded.support_item, claimed = excluded.claimed, paid = excluded.paid, status = excluded.status, service_from = excluded.service_from,
    service_to = excluded.service_to, invoice_number = excluded.invoice_number, tax_code = excluded.tax_code, reason_code = excluded.reason_code, reason = excluded.reason, imported_at = now(), imported_by = auth.uid();
  get diagnostics n = row_count;
  return jsonb_build_object('saved', n, 'unmatched', missing);
end $$;

-- ===========================================================================
-- Access
-- ===========================================================================
do $$
declare t text;
begin
  foreach t in array array['family_contacts', 'family_links', 'ndis_claims'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_office()) with check (public.is_office())', t || '_office', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
  foreach t in array array['service_requests', 'visit_thanks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_office())', t || '_read', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
  foreach t in array array['family_tokens', 'family_reminders'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
grant select, insert, update, delete on public.family_tokens to service_role;
grant select, insert, delete on public.visit_files to authenticated;

revoke execute on function public.trg_staff_only(), public.trg_family_contact(), public.require_family(uuid, text), public.family_when(timestamptz, timestamptz), public.tell_family(uuid, text, text, text, jsonb),
  public.trg_family_shift_changed(), public.trg_visit_file(), public.family_visit(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.current_family_id(), public.family_can(uuid, text), public.family_file(text), public.portal_home(), public.portal_save_profile(jsonb), public.portal_visits(uuid, timestamptz, timestamptz, uuid, int),
  public.portal_visit(uuid, uuid), public.portal_staff(uuid), public.portal_goals(uuid), public.portal_thank(uuid, uuid, boolean), public.portal_request(jsonb), public.portal_requests(uuid), public.portal_withdraw(uuid),
  public.decide_request(uuid, boolean, text, boolean), public.import_ndis_claims(jsonb) from public, anon;
grant execute on function public.current_family_id(), public.family_can(uuid, text), public.family_file(text), public.portal_home(), public.portal_save_profile(jsonb), public.portal_visits(uuid, timestamptz, timestamptz, uuid, int),
  public.portal_visit(uuid, uuid), public.portal_staff(uuid), public.portal_goals(uuid), public.portal_thank(uuid, uuid, boolean), public.portal_request(jsonb), public.portal_requests(uuid), public.portal_withdraw(uuid),
  public.decide_request(uuid, boolean, text, boolean), public.import_ndis_claims(jsonb) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.service_requests;
  end if;
end $$;
notify pgrst, 'reload schema';
