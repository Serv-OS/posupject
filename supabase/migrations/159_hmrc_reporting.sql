-- 159: Payroll, part 2 (Peter, 1 Jan 2027). Telling HMRC: the payday report, the
-- Employment Allowance claim, "nobody was paid", and National Insurance number checks.
--
-- The HMRC user ID and password are never kept: there is no column for them.
-- Only the hmrc-send and hmrc-check edge functions write a message. People who
-- run payroll can read them, and nobody else. Safe to run twice.

alter table public.payroll_employer add column if not exists hmrc_vendor_id text;     -- four numbers from HMRC's software team. Not a secret: it is in every message

-- HMRC knows each job by a number that never changes and is never used again.
create sequence if not exists public.payroll_no_seq;
alter table public.payroll_people add column if not exists payroll_no int not null default nextval('public.payroll_no_seq');
create unique index if not exists payroll_people_no on public.payroll_people (payroll_no);
revoke all on sequence public.payroll_no_seq from public, anon, authenticated;

create table if not exists public.hmrc_messages (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('fps','eps','nvr')),
  mode text not null check (mode in ('live','til','ets','other')),      -- live, test in live, test service, or sent with HMRC's own tool
  run_id uuid references public.payroll_runs(id) on delete set null,
  tax_year int not null, tax_month int,
  status text not null default 'sending' check (status in ('sending','waiting','accepted','rejected','failed','unsure')),
  what jsonb not null default '{}'::jsonb,                               -- the figures in it, so a later one can correct them
  body text, irmark text,                                                -- exactly what was sent, without the login
  correlation_id text, poll_url text, wait int not null default 10,
  sent_by uuid references public.profiles(id), sent_at timestamptz not null default now(), asked_at timestamptz, done_at timestamptz,
  receipt text, accepted_at text, errors jsonb not null default '[]'::jsonb, reply text, settled_by uuid references public.profiles(id)
);
create index if not exists hmrc_messages_run on public.hmrc_messages (run_id);
-- Two presses, or two people, can never send the same thing twice. Number checks are one for each person.
drop index if exists public.hmrc_messages_one_open;
create unique index hmrc_messages_one_open on public.hmrc_messages (kind, tax_year, coalesce(tax_month, 0), coalesce(what->>'about', '')) where mode = 'live' and status in ('sending','waiting','unsure');

alter table public.hmrc_messages enable row level security;
revoke all on public.hmrc_messages from anon, authenticated;
-- Not the message itself or HMRC's reply: they hold addresses and National Insurance numbers, and reading those is always logged.
grant select (id, kind, mode, run_id, tax_year, tax_month, status, what, irmark, wait, sent_by, sent_at, asked_at, done_at, receipt, accepted_at, errors, settled_by) on public.hmrc_messages to authenticated;
drop policy if exists hmrc_messages_read on public.hmrc_messages;
create policy hmrc_messages_read on public.hmrc_messages for select to authenticated using (can_see_pay());

-- A report is only ever for an approved month, and the month cannot move under it.
create or replace function public.hmrc_message_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.run_id is not null then
    perform 1 from payroll_runs where id = new.run_id and status = 'approved' for share;
    if not found then raise exception 'Approve the month first.'; end if;
  end if;
  return new;
end $$;
drop trigger if exists hmrc_message_guard on public.hmrc_messages;
create trigger hmrc_message_guard before insert on public.hmrc_messages for each row execute function public.hmrc_message_guard();

create or replace function public.hmrc_run_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.status = 'approved' and new.status = 'draft'
     and exists (select 1 from hmrc_messages where run_id = old.id and mode = 'live' and status in ('sending','waiting','unsure')) then
    raise exception 'HMRC is still checking this month. Wait for the answer, then open it.'; end if;
  if tg_op = 'DELETE' then
    if exists (select 1 from hmrc_messages where run_id = old.id and mode in ('live','other') and status in ('sending','waiting','unsure','accepted')) then
      raise exception 'HMRC has been told about this month, so it cannot be removed. Put the pay right and approve it again.'; end if;
    return old;
  end if;
  return new;
end $$;
drop trigger if exists hmrc_run_guard on public.payroll_runs;
create trigger hmrc_run_guard before update or delete on public.payroll_runs for each row execute function public.hmrc_run_guard();

-- The answer never came. Someone looked at the PAYE account and says what is there.
create or replace function public.hmrc_settle(p_id uuid, p_got boolean) returns void
language plpgsql security definer set search_path = public as $$
declare m hmrc_messages;
begin
  perform payroll_check();
  select * into m from hmrc_messages where id = p_id for update;
  if m.id is null or not (m.status = 'unsure' or (m.status = 'sending' and m.sent_at < now() - interval '3 minutes')) then
    raise exception 'This one has its answer already.'; end if;
  update hmrc_messages set status = case when p_got then 'accepted' else 'failed' end, done_at = now(), settled_by = auth.uid(),
    receipt = case when p_got then 'Checked by hand on the PAYE account' end where id = p_id;
  insert into payroll_log (actor_id, what) values (auth.uid(), 'Checked the PAYE account: HMRC ' || case when p_got then 'has' else 'does not have' end || ' the report sent on ' || to_char(m.sent_at,'FMDD FMMonth YYYY'));
end $$;

