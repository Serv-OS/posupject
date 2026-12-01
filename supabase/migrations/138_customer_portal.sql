-- 138_customer_portal.sql (ADDITIVE, safe to run twice)
--
-- Customer billing portal at /account (Peter, 1 Dec 2026: "a way for
-- customers to change this themselves, like a portal they can login to").
--
-- A venue owner types their email, gets a one time code by email, and sees
-- their company's invoices and saved cards. No passwords. Only emails that
-- match a CRM contact linked to a company get a code.
--
-- Both tables are written and read ONLY by the customer-portal edge function
-- with the service role. Codes and session tokens are stored as SHA-256
-- hashes, never in plain text.

-- 1. One time codes. Every request is kept (sent or not) so the rate limit
--    counts the same whether or not the email is known.
create table if not exists public.portal_login_codes (
  id          uuid primary key default gen_random_uuid(),
  email       text not null,
  code_hash   text,                     -- null when the email matched no contact (nothing sent)
  ip          text,
  attempts    integer not null default 0,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists portal_login_codes_email on public.portal_login_codes (email, created_at desc);
create index if not exists portal_login_codes_ip on public.portal_login_codes (ip, created_at desc);

-- 2. Signed in browsers. The browser keeps the token; we keep its hash.
create table if not exists public.portal_sessions (
  id            uuid primary key default gen_random_uuid(),
  token_hash    text not null unique,
  email         text not null,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  last_seen_at  timestamptz,
  revoked_at    timestamptz
);
create index if not exists portal_sessions_email on public.portal_sessions (email);

-- 3. Nobody but the service role.
alter table public.portal_login_codes enable row level security;
alter table public.portal_sessions enable row level security;
revoke all on public.portal_login_codes from anon, authenticated;
revoke all on public.portal_sessions from anon, authenticated;

comment on table public.portal_login_codes is 'Customer portal one time codes (hashed). Service role only.';
comment on table public.portal_sessions is 'Customer portal sessions (token hashed). Service role only.';

-- ROLLBACK
--   drop table public.portal_sessions;
--   drop table public.portal_login_codes;
