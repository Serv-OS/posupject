-- Bills from email (Peter, 1 Jan 2027). The CRM reads supplier bills and
-- receipts out of one person's Gmail (the one already connected in My Account)
-- and makes the bills. It starts switched OFF: the owner turns it on from Money
-- home. It records bills. It never pays one.
-- Safe to run twice.

alter table public.bills add column if not exists order_ref text;   -- the supplier's order number, so order, receipt and invoice end as one bill

-- One row: whose inbox, and whether it is on.
create table if not exists public.bill_inbox_settings (
  id int primary key default 1 check (id = 1),
  on_now boolean not null default false,
  profile_id uuid references public.profiles(id) on delete set null,
  email text,
  since date not null default '2026-12-01',
  read_to timestamptz,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_error text
);
insert into public.bill_inbox_settings (id) values (1) on conflict (id) do nothing;

-- What came out of each email. An email that is not a bill keeps only its id,
-- so it is not read again: no sender, no subject, no words.
create table if not exists public.bill_inbox (
  id uuid primary key default gen_random_uuid(),
  message_id text not null,
  part int not null default 0,
  status text not null default 'reading' check (status in ('reading','waiting','held','booked','attached','ignored','skipped')),
  tries int not null default 1,
  from_email text, from_name text, subject text, received_at timestamptz,
  checked boolean not null default false,     -- Google confirmed the sender
  data jsonb, plan jsonb, why text,
  supplier_id uuid references public.inv_suppliers(id) on delete set null,
  bill_id uuid references public.bills(id) on delete set null,
  file_path text, file_name text, mime_type text, size_bytes bigint,
  done_by text check (done_by in ('ai','person')), done_by_id uuid references public.profiles(id) on delete set null, done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (message_id, part)
);
create index if not exists bill_inbox_status on public.bill_inbox (status, created_at desc);

-- What we have learned about an address: always add, always ask, or never ours.
create table if not exists public.bill_senders (
  email text not null, supplier_id uuid not null references public.inv_suppliers(id) on delete cascade,
  rule text not null default 'ask' check (rule in ('ask','always','never')),
  company text references public.ledger_companies(code), posup_ok boolean not null default false,
  updated_at timestamptz not null default now(), primary key (email, supplier_id)
);
-- Which account a card's last four digits belong to. A card can have several.
create table if not exists public.bill_cards (
  last4 text primary key check (last4 ~ '^\d{4}$'), account_id uuid not null references public.ledger_accounts(id) on delete cascade
);

do $$ declare t text; begin
  foreach t in array array['bill_inbox_settings','bill_inbox','bill_senders','bill_cards'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t||'_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (can_see_bank())', t||'_read', t);
  end loop;
end $$;
-- Writing is for the bill-inbox function only (service role), so a browser can
-- never teach it an address or mark something read.

