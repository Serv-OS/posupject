// Gathers one pay month: who is in it, which hours, days off and claims it
// pays for, and what needs looking at first. The sums are in ukPay.js.
import { TAX_YEARS, NI_LETTERS, addDays, averageWeekFrom, leaveDates, minimumWage, payslip, paydayFor, readTaxCode, runTotals, sickSpells, taxPeriod, weekday, MON_FRI, niLetterFor } from './ukPay.js';
import { dutiesStart, joinsNow, pensionState } from './pension.js';
import { longDate } from '../../supabase/functions/_shared/pension.js';
import { bankHolidays } from '../../supabase/functions/_shared/bankDays.js';
export { bankHolidays };

const r2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const days = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The owner, and editors the owner switched on. The database checks it too. */
export const canSeePay = (p) => p?.role === 'owner' || (p?.role === 'editor' && !!p?.pay_access);

/** The pay month a date is in. Starting on the 27th, January is 27 December to 26 January. */
export function periodFor(date, startDay, payday) {
  let [y, m, d] = date.split('-').map(Number);
  if (startDay > 1 && d >= startDay) { m += 1; if (m > 12) { m = 1; y += 1; } }
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  const start = startDay === 1 ? `${y}-${pad(m)}-01` : `${py}-${pad(pm)}-${pad(startDay)}`;
  const end = startDay === 1 ? `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}` : `${y}-${pad(m)}-${pad(startDay - 1)}`;
  const pay = paydayFor(y, m, payday, bankHolidays(y));
  return { start, end, payday: pay, name: new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }), ...taxPeriod(pay) };
}
/** The tax year of someone's first payday here. Their P45 and tax code go by this, not by the day they start. */
export function firstPayYear(start, runs, startDay, payday) {
  if (!start) return null;
  const p = periodFor(start, startDay, payday), last = (runs || []).filter(r => r.status === 'approved').map(r => r.period_end).sort().pop();
  return Math.max(Math.min(...Object.keys(TAX_YEARS).map(Number)), (last && last >= p.end ? periodFor(addDays(last, 1), startDay, payday) : p).year);
}
/** The month to work on: the open one, else the first one nobody has approved.
 *  A missed month is never skipped while someone was employed in it. */
export function currentPeriod(runs, today, startDay, payday, people = []) {
  const open = runs.filter(r => r.status === 'draft').sort((a, b) => a.period_end.localeCompare(b.period_end))[0], at = (d) => periodFor(d, startDay, payday);
  if (open) return at(open.period_end);
  const now = at(today), last = runs.filter(r => r.status === 'approved').map(r => r.period_end).sort().pop();
  const on = people.filter(p => p.active && p.pay_from), first = on.map(p => p.pay_from).sort()[0];
  let p = last ? at(addDays(last, 1)) : first && first < today ? at(first) : now;
  while (p.end < now.start && !on.some(x => x.pay_from <= p.end && (!x.leave_on || x.leave_on >= p.start))) p = at(addDays(p.end, 1));
  return p;
}

/** Tax weeks left, counting the one they were made a director in. */
export function directorWeeks(from, taxYear) {
  const start = `${taxYear}-04-06`;
  return !from || from <= start ? 52 : Math.max(1, 53 - Math.min(52, Math.floor(days(start, from) / 7) + 1));
}

/** Average hours a week over the last 52 weeks worked, going back 104 at most. */
export function averageWeekHours(punches, before) {
  const sunday = (d) => addDays(d, -(weekday(d) % 7)), stop = sunday(before), weeks = new Map();
  for (const x of punches) {
    const w = sunday(x.business_date);
    if (w < stop && w >= addDays(stop, -728) && x.worked_minutes > 0) weeks.set(w, (weeks.get(w) || 0) + x.worked_minutes / 60);
  }
  const use = [...weeks.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 52).map(x => x[1]);
  return use.length ? use.reduce((s, v) => s + v, 0) / use.length : 0;
}

const workingDays = (from, to, work) => (from > to ? 0 : leaveDates({ start_date: from, end_date: to }, work).length);

/** What comes off or on by itself this month. A loan stops once it is paid
 *  back: what is left is worked out from the payslips already approved. */
export function regularsDue(person, period, before = [], skip = []) {
  return (person.regulars || []).filter(g => g.from <= period.end && (!g.until || g.until >= period.start)).map(g => {
    const had = r2(before.reduce((s, x) => s + (x.detail?.regulars || []).filter(y => y.id === g.id).reduce((n, y) => n + Math.abs(Number(y.amount)), 0), 0));
    const left = g.total ? Math.max(0, r2(g.total - had)) : null, skipped = skip.includes(g.id);
    const now = skipped ? 0 : left == null ? Math.abs(g.amount) : Math.min(Math.abs(g.amount), left);
    return { ...g, left, skipped, now: r2(Math.sign(g.amount) * now), note: left == null ? '' : `£${(left - now).toFixed(2)} left after this` };
  });
}

