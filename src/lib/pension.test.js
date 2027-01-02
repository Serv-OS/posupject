import { describe, it, expect } from 'vitest';
import { personMonth, buildMonth, periodFor, slipRow, payBy } from './payRun.js';
import { pensionState, joinsNow, delayFor, askStarts, joinFile, joinMissing, nestMonth, nestMissing, nestId, nestSource, nestText, pensionTasks, pensionPeople, declaration, workDaysBefore, dutiesStart, moneyDue, putIn, toJoin, nestLines } from './pension.js';
import { delayChoices, pensionLetter, letterHtml, taxMonthOf, plusMonths } from '../../supabase/functions/_shared/pension.js';
import { payReport } from '../../supabase/functions/_shared/rti.js';

const sam = { user_id: 's', active: true, payroll_no: 1, legal_name: 'Sam Example', first_names: 'Sam Lee', last_name: 'Example', title: 'Ms', gender: 'F', address: '1 High Street, Old Town, Leeds', postcode: 'LS1 4AB', pay_type: 'salary', annual_salary: 30000, weekly_hours: 40, tax_code: '1257L M1', ni_letter: 'A', dob: '1990-02-01', pay_from: '2026-12-27', ni_number: 'AB123456C', sort_code: '000000', account_number: '12345678' };
const jan = periodFor('2027-01-10', 27, 26), feb = periodFor('2027-02-10', 27, 26), mar = periodFor('2027-03-10', 27, 26);
const EMP = { pension_ref: 'EMP123456789', nest_source: 'My source', payday: 26 };
let n = 0; const ev = (kind, on_date, detail = {}, user_id = 's') => ({ id: `e${++n}`, user_id, kind, on_date, at: `${on_date}T12:00:00.${String(n).padStart(3, '0')}Z`, detail });
/** Runs months one after the other, as the screen would: each is approved before the next. */
function go(months, people, events = [], known = () => events) {
  const runs = [], slips = [], out = [];
  for (const p of months) {
    const run = { id: `r${p.month}`, status: 'approved', tax_year: p.year, tax_month: p.month, period_start: p.start, period_end: p.end, payday: p.payday, allowance: 0 };
    const m = buildMonth(p, people, { profiles: people.map(x => ({ id: x.user_id })), slips, runs, pension: known(p), employer: EMP });
    out.push(m); for (const r of m.rows) if (r.slip) slips.push({ ...slipRow(r), id: `${run.id}${r.person.user_id}`, run_id: run.id, payday: p.payday, period_end: p.end, tax_year: p.year, tax_month: p.month }); runs.push(run);
  }
  return { runs, slips, months: out, slip: (i, u = 's') => out[i].rows.find(r => r.person.user_id === u)?.slip };
}
const data = (g, people, events = [], x = {}) => ({ people, runs: g.runs, slips: g.slips, pension: events, pensionMonths: [], employer: EMP, lines: [], ...x });
const allIn = (g, j = '2027-01-06') => ev('nest_joined', '2027-01-29', { join: j, ni: true });

describe('going in', () => {
  it('the worked example in the plan: Sam, January 2027', () => {
    const g = go([jan], [{ ...sam, tax_code: '1257L' }]), s = g.slip(0);
    expect(s.pensionJoin).toEqual({ date: '2027-01-06', type: 'AE' });
    expect([s.pensionEarnings, s.pensionEmployee, s.pensionRelief, s.pensionEmployer, s.net]).toEqual([1980, 79.2, 19.8, 59.4, 2304.64]);
    expect(g.months[0].totals.pension).toBe(138.6);
  });
  it('stays in after that, without joining again', () => { const g = go([jan, feb, mar], [sam]); expect(g.slip(1).pensionEmployee).toBe(79.2); expect(g.slip(1).pensionJoin).toBeUndefined(); expect(g.slip(2).ytd.pension).toBe(237.6); });
  it('a low month is still in the pension, with nothing to put in', () => { const g = go([jan], [sam]); const low = personMonth({ ...sam, annual_salary: 5000, weekly_hours: 5 }, feb, { slips: g.slips }); expect(low.slip.pensionEmployee).toBe(0); });
  it('not a director, not under 22, not on £833 or less, not at State Pension age', () => {
    const not = (x) => expect(personMonth({ ...sam, ...x }, jan, {}).slip.pensionJoin).toBeUndefined();
    not({ director: true, director_from: '2024-01-01' }); not({ dob: '2005-01-27' }); not({ annual_salary: 9996, weekly_hours: 12 }); not({ dob: '1960-04-06', ni_letter: 'C' });
    expect(personMonth({ ...sam, annual_salary: 9996.12, weekly_hours: 12 }, jan, {}).slip.pensionJoin).toBeTruthy();
  });
  it('the day: their birthday, or their first day, when that is later', () => {
    expect(personMonth({ ...sam, dob: '2005-01-20' }, jan, {}).slip.pensionJoin.date).toBe('2027-01-20');
    expect(personMonth({ ...sam, pay_from: '2027-02-10' }, feb, {}).slip.pensionJoin.date).toBe('2027-02-10');
    const g = go([jan, feb], [{ ...sam, dob: '2005-01-30' }]); expect(g.slip(0).pensionJoin).toBeUndefined(); expect(g.slip(1).pensionJoin.date).toBe('2027-01-30');
  });
  it('the day the duties began is the first member of staff, not a director', () => expect(dutiesStart([{ pay_from: '2026-01-01', director: true }, sam, { pay_from: null }])).toBe('2026-12-27'));
});

