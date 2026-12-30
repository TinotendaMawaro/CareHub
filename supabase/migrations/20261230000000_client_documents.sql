-- Client documents: managed document types, versions, and read-and-sign for support workers.
-- Builds on public.documents; access to a file still follows access to its row.

-- ---------------------------------------------------------------------------
-- Document types
-- ---------------------------------------------------------------------------
create table public.client_document_types (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null check (char_length(trim(name)) between 1 and 80),
  description        text check (char_length(description) <= 200),
  mandatory          boolean not null default false,
  -- Defaults for new files of this type.
  visible_to_staff   boolean not null default false,
  requires_signature boolean not null default false,
  -- What happens at clock-in when a worker has not signed. Applies straight away to every document of the type.
  enforcement        text not null default 'remind' check (enforcement in ('remind', 'warn', 'block')),
  attestation        text not null default 'I confirm I have read the version of this document shown above, and that I understand it and will follow it.'
                     check (char_length(trim(attestation)) between 1 and 500),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint client_document_types_signable check (visible_to_staff or not requires_signature)
);
create unique index client_document_types_name on public.client_document_types (lower(trim(name)));
create trigger client_document_types_touch before update on public.client_document_types
  for each row execute function public.touch_updated_at();

insert into public.client_document_types (name, visible_to_staff)
select distinct on (lower(name)) name, shared from (
  values ('NDIS Plan', false, 0), ('Service Agreement', false, 0), ('Care Plan', true, 0), ('Behaviour Support Plan', true, 0),
         ('Risk Assessment', true, 0), ('Medication Chart', true, 0), ('Consent Form', false, 0), ('Other', false, 0)
  union all
  select left(trim(category), 80), false, 1 from public.documents where client_id is not null and trim(category) <> ''
) v(name, shared, pri) order by lower(name), pri;

-- ---------------------------------------------------------------------------
-- Documents: type, version and who last touched it
-- ---------------------------------------------------------------------------
alter table public.documents
  add column type_id            uuid references public.client_document_types on delete set null,
  add column requires_signature boolean not null default false,
  add column version            int not null default 1,
  add column file_uploaded_at   timestamptz not null default now(),
  add column file_uploaded_by   uuid references auth.users on delete set null default auth.uid(),
  add column updated_by         uuid references auth.users on delete set null default auth.uid(),
  add column archived_at        timestamptz,
  add constraint documents_signature_client check (client_id is not null or not requires_signature);
create index documents_type_idx on public.documents (type_id) where type_id is not null;

-- Backfill without waking the guards or changing "last updated".
alter table public.documents disable trigger user;
update public.documents d set
  file_uploaded_at = d.created_at, file_uploaded_by = d.uploaded_by, updated_by = d.uploaded_by,
  archived_at = case when d.archived then d.updated_at end,
  type_id = case when d.client_id is not null then
    (select t.id from public.client_document_types t where lower(trim(t.name)) = lower(left(trim(d.category), 80))) end;
alter table public.documents enable trigger user;

-- Superseded copies. The live file always sits on the documents row.
create table public.document_versions (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents on delete cascade,
  version     int not null,
  file_path   text not null,
  file_name   text not null,
  mime_type   text,
  size_bytes  bigint,
  expiry_date date,
  uploaded_at timestamptz not null,
  uploaded_by uuid references auth.users on delete set null,
  replaced_at timestamptz not null default now(),
  unique (document_id, version)
);

-- Signatures are kept for every version, and outlive the worker's account.
create table public.document_signatures (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references public.documents on delete cascade,
  version      int not null,
  caregiver_id uuid references public.caregivers on delete set null,
  signer_name  text not null check (char_length(trim(signer_name)) between 1 and 120),
  attestation  text not null,
  strokes      text not null check (char_length(strokes) between 4 and 60000 and strokes ~ '^[MLml0-9 .,-]+$'),
  width        int not null check (width between 50 and 4000),
  height       int not null check (height between 50 and 4000),
  signed_at    timestamptz not null default now(),
  unique (document_id, version, caregiver_id)
);
create index document_signatures_caregiver_idx on public.document_signatures (caregiver_id);

alter table public.client_document_types enable row level security;
alter table public.document_versions enable row level security;
alter table public.document_signatures enable row level security;
create policy client_document_types_read on public.client_document_types for select to authenticated using (true);
create policy client_document_types_write on public.client_document_types for all to authenticated
  using (public.is_office()) with check (public.is_office());
