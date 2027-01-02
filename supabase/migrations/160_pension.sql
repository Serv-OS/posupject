-- Payroll part 3: the workplace pension (Peter, 1 Jan 2027).
-- Who is in the pension is worked out from approved payslips and the notes here.
-- Nobody can be marked as opted out unless they joined, Nest took them, and the
-- first month is not over: only the person can choose to leave, and they do it
-- with Nest. Safe to run twice.

alter table public.payroll_people add column if not exists title text;
alter table public.payroll_people drop constraint if exists payroll_people_title_check;
alter table public.payroll_people add constraint payroll_people_title_check check (title in ('Mr','Mrs','Miss','Ms','Dr'));
alter table public.payroll_employer add column if not exists nest_source text;              -- the payment source, as Nest shows it
alter table public.payroll_employer add column if not exists pension_declared_on date;      -- The Pensions Regulator has been told

-- Kept for good: the law asks for 6 years, and 4 for someone who opted out.
create table if not exists public.pension_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  kind text not null check (kind in ('letter','delay','ask','nest_joined','opted_out','stopped','refund_paid')),
  on_date date not null, detail jsonb not null default '{}'::jsonb,       -- join: the day they went in. Letters keep their own words
  at timestamptz not null default clock_timestamp(), by_id uuid references public.profiles(id)
);
create index if not exists pension_events_user on public.pension_events (user_id, at);
create unique index if not exists pension_events_once on public.pension_events (user_id, kind, (detail->>'join')) where kind in ('nest_joined','opted_out','stopped','refund_paid');
-- The money file for one month, once it is with Nest, and the payment when the bank shows it.
create table if not exists public.pension_months (
  run_id uuid primary key references public.payroll_runs(id) on delete cascade,
  total numeric not null check (total >= 0), rows jsonb not null default '[]'::jsonb, sent_at timestamptz not null default now(), sent_by uuid references public.profiles(id),
  txn_id uuid references public.bank_transactions(id) on delete set null, paid_on date
);
do $$ declare t text; begin
  foreach t in array array['pension_events','pension_months'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t||'_read', t);
  end loop;
end $$;
create policy pension_events_read on public.pension_events for select to authenticated using (can_see_pay() or user_id = auth.uid());
create policy pension_months_read on public.pension_months for select to authenticated using (can_see_pay());

