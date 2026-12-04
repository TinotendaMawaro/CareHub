-- NDIS bulk payment requests and a direct Xero connection.
--
-- 1. NDIS claims: approved invoice lines for participants whose plan is managed by the NDIA are
--    turned into a bulk payment request file (CSV) for the my NDIS provider portal. Each line is
--    claimed once; a rejected line can be claimed again after it's fixed. Paying every line of an
--    invoice marks the invoice paid.
-- 2. Xero: one connected Xero organisation. Tokens live in a table nobody can read through the API
--    (only the server, with the service role). The office sees the status through xero_status().

-- ------------------------------------------------------------------------------------------------
-- Provider details for claims
-- ------------------------------------------------------------------------------------------------
alter table public.organisation
  add column if not exists ndis_registration_number text;
alter table public.organisation drop constraint if exists organisation_ndis_registration_check;
alter table public.organisation add constraint organisation_ndis_registration_check
  check (ndis_registration_number is null or ndis_registration_number ~ '^[0-9]{5,12}$');

-- ------------------------------------------------------------------------------------------------
-- Claim files and their lines (a snapshot of exactly what was sent)
-- ------------------------------------------------------------------------------------------------
create table if not exists public.ndis_claim_batches (
  id          uuid primary key default gen_random_uuid(),
  filename    text not null unique check (char_length(filename) <= 20),
  line_count  int not null default 0,
  total       numeric(12,2) not null default 0,
  created_by  uuid references auth.users on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);

create table if not exists public.ndis_claim_lines (
  id                  uuid primary key default gen_random_uuid(),
  batch_id            uuid not null references public.ndis_claim_batches on delete cascade,
  invoice_line_id     uuid not null references public.invoice_lines on delete restrict,
  invoice_id          uuid not null references public.invoices on delete restrict,
  client_id           uuid not null references public.clients on delete restrict,
  registration_number text not null,
  ndis_number         text not null,
  delivered_from      date not null,
  delivered_to        date not null,
  support_number      text not null,
  claim_reference     text not null check (char_length(claim_reference) <= 50),
  quantity            numeric(10,2) not null,
  unit_price          numeric(10,2) not null,
  gst_code            text not null check (gst_code in ('P1', 'P2', 'P5')),
  claim_type          text not null default '' check (claim_type in ('', 'CANC', 'TRAN', 'REPW', 'NF2F', 'THLT', 'IRSS')),
  cancellation_reason text check (cancellation_reason in ('CANC_NSDH', 'CANC_NSDF', 'CANC_NSDT', 'CANC_NSDO')),
  status              text not null default 'submitted' check (status in ('submitted', 'paid', 'rejected')),
  status_note         text check (char_length(status_note) <= 300),
  decided_by          uuid references auth.users on delete set null,
  decided_at          timestamptz,
  check ((claim_type = 'CANC') = (cancellation_reason is not null))
);
create index if not exists ndis_claim_lines_batch_idx on public.ndis_claim_lines (batch_id);
-- a line is only ever in one live claim; rejected ones can be claimed again
create unique index if not exists ndis_claim_lines_live on public.ndis_claim_lines (invoice_line_id) where status <> 'rejected';

alter table public.ndis_claim_batches enable row level security;
alter table public.ndis_claim_lines enable row level security;
drop policy if exists ndis_claim_batches_read on public.ndis_claim_batches;
create policy ndis_claim_batches_read on public.ndis_claim_batches for select to authenticated using (public.is_office());
drop policy if exists ndis_claim_lines_read on public.ndis_claim_lines;
create policy ndis_claim_lines_read on public.ndis_claim_lines for select to authenticated using (public.is_office());
revoke insert, update, delete on public.ndis_claim_batches, public.ndis_claim_lines from anon, authenticated;

