-- 144_website_signups.sql (ADDITIVE, safe to run twice)
--
-- Website sign up, stage 3 (Peter, 3 Dec 2026). A customer signs up on the
-- ServOS website; the website-signup function creates the CRM records (company,
-- contact, sites, deal, quote, invoice), takes the first payment by card, and
-- after the payment sets up ServOS, monthly billing and the onboarding packs.
--
-- website_signups is the sign up's own record: what the customer chose, what
-- was created for each company, and how far the finish has got, so a finish
-- that stops half way can pick up where it left off. Only the functions write
-- it (service role); staff can read it.
--
-- products.image_url: the photo the website shows for a product (Peter: "how
-- do I set the hardware images"). Uploaded from the product editor into the
-- public product-images bucket.

create table if not exists public.website_signups (
  id            uuid primary key default gen_random_uuid(),
  token         text not null unique default replace(gen_random_uuid()::text, '-', ''),
  request_id    text unique,                  -- the website's own id: the same sign up sent twice is one sign up
  status        text not null default 'started'
                check (status in ('started', 'awaiting_payment', 'needs_contact', 'paid', 'finished', 'failed')),
  currency      text not null default 'GBP' check (currency in ('GBP', 'USD')),
  email         text,
  payload       jsonb not null default '{}'::jsonb,   -- what the website sent
  companies     jsonb not null default '[]'::jsonb,   -- one entry per company billed: ids, amounts, paid, steps done
  servos_org_id uuid,                                 -- the ServOS organisation, once made
  ip            text,
  error         text,
  finishing_at  timestamptz,                          -- a finish is running (claimed); stale after 5 minutes
  finished_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists website_signups_created_idx on public.website_signups (created_at desc);
create index if not exists website_signups_ip_idx on public.website_signups (ip, created_at desc);

alter table public.website_signups enable row level security;
do $$ begin
  create policy website_signups_read on public.website_signups for select to authenticated
    using (public.current_user_role() = any (array['editor', 'owner']));
exception when duplicate_object then null; end $$;

comment on table public.website_signups is 'Sign ups from the ServOS website. Written only by the website-signup function and the Adyen webhook.';

-- Product photos for the website
alter table public.products add column if not exists image_url text;
comment on column public.products.image_url is 'Photo shown on the website sign up. Upload it in the product editor.';

insert into storage.buckets (id, name, public) values ('product-images', 'product-images', true)
on conflict (id) do nothing;

do $$ begin create policy product_images_read on storage.objects for select using (bucket_id = 'product-images');
exception when duplicate_object then null; end $$;
do $$ begin create policy product_images_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.current_user_role() = any (array['editor', 'owner']));
exception when duplicate_object then null; end $$;
do $$ begin create policy product_images_update on storage.objects for update to authenticated
  using (bucket_id = 'product-images' and public.current_user_role() = any (array['editor', 'owner']));
exception when duplicate_object then null; end $$;
do $$ begin create policy product_images_delete on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and public.current_user_role() = any (array['editor', 'owner']));
exception when duplicate_object then null; end $$;

-- Check
select (select count(*) from public.website_signups) as signups,
       (select count(*) from information_schema.columns where table_name = 'products' and column_name = 'image_url') as image_col,
       (select count(*) from storage.buckets where id = 'product-images') as bucket;