describe('leaving', () => {
  const nest = ev('nest_joined', '2027-01-29', { join: '2027-01-06' }), left = ev('opted_out', '2027-02-10', { join: '2027-01-06' }), known = (p) => (p.month >= 11 ? [nest, left] : []);
  it('opted out: it all comes back on the next payday, once', () => {
    const g = go([jan, feb, mar], [sam], [], known), f = g.slip(1);
    expect([f.pensionEmployee, f.pensionEmployer]).toEqual([-79.2, -59.4]); expect(f.net).toBe(Math.round((f.gross - f.tax - f.employeeNi + 79.2) * 100) / 100);
    expect(f.ytd.pension).toBe(0); expect(g.months[1].totals.pension).toBe(0); expect(g.months[1].totals.pensionBack).toBe(138.6);
    expect([g.slip(2).pensionEmployee, g.slip(2).pensionBack]).toEqual([0, undefined]);
  });
  it('HMRC hears the minus figure, and nothing for the year', () => {
    const g = go([jan, feb], [sam], [], known), r = payReport({ employer: { payday: 26 }, run: g.runs[1], slips: g.slips, people: [{ ...sam, starter: 'A', starter_code: 'A' }], messages: [], today: '2027-02-26' });
    expect([r.people[0].period.pension, r.people[0].ytd.pension]).toEqual([-79.2, 0]);
  });
  it('opening January again after they left works it out as it was', () => { const r = personMonth(sam, jan, { slips: [], pension: [nest, left] }); expect(r.slip.pensionEmployee).toBe(79.2); expect(r.slip.pensionJoin.date).toBe('2027-01-06'); });
  it('a notice after payday waits for the next one', () => { const g = go([jan], [sam]), late = ev('opted_out', '2027-02-27', { join: '2027-01-06' }); expect(personMonth(sam, feb, { slips: g.slips, pension: [late] }).slip.pensionEmployee).toBe(79.2); });
  it('stopped later: no more comes out, and nothing comes back', () => { const g = go([jan, feb, mar], [sam], [], (p) => (p.month === 12 ? [ev('stopped', '2027-03-10', { join: '2027-01-06', told: 'us' })] : [])); expect([g.slip(1).pensionEmployee, g.slip(2).pensionEmployee, g.slip(2).pensionBack]).toEqual([79.2, 0, undefined]); });
  it('nobody is put back in by itself, but they can ask', () => {
    const g = go([jan, feb], [sam], [], known); expect(personMonth(sam, mar, { slips: g.slips, pension: [nest, left] }).slip.pensionJoin).toBeUndefined();
    const ask = ev('ask', '2027-03-01'); expect(personMonth(sam, mar, { slips: g.slips, pension: [nest, left, ask] }).slip.pensionJoin).toEqual({ date: '2027-03-06', type: 'OPTIN' });
  });
  it('asking back in the month the money comes back does both', () => {
    const ask = ev('ask', '2027-02-04'), l = ev('opted_out', '2027-02-02', { join: '2027-01-06' }), g = go([jan, feb], [sam], [], (p) => (p.month === 11 ? [l, { ...ask, at: '2027-02-04T13:00:00Z' }] : []));
    expect(g.slip(1).pensionBack).toMatchObject({ employee: 79.2, employer: 59.4 }); expect(g.slip(1).pensionEmployee).toBe(0); expect(putIn(g.slips[1])).toEqual({ employee: 79.2, employer: 59.4 }); expect(g.months[1].totals.pension).toBe(138.6);
    expect(pensionState(g.slips, [l, ask]).owed).toBeNull();
  });
  it('an old ask does not bring someone back after they leave', () => { const g = go([jan], [sam]); const st = pensionState(g.slips, [ev('ask', '2027-01-27'), ev('opted_out', '2027-02-10', { join: '2027-01-06' })]); expect(st.ask).toBeNull(); });
});

