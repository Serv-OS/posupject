-- 146: a US default supplier on each product (Peter, 16 Dec 2026).
-- products.supplier_id stays the UK supplier; supplier_id_us is the US one.
-- Safe to run twice. Adds one empty column; changes no data.

alter table public.products add column if not exists supplier_id_us uuid;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'products_supplier_us_fk') then
    alter table public.products add constraint products_supplier_us_fk
      foreign key (supplier_id_us) references public.inv_suppliers(id) on delete set null;
  end if;
end $$;

notify pgrst, 'reload schema';

-- Check: should say supplier_id_us | uuid
select column_name, data_type from information_schema.columns
where table_schema = 'public' and table_name = 'products' and column_name = 'supplier_id_us';