create policy document_versions_read on public.document_versions for select to authenticated using (public.is_office());
create policy document_signatures_read on public.document_signatures for select to authenticated
  using (public.is_office() or caregiver_id = public.current_caregiver_id());

-- Runs after documents_guard (alphabetical), so workers can never reach the update branch.
create or replace function public.documents_sync()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.client_id is null then
    new.type_id := null;
  elsif new.type_id is not null and (tg_op = 'INSERT' or new.type_id is distinct from old.type_id) then
    select name into new.category from public.client_document_types where id = new.type_id;
  elsif tg_op = 'INSERT' or new.category is distinct from old.category then
    select id into new.type_id from public.client_document_types where lower(trim(name)) = lower(trim(new.category));
  end if;
  if new.requires_signature and not new.visible_to_staff then
    raise exception 'sign_needs_visible: staff can only sign documents they can see. Turn off read and sign first.';
  end if;
  if tg_op = 'INSERT' then
    new.version := 1;
    new.archived_at := case when new.archived then now() end;
  else
    if new.archived is distinct from old.archived then new.archived_at := case when new.archived then now() end; end if;
    -- Renaming a type rewrites category on its documents; that is not somebody updating the document.
    if pg_trigger_depth() = 1 then new.updated_by := auth.uid(); end if;
  end if;
  return new;
end $$;
create trigger documents_sync before insert or update on public.documents
  for each row execute function public.documents_sync();

drop trigger documents_touch on public.documents;
create trigger documents_touch before update on public.documents
  for each row when (pg_trigger_depth() = 0) execute function public.touch_updated_at();

create or replace function public.document_type_renamed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.documents set category = new.name where type_id = new.id;
  return null;
end $$;
create trigger client_document_types_renamed after update of name on public.client_document_types
  for each row when (old.name is distinct from new.name) execute function public.document_type_renamed();

-- Client files now have an explicit "replace", which keeps versions and signatures. Filing a second document of the
-- same type must not quietly archive the first, so only staff documents still supersede each other.
create or replace function public.documents_supersede()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and not new.archived and new.caregiver_id is not null
     -- Categories where a person normally holds several current documents never replace each other.
     and new.category not in ('Other', 'Qualification', 'Vaccination Record')
     and (tg_op = 'INSERT' or old.status is distinct from 'approved' or old.archived) then
    update public.documents d
       set archived = true
     where d.id <> new.id
       and not d.archived
       and d.status = 'approved'
       and d.category = new.category
       and d.caregiver_id = new.caregiver_id
       and d.created_at <= new.created_at
       and coalesce(d.expiry_date, '-infinity'::date) <= coalesce(new.expiry_date, 'infinity'::date);
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Replace a file with a new version. Earlier signatures stay on the version they were given for.
-- ---------------------------------------------------------------------------
create or replace function public.replace_document(p_doc uuid, p_path text, p_name text, p_mime text, p_size bigint, p_expiry date default null)
returns int language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype;
begin
  perform public.require_office();
  select * into d from public.documents where id = p_doc for update;
  if not found or d.caregiver_id is not null then raise exception 'not_found: that document no longer exists'; end if;
  if d.archived then raise exception 'archived: restore this document before replacing it'; end if;
  if coalesce(trim(p_path), '') = '' or p_path = d.file_path then raise exception 'invalid: choose a new file'; end if;
  insert into public.document_versions (document_id, version, file_path, file_name, mime_type, size_bytes, expiry_date, uploaded_at, uploaded_by)
  values (d.id, d.version, d.file_path, d.file_name, d.mime_type, d.size_bytes, d.expiry_date, d.file_uploaded_at, d.file_uploaded_by);
  update public.documents set file_path = p_path, file_name = p_name, mime_type = p_mime, size_bytes = p_size, expiry_date = p_expiry,
         issue_date = null, version = d.version + 1, file_uploaded_at = now(), file_uploaded_by = auth.uid()
   where id = d.id;
  return d.version + 1;
end $$;

-- ---------------------------------------------------------------------------
-- Read and sign
-- ---------------------------------------------------------------------------
-- What the signed-in worker still has to sign: for one of their shifts, or for everyone they support.
create or replace function public.documents_to_sign(p_shift uuid default null)
returns table (document_id uuid, client_id uuid, client_name text, title text, category text, version int,
               file_path text, file_name text, enforcement text, attestation text)