-- Makes the bill in one go, or not at all: the bill, its lines, the payment,
-- the PDF and the row it came from.
create or replace function public.bill_from_inbox(p_row uuid, p_bill jsonb, p_lines jsonb, p_pay jsonb, p_by text, p_by_id uuid, p_why text) returns uuid
language plpgsql security definer set search_path = public as $$
declare i record; b uuid; cat uuid; twin int; v_total numeric := round((p_bill->>'total')::numeric, 2); sid uuid := (p_bill->>'supplier_id')::uuid; norm text;
begin
  select * into i from bill_inbox where id = p_row for update;
  if i.id is null then raise exception 'That email is no longer here'; end if;
  if i.bill_id is not null then return i.bill_id; end if;
  if i.status not in ('waiting','held','reading') then raise exception 'That email has already been dealt with'; end if;
  if sid is null then raise exception 'Choose the supplier first'; end if;
  if coalesce(p_bill->>'currency','') not in ('GBP','USD') then raise exception 'The books are in pounds and dollars'; end if;
  -- Two emails for one invoice at the same moment: the second one waits here,
  -- then finds the first.
  perform pg_advisory_xact_lock(hashtext('bill_from_inbox:' || sid));
  norm := regexp_replace(upper(coalesce(p_bill->>'supplier_ref','')), '[^A-Z0-9]', '', 'g');
  if norm <> '' then
    select bill_number into twin from bills where supplier_id = sid and status <> 'void' and regexp_replace(upper(coalesce(supplier_ref,'')), '[^A-Z0-9]', '', 'g') = norm limit 1;
    if twin is not null then raise exception 'Already in as BILL-%', twin; end if;
  end if;
  if round((p_bill->>'subtotal')::numeric + (p_bill->>'tax_amount')::numeric, 2) <> v_total
     or (select round(sum((l->>'line_total')::numeric), 2) from jsonb_array_elements(p_lines) l) is distinct from round((p_bill->>'subtotal')::numeric, 2) then
    raise exception 'The lines do not add up to the total';
  end if;
  select id into cat from expense_categories where code = p_bill->>'category' and active;
  cat := coalesce(cat, (select default_category_id from inv_suppliers where id = sid), (select id from expense_categories where code = 'other'));

  insert into bills (supplier_id, supplier_ref, order_ref, ledger_company, currency, issue_date, due_date, subtotal, tax_amount, total, category_id, description, notes,
      has_vat_invoice, vat_reclaimable, status, created_by)
    values (sid, nullif(p_bill->>'supplier_ref',''), nullif(p_bill->>'order_ref',''), p_bill->>'ledger_company', p_bill->>'currency', (p_bill->>'issue_date')::date, (p_bill->>'due_date')::date,
      (p_bill->>'subtotal')::numeric, (p_bill->>'tax_amount')::numeric, v_total, cat, nullif(p_bill->>'description',''), 'From email: ' || coalesce(i.subject, ''),
      coalesce((p_bill->>'has_vat_invoice')::boolean, false), coalesce((p_bill->>'vat_reclaimable')::boolean, false), 'draft', p_by_id)
    returning id into b;
  insert into bill_line_items (bill_id, name, qty, unit_price, tax_rate, category_id, line_total, sort)
    select b, l->>'name', (l->>'qty')::numeric, (l->>'unit_price')::numeric, coalesce((l->>'tax_rate')::numeric, 0), cat, (l->>'line_total')::numeric, n - 1
      from jsonb_array_elements(p_lines) with ordinality x(l, n);
  if p_pay is null or p_pay = 'null'::jsonb then
    update bills set status = 'to_pay' where id = b;
  else
    update bills set status = 'paid', amount_paid = v_total, paid_at = (p_pay->>'on')::date, paid_from_id = (p_pay->>'account_id')::uuid, payment_method = 'card' where id = b;
  end if;
  if i.file_path is not null then
    insert into attachments (subject_type, subject_id, file_name, file_path, mime_type, size_bytes, source, uploaded_by)
      values ('bill', b, coalesce(i.file_name,'invoice.pdf'), i.file_path, i.mime_type, i.size_bytes, 'inbound_email', p_by_id);
  end if;
  update bill_inbox set status = 'booked', bill_id = b, supplier_id = sid, done_by = p_by, done_by_id = case when p_by = 'person' then p_by_id end, done_at = now(), why = p_why where id = p_row;
  return b;
end $$;
revoke all on function public.bill_from_inbox(uuid, jsonb, jsonb, jsonb, text, uuid, text) from public, anon, authenticated;
grant execute on function public.bill_from_inbox(uuid, jsonb, jsonb, jsonb, text, uuid, text) to service_role;

-- Every 15 minutes. While it is switched off the function stops at once.
create extension if not exists pg_cron;
create extension if not exists pg_net;
do $$ begin perform cron.unschedule('bill-inbox'); exception when others then null; end $$;
select cron.schedule('bill-inbox', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://yuevuqvldtmjwwzjrddo.supabase.co/functions/v1/bill-inbox',
    headers := '{"Content-Type": "application/json"}'::jsonb, body := '{}'::jsonb, timeout_milliseconds := 60000);
$$);

notify pgrst, 'reload schema';
select (select on_now from bill_inbox_settings) as switched_on, (select count(*) from bill_inbox) as emails,
       (select count(*) from cron.job where jobname = 'bill-inbox') as timer, (select count(*) from pg_policies where tablename in ('bill_inbox_settings','bill_inbox','bill_senders','bill_cards')) as policies;
