-- 149: order a quote's hardware from suppliers (Peter, 30 Dec 2026).
-- Safe to run twice. Adds one column and one new table; changes no data.

-- Which quote a purchase order was raised from (so a quote shows "ordered").
alter table public.inv_orders add column if not exists quote_id uuid;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'inv_orders_quote_fk') then
    alter table public.inv_orders add constraint inv_orders_quote_fk
      foreign key (quote_id) references public.quotes(id) on delete set null;
  end if;
end $$;
create index if not exists idx_inv_orders_quote on public.inv_orders(quote_id);

-- Supplier website logins, one per supplier per country. Kept apart from
-- inv_suppliers so only owners can read them (editors and viewers cannot).
create table if not exists public.inv_supplier_logins (
  id          uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.inv_suppliers(id) on delete cascade,
  region      text not null check (region in ('UK','US')),
  username    text,
  password    text,
  notes       text,
  updated_at  timestamptz not null default now(),
  unique (supplier_id, region)
);
alter table public.inv_supplier_logins enable row level security;
drop policy if exists inv_supplier_logins_owner on public.inv_supplier_logins;
create policy inv_supplier_logins_owner on public.inv_supplier_logins
  for all using (current_user_role() = 'owner') with check (current_user_role() = 'owner');

notify pgrst, 'reload schema';

-- Check: should say 1 then 1
select count(*) from information_schema.columns where table_schema='public' and table_name='inv_orders' and column_name='quote_id'
union all
select count(*) from pg_policies where tablename='inv_supplier_logins';
