// Harness only: made up people on a made up payroll, with the database
// functions faked in memory so the buttons can be tried.
import { TABLES, supabase } from './stub.js';

export function seedPayroll() {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth(), iso = (a, b, c) => new Date(Date.UTC(a, b, c)).toISOString().slice(0, 10);
  const d = (n) => iso(y, m, n), ids = ['u-sarah', 'u-james'];
  TABLES.support_settings = [{ id: 1, pay_period_start_day: 27 }];
  TABLES.payroll_employer = [{ company: 'UK', legal_name: 'EXAMPLE COMPANY LIMITED', payday: 26, claims_by: 23, claim_allowance: true }];
  const base = { active: true, tax_code: '1257L M1', ni_letter: 'A', weekly_hours: 40, pay_from: iso(y, m - 1, 27), dob: '1990-04-02', pension: 'in', full_sick_days: 0 };
  TABLES.payroll_people = [{ ...base, user_id: ids[0], legal_name: 'Sarah Example', pay_type: 'salary', annual_salary: 30000, ni_number: 'QQ123456C', sort_code: '000000', account_number: '12345678' },
    { ...base, user_id: ids[1], legal_name: 'James Example', pay_type: 'hourly', hourly_rate: 14, pension: 'check' }];
  Object.assign(TABLES, { payroll_runs: [], payroll_slips: [], payroll_items: [], payroll_log: [{ id: 1, at: new Date().toISOString(), actor_id: 'u-peter', about_id: ids[0], what: 'Saved pay details, pay changed' }] });
  const punch = (id, date, h, status = 'approved') => ({ id, user_id: ids[1], business_date: date, worked_minutes: h * 60, status });
  TABLES.shift_punches = [iso(y, m - 1, 29), iso(y, m - 1, 30), d(4), d(5), d(6), d(7)].map((x, i) => punch('sp' + i, x, 8)).concat(punch('sp9', d(8), 7.5, 'complete'));
  const off = (id, u, type, a, b, days, status = 'approved', x = {}) => ({ id, user_id: u, type, start_date: a, end_date: b, days, status, created_at: a, ...x });
  TABLES.time_off = [off('to1', ids[0], 'holiday', d(11), d(12), 2), off('to2', ids[1], 'sick', d(13), d(14), 2), off('to3', ids[0], 'holiday', iso(y, m + 2, 1), iso(y, m + 2, 5), 5, 'pending', { note: 'Away with family' }), off('to4', ids[1], 'holiday', iso(y, m + 1, 9), iso(y, m + 1, 9), 0.5, 'approved', { half_day: true })];
  (TABLES.expenses = TABLES.expenses || []).push({ id: 'pe1', submitter_id: ids[1], status: 'approved', paid_by: 'personal', currency: 'GBP', total: 45.5, expense_date: d(6), description: 'Train', expense_number: 77 });
  TABLES.expenses.push({ id: 'pe2', submitter_id: ids[1], status: 'submitted', paid_by: 'personal', currency: 'GBP', total: 12, tax_amount: 2, expense_date: d(7), description: 'Parking', expense_number: 78 });
  const inv = supabase.functions.invoke;
  supabase.functions.invoke = (name, o) => { if (name !== 'payslip-send') return inv(name, o); window.__slips = o.body; for (const s of TABLES.payroll_slips) if (s.run_id === o.body.run_id && o.body.user_ids.includes(s.user_id)) s.sent_at = new Date().toISOString(); return Promise.resolve({ data: { ok: true, sent: [], failed: [] }, error: null }); };
  const old = supabase.rpc, ok = (data = null) => Promise.resolve({ data, error: null }), run = (id) => TABLES.payroll_runs.find(r => r.id === id);
  supabase.rpc = (name, a = {}) => {
    if (name === 'payroll_people_list') return ok(TABLES.payroll_people.map(x => ({ ...x })));
    if (name === 'payroll_slips_list') return ok(TABLES.payroll_slips.map(x => ({ ...x })));
    if (name === 'payroll_dates') return ok([{ payday: 26, claims_by: 23 }]);
    if (name === 'payroll_unpaid') return ok(TABLES.payroll_slips.filter(s => run(s.run_id)?.status === 'approved' && !s.paid_at).map(s => ({ slip_id: s.id, user_id: s.user_id, to_pay: s.to_pay, payday: run(s.run_id).payday })));
    if (name === 'payroll_person_save') { const { work_days, employed_from, leave_entitlement_days, ...p } = a.p, was = TABLES.payroll_people.find(x => x.user_id === p.user_id); Object.assign(TABLES.profiles.find(x => x.id === p.user_id) || {}, { work_days, employed_from, leave_entitlement_days }); if (was) Object.assign(was, p); else TABLES.payroll_people.push({ active: true, ...p }); return ok(); }
    if (name === 'payroll_employer_save') { Object.assign(TABLES.payroll_employer[0], a.p); return ok(); }
    if (name === 'payroll_run_start') { let r = TABLES.payroll_runs.find(x => x.tax_year === a.p_tax_year && x.tax_month === a.p_tax_month); if (!r) TABLES.payroll_runs.push(r = { id: 'run' + TABLES.payroll_runs.length, tax_year: a.p_tax_year, tax_month: a.p_tax_month, period_start: a.p_start, period_end: a.p_end, payday: a.p_payday, status: 'draft', allowance: 0 }); return ok(r.id); }
    if (name === 'payroll_slips_save') { TABLES.payroll_slips = TABLES.payroll_slips.filter(s => s.run_id !== a.p_run).concat(a.p_slips.map(s => ({ ...s, id: a.p_run + s.user_id, run_id: a.p_run, run: { payday: run(a.p_run).payday }, paid_at: null }))); run(a.p_run).allowance = a.p_allowance; return ok(); }
    if (name === 'payroll_run_approve') { const r = run(a.p_run); Object.assign(r, { status: 'approved', approved_by: 'u-peter', approved_at: new Date().toISOString() }); const mine = TABLES.payroll_slips.filter(s => s.run_id === r.id); TABLES.payroll_items.push(...mine.flatMap(s => s.items)); TABLES.bank_transactions.push({ id: 'paid1', account_id: 'mbM', status: 'booked', booking_date: r.payday, amount: -mine[0].to_pay, currency: 'GBP', payee: 'S EXAMPLE', description: 'PAY', reconciled: false }); return ok(); }
    if (name === 'payroll_run_reopen') { run(a.p_run).status = 'draft'; TABLES.payroll_items = []; return ok(); }
    if (name === 'payroll_match_line') { const t = TABLES.bank_transactions.find(x => x.id === a.p_txn); Object.assign(t, { reconciled: true, matched_type: 'payslip', matched_id: a.p_slip, booked_by: 'person' }); Object.assign(TABLES.payroll_slips.find(s => s.id === a.p_slip), { paid_at: t.booking_date, bank_txn_id: t.id }); return ok(); }
    return old(name, a);
  };
}
