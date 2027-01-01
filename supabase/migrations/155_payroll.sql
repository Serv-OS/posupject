-- 155: Payroll, part 1 (Peter, 1 Jan 2027). UK pay for ServOS's own staff:
-- private pay details, a monthly pay run, payslips, holiday and sick days, and
-- the books. It works pay out and keeps the record. It never moves money, and
-- nothing is sent to HMRC yet.
--
-- Who sees pay: the owner, and editors the owner switches on. Everyone else
-- sees only their own payslips, once approved. Pay details can only be read
-- through the functions below, and each of those writes down who looked.
-- Safe to run twice.

-- ── Who may see pay ──────────────────────────────────────────────────────────
alter table public.profiles add column if not exists pay_access boolean not null default false;
alter table public.profiles add column if not exists work_days int[] not null default '{1,2,3,4,5}';   -- Monday 1 to Sunday 7
alter table public.profiles add column if not exists employed_from date;                                  -- holiday in the first year counts from here

create or replace function public.can_see_pay() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles p where p.id = auth.uid() and (p.role = 'owner' or (p.role = 'editor' and p.pay_access)));
$$;
revoke all on function public.can_see_pay() from public, anon;
grant execute on function public.can_see_pay() to authenticated;

create or replace function public.guard_pay_access() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.pay_access is distinct from old.pay_access and auth.uid() is not null
     and coalesce((select role from profiles where id = auth.uid()), '') <> 'owner' then
    raise exception 'Only the owner can change who sees pay';
  end if;
  -- These decide how much holiday someone gets, so nobody sets their own.
  if (new.work_days, new.employed_from, new.leave_entitlement_days) is distinct from (old.work_days, old.employed_from, old.leave_entitlement_days)
     and auth.uid() is not null and not can_see_pay() then
    raise exception 'Only people who run payroll can change holiday and working days';
  end if;
  return new;
end $$;
drop trigger if exists guard_pay_access on public.profiles;
create trigger guard_pay_access before update on public.profiles for each row execute function public.guard_pay_access();

-- ── Tables ───────────────────────────────────────────────────────────────────
create table if not exists public.payroll_employer (
  company text primary key references public.ledger_companies(code),
  legal_name text, paye_reference text, accounts_office_ref text, registered_on date,
  payday int not null default 26 check (payday between 1 and 31),
  claims_by int not null default 23 check (claims_by between 1 and 31),
  claim_allowance boolean not null default true,
  pension_provider text, pension_ref text, insurance_expires date,
  updated_at timestamptz not null default now(), updated_by uuid references public.profiles(id)
);
insert into public.payroll_employer (company, legal_name) values ('UK', 'SERVOS APP LIMITED') on conflict do nothing;

create table if not exists public.payroll_people (
  user_id uuid primary key references public.profiles(id) on delete restrict,
  active boolean not null default true,
  legal_name text, dob date, address text, postcode text, gender text check (gender in ('M','F')),
  ni_number text, ni_letter text not null default 'A', tax_code text not null default '1257L',
  starter text check (starter in ('p45','A','B','C')), p45_pay numeric not null default 0, p45_tax numeric not null default 0, p45_year int,
  pay_from date, leave_on date,
  pay_type text not null default 'salary' check (pay_type in ('salary','hourly')),
  annual_salary numeric check (annual_salary >= 0), hourly_rate numeric check (hourly_rate >= 0), weekly_hours numeric not null default 40 check (weekly_hours > 0),
  hours_vary boolean not null default false,        -- holiday is then paid on the average of the last 52 weeks worked
  student_loan text check (student_loan in ('1','2','4','5')), postgrad_loan boolean not null default false,
  director boolean not null default false, director_from date,
  pension text not null default 'check' check (pension in ('check','in','out','not_needed')),
  full_sick_days int not null default 0 check (full_sick_days >= 0),
  bank_name text, sort_code text, account_number text,
  updated_at timestamptz not null default now(), updated_by uuid references public.profiles(id)
);

create table if not exists public.payroll_runs (
  id uuid primary key default gen_random_uuid(),
  company text not null default 'UK' references public.ledger_companies(code),
  tax_year int not null, tax_month int not null check (tax_month between 1 and 12),
  period_start date not null, period_end date not null, payday date not null,
  status text not null default 'draft' check (status in ('draft','approved')),
  allowance numeric not null default 0 check (allowance >= 0),
  approved_by uuid references public.profiles(id), approved_at timestamptz,
  created_by uuid references public.profiles(id), created_at timestamptz not null default now(),
  unique (company, tax_year, tax_month)
);