language sql stable security definer set search_path = public as $$
  select d.id, c.id, trim(c.first_name || ' ' || coalesce(c.last_name, '')), d.title, d.category, d.version,
         d.file_path, d.file_name, coalesce(t.enforcement, 'remind'),
         coalesce(t.attestation, 'I confirm I have read the version of this document shown above, and that I understand it and will follow it.')
    from public.documents d
    join public.clients c on c.id = d.client_id
    left join public.client_document_types t on t.id = d.type_id
   where d.requires_signature and d.visible_to_staff and d.status = 'approved' and not d.archived and c.archived_at is null
     and public.worker_supports_client(d.client_id)
     and (p_shift is null or exists (
       select 1 from public.shift_clients sc join public.shift_workers sw on sw.shift_id = sc.shift_id
        where sc.shift_id = p_shift and sc.client_id = d.client_id and sw.caregiver_id = public.current_caregiver_id()))
     and not exists (select 1 from public.document_signatures s
        where s.document_id = d.id and s.version = d.version and s.caregiver_id = public.current_caregiver_id())
   order by case coalesce(t.enforcement, 'remind') when 'block' then 0 when 'warn' then 1 else 2 end, 3, d.title
$$;

create or replace function public.sign_document(p_doc uuid, p_version int, p_name text, p_strokes text, p_width int, p_height int)
returns void language plpgsql security definer set search_path = public as $$
declare cg uuid := public.current_caregiver_id(); d public.documents%rowtype; v_text text;
begin
  if cg is null then raise exception 'forbidden: no support worker profile for this account' using errcode = '42501'; end if;
  -- Locked so the file cannot be replaced between the check and the signature.
  select * into d from public.documents where id = p_doc for share;
  if not found or d.archived or d.status <> 'approved' or not d.requires_signature or not d.visible_to_staff
     or not public.worker_supports_client(d.client_id) then
    raise exception 'not_available: this document no longer needs your signature';
  end if;
  if p_version is distinct from d.version then
    raise exception 'new_version: this document was updated while you were reading. Open the new version, then sign.';
  end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'invalid: type your full name'; end if;
  select attestation into v_text from public.client_document_types where id = d.type_id;
  insert into public.document_signatures (document_id, version, caregiver_id, signer_name, attestation, strokes, width, height)
  values (d.id, d.version, cg, trim(p_name),
          coalesce(v_text, 'I confirm I have read the version of this document shown above, and that I understand it and will follow it.'),
          p_strokes, p_width, p_height)
  on conflict (document_id, version, caregiver_id) do nothing;
end $$;