-- What can be claimed from the NDIA for supports delivered between two dates.
create or replace function public.ndis_claimable(p_from date, p_to date)
returns table (
  invoice_line_id uuid, invoice_id uuid, invoice_number text, client_id uuid, client_name text, ndis_number text,
  delivered date, support_number text, description text, quantity numeric, unit_price numeric, amount numeric,
  gst_code text, claim_type text, cancellation_reason text, problem text
) language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare tz text := public.org_tz(); reg text; gst numeric;
begin
  perform public.require_office();
  if p_from is null or p_to is null or p_to < p_from then raise exception 'invalid: choose a valid date range'; end if;
  if p_to - p_from > 366 then raise exception 'invalid: claim at most a year at a time'; end if;
  select o.ndis_registration_number, o.gst_rate into reg, gst from public.organisation o limit 1;
  return query
  with l as (
    select il.id, il.invoice_id, i.number, i.client_id, il.item_number, il.description, il.quantity, il.unit_price, il.amount,
           s.status as shift_status, s.cancel_ndis_reason,
           coalesce((ss.seg_start at time zone tz)::date, (s.start_time at time zone tz)::date) as d,
           coalesce(sc.charge_kind, 'other') as charge_kind
      from public.invoice_lines il
      join public.invoices i on i.id = il.invoice_id
      left join public.shifts s on s.id = il.shift_id
      left join public.shift_segments ss on ss.id = il.segment_id
      left join public.shift_charges sc on sc.invoice_line_id = il.id
     where i.status in ('approved', 'sent')
       and not exists (select 1 from public.ndis_claim_lines nl where nl.invoice_line_id = il.id and nl.status <> 'rejected')
  ), p as (
    select l.*, (select pp from public.participant_plans pp
                  where pp.client_id = l.client_id and pp.status <> 'draft' and l.d between pp.start_date and pp.end_date
                  order by pp.start_date desc limit 1) as plan
      from l
     where l.d between p_from and p_to
  )
  select p.id, p.invoice_id, p.number, p.client_id, trim(c.first_name || ' ' || c.last_name),
         nullif(trim(coalesce((p.plan).ndis_number, c.ndis_number)), ''),
         p.d, p.item_number, p.description, p.quantity, p.unit_price, p.amount,
         case when gst > 0 then 'P1' else 'P2' end,
         case when p.shift_status = 'Cancelled' then 'CANC' when p.charge_kind = 'travel' then 'TRAN' else '' end,
         case when p.shift_status <> 'Cancelled' then null
              else case p.cancel_ndis_reason when 'health' then 'CANC_NSDH' when 'family' then 'CANC_NSDF'
                                             when 'transport' then 'CANC_NSDT' when 'other' then 'CANC_NSDO' end end,
         case
           when reg is null then 'Add your NDIS registration number in Settings, Invoicing'
           when nullif(trim(coalesce((p.plan).ndis_number, c.ndis_number)), '') is null then 'No NDIS number for this participant'
           when coalesce(p.item_number, '') = '' then 'No support item number on this line'
           when p.shift_status = 'Cancelled' and p.cancel_ndis_reason is null then 'Choose the NDIS cancellation reason on the shift'
         end
    from p join public.clients c on c.id = p.client_id
   where (p.plan).management_type = 'ndia'
   order by p.d, c.last_name, p.number;
end $$;

