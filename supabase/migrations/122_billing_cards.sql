-- 122_billing_cards.sql (ADDITIVE, safe to run twice)
--
-- Card on file for ServOS software billing (Peter, 3 Nov 2026).
--
-- A customer saves a card when they pay the quote deposit, or on a set up link
-- we send them. The monthly software invoice is then charged to that card on
-- its billing date, with two retries (3 and 7 days later) if it is declined.
--
-- Adyen holds the card. We keep only its token, brand, last 4 and expiry, plus
-- the consent the customer gave. Billing is per LOCATION: a card saved for a
-- location pays that location's invoices; a card with no location pays any of
-- the company's invoices that have no location card of their own.

-- 1. The saved cards.
create table if not exists public.billing_cards (
  id                       uuid primary key default gen_random_uuid(),
  company_id               uuid not null references public.companies(id) on delete cascade,
  location_id              uuid references public.locations(id) on delete set null,
  shopper_reference        text not null,
  stored_payment_method_id text not null,
  brand                    text,
  last4                    text,
  expiry_month             integer,
  expiry_year              integer,
  holder_name              text,
  -- quote = saved while paying a quote deposit; link = the set up link;
  -- invoice = saved while paying a monthly (recurring) invoice
  source                   text not null check (source in ('quote', 'link', 'invoice')),
  consent_text             text not null,
  consent_at               timestamptz not null default now(),
  active                   boolean not null default true,
  removed_at               timestamptz,
  removed_by               uuid references public.profiles(id) on delete set null,
  created_at               timestamptz not null default now()
);
create unique index if not exists billing_cards_token_once
  on public.billing_cards (shopper_reference, stored_payment_method_id);
-- One card in use per billing scope (a location, or the company as a whole).
create unique index if not exists billing_cards_one_active
  on public.billing_cards (company_id, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where active;

alter table public.billing_cards drop constraint if exists billing_cards_source_check;
alter table public.billing_cards add constraint billing_cards_source_check
  check (source in ('quote', 'link', 'invoice'));

comment on table public.billing_cards is
  'Cards saved on Adyen for ServOS software invoices. Token only; Adyen holds the card. Written only by edge functions.';

-- 2. The set up links we send ("please add a card for your monthly billing").
create table if not exists public.card_setup_requests (
  id            uuid primary key default gen_random_uuid(),
  public_token  text not null unique default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  company_id    uuid not null references public.companies(id) on delete cascade,
  location_id   uuid references public.locations(id) on delete set null,
  contact_id    uuid references public.contacts(id) on delete set null,
  currency      text not null default 'GBP' check (currency in ('GBP', 'USD')),
  -- open | done | cancelled
  status        text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  card_id       uuid references public.billing_cards(id) on delete set null,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  completed_at  timestamptz
);

-- 3. Autopay on the schedule, and what happened on each invoice.
alter table public.recurring_invoices
  add column if not exists autopay boolean not null default true;
comment on column public.recurring_invoices.autopay is
  'Charge the saved card on the billing date. Has no effect while no card is saved.';

alter table public.invoices
  add column if not exists autopay_status   text
    check (autopay_status in ('charging', 'authorised', 'refused', 'failed', 'no_card', 'off')),
  add column if not exists autopay_attempts integer not null default 0,
  add column if not exists autopay_next_at  date,
  add column if not exists autopay_card_id  uuid references public.billing_cards(id) on delete set null,
  add column if not exists autopay_psp      text,
  add column if not exists autopay_error    text;
comment on column public.invoices.autopay_status is
  'null = not tried yet. charging = a charge is in flight. authorised = Adyen took it (the webhook records the payment). refused = declined, retry on autopay_next_at. failed = three declines, pay by link only. no_card / off = never charged.';
create index if not exists invoices_autopay_due
  on public.invoices (autopay_next_at)
  where recurring_id is not null and status in ('sent', 'viewed');

-- 4. Who sees what. Staff read cards (brand, last 4, expiry only: there is no
--    card number anywhere). Owners and editors create set up links. Every card
--    write goes through the edge functions with the service role.
alter table public.billing_cards enable row level security;
drop policy if exists billing_cards_read on public.billing_cards;
create policy billing_cards_read on public.billing_cards
  for select using (public.current_user_role() in ('owner', 'editor', 'viewer'));
revoke insert, update, delete, truncate on public.billing_cards from anon, authenticated;

alter table public.card_setup_requests enable row level security;
drop policy if exists card_setup_requests_read on public.card_setup_requests;
create policy card_setup_requests_read on public.card_setup_requests
  for select using (public.current_user_role() in ('owner', 'editor', 'viewer'));
drop policy if exists card_setup_requests_write on public.card_setup_requests;
create policy card_setup_requests_write on public.card_setup_requests
  for insert with check (public.current_user_role() in ('owner', 'editor'));
drop policy if exists card_setup_requests_cancel on public.card_setup_requests;
create policy card_setup_requests_cancel on public.card_setup_requests
  for update using (public.current_user_role() in ('owner', 'editor'))
  with check (public.current_user_role() in ('owner', 'editor'));
revoke delete, truncate on public.card_setup_requests from anon, authenticated;
revoke all on public.card_setup_requests from anon;

-- 5. Free of charge sites (Peter, 3 Nov 2026): a location we do not bill is
--    never charged, and (Parts 2 and 3) never warned or locked. Only an owner
--    can switch it, and who and when is kept.
alter table public.locations
  add column if not exists billing_exempt        boolean not null default false,
  add column if not exists billing_exempt_reason text,
  add column if not exists billing_exempt_by     uuid references public.profiles(id) on delete set null,
  add column if not exists billing_exempt_at     timestamptz;
comment on column public.locations.billing_exempt is
  'Free of charge: never charged automatically, never warned or locked for billing. Owner only.';

create or replace function public.locations_guard_billing_exempt()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.billing_exempt is distinct from old.billing_exempt
     or new.billing_exempt_reason is distinct from old.billing_exempt_reason then
    -- auth.uid() is null for the service role (edge functions), which may set it.
    if auth.uid() is not null and public.current_user_role() <> 'owner' then
      raise exception 'Only an owner can change free of charge billing';
    end if;
    new.billing_exempt_by := auth.uid();
    new.billing_exempt_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists trg_locations_guard_billing_exempt on public.locations;
create trigger trg_locations_guard_billing_exempt
  before update of billing_exempt, billing_exempt_reason on public.locations
  for each row execute function public.locations_guard_billing_exempt();

-- ROLLBACK
--   drop trigger trg_locations_guard_billing_exempt on public.locations;
--   drop function public.locations_guard_billing_exempt();
--   alter table public.locations drop column billing_exempt, drop column billing_exempt_reason,
--     drop column billing_exempt_by, drop column billing_exempt_at;
--   alter table public.invoices drop column autopay_status, drop column autopay_attempts,
--     drop column autopay_next_at, drop column autopay_card_id, drop column autopay_psp, drop column autopay_error;
--   alter table public.recurring_invoices drop column autopay;
--   drop table public.card_setup_requests;
--   drop table public.billing_cards;
