-- 142_invoice_card_fee.sql (ADDITIVE, safe to run twice)
--
-- Card fees from the invoice (Peter, 3 Dec 2026: "I cant find how I can
-- adjust for fees on the bank feed or on an invoice"). ServOS card money is
-- swept by Adyen into the POSUP Monzo, which is on the POSUP CRM's bank feed,
-- not this one. So the fee can't be found from a bank line here. Instead, on
-- a paid invoice: type what actually reached the bank, and the gap is booked
-- as a paid bill in Card processing fees, exactly like a bank feed payout,
-- only with no bank line.

alter table public.card_payouts alter column bank_txn_id drop not null;
alter table public.card_payouts add column if not exists landed_in text;  -- 'posup' when it went to the POSUP bank

-- Anyone who can edit invoices can see an invoice's fee.
drop policy if exists card_payouts_read on public.card_payouts;
drop policy if exists card_payout_items_read on public.card_payout_items;
create policy card_payouts_read on public.card_payouts for select to authenticated
  using (public.can_see_bank() or public.current_user_role() in ('owner', 'editor'));
create policy card_payout_items_read on public.card_payout_items for select to authenticated
  using (public.can_see_bank() or public.current_user_role() in ('owner', 'editor'));

create or replace function public.book_invoice_card_fee(
  p_invoices  uuid[],
  p_received  numeric,
  p_date      date,
  p_provider  text default 'adyen',
  p_note      text default null,
  p_landed_in text default null
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_gross numeric; v_count int; v_ccy text; v_fee numeric; v_id uuid; v_bill uuid; v_cat uuid;
  v_name text := case lower(coalesce(p_provider, 'adyen')) when 'stripe' then 'Stripe' when 'paypal' then 'PayPal' else 'Adyen' end;
begin
  if coalesce(public.current_user_role(), '') not in ('owner', 'editor') then raise exception 'Only owners and editors can book fees.'; end if;
  if coalesce(array_length(p_invoices, 1), 0) = 0 then raise exception 'Pick the invoice.'; end if;
  if coalesce(p_received, 0) <= 0 then raise exception 'Type the amount that reached the bank.'; end if;
  select count(*), coalesce(sum(coalesce(nullif(i.amount_paid, 0), i.total)), 0), min(coalesce(i.currency, 'GBP'))
    into v_count, v_gross, v_ccy from public.invoices i where i.id = any (p_invoices) and coalesce(i.amount_paid, 0) > 0;
  if v_count <> array_length(p_invoices, 1) then raise exception 'The invoice must be paid first.'; end if;
  if exists (select 1 from public.card_payout_items where invoice_id = any (p_invoices)) then
    raise exception 'Fees are already booked for that invoice. Undo them first.';
  end if;
  v_fee := round(v_gross - p_received, 2);
  if v_fee < 0 then raise exception 'More reached the bank than was paid. Check the amount.'; end if;

  insert into public.card_payouts (bank_txn_id, provider, currency, payout_date, gross, fees, other, received, note, landed_in, created_by)
  values (null, lower(coalesce(p_provider, 'adyen')), v_ccy, coalesce(p_date, current_date), round(v_gross, 2), v_fee, 0, round(p_received, 2), p_note, p_landed_in, auth.uid())
  returning id into v_id;
  insert into public.card_payout_items (payout_id, invoice_id, amount)
  select v_id, i.id, coalesce(nullif(i.amount_paid, 0), i.total) from public.invoices i where i.id = any (p_invoices);

  if v_fee > 0 then
    select id into v_cat from public.expense_categories where code = 'card_fees';
    insert into public.bills (category_id, cost_context, status, description, currency, issue_date, subtotal, tax_amount, total,
                              vat_reclaimable, amount_paid, paid_at, payment_method, created_by)
    values (v_cat, 'ongoing', 'paid', format('%s fees, %s', v_name, (select string_agg('INV-' || invoice_number, ', ') from public.invoices where id = any (p_invoices))),
            v_ccy, coalesce(p_date, current_date), v_fee, 0, v_fee, false, v_fee, coalesce(p_date, current_date), 'deducted', auth.uid())
    returning id into v_bill;
    insert into public.bill_line_items (bill_id, name, description, qty, unit_price, tax_rate, category_id, line_total, sort)
    values (v_bill, format('%s fees', v_name), 'Taken off the payment before it reached the bank', 1, v_fee, 0, v_cat, v_fee, 0);
    update public.card_payouts set fee_bill_id = v_bill where id = v_id;
  end if;
  return v_id;
end $$;

-- Undo: owners and editors too (the bank line part only applies to bank feed payouts).
create or replace function public.undo_card_payout(p_payout_id uuid) returns void
language plpgsql security definer set search_path = public
as $$
declare v_p public.card_payouts;
begin
  select * into v_p from public.card_payouts where id = p_payout_id for update;
  if v_p.id is null then return; end if;
  if v_p.bank_txn_id is not null and not public.can_see_bank() then raise exception 'Only people allowed on the bank feed can do this.'; end if;
  if v_p.bank_txn_id is null and coalesce(public.current_user_role(), '') not in ('owner', 'editor') then raise exception 'Only owners and editors can do this.'; end if;
  if v_p.bank_txn_id is not null then
    update public.bank_transactions set reconciled = false, matched_type = null, matched_id = null
     where id = v_p.bank_txn_id and matched_type = 'card_payout';
  end if;
  delete from public.card_payouts where id = v_p.id;
  if v_p.fee_bill_id is not null then delete from public.bills where id = v_p.fee_bill_id; end if;
end $$;

revoke all on function public.book_invoice_card_fee(uuid[], numeric, date, text, text, text) from public, anon;
grant execute on function public.book_invoice_card_fee(uuid[], numeric, date, text, text, text) to authenticated;

-- Check
select count(*) as fee_functions from pg_proc where proname in ('book_invoice_card_fee', 'undo_card_payout');