describe('asking, and waiting', () => {
  const low = { ...sam, annual_salary: 8400, weekly_hours: 10 };
  it('asking starts on the first day of the next tax month', () => {
    const ask = ev('ask', '2027-01-10'); expect(personMonth(low, jan, { pension: [ask] }).slip.pensionJoin).toBeUndefined();
    expect(personMonth(low, feb, { pension: [ask] }).slip.pensionJoin).toEqual({ date: '2027-02-06', type: 'OPTIN' });
    expect(personMonth({ ...low, annual_salary: 6000, weekly_hours: 8 }, feb, { pension: [ask] }).slip).toMatchObject({ pensionJoin: { type: 'WWQE' }, pensionEmployee: 0 });
  });
  it('the day shown to them is the day they go in', () => { expect(askStarts('2027-01-02', [])).toBe('2027-01-06'); expect(askStarts('2027-01-02', [{ payday: '2027-01-26' }])).toBe('2027-02-06'); expect(askStarts('2027-02-10', [{ payday: '2027-01-26' }])).toBe('2027-03-06'); });
  it('a director can ask too', () => expect(personMonth({ ...sam, director: true, director_from: '2024-01-01' }, feb, { pension: [ev('ask', '2027-01-10')] }).slip.pensionJoin.type).toBe('OPTIN'));
  it('the days to wait until are a 6th, three months at most', () => {
    expect(delayChoices({ start: '2026-12-27', today: '2027-01-02' })).toEqual(['2027-01-06', '2027-02-06', '2027-03-06']);
    expect(delayChoices({ start: '2026-12-27', today: '2027-02-09' })).toEqual([]);                    // too late for the letter
    expect(delayChoices({ start: '2026-12-27', lastPayday: '2027-01-26', today: '2027-02-10' })).toEqual(['2027-03-06', '2027-04-06', '2027-05-06']);
    expect(delayChoices({ start: '2026-12-27', delayed: '2027-02-06', today: '2027-01-10' })).toEqual([]); // no second wait on top of the first
  });
  it('held off, then looked at on the day, and no longer', () => {
    const wait = ev('delay', '2027-01-04', { until: '2027-03-06' }), g = go([jan, feb, mar], [sam], [], () => [wait]);
    expect([g.slip(0).pensionEmployee, g.slip(1).pensionEmployee, g.slip(2).pensionEmployee]).toEqual([0, 0, 79.2]); expect(g.slip(2).pensionJoin).toEqual({ date: '2027-03-06', type: 'AE' });
    expect(delayFor({ person: sam, state: pensionState(g.slips.slice(0, 1), [wait]), slips: g.slips.slice(0, 1), start: '2026-12-27', period: feb, today: '2027-02-10' })).toEqual([]);
  });
  it('asking ends the wait', () => expect(personMonth(sam, feb, { pension: [ev('delay', '2027-01-04', { until: '2027-03-06' }), ev('ask', '2027-01-20')] }).slip.pensionJoin).toEqual({ date: '2027-02-06', type: 'OPTIN' }));
  it('only offered before they are in', () => { const o = { person: sam, state: pensionState([], []), slips: [], start: '2026-12-27', period: jan, today: '2027-01-02' }; expect(delayFor(o)).toEqual(['2027-02-06', '2027-03-06']); const g = go([jan], [sam]); expect(delayFor({ ...o, state: pensionState(g.slips, []), slips: g.slips, period: feb })).toEqual([]); });
});

