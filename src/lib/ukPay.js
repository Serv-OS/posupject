// UK pay, worked out the way HMRC's own software specs say. Nothing here
// touches the database or the screen. Money in and out is pounds; inside it is
// whole pence, so a penny is never lost to floating point.
//
// Sources (read 1 Jan 2027):
//  * Tax: HMRC "Specification for PAYE Tax Table Routines" v24.0, Feb 2026
//  * NI: HMRC "NI contributions guidance for software developers" 2026 to 2027
//  * Student loans: HMRC "Collection of student loans from 6 April 2026"
//  * Holiday, sick pay, pension, minimum wage: GOV.UK and The Pensions Regulator

import { BANDS } from '../../supabase/functions/_shared/pension.js';

const p = (pounds) => Math.round(Number(pounds || 0) * 100);
const gbp = (pence) => pence / 100;
const r2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

// One entry per tax year, keyed by the year it starts in. A year that is not
// here cannot be run: better a clear stop than last year's figures.
export const TAX_YEARS = {
  2026: {
    label: '2026 to 2027',
    // bands: [top of band a year (over the free pay), rate %]; last has no top
    tax: {
      '': { bands: [[37700, 20], [125140, 40], [null, 45]], basic: 0 },
      C: { bands: [[37700, 20], [125140, 40], [null, 45]], basic: 0 },
      S: { bands: [[3967, 19], [16956, 20], [31092, 21], [62430, 42], [125140, 45], [null, 48]], basic: 1 },
    },
    ni: {
      month: { st: 417, lel: 559, pt: 1048, uel: 4189 },
      year: { st: 5000, lel: 6708, pt: 12570, uel: 50270 },
      week: { st: 96, lel: 129, pt: 242, uel: 967 },
    },
    allowance: 10500,
    loans: { 1: [26900, 9], 2: [29385, 9], 4: [33795, 9], 5: [25000, 9], pg: [21000, 6] },
    pension: BANDS[2026],
    ssp: { week: 123.25, share: 80 },
    defaultCode: '1257L',
  },
};

// ── Dates ───────────────────────────────────────────────────────────────────
const ymd = (s) => String(s).slice(0, 10).split('-').map(Number);
const utc = (s) => { const [y, m, d] = ymd(s); return Date.UTC(y, m - 1, d); };
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (s, n) => isoOf(utc(s) + n * 86400000);
/** Monday 1 to Sunday 7. */
export const weekday = (s) => ((new Date(utc(s)).getUTCDay() + 6) % 7) + 1;

/** Which tax year and month a payday falls in. Month 1 is 6 April to 5 May. */
export function taxPeriod(payday) {
  const [y, m, d] = ymd(payday);
  const started = m > 4 || (m === 4 && d >= 6);
  const mm = d >= 6 ? m : m - 1;                       // the month whose 6th has passed
  return { year: started ? y : y - 1, month: ((mm - 4 + 12) % 12) + 1 };
}

