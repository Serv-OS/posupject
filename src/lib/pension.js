// The workplace pension: who is in it, who goes in next, what is owed back, the
// two files Nest takes, and the legal dates. Nothing here touches the database
// or the screen. Being in the pension is worked out from approved payslips and
// what has been written down since, so opening a month again can never leave it
// wrong.
//
// Sources (read 1 Jan 2027): The Pensions Regulator, detailed guidance 3a, 5, 6,
// 7, 10 and 11. Nest employer payroll guide, version 13.
import { ageOn, pensionDate, TAX_YEARS, taxPeriod, weekday } from './ukPay.js';
import { delayChoices, longDate, plusDays, plusMonths, taxMonthOf } from '../../supabase/functions/_shared/pension.js';
import { bankHolidays } from '../../supabase/functions/_shared/bankDays.js';
import { cleanNino, plain } from '../../supabase/functions/_shared/rti.js';

const r2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
const sum = (list, f) => r2(list.reduce((n, x) => n + Number(f(x) || 0), 0));
const byPayday = (a, b) => String(a.payday).localeCompare(String(b.payday));
const names = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

/** Working days before a date. The bank only moves money on these. */
export function workDaysBefore(d, n) { let x = d; while (n > 0) { x = plusDays(x, -1); if (weekday(x) <= 5 && !bankHolidays(Number(x.slice(0, 4))).includes(x)) n -= 1; } return x; }

/** The day the pension law first applied to us: the first day of the first member of staff. A director does not count. */
export const dutiesStart = (people) => people.filter(p => p.pay_from && !p.director).map(p => p.pay_from).sort()[0] || null;

/** What one payslip put in, before anything paid back on the same one. */
export const putIn = (s) => ({ employee: r2(Number(s.pension_employee || 0) + Number(s.detail?.pensionBack?.employee || 0)), employer: r2(Number(s.pension_employer || 0) + Number(s.detail?.pensionBack?.employer || 0)) });

/**
 * Where someone is with the pension. slips: theirs, approved. events: theirs.
 * { join, out, in, ask, delay, nest, letters, owed }
 *  out   they opted out in the first month, or stopped later
 *  owed  what was taken before they opted out and has not been paid back
 */
export function pensionState(slips, events) {
  const mine = [...slips].sort(byPayday), joins = mine.filter(s => s.detail?.pensionJoin).map(s => ({ ...s.detail.pensionJoin, payday: s.payday }));
  const ev = [...events].sort((a, b) => String(a.at).localeCompare(String(b.at))), last = (f) => ev.filter(f).at(-1) || null, about = (j, kinds) => last(e => kinds.includes(e.kind) && e.detail?.join === j?.date);
  const join = joins.at(-1) || null, out = join && about(join, ['opted_out', 'stopped']);
  let owed = null;
  joins.forEach((j, i) => {
    const left = about(j, ['opted_out']); if (!left || about(j, ['refund_paid'])) return;
    const paid = mine.filter(s => s.payday >= j.payday && (!joins[i + 1] || s.payday < joins[i + 1].payday)).map(putIn), back = mine.filter(s => s.detail?.pensionBack?.join === j.date).map(s => s.detail.pensionBack);
    const o = { join: j.date, employee: r2(sum(paid, x => x.employee) - sum(back, x => x.employee)), employer: r2(sum(paid, x => x.employer) - sum(back, x => x.employer)), since: left.on_date };
    if (o.employee > 0 || o.employer > 0) owed = o;
  });
  const asked = last(e => e.kind === 'ask'), ask = asked && !(join && !out) && (!join || asked.on_date > join.payday) && (!out || String(asked.at) > String(out.at)) ? asked : null;
  return { join, out, in: !!join && !out, ask, delay: last(e => e.kind === 'delay'), nest: join && about(join, ['nest_joined']), letters: ev.filter(e => ['letter', 'delay'].includes(e.kind)), owed };
}