/** One person's month. Returns the payslip, what it pays for, and what to check.
 *  stop: cannot be approved until fixed. check: worth a look. */
export function personMonth(person, period, ctx) {
  const { profile = {}, punches = [], leave = [], expenses = [], paid = new Set(), slips = [], extras = [], adjust = {}, pension = [], start = null } = ctx;
  const stop = [], check = [], items = [], work = profile.work_days?.length ? profile.work_days : MON_FRI;
  const id = person.user_id, hourly = person.pay_type === 'hourly', perWeek = work.length, weekly = Number(person.weekly_hours || 0);
  const from = person.pay_from, to = person.leave_on && person.leave_on < period.end ? person.leave_on : period.end;
  if (!from) stop.push('Add the first day ServOS pays them from.');
  if (!(Number(hourly ? person.hourly_rate : person.annual_salary) > 0)) stop.push(hourly ? 'Add the hourly rate.' : 'Add the salary.');
  if (!readTaxCode(person.tax_code)) stop.push('The tax code is not one HMRC uses.');
  if (!NI_LETTERS[person.ni_letter]) stop.push('The National Insurance letter is not one set up here.');
  if (!person.dob) stop.push('Add the date of birth. HMRC and the pension both need it.');
  if (!TAX_YEARS[period.year]) stop.push(`The ${period.year} to ${period.year + 1} tax figures are not loaded yet.`);
  if (stop.length) return { person, slip: null, items, stop, check };

  const usual = niLetterFor(person.dob, period.payday);
  if (['A', 'M', 'C'].includes(person.ni_letter) && person.ni_letter !== usual) check.push(`The National Insurance letter should be ${usual}, not ${person.ni_letter}: ${{ M: 'they are under 21 on payday', C: 'they have reached State Pension age', A: 'they are 21 or over, and under State Pension age' }[usual]}.`);
  if (from < period.start && !slips.some(x => x.user_id === id) && (ctx.runs || []).some(r => r.status === 'approved' && r.period_end >= from)) check.push('They started in a month that is already approved. Add the missed pay for it here.');

  const mine = punches.filter(x => x.user_id === id && x.business_date >= from && x.business_date <= to);
  const due = mine.filter(x => x.status === 'approved' && !paid.has(`hours:${x.id}`));
  if (hourly) for (const x of due) items.push({ kind: 'hours', ref: x.id });
  const waiting = mine.filter(x => !['approved', 'voided'].includes(x.status));
  if (hourly && waiting.length) check.push(`${plural(waiting.length, 'shift')} not approved yet, so not paid this month.`);

  const rows = leave.filter(x => x.user_id === id);
  if (rows.some(x => x.status === 'pending' && x.start_date <= to)) check.push('A time off request is waiting for a yes or no.');
  const off = { holiday: [], sick: [], unpaid: [] };
  for (const row of rows.filter(x => x.status === 'approved')) for (const d of leaveDates(row, work)) {
    if (d < from || d > to || paid.has(`leave:${row.id}:${d}`)) continue;
    off[row.type]?.push({ d, v: row.half_day ? 0.5 : 1, row }); items.push({ kind: 'leave', ref: `${row.id}:${d}` });
  }
  const sum = (list) => list.reduce((s, x) => s + x.v, 0), before = slips.filter(s => s.user_id === id).sort((a, b) => a.payday.localeCompare(b.payday));

  let averageWeek = 0, sickNow = sum(off.sick);
  if (sickNow) {
    const first = off.sick.map(x => x.d).sort()[0], spell = sickSpells(rows).find(s => s.start <= first && s.end >= first) || { start: first, rows: [] };
    const months = before.filter(s => s.payday < spell.start).slice(-2).map(s => s.gross);
    averageWeek = months.length ? averageWeekFrom(months) : hourly ? Number(person.hourly_rate) * weekly : Number(person.annual_salary) / 52;
    const had = before.reduce((s, x) => s + (x.detail?.sickDates || []).filter(d => d >= spell.start).length, 0);
    if (had + sickNow > 28 * perWeek) stop.push('Statutory Sick Pay stops after 28 weeks. Take the extra sick days off, or log them as unpaid.');
    for (const r of new Set(off.sick.map(x => x.row))) if (days(r.start_date, r.end_date) >= 7 && !r.fit_note) check.push('Off sick for more than 7 days: ask for the fit note.');
  }
  const yearStart = `${period.payday.slice(0, 4)}-01-01`;
  const fullUsed = before.filter(s => s.payday >= yearStart).reduce((s, x) => s + Number(x.detail?.fullSickDays || 0), 0);

  const claims = expenses.filter(x => x.status === 'approved' && x.paid_by !== 'company_card' && (x.currency || 'GBP') === 'GBP' && (x.reimburse_to_user_id || x.submitter_id) === id && Number(x.total) > 0 && !paid.has(`expense:${x.id}`) && !(adjust.later || []).includes(x.id));
  for (const x of claims) items.push({ kind: 'expense', ref: x.id });
  if (expenses.some(x => x.status === 'submitted' && x.paid_by !== 'company_card' && (x.reimburse_to_user_id || x.submitter_id) === id)) check.push('An expense claim is waiting to be approved.');

  const holidayStart = off.holiday.map(x => x.d).sort()[0];
  const average = hourly && person.hours_vary && holidayStart ? averageWeekHours(punches.filter(x => x.user_id === id && x.status === 'approved'), holidayStart) : 0;
  const ty = before.filter(s => s.tax_year === period.year), ytd = (k) => r2(ty.reduce((s, x) => s + Number(x[k] || 0), 0));
  const regulars = regularsDue(person, period, before, adjust.skip), all = [...regulars.filter(g => g.now).map(g => ({ label: g.label, amount: g.now, taxed: g.taxed, note: g.note })), ...extras];
  // Once a director, the yearly sums stay until 5 April, even if they stop being one.
  const led = ty.find(s => s.detail?.director), director = !!person.director || !!led, directorFrom = (person.director ? person.director_from : led?.detail.directorFrom) || null;
  // What was written down after this payday belongs to the next one.
  const was = pensionState(before.filter(s => s.payday < period.payday), pension.filter(e => e.user_id === id && !(['opted_out', 'stopped'].includes(e.kind) && e.on_date > period.payday)));
  const back = was.owed && from <= to ? was.owed : null;
  let slip, joins = null;
  try {
    const sums = (in_pension) => payslip({ ...person, director, work_days: work, in_pension, director_weeks: directorWeeks(directorFrom, period.year) }, {
      payday: period.payday, periodDays: workingDays(period.start, period.end, work),
      employedDays: workingDays(from > period.start ? from : period.start, to, work),
      hours: !hourly ? 0 : adjust.hours != null ? Number(adjust.hours) : r2(due.reduce((s, x) => s + Number(x.worked_minutes || 0), 0) / 60),
      basic: hourly ? null : adjust.basic ?? null, why: adjust.why || '',
      holidayDays: sum(off.holiday), sickDays: sickNow, unpaidDays: sum(off.unpaid), averageWeek, averageDayHours: average / perWeek,
      fullSickDays: Math.max(0, Number(person.full_sick_days || 0) - fullUsed), extras: all, expenses: r2(claims.reduce((s, x) => s + Number(x.total), 0)), pensionBack: back,
    }, { pay: ytd('gross'), tax: ytd('tax'), employeeNi: ytd('employee_ni'), employerNi: ytd('employer_ni') }, person.p45_year === period.year ? { pay: person.p45_pay, tax: person.p45_tax } : {});
    slip = sums(was.in);
    joins = joinsNow({ person, state: was, gross: slip.gross, payday: period.payday, prev: before.filter(s => s.payday < period.payday).at(-1), start: start || person.pay_from });
    if (joins) slip = sums(true);
  } catch (e) { stop.push(e.message); return { person, slip: null, items, stop, check }; }

  if (joins) { slip.pensionJoin = joins; check.push(joins.type === 'AE' ? `The law puts them in the pension from ${longDate(joins.date)}: 5% from them, 3% from us.` : `They asked to join the pension, so they are in from ${longDate(joins.date)}.`); }
  if (slip.pensionBack) { slip.pensionBack.join = back.join; check.push(`They opted out of the pension, so this pays back the £${back.employee.toFixed(2)} taken from them.`); }
  slip.regulars = regulars.filter(g => g.now).map(g => ({ id: g.id, amount: g.now })); slip.adjust = adjust; slip.message = adjust.message || '';
  slip.sickDates = off.sick.map(x => x.d); slip.holidayDates = off.holiday.map(x => x.d);
  const e = ctx.employer || {};
  slip.print = { employer: e.legal_name || 'SERVOS APP LIMITED', payeRef: e.paye_reference || '', name: person.legal_name || profile.display_name || '', ni: person.ni_number || '', start: period.start, end: period.end, payday: period.payday, month: period.name };
  slip.taxCode = person.tax_code; slip.niLetter = person.ni_letter; slip.director = director; slip.directorFrom = directorFrom; slip.loanPlan = person.student_loan || null;
  slip.ytd = { pay: r2(ytd('gross') + slip.gross), tax: r2(ytd('tax') + slip.tax), ni: r2(ytd('employee_ni') + slip.employeeNi), pension: Math.max(0, r2(ytd('pension_employee') + slip.pensionEmployee)) };
  const wage = hourly ? Number(person.hourly_rate) : weekly ? Number(person.annual_salary) / (52 * weekly) : 0, min = minimumWage(person.dob, period.start);
  if (min && wage < min && !person.director) stop.push(`£${(Math.floor(wage * 100 + 1e-6) / 100).toFixed(2)} an hour is under the minimum wage of £${min.toFixed(2)}.`);
  const beforeTax = -all.filter(x => x.taxed !== false && x.amount < 0).reduce((s, x) => s + Number(x.amount), 0), monthHours = hourly ? slip.hours : weekly * 52 / 12;
  if (min && beforeTax && monthHours && !person.director && wage >= min && wage - beforeTax / monthHours < min) check.push('What is taken off before tax brings them under the minimum wage. That is only allowed for unpaid time.');
  if (slip.net < 0) stop.push('More is taken off than they earned.');
  if (!person.ni_number) check.push('No National Insurance number yet.');
  if (!person.sort_code || !person.account_number) check.push('No bank details to pay them to.');
  if (hourly && !slip.hours && !sum(off.holiday) && !sickNow) check.push('No approved hours this month.');
  return { person, slip, items, stop, check };
}