describe('the files for Nest', () => {
  it('the joining file, field by field', () => {
    const f = joinFile(EMP, [{ person: sam, email: 'sam@example.com', join: { date: '2027-01-06', type: 'AE' } }], '2027-01-29'), [h, row, t] = f.text.trim().split('\r\n');
    expect(h).toBe('H,EMP123456789,ME'); expect(t).toBe('T,1'); expect(row.split(',')).toHaveLength(25);
    expect(row).toBe('D,Ms,Sam,Lee,Example,1990-02-01,AB123456C,,,,1 High Street,Old Town,Leeds,,LS1 4AB,United Kingdom,,sam@example.com,F,Y,AE,,My source,2027-01-06,');
  });
  it('the money file, field by field', () => {
    const g = go([jan], [sam]), nest = allIn(g), m = nestMonth(g.runs[0], { people: [sam], slips: g.slips, events: [nest] }), [h, row, t] = m.file(EMP).text.trim().split('\r\n');
    expect(h).toBe('H,EMP123456789,CS,2027-02-05,My source,,Tax Monthly,,,2027-01-06,'); expect(row.split(',')).toHaveLength(21); expect(row.startsWith('D,Example,AB123456C,,1980.00,,59.40,79.20,,')).toBe(true); expect(t).toBe('T,1,4'); expect(m.total).toBe(138.6); expect(m.waiting).toEqual([]);
  });
  it('someone who opted out is left off, even for a month already paid', () => { const g = go([jan], [sam]); expect(nestMonth(g.runs[0], { people: [sam], slips: g.slips, events: [allIn(g), ev('opted_out', '2027-02-10', { join: '2027-01-06' })] }).rows).toEqual([]); });
  it('stopped and left are said once, low pay every time', () => {
    const stop = ev('stopped', '2027-02-10', { join: '2027-01-06', told: 'us' }), g = go([jan, feb, mar], [sam], [], (p) => (p.month >= 11 ? [stop] : [])), at = (i, e = stop, p = sam) => nestMonth(g.runs[i], { people: [p], slips: g.slips, events: [e] }).rows.map(r => r.reason);
    expect([at(0), at(1), at(2)]).toEqual([[''], [1], []]); expect(at(1, { ...stop, detail: { ...stop.detail, told: 'nest' } })).toEqual([]);
    const gone = { ...sam, leave_on: '2027-02-12' }, l = go([jan, feb, mar], [gone]), al = (i) => nestMonth(l.runs[i], { people: [gone], slips: l.slips, events: [] }).rows.map(r => [r.reason, r.employee > 0]); expect([al(0), al(1)]).toEqual([[['', true]], [[1, true]]]);
  });
  it('cleans what Nest will not take', () => { expect(nestText('Zoë O’Neill-Łoś, Jr.')).toBe("Zoe O'Neill-Los Jr."); expect(nestId('emp 123456789')).toBe('EMP123456789'); expect(nestId('EMP12')).toBeNull(); expect(nestSource('My, source')).toBeNull(); expect(nestMissing({})).toHaveLength(2); });
  it('says what is missing', () => { expect(joinMissing({ ...sam, title: null, address: 'Leeds' }, '')).toHaveLength(3); expect(joinMissing({ ...sam, title: 'Mr' }, 'a@b.c')[0]).toMatch(/matches/); expect(joinMissing(sam, 'a@b.c')).toEqual([]); });
});