-- As in 155, but only an EARLIER open month stops this one. Putting January right means
-- opening February and then January, and with both open neither could be saved.
create or replace function public.payroll_run_start(p_tax_year int, p_tax_month int, p_start date, p_end date, p_payday date) returns uuid
language plpgsql security definer set search_path = public as $$
declare r uuid;
begin
  perform payroll_check();
  if p_end < p_start then raise exception 'The pay month ends before it starts.'; end if;
  if exists (select 1 from payroll_runs where status = 'draft' and company = 'UK' and (tax_year, tax_month) < (p_tax_year, p_tax_month)) then
    raise exception 'An earlier month is still open. Approve that one first.'; end if;
  if exists (select 1 from payroll_runs where status = 'approved' and company = 'UK' and (tax_year, tax_month) > (p_tax_year, p_tax_month)) then
    raise exception 'A later month is already approved, so this one cannot be started.'; end if;
  insert into payroll_runs (tax_year, tax_month, period_start, period_end, payday, created_by) values (p_tax_year, p_tax_month, p_start, p_end, p_payday, auth.uid())
    on conflict (company, tax_year, tax_month) do update set payday = case when payroll_runs.status = 'draft' then excluded.payday else payroll_runs.payday end
    returning id into r;
  return r;
end $$;

-- As in 155, but the payroll number cannot be changed from outside.
create or replace function public.payroll_person_save(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid := (p->>'user_id')::uuid; n payroll_people; was payroll_people;
begin
  perform payroll_check();
  select * into was from payroll_people where user_id = u;
  if was.user_id is null then insert into payroll_people (user_id) values (u) returning * into was; end if;
  n := jsonb_populate_record(was, p - 'updated_at' - 'updated_by' - 'payroll_no');
  n.updated_at := now(); n.updated_by := auth.uid();
  delete from payroll_people where user_id = u;
  insert into payroll_people select (n).*;
  update profiles set
    work_days = case when p ? 'work_days' then (select array_agg(x::int order by x::int) from jsonb_array_elements_text(p->'work_days') x) else work_days end,
    employed_from = case when p ? 'employed_from' then (p->>'employed_from')::date else employed_from end,
    leave_entitlement_days = case when p ? 'leave_entitlement_days' then (p->>'leave_entitlement_days')::numeric else leave_entitlement_days end
   where id = u;
  insert into payroll_log (actor_id, about_id, what) values (auth.uid(), u, 'Saved pay details' ||
    case when (was.annual_salary, was.hourly_rate, was.pay_type) is distinct from (n.annual_salary, n.hourly_rate, n.pay_type) then ', pay changed' else '' end ||
    case when (was.sort_code, was.account_number) is distinct from (n.sort_code, n.account_number) then ', bank details changed' else '' end);
end $$;

create or replace function public.payroll_employer_save(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare e payroll_employer;
begin
  perform payroll_check();
  select * into e from payroll_employer where company = 'UK';
  e := jsonb_populate_record(e, p - 'company' - 'updated_at' - 'updated_by');
  update payroll_employer set legal_name = e.legal_name, paye_reference = e.paye_reference, accounts_office_ref = e.accounts_office_ref, registered_on = e.registered_on,
    payday = e.payday, claims_by = e.claims_by, claim_allowance = e.claim_allowance, pension_provider = e.pension_provider, pension_ref = e.pension_ref,
    insurance_expires = e.insurance_expires, hmrc_vendor_id = e.hmrc_vendor_id, updated_at = now(), updated_by = auth.uid() where company = 'UK';
  insert into payroll_log (actor_id, what) values (auth.uid(), 'Saved the payroll set up');
end $$;

do $$ begin
  revoke all on function public.hmrc_message_guard() from public, anon, authenticated;
  revoke all on function public.hmrc_run_guard() from public, anon, authenticated;
  revoke all on function public.hmrc_settle(uuid, boolean) from public, anon;
  grant execute on function public.hmrc_settle(uuid, boolean) to authenticated, service_role;
  revoke all on function public.payroll_run_start(int,int,date,date,date) from public, anon;
  grant execute on function public.payroll_run_start(int,int,date,date,date) to authenticated, service_role;
  revoke all on function public.payroll_person_save(jsonb) from public, anon;
  grant execute on function public.payroll_person_save(jsonb) to authenticated, service_role;
  revoke all on function public.payroll_employer_save(jsonb) from public, anon;
  grant execute on function public.payroll_employer_save(jsonb) to authenticated, service_role;
end $$;

-- HMRC can take a while to answer. Ask every 2 minutes, only while something is waiting.
create extension if not exists pg_cron;
create extension if not exists pg_net;
do $$ begin perform cron.unschedule('hmrc-check'); exception when others then null; end $$;
select cron.schedule('hmrc-check', '*/2 * * * *', $$
  select net.http_post(
    url := 'https://yuevuqvldtmjwwzjrddo.supabase.co/functions/v1/hmrc-check',
    headers := '{"Content-Type": "application/json"}'::jsonb, body := '{}'::jsonb, timeout_milliseconds := 60000)
  where exists (select 1 from public.hmrc_messages where status in ('sending','waiting'));
$$);

notify pgrst, 'reload schema';
-- Check: four rows, all should say yes.
select 'HMRC messages table' as what, case when to_regclass('public.hmrc_messages') is not null then 'yes' else 'no' end as ready
union all select 'Only people who run payroll can read it', case when (select count(*) from pg_policies where tablename = 'hmrc_messages') = 1 then 'yes' else 'no' end
union all select 'Everyone on the payroll has a number', case when not exists (select 1 from public.payroll_people where payroll_no is null) then 'yes' else 'no' end
union all select 'The timer is on', case when exists (select 1 from cron.job where jobname = 'hmrc-check') then 'yes' else 'no' end;