create table if not exists public.payroll_slips (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.payroll_runs(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete restrict,
  gross numeric not null default 0, tax numeric not null default 0, employee_ni numeric not null default 0, employer_ni numeric not null default 0,
  loans numeric not null default 0, pension_employee numeric not null default 0, pension_employer numeric not null default 0,
  after_tax numeric not null default 0, net numeric not null default 0, expenses numeric not null default 0, to_pay numeric not null default 0,
  detail jsonb not null default '{}'::jsonb,        -- the payslip as printed
  extras jsonb not null default '[]'::jsonb,        -- typed in by hand: bonus, loan
  items jsonb not null default '[]'::jsonb,         -- [{kind, ref}]: the hours, days and claims it pays for
  paid_at date, bank_txn_id uuid references public.bank_transactions(id) on delete set null,
  unique (run_id, user_id)
);
create index if not exists payroll_slips_user on public.payroll_slips (user_id);

-- Each shift, day off and claim can be paid for once, ever.
create table if not exists public.payroll_items (
  kind text not null check (kind in ('hours','leave','expense')), ref text not null,
  slip_id uuid not null references public.payroll_slips(id) on delete cascade,
  primary key (kind, ref)
);
create index if not exists payroll_items_slip on public.payroll_items (slip_id);

create table if not exists public.payroll_log (
  id bigserial primary key, at timestamptz not null default now(),
  actor_id uuid, about_id uuid, what text not null
);

do $$ declare t text; begin
  foreach t in array array['payroll_employer','payroll_people','payroll_runs','payroll_slips','payroll_items','payroll_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('drop policy if exists %I on public.%I', t||'_read', t);
  end loop;
end $$;
-- payroll_people has no read policy on purpose: only the functions read it.
grant select on public.payroll_employer, public.payroll_runs, public.payroll_slips, public.payroll_items, public.payroll_log to authenticated;
create policy payroll_employer_read on public.payroll_employer for select to authenticated using (can_see_pay());
create policy payroll_items_read on public.payroll_items for select to authenticated using (can_see_pay());
create policy payroll_log_read on public.payroll_log for select to authenticated using (current_user_role() = 'owner');
create policy payroll_runs_read on public.payroll_runs for select to authenticated using (can_see_pay() or (status = 'approved' and exists
  (select 1 from public.payroll_slips s where s.run_id = payroll_runs.id and s.user_id = auth.uid())));
-- Staff: their own payslips, once the month is approved.
create or replace function public.payroll_run_approved(r uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from payroll_runs where id = r and status = 'approved') $$;
revoke all on function public.payroll_run_approved(uuid) from public, anon;
grant execute on function public.payroll_run_approved(uuid) to authenticated;
create policy payroll_slips_read on public.payroll_slips for select to authenticated using (user_id = auth.uid() and payroll_run_approved(run_id));

-- ── Reading and saving, always through here ──────────────────────────────────
create or replace function public.payroll_check() returns void language plpgsql stable security definer set search_path = public as $$
begin if not can_see_pay() then raise exception 'Only people the owner has chosen can see pay.'; end if; end $$;

create or replace function public.payroll_people_list(p_why text) returns setof payroll_people
language plpgsql security definer set search_path = public as $$
begin
  perform payroll_check();
  insert into payroll_log (actor_id, what) values (auth.uid(), 'Opened everyone''s pay details: ' || left(coalesce(nullif(p_why,''),'not said'), 60));
  return query select * from payroll_people order by user_id;
end $$;

create or replace function public.payroll_person_save(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare u uuid := (p->>'user_id')::uuid; n payroll_people; was payroll_people;
begin
  perform payroll_check();
  select * into was from payroll_people where user_id = u;
  if was.user_id is null then insert into payroll_people (user_id) values (u) returning * into was; end if;
  n := jsonb_populate_record(was, p - 'updated_at' - 'updated_by');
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
    insurance_expires = e.insurance_expires, updated_at = now(), updated_by = auth.uid() where company = 'UK';
  insert into payroll_log (actor_id, what) values (auth.uid(), 'Saved the payroll set up');
end $$;

-- Payday and the last day for claims, for everyone. No pay in it.
create or replace function public.payroll_dates() returns table (payday int, claims_by int)
language sql stable security definer set search_path = public as
$$ select e.payday, e.claims_by from payroll_employer e where e.company = 'UK' and auth.uid() is not null $$;

create or replace function public.payroll_slips_list(p_why text) returns setof payroll_slips
language plpgsql security definer set search_path = public as $$
begin
  perform payroll_check();
  insert into payroll_log (actor_id, what) values (auth.uid(), 'Opened everyone''s payslips: ' || left(coalesce(nullif(p_why,''),'not said'), 60));
  return query select s.* from payroll_slips s join payroll_runs r on r.id = s.run_id order by r.payday, s.user_id;
end $$;

-- Pay that is approved and not yet matched to the bank. For Money home.
create or replace function public.payroll_unpaid() returns table (slip_id uuid, user_id uuid, to_pay numeric, payday date)
language sql stable security definer set search_path = public as $$
  select s.id, s.user_id, s.to_pay, r.payday from payroll_slips s join payroll_runs r on r.id = s.run_id
   where can_see_pay() and can_see_bank() and r.status = 'approved' and s.paid_at is null and s.to_pay > 0;
$$;

create or replace function public.payroll_run_start(p_tax_year int, p_tax_month int, p_start date, p_end date, p_payday date) returns uuid
language plpgsql security definer set search_path = public as $$
declare r uuid;
begin
  perform payroll_check();
  if p_end < p_start then raise exception 'The pay month ends before it starts.'; end if;
  if exists (select 1 from payroll_runs where status = 'draft' and company = 'UK' and (tax_year, tax_month) <> (p_tax_year, p_tax_month)) then
    raise exception 'Another month is still open. Approve it or remove it first.'; end if;
  if exists (select 1 from payroll_runs where status = 'approved' and company = 'UK' and (tax_year, tax_month) > (p_tax_year, p_tax_month)) then
    raise exception 'A later month is already approved, so this one cannot be started.'; end if;
  insert into payroll_runs (tax_year, tax_month, period_start, period_end, payday, created_by) values (p_tax_year, p_tax_month, p_start, p_end, p_payday, auth.uid())
    on conflict (company, tax_year, tax_month) do update set payday = case when payroll_runs.status = 'draft' then excluded.payday else payroll_runs.payday end
    returning id into r;
  return r;
end $$;

-- The whole draft is saved at once, so it always matches what was on screen.
create or replace function public.payroll_slips_save(p_run uuid, p_slips jsonb, p_allowance numeric) returns void
language plpgsql security definer set search_path = public as $$
declare r payroll_runs;
begin
  perform payroll_check();
  select * into r from payroll_runs where id = p_run for update;
  if r.id is null or r.status <> 'draft' then raise exception 'This month is approved, so it cannot be changed.'; end if;
  delete from payroll_slips where run_id = p_run;
  insert into payroll_slips (run_id, user_id, gross, tax, employee_ni, employer_ni, loans, pension_employee, pension_employer, after_tax, net, expenses, to_pay, detail, extras, items)
    select p_run, x.user_id, x.gross, x.tax, x.employee_ni, x.employer_ni, x.loans, x.pension_employee, x.pension_employer, x.after_tax, x.net, x.expenses, x.to_pay,
           coalesce(x.detail,'{}'), coalesce(x.extras,'[]'), coalesce(x.items,'[]')
      from jsonb_populate_recordset(null::payroll_slips, p_slips) x;
  update payroll_runs set allowance = round(coalesce(p_allowance,0),2) where id = p_run;
end $$;

create or replace function public.payroll_run_remove(p_run uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform payroll_check();
  delete from payroll_runs where id = p_run and status = 'draft';
  if not found then raise exception 'Only a month that is not approved can be removed.'; end if;
end $$;

create or replace function public.payroll_run_approve(p_run uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r payroll_runs; s record; i record; e record; claims numeric; er numeric;
begin
  perform payroll_check();
  select * into r from payroll_runs where id = p_run for update;
  if r.id is null or r.status <> 'draft' then raise exception 'This month is already approved.'; end if;
  if not exists (select 1 from payroll_slips where run_id = p_run) then raise exception 'There is nobody in this pay run.'; end if;
  select sum(employer_ni) into er from payroll_slips where run_id = p_run;
  if r.allowance > er then raise exception 'The Employment Allowance is more than the employer National Insurance.'; end if;
  for s in select * from payroll_slips where run_id = p_run loop
    if s.net <> round(s.gross - s.tax - s.employee_ni - s.loans - s.pension_employee + s.after_tax, 2) or s.to_pay <> round(s.net + s.expenses, 2) then
      raise exception 'A payslip does not add up. Work the month out again.'; end if;
    if s.net < 0 then raise exception 'A payslip comes to less than nothing. Check what is taken off.'; end if;
    claims := 0;
    for i in select * from jsonb_to_recordset(s.items) x(kind text, ref text) loop
      begin insert into payroll_items (kind, ref, slip_id) values (i.kind, i.ref, s.id);
      exception when unique_violation then raise exception 'Something in this month was already paid in another one. Work the month out again.'; end;
      if i.kind = 'expense' then
        select * into e from expenses where id = i.ref::uuid for update;
        if e.id is null or e.status <> 'approved' or e.paid_by = 'company_card' or coalesce(e.currency,'GBP') <> 'GBP' or coalesce(e.reimburse_to_user_id, e.submitter_id) <> s.user_id then
          raise exception 'An expense claim has changed since this month was worked out. Work it out again.'; end if;
        claims := claims + round(coalesce(e.total,0),2);
      elsif i.kind = 'hours' and not exists (select 1 from shift_punches where id = i.ref::uuid and user_id = s.user_id and status = 'approved') then
        raise exception 'Some hours have changed since this month was worked out. Work it out again.';
      elsif i.kind = 'leave' and not exists (select 1 from time_off where id = split_part(i.ref, ':', 1)::uuid and user_id = s.user_id and status = 'approved'
            and split_part(i.ref, ':', 2)::date between start_date and end_date) then
        raise exception 'Some time off has changed since this month was worked out. Work it out again.';
      end if;
    end loop;
    if round(claims,2) <> round(s.expenses,2) then raise exception 'The expenses do not add up. Work the month out again.'; end if;
  end loop;
  update expenses set status = 'paid', paid_at = r.payday, payment_method = 'payroll', payment_reference = 'PAY-' || to_char(r.payday,'YYYY-MM')
   where id in (select pi.ref::uuid from payroll_items pi join payroll_slips ps on ps.id = pi.slip_id where ps.run_id = p_run and pi.kind = 'expense');
  update payroll_runs set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = p_run;
  insert into payroll_log (actor_id, what) values (auth.uid(), 'Approved pay for ' || to_char(r.payday,'FMMonth YYYY'));
  perform ledger_post('payroll', p_run);
end $$;

-- Undo an approval, as long as nobody has been paid and no later month relies on it.
create or replace function public.payroll_run_reopen(p_run uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r payroll_runs;
begin
  perform payroll_check();
  select * into r from payroll_runs where id = p_run for update;
  if r.id is null or r.status <> 'approved' then raise exception 'This month is not approved.'; end if;
  if exists (select 1 from payroll_slips where run_id = p_run and paid_at is not null) then raise exception 'Someone has been paid for this month. Undo the bank match first.'; end if;
  if exists (select 1 from payroll_runs where company = r.company and status = 'approved' and (tax_year, tax_month) > (r.tax_year, r.tax_month)) then
    raise exception 'A later month is approved and its tax depends on this one. Open that one first.'; end if;
  update expenses set status = 'approved', paid_at = null, payment_method = null, payment_reference = null
   where status = 'paid' and payment_method = 'payroll' and id in (select pi.ref::uuid from payroll_items pi join payroll_slips ps on ps.id = pi.slip_id where ps.run_id = p_run and pi.kind = 'expense');
  delete from payroll_items where slip_id in (select id from payroll_slips where run_id = p_run);
  update payroll_runs set status = 'draft', approved_by = null, approved_at = null where id = p_run;
  insert into payroll_log (actor_id, what) values (auth.uid(), 'Opened ' || to_char(r.payday,'FMMonth YYYY') || ' again');
  perform ledger_post('payroll', p_run);
end $$;

-- The payment out of the bank is this person's pay.
create or replace function public.payroll_match_line(p_slip uuid, p_txn uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s record; t record;
begin
  perform payroll_check();
  if not can_see_bank() then raise exception 'Only people allowed on the bank feed can do this.'; end if;
  select ps.*, r.status, r.payday into s from payroll_slips ps join payroll_runs r on r.id = ps.run_id where ps.id = p_slip for update of ps;
  if s.id is null or s.status <> 'approved' then raise exception 'Approve the month first.'; end if;
  if s.paid_at is not null then raise exception 'This payslip is already matched.'; end if;
  select * into t from bank_transactions where id = p_txn for update;
  if t.id is null or t.reconciled then raise exception 'That bank line is already booked.'; end if;
  if round(-t.amount,2) <> round(s.to_pay,2) or coalesce(t.currency,'GBP') <> 'GBP' then raise exception 'That payment is not the same amount.'; end if;
  update payroll_slips set paid_at = t.booking_date, bank_txn_id = t.id where id = p_slip;
  update bank_transactions set reconciled = true, matched_type = 'payslip', matched_id = p_slip, booked_by = 'person', booked_by_id = auth.uid(), booked_at = now(), booked_why = null where id = p_txn;
  perform ledger_post('payroll', s.run_id);
end $$;

-- ── The books: one total a month, no names ───────────────────────────────────
create or replace function public.post_payroll(rid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r payroll_runs; t record; s record; label text;
begin
  delete from journals where source_type in ('payroll','payroll_paid') and source_id = rid;
  select * into r from payroll_runs where id = rid;
  if r.id is null or r.status <> 'approved' or r.payday < ledger_start(r.company) then return; end if;
  label := 'Pay, ' || to_char(r.payday,'FMMonth YYYY');
  select sum(gross) gross, sum(tax + employee_ni + loans) staff_hmrc, sum(employer_ni) er, sum(pension_employee) pe, sum(pension_employer) pr, sum(after_tax) adj, sum(net) net
    into t from payroll_slips where run_id = rid;
  -- Money on top of net pay, or taken off it (a staff loan), sits with what staff are owed.
  perform ledger_write(r.company, r.payday, label, 'payroll', rid, 'payroll:' || rid, 'GBP', r.approved_by, jsonb_build_array(
    jsonb_build_object('a', ledger_sys('wages'), 'd', t.gross),
    jsonb_build_object('a', ledger_sys('employer_ni'), 'd', t.er - r.allowance),
    jsonb_build_object('a', ledger_sys('employer_pension'), 'd', t.pr),
    jsonb_build_object('a', ledger_sys('owed_staff'), 'd', t.adj),
    jsonb_build_object('a', ledger_sys('paye_ni'), 'c', t.staff_hmrc + t.er - r.allowance),
    jsonb_build_object('a', ledger_sys('pension'), 'c', t.pe + t.pr),
    jsonb_build_object('a', ledger_sys('net_wages'), 'c', t.net)));
  for s in select * from payroll_slips where run_id = rid and paid_at is not null loop
    perform ledger_write(r.company, s.paid_at, label || ', paid', 'payroll_paid', rid, 'payslip:' || s.id || ':paid', 'GBP', r.approved_by, jsonb_build_array(
      jsonb_build_object('a', ledger_sys('net_wages'), 'd', s.net), jsonb_build_object('a', ledger_sys('clearing'), 'c', s.net)));
  end loop;
end $$;

-- As in 153, with pay added.
create or replace function public.ledger_post(p_type text, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  case p_type
    when 'bill' then perform post_bill(p_id);
    when 'invoice' then perform post_invoice(p_id);
    when 'credit_note' then perform post_credit_note(p_id);
    when 'expense' then perform post_expense(p_id);
    when 'bank' then perform post_bank_line(p_id);
    when 'card_payout' then perform post_card_payout(p_id);
    when 'payroll' then perform post_payroll(p_id);
  end case;
  delete from ledger_errors where source_type = p_type and source_id = p_id;
exception when others then
  insert into ledger_errors (source_type, source_id, message, at) values (p_type, p_id, sqlerrm, now())
    on conflict (source_type, source_id) do update set message = excluded.message, at = now();
end $$;

create or replace function public.post_bank_line(tid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t record; acct record; co text; cur text; other uuid; amt numeric; diff numeric := 0; inv_paid numeric;
begin
  delete from journals where source_type = 'bank' and source_id = tid;
  select * into t from bank_transactions where id = tid;
  if t.id is null or t.booking_date is null or coalesce(t.amount,0) = 0 then return; end if;
  select * into acct from ledger_accounts where bank_account_id = t.account_id and owner = 'servos' limit 1;
  if acct.id is null then return; end if;
  cur := coalesce(t.currency, acct.currency, 'GBP'); co := ledger_company_for(null, acct.currency);
  if t.booking_date < ledger_start(co) then return; end if;
  amt := round(t.amount, 2);

  if t.reconciled and t.matched_type in ('invoice','bill','expense','card_payout','refund','payslip') then other := ledger_sys('clearing');
  elsif t.reconciled and t.matched_type = 'account' and t.ledger_account_id is not null then other := t.ledger_account_id;
  else other := ledger_sys('bank_unexplained'); end if;

  -- The customer paid a few pence over or under what the invoice was marked
  -- as paid. Up to 1.00 goes to Small differences; more stays visible.
  if t.reconciled and t.matched_type = 'invoice'
     and (select count(*) from bank_transactions x where x.matched_type = 'invoice' and x.matched_id = t.matched_id) = 1 then
    select round(case when status = 'paid' and coalesce(amount_paid,0) = 0 then total else amount_paid end, 2) into inv_paid from invoices where id = t.matched_id;
    if inv_paid is not null and abs(amt - inv_paid) <= 1 then diff := amt - inv_paid; end if;
  end if;

  perform ledger_write(co, t.booking_date, coalesce(t.payee, t.description, 'Bank line'), 'bank', tid, 'bank:' || tid, cur, t.booked_by_id,
    jsonb_build_array(jsonb_build_object('a', acct.id, 'd', amt),
                      jsonb_build_object('a', other, 'c', amt - diff),
                      jsonb_build_object('a', ledger_sys('rounding'), 'c', diff)));
end $$;

create or replace function public.undo_bank_line(p_txn uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t record; i record; b record; e record; left_paid numeric; r uuid;
begin
  if not can_see_bank() then raise exception 'Only people allowed on the bank feed can do this.'; end if;
  select * into t from bank_transactions where id = p_txn for update;
  if t.id is null or not t.reconciled then return; end if;

  if t.matched_type = 'card_payout' then
    perform undo_card_payout(t.matched_id);
  elsif t.matched_type = 'invoice' then
    select * into i from invoices where id = t.matched_id for update;
    -- Only when this line is what paid it. A line that was just linked to a
    -- paid invoice is unlinked and the invoice stays paid.
    if i.id is not null and ('bank:' || t.dedup_key) = any (i.stripe_paid_sessions) then
      if exists (select 1 from credit_notes where invoice_id = i.id and status = 'issued') then
        raise exception 'INV-% has a credit note, so change the payment on the invoice itself.', i.invoice_number;
      end if;
      left_paid := greatest(round(coalesce(i.amount_paid,0) - t.amount, 2), 0);
      update invoices set amount_paid = left_paid, stripe_paid_sessions = array_remove(stripe_paid_sessions, 'bank:' || t.dedup_key),
             status = case when status <> 'paid' then status when viewed_at is not null then 'viewed' else 'sent' end,
             paid_at = null where id = i.id;
    end if;
  elsif t.matched_type = 'bill' then
    select * into b from bills where id = t.matched_id for update;
    if b.id is not null and b.payment_reference = t.dedup_key then
      if t.made_doc then update bills set status = 'void' where id = b.id;
      else update bills set status = 'to_pay', amount_paid = 0, paid_at = null, paid_from_id = null, payment_method = null, payment_reference = null where id = b.id; end if;
    end if;
  elsif t.matched_type = 'expense' then
    select * into e from expenses where id = t.matched_id for update;
    if e.id is not null and e.payment_reference = t.dedup_key then
      if t.made_doc or e.paid_by = 'company_card' then
        if e.status <> 'draft' then raise exception 'That expense has been submitted. Reject it first, then undo.'; end if;
        delete from expenses where id = e.id;
      else update expenses set status = 'approved', paid_at = null, payment_method = null, payment_reference = null where id = e.id; end if;
    end if;
  elsif t.matched_type = 'payslip' then
    update payroll_slips set paid_at = null, bank_txn_id = null where id = t.matched_id returning run_id into r;
    if r is not null then perform ledger_post('payroll', r); end if;
  elsif t.matched_type = 'refund' and t.pair_id is not null then
    update bank_transactions set reconciled = false, matched_type = null, pair_id = null, booked_by = null, booked_by_id = null, booked_at = null, booked_why = null, auto_off = true
     where id = t.pair_id and matched_type = 'refund';
  end if;

  update bank_transactions set reconciled = false, matched_type = null, matched_id = null, pair_id = null, ledger_account_id = null, assigned_to = null,
         booked_by = null, booked_by_id = null, booked_at = null, booked_why = null, made_doc = false, auto_off = true where id = p_txn;
end $$;

-- ── Time off ─────────────────────────────────────────────────────────────────
-- A request now uses working days only. It counted weekends before, so a
-- Friday to Monday holiday took 4 days off the balance instead of 2.
alter table public.time_off add column if not exists half_day boolean not null default false;
alter table public.time_off add column if not exists fit_note boolean not null default false;     -- needed after 7 days off sick
alter table public.time_off drop constraint if exists time_off_type_check;
alter table public.time_off add constraint time_off_type_check check (type in ('holiday','sick','unpaid'));

create or replace function public.time_off_days(p_user uuid, p_from date, p_to date, p_half boolean) returns numeric
language sql stable security definer set search_path = public as $$
  select count(*) * case when p_half then 0.5 else 1 end
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d
   where extract(isodow from d)::int = any (coalesce((select work_days from profiles where id = p_user), '{1,2,3,4,5}'));
$$;

create or replace function public.time_off_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op in ('UPDATE','DELETE') and exists (select 1 from payroll_items where kind = 'leave' and ref like old.id || ':%') then
    if tg_op = 'DELETE' or (new.user_id, new.type, new.start_date, new.end_date, new.status, new.half_day) is distinct from (old.user_id, old.type, old.start_date, old.end_date, old.status, old.half_day) then
      raise exception 'This time off is in a pay month that has been approved, so it cannot be changed.'; end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.end_date < new.start_date then raise exception 'The last day is before the first day.'; end if;
  if new.half_day and new.end_date <> new.start_date then raise exception 'A half day is one day only.'; end if;
  new.days := time_off_days(new.user_id, new.start_date, new.end_date, new.half_day);
  return new;
end $$;
drop trigger if exists time_off_guard on public.time_off;
create trigger time_off_guard before insert or update or delete on public.time_off for each row execute function public.time_off_guard();

-- Anyone can ask for their own time off. Saying yes is still for owners and editors.
drop policy if exists time_off_ask on public.time_off;
create policy time_off_ask on public.time_off for insert to authenticated with check (user_id = auth.uid() and status = 'pending' and decided_by is null);

-- Put right the days on what is already there.
update public.time_off set days = days where days <> time_off_days(user_id, start_date, end_date, half_day);

-- Whoever runs payroll needs everyone's hours. Only the owner could read them.
drop policy if exists shift_punches_read_pay on public.shift_punches;
create policy shift_punches_read_pay on public.shift_punches for select to authenticated using (can_see_pay());

-- Hours already paid for cannot be changed.
create or replace function public.paid_hours_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from payroll_items where kind = 'hours' and ref = old.id::text)
     and (tg_op = 'DELETE' or (new.user_id, new.worked_minutes, new.status) is distinct from (old.user_id, old.worked_minutes, old.status)) then
    raise exception 'These hours are in a pay month that has been approved, so they cannot be changed.'; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
-- Named to run after trg_shift_punch_guard, which works out the minutes.
drop trigger if exists zz_paid_hours_guard on public.shift_punches;
create trigger zz_paid_hours_guard before update or delete on public.shift_punches for each row execute function public.paid_hours_guard();

-- ── Who can call what ────────────────────────────────────────────────────────
do $$ declare f text; begin
  foreach f in array array['payroll_check()','post_payroll(uuid)','guard_pay_access()','time_off_guard()','paid_hours_guard()','time_off_days(uuid,date,date,boolean)',
      'ledger_post(text,uuid)','post_bank_line(uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  foreach f in array array['payroll_people_list(text)','payroll_person_save(jsonb)','payroll_employer_save(jsonb)','payroll_dates()','payroll_slips_list(text)',
      'payroll_run_start(int,int,date,date,date)','payroll_slips_save(uuid,jsonb,numeric)','payroll_run_remove(uuid)','payroll_run_approve(uuid)','payroll_run_reopen(uuid)',
      'payroll_match_line(uuid,uuid)','payroll_unpaid()','undo_bank_line(uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
end $$;

-- Check: two rows, both should say yes.
select 'Payroll tables' as what, case when count(*) = 6 then 'yes' else 'no' end as ready from information_schema.tables where table_schema = 'public' and table_name like 'payroll\_%'
union all select 'Nobody but the owner sees pay yet', case when not exists (select 1 from public.profiles where pay_access) then 'yes' else 'some people are switched on' end;