describe('the dates', () => {
  it('lines up with the plan', () => { expect(moneyDue('2027-01-26')).toBe(payBy(jan).pension); expect(moneyDue('2027-12-24')).toBe('2028-01-22'); expect(workDaysBefore('2027-02-22', 16)).toBe('2027-01-29'); expect(taxMonthOf('2027-01-26')).toEqual({ from: '2027-01-06', to: '2027-02-05' }); expect(plusMonths('2026-11-30', 3)).toBe('2027-02-28'); });
  const kinds = (d, today, draft) => pensionTasks(d, { today, draft }).map(t => [t.kind, t.by]);
  it('after the first payday', () => {
    const g = go([jan], [sam]), d = data(g, [sam]);
    expect(kinds({ ...d, employer: {} }, '2027-01-26')).toEqual([['setup', '2027-01-29'], ['letter', '2027-02-07'], ['join', '2027-02-08'], ['money', '2027-02-15'], ['declare', '2027-05-26']]);
    const letter = ev('letter', '2027-01-27', { letter: 'joined', join: '2027-01-06' }); expect(kinds({ ...d, pension: [letter, allIn(g)] }, '2027-02-01')).toEqual([['money', '2027-02-15'], ['declare', '2027-05-26']]);
  });
  it('the bank line, then done', () => {
    const g = go([jan], [sam]), d = data(g, [sam], [ev('letter', '2027-01-27', { letter: 'joined', join: '2027-01-06' }), allIn(g)], { employer: { ...EMP, pension_declared_on: '2027-02-01' }, pensionMonths: [{ run_id: 'r10', sent_at: '2027-02-10T10:00:00Z', total: 138.6 }], lines: [] });
    expect(kinds(d, '2027-02-15')).toEqual([]); expect(kinds(d, '2027-02-23')).toEqual([['unpaid', '2027-02-22']]);
    expect(kinds({ ...d, lines: [{ id: 't', amount: -138.6, booking_date: '2027-02-18', reconciled: false }] }, '2027-02-18')).toEqual([['match', null]]);
    expect(kinds({ ...d, pensionMonths: [{ run_id: 'r10', sent_at: '2027-02-10', total: 138.6, paid_on: '2027-02-18' }] }, '2027-03-18')).toEqual([]);
  });
  it('someone who need not join is told they can', () => { const low = { ...sam, annual_salary: 8400, weekly_hours: 10 }, g = go([jan], [low]); expect(kinds(data(g, [low]), '2027-01-26')).toEqual([['letter', '2027-02-07'], ['declare', '2027-05-26']]); });
  it('a leaver who opted out is paid by hand', () => { const gone = { ...sam, leave_on: '2027-01-26' }, g = go([jan], [gone]), out = ev('opted_out', '2027-02-10', { join: '2027-01-06' }), t = pensionTasks(data(g, [gone], [out]), { today: '2027-02-11' }).find(x => x.kind === 'owed'); expect([t.owed.employee, t.by]).toEqual([79.2, '2027-03-10']); expect(pensionTasks(data(g, [gone], [out, ev('refund_paid', '2027-02-12', { join: '2027-01-06' })]), { today: '2027-02-13' }).some(x => x.kind === 'owed')).toBe(false); });
  it('the declaration counts', () => { const low = { ...sam, user_id: 'l', annual_salary: 8400, weekly_hours: 10 }, boss = { ...sam, user_id: 'b', director: true, director_from: '2024-01-01' }, g = go([jan], [sam, low, boss]), a = Object.fromEntries(declaration(data(g, [sam, low, boss]))); expect([a['Staff employed on that day'], a['Put into the pension automatically'], a['Not put in']]).toEqual(['2', '1', '1']); expect(pensionPeople(data(g, [sam]))).toHaveLength(1); });
});

describe('the letters', () => {
  const L = (x) => pensionLetter({ name: 'Sam', company: 'EXAMPLE LTD', today: '2027-01-27', ...x }).text;
  it('the joining letter has everything the law lists', () => { const t = L({ kind: 'joined', date: '2027-01-06' }); for (const x of ['have been put into', '6 January 2027', '4% is taken from your pay', 'tax relief', 'pays 3%', 'right to leave|RIGHT TO LEAVE', 'opt out in the first month', 'paid back to you', 'as if you had not joined', 'regulation 9\\(2\\)', 'form comes from Nest', 'signed by you', 'stop paying in', 'once in any 12 months', 'every three years', '£520', '£6,240']) expect(t).toMatch(new RegExp(x)); });
  it('the other two have the right to ask and the date', () => { for (const k of ['can_ask', 'delayed']) { const t = L({ kind: k, until: '2027-03-06' }); expect(t).toMatch(/16 to 74/); expect(t).toMatch(/£520 a month \(£6,240 a year\)/); expect(t).toMatch(/you sent it yourself/); } expect(L({ kind: 'delayed', until: '2027-03-06' })).toMatch(/until 6 March 2027/); });
  it('never pushes anyone to leave, never says their pay, and has no dashes', () => { for (const x of [{ kind: 'joined', date: '2027-01-06' }, { kind: 'joined', date: '2027-02-06', type: 'OPTIN' }, { kind: 'joined', date: '2027-02-06', type: 'WWQE' }, { kind: 'can_ask' }, { kind: 'delayed', until: '2027-03-06' }]) { const t = L(x); expect(t).not.toMatch(/recommend|advise|better off|save money|cheaper/i); expect(t).not.toMatch(/[–—]| - |undefined|null/); } });
  it('cannot carry a tag in a name', () => expect(letterHtml(pensionLetter({ kind: 'can_ask', name: '<b>x', company: 'A', today: '2027-01-01' }).blocks)).toContain('&lt;b&gt;x'));
});

