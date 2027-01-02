-- 156: Payroll in more detail (Peter, 1 Jan 2027).
-- Pay and deductions that repeat each month, and when a payslip was sent.
-- Safe to run twice.

-- [{id, label, amount, taxed, from, until, total}]. Less than nothing is taken off.
alter table public.payroll_people add column if not exists regulars jsonb not null default '[]'::jsonb;
-- The email only says a payslip is ready. It has no pay in it.
alter table public.payroll_slips add column if not exists sent_at timestamptz;

select 'Repeating pay and deductions' as what, case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payroll_people' and column_name = 'regulars') then 'yes' else 'no' end as ready
union all select 'Payslips sent', case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payroll_slips' and column_name = 'sent_at') then 'yes' else 'no' end;
