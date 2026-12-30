-- 148: send purchase orders to suppliers, UK and US (Peter, 30 Dec 2026).
-- Safe to run twice. Adds empty columns only; changes no data.

-- Supplier: how each of our companies (UK, US) orders from them.
-- email / contact_name stay the UK contact; the _us twins are the US one.
alter table public.inv_suppliers add column if not exists email_us text;
alter table public.inv_suppliers add column if not exists contact_name_us text;
alter table public.inv_suppliers add column if not exists order_method text not null default 'email';   -- 'email' | 'online'
alter table public.inv_suppliers add column if not exists order_url text;
alter table public.inv_suppliers add column if not exists order_url_us text;
alter table public.inv_suppliers add column if not exists credit_uk boolean not null default false;    -- true = we hold a credit account
alter table public.inv_suppliers add column if not exists credit_us boolean not null default false;
alter table public.inv_suppliers add column if not exists account_no_uk text;
alter table public.inv_suppliers add column if not exists account_no_us text;
alter table public.inv_suppliers add column if not exists terms_days_uk integer;
alter table public.inv_suppliers add column if not exists terms_days_us integer;

-- Purchase order: which company buys, in what currency, where it goes, and
-- what happened when it was sent.
alter table public.inv_orders add column if not exists region text not null default 'UK';   -- 'UK' | 'US'
alter table public.inv_orders add column if not exists currency text;                       -- null = the supplier's (old POs)
alter table public.inv_orders add column if not exists deliver_to text;
alter table public.inv_orders add column if not exists on_account boolean;                  -- copied from the supplier when sent
alter table public.inv_orders add column if not exists sent_at timestamptz;
alter table public.inv_orders add column if not exists sent_to text;
alter table public.inv_orders add column if not exists sent_by text;
alter table public.inv_orders add column if not exists paid_at timestamptz;                 -- pay up front suppliers only

notify pgrst, 'reload schema';

-- Check: should say 11 then 8
select count(*) from information_schema.columns where table_schema='public' and table_name='inv_suppliers'
  and column_name in ('email_us','contact_name_us','order_method','order_url','order_url_us','credit_uk','credit_us','account_no_uk','account_no_us','terms_days_uk','terms_days_us')
union all
select count(*) from information_schema.columns where table_schema='public' and table_name='inv_orders'
  and column_name in ('region','currency','deliver_to','on_account','sent_at','sent_to','sent_by','paid_at');