/** Whether this month puts someone in, and from which day. null when it does not. */
export function joinsNow({ person, state, gross, payday, prev = null, start = null }) {
  const year = taxPeriod(payday).year, P = TAX_YEARS[year]?.pension, month = taxMonthOf(payday);
  if (!P || !person.dob || state.in) return null;
  const age = ageOn(person.dob, payday), held = state.delay && state.delay.detail.until > month.from, late = [month.from, person.pay_from, start].filter(Boolean).sort().at(-1);
  // Someone who was in and chose to leave is not put back by the monthly check, only by asking or at the three year mark (The Pensions Regulator, guidance 3b).
  if (!state.join && !person.director && !held && age >= 22) {
    const turned = `${Number(person.dob.slice(0, 4)) + 22}${person.dob.slice(4) === '-02-29' ? '-03-01' : person.dob.slice(4)}`;
    // Turned 22 after the last payday but before this tax month: the birthday is the day, if that month's pay was enough.
    const then = prev && turned > prev.payday && turned <= taxMonthOf(prev.payday).to && prev.gross > P.trigger;
    const date = then ? [turned, person.pay_from, start].filter(Boolean).sort().at(-1) : [late, turned].sort().at(-1);
    if ((then || gross > P.trigger) && date < pensionDate(person.dob)) return { date, type: 'AE' };
  }
  // Asked: in from the first tax month after the day they asked.
  if (state.ask && state.ask.on_date < month.from && age >= 16 && age < 75) return { date: late, type: gross > P.lower ? 'OPTIN' : 'WWQE' };
  return null;
}

/** The day someone who asks goes in: the first tax month after they ask that has not been paid yet. */
export const askStarts = (on, slips) => [on, ...slips.map(s => s.payday)].filter(Boolean).map(d => plusDays(taxMonthOf(d).to, 1)).sort().at(-1);
/** The days someone could be held off until, seen from the month being worked on. */
export function delayFor({ person, state, slips, start, period, today }) {
  if (person.director || state.join || state.ask || !person.pay_from) return [];
  const from = [person.pay_from, start].filter(Boolean).sort().at(-1);
  return delayChoices({ start: from, lastPayday: [...slips].sort(byPayday).at(-1)?.payday || null, delayed: state.delay?.detail.until || null, today }).filter(d => d > taxMonthOf(period.payday).from);
}

