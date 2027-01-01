-- 153: Money, release 1. Two sets of books (ServOS UK and ServOS US) from
-- 1 December 2026, with sales, staff expenses and every bank line in them.
-- Safe to run twice.
--
-- The rules:
--  * Every document and bank line belongs to one company. Dollars are ServOS US
--    and pounds are ServOS UK, unless the document says otherwise.
--  * Anything finished before the books start is history and is not posted. A
--    document still open on that day comes in as an opening balance.
--  * Every line on a ServOS bank account is posted, explained or not, so the
--    bank balance in the books is always the real one. A line nobody has
--    explained sits in "Bank lines to explain".
--  * An invoice or bill marked paid goes to "Waiting for the bank" until its
--    bank line arrives. That account shows what is paid but not seen yet.
--  * The system rebuilds its own journals. Manual journals are never touched.

-- ── Companies ────────────────────────────────────────────────────────────────
create table if not exists public.ledger_companies (
  code text primary key,
  name text not null,
  currency text not null,
  region text,
  books_start date not null,
  sort integer not null default 0
);
insert into public.ledger_companies (code, name, currency, region, books_start, sort) values
  ('UK', 'ServOS UK', 'GBP', 'UK', '2026-12-01', 1),
  ('US', 'ServOS US', 'USD', 'US', '2026-12-01', 2)
on conflict (code) do nothing;
alter table public.ledger_companies enable row level security;
drop policy if exists ledger_companies_read on public.ledger_companies;
drop policy if exists ledger_companies_write on public.ledger_companies;
create policy ledger_companies_read on public.ledger_companies for select to authenticated using (current_user_role() in ('editor','owner'));
create policy ledger_companies_write on public.ledger_companies for all to authenticated using (current_user_role() = 'owner') with check (current_user_role() = 'owner');

alter table public.journals add column if not exists company text references public.ledger_companies(code);
alter table public.bills    add column if not exists ledger_company text references public.ledger_companies(code);
alter table public.invoices add column if not exists ledger_company text references public.ledger_companies(code);
alter table public.expenses add column if not exists ledger_company text references public.ledger_companies(code);
update public.journals set company = case when currency = 'USD' then 'US' else 'UK' end where company is null;
alter table public.journals alter column company set default 'UK';
alter table public.journals alter column company set not null;
create index if not exists journals_company_idx on public.journals(company, date);

-- Who booked a bank line, when and why, so it can be shown and undone.
alter table public.bank_transactions
  add column if not exists ledger_account_id uuid references public.ledger_accounts(id),
  add column if not exists booked_by text,                                  -- person | ai | rule
  add column if not exists booked_by_id uuid references public.profiles(id),
  add column if not exists booked_at timestamptz,
  add column if not exists booked_why text,
  add column if not exists made_doc boolean not null default false,         -- the bill or expense was made from this line
  add column if not exists auto_off boolean not null default false;         -- a person undid it, so the AI leaves it alone
create index if not exists bank_transactions_matched_idx on public.bank_transactions(matched_type, matched_id);
alter table public.bank_match_rules add column if not exists ledger_account_id uuid references public.ledger_accounts(id) on delete cascade;

-- ── Accounts the system needs ────────────────────────────────────────────────
insert into public.ledger_accounts (code, name, type, subtype, system_key, sort) values
  ('1150', 'Waiting for the bank',       'asset',     'clearing',     'clearing',         115),
  ('1190', 'Bank lines to explain',      'asset',     'suspense',     'bank_unexplained', 119),
  ('2203', 'US sales tax collected',     'liability', 'vat',          'us_sales_tax',     223),
  ('2215', 'Other tax paid',             'liability', 'tax',          'tax',              234),
  ('2320', 'Owed to staff',              'liability', 'staff',        'owed_staff',       243),
  ('2500', 'Loans',                      'liability', 'loan',         'loans',            250),
  ('3010', 'Investment received',        'equity',    null,           'investment',       301),
  ('3900', 'Opening balances',           'equity',    null,           'opening',          390),
  ('6998', 'Small differences',          'expense',   null,           'rounding',         698)
on conflict (code) do nothing;

insert into public.ledger_accounts (code, name, type, subtype, is_paid_from, owner, last4, currency, sort)
select '2302', 'POSUP Capital on Tap', 'liability', 'intercompany', true, 'posup', null, 'GBP', 242
 where not exists (select 1 from public.ledger_accounts where code = '2302' or name = 'POSUP Capital on Tap');

