import { describe, it, expect } from 'vitest';
import { bankHolidays, periodFor, currentPeriod, directorWeeks, averageWeekHours, regularsDue, personMonth, buildMonth, slipRow, payBy, allowanceLeft } from './payRun.js';

const jan = periodFor('2027-01-10', 27, 26);
const sam = { user_id: 's', active: true, pay_type: 'salary', annual_salary: 30000, weekly_hours: 40, tax_code: '1257L M1', ni_letter: 'A', dob: '1990-02-01', pay_from: '2026-12-27', pension: 'in', ni_number: 'x', sort_code: '1', account_number: '2' };
const ash = { ...sam, user_id: 'a', pay_type: 'hourly', hourly_rate: 14, annual_salary: null };
const shift = (id, d, h, status = 'approved', user_id = 'a') => ({ id, user_id, business_date: d, worked_minutes: h * 60, status });
const off = (id, type, a, b = a, x = {}) => ({ id, user_id: 'a', type, status: 'approved', start_date: a, end_date: b, ...x });

describe('dates', () => {
  it('bank holidays 2027, with Good Friday on payday', () => expect(bankHolidays(2027)).toEqual(['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-03', '2027-05-31', '2027-08-30', '2027-12-27', '2027-12-28']));
  it('January runs 27 December to 26 January', () => expect(jan).toMatchObject({ start: '2026-12-27', end: '2027-01-26', payday: '2027-01-26', name: 'January 2027', year: 2026, month: 10 }));
  it('payday moves back off weekends and bank holidays', () => { expect(periodFor('2027-03-01', 27, 26).payday).toBe('2027-03-25'); expect(periodFor('2027-12-27', 27, 26)).toMatchObject({ name: 'January 2028' }); });
  it('goes on to the next month once one is approved', () => {
    expect(currentPeriod([], '2027-01-10', 27, 26).name).toBe('January 2027');
    expect(currentPeriod([{ status: 'approved', period_end: '2027-01-26' }], '2027-01-25', 27, 26).name).toBe('February 2027');
  });
  it('takes the earliest month that is open', () => expect(currentPeriod([{ status: 'draft', period_end: '2027-02-26' }, { status: 'draft', period_end: '2027-01-26' }], '2027-03-01', 27, 26).name).toBe('January 2027'));
  it('never skips a month someone was employed in', () => {
    const who = [{ active: true, pay_from: '2027-01-04' }], jan1 = [{ status: 'approved', period_end: '2027-01-26' }];
    expect(currentPeriod([], '2027-03-10', 27, 26, who).name).toBe('January 2027');
    expect(currentPeriod(jan1, '2027-04-10', 27, 26, who).name).toBe('February 2027');
    expect(currentPeriod(jan1, '2027-04-10', 27, 26, [{ ...who[0], leave_on: '2027-01-20' }]).name).toBe('April 2027');
    expect(currentPeriod([], '2027-01-10', 27, 26, [{ active: true, pay_from: '2027-02-01' }]).name).toBe('January 2027');
  });
  it('a director from 1 December has 18 weeks left, as HMRC says', () => expect(directorWeeks('2026-12-01', 2026)).toBe(18));
  it('when to pay', () => expect(payBy(jan)).toEqual({ hmrc: '2027-02-22', pension: '2027-02-22' }));
});