// ── The files for Nest ──────────────────────────────────────────────────────
/** Only what Nest takes: no commas, no accents, and its own list of signs. */
export const nestText = (s, max = 80) => plain(s).replace(/,/g, ' ').replace(/[^A-Za-z0-9"'#$%&()[\]{}\-*+.:\\/=?@ !_]/g, '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
export const nestId = (s) => { const x = String(s || '').toUpperCase().replace(/[\s-]/g, ''); return /^EMP\d{9}$/.test(x) ? x : /^\d{9}$/.test(x) ? `EMP${x}` : null; };
export const nestSource = (s) => { const x = String(s || '').trim().replace(/\s+/g, ' '); return x && x.length <= 40 && /^[A-Za-z0-9 ]+$/.test(x) ? x : null; };
export const TITLES = ['Mr', 'Mrs', 'Miss', 'Ms', 'Dr'];
const csv = (rows) => rows.map(r => r.join(',')).join('\r\n') + '\r\n';
const altId = (p) => (p.payroll_no ? `SERVOS${p.payroll_no}` : '');
const lines = (p) => { const a = String(p.address || '').split(/[\n,]/).map(x => nestText(x)).filter(Boolean); return a.length < 2 ? null : { one: a[0], two: nestText(a.slice(1, -1).join(' ')), town: nestText(a.at(-1), 35) }; };
const NAME = (p) => p.legal_name || [p.first_names, p.last_name].filter(Boolean).join(' ') || 'Someone';

/** What Nest needs about us first. */
export function nestMissing(e) { const out = []; if (!nestId(e.pension_ref)) out.push('Add the Nest ID. It is EMP and nine numbers.'); if (!nestSource(e.nest_source)) out.push('Add the payment source name, exactly as Nest shows it.'); return out; }
/** What Nest needs about one person. */
export function joinMissing(p, email) {
  const out = [];
  if (!TITLES.includes(p.title)) out.push('a title');
  else if ((p.title === 'Mr' && p.gender === 'F') || (['Mrs', 'Miss', 'Ms'].includes(p.title) && p.gender === 'M')) out.push('a title that matches the sex on their record, as Nest checks it');
  if (!nestText(p.first_names) || !nestText(p.last_name)) out.push('first and last names'); if (!p.dob) out.push('a date of birth'); if (!['M', 'F'].includes(p.gender)) out.push('their sex');
  if (!lines(p)) out.push('a full address, with a comma before the town'); if (!String(p.postcode || '').trim()) out.push('a postcode'); if (!email) out.push('an email address');
  if (!cleanNino(p.ni_number)) out.push(`a National Insurance number. If it has not come yet, add them on Nest's website by hand, with ${altId(p) || 'their payroll number'} as the alternative ID`);
  return out;
}
/** The joining file. list: [{ person, email, join }] */
export function joinFile(employer, list, today) {
  const rows = list.map(({ person: p, email, join }) => { const a = lines(p), fore = nestText(p.first_names, 200).split(' ');
    return ['D', p.title, fore[0].slice(0, 30), fore.slice(1).join(' ').slice(0, 30).trim(), nestText(p.last_name, 30), p.dob, cleanNino(p.ni_number), '', '', '', a.one, a.two, a.town, '', nestText(p.postcode, 10).toUpperCase(), 'United Kingdom', '', String(email).trim(), p.gender, 'Y', join.type, '', nestSource(employer.nest_source) || '', join.date, '']; });
  return { name: `Nest joining ${today}.csv`, text: csv([['H', nestId(employer.pension_ref), 'ME'], ...rows, ['T', rows.length]]) };
}

/** Who is on the money file for a month, and how much. months: what was already sent. */
export function nestMonth(run, { people, slips, events, months = [] }) {
  const rows = [], to2 = (n) => r2(n).toFixed(2), runs = [...new Map(slips.filter(s => s.payday < run.payday).map(s => [s.run_id, s])).values()];
  for (const p of people) {
    const mine = slips.filter(s => s.user_id === p.user_id && s.payday <= run.payday), st = pensionState(mine, events.filter(e => e.user_id === p.user_id));
    if (!st.join || st.out?.kind === 'opted_out') continue;              // Nest takes someone who opted out off by itself
    // Nest may have taken them for a later time they joined, while this month was still waiting to go.
    const has = events.some(e => e.user_id === p.user_id && e.kind === 'nest_joined' && e.detail.join >= st.join.date);
    const s = mine.find(x => x.run_id === run.id), got = s ? putIn(s) : { employee: 0, employer: 0 }, money = got.employee + got.employer > 0;
    const stop = st.out && st.out.on_date <= run.payday ? st.out.on_date : null, left = p.leave_on && p.leave_on <= run.period_end ? p.leave_on : null;
    if (!money && stop && (st.out.detail.told === 'nest' || (!has && !mine.some(x => x.payday >= st.join.payday && putIn(x).employee + putIn(x).employer > 0)))) continue;
    // Nest is told once. A month already sent says what it really carried, so a stop or a leaving date typed in late still goes in the next one.
    if (!money && (stop || left) && runs.some(r => { if (r.payday < st.join.payday) return false; const sent = months.find(m => m.run_id === r.run_id); return sent ? (sent.rows || []).some(x => x.user_id === p.user_id && x.reason === 1) : (stop && stop <= r.payday) || (left && left <= r.period_end); })) continue;
    rows.push({ user_id: p.user_id, name: NAME(p), ...got, earnings: money ? r2(s.detail?.pensionEarnings) : 0, reason: stop || left ? 1 : money ? '' : 5, why: stop ? 'Has stopped paying in' : left ? 'Has left the company' : money ? '' : 'Earned too little this month', inNest: has, ni: st.nest?.detail.ni !== false && cleanNino(p.ni_number), alt: altId(p), surname: nestText(p.last_name || p.legal_name, 30) });
  }
  const period = taxMonthOf(run.payday), total = sum(rows, r => r.employee + r.employer);
  return { rows, total, staff: sum(rows, r => r.employee), us: sum(rows, r => r.employer), period, waiting: rows.filter(r => !r.inNest).map(r => r.name),
    file: (employer) => ({ name: `Nest money ${run.payday}.csv`, text: csv([['H', nestId(employer.pension_ref), 'CS', period.to, nestSource(employer.nest_source), '', 'Tax Monthly', '', '', period.from, ''],
      ...rows.map(r => ['D', r.surname, r.ni || '', r.ni ? '' : r.alt, to2(r.earnings), '', to2(r.employer), to2(r.employee), r.reason, ...Array(12).fill('')]), ['T', rows.length, 4]]) }) };
}

// ── The legal dates ─────────────────────────────────────────────────────────
/** When the money for a payday has to be at Nest: the 22nd of the month after. */
export const moneyDue = (payday) => `${plusMonths(`${payday.slice(0, 7)}-01`, 1).slice(0, 7)}-22`;
export const approvedSlips = (d) => { const by = new Map(d.runs.filter(r => r.status === 'approved').map(r => [r.id, r])); return d.slips.filter(s => by.has(s.run_id)).map(s => { const r = by.get(s.run_id); return { ...s, payday: r.payday, period_end: r.period_end, tax_year: r.tax_year, tax_month: r.tax_month }; }); };
/** The payment to Nest, if the bank shows it: the same amount, on or after payday. */
export const nestLines = (m, bankLines, payday) => bankLines.filter(t => !t.reconciled && (t.currency || 'GBP') === 'GBP' && Number(m.total) > 0 && Math.abs(Number(t.amount) + Number(m.total)) < 0.005 && t.booking_date >= payday && t.booking_date <= plusDays(payday, 90));

/** Everything about one person's pension, for the list. */
export function pensionPeople(d, draft = []) {
  const slips = approvedSlips(d), start = dutiesStart(d.people);
  return d.people.filter(p => p.pay_from || p.active).map(person => {
    const mine = slips.filter(s => s.user_id === person.user_id), state = pensionState(mine, d.pension.filter(e => e.user_id === person.user_id)), row = draft.find(r => r.person.user_id === person.user_id);
    const left = !!person.leave_on && mine.some(s => s.period_end >= person.leave_on);
    return { person, name: NAME(person), state, slips: mine, start, next: row?.slip?.pensionJoin || null, left, gone: left || !person.active };
  });
}

/** Everyone Nest does not have yet and needs: in the pension now, or with money still to go in for a month they were. */
export function toJoin(d, people) {
  const slips = approvedSlips(d), wait = new Set(d.runs.filter(r => r.status === 'approved' && !d.pensionMonths.some(m => m.run_id === r.id)).flatMap(r => nestMonth(r, { people: d.people, slips, events: d.pension, months: d.pensionMonths }).rows.filter(x => !x.inNest).map(x => x.user_id)));
  return people.filter(x => x.state.join && !x.state.nest && (x.state.in || wait.has(x.person.user_id)));
}

/** Each thing to do and the day it has to be done by, soonest first. */
export function pensionTasks(d, { draft = [], today }) {
  const slips = approvedSlips(d), list = pensionPeople(d, draft), start = dutiesStart(d.people), out = [], on = (s) => longDate(s).replace(/ \d{4}$/, '');
  const add = (t) => out.push({ ...t, late: !!t.by && t.by < today });
  const sentLetter = (x, kind, join) => x.state.letters.some(e => e.detail.letter === kind && (!join || e.detail.join === join));
  const due = (x) => [x.person.pay_from, start].filter(Boolean).sort().at(-1);

  const going = list.filter(x => x.next), ins = list.filter(x => x.state.in);
  if ((going.length || ins.length) && nestMissing(d.employer).length) {
    const first = slips.filter(s => s.detail?.pensionJoin).sort(byPayday)[0]?.payday || draft.find(r => r.slip?.pensionJoin)?.slip.print.payday;
    add({ kind: 'setup', by: workDaysBefore(moneyDue(first), 16), title: nestId(d.employer.pension_ref) ? 'Add the Nest payment source name' : 'Open the Nest account', sub: nestId(d.employer.pension_ref) ? 'It goes in the files, exactly as Nest shows it.' : 'Nest needs time to set up the first direct debit.' });
  }
  for (const x of list) {
    const { state: s, person: p, name } = x;
    if (s.in && !sentLetter(x, 'joined', s.join.date)) add({ kind: 'letter', letter: 'joined', user_id: p.user_id, by: plusDays([s.join.date, slips.some(y => y.user_id === p.user_id && y.payday < s.join.payday) ? s.join.date : due(x)].sort()[0], 42), title: `Send ${name} their pension letter`, sub: `They are in from ${on(s.join.date)}. The law says they get this letter within 6 weeks.` });
    if (!s.join && !p.director && !x.left && x.slips.length && !s.letters.some(e => e.kind === 'delay' || e.detail.letter === 'can_ask')) add({ kind: 'letter', letter: 'can_ask', user_id: p.user_id, by: plusDays(due(x), 42), title: `Tell ${name} they can ask to join`, sub: 'They do not have to be in the pension, but the law says we must tell them they can ask.' });
    if (s.in && !p.active && !p.leave_on) add({ kind: 'leaver', user_id: p.user_id, by: null, title: `Add the day ${name} left`, sub: 'They are off the payroll with no leaving date, so Nest has not been told to stop.' });
    if (s.owed && x.gone) add({ kind: 'owed', user_id: p.user_id, owed: s.owed, by: plusMonths(s.owed.since, 1), title: `Pay ${name} back £${s.owed.employee.toFixed(2)}`, sub: 'They opted out of the pension and are off the payroll, so there is no payslip to put it on. Send it from the bank, and book that payment to Pension on the bank page.' });
  }
  const join = toJoin(d, list);
  // Six weeks by law, but Nest needs them before it will take their first money.
  if (join.length) add({ kind: 'join', ids: join.map(x => x.person.user_id), by: join.flatMap(x => [plusDays(x.state.join.date, 42), workDaysBefore(moneyDue(x.state.join.payday), 10)]).sort()[0], title: `Join ${names(join.map(x => x.name))} to Nest`, sub: 'Get the joining file, upload it to Nest, then say it is done.' });

  for (const run of d.runs.filter(r => r.status === 'approved').sort(byPayday)) {
    const m = d.pensionMonths.find(x => x.run_id === run.id), name = new Date(`${run.period_end}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }), by = moneyDue(run.payday);
    if (m?.paid_on) continue;
    if (!m) { const n = nestMonth(run, { people: d.people, slips, events: d.pension, months: d.pensionMonths }); if (n.rows.length) add({ kind: 'money', run_id: run.id, by: workDaysBefore(by, 5), title: `Send ${name}'s pension money`, sub: n.waiting.length ? `Join ${names(n.waiting)} to Nest first. The money has to arrive by ${on(by)}.` : `£${n.total.toFixed(2)}. Nest needs about 5 working days to take it, and it has to arrive by ${on(by)}.` }); continue; }
    if (!(Number(m.total) > 0)) continue;
    const hit = nestLines(m, d.lines || [], run.payday)[0];
    if (hit) add({ kind: 'match', run_id: run.id, txn: hit, by: null, title: `£${Number(m.total).toFixed(2)} left the bank on ${on(hit.booking_date)}`, sub: `Is that ${name}'s pension money?` });
    else if (today > by) add({ kind: 'unpaid', run_id: run.id, by, title: `${name}'s pension money has not shown in the bank`, sub: `£${Number(m.total).toFixed(2)} should have reached Nest by ${on(by)}. Check that it was submitted in Nest.` });
  }
  if (start && slips.length) {
    if (!d.employer.pension_declared_on) add({ kind: 'declare', by: plusDays(plusMonths(start, 5), -1), title: 'Tell The Pensions Regulator it is done', sub: 'A short form on its website, called the declaration of compliance. The law asks for it even if nobody is in the pension.' });
    const again = plusMonths(start, 36);
    if (today >= plusMonths(again, -3) && !(d.employer.pension_declared_on >= plusMonths(again, -3))) add({ kind: 'again', by: plusMonths(again, 3), title: 'Three years are up: put people back in', sub: 'Anyone who left the pension more than a year ago has to be looked at again, and a new declaration made. ServOS does not do this part by itself yet.' });
  }
  return out.sort((a, b) => String(a.by || '').localeCompare(String(b.by || '')));
}

/** The answers the declaration asks for. */
export function declaration(d) {
  const start = dutiesStart(d.people), list = pensionPeople(d).filter(x => !x.person.director && x.person.pay_from === start), put = list.filter(x => x.state.join?.type === 'AE').length;
  return [['Your duties started on', start ? longDate(start) : ''], ['PAYE reference', d.employer.paye_reference || 'Not added yet'], ['Accounts Office reference', d.employer.accounts_office_ref || 'Not added yet'], ['Pension scheme', 'Nest, an occupational scheme'], ['Scheme reference', nestId(d.employer.pension_ref) || 'Not added yet'],
    ['Staff employed on that day', String(list.length)], ['Put into the pension automatically', String(put)], ['Already in a pension scheme with us that day', '0'], ['Not put in', String(list.length - put)]];
}