describe('found in review', () => {
  const T = (g, people, events, x) => data(g, people, events, x), rowsOf = (i, g, people, events, months) => nestMonth(g.runs[i], { people, slips: g.slips, events, months });
  it('stopping before Nest has them does not hold everyone up', () => {
    const g = go([jan], [sam]), stop = ev('stopped', '2027-01-28', { join: '2027-01-06', told: 'us' }), d = T(g, [sam], [stop]);
    expect(rowsOf(0, g, [sam], [stop]).waiting).toEqual(['Sam Example']); expect(toJoin(d, pensionPeople(d)).map(x => x.name)).toEqual(['Sam Example']); expect(pensionTasks(d, { today: '2027-01-29' }).some(t => t.kind === 'join')).toBe(true);
    expect(rowsOf(0, g, [sam], [stop, allIn(g)]).rows[0]).toMatchObject({ employee: 79.2, inNest: true });
  });
  it('a stop or a leaving date typed in late is still told to Nest, once', () => {
    const sent = (i, reason) => ({ run_id: `r${10 + i}`, rows: [{ user_id: 's', reason }] }), stop = ev('stopped', '2027-02-24', { join: '2027-01-06', told: 'us' }), g = go([jan, feb, mar], [sam], [], (p) => (p.month === 12 ? [stop] : []));
    expect(rowsOf(2, g, [sam], [stop, allIn(g)], [sent(0, ''), sent(1, '')]).rows.map(r => r.reason)).toEqual([1]); expect(rowsOf(2, g, [sam], [stop, allIn(g)], [sent(0, ''), sent(1, 1)]).rows).toEqual([]);
    const gone = { ...sam, leave_on: '2027-02-25' }, l = go([jan, feb], [sam]); l.runs.push({ ...g.runs[2] }); expect(rowsOf(2, l, [gone], [allIn(l)], [sent(0, ''), sent(1, '')]).rows.map(r => r.reason)).toEqual([1]);
  });
  it('someone who stops being a director goes in, though their National Insurance stays yearly', () => {
    const boss = { ...sam, director: true, director_from: '2024-01-01' }, g = go([jan], [boss]), r = personMonth(sam, feb, { slips: g.slips, start: '2026-12-27' }); expect(r.slip.director).toBe(true); expect(r.slip.pensionJoin).toEqual({ date: '2027-02-06', type: 'AE' });
  });
  it('a birthday after payday counts on last month\'s pay, even if this month is low', () => {
    const kid = { ...sam, dob: '2005-01-30' }, g = go([jan], [kid]); expect(personMonth({ ...kid, annual_salary: 8400, weekly_hours: 10 }, feb, { slips: g.slips }).slip.pensionJoin).toEqual({ date: '2027-01-30', type: 'AE' });
    const low = go([jan], [{ ...kid, annual_salary: 8400, weekly_hours: 10 }]); expect(personMonth({ ...kid, annual_salary: 8400, weekly_hours: 10 }, feb, { slips: low.slips }).slip.pensionJoin).toBeUndefined();
  });
  it('money that left before the button was pressed is still found', () => expect(nestLines({ total: 138.6, sent_at: '2027-02-13' }, [{ amount: -138.6, booking_date: '2027-02-12' }], '2027-01-26')).toHaveLength(1));
  it('someone switched off is still paid back', () => { const g = go([jan], [sam]), off = { ...sam, active: false }, out = ev('opted_out', '2027-02-10', { join: '2027-01-06' }); expect(pensionTasks(data(g, [off], [out]), { today: '2027-02-11' }).some(t => t.kind === 'owed')).toBe(true); });
  it('the three year job stays until it is done', () => { const g = go([jan], [sam]), at = (x, today) => pensionTasks(data(g, [sam], [], { employer: { ...EMP, ...x } }), { today }).some(t => t.kind === 'again'); expect([at({ pension_declared_on: '2027-02-01' }, '2029-08-01'), at({ pension_declared_on: '2027-02-01' }, '2030-09-01'), at({ pension_declared_on: '2029-12-28' }, '2030-01-10')]).toEqual([false, true, false]); });
  it('joining again clears an older month that was still waiting', () => { const g = go([jan, feb, mar], [sam], [], (p) => (p.month >= 11 ? [ev('stopped', '2027-01-28', { join: '2027-01-06', told: 'us' })] : [])); expect(rowsOf(0, g, [sam], [ev('stopped', '2027-01-28', { join: '2027-01-06', told: 'us' }), ev('nest_joined', '2027-03-28', { join: '2027-03-06' })]).waiting).toEqual([]); });
  it('someone switched off with no leaving date is asked about', () => { const g = go([jan], [sam]), k = (x) => pensionTasks(data(g, [{ ...sam, ...x }]), { today: '2027-02-01' }).some(t => t.kind === 'leaver'); expect([k({ active: false }), k({ active: false, leave_on: '2027-01-28' }), k({})]).toEqual([true, false, false]); });
});