export const allowanceLeft = (runs, year, claiming) => (!claiming || !TAX_YEARS[year] ? 0
  : r2(TAX_YEARS[year].allowance - runs.filter(r => r.status === 'approved' && r.tax_year === year).reduce((s, r) => s + Number(r.allowance || 0), 0)));

/** Everyone's month. ctx.extras is { user_id: [...] }. */
export function buildMonth(period, people, ctx) {
  ctx = { ...ctx, start: dutiesStart(people) };
  const rows = people.filter(p => p.active && (!p.pay_from || p.pay_from <= period.end) && (!p.leave_on || p.leave_on >= period.start))
    .map(p => personMonth(p, period, { ...ctx, profile: ctx.profiles.find(x => x.id === p.user_id), extras: ctx.extras?.[p.user_id] || [], adjust: ctx.adjust?.[p.user_id] || {} }));
  return { rows, totals: runTotals(rows.filter(r => r.slip).map(r => r.slip), { allowanceLeft: allowanceLeft(ctx.runs || [], period.year, ctx.claiming) }), stopped: rows.some(r => r.stop.length) };
}

/** A worked out month as it is saved. */
export const slipRow = ({ person, slip, items }, extras = []) => ({
  user_id: person.user_id, gross: slip.gross, tax: slip.tax, employee_ni: slip.employeeNi, employer_ni: slip.employerNi, loans: r2(slip.loan + slip.pgLoan),
  pension_employee: slip.pensionEmployee, pension_employer: slip.pensionEmployer, after_tax: r2(slip.after.reduce((s, x) => s + x.amount, 0)),
  net: slip.net, expenses: slip.expenses, to_pay: slip.toPay, detail: slip, extras, items,
});

/** Someone who cannot be worked out yet, kept so what was typed in is not lost. */
export const emptyRow = (userId, extras, adjust = {}) => ({ user_id: userId, gross: 0, tax: 0, employee_ni: 0, employer_ni: 0, loans: 0, pension_employee: 0, pension_employer: 0, after_tax: 0, net: 0, expenses: 0, to_pay: 0, detail: { adjust }, extras, items: [] });

/** The bank lines that could be this payslip: the same amount, near payday. */
export const payLines = (slip, lines, payday) => lines.filter(t => !t.reconciled && (t.currency || 'GBP') === 'GBP' && Math.abs(Number(t.amount) + Number(slip.to_pay)) < 0.005 && Math.abs(days(payday, t.booking_date)) <= 10);

/** When to pay HMRC and the pension: the 22nd after the tax month, and of the month after payday. */
export function payBy(period) {
  const at = (y, m) => `${m > 12 ? y + 1 : y}-${pad(m > 12 ? m - 12 : m)}-22`;
  const [y, m] = period.payday.split('-').map(Number);
  return { hmrc: at(period.year, period.month + 4), pension: at(y, m + 1) };
}

export const taxYearNow = (today = new Date().toISOString().slice(0, 10)) => taxPeriod(today).year;
