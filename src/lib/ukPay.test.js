import { describe, it, expect } from 'vitest';
import { readTaxCode, monthFreePay, monthTax, employeeNi, directorNi, loanFor, pensionFor, pensionDuty, minimumWage, taxPeriod, paydayFor,
  leaveDays, entitlementFor, holidayBalance, sickSpells, sickPay, averageWeekFrom, payslip, runTotals } from './ukPay.js';

describe('HMRC worked examples', () => {
  it('free pay: 431L month 4 is £1,439.68, and 1257L is £1,048.26 split at 500', () => {
    expect(monthFreePay(431) * 4).toBe(143968);
    expect(monthFreePay(1257)).toBe(21492 + 2 * 41667);
    expect(monthFreePay(500)).toBe(41742);
    expect(monthFreePay(1500)).toBe(2 * 41667 + 41742);
  });
  it('NI example 1: £129.53 a week, letter A', () => expect(employeeNi({ pay: 129.53, period: 'week' })).toEqual({ employee: 0, employer: 5.03 }));
  it('NI example 2: £1,000 a week, letter A', () => expect(employeeNi({ pay: 1000, period: 'week' })).toEqual({ employee: 58.66, employer: 135.60 }));
  it('NI example 4: £1,004 a week, under 21', () => expect(employeeNi({ pay: 1004, letter: 'M', period: 'week' })).toEqual({ employee: 58.74, employer: 5.55 }));
  it('sick pay: the four GOV.UK examples', () => {
    expect(sickPay({ days: 3, averageWeek: 185 })).toBe(73.95);
    expect(sickPay({ days: 4, averageWeek: 185, daysAWeek: 6 })).toBe(82.16);
    expect(sickPay({ days: 2, averageWeek: 145, daysAWeek: 4 })).toBe(58);
    expect(sickPay({ days: 3, averageWeek: 145 })).toBe(69.6);
  });
  it('holiday in the first year: 28 days from 13 January, a twelfth rounds up to 2.5', () => {
    expect(entitlementFor(28, '2026-12-01', 2026)).toBe(2.5);
    expect(entitlementFor(28, '2026-01-13', 2026)).toBe(28);
    expect(entitlementFor(28, '2026-01-13', 2027)).toBe(28);
  });
});

describe('tax', () => {
  it('reads every kind of code', () => {
    expect(readTaxCode('1257l m1')).toMatchObject({ kind: 'free', number: 1257, month1: true });
    expect(readTaxCode('S1257L')).toMatchObject({ nation: 'S', number: 1257 });
    expect(readTaxCode('CK475')).toMatchObject({ nation: 'C', kind: 'k', number: 475 });
    expect(readTaxCode('0T')).toMatchObject({ kind: 'free', number: 0 });
    for (const bad of ['', 'ABC', '1257', 'D5', 'D2', 'K0']) expect(readTaxCode(bad)).toBeNull();
  });
  it('a steady year adds up to the right year of tax', () => {
    let pay = 0, tax = 0;
    for (let m = 1; m <= 12; m++) { tax = Math.round((tax + monthTax({ code: '1257L', pay: 2500, month: m, payBefore: pay, taxBefore: tax })) * 100) / 100; pay += 2500; }
    expect(tax).toBeCloseTo((30000 - 12579) * 0.2, 0);
  });
  it('starting in month 10 with nothing earned before uses the unused free pay', () => expect(monthTax({ code: '1257L', pay: 2500, month: 10 })).toBe(0));
  it('the same on Month 1 does not', () => expect(monthTax({ code: '1257L M1', pay: 2500, month: 10 })).toBe(290.2));
  it('higher rate, flat codes and no tax', () => {
    expect(monthTax({ code: '0T', pay: 5000, month: 1 })).toBe(1371.66);   // 628.3333 + (5000 - 3141.6666) at 40%, cut to the penny
    expect(monthTax({ code: '0T M1', pay: 5000, month: 7 })).toBe(1371.66);
    expect(monthTax({ code: 'S0T', pay: 1000, month: 1 })).toBe(196.69);   // 62.8108 + (1000 - 330.5833) at 20%
    expect(monthTax({ code: 'BR', pay: 1000.99, month: 1 })).toBe(200);
    expect(monthTax({ code: 'D0', pay: 1000, month: 1 })).toBe(400);
    expect(monthTax({ code: 'SD0', pay: 1000, month: 1 })).toBe(210);
    expect(monthTax({ code: 'NT', pay: 1000, month: 1 })).toBe(0);
  });
  it('never takes more than half the pay, and refunds when too much was taken', () => {
    expect(monthTax({ code: 'K5000', pay: 1000, month: 1 })).toBe(500);
    expect(monthTax({ code: '1257L', pay: 0, month: 2, payBefore: 2500, taxBefore: 290.2 })).toBe(-209.6);   // 403 taxable to date, 80.60 due
  });
  it('says so when a year is not loaded', () => expect(() => monthTax({ code: '1257L', pay: 1, month: 1, year: 2027 })).toThrow(/not loaded/));
});

