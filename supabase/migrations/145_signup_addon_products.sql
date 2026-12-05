-- 145: website sign up add ons (Peter, 4 Dec 2026). OPTIONAL: Peter may add these products by hand instead.
-- Two monthly add ons, on top of the plan, found by the website sign up by signup_key:
--   delivery_apps  Delivery apps link (UrbanPiper): per site, GBP 51 / USD 90 a month
--   custom_app     Your own customer app: once for the business, GBP 39 / USD 59 a month
-- Until a product with the key exists, the sign up charges these same agreed prices (ADDON_FALLBACK in
-- _shared/signupOrder.js), so nothing breaks before this runs. Once it exists, the product's price wins.
-- Safe to run twice. Adds 2 products only if their key is free; changes nothing else.

insert into public.products (name, description, category, billing_type, default_price, default_price_usd, sold_separately, signup_key)
select v.name, v.descr, 'saas', 'monthly', v.gbp, v.usd, true, v.key
from (values
  ('ServOS Delivery apps link', 'Orders from Uber Eats, Deliveroo, Just Eat, DoorDash and Grubhub straight to the POS. Per site, per month.', 51::numeric, 90::numeric, 'delivery_apps'),
  ('ServOS Customer app', 'Your own branded customer app on iPhone and Android, with ordering and loyalty. Per month.', 39, 59, 'custom_app')
) as v(name, descr, gbp, usd, key)
where not exists (select 1 from public.products p where p.signup_key = v.key);

-- Check
select signup_key, name, category, billing_type, default_price as gbp, default_price_usd as usd, active
from public.products where signup_key in ('delivery_apps', 'custom_app') order by signup_key;