-- Office view: the workers expected to sign a client's documents (same reach as worker_supports_client).
create or replace function public.client_document_signers(p_client uuid)
returns table (caregiver_id uuid, name text, next_shift_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_office();
  return query
    with near as (
      select sw.caregiver_id as cg, min(s.start_time) filter (where s.end_time > now()) as next_at
        from public.shift_clients sc
        join public.shift_workers sw on sw.shift_id = sc.shift_id
        join public.shifts s on s.id = sc.shift_id
       where sc.client_id = p_client and not s.deleted and s.status <> 'Cancelled'
         and s.start_time between now() - interval '7 days' and now() + interval '14 days'
       group by sw.caregiver_id)
    select g.id, g.name, n.next_at from public.caregivers g left join near n on n.cg = g.id
     where n.cg is not null or exists (
       select 1 from public.client_caregivers cc where cc.client_id = p_client and cc.caregiver_id = g.id and cc.unassigned_at is null)
     order by n.next_at nulls last, g.name;
end $$;

-- "Block" stops a worker starting their own shift. The office can still record time for them.
create or replace function public.shift_start_needs_signatures()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_title text; v_n int;
begin
  if new.caregiver_id is distinct from public.current_caregiver_id() or public.is_office() then return new; end if;
  select min(title), count(*) into v_title, v_n from public.documents_to_sign(new.shift_id) where enforcement = 'block';
  if v_n > 0 then
    raise exception 'documents_unsigned: read and sign "%"% before starting this shift', v_title,
      case when v_n > 1 then ' and ' || (v_n - 1) || ' more' else '' end;
  end if;
  return new;
end $$;
create trigger shift_start_needs_signatures before update of clock_in_time on public.shift_workers
  for each row when (old.clock_in_time is null and new.clock_in_time is not null)
  execute function public.shift_start_needs_signatures();

-- Tell the client's workers when there is something new to sign: one notice per client for a batch of uploads.
create or replace function public.notify_document_to_sign()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not (new.requires_signature and new.visible_to_staff and new.status = 'approved' and not new.archived) then return null; end if;
  if tg_op = 'UPDATE' and old.requires_signature and not old.archived and old.version = new.version and old.status = 'approved' then return null; end if;
  insert into public.notifications (user_id, title, message, type, data)
  select g.user_id, 'Please read and sign',
         'There are documents to read and sign for ' || trim(c.first_name || ' ' || coalesce(c.last_name, '')) || '. Open My documents in the app.',
         'document', jsonb_build_object('client_id', new.client_id)
    from public.clients c, public.caregivers g
   where c.id = new.client_id and c.archived_at is null and g.user_id is not null
     and g.id in (
       select cc.caregiver_id from public.client_caregivers cc where cc.client_id = c.id and cc.unassigned_at is null
       union
       select sw.caregiver_id from public.shift_clients sc join public.shift_workers sw on sw.shift_id = sc.shift_id join public.shifts s on s.id = sc.shift_id
        where sc.client_id = c.id and not s.deleted and s.status <> 'Cancelled' and s.start_time between now() - interval '7 days' and now() + interval '14 days')
     and not exists (select 1 from public.notifications n where n.user_id = g.user_id and n.type = 'document' and not n.read
        and n.data ->> 'client_id' = new.client_id::text and n."timestamp" > now() - interval '1 hour');
  return null;
end $$;
create trigger notify_document_to_sign after insert or update on public.documents
  for each row execute function public.notify_document_to_sign();

-- ---------------------------------------------------------------------------
-- Summaries: archived clients no longer count, and missing required types are flagged
-- ---------------------------------------------------------------------------
create or replace function public.document_expiry_summary(p_days int default 30)
returns table (expired bigint, expiring bigint, pending_review bigint)
language sql stable security invoker set search_path = public as $$
  select
    count(*) filter (where d.expiry_date < t.today and d.status <> 'rejected'),
    count(*) filter (where d.expiry_date >= t.today and d.expiry_date <= t.today + p_days and d.status <> 'rejected'),
    count(*) filter (where d.status = 'pending_review')
  from public.documents d, (select (now() at time zone public.org_tz())::date as today) t
  where not d.archived
    and not exists (select 1 from public.clients c where c.id = d.client_id and c.archived_at is not null);
$$;

drop function public.client_attention();
create function public.client_attention()
returns table (client_id uuid, docs_due int, docs_missing int, info_gaps int, fund_issue text, next_shift_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select c.id,
    (select count(*)::int from public.documents d where d.client_id = c.id and not d.archived and d.status <> 'rejected'
        and d.expiry_date <= (now() at time zone public.org_tz())::date + 30),
    (select count(*)::int from public.client_document_types t where t.mandatory and not exists (
        select 1 from public.documents d where d.client_id = c.id and d.type_id = t.id and not d.archived and d.status <> 'rejected')),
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
revoke execute on function public.replace_document(uuid, text, text, text, bigint, date) from public, anon;
revoke execute on function public.documents_to_sign(uuid) from public, anon;
revoke execute on function public.sign_document(uuid, int, text, text, int, int) from public, anon;
revoke execute on function public.client_document_signers(uuid) from public, anon;
revoke execute on function public.client_attention() from public, anon;
grant execute on function public.replace_document(uuid, text, text, text, bigint, date) to authenticated;
grant execute on function public.documents_to_sign(uuid) to authenticated;
grant execute on function public.sign_document(uuid, int, text, text, int, int) to authenticated;
grant execute on function public.client_document_signers(uuid) to authenticated;
grant execute on function public.client_attention() to authenticated;
revoke insert, update, delete on public.document_versions, public.document_signatures from anon, authenticated;
grant select on public.document_versions, public.document_signatures to authenticated;
grant select, insert, update, delete on public.client_document_types to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  begin alter publication supabase_realtime add table public.document_signatures; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.client_document_types; exception when duplicate_object then null; end;
end $$;