describe('a person in a month', () => {
  it('stays on the yearly National Insurance sums after they stop being a director', () => {
    const boss = { ...sam, annual_salary: 48000, pension: 'out', director: true, director_from: '2024-01-01' }, feb = periodFor('2027-02-10', 27, 26);
    const first = personMonth(boss, jan, {}).slip, was = { user_id: 's', payday: '2027-01-26', tax_year: 2026, gross: first.gross, tax: first.tax, employee_ni: first.employeeNi, employer_ni: first.employerNi, detail: first };
    const now = personMonth({ ...boss, director: false, director_from: null }, feb, { slips: [was] }).slip;
    expect(now).toMatchObject({ employeeNi: 0, employerNi: 450, director: true, directorFrom: '2024-01-01' });
    expect(personMonth({ ...boss, director: false }, feb, { slips: [{ ...was, tax_year: 2025 }] }).slip.director).toBe(false);   // a new tax year starts clean
  });
  it('pays approved hours once, and says what is not approved', () => {
    const punches = [shift('1', '2027-01-04', 8), shift('2', '2027-01-05', 8), shift('3', '2027-01-06', 8, 'complete'), shift('4', '2027-01-07', 8), shift('0', '2026-12-20', 8)];
    const r = personMonth(ash, jan, { punches, paid: new Set(['hours:2']) });
    expect(r.slip.hours).toBe(16); expect(r.items.map(x => x.ref)).toEqual(['1', '4']); expect(r.check.join()).toMatch(/1 shift not approved/);
  });
  it('holiday, sick and unpaid days all land on the payslip, weekends left out', () => {
    const leave = [off('h', 'holiday', '2027-01-08', '2027-01-11'), off('s', 'sick', '2027-01-12', '2027-01-13'), off('u', 'unpaid', '2027-01-14')];
    const r = personMonth(ash, jan, { leave, punches: [shift('1', '2027-01-04', 8)] });
    expect([r.slip.holidayDays, r.slip.sickDays, r.slip.unpaidDays]).toEqual([2, 2, 1]);
    expect(r.slip.gross).toBe(112 + 224 + 49.3); expect(r.items.filter(x => x.kind === 'leave').length).toBe(5);
    const s = personMonth(sam, jan, { leave: leave.map(x => ({ ...x, user_id: 's' })) });
    expect(s.slip.gross).toBe(Math.round((2500 - 3 * (30000 / 260) + 49.3) * 100) / 100);
  });
  it('full sick pay runs out, then it is statutory', () => {
    const leave = [off('s', 'sick', '2027-01-11', '2027-01-13')];
    const r = personMonth({ ...ash, full_sick_days: 5 }, jan, { leave, slips: [{ user_id: 'a', payday: '2027-01-02', tax_year: 2026, gross: 2000, detail: { fullSickDays: 4 } }] });
    expect(r.slip.fullSickDays).toBe(1); expect(r.slip.gross).toBe(112 + 49.3);
  });
  it('varying hours: holiday at the average of the weeks worked', () => {
    const punches = [shift('1', '2026-12-28', 10), shift('2', '2027-01-04', 20)];
    expect(averageWeekHours(punches, '2027-01-12')).toBe(15);
    const r = personMonth({ ...ash, hours_vary: true }, jan, { punches, leave: [off('h', 'holiday', '2027-01-12')] });
    expect(r.slip.lines.find(l => l.label === 'Holiday pay').amount).toBe(42);
  });
  it('claims: only approved, own money, in pounds', () => {
    const e = (id, x) => ({ id, submitter_id: 's', status: 'approved', paid_by: 'personal', currency: 'GBP', total: 10, ...x });
    const r = personMonth(sam, jan, { expenses: [e('1'), e('2', { paid_by: 'company_card' }), e('3', { currency: 'USD' }), e('4', { status: 'submitted' }), e('5', { submitter_id: 'x' })] });
    expect(r.slip.expenses).toBe(10); expect(r.check.join()).toMatch(/waiting to be approved/);
  });
  it('a starter gets their share of the month', () => expect(personMonth({ ...sam, pay_from: '2027-01-18' }, jan, {}).slip.gross).toBe(Math.round(2500 * 7 / 22 * 100) / 100));
  it('a P45 counts towards tax', () => {
    const p = { ...sam, tax_code: '1257L' };
    expect(personMonth(p, jan, {}).slip.tax).toBe(0);
    expect(personMonth({ ...p, p45_year: 2026, p45_pay: 22500, p45_tax: 2613 }, jan, {}).slip.tax).toBeGreaterThan(280);
  });
  it('stops on what must be fixed', () => {
    expect(personMonth({ ...sam, tax_code: 'zz', dob: null, annual_salary: null }, jan, {}).stop.length).toBe(3);
    expect(personMonth({ ...sam, annual_salary: 20000 }, jan, {}).stop.join()).toMatch(/£9.61 an hour is under the minimum wage of £12.71/);
    expect(personMonth(sam, periodFor('2027-04-20', 27, 26), {}).stop.join()).toMatch(/not loaded/);
  });
  it('says when someone must join a pension or bring a fit note', () => {
    const r = personMonth({ ...sam, pension: 'check' }, jan, { leave: [{ ...off('s', 'sick', '2027-01-04', '2027-01-13'), user_id: 's' }] });
    expect(r.check.join()).toMatch(/must go into a pension/); expect(r.check.join()).toMatch(/fit note/);
  });
});