describe('NI, loans, pension, minimum wage', () => {
  it('a halfpenny or less is dropped', () => { expect(employeeNi({ pay: 2500 })).toEqual({ employee: 116.16, employer: 312.45 }); });
  it('a director pays nothing until the yearly limits are passed', () => {
    expect(directorNi({ pay: 4000 })).toEqual({ employee: 0, employer: 0 });
    expect(directorNi({ pay: 4000, payBefore: 12000, employerBefore: 1050 }).employee).toBe(274.4);
  });
  it('loans are whole pounds over the limit', () => { expect(loanFor(2, 3000)).toBe(49); expect(loanFor('pg', 3000)).toBe(75); expect(loanFor(1, 2000)).toBe(0); });
  it('pension as in the plan', () => expect(pensionFor(2500)).toEqual({ earnings: 1980, employee: 79.2, relief: 19.8, employer: 59.4 }));
  it('who must join', () => {
    expect(pensionDuty({ dob: '1990-01-01', pay: 2500, payday: '2027-01-26' })).toBe('must_join');
    expect(pensionDuty({ dob: '1960-12-01', pay: 2500, payday: '2027-01-26' })).toBe('must_join');
    expect(pensionDuty({ dob: '2006-01-01', pay: 2500, payday: '2027-01-26' })).toBe('can_ask');
    expect(pensionDuty({ dob: '1960-01-01', pay: 2500, payday: '2027-01-26' })).toBe('can_ask');
  });
  it('minimum wage by age and date', () => { expect(minimumWage('1990-01-01', '2027-01-26')).toBe(12.71); expect(minimumWage('2008-01-01', '2027-04-02')).toBe(11.27); });
});

describe('dates', () => {
  it('tax months', () => {
    expect(taxPeriod('2027-01-26')).toEqual({ year: 2026, month: 10 });
    expect(taxPeriod('2027-04-05')).toEqual({ year: 2026, month: 12 });
    expect(taxPeriod('2027-04-06')).toEqual({ year: 2027, month: 1 });
    expect(taxPeriod('2026-05-05')).toEqual({ year: 2026, month: 1 });
  });
  it('payday moves back off a weekend', () => { expect(paydayFor(2027, 1, 26)).toBe('2027-01-26'); expect(paydayFor(2027, 6, 26)).toBe('2027-06-25'); });
});

describe('days off', () => {
  const hol = (a, b, x = {}) => ({ type: 'holiday', status: 'approved', start_date: a, end_date: b, ...x });
  it('Friday to Monday is 2 days, not 4', () => expect(leaveDays(hol('2027-01-08', '2027-01-11'))).toBe(2));
  it('works for someone who does weekends, and half days', () => { expect(leaveDays(hol('2027-01-08', '2027-01-11'), [5, 6, 7])).toBe(3); expect(leaveDays(hol('2027-01-08', '2027-01-08', { half_day: true }))).toBe(0.5); });
  it('a holiday over New Year counts in both years', () => {
    const b = (year) => holidayBalance([hol('2026-12-30', '2027-01-04')], { today: '2027-01-01', year });
    expect(b(2026).taken).toBe(2); expect(b(2027)).toMatchObject({ taken: 1, booked: 1, remaining: 26 });
  });
  it('sick days within 8 weeks are one spell', () => {
    const s = (a, b) => ({ type: 'sick', status: 'approved', start_date: a, end_date: b });
    expect(sickSpells([s('2026-10-01', '2026-10-02'), s('2026-11-02', '2026-11-03'), s('2027-02-01', '2027-02-02')]).length).toBe(2);
  });
});

describe('a whole month', () => {
  const sam = { pay_type: 'salary', annual_salary: 30000, tax_code: '1257L', ni_letter: 'A', in_pension: true };
  const ash = { pay_type: 'hourly', hourly_rate: 14, weekly_hours: 40, tax_code: '1257L', ni_letter: 'A', in_pension: true };
  const day = '2026-04-26';
  it('matches the plan to the penny', () => {
    const a = payslip(sam, { payday: day }), b = payslip(ash, { payday: day, hours: 140.5 });
    expect([a.gross, a.tax, a.employeeNi, a.pensionEmployee, a.net]).toEqual([2500, 290.2, 116.16, 79.2, 2014.44]);
    expect([b.gross, b.tax, b.employeeNi, b.pensionEmployee, b.net]).toEqual([1967, 183.6, 73.52, 57.88, 1652]);
    const t = runTotals([a, b], { allowanceLeft: 10500 });
    expect(t).toMatchObject({ gross: 4467, net: 3666.44, hmrc: 663.48, pension: 239.89, cost: 4569.81 });
    expect(Math.round((t.net + t.hmrc + t.pension) * 100)).toBe(Math.round(t.cost * 100));
  });
  it('holiday leaves a salary alone and pays the hourly person', () => {
    expect(payslip(sam, { payday: day, holidayDays: 5 }).gross).toBe(2500);
    expect(payslip(ash, { payday: day, hours: 100, holidayDays: 5 }).gross).toBe(1400 + 560);
  });
  it('sick days swap normal pay for statutory pay, unless full pay is chosen', () => {
    const week = averageWeekFrom([2500, 2500]), s = payslip(sam, { payday: day, sickDays: 2, averageWeek: week });
    expect(s.ssp).toBe(49.3); expect(s.gross).toBe(Math.round((2500 - 230.77 + 49.3) * 100) / 100);
    expect(payslip(sam, { payday: day, sickDays: 2, fullSickDays: 2 }).gross).toBe(2500);
  });
  it('expenses are paid back on top and never taxed', () => {
    const s = payslip(sam, { payday: day, expenses: 45.5 }); expect(s.net).toBe(2014.44); expect(s.toPay).toBe(2059.94);
  });
  it('a starter gets part of the month, a bonus is taxed, a loan repayment is not', () => {
    expect(payslip(sam, { payday: day, periodDays: 20, employedDays: 10 }).gross).toBe(1250);
    const s = payslip(sam, { payday: day, extras: [{ label: 'Bonus', amount: 100 }, { label: 'Loan', amount: -50, taxed: false }] });
    expect(s.gross).toBe(2600); expect(s.net).toBe(Math.round((2600 - s.tax - s.employeeNi - s.pensionEmployee - 50) * 100) / 100);
  });
});