-- Brex: bank accounts are what ServOS US has, the Brex card is what it owes.
do $$
declare r record; c int;
begin
  for r in select * from bank_accounts b where b.gc_account_id like 'brex:%'
             and not exists (select 1 from ledger_accounts l where l.bank_account_id = b.id) order by b.name loop
    if r.gc_account_id like 'brex:card%' then
      select coalesce(max(code::int), 2399) + 1 into c from ledger_accounts where code ~ '^24[0-9]{2}$';
      insert into ledger_accounts (code, name, type, subtype, is_paid_from, owner, currency, bank_account_id, sort)
        values (c::text, 'Brex card', 'liability', 'card', true, 'servos', coalesce(r.currency,'USD'), r.id, 240);
    else
      select coalesce(max(code::int), 1199) + 1 into c from ledger_accounts where code ~ '^12[0-9]{2}$';
      insert into ledger_accounts (code, name, type, subtype, is_paid_from, owner, currency, bank_account_id, sort)
        values (c::text, replace(r.name, ' · ', ' '), 'asset', 'bank', true, 'servos', coalesce(r.currency,'USD'), r.id, 121);
    end if;
  end loop;
end $$;

-- ── Helpers ──────────────────────────────────────────────────────────────────
create or replace function public.ledger_sys(k text) returns uuid language sql stable security definer set search_path = public as
$$ select id from ledger_accounts where system_key = k $$;

create or replace function public.ledger_company_for(p_set text, p_currency text) returns text language sql immutable as
$$ select coalesce(p_set, case when p_currency = 'USD' then 'US' else 'UK' end) $$;

create or replace function public.ledger_start(p_company text) returns date language sql stable security definer set search_path = public as
$$ select books_start from ledger_companies where code = p_company $$;