it('the whole month saves rows that add up', () => {
  const ctx = { profiles: [], punches: [shift('1', '2027-01-04', 140.5)], runs: [{ status: 'approved', tax_year: 2026, allowance: 10300 }], claiming: true, extras: { s: [{ label: 'Loan', amount: -50, taxed: false }] } };
  const m = buildMonth(jan, [sam, ash, { ...sam, user_id: 'x', active: false }, { ...sam, user_id: 'y', pay_from: '2027-03-01' }], ctx);
  expect(m.rows.length).toBe(2); expect(allowanceLeft(ctx.runs, 2026, true)).toBe(200); expect(m.totals.allowance).toBe(200);
  for (const r of m.rows) { const s = slipRow(r); expect(s.net).toBe(Math.round((s.gross - s.tax - s.employee_ni - s.loans - s.pension_employee + s.after_tax) * 100) / 100); }
});

describe('changing a month by hand', () => {
  const e = (id, total, x = {}) => ({ id, submitter_id: 's', status: 'approved', paid_by: 'personal', currency: 'GBP', total, ...x });
  const line = (r, l) => r.slip.lines.find(x => x.label === l);
  it('different hours, or a different salary, with the reason on the payslip', () => {
    const a = personMonth(ash, jan, { punches: [shift('1', '2027-01-04', 8)], adjust: { hours: 10, why: 'Forgot to clock in' } });
    expect(a.slip.gross).toBe(140); expect(line(a, 'Hours worked').note).toBe('10 hours at £14.00. Forgot to clock in'); expect(a.items.length).toBe(1);
    expect(personMonth(ash, jan, { adjust: { hours: 0 }, punches: [shift('1', '2027-01-04', 8)] }).slip.gross).toBe(0);
    expect(personMonth(sam, jan, { adjust: { basic: 1800 } }).slip.gross).toBe(1800);
  });
  it('a claim left for next month is not paid and not locked', () => {
    const r = personMonth(sam, jan, { expenses: [e('1', 10), e('2', 30)], adjust: { later: ['2'] } });
    expect(r.slip.expenses).toBe(10); expect(r.items.filter(i => i.kind === 'expense').map(i => i.ref)).toEqual(['1']);
  });
  it('a loan comes off each month and stops by itself', () => {
    const p = { ...sam, regulars: [{ id: 'L', label: 'Staff loan', amount: -100, taxed: false, from: '2026-11-27', total: 250 }] };
    const had = (n) => ({ user_id: 's', payday: '2026-12-24', tax_year: 2026, gross: 0, detail: { regulars: [{ id: 'L', amount: -n }] } });
    expect(personMonth(p, jan, {}).slip.after[0]).toMatchObject({ amount: -100, note: '£150.00 left after this' });
    expect(personMonth(p, jan, { slips: [had(200)] }).slip.after[0]).toMatchObject({ amount: -50, note: '£0.00 left after this' });
    expect(personMonth(p, jan, { slips: [had(250)] }).slip.after).toEqual([]);
    expect(personMonth(p, jan, { adjust: { skip: ['L'] } }).slip.after).toEqual([]);
    expect(regularsDue({ regulars: [{ id: 'a', amount: 50, from: '2027-02-27' }, { id: 'b', amount: 50, from: '2026-10-27', until: '2026-12-26' }] }, jan)).toEqual([]);
  });
  it('an allowance every month is taxed like pay', () => {
    const r = personMonth({ ...sam, regulars: [{ id: 'c', label: 'Car allowance', amount: 200, taxed: true, from: '2026-12-27' }] }, jan, {});
    expect(r.slip.gross).toBe(2700); expect(r.slip.regulars).toEqual([{ id: 'c', amount: 200 }]);
  });
  it('before tax deductions warn when they cut into the minimum wage', () => {
    expect(personMonth({ ...sam, annual_salary: 27000 }, jan, { extras: [{ label: 'Bike', amount: -100, taxed: true }] }).check.join()).toMatch(/under the minimum wage/);
    expect(personMonth(sam, jan, { extras: [{ label: 'Bike', amount: -100, taxed: true }] }).check.join()).not.toMatch(/under the minimum wage/);
  });
});