-- As in 159, with the pension lines added.
create or replace function public.payroll_employer_save(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare e payroll_employer;
begin
  perform payroll_check();
  select * into e from payroll_employer where company = 'UK';
  e := jsonb_populate_record(e, p - 'company' - 'updated_at' - 'updated_by');
  update payroll_employer set legal_name = e.legal_name, paye_reference = e.paye_reference, accounts_office_ref = e.accounts_office_ref, registered_on = e.registered_on,
    payday = e.payday, claims_by = e.claims_by, claim_allowance = e.claim_allowance, pension_provider = e.pension_provider, pension_ref = e.pension_ref,
    nest_source = e.nest_source, pension_declared_on = e.pension_declared_on,
    insurance_expires = e.insurance_expires, hmrc_vendor_id = e.hmrc_vendor_id, updated_at = now(), updated_by = auth.uid() where company = 'UK';
  insert into payroll_log (actor_id, what) values (auth.uid(), 'Saved the payroll set up');
end $$;

/* The last payday that put someone in, or null. */
create or replace function public.pension_last_join(p_user uuid) returns table (joined date, payday date) language sql stable security definer set search_path = public as $$
  select (s.detail->'pensionJoin'->>'date')::date, r.payday from payroll_slips s join payroll_runs r on r.id = s.run_id
   where s.user_id = p_user and r.status = 'approved' and s.detail->'pensionJoin'->>'date' is not null order by r.payday desc limit 1 $$;
create or replace function public.uk_today() returns date language sql stable as $$ select (now() at time zone 'Europe/London')::date $$;

-- The person asks for themself. Their own login is the proof that they sent it.
create or replace function public.pension_ask() returns void
language plpgsql security definer set search_path = public as $$
declare p payroll_people; j record; gone timestamptz;
begin
  select * into p from payroll_people where user_id = auth.uid() for update;
  if p.user_id is null or not p.active or p.leave_on < uk_today() then raise exception 'You are not on the payroll yet. Ask the person who runs it.'; end if;
  select * into j from pension_last_join(p.user_id);
  select max(at) into gone from pension_events where user_id = p.user_id and kind in ('opted_out','stopped') and detail->>'join' = j.joined::text;
  if j.joined is not null and gone is null then raise exception 'You are in the pension already.'; end if;
  if exists (select 1 from pension_events where user_id = p.user_id and kind = 'ask' and (gone is null or at > gone) and (j.payday is null or on_date > j.payday)) then raise exception 'You have asked already.'; end if;
  insert into pension_events (user_id, kind, on_date, detail, by_id) values (p.user_id, 'ask', uk_today(), jsonb_build_object('says', 'I am asking to join the workplace pension. I am sending this myself.'), auth.uid());
  perform tell_payroll('Someone asked to join the pension', 'Open Payroll, then Pension, to see it.');
end $$;

create or replace function public.pension_mark(p_kind text, p_user uuid, p_join date, p_on date, p_told text default null) returns void
language plpgsql security definer set search_path = public as $$
declare j record; nest date; ni text; ev uuid; ours numeric;
begin
  perform payroll_check();
  if p_kind not in ('nest_joined','opted_out','stopped','refund_paid') then raise exception 'That cannot be marked.'; end if;
  select ni_number into ni from payroll_people where user_id = p_user for update;
  select * into j from pension_last_join(p_user);
  if j.joined is null or j.joined is distinct from p_join then raise exception 'They are not in the pension from that day. Load the page again and look first.'; end if;
  if p_on is null or p_on > uk_today() then raise exception 'That date has not come yet.'; end if;
  select on_date into nest from pension_events where user_id = p_user and kind = 'nest_joined' and detail->>'join' = p_join::text;
  if p_kind in ('opted_out','stopped') and exists (select 1 from pension_events where user_id = p_user and kind in ('opted_out','stopped') and detail->>'join' = p_join::text) then
    raise exception 'They are marked as out of the pension already.'; end if;
  if p_kind = 'opted_out' then
    if nest is null then raise exception 'Nest does not have them yet, so they cannot have opted out. They do it with Nest, once they are in.'; end if;
    if p_on < nest then raise exception 'That is before Nest took them.'; end if;
    -- One month from the third working day, or six weeks when a form had to be done again.
    if p_on > nest + 49 then raise exception 'The first month is over, so this is stopping, not opting out. What they saved stays in their pension.'; end if;
  elsif p_kind = 'stopped' then
    if p_on < p_join then raise exception 'That is before they went in.'; end if;
    if coalesce(p_told,'') not in ('us','nest') then raise exception 'Say who they told.'; end if;
  elsif p_kind = 'refund_paid' and not exists (select 1 from pension_events where user_id = p_user and kind = 'opted_out' and detail->>'join' = p_join::text) then
    raise exception 'They have not opted out.';
  elsif p_kind = 'refund_paid' and exists (select 1 from payroll_slips s join payroll_runs r on r.id = s.run_id where s.user_id = p_user and r.status = 'approved' and s.detail->'pensionBack'->>'join' = p_join::text) then
    raise exception 'A payslip has paid them back already.';
  end if;
  insert into pension_events (user_id, kind, on_date, detail, by_id)
    values (p_user, p_kind, p_on, jsonb_strip_nulls(jsonb_build_object('join', p_join, 'told', case when p_kind = 'stopped' then p_told end, 'ni', case when p_kind = 'nest_joined' then coalesce(ni,'') <> '' end)), auth.uid())
    on conflict do nothing returning id into ev;
  -- Their own money goes out of the bank. Our share is not owed to Nest any more, so it comes off the books here.
  if p_kind = 'refund_paid' and ev is not null then
    select coalesce(sum(pension_employer + coalesce((detail->'pensionBack'->>'employer')::numeric,0)),0) into ours from payroll_slips s join payroll_runs r on r.id = s.run_id where s.user_id = p_user and r.status = 'approved' and r.payday >= j.payday;
    if ours > 0 and p_on >= ledger_start('UK') then perform ledger_write('UK', p_on, 'Pension paid back to someone who opted out', 'pension', ev, 'pension:' || ev, 'GBP', auth.uid(), jsonb_build_array(jsonb_build_object('a', ledger_sys('pension'), 'd', ours), jsonb_build_object('a', ledger_sys('employer_pension'), 'c', ours))); end if;
  end if;
  insert into payroll_log (actor_id, about_id, what) values (auth.uid(), p_user, 'Pension: ' || case p_kind when 'nest_joined' then 'Nest has them' when 'opted_out' then 'they opted out with Nest' when 'stopped' then 'they stopped paying in' else 'paid back by hand' end);
end $$;

-- Pressed by mistake. Refused once a payday has relied on it.
create or replace function public.pension_unmark(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e pension_events;
begin
  perform payroll_check();
  select * into e from pension_events where id = p_id for update;
  if e.id is null or e.kind not in ('nest_joined','opted_out','stopped','refund_paid') then raise exception 'That cannot be undone.'; end if;
  if e.kind = 'nest_joined' and exists (select 1 from pension_events where user_id = e.user_id and kind in ('opted_out','stopped') and detail->>'join' = e.detail->>'join') then raise exception 'They have left the pension since. Undo that first.'; end if;
  if e.kind in ('opted_out','stopped') and exists (select 1 from payroll_slips s join payroll_runs r on r.id = s.run_id where s.user_id = e.user_id and r.status = 'approved' and r.payday >= e.on_date and r.approved_at > e.at) then
    raise exception 'A payday has gone by since, so this cannot be undone. They can ask to join again.'; end if;
  delete from journals where source_type = 'pension' and source_id = p_id;
  delete from pension_events where id = p_id;
  insert into payroll_log (actor_id, about_id, what) values (auth.uid(), e.user_id, 'Pension: undid a mark');
end $$;

create or replace function public.pension_month_sent(p_run uuid, p_total numeric, p_yes boolean, p_rows jsonb default '[]') returns void
language plpgsql security definer set search_path = public as $$
declare r payroll_runs; most numeric; hits uuid[]; m pension_months;
begin
  perform payroll_check();
  select * into r from payroll_runs where id = p_run for update;
  if r.id is null or r.status <> 'approved' then raise exception 'Approve the month first.'; end if;
  if p_yes then
    select coalesce(sum(pension_employee + pension_employer + coalesce((detail->'pensionBack'->>'employee')::numeric,0) + coalesce((detail->'pensionBack'->>'employer')::numeric,0)),0) into most from payroll_slips where run_id = p_run;
    if p_total is null or p_total < 0 or p_total > most + 0.005 then raise exception 'That is not what this month came to. Load the page again and look first.'; end if;
    if jsonb_typeof(p_rows) <> 'array' or abs(coalesce((select sum(coalesce((x->>'employee')::numeric,0) + coalesce((x->>'employer')::numeric,0)) from jsonb_array_elements(p_rows) x),0) - p_total) > 0.005 then raise exception 'The names and the total do not match. Load the page again and look first.'; end if;
    insert into pension_months (run_id, total, rows, sent_by) values (p_run, round(p_total,2), p_rows, auth.uid()) on conflict (run_id) do nothing returning * into m;
    -- The money may have left the bank before this was pressed.
    if m.total > 0 then
      select array_agg(t.id) into hits from bank_transactions t where pension_fits(t, r.payday) and round(-t.amount,2) = m.total;
      if array_length(hits,1) = 1 then perform pension_take_line(p_run, hits[1], 'rule', null); end if;
    end if;
  else
    delete from pension_months where run_id = p_run and paid_on is null;
    if not found then raise exception 'The bank shows this was paid. Undo the match first.'; end if;
  end if;
  insert into payroll_log (actor_id, what) values (auth.uid(), 'Pension money for ' || to_char(r.payday,'FMMonth YYYY') || case when p_yes then ': sent to Nest' else ': not sent yet' end);
end $$;

-- Is this bank line a payment to Nest that no month has yet? Either it says Nest, or a person booked it to Pension.
create or replace function public.pension_fits(t bank_transactions, p_payday date) returns boolean
language sql stable security definer set search_path = public as $$
  select t.status = 'booked' and t.amount < 0 and coalesce(t.currency,'GBP') = 'GBP' and t.booking_date between p_payday and p_payday + 90
    and not exists (select 1 from pension_months where txn_id = t.id)
    and exists (select 1 from ledger_accounts where bank_account_id = t.account_id and owner = 'servos')
    and case when coalesce(t.reconciled,false) then t.matched_type = 'account' and t.ledger_account_id = ledger_sys('pension')
             else not coalesce(t.auto_off,false) and concat_ws(' ', t.payee, t.description) ~* '\mnest\M' end $$;

-- Nest has the file, so the month under it stays as it is.
create or replace function public.pension_run_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'approved' and new.status = 'draft' and exists (select 1 from pension_months where run_id = old.id) then
    raise exception 'Nest has the pension money file for this month. On the Pension page, press Not sent after all, then open it. If Nest has taken the money, put it right in the next month.'; end if;
  return new;
end $$;
drop trigger if exists pension_run_guard on public.payroll_runs;
create trigger pension_run_guard before update on public.payroll_runs for each row execute function public.pension_run_guard();

-- ── The payment to Nest ──────────────────────────────────────────────────────
create or replace function public.pension_take_line(p_run uuid, p_txn uuid, p_by text, p_who uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t record;
begin
  select * into t from bank_transactions where id = p_txn for update;
  update pension_months set txn_id = p_txn, paid_on = t.booking_date where run_id = p_run;     -- first, so the trigger below finds nothing left to do
  if t.reconciled then return; end if;                                                          -- a person booked it to Pension already
  update bank_transactions set reconciled = true, matched_type = 'account', matched_id = null, ledger_account_id = ledger_sys('pension'),
    booked_by = p_by, booked_by_id = p_who, booked_at = now(), booked_why = case when p_by = 'person' then null else 'Pension money, the same amount as the file sent to Nest' end where id = p_txn;
end $$;

create or replace function public.pension_match_line(p_run uuid, p_txn uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m pension_months; t record;
begin
  perform payroll_check();
  if not can_see_bank() then raise exception 'Only people allowed on the bank feed can do this.'; end if;
  select * into m from pension_months where run_id = p_run for update;
  if m.run_id is null then raise exception 'Say the file is with Nest first.'; end if;
  if m.paid_on is not null then raise exception 'This month is already matched.'; end if;
  select * into t from bank_transactions where id = p_txn for update;
  if t.id is null or t.reconciled then raise exception 'That bank line is already booked.'; end if;
  if round(-t.amount,2) <> m.total or coalesce(t.currency,'GBP') <> 'GBP' then raise exception 'That payment is not the same amount.'; end if;
  perform pension_take_line(p_run, p_txn, 'person', auth.uid());
end $$;

-- A direct debit that says Nest, or a line booked to Pension by hand, for exactly one month's money, matches itself.
-- It must never get in the way of a bank line being saved.
create or replace function public.pension_line_in() returns trigger
language plpgsql security definer set search_path = public as $$
declare runs uuid[];
begin
  if new.status = 'booked' and new.amount < 0 and exists (select 1 from pension_months where paid_on is null and total = round(-new.amount,2)) then
    select array_agg(m.run_id order by r.payday desc) into runs from pension_months m join payroll_runs r on r.id = m.run_id where m.paid_on is null and m.total = round(-new.amount,2) and pension_fits(new, r.payday);
    -- Two months can come to the same. A line a person booked to Pension goes to the newest of them it could pay; anything else waits for a person.
    if array_length(runs,1) = 1 or (array_length(runs,1) > 1 and new.reconciled) then perform pension_take_line(runs[1], new.id, 'rule', null); end if;
  end if;
  return null;
exception when others then return null;
end $$;
drop trigger if exists zz_pension_line_in on public.bank_transactions;
create trigger zz_pension_line_in after insert or update of status, booking_date, amount, reconciled, ledger_account_id on public.bank_transactions for each row execute function public.pension_line_in();

-- Undone on the bank page: the month is waiting for its payment again.
create or replace function public.pension_line_out() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then update pension_months set txn_id = null, paid_on = null where txn_id = old.id; return old; end if;
  if old.reconciled and not new.reconciled then update pension_months set txn_id = null, paid_on = null where txn_id = old.id; end if;
  return new;
end $$;
drop trigger if exists zz_pension_line_out on public.bank_transactions;
create trigger zz_pension_line_out before delete or update of reconciled on public.bank_transactions for each row execute function public.pension_line_out();

-- ── Who can call what ────────────────────────────────────────────────────────
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('pension_last_join','uk_today','pension_ask','pension_mark','pension_unmark','pension_month_sent','pension_run_guard','pension_fits','pension_take_line','pension_match_line','pension_line_in','pension_line_out','payroll_employer_save') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('pension_ask','pension_mark','pension_unmark','pension_month_sent','pension_match_line','payroll_employer_save') then execute format('grant execute on function %s to authenticated', f.sig); end if;
    if f.proname in ('pension_last_join','payroll_employer_save') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
-- Check: four rows, all should say yes.
select 'Pension notes and months' as what, case when to_regclass('public.pension_events') is not null and to_regclass('public.pension_months') is not null then 'yes' else 'no' end as ready
union all select 'People see only their own', case when exists (select 1 from pg_policies where tablename = 'pension_events' and qual like '%auth.uid()%') then 'yes' else 'no' end
union all select 'Nest details in Set up', case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payroll_employer' and column_name = 'nest_source') then 'yes' else 'no' end
union all select 'The payment to Nest matches itself', case when exists (select 1 from pg_trigger where tgname = 'zz_pension_line_in') then 'yes' else 'no' end;