-- Writes one journal. p_lines: [{"a": account id, "d": debit, "c": credit}].
-- A minus amount lands on the other side; zero lines are left out.
create or replace function public.ledger_write(p_company text, p_date date, p_memo text, p_type text, p_id uuid, p_key text, p_currency text, p_by uuid, p_lines jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare j uuid; l jsonb; n int := 0; v numeric;
begin
  insert into journals (company, date, memo, source_type, source_id, source_key, currency, created_by)
    values (p_company, p_date, p_memo, p_type, p_id, p_key, p_currency, p_by) returning id into j;
  for l in select * from jsonb_array_elements(p_lines) loop
    v := round(coalesce((l->>'d')::numeric, 0) - coalesce((l->>'c')::numeric, 0), 2);
    continue when v = 0;
    n := n + 1;
    insert into journal_lines (journal_id, account_id, debit, credit, description, sort)
      values (j, (l->>'a')::uuid, greatest(v, 0), greatest(-v, 0), p_memo, n);
  end loop;
  if n = 0 then delete from journals where id = j; end if;
  if (select round(coalesce(sum(debit - credit),0),2) from journal_lines where journal_id = j) <> 0 then
    raise exception 'Journal % does not balance', p_memo;
  end if;
end $$;

-- A posting problem never stops the payment, invoice or bank line itself (a
-- customer's card payment must always be recorded). It is kept here and shown
-- on Money home instead.
create table if not exists public.ledger_errors (
  source_type text not null, source_id uuid not null, message text, at timestamptz not null default now(),
  primary key (source_type, source_id)
);
alter table public.ledger_errors enable row level security;
drop policy if exists ledger_errors_read on public.ledger_errors;
create policy ledger_errors_read on public.ledger_errors for select to authenticated using (can_see_bank());

create or replace function public.ledger_post(p_type text, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  case p_type
    when 'bill' then perform post_bill(p_id);
    when 'invoice' then perform post_invoice(p_id);
    when 'credit_note' then perform post_credit_note(p_id);
    when 'expense' then perform post_expense(p_id);
    when 'bank' then perform post_bank_line(p_id);
    when 'card_payout' then perform post_card_payout(p_id);
  end case;
  delete from ledger_errors where source_type = p_type and source_id = p_id;
exception when others then
  insert into ledger_errors (source_type, source_id, message, at) values (p_type, p_id, sqlerrm, now())
    on conflict (source_type, source_id) do update set message = excluded.message, at = now();
end $$;

-- ── Bills ────────────────────────────────────────────────────────────────────
create or replace function public.post_bill(bid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare b record; co text; cur text; start date; paid_on date; paid numeric; was_paid numeric := 0;
        tax numeric; reclaim numeric; lines_total numeric; label text; main_acct uuid; src uuid; ln jsonb;
begin
  delete from journals where source_type in ('bill','bill_payment') and source_id = bid;
  select bl.*, s.name as supplier_name into b from bills bl left join inv_suppliers s on s.id = bl.supplier_id where bl.id = bid;
  if b.id is null or b.status in ('draft','void') or round(coalesce(b.total,0),2) = 0 then return; end if;

  cur := coalesce(b.currency,'GBP');
  co := ledger_company_for(b.ledger_company, cur);
  start := ledger_start(co);
  label := coalesce(trim(b.supplier_name), b.description, 'Bill') || ' #' || b.bill_number;
  -- A bill marked Paid with no amount recorded counts as paid in full.
  paid := round(case when b.status = 'paid' and coalesce(b.amount_paid,0) = 0 then b.total else coalesce(b.amount_paid,0) end, 2);
  paid_on := coalesce(b.paid_at::date, b.issue_date);

  if b.issue_date < start then
    if paid > 0 and paid_on < start then was_paid := paid; end if;
    if was_paid >= round(b.total,2) then return; end if;          -- finished before the books began
    perform ledger_write(co, start, 'Owed when the books started: ' || label, 'bill', bid, 'bill:' || bid || ':raise', cur, b.created_by,
      jsonb_build_array(jsonb_build_object('a', ledger_sys('opening'), 'd', b.total - was_paid),
                        jsonb_build_object('a', ledger_sys('payable'), 'c', b.total - was_paid)));
  else
    tax := round(coalesce(b.tax_amount,0),2);
    -- Same rule as the VAT return: reclaim only when marked reclaimable AND a VAT invoice is held.
    reclaim := case when b.vat_reclaimable and b.has_vat_invoice and tax > 0
                    then least(tax, round(coalesce(b.vat_reclaim_amount, tax), 2)) else 0 end;
    main_acct := ledger_account_for_category(b.category_id);
    select coalesce(sum(t), 0), coalesce(jsonb_agg(jsonb_build_object('a', a, 'd', t)), '[]'::jsonb) into lines_total, ln
      from (select ledger_account_for_category(coalesce(li.category_id, b.category_id)) a, round(sum(li.line_total),2) t
              from bill_line_items li where li.bill_id = bid group by 1) x;
    if lines_total = 0 then
      lines_total := round(coalesce(b.subtotal,0),2);
      ln := jsonb_build_array(jsonb_build_object('a', main_acct, 'd', lines_total));
    end if;
    -- VAT that cannot be reclaimed is part of the cost. Any rounding gap lands there too.
    ln := ln || jsonb_build_array(
      jsonb_build_object('a', main_acct, 'd', round(b.total - lines_total - reclaim, 2)),
      jsonb_build_object('a', ledger_sys('vat_input'), 'd', reclaim),
      jsonb_build_object('a', ledger_sys('payable'), 'c', b.total));
    perform ledger_write(co, b.issue_date, label, 'bill', bid, 'bill:' || bid || ':raise', cur, b.created_by, ln);
  end if;

  paid := paid - was_paid;
  if paid > 0 then
    -- Paid from a ServOS bank that is on the feed, or already matched to a
    -- bank line, or taken off a card payout: it waits for the bank line.
    if exists (select 1 from ledger_accounts a where a.id = b.paid_from_id and a.owner = 'servos' and a.bank_account_id is not null)
       or exists (select 1 from bank_transactions t where t.matched_type = 'bill' and t.matched_id = bid)
       or exists (select 1 from card_payouts p where p.fee_bill_id = bid) then
      src := ledger_sys('clearing');
    else
      src := coalesce(b.paid_from_id, ledger_sys('paid_from_unknown'));
    end if;
    perform ledger_write(co, greatest(paid_on, start), 'Paid: ' || label, 'bill_payment', bid, 'bill:' || bid || ':paid', cur, b.created_by,
      jsonb_build_array(jsonb_build_object('a', ledger_sys('payable'), 'd', paid), jsonb_build_object('a', src, 'c', paid)));
  end if;
end $$;

-- ── Sales invoices ───────────────────────────────────────────────────────────
create or replace function public.post_invoice(iid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare i record; co text; cur text; start date; paid numeric; paid_on date; was_paid numeric := 0; tax numeric; label text; dst uuid;
begin
  delete from journals where source_type in ('invoice','invoice_payment') and source_id = iid;
  select inv.*, c.name as customer into i from invoices inv left join companies c on c.id = inv.company_id where inv.id = iid;
  if i.id is null or i.status in ('draft','void') or round(coalesce(i.total,0),2) <= 0 then return; end if;

  cur := coalesce(i.currency,'GBP');
  co := ledger_company_for(i.ledger_company, cur);
  start := ledger_start(co);
  label := 'INV-' || i.invoice_number || coalesce(' ' || i.customer, '');
  paid := round(case when i.status = 'paid' and coalesce(i.amount_paid,0) = 0
                     then greatest(i.total - coalesce(i.amount_credited,0) - coalesce(i.amount_allocated,0), 0)
                     else coalesce(i.amount_paid,0) end, 2);
  paid_on := coalesce(i.paid_at::date,
                      (select max(booking_date) from bank_transactions t where t.matched_type = 'invoice' and t.matched_id = iid),
                      i.issue_date);

  if i.issue_date < start then
    if i.paid_into = 'posup' then return; end if;                  -- a POSUP sale, from before the swap
    if paid > 0 and paid_on < start then was_paid := paid; end if;
    if was_paid >= round(i.total,2) or (i.status = 'paid' and paid_on < start) then return; end if;
    perform ledger_write(co, start, 'Owed when the books started: ' || label, 'invoice', iid, 'invoice:' || iid || ':raise', cur, i.created_by,
      jsonb_build_array(jsonb_build_object('a', ledger_sys('receivable'), 'd', i.total - was_paid),
                        jsonb_build_object('a', ledger_sys('opening'), 'c', i.total - was_paid)));
  else
    tax := round(coalesce(i.tax_amount,0),2);
    perform ledger_write(co, i.issue_date, label, 'invoice', iid, 'invoice:' || iid || ':raise', cur, i.created_by,
      jsonb_build_array(jsonb_build_object('a', ledger_sys('receivable'), 'd', round(i.total,2)),
                        jsonb_build_object('a', ledger_sys('sales'), 'c', round(i.total,2) - tax),
                        jsonb_build_object('a', ledger_sys(case when co = 'US' then 'us_sales_tax' else 'vat_output' end), 'c', tax)));
  end if;

  paid := paid - was_paid;
  if paid > 0 then
    dst := case when i.paid_into = 'posup' and not exists (select 1 from card_payout_items p where p.invoice_id = iid)
                then ledger_sys('owed_posup') else ledger_sys('clearing') end;
    perform ledger_write(co, greatest(paid_on, start), 'Paid: ' || label, 'invoice_payment', iid, 'invoice:' || iid || ':paid', cur, i.created_by,
      jsonb_build_array(jsonb_build_object('a', dst, 'd', paid), jsonb_build_object('a', ledger_sys('receivable'), 'c', paid)));
  end if;
end $$;

-- ── Credit notes ─────────────────────────────────────────────────────────────
create or replace function public.post_credit_note(cid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare n record; co text; cur text; start date; label text; tax numeric;
begin
  delete from journals where source_type in ('credit_note','credit_refund') and source_id = cid;
  select c.*, i.invoice_number, i.ledger_company into n from credit_notes c join invoices i on i.id = c.invoice_id where c.id = cid;
  if n.id is null or n.status <> 'issued' then return; end if;
  cur := coalesce(n.currency,'GBP'); co := ledger_company_for(n.ledger_company, cur); start := ledger_start(co);
  label := 'Credit note ' || n.credit_number || ' for INV-' || n.invoice_number;
  tax := round(coalesce(n.tax_amount,0),2);
  if n.issue_date >= start then
    perform ledger_write(co, n.issue_date, label, 'credit_note', cid, 'credit:' || cid || ':raise', cur, n.created_by,
      jsonb_build_array(jsonb_build_object('a', ledger_sys('sales'), 'd', round(n.total,2) - tax),
                        jsonb_build_object('a', ledger_sys(case when co = 'US' then 'us_sales_tax' else 'vat_output' end), 'd', tax),
                        jsonb_build_object('a', ledger_sys('receivable'), 'c', round(n.total,2))));
  end if;
  if coalesce(n.refunded_amount,0) > 0 and coalesce(n.refunded_at::date, n.issue_date) >= start then
    perform ledger_write(co, coalesce(n.refunded_at::date, n.issue_date), 'Refunded: ' || label, 'credit_refund', cid, 'credit:' || cid || ':refund', cur, n.created_by,
      jsonb_build_array(jsonb_build_object('a', ledger_sys('receivable'), 'd', n.refunded_amount),
                        jsonb_build_object('a', ledger_sys('clearing'), 'c', n.refunded_amount)));
  end if;
end $$;

-- ── Staff expenses ───────────────────────────────────────────────────────────
-- Company card: the money has already gone, so it posts straight away.
-- Someone's own money: it posts once approved, and is owed to them until paid.
create or replace function public.post_expense(eid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e record; co text; cur text; start date; label text; reclaim numeric; card boolean; paid_on date; total numeric;
begin
  delete from journals where source_type in ('expense','expense_payment') and source_id = eid;
  select x.*, p.display_name into e from expenses x left join profiles p on p.id = x.submitter_id where x.id = eid;
  if e.id is null then return; end if;
  total := round(coalesce(e.total,0),2); card := e.paid_by = 'company_card';
  if total <= 0 or e.status = 'rejected' or (not card and e.status not in ('approved','paid')) then return; end if;
  cur := coalesce(e.currency,'GBP'); co := ledger_company_for(e.ledger_company, cur); start := ledger_start(co);
  paid_on := coalesce(e.paid_at::date, e.expense_date);
  if e.expense_date < start and (card or (e.status = 'paid' and paid_on < start)) then return; end if;
  label := coalesce(e.display_name || ': ', '') || coalesce(e.description, 'Expense') || ' #' || e.expense_number;
  reclaim := case when e.vat_reclaimable and e.has_vat_invoice and coalesce(e.tax_amount,0) > 0
                  then least(round(e.tax_amount,2), round(coalesce(e.vat_reclaim_amount, e.tax_amount),2)) else 0 end;
  if e.expense_date < start then
    perform ledger_write(co, start, 'Owed when the books started: ' || label, 'expense', eid, 'expense:' || eid || ':raise', cur, e.created_by,
      jsonb_build_array(jsonb_build_object('a', ledger_sys('opening'), 'd', total), jsonb_build_object('a', ledger_sys('owed_staff'), 'c', total)));
  else
    perform ledger_write(co, e.expense_date, label, 'expense', eid, 'expense:' || eid || ':raise', cur, e.created_by,
      jsonb_build_array(jsonb_build_object('a', ledger_account_for_category(e.category_id), 'd', total - reclaim),
                        jsonb_build_object('a', ledger_sys('vat_input'), 'd', reclaim),
                        jsonb_build_object('a', ledger_sys(case when card then 'clearing' else 'owed_staff' end), 'c', total)));
  end if;
  if not card and e.status = 'paid' then
    perform ledger_write(co, greatest(paid_on, start), 'Paid back: ' || label, 'expense_payment', eid, 'expense:' || eid || ':paid', cur, e.created_by,
      jsonb_build_array(jsonb_build_object('a', ledger_sys('owed_staff'), 'd', total), jsonb_build_object('a', ledger_sys('clearing'), 'c', total)));
  end if;
end $$;

-- ── Bank lines ───────────────────────────────────────────────────────────────
create or replace function public.post_bank_line(tid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t record; acct record; co text; cur text; other uuid; amt numeric; diff numeric := 0; inv_paid numeric;
begin
  delete from journals where source_type = 'bank' and source_id = tid;
  select * into t from bank_transactions where id = tid;
  if t.id is null or t.booking_date is null or coalesce(t.amount,0) = 0 then return; end if;
  select * into acct from ledger_accounts where bank_account_id = t.account_id and owner = 'servos' limit 1;
  if acct.id is null then return; end if;
  cur := coalesce(t.currency, acct.currency, 'GBP'); co := ledger_company_for(null, acct.currency);
  if t.booking_date < ledger_start(co) then return; end if;
  amt := round(t.amount, 2);

  if t.reconciled and t.matched_type in ('invoice','bill','expense','card_payout','refund') then other := ledger_sys('clearing');
  elsif t.reconciled and t.matched_type = 'account' and t.ledger_account_id is not null then other := t.ledger_account_id;
  else other := ledger_sys('bank_unexplained'); end if;

  -- The customer paid a few pence over or under what the invoice was marked
  -- as paid. Up to 1.00 goes to Small differences; more stays visible.
  if t.reconciled and t.matched_type = 'invoice'
     and (select count(*) from bank_transactions x where x.matched_type = 'invoice' and x.matched_id = t.matched_id) = 1 then
    select round(case when status = 'paid' and coalesce(amount_paid,0) = 0 then total else amount_paid end, 2) into inv_paid from invoices where id = t.matched_id;
    if inv_paid is not null and abs(amt - inv_paid) <= 1 then diff := amt - inv_paid; end if;
  end if;

  perform ledger_write(co, t.booking_date, coalesce(t.payee, t.description, 'Bank line'), 'bank', tid, 'bank:' || tid, cur, t.booked_by_id,
    jsonb_build_array(jsonb_build_object('a', acct.id, 'd', amt),
                      jsonb_build_object('a', other, 'c', amt - diff),
                      jsonb_build_object('a', ledger_sys('rounding'), 'c', diff)));
end $$;

-- A card payout that landed in POSUP's bank: POSUP now holds ServOS's money.
create or replace function public.post_card_payout(pid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p record; co text; share numeric;
begin
  delete from journals where source_type = 'card_payout' and source_id = pid;
  select * into p from card_payouts where id = pid;
  if p.id is null or p.bank_txn_id is not null or p.landed_in is distinct from 'posup' then return; end if;
  co := ledger_company_for(null, p.currency);
  if p.payout_date < ledger_start(co) then return; end if;
  -- Only the part that belongs to invoices in these books.
  select coalesce(sum(i.amount) filter (where exists (select 1 from journals j where j.source_type = 'invoice' and j.source_id = i.invoice_id)), 0) / nullif(sum(i.amount), 0)
    into share from card_payout_items i where i.payout_id = pid;
  perform ledger_write(co, p.payout_date, initcap(p.provider) || ' card payout into POSUP', 'card_payout', pid, 'payout:' || pid, p.currency, p.created_by,
    jsonb_build_array(jsonb_build_object('a', ledger_sys('owed_posup'), 'd', round(p.received * coalesce(share,0), 2)),
                      jsonb_build_object('a', ledger_sys('clearing'), 'c', round(p.received * coalesce(share,0), 2))));
end $$;

-- ── Triggers ─────────────────────────────────────────────────────────────────
create or replace function public.invoices_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then delete from journals where source_type in ('invoice','invoice_payment') and source_id = old.id; return old; end if;
  perform ledger_post('invoice', new.id);
  return new;
end $$;
drop trigger if exists invoices_post on public.invoices;
create trigger invoices_post after insert or delete on public.invoices for each row execute function public.invoices_post_trg();
drop trigger if exists invoices_repost on public.invoices;
create trigger invoices_repost after update on public.invoices for each row
  when ((old.status, old.issue_date, old.currency, old.tax_amount, old.total, old.amount_paid, old.paid_at, old.paid_into, old.amount_credited, old.amount_allocated, old.company_id, old.ledger_company)
     is distinct from (new.status, new.issue_date, new.currency, new.tax_amount, new.total, new.amount_paid, new.paid_at, new.paid_into, new.amount_credited, new.amount_allocated, new.company_id, new.ledger_company))
  execute function public.invoices_post_trg();

create or replace function public.credit_notes_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then delete from journals where source_type in ('credit_note','credit_refund') and source_id = old.id; return old; end if;
  perform ledger_post('credit_note', new.id);
  return new;
end $$;
drop trigger if exists credit_notes_post on public.credit_notes;
create trigger credit_notes_post after insert or update or delete on public.credit_notes for each row execute function public.credit_notes_post_trg();

create or replace function public.expenses_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then delete from journals where source_type in ('expense','expense_payment') and source_id = old.id; return old; end if;
  perform ledger_post('expense', new.id);
  return new;
end $$;
drop trigger if exists expenses_post on public.expenses;
create trigger expenses_post after insert or update or delete on public.expenses for each row execute function public.expenses_post_trg();

create or replace function public.bank_lines_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
declare a uuid;
begin
  if tg_op = 'DELETE' then
    delete from journals where source_type = 'bank' and source_id = old.id;
    return old;
  end if;
  perform ledger_post('bank', new.id);
  -- A bill matched here was paid from this bank, and the bank has proved it.
  if new.matched_type = 'bill' and new.matched_id is not null and (tg_op = 'INSERT' or new.matched_id is distinct from old.matched_id or new.matched_type is distinct from old.matched_type) then
    select id into a from ledger_accounts where bank_account_id = new.account_id limit 1;
    update bills set paid_from_id = coalesce(a, paid_from_id), reconciled_at = coalesce(reconciled_at, now()) where id = new.matched_id;
  elsif tg_op = 'UPDATE' and old.matched_type = 'bill' and old.matched_id is not null and new.matched_id is distinct from old.matched_id then
    update bills set reconciled_at = null, reconciled_by = null where id = old.matched_id;
  end if;
  return new;
end $$;
drop trigger if exists bank_lines_post on public.bank_transactions;
create trigger bank_lines_post after insert or delete on public.bank_transactions for each row execute function public.bank_lines_post_trg();
-- The sync writes every line again each half hour: only a real change reposts.
drop trigger if exists bank_lines_repost on public.bank_transactions;
create trigger bank_lines_repost after update on public.bank_transactions for each row
  when ((old.amount, old.currency, old.booking_date, old.payee, old.reconciled, old.matched_type, old.matched_id, old.ledger_account_id, old.account_id)
     is distinct from (new.amount, new.currency, new.booking_date, new.payee, new.reconciled, new.matched_type, new.matched_id, new.ledger_account_id, new.account_id))
  execute function public.bank_lines_post_trg();

create or replace function public.card_payouts_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then delete from journals where source_type = 'card_payout' and source_id = old.id; return old; end if;
  perform ledger_post('card_payout', new.id);
  if new.fee_bill_id is not null then perform ledger_post('bill', new.fee_bill_id); end if;
  return new;
end $$;
drop trigger if exists card_payouts_post on public.card_payouts;
create trigger card_payouts_post after insert or update or delete on public.card_payouts for each row execute function public.card_payouts_post_trg();

create or replace function public.card_payout_items_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform ledger_post('invoice', coalesce(new.invoice_id, old.invoice_id));
  perform ledger_post('card_payout', coalesce(new.payout_id, old.payout_id));
  return null;
end $$;
drop trigger if exists card_payout_items_post on public.card_payout_items;
create trigger card_payout_items_post after insert or delete on public.card_payout_items for each row execute function public.card_payout_items_post_trg();

-- Bills already have their triggers (152); they go through the same safety net now.
create or replace function public.bills_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then delete from journals where source_type in ('bill','bill_payment') and source_id = old.id; return old; end if;
  perform ledger_post('bill', new.id);
  return new;
end $$;
create or replace function public.bill_lines_post_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform ledger_post('bill', coalesce(new.bill_id, old.bill_id));
  return null;
end $$;

-- ── What a bank started with ─────────────────────────────────────────────────
-- Today's real balance less every line since the books started.
create or replace function public.set_bank_opening(p_account uuid) returns numeric
language plpgsql security definer set search_path = public as $$
declare b record; acct record; co text; v numeric;
begin
  if auth.uid() is not null and not can_see_bank() then raise exception 'Only people allowed on the bank feed can do this.'; end if;
  select * into b from bank_accounts where id = p_account;
  select * into acct from ledger_accounts where bank_account_id = p_account and owner = 'servos' limit 1;
  if b.id is null or acct.id is null or b.balance is null then return null; end if;
  co := ledger_company_for(null, acct.currency);
  select round(b.balance - coalesce(sum(amount),0), 2) into v from bank_transactions where account_id = p_account and booking_date >= ledger_start(co);
  delete from journals where source_type = 'bank_opening' and source_id = p_account;
  perform ledger_write(co, ledger_start(co), 'In the bank when the books started: ' || acct.name, 'bank_opening', p_account, 'bank_opening:' || p_account, acct.currency, auth.uid(),
    jsonb_build_array(jsonb_build_object('a', acct.id, 'd', v), jsonb_build_object('a', ledger_sys('opening'), 'c', v)));
  return v;
end $$;

-- ── Booking a line to something that is not a document, and undo ─────────────
create or replace function public.book_line_to_account(p_txn uuid, p_account uuid, p_remember boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare t record; a record;
begin
  if not can_see_bank() then raise exception 'Only people allowed on the bank feed can do this.'; end if;
  select * into t from bank_transactions where id = p_txn for update;
  if t.id is null then raise exception 'That bank line is gone. Refresh and try again.'; end if;
  if t.reconciled then raise exception 'That bank line is already booked.'; end if;
  select * into a from ledger_accounts where id = p_account and active;
  if a.id is null then raise exception 'Pick what it was.'; end if;
  if a.bank_account_id = t.account_id then raise exception 'That is the same bank account.'; end if;
  update bank_transactions set reconciled = true, matched_type = 'account', matched_id = null, ledger_account_id = p_account,
         booked_by = 'person', booked_by_id = auth.uid(), booked_at = now(), booked_why = null where id = p_txn;
  if p_remember and coalesce(t.payee,'') <> '' then
    insert into bank_match_rules (payee_pattern, create_as, auto, ledger_account_id, created_by) values (t.payee, 'account', true, p_account, auth.uid());
  end if;
end $$;

create or replace function public.undo_bank_line(p_txn uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t record; i record; b record; e record; left_paid numeric;
begin
  if not can_see_bank() then raise exception 'Only people allowed on the bank feed can do this.'; end if;
  select * into t from bank_transactions where id = p_txn for update;
  if t.id is null or not t.reconciled then return; end if;

  if t.matched_type = 'card_payout' then
    perform undo_card_payout(t.matched_id);
  elsif t.matched_type = 'invoice' then
    select * into i from invoices where id = t.matched_id for update;
    -- Only when this line is what paid it. A line that was just linked to a
    -- paid invoice is unlinked and the invoice stays paid.
    if i.id is not null and ('bank:' || t.dedup_key) = any (i.stripe_paid_sessions) then
      if exists (select 1 from credit_notes where invoice_id = i.id and status = 'issued') then
        raise exception 'INV-% has a credit note, so change the payment on the invoice itself.', i.invoice_number;
      end if;
      left_paid := greatest(round(coalesce(i.amount_paid,0) - t.amount, 2), 0);
      update invoices set amount_paid = left_paid, stripe_paid_sessions = array_remove(stripe_paid_sessions, 'bank:' || t.dedup_key),
             status = case when status <> 'paid' then status when viewed_at is not null then 'viewed' else 'sent' end,
             paid_at = null where id = i.id;
    end if;
  elsif t.matched_type = 'bill' then
    select * into b from bills where id = t.matched_id for update;
    if b.id is not null and b.payment_reference = t.dedup_key then
      if t.made_doc then update bills set status = 'void' where id = b.id;
      else update bills set status = 'to_pay', amount_paid = 0, paid_at = null, paid_from_id = null, payment_method = null, payment_reference = null where id = b.id; end if;
    end if;
  elsif t.matched_type = 'expense' then
    select * into e from expenses where id = t.matched_id for update;
    if e.id is not null and e.payment_reference = t.dedup_key then
      if t.made_doc or e.paid_by = 'company_card' then
        if e.status <> 'draft' then raise exception 'That expense has been submitted. Reject it first, then undo.'; end if;
        delete from expenses where id = e.id;
      else update expenses set status = 'approved', paid_at = null, payment_method = null, payment_reference = null where id = e.id; end if;
    end if;
  elsif t.matched_type = 'refund' and t.pair_id is not null then
    update bank_transactions set reconciled = false, matched_type = null, pair_id = null, booked_by = null, booked_by_id = null, booked_at = null, booked_why = null, auto_off = true
     where id = t.pair_id and matched_type = 'refund';
  end if;

  update bank_transactions set reconciled = false, matched_type = null, matched_id = null, pair_id = null, ledger_account_id = null, assigned_to = null,
         booked_by = null, booked_by_id = null, booked_at = null, booked_why = null, made_doc = false, auto_off = true where id = p_txn;
end $$;

-- ── Who can read the books ───────────────────────────────────────────────────
-- The books now hold every bank line, so they follow the bank feed's own rule:
-- the owner, and editors the owner has given bank feed access.
do $$
declare t text;
begin
  foreach t in array array['journals','journal_lines'] loop
    execute format('drop policy if exists %I on public.%I', t||'_read', t);
    execute format('drop policy if exists %I on public.%I', t||'_write', t);
    execute format('create policy %I on public.%I for select to authenticated using (can_see_bank())', t||'_read', t);
    execute format('create policy %I on public.%I for all to authenticated using (can_see_bank()) with check (can_see_bank())', t||'_write', t);
  end loop;
end $$;

-- ── Balances, now per company ────────────────────────────────────────────────
create or replace view public.ledger_balances with (security_invoker = on) as
  select l.account_id, j.currency,
         round(sum(l.debit), 2) as debit, round(sum(l.credit), 2) as credit,
         round(sum(l.debit) - sum(l.credit), 2) as balance, count(*) as lines, j.company
    from public.journal_lines l join public.journals j on j.id = l.journal_id
   group by l.account_id, j.currency, j.company;

-- The posting functions are for the triggers, not for the browser.
do $$
declare f text;
begin
  foreach f in array array['ledger_post(text,uuid)','post_bill(uuid)','post_invoice(uuid)','post_credit_note(uuid)','post_expense(uuid)','post_bank_line(uuid)','post_card_payout(uuid)',
      'ledger_write(text,date,text,text,uuid,text,text,uuid,jsonb)','ledger_account_for_category(uuid)','ledger_sys(text)','ledger_start(text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  foreach f in array array['set_bank_opening(uuid)','book_line_to_account(uuid,uuid,boolean)','undo_bank_line(uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
end $$;

-- ── Post what is already there ───────────────────────────────────────────────
select public.ledger_post('bill', id) from public.bills;
select public.ledger_post('invoice', id) from public.invoices;
select public.ledger_post('credit_note', id) from public.credit_notes;
select public.ledger_post('expense', id) from public.expenses;
select public.ledger_post('card_payout', id) from public.card_payouts;
select public.ledger_post('bank', id) from public.bank_transactions;
select public.set_bank_opening(a.id) from public.bank_accounts a where a.active and a.balance is not null;

-- Check: unbalanced and errors must be 0, and every bank row must say true.
select (select count(*) from (select journal_id from public.journal_lines group by 1 having round(sum(debit),2) <> round(sum(credit),2)) x) as unbalanced,
       (select count(*) from public.ledger_errors) as errors,
       l.name, a.balance as real_bank, coalesce(sum(b.balance),0) as in_the_books, a.balance = coalesce(sum(b.balance),0) as agrees
  from public.bank_accounts a join public.ledger_accounts l on l.bank_account_id = a.id and l.owner = 'servos'
  left join public.ledger_balances b on b.account_id = l.id
 where a.active group by l.name, l.code, a.balance order by l.code;