-- Puts the chosen lines in a new claim file. Lines with a problem are refused.
create or replace function public.create_ndis_claim(p_from date, p_to date, p_line_ids uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare b uuid; fname text; reg text; tz text := public.org_tz(); n int; bad text; tries int := 0;
begin
  perform public.require_office();
  if coalesce(array_length(p_line_ids, 1), 0) = 0 then raise exception 'invalid: choose at least one line to claim'; end if;
  if array_length(p_line_ids, 1) > 5000 then raise exception 'invalid: at most 5000 lines in one claim file'; end if;
  select ndis_registration_number into reg from public.organisation limit 1;
  drop table if exists _claim;
  create temp table _claim on commit drop as
    select * from public.ndis_claimable(p_from, p_to) c where c.invoice_line_id = any (p_line_ids);
  select count(*) into n from _claim;
  if n <> (select count(distinct x) from unnest(p_line_ids) x) then
    raise exception 'invalid: some lines are already claimed, outside the dates, or not for NDIA-managed plans. Refresh and try again.';
  end if;
  select problem into bad from _claim where problem is not null limit 1;
  if bad is not null then raise exception 'invalid: %', bad; end if;

  -- Portal rule: 20 characters at most, and never a name it has seen before.
  loop
    fname := 'CH' || to_char(now() at time zone tz, 'YYMMDDHH24MISS') || case when tries = 0 then '' else chr(96 + tries) end || '.csv';
    exit when not exists (select 1 from public.ndis_claim_batches where filename = fname);
    tries := tries + 1;
    if tries > 26 then raise exception 'invalid: try again in a moment'; end if;
  end loop;

  insert into public.ndis_claim_batches (filename) values (fname) returning id into b;
  insert into public.ndis_claim_lines (batch_id, invoice_line_id, invoice_id, client_id, registration_number, ndis_number,
      delivered_from, delivered_to, support_number, claim_reference, quantity, unit_price, gst_code, claim_type, cancellation_reason)
  select b, c.invoice_line_id, c.invoice_id, c.client_id, reg, c.ndis_number, c.delivered, c.delivered, c.support_number,
         left(c.invoice_number || '-' || (row_number() over (partition by c.invoice_id order by c.delivered, c.invoice_line_id))::text
              || case when exists (select 1 from public.ndis_claim_lines r where r.invoice_line_id = c.invoice_line_id) then 'R' else '' end, 50),
         c.quantity, c.unit_price, c.gst_code, c.claim_type, c.cancellation_reason
    from _claim c;
  update public.ndis_claim_batches
     set line_count = n, total = (select coalesce(sum(round(quantity * unit_price, 2)), 0) from public.ndis_claim_lines where batch_id = b)
   where id = b;
  update public.invoices set exported_at = coalesce(exported_at, now()) where id in (select invoice_id from _claim);
  return b;
end $$;

-- Record what the portal said: paid, or rejected with the reason. Fully paid invoices become paid.
create or replace function public.set_ndis_claim_status(p_line_ids uuid[], p_status text, p_note text default null)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public.require_office();
  if p_status not in ('paid', 'rejected', 'submitted') then raise exception 'invalid: unknown claim status'; end if;
  if p_status = 'rejected' and coalesce(trim(p_note), '') = '' then raise exception 'invalid: give the reason the portal gave'; end if;
  if p_status = 'submitted' and exists (
    select 1 from public.ndis_claim_lines l where l.id = any (p_line_ids) and l.status = 'rejected'
       and exists (select 1 from public.ndis_claim_lines o where o.invoice_line_id = l.invoice_line_id and o.id <> l.id and o.status <> 'rejected')) then
    raise exception 'invalid: that line has been claimed again since it was rejected';
  end if;
  with u as (
    update public.ndis_claim_lines set status = p_status, status_note = nullif(trim(p_note), ''),
           decided_by = case when p_status = 'submitted' then null else auth.uid() end,
           decided_at = case when p_status = 'submitted' then null else now() end
     where id = any (p_line_ids) and status <> p_status returning invoice_id)
  select count(*) into n from u;
  update public.invoices i set status = 'paid', paid_at = now()
   where i.status in ('approved', 'sent')
     and i.id in (select invoice_id from public.ndis_claim_lines where id = any (p_line_ids))
     and not exists (select 1 from public.invoice_lines il where il.invoice_id = i.id
                      and not exists (select 1 from public.ndis_claim_lines nl where nl.invoice_line_id = il.id and nl.status = 'paid'));
  return n;
end $$;

-- ------------------------------------------------------------------------------------------------
-- Xero
-- ------------------------------------------------------------------------------------------------
create table if not exists public.xero_connection (
  id                    boolean primary key default true check (id),
  tenant_id             text,
  tenant_name           text,
  access_token          text,   -- encrypted by the server (AES-256-GCM) before it is stored
  refresh_token         text,   -- encrypted, as above
  expires_at            timestamptz,
  connected_by          uuid references auth.users on delete set null,
  connected_at          timestamptz,
  last_sync_at          timestamptz,
  last_error            text,
  pending_state         text,
  pending_state_expires timestamptz,
  pending_by            uuid references auth.users on delete set null
);
alter table public.xero_connection enable row level security;
-- no policies: only the server (service role) reads or writes it
revoke all on public.xero_connection from anon, authenticated;

alter table public.invoices
  add column if not exists xero_invoice_id text,
  add column if not exists xero_synced_at timestamptz;
create unique index if not exists invoices_xero_invoice_idx on public.invoices (xero_invoice_id) where xero_invoice_id is not null;

create or replace function public.xero_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare x public.xero_connection%rowtype;
begin
  perform public.require_office();
  select * into x from public.xero_connection where id;
  return jsonb_build_object(
    'connected', x.tenant_id is not null and x.refresh_token is not null,
    'tenant_name', x.tenant_name, 'connected_at', x.connected_at,
    'last_sync_at', x.last_sync_at, 'last_error', x.last_error,
    'unsynced', (select count(*) from public.invoices where status in ('approved', 'sent') and xero_invoice_id is null),
    'awaiting_payment', (select count(*) from public.invoices where status in ('approved', 'sent') and xero_invoice_id is not null));
end $$;

-- Invoices already in Xero can't be voided here without voiding them there too.
create or replace function public.trg_invoice_xero_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'void' and old.status <> 'void' and old.xero_invoice_id is not null then
    raise exception 'invalid: this invoice is in Xero. Void it in Xero; the next sync marks it here.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists invoices_xero_guard on public.invoices;
create trigger invoices_xero_guard before update of status on public.invoices
  for each row when (current_setting('carehub.xero_sync', true) is distinct from 'on') execute function public.trg_invoice_xero_guard();

-- The sync (server only) records what Xero said: the Xero id of each invoice it created, and
-- invoices paid or voided in Xero. Voids from Xero skip the guard above.
create or replace function public.xero_record(p_rows jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare r jsonb; n int := 0;
begin
  perform set_config('carehub.xero_sync', 'on', true);
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    update public.invoices i set
        xero_invoice_id = coalesce(r->>'xero_invoice_id', i.xero_invoice_id),
        xero_synced_at  = now(),
        exported_at     = coalesce(i.exported_at, now()),
        status  = case when r->>'status' = 'paid' and i.status in ('approved', 'sent') then 'paid'
                       when r->>'status' = 'void' and i.status in ('approved', 'sent') then 'void'
                       else i.status end,
        paid_at = case when r->>'status' = 'paid' and i.status in ('approved', 'sent') then coalesce((r->>'paid_at')::timestamptz, now()) else i.paid_at end,
        voided_at = case when r->>'status' = 'void' and i.status in ('approved', 'sent') then now() else i.voided_at end,
        void_reason = case when r->>'status' = 'void' and i.status in ('approved', 'sent') then 'Voided in Xero' else i.void_reason end
     where i.id = (r->>'id')::uuid;
    if found then n := n + 1; end if;
    if r->>'status' = 'void' then
      update public.shift_segments set invoice_line_id = null
       where invoice_line_id in (select id from public.invoice_lines where invoice_id = (r->>'id')::uuid);
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.xero_record(jsonb) from public, anon, authenticated;
grant execute on function public.xero_record(jsonb) to service_role;

revoke all on function public.ndis_claimable(date, date) from public, anon;
revoke all on function public.create_ndis_claim(date, date, uuid[]) from public, anon;
revoke all on function public.set_ndis_claim_status(uuid[], text, text) from public, anon;
revoke all on function public.xero_status() from public, anon;
grant execute on function public.ndis_claimable(date, date) to authenticated;
grant execute on function public.create_ndis_claim(date, date, uuid[]) to authenticated;
grant execute on function public.set_ndis_claim_status(uuid[], text, text) to authenticated;
grant execute on function public.xero_status() to authenticated;
