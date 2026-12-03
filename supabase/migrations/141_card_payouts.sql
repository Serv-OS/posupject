-- 141_card_payouts.sql (ADDITIVE, safe to run twice)
--
-- Card payouts (Peter, 3 Dec 2026: "when we get paid there is minus card fees
-- taken off and we need a way to reconcile it all properly").
--
-- A card provider (Adyen here) pays out in batches: several card payments in
-- one bank line, with its fees already taken off. So one bank line has to
-- match MANY invoices, and the gap is a cost. The usual way (Xero, QuickBooks):
--   payments received (gross)  minus  fees  minus  other (refunds, chargebacks)
--   = the money that reached the bank
-- The fees become a paid bill in "Card processing fees" (no VAT: card fees are
-- VAT exempt), so profit is right and nothing is left over on the bank feed.
-- Only book_card_payout and undo_card_payout write these tables.

insert into public.expense_categories (code, label, vat_treatment, default_tax_rate, reclaimable, sort)
values ('card_fees', 'Card processing fees', 'exempt', 0, false, 155)
on conflict (code) do nothing;

create table if not exists public.card_payouts (
  id            uuid primary key default gen_random_uuid(),
  bank_txn_id   uuid not null unique references public.bank_transactions(id) on delete cascade,
  provider      text not null default 'adyen',
  currency      text not null default 'GBP',
  payout_date   date not null,
  gross         numeric not null,           -- card payments in this payout
  fees          numeric not null default 0, -- taken off by the provider
  other         numeric not null default 0, -- refunds, chargebacks, anything else taken off (+) or added (-)
  received      numeric not null,           -- what reached the bank
  fee_bill_id   uuid references public.bills(id) on delete set null,
  note          text,
  created_by    uuid references public.profiles(id),
  created_at    timestamptz not null default now()
);

create table if not exists public.card_payout_items (
  payout_id   uuid not null references public.card_payouts(id) on delete cascade,
  invoice_id  uuid not null unique references public.invoices(id) on delete restrict,  -- an invoice is in one payout only
  amount      numeric not null,
  primary key (payout_id, invoice_id)
);

alter table public.card_payouts enable row level security;
alter table public.card_payout_items enable row level security;
drop policy if exists card_payouts_read on public.card_payouts;
drop policy if exists card_payout_items_read on public.card_payout_items;
create policy card_payouts_read on public.card_payouts for select to authenticated using (public.can_see_bank());
create policy card_payout_items_read on public.card_payout_items for select to authenticated using (public.can_see_bank());
revoke insert, update, delete, truncate on public.card_payouts from anon, authenticated;
revoke insert, update, delete, truncate on public.card_payout_items from anon, authenticated;

-- Book one bank line as a card payout of these invoices.
create or replace function public.book_card_payout(
  p_txn_id   uuid,
  p_invoices uuid[],
  p_fees     numeric,
  p_other    numeric default 0,
  p_provider text default 'adyen',
  p_note     text default null
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_txn    public.bank_transactions;
  v_gross  numeric;
  v_count  int;
  v_id     uuid;
  v_bill   uuid;
  v_cat    uuid;
  v_name   text := case lower(coalesce(p_provider, 'adyen')) when 'stripe' then 'Stripe' else 'Adyen' end;
begin
  if not public.can_see_bank() then raise exception 'Only people allowed on the bank feed can do this.'; end if;
  select * into v_txn from public.bank_transactions where id = p_txn_id for update;
  if v_txn.id is null then raise exception 'That bank line is gone. Refresh and try again.'; end if;
  if v_txn.reconciled then raise exception 'That bank line is already booked.'; end if;
  if v_txn.amount <= 0 then raise exception 'A card payout is money coming in.'; end if;
  if coalesce(array_length(p_invoices, 1), 0) = 0 then raise exception 'Pick the card payments in this payout.'; end if;
  if coalesce(p_fees, 0) < 0 then raise exception 'Fees cannot be below 0.'; end if;

  select count(*), coalesce(sum(coalesce(nullif(i.amount_paid, 0), i.total)), 0) into v_count, v_gross
    from public.invoices i
   where i.id = any (p_invoices) and coalesce(i.currency, 'GBP') = coalesce(v_txn.currency, 'GBP');
  if v_count <> array_length(p_invoices, 1) then raise exception 'Every invoice must exist and be in %.', coalesce(v_txn.currency, 'GBP'); end if;
  if exists (select 1 from public.card_payout_items where invoice_id = any (p_invoices)) then
    raise exception 'One of those invoices is already in another payout.';
  end if;
  if abs(round(v_gross - coalesce(p_fees, 0) - coalesce(p_other, 0) - v_txn.amount, 2)) >= 0.01 then
    raise exception 'It does not add up: payments % minus fees % minus other % is not %.', round(v_gross, 2), round(coalesce(p_fees, 0), 2), round(coalesce(p_other, 0), 2), v_txn.amount;
  end if;

  insert into public.card_payouts (bank_txn_id, provider, currency, payout_date, gross, fees, other, received, note, created_by)
  values (v_txn.id, lower(coalesce(p_provider, 'adyen')), coalesce(v_txn.currency, 'GBP'), v_txn.booking_date,
          round(v_gross, 2), round(coalesce(p_fees, 0), 2), round(coalesce(p_other, 0), 2), v_txn.amount, p_note, auth.uid())
  returning id into v_id;

  insert into public.card_payout_items (payout_id, invoice_id, amount)
  select v_id, i.id, coalesce(nullif(i.amount_paid, 0), i.total) from public.invoices i where i.id = any (p_invoices);

  if coalesce(p_fees, 0) > 0 then
    select id into v_cat from public.expense_categories where code = 'card_fees';
    insert into public.bills (category_id, cost_context, status, description, currency, issue_date, subtotal, tax_amount, total,
                              vat_reclaimable, amount_paid, paid_at, payment_method, payment_reference, created_by)
    values (v_cat, 'ongoing', 'paid', format('%s card fees, payout %s', v_name, to_char(v_txn.booking_date, 'DD Mon YYYY')),
            coalesce(v_txn.currency, 'GBP'), v_txn.booking_date, round(p_fees, 2), 0, round(p_fees, 2),
            false, round(p_fees, 2), v_txn.booking_date, 'deducted', v_txn.dedup_key, auth.uid())
    returning id into v_bill;
    insert into public.bill_line_items (bill_id, name, description, qty, unit_price, tax_rate, category_id, line_total, sort)
    values (v_bill, format('%s card fees', v_name), format('Taken off %s card payments before payout', v_count), 1, round(p_fees, 2), 0, v_cat, round(p_fees, 2), 0);
    update public.card_payouts set fee_bill_id = v_bill where id = v_id;
  end if;

  update public.bank_transactions
     set reconciled = true, matched_type = 'card_payout', matched_id = v_id
   where id = v_txn.id;
  return v_id;
end $$;

-- Take a card payout back off: the bank line is open again and the fee bill goes.
create or replace function public.undo_card_payout(p_payout_id uuid) returns void
language plpgsql security definer set search_path = public
as $$
declare v_p public.card_payouts;
begin
  if not public.can_see_bank() then raise exception 'Only people allowed on the bank feed can do this.'; end if;
  select * into v_p from public.card_payouts where id = p_payout_id for update;
  if v_p.id is null then return; end if;
  update public.bank_transactions set reconciled = false, matched_type = null, matched_id = null
   where id = v_p.bank_txn_id and matched_type = 'card_payout';
  delete from public.card_payouts where id = v_p.id;
  if v_p.fee_bill_id is not null then delete from public.bills where id = v_p.fee_bill_id; end if;
end $$;

revoke all on function public.book_card_payout(uuid, uuid[], numeric, numeric, text, text) from public, anon;
revoke all on function public.undo_card_payout(uuid) from public, anon;
grant execute on function public.book_card_payout(uuid, uuid[], numeric, numeric, text, text) to authenticated;
grant execute on function public.undo_card_payout(uuid) to authenticated;

-- Check
select code, label from public.expense_categories where code = 'card_fees';
