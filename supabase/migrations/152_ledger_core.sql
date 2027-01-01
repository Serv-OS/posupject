-- 152: The books. A chart of accounts, journals and journal lines (double entry),
-- and bills posting into them by themselves. First use: ServOS's own money.
--
-- Rules:
--  * Every journal balances: total debits = total credits (checked at commit).
--  * A bill posts when it is raised (not draft, not void):
--      Dr expense (per category), Dr VAT on purchases (reclaimable part), Cr Bills to pay.
--    A payment posts when money is paid on it:
--      Dr Bills to pay, Cr the account it was paid FROM (card, bank, or Owed to POSUP).
--  * A bill's journals are rebuilt whenever the bill or its lines change. Nothing
--    else touches them. Manual journals are never touched by this.
--  * A "paid from" account owned by POSUP (or a person) is money ServOS owes back:
--    it is a liability, and its balance is what is owed.

create sequence if not exists journal_number_seq start 1;

create table if not exists public.ledger_accounts (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  type text not null check (type in ('asset','liability','equity','income','expense')),
  subtype text,                                   -- bank | card | intercompany | receivable | payable | vat | payroll | suspense ...
  system_key text unique,                         -- accounts the system posts to by itself
  is_paid_from boolean not null default false,    -- shows in a bill's "Paid from" list
  owner text not null default 'servos',           -- servos | posup | personal | other (whose money)
  last4 text,
  currency text not null default 'GBP',
  bank_account_id uuid references public.bank_accounts(id) on delete set null,
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.journals (
  id uuid primary key default gen_random_uuid(),
  number integer not null default nextval('journal_number_seq'),
  date date not null default current_date,
  memo text,
  source_type text not null default 'manual',     -- manual | bill | bill_payment | invoice | payroll ...
  source_id uuid,
  source_key text unique,                         -- e.g. bill:<id>:raise ; null for manual
  currency text not null default 'GBP',
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists journals_source_idx on public.journals(source_type, source_id);
create index if not exists journals_date_idx on public.journals(date);

create table if not exists public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  journal_id uuid not null references public.journals(id) on delete cascade,
  account_id uuid not null references public.ledger_accounts(id),
  debit numeric not null default 0 check (debit >= 0),
  credit numeric not null default 0 check (credit >= 0),
  description text,
  sort integer not null default 0
);
create index if not exists journal_lines_journal_idx on public.journal_lines(journal_id);
create index if not exists journal_lines_account_idx on public.journal_lines(account_id);

alter table public.expense_categories add column if not exists ledger_account_id uuid references public.ledger_accounts(id) on delete set null;
alter table public.bills add column if not exists paid_from_id uuid references public.ledger_accounts(id) on delete set null;
alter table public.bills add column if not exists reconciled_at timestamptz;      -- ticked off the statement
alter table public.bills add column if not exists reconciled_by uuid references public.profiles(id);
create index if not exists bills_paid_from_idx on public.bills(paid_from_id, paid_at);

-- Every journal must balance. Checked at the end of the transaction, so a
-- journal can be written line by line.
create or replace function public.ledger_check_balanced() returns trigger language plpgsql as $$
declare j uuid := coalesce(new.journal_id, old.journal_id); d numeric; c numeric;
begin
  if not exists (select 1 from public.journals where id = j) then return null; end if;
  select coalesce(sum(debit),0), coalesce(sum(credit),0) into d, c from public.journal_lines where journal_id = j;
  if round(d,2) <> round(c,2) then
    raise exception 'Journal % does not balance: debits % credits %', j, d, c;
  end if;
  return null;
end $$;
drop trigger if exists journal_lines_balanced on public.journal_lines;
create constraint trigger journal_lines_balanced after insert or update or delete on public.journal_lines
  deferrable initially deferred for each row execute function public.ledger_check_balanced();

-- The starting chart. Codes follow the usual UK small company layout.
insert into public.ledger_accounts (code, name, type, subtype, system_key, sort) values
  ('1100', 'Customers owe us',            'asset',     'receivable',  'receivable',      110),
  ('2100', 'Bills to pay',                'liability', 'payable',     'payable',         210),
  ('2201', 'VAT on purchases',            'asset',     'vat',         'vat_input',       221),
  ('2202', 'VAT on sales',                'liability', 'vat',         'vat_output',      222),
  ('2210', 'PAYE and NI owed to HMRC',    'liability', 'payroll',     'paye_ni',         231),
  ('2220', 'Pension owed',                'liability', 'payroll',     'pension',         232),
  ('2230', 'Wages owed',                  'liability', 'payroll',     'net_wages',       233),
  ('2300', 'Owed to POSUP',               'liability', 'intercompany','owed_posup',      240),
  ('2310', 'Owed to directors',           'liability', 'intercompany','owed_directors',  241),
  ('3000', 'Share capital',               'equity',    null,          'share_capital',   300),
  ('3100', 'Retained profit',             'equity',    null,          'retained',        310),
  ('4000', 'Sales',                       'income',    null,          'sales',           400),
  ('7000', 'Wages and salaries',          'expense',   'payroll',     'wages',           700),
  ('7006', 'Employer NI',                 'expense',   'payroll',     'employer_ni',     706),
  ('7007', 'Employer pension',            'expense',   'payroll',     'employer_pension',707),
  ('6999', 'Other costs',                 'expense',   null,          'other_costs',     699),
  ('9999', 'Paid, account not set',       'liability', 'suspense',    'paid_from_unknown',999)
on conflict (code) do nothing;

-- One expense account per bill category (6000 up), linked both ways.
do $$
declare r record; n int := 0;
begin
  for r in select id, code, label from public.expense_categories where ledger_account_id is null order by sort, label loop
    n := n + 1;
    insert into public.ledger_accounts (code, name, type, sort)
      values (lpad((6000 + n * 10)::text, 4, '0'), r.label, 'expense', 600 + n)
      on conflict (code) do nothing;
    update public.expense_categories set ledger_account_id =
      (select id from public.ledger_accounts where code = lpad((6000 + n * 10)::text, 4, '0'))
      where id = r.id;
  end loop;
end $$;

-- The two Monzo accounts already on the bank feed become "paid from" accounts.
-- POSUP's Monzo is POSUP's money, so it is what ServOS owes back.
insert into public.ledger_accounts (code, name, type, subtype, is_paid_from, owner, currency, bank_account_id, sort)
select '1200', 'Monzo ServOS', 'asset', 'bank', true, 'servos', 'GBP', id, 120
  from public.bank_accounts where id = '09062e9a-c424-458a-a8f6-307077ab4215'
on conflict (code) do nothing;
insert into public.ledger_accounts (code, name, type, subtype, is_paid_from, owner, currency, bank_account_id, sort)
select '2301', 'POSUP Monzo', 'liability', 'intercompany', true, 'posup', 'GBP', id, 242
  from public.bank_accounts where id = 'd6c09832-76b4-4ff0-96c7-494aa1796e62'
on conflict (code) do nothing;

-- The account a category posts to; makes one if the category is new.
create or replace function public.ledger_account_for_category(cat uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare a uuid; lbl text; nxt int;
begin
  if cat is null then
    return coalesce((select ledger_account_id from expense_categories where code = 'other'),
                    (select id from ledger_accounts where system_key = 'other_costs'));
  end if;
  select ledger_account_id, label into a, lbl from expense_categories where id = cat;
  if a is not null then return a; end if;
  if lbl is null then return (select id from ledger_accounts where system_key = 'other_costs'); end if;
  select coalesce(max(code::int), 6000) + 10 into nxt from ledger_accounts where code ~ '^6[0-9]{3}$' and code <> '6999';
  insert into ledger_accounts (code, name, type, sort) values (nxt::text, lbl, 'expense', 600) returning id into a;
  update expense_categories set ledger_account_id = a where id = cat;
  return a;
end $$;

-- Rebuild a bill's journals from the bill as it is now.
create or replace function public.post_bill(bid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare b record; j uuid; ap uuid; vat uuid; src uuid; tax numeric; reclaim numeric; paid numeric;
        lines_total numeric; plug numeric; main_acct uuid; label text;
begin
  delete from journals where source_type in ('bill','bill_payment') and source_id = bid;
  select bl.*, s.name as supplier_name into b from bills bl left join inv_suppliers s on s.id = bl.supplier_id where bl.id = bid;
  if b.id is null or b.status in ('draft','void') then return; end if;

  ap  := (select id from ledger_accounts where system_key = 'payable');
  vat := (select id from ledger_accounts where system_key = 'vat_input');
  label := coalesce(b.supplier_name, b.description, 'Bill') || ' #' || b.bill_number;
  tax := round(coalesce(b.tax_amount, 0), 2);
  -- Same rule as the VAT return: reclaim only when marked reclaimable AND a VAT invoice is held.
  reclaim := case when b.vat_reclaimable and b.has_vat_invoice and tax > 0
                  then least(tax, round(coalesce(b.vat_reclaim_amount, tax), 2)) else 0 end;
  main_acct := ledger_account_for_category(b.category_id);

  insert into journals (date, memo, source_type, source_id, source_key, currency, created_by)
    values (b.issue_date, label, 'bill', bid, 'bill:' || bid || ':raise', coalesce(b.currency,'GBP'), b.created_by)
    returning id into j;

  -- Costs by category from the lines (net), else the bill's own subtotal.
  select coalesce(sum(line_total), 0) into lines_total from bill_line_items where bill_id = bid;
  if lines_total <> 0 then
    insert into journal_lines (journal_id, account_id, debit, description, sort)
      select j, ledger_account_for_category(coalesce(li.category_id, b.category_id)), round(sum(li.line_total), 2), label, 1
        from bill_line_items li where li.bill_id = bid
        group by 2 having round(sum(li.line_total), 2) > 0;
  else
    lines_total := round(coalesce(b.subtotal, 0), 2);
    if lines_total > 0 then
      insert into journal_lines (journal_id, account_id, debit, description, sort) values (j, main_acct, lines_total, label, 1);
    end if;
  end if;
  -- VAT that cannot be reclaimed is part of the cost. Any rounding gap lands there too.
  plug := round(coalesce(b.total, 0) - round(lines_total, 2) - reclaim, 2);
  if plug > 0 then
    insert into journal_lines (journal_id, account_id, debit, description, sort) values (j, main_acct, plug, label || ' (VAT not reclaimed)', 2);
  elsif plug < 0 then
    insert into journal_lines (journal_id, account_id, credit, description, sort) values (j, main_acct, -plug, label || ' (rounding)', 2);
  end if;
  if reclaim > 0 then
    insert into journal_lines (journal_id, account_id, debit, description, sort) values (j, vat, reclaim, label, 3);
  end if;
  insert into journal_lines (journal_id, account_id, credit, description, sort) values (j, ap, round(coalesce(b.total,0), 2), label, 4);
  if round(coalesce(b.total,0),2) = 0 then delete from journals where id = j; end if;

  -- The payment. A bill marked Paid with no amount recorded counts as paid in full.
  paid := round(case when b.status = 'paid' and coalesce(b.amount_paid, 0) = 0 then coalesce(b.total, 0)
                     else coalesce(b.amount_paid, 0) end, 2);
  if paid > 0 then
    src := coalesce(b.paid_from_id, (select id from ledger_accounts where system_key = 'paid_from_unknown'));
    insert into journals (date, memo, source_type, source_id, source_key, currency, created_by)
      values (coalesce(b.paid_at::date, b.issue_date), 'Paid: ' || label, 'bill_payment', bid, 'bill:' || bid || ':paid', coalesce(b.currency,'GBP'), b.created_by)
      returning id into j;
    insert into journal_lines (journal_id, account_id, debit, description, sort) values (j, ap, paid, label, 1);
    insert into journal_lines (journal_id, account_id, credit, description, sort) values (j, src, paid, label, 2);
  end if;
end $$;

create or replace function public.bills_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    delete from journals where source_type in ('bill','bill_payment') and source_id = old.id;
    return old;
  end if;
  perform post_bill(new.id);
  return new;
end $$;
drop trigger if exists bills_post on public.bills;
create trigger bills_post after insert or update or delete on public.bills
  for each row execute function public.bills_post_trg();

create or replace function public.bill_lines_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform post_bill(coalesce(new.bill_id, old.bill_id));
  return null;
end $$;
drop trigger if exists bill_lines_post on public.bill_line_items;
create trigger bill_lines_post after insert or update or delete on public.bill_line_items
  for each row execute function public.bill_lines_post_trg();

-- Balances per account and currency. security_invoker so RLS still applies.
create or replace view public.ledger_balances with (security_invoker = on) as
  select l.account_id, j.currency,
         round(sum(l.debit), 2) as debit, round(sum(l.credit), 2) as credit,
         round(sum(l.debit) - sum(l.credit), 2) as balance, count(*) as lines
    from public.journal_lines l join public.journals j on j.id = l.journal_id
   group by l.account_id, j.currency;

-- The books are for owners and editors only (payroll will post here too).
do $$
declare t text;
begin
  foreach t in array array['ledger_accounts','journals','journal_lines'] loop
    execute format('alter table public.%I enable row level security', t);
    begin execute format('create policy %I on public.%I for select to authenticated using (current_user_role() in (''editor'',''owner''))', t||'_read', t); exception when duplicate_object then null; end;
    begin execute format('create policy %I on public.%I for all to authenticated using (current_user_role() in (''editor'',''owner'')) with check (current_user_role() in (''editor'',''owner''))', t||'_write', t); exception when duplicate_object then null; end;
  end loop;
end $$;
-- Post the bills that already exist.
select public.post_bill(id) from public.bills;

-- Check: expect accounts >= 36, unbalanced 0, journals >= 2
select (select count(*) from public.ledger_accounts) as accounts,
       (select count(*) from (select journal_id from public.journal_lines group by 1 having round(sum(debit),2) <> round(sum(credit),2)) x) as unbalanced,
       (select count(*) from public.journals) as journals;
