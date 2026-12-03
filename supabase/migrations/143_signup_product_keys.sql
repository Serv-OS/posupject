-- 143: website signup -> CRM products (Peter, 3 Dec 2026: "build products in our CRM that we map these buttons to
-- so that the system creates and emails invoices after payment").
-- Each signup button carries a fixed signup_key; the signup function finds the product by key, never by name or
-- price, so renaming a product or changing its price never breaks the signup.
-- Safe to run twice. Adds 3 set up products; changes no price and no existing name.

alter table public.products add column if not exists signup_key text;
create unique index if not exists products_signup_key_uq on public.products (signup_key) where signup_key is not null;
comment on column public.products.signup_key is 'Fixed key the website signup uses to find this product (plan_grow, hw_kds, setup_full ...). Never reuse a key.';

-- Existing products
update public.products p set signup_key = k.key
from (values
  ('4a65ac62-bf92-4e69-82eb-c2f72de46e12'::uuid, 'plan_start'),
  ('a17205a5-c2cb-40a2-9dff-2779facaca7f'::uuid, 'plan_grow'),
  ('b918602d-336e-41ba-8824-941227e93ded'::uuid, 'plan_scale'),
  ('5e75ebb0-6160-400c-91e1-6c9ab73e47b5'::uuid, 'payments'),
  ('387eef17-408d-403d-b448-c2ae7feff606'::uuid, 'hw_pos'),
  ('f49b2055-71c1-4e45-a555-10b3f61a33e1'::uuid, 'hw_pos_cfd'),
  ('85ee69eb-661c-4d2d-91c4-b2e02d197f60'::uuid, 'hw_mpos'),
  ('c86e7af0-0f48-4a4e-abd3-2913e6dd38d9'::uuid, 'hw_kds'),
  ('74ebc0ec-96b2-4ac7-9d0d-098bb62674a6'::uuid, 'hw_kds_arm'),
  ('0cbeca6d-3e8e-4a88-9332-4b4ee5387be5'::uuid, 'hw_kiosk'),
  ('19fe9bff-c397-4b74-851e-158f8c37ab09'::uuid, 'hw_reader'),
  ('dbe2ece8-3225-4022-b69c-09b02511db7a'::uuid, 'hw_reader_dock'),
  ('b33e4390-d331-444a-889f-29b60eeac629'::uuid, 'hw_printer'),
  ('210b3a6a-abff-4d9a-abfa-bf56a3a02b35'::uuid, 'hw_drawer'),
  ('d3d261bc-fb8f-40a1-bf90-32951745bcdc'::uuid, 'hw_scanner'),
  ('bfc4047d-428d-452f-9643-e896ffa0b60f'::uuid, 'hw_tv_stick'),
  ('dfb5ec50-9fcd-4e4a-a734-f981f71409a0'::uuid, 'hw_router'),
  ('fc7dc665-a70d-485a-8c3b-6b4faaf950f4'::uuid, 'hw_wifi'),
  ('8dddb88d-15b7-4648-a431-14996a086eb4'::uuid, 'hw_4g_backup')
) as k(id, key)
where p.id = k.id and p.signup_key is null;

-- New: the 3 set up levels (one off). Self service and Guided are free but still go on the invoice so the
-- customer sees what they chose.
insert into public.products (name, description, category, billing_type, default_price, default_price_usd, sold_separately, signup_key)
select v.name, v.descr, 'services', 'one_off', v.gbp, v.usd, true, v.key
from (values
  ('ServOS Set up - Self service', 'You set it up with the guide in Back Office. Support by chat, email and phone.', 0::numeric, 0::numeric, 'setup_self'),
  ('ServOS Set up - Guided', 'You send us your information, we program your menu, devices, tables and staff.', 0, 0, 'setup_guided'),
  ('ServOS Set up - Full service', 'We install on site, train your team and support you until you are up and running.', 2500, 3500, 'setup_full')
) as v(name, descr, gbp, usd, key)
where not exists (select 1 from public.products p where p.signup_key = v.key);

-- Check: every key the signup uses, with its prices (a blank price = not on sale in that country yet)
select signup_key, name, category, billing_type, default_price as gbp, default_price_usd as usd
from public.products where signup_key is not null order by signup_key;