/** Payday for a month: the chosen day, or the last working day before it. */
export function paydayFor(year, month, day, closed = []) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  let s = `${year}-${String(month).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
  while (weekday(s) > 5 || closed.includes(s)) s = addDays(s, -1);
  return s;
}

export function ageOn(dob, on) {
  const [y, m, d] = ymd(dob), [Y, M, D] = ymd(on);
  return Y - y - (M < m || (M === m && D < d) ? 1 : 0);
}

/** The day someone reaches State Pension age. It goes from 66 to 67 a month at a
 *  time for birthdays from 6 April 1960 to 5 March 1961 (Pensions Act 2014). */
export function pensionDate(dob) {
  const [y, m, d] = ymd(dob), band = (y - 1960) * 12 + (m - 4) + (d >= 6 ? 1 : 0), add = 66 * 12 + Math.max(0, Math.min(12, band));
  const n = y * 12 + (m - 1) + add, Y = Math.floor(n / 12), M = n % 12, last = new Date(Date.UTC(Y, M + 1, 0)).getUTCDate();
  return new Date(Date.UTC(Y, M, Math.min(d, last))).toISOString().slice(0, 10);
}
/** The usual National Insurance letter on a payday: M under 21, C from State Pension age, else A. */
export const niLetterFor = (dob, payday) => (!dob ? 'A' : ageOn(dob, payday) < 21 ? 'M' : payday >= pensionDate(dob) ? 'C' : 'A');

// ── Income tax ──────────────────────────────────────────────────────────────
/** 'S1257L', 'K475', 'BR', 'D0', 'NT', '0T', '1257L M1' into its parts, or null. */
export function readTaxCode(raw) {
  let s = String(raw || '').toUpperCase().replace(/\s+/g, '');
  let month1 = false;
  const mark = s.match(/^(.*?)(W1M1|W1\/M1|M1|W1|X|NONCUM)$/);
  if (mark && mark[1]) { s = mark[1]; month1 = true; }
  if (s === 'NT') return { kind: 'none', nation: '', month1, text: s };
  const nation = /^[SC]/.test(s) ? s[0] : '';
  const c = nation ? s.slice(1) : s;
  if (c === 'BR') return { kind: 'flat', step: 0, nation, month1, text: s };
  const d = c.match(/^D([0-3])$/);
  if (d) {
    const step = Number(d[1]) + 1;
    return step > (nation === 'S' ? 4 : 2) ? null : { kind: 'flat', step, nation, month1, text: s };
  }
  const k = c.match(/^K([1-9]\d{0,5})$/);
  if (k) return { kind: 'k', number: Number(k[1]), nation, month1, text: s };
  const l = c.match(/^(\d{1,6})[LMNT]$/);
  return l ? { kind: 'free', number: Number(l[1]), nation, month1, text: s } : null;
}

/** Free pay for one month, in pence. Codes over 500 are split, as HMRC does. */
export function monthFreePay(number) {
  if (!number) return 0;
  const q = Math.floor((number - 1) / 500), rest = ((number - 1) % 500) + 1;
  return Math.ceil(((rest * 10 + 9) * 100) / 12) + q * 41667;
}

// Tax on a whole number of pounds, in pence. n = months of bands used.
// Thresholds are cut (not rounded) to 4 decimal places, the answer to the penny.
// The band is picked on the exact pay, the tax is on whole pounds.
function bandTax(exact, n, set) {
  const pounds = Math.floor(exact / 100);
  let below = 0, taxBelow = 0;                          // both in 1/10000 of a pound
  let yearTax = 0, prev = 0;
  for (const [top, rate] of set.bands) {
    const cut = top === null ? Infinity : Math.floor((top * n * 10000) / 12);
    if (top === null || exact <= Math.ceil(cut / 10000) * 100) {
      return Math.floor((taxBelow + Math.floor(((pounds * 10000 - below) * rate) / 100)) / 100);
    }
    yearTax += (top - prev) * rate;                     // in pence
    prev = top; below = cut; taxBelow = Math.floor((yearTax * n * 100) / 12);
  }
  return 0;
}

/**
 * Tax for one monthly payment. payBefore and taxBefore are this tax year so
 * far, including a P45 from another job. A minus answer is a refund.
 */
export function monthTax({ code, pay, month, payBefore = 0, taxBefore = 0, year = 2026 }) {
  const t = readTaxCode(code), Y = TAX_YEARS[year];
  if (!t) throw new Error(`Tax code ${code || '(empty)'} is not one HMRC uses.`);
  if (!Y) throw new Error(`The ${year} to ${year + 1} tax figures are not loaded.`);
  if (t.kind === 'none') return t.month1 ? 0 : gbp(0 - p(taxBefore));
  const now = p(pay), set = Y.tax[t.nation];
  const n = t.month1 ? 1 : month;
  const gross = t.month1 ? now : p(payBefore) + now;
  const before = t.month1 ? 0 : p(taxBefore);
  let due;
  if (t.kind === 'flat') {
    due = Math.floor((Math.max(0, Math.floor(gross / 100)) * 100 * set.bands[set.basic + t.step][1]) / 100);
  } else {
    const free = monthFreePay(t.number) * n * (t.kind === 'k' ? -1 : 1);
    due = gross - free <= 0 ? 0 : bandTax(gross - free, n, set);
  }
  // Never more than half of this month's pay.
  return gbp(Math.min(due - before, Math.max(0, Math.floor(now / 2))));
}

// ── National Insurance ──────────────────────────────────────────────────────
// Rates in hundredths of a percent: [employee to UEL, employee above, employer to UEL, employer above]
export const NI_LETTERS = {
  A: [800, 200, 1500, 1500], B: [185, 200, 1500, 1500], C: [0, 0, 1500, 1500], J: [200, 200, 1500, 1500],
  H: [800, 200, 0, 1500], M: [800, 200, 0, 1500], V: [800, 200, 0, 1500], Z: [200, 200, 0, 1500], X: [0, 0, 0, 0],
};
// "Any amount of a halfpenny or less shall be disregarded", looking only at the
// third decimal place: 5 or less goes down, 6 or more goes up.
const niPenny = (pence, rate) => { const t = Math.floor((pence * rate) / 1000); return Math.floor(t / 10) + (t % 10 >= 6 ? 1 : 0); };
const niOn = (pay, lim, letter) => {
  const R = NI_LETTERS[letter];
  if (!R) throw new Error(`National Insurance letter ${letter || '(empty)'} is not set up here.`);
  const g = p(pay), pt = lim.pt * 100, st = lim.st * 100, uel = lim.uel * 100;
  const upTo = (from) => Math.max(0, Math.min(g, uel) - from), over = Math.max(0, g - uel);
  return { employee: niPenny(upTo(pt), R[0]) + niPenny(over, R[1]), employer: niPenny(upTo(st), R[2]) + niPenny(over, R[3]) };
};
const inPounds = (x) => ({ employee: gbp(x.employee), employer: gbp(x.employer) });

/** One pay period of an ordinary employee. */
export const employeeNi = ({ pay, letter = 'A', year = 2026, period = 'month' }) => inPounds(niOn(pay, TAX_YEARS[year].ni[period], letter));

/** A director's year so far, less what has been taken already. weeks = tax
 *  weeks left from the week they were appointed, for a first part year. */
export function directorNi({ pay, payBefore = 0, employeeBefore = 0, employerBefore = 0, letter = 'A', year = 2026, weeks = 52 }) {
  const N = TAX_YEARS[year].ni, w = Math.min(52, Math.max(1, weeks));
  const part = (v) => (w === 52 ? v : w === 1 ? Math.round(v / 52) : Math.ceil((v * w) / 52));
  const lim = { st: part(N.year.st), pt: part(N.year.pt), uel: part(N.year.uel) };
  const due = niOn(r2(payBefore + pay), lim, letter);
  return inPounds({ employee: due.employee - p(employeeBefore), employer: due.employer - p(employerBefore) });
}

// ── Student loans ───────────────────────────────────────────────────────────
/** Whole pounds on what is over the month's limit. */
export function loanFor(plan, pay, year = 2026) {
  const L = TAX_YEARS[year].loans[plan];
  if (!L) return 0;
  const limit = Math.floor((L[0] * 100) / 12);
  return Math.max(0, Math.floor(((p(pay) - limit) * L[1]) / 10000));
}

// ── Pension (relief at source, as Nest does it) ─────────────────────────────
// Staff 5% and employer 3% of the slice between the lower and upper limits.
// 4% leaves their pay; the government adds the last 1%.
export function pensionFor(pay, { employeePct = 5, employerPct = 3, year = 2026 } = {}) {
  const P = TAX_YEARS[year].pension;
  if (p(pay) < P.lower * 100) return { earnings: 0, employee: 0, relief: 0, employer: 0 };
  const e = Math.min(p(pay), P.upper * 100) - P.lower * 100;
  return { earnings: gbp(e), employee: gbp(Math.round((e * employeePct * 80) / 10000)),
    relief: gbp(Math.round((e * employeePct * 20) / 10000)), employer: gbp(Math.round((e * employerPct) / 100)) };
}

/** What the law says about this person's pension this month. */
export function pensionDuty({ dob, pay, payday, year = 2026 }) {
  if (!dob) return 'unknown';
  const a = ageOn(dob, payday), P = TAX_YEARS[year].pension;
  if (a >= 22 && payday < pensionDate(dob) && Number(pay) > P.trigger) return 'must_join';
  return a >= 16 && a < 75 ? 'can_ask' : 'none';
}

// ── Minimum wage ────────────────────────────────────────────────────────────
const MIN_WAGE = [['2027-04-01', 13.21, 11.27, 8.31], ['2026-04-01', 12.71, 10.85, 8.00]];
export function minimumWage(dob, on) {
  const row = MIN_WAGE.find(r => on >= r[0]);
  if (!row) return null;
  const a = dob ? ageOn(dob, on) : 21;
  return a >= 21 ? row[1] : a >= 18 ? row[2] : row[3];
}

// ── Days off ────────────────────────────────────────────────────────────────
export const MON_FRI = [1, 2, 3, 4, 5];
/** The days a request really uses: their working days, not the weekend. */
export function leaveDates(row, workDays = MON_FRI) {
  const out = [], days = workDays?.length ? workDays : MON_FRI;
  for (let d = row.start_date; d <= row.end_date; d = addDays(d, 1)) if (days.includes(weekday(d))) out.push(d);
  return out;
}
export const leaveDays = (row, workDays) => leaveDates(row, workDays).length * (row.half_day ? 0.5 : 1);

/** Holiday for the year, less in the year they start: a twelfth a month, up to the next half day. */
export function entitlementFor(full, startDate, year) {
  const all = Number(full ?? 28);
  if (!startDate || Number(startDate.slice(0, 4)) < year) return all;
  if (Number(startDate.slice(0, 4)) > year) return 0;
  const months = 13 - Number(startDate.slice(5, 7));
  return Math.min(all, Math.ceil(Math.round((all * months * 1000) / 12) / 500) / 2);
}

/** Holiday balance for a calendar year. Each day counts in the year it falls in. */
export function holidayBalance(rows, { entitlement = 28, startDate = null, workDays = MON_FRI, today, year }) {
  const y = year || Number(today.slice(0, 4));
  let taken = 0, booked = 0, asked = 0;
  for (const r of rows || []) {
    if (r.type !== 'holiday' || r.status === 'denied') continue;
    for (const d of leaveDates(r, workDays)) {
      if (Number(d.slice(0, 4)) !== y) continue;
      const v = r.half_day ? 0.5 : 1;
      if (r.status === 'pending') asked += v; else if (d <= today) taken += v; else booked += v;
    }
  }
  const entitled = entitlementFor(entitlement, startDate, y);
  return { entitled, taken, booked, asked, remaining: entitled - taken - booked };
}

/** Sick rows that count as one spell: 8 weeks or less between them. */
export function sickSpells(rows) {
  const out = [];
  for (const r of [...(rows || [])].filter(x => x.type === 'sick' && x.status === 'approved').sort((a, b) => a.start_date.localeCompare(b.start_date))) {
    const last = out[out.length - 1];
    if (last && utc(r.start_date) - utc(last.end) <= 57 * 86400000) { last.rows.push(r); if (r.end_date > last.end) last.end = r.end_date; }
    else out.push({ start: r.start_date, end: r.end_date, rows: [r] });
  }
  return out;
}

/** Statutory Sick Pay for some days: the lower of the flat rate and 80% of average weekly pay. */
export function sickPay({ days, averageWeek, daysAWeek = 5, year = 2026 }) {
  const S = TAX_YEARS[year].ssp;
  const week = Math.min(S.week, (Number(averageWeek || 0) * S.share) / 100);
  return Math.floor(((week * 100) / daysAWeek) * days + 1e-6) / 100;
}
/** Average weekly pay from monthly pay: months added up, times 12, over 52, per month. */
export const averageWeekFrom = (months) => (months.length ? (months.reduce((s, v) => s + Number(v), 0) / months.length) * 12 / 52 : 0);

// ── One person's month ──────────────────────────────────────────────────────
/**
 * person: pay_type salary|hourly, annual_salary, hourly_rate, weekly_hours, work_days,
 *   tax_code, ni_letter, student_loan, postgrad_loan, director, director_weeks, in_pension
 * month: { payday, periodDays, employedDays, hours, holidayDays, sickDays, unpaidDays, averageWeek,
 *   averageDayHours, fullSickDays, extras:[{label, amount, taxed}], expenses,
 *   pensionBack: { employee, employer }, paid back because they left in the first month }
 * before: this tax year so far, here: { pay, tax, employeeNi, employerNi }, and p45: { pay, tax }
 */
export function payslip(person, month, before = {}, p45 = {}) {
  const { year, month: taxMonth } = taxPeriod(month.payday);
  if (!TAX_YEARS[year]) throw new Error(`The ${year} to ${year + 1} tax figures are not loaded yet, so this month cannot be worked out.`);
  const perWeek = (person.work_days?.length || 5), lines = [];
  const add = (label, amount, note) => { if (r2(amount) !== 0) lines.push({ label, amount: r2(amount), note }); };
  const full = Math.min(Number(month.sickDays || 0), Number(month.fullSickDays || 0)), sick = Number(month.sickDays || 0) - full, off = Number(month.unpaidDays || 0), hol = Number(month.holidayDays || 0);
  let dayPay;
  if (person.pay_type === 'salary') {
    const whole = Number(person.annual_salary || 0) / 12;
    dayPay = Number(person.annual_salary || 0) / (52 * perWeek);
    const share = month.periodDays && month.employedDays < month.periodDays ? month.employedDays / month.periodDays : 1;
    if (month.basic != null) add('Salary this month', month.basic, month.why);
    else add('Salary', whole * share, share < 1 ? `${month.employedDays} of ${month.periodDays} working days` : hol ? `includes ${hol} holiday ${hol === 1 ? 'day' : 'days'}` : '');
    if (off) add('Unpaid leave', -dayPay * off, `${off} ${off === 1 ? 'day' : 'days'}`);
    if (sick) add('Sick days, normal pay taken off', -dayPay * sick, `${sick} ${sick === 1 ? 'day' : 'days'}`);
  } else {
    const rate = Number(person.hourly_rate || 0), dayHours = Number(month.averageDayHours || 0) || Number(person.weekly_hours || 0) / perWeek;
    dayPay = rate * dayHours;
    add('Hours worked', rate * Number(month.hours || 0), `${r2(month.hours)} hours at £${rate.toFixed(2)}${month.why ? `. ${month.why}` : ''}`);
    if (hol) add('Holiday pay', dayPay * hol, `${hol} ${hol === 1 ? 'day' : 'days'} of ${r2(dayHours)} hours`);
    if (full) add('Sick pay, full', dayPay * full, `${full} ${full === 1 ? 'day' : 'days'}`);
  }
  const ssp = sick ? sickPay({ days: sick, averageWeek: month.averageWeek, daysAWeek: perWeek, year }) : 0;
  add('Statutory Sick Pay', ssp, `${sick} ${sick === 1 ? 'day' : 'days'}`);
  for (const x of month.extras || []) if (x.taxed !== false) add(x.label || 'Extra pay', x.amount, x.note);

  const gross = r2(lines.reduce((s, l) => s + l.amount, 0));
  if (gross < 0) throw new Error('The pay comes to less than nothing. Check the days off and the extras.');
  const tax = monthTax({ code: person.tax_code, pay: gross, month: taxMonth, year,
    payBefore: r2(Number(before.pay || 0) + Number(p45.pay || 0)), taxBefore: r2(Number(before.tax || 0) + Number(p45.tax || 0)) });
  const ni = person.director
    ? directorNi({ pay: gross, payBefore: before.pay, employeeBefore: before.employeeNi, employerBefore: before.employerNi, letter: person.ni_letter, year, weeks: person.director_weeks || 52 })
    : employeeNi({ pay: gross, letter: person.ni_letter, year });
  const loan = loanFor(person.student_loan, gross, year), pgLoan = person.postgrad_loan ? loanFor('pg', gross, year) : 0;
  const pension = person.in_pension ? pensionFor(gross, { year }) : { earnings: 0, employee: 0, relief: 0, employer: 0 };
  const back = { employee: r2(month.pensionBack?.employee), employer: r2(month.pensionBack?.employer) };
  const after = (month.extras || []).filter(x => x.taxed === false).map(x => ({ label: x.label || 'Taken off', amount: r2(x.amount), note: x.note }));
  const expenses = r2(month.expenses || 0);
  const net = r2(gross - tax - ni.employee - loan - pgLoan - pension.employee + back.employee + after.reduce((s, x) => s + x.amount, 0));
  return { taxYear: year, taxMonth, lines, gross, tax, employeeNi: ni.employee, employerNi: ni.employer, loan, pgLoan, ssp,
    pensionEarnings: pension.earnings, pensionEmployee: r2(pension.employee - back.employee), pensionRelief: pension.relief, pensionEmployer: r2(pension.employer - back.employer),
    ...(back.employee || back.employer ? { pensionBack: back } : {}),
    after, net, expenses, toPay: r2(net + expenses), dayPay: r2(dayPay),
    hours: r2(month.hours || 0), holidayDays: hol, sickDays: sick + full, fullSickDays: full, unpaidDays: off };
}

/** The whole run: what goes to staff, HMRC and the pension, and what it costs. */
export function runTotals(slips, { allowanceLeft = 0 } = {}) {
  const sum = (k) => r2(slips.reduce((s, x) => s + Number(x[k] || 0), 0));
  const t = { people: slips.length, gross: sum('gross'), tax: sum('tax'), employeeNi: sum('employeeNi'), employerNi: sum('employerNi'),
    loans: r2(sum('loan') + sum('pgLoan')), pensionEmployee: sum('pensionEmployee'), pensionEmployer: sum('pensionEmployer'),
    net: sum('net'), expenses: sum('expenses'), toPay: sum('toPay') };
  t.allowance = Math.max(0, Math.min(t.employerNi, r2(allowanceLeft)));
  t.hmrc = r2(t.tax + t.employeeNi + t.loans + t.employerNi - t.allowance);
  // What Nest is owed. Money paid back to someone who left comes back from Nest on its own.
  t.pensionBack = r2(slips.reduce((s, x) => s + (x.pensionBack ? x.pensionBack.employee + x.pensionBack.employer : 0), 0));
  t.pension = r2(t.pensionEmployee + t.pensionEmployer + t.pensionBack);
  t.cost = r2(t.gross + t.employerNi - t.allowance + t.pensionEmployer);
  return t;
}
