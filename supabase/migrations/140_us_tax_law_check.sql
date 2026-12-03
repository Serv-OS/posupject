-- 140_us_tax_law_check.sql (ADDITIVE, safe to run twice)
--
-- Monthly US sales tax law check (Peter, 3 Dec 2026). Every day the
-- us-tax-law-check function rechecks the 2 states checked longest ago, so
-- every state is rechecked about once a month. It reads the state's public
-- tax pages and news, compares them with our table and, when something has
-- changed or is coming, saves a finding here and puts a note in the owner's
-- bell. Nothing changes in the tax table until the owner presses Apply on
-- Settings > US sales tax. CRM only; the POS does not read any of this.

alter table public.us_tax_states add column if not exists law_checked_at timestamptz;

create table if not exists public.us_tax_law_checks (
  id           uuid primary key default gen_random_uuid(),
  state        text not null references public.us_tax_states(state) on delete cascade,
  run_at       timestamptz not null default now(),
  outcome      text not null check (outcome in ('no_change', 'review', 'error')),
  summary      text,
  findings     jsonb not null default '[]'::jsonb,   -- [{ what, effective_from, enacted, source_url, proposed_rule }]
  nexus        jsonb,                               -- { sales_usd, transactions, note } when the threshold changed
  sources      jsonb not null default '[]'::jsonb,  -- pages it read
  model        text,
  cost_note    text,
  reviewed_at  timestamptz,
  reviewed_by  uuid,
  decision     text check (decision is null or decision in ('applied', 'dismissed'))
);
create index if not exists us_tax_law_checks_state on public.us_tax_law_checks (state, run_at desc);
create index if not exists us_tax_law_checks_open on public.us_tax_law_checks (outcome) where reviewed_at is null;

alter table public.us_tax_law_checks enable row level security;
drop policy if exists us_tax_law_checks_read   on public.us_tax_law_checks;
drop policy if exists us_tax_law_checks_review on public.us_tax_law_checks;
create policy us_tax_law_checks_read on public.us_tax_law_checks for select to authenticated using (true);
-- The owner marks findings applied or dismissed. Rows are written by the function (service role).
create policy us_tax_law_checks_review on public.us_tax_law_checks for update to authenticated
  using (public.current_user_role() = 'owner') with check (public.current_user_role() = 'owner');

-- Daily at 15:00 UTC (7am California). The function itself never checks a
-- state more than once in 25 days, so extra calls cost nothing.
create extension if not exists pg_cron;
create extension if not exists pg_net;
do $$ begin perform cron.unschedule('us-tax-law-check'); exception when others then null; end $$;
select cron.schedule('us-tax-law-check', '0 15 * * *', $$
  select net.http_post(
    url := 'https://yuevuqvldtmjwwzjrddo.supabase.co/functions/v1/us-tax-law-check',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 300000
  );
$$);

-- Check
select jobname, schedule from cron.job where jobname = 'us-tax-law-check';
