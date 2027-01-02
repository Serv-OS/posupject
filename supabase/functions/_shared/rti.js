// What HMRC is told about pay (Real Time Information). PURE: the screen shows
// what this makes, and the edge function sends what this makes, so they match.
//
// Sources, all HMRC, read 1 Jan 2027:
//  * RTI RIM 2027 v1.0 (schemas and business rules) and the data item guide
//  * RTI non form validation rules, and How to use the internet services v1.94
//  * Transaction Engine document submission protocol v2.0
//  * IRmark step by step guide v2.0
//
// The XML is written in its "canonical" form from the start (no spaces, no empty
// tag short cuts), because HMRC's proof mark is worked out on exactly that form.
import { usualPayday } from './bankDays.js';

/** One entry per tax year. A year that is not here cannot be sent. */
export const RTI_YEARS = {
  2026: { label: '26-27', ns: '26-27/1', end: '2027-04-05', ni: { month: { lel: 559, pt: 1048, uel: 4189 }, year: { lel: 6708, pt: 12570, uel: 50270 } } },
};
const TAX = 'http://www.govtalk.gov.uk/taxation/PAYE/RTI/', ENV = 'http://www.govtalk.gov.uk/CM/envelope';
const KINDS = { fps: ['HMRC-PAYE-RTI-FPS', 'FullPaymentSubmission'], eps: ['HMRC-PAYE-RTI-EPS', 'EmployerPaymentSummary'], nvr: ['HMRC-PAYE-RTI-NVR', 'NINOverificationRequest'] };
export const PRODUCT = 'ServOS Payroll';

const r2 = (n) => Math.round((Number(n || 0) + Number.EPSILON * Math.sign(Number(n || 0))) * 100) / 100;
const money = (n) => { const v = r2(n); return (v === 0 ? 0 : v).toFixed(2); };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '');
const el = (tag, inner, attrs = '') => `<${tag}${attrs}>${inner}</${tag}>`;
const opt = (tag, v) => (v === undefined || v === null || v === '' || v === false ? '' : el(tag, v === true ? 'yes' : esc(v)));
const cash = (tag, v, always) => (always || r2(v) !== 0 ? el(tag, money(v)) : '');

/** Today in the UK. HMRC goes by London's day, wherever the screen is. */
export const ukToday = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

// ── Tidying what people typed into what HMRC will take ──────────────────────
const LETTERS = { ß: 'ss', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', đ: 'd', Đ: 'D', ð: 'd', Ð: 'D', þ: 'th', Þ: 'Th', ı: 'i' };
export const plain = (s) => String(s || '').replace(/[‘’‛`´]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑‒–—]/g, '-').replace(/[ßøØłŁæÆœŒđĐðÐþÞı]/g, c => LETTERS[c]).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const nameText = (s) => plain(s).replace(/[^A-Za-z '-]/g, ' ').replace(/\s+/g, ' ').replace(/^[^A-Za-z]+/, '').trim();

/** Two first names at most, and a last name. */
export function splitName(first, last) {
  const f = nameText(first).split(' ').filter(Boolean), sur = nameText(last);
  const fore = f.length > 2 ? [f[0], f.slice(1).join(' ')] : f;
  return { fore: fore.map(x => x.slice(0, 35).trim()), sur: sur.slice(0, 35).trim() };
}

/** Up to 4 lines of 35 letters. null if it cannot be made to fit. */
export function splitAddress(text, postcode) {
  const pc = String(postcode || '').toUpperCase().replace(/\s/g, '');
  let parts = plain(text).split(/[\n,]+/).map(x => x.replace(/[^A-Za-z0-9 .,\-()/=!"%&*;<>'+:?]/g, ' ').replace(/\s+/g, ' ').replace(/^[^A-Za-z0-9]+/, '').trim())
    .filter(x => x && (!pc || x.toUpperCase().replace(/\s/g, '') !== pc));
  const words = parts.join(', ').split(' ');
  parts = parts.flatMap(x => {
    const out = [];
    while (x.length > 35) { const cut = x.lastIndexOf(' ', 35); if (cut < 1) return [...out, x]; out.push(x.slice(0, cut)); x = x.slice(cut + 1).replace(/^[^A-Za-z0-9]+/, ''); }
    return x ? [...out, x] : out;
  });
  while (parts.length > 4) {
    let at = -1, best = 36;
    for (let i = 0; i < parts.length - 1; i++) { const n = parts[i].length + parts[i + 1].length + 2; if (n < best) { best = n; at = i; } }
    if (at < 0) break;
    parts.splice(at, 2, `${parts[at]}, ${parts[at + 1]}`);
  }
  if (parts.length > 4) {                                // still too many: let the words run on from line to line
    parts = [];
    for (const w of words) { const l = parts.length - 1; if (l >= 0 && `${parts[l]} ${w}`.length <= 35) parts[l] += ` ${w}`; else parts.push(w); }
  }
  return parts.length > 4 || parts.some(x => x.length > 35 || !/^[A-Za-z0-9]/.test(x)) ? null : parts;
}

/** '1257L M1', 'S1257L', 'CBR' as HMRC writes them. */
export function splitTaxCode(raw) {
  let s = String(raw || '').toUpperCase().replace(/\s+/g, ''), month1 = false, regime = '';
  const m = s.match(/^(.+?)(W1M1|W1\/M1|M1|W1|X|NONCUM)$/);
  if (m) { s = m[1]; month1 = true; }
  if (/^[SC]/.test(s)) { regime = s[0]; s = s.slice(1); }
  return /^([1-9]\d{0,5}[LMNPTY]|BR|0T|NT|D[0-8]|K[1-9]\d{0,5})$/.test(s) ? { code: s, regime, month1 } : null;
}

/** Hours they normally work a week, in HMRC's bands. */
export const hoursBand = (p) => { const h = Number(p.weekly_hours || 0); return p.hours_vary || !h ? 'E' : h < 16 ? 'A' : h < 24 ? 'B' : h < 30 ? 'C' : 'D'; };

/** '123/AB456' into its two halves. */
export function splitPaye(ref) { const m = String(ref || '').trim().toUpperCase().match(/^(\d{3})\s*\/\s*([A-Z0-9 ]{1,10})$/); return m ? { office: m[1], ref: m[2].trim() } : null; }
export const accountsRef = (s) => { const v = String(s || '').toUpperCase().replace(/\s/g, ''); return /^\d{3}P[A-Z]\d{7}[0-9X]$/.test(v) ? v : null; };
const NINO = /^([ACEHJLMOPRSWXY][A-CEGHJ-NPR-TW-Z]|B[A-CEHJ-NPR-TW-Z]|G[ACEGHJ-NPR-TW-Z]|[KT][A-CEGHJ-MPR-TW-Z]|N[A-CEGHJL-NPR-SW-Z]|Z[A-CEGHJ-NPR-TW-Y])\d{6}[A-D]$/;
export const cleanNino = (s) => { const v = String(s || '').toUpperCase().replace(/\s/g, ''); return NINO.test(v) ? v : null; };

const postText = (s) => plain(s).toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim();

// ── National Insurance earnings bands ───────────────────────────────────────
const bandsOf = (g, L) => (g < L.lel ? { lel: 0, pt: 0, uel: 0 } : { lel: L.lel, pt: r2(Math.min(g, L.pt) - L.lel), uel: r2(Math.max(0, Math.min(g, L.uel) - L.pt)) });
const weeksLeft = (from, year) => { const start = Date.UTC(year, 3, 6), at = from ? Date.parse(`${from}T00:00:00Z`) : start; return at <= start ? 52 : Math.max(1, 53 - Math.min(52, Math.floor((at - start) / 604800000) + 1)); };
/** The tax week a date falls in. */
export const taxWeek = (d, year) => Math.floor((Date.parse(`${d}T00:00:00Z`) - Date.UTC(year, 3, 6)) / 604800000) + 1;

/** Director or not, as the last payslip was worked out. Today's pay details are only for payslips from before that was kept. */
function directorOf(slips, was, p) {
  const s = slips[slips.length - 1], d = s?.detail;
  if (d && typeof d.director === 'boolean') return { is: d.director, from: d.directorFrom || null };
  return was?.director || { is: !!p.director, from: p.director_from || null };
}

/** National Insurance this year, one line for each letter used. slips in payday order. */
function niToDate(slips, person, year, dir) {
  const Y = RTI_YEARS[year].ni, out = {}, w = dir.is ? weeksLeft(dir.from, year) : 52;
  const part = (v) => (w === 52 ? v : w === 1 ? Math.round(v / 52) : Math.ceil((v * w) / 52)), L = { lel: part(Y.year.lel), pt: part(Y.year.pt), uel: part(Y.year.uel) };
  let run = 0;
  for (const s of slips) {
    const k = s.detail?.niLetter || person.ni_letter || 'A', g = Number(s.gross || 0), t = (out[k] ||= { gross: 0, lel: 0, pt: 0, uel: 0, er: 0, ee: 0 });
    let b;
    if (dir.is) { const a = bandsOf(run, L), z = bandsOf(r2(run + g), L); b = { lel: z.lel - a.lel, pt: z.pt - a.pt, uel: z.uel - a.uel }; } else b = bandsOf(g, Y.month);
    run = r2(run + g);
    for (const [f, v] of [['gross', g], ['lel', b.lel], ['pt', b.pt], ['uel', b.uel], ['er', s.employer_ni], ['ee', s.employee_ni]]) t[f] = r2(t[f] + Number(v || 0));
  }
  return out;
}

// ── The payday report ───────────────────────────────────────────────────────
const sum = (list, f) => r2(list.reduce((n, x) => n + Number(f(x) || 0), 0));
const loanOf = (s) => Number(s.detail?.loan || 0), pgOf = (s) => Number(s.detail?.pgLoan || 0);
const byMonth = (a, b) => a.tax_month - b.tax_month;
/** Messages HMRC has for good: accepted by the live service, or sent with HMRC's own tool. */
export const counted = (messages, kind) => (messages || []).filter(m => m.kind === kind && m.status === 'accepted' && ['live', 'other'].includes(m.mode)).sort((a, b) => String(a.sent_at).localeCompare(String(b.sent_at)));

/** What HMRC last heard about each person in this month. */
export function reportedFor(run, messages) {
  const out = {};
  for (const m of counted(messages, 'fps')) if (m.run_id === run.id) Object.assign(out, m.what?.people || {});
  return Object.keys(out).length ? out : null;
}
// The database keeps the keys in its own order, and a letter at nothing is the same as no letter.
const flat = (y) => JSON.stringify([y.pay, y.tax, y.loan, y.pg, y.pension].map(r2).concat(Object.keys(y.ni).sort().map(k => [k, ...['gross', 'lel', 'pt', 'uel', 'er', 'ee'].map(f => r2(y.ni[k][f]))]).filter(a => a.slice(1).some(Boolean))));
const same = (a, b) => flat(a) === flat(b);

/** What is missing about one person before HMRC will take their details. */
export function personMissing(p) {
  const out = [], name = splitName(p.first_names, p.last_name), address = splitAddress(p.address, p.postcode);
  if (!name.fore.length || !name.sur) out.push('Add the first names and the last name, each in its own box.');
  if (!p.dob) out.push('Add the date of birth.');
  if (!['M', 'F'].includes(p.gender)) out.push('Add the sex HMRC has for them.');
  if (!address) out.push('The address is too long for HMRC. Shorten it.');
  else if (address.length < 2) out.push('Add the whole address: the street, a comma, then the town.');
  if (!postText(p.postcode)) out.push('Add the postcode.');
  return out;
}

/**
 * The payday report for one approved month.
 * slips: every approved payslip this tax year, each with tax_year and tax_month.
 * late: the reason letter, when it goes after payday.
 * Gives { people, missing, correction, nothing, payday, final }.
 */
export function payReport({ employer, run, slips, people, messages, today }) {
  const Y = RTI_YEARS[run.tax_year], missing = [], out = [];
  const before = reportedFor(run, messages), told = new Set(counted(messages, 'fps').flatMap(m => Object.entries(m.what?.people || {}).filter(([, x]) => x.starter).map(([id]) => id)));
  const need = (id, text) => missing.push({ user_id: id, text });
  if (!Y) { need(null, `HMRC's format for ${run.tax_year} to ${run.tax_year + 1} is not loaded yet.`); return { people: [], missing, correction: !!before, nothing: false, payday: run.payday, final: false }; }
  const payday = usualPayday(run.payday, employer.payday), upTo = slips.filter(s => s.tax_year === run.tax_year && s.tax_month <= run.tax_month).sort(byMonth);
  const now = upTo.filter(s => s.run_id === run.id), ids = [...new Set([...now.map(s => s.user_id), ...Object.keys(before || {})])];
  const nos = new Map(people.map(p => [p.user_id, p])), thisYear = counted(messages, 'fps').filter(m => m.tax_year === run.tax_year);
  // A later month HMRC has for someone carries their whole year, so it has already put this month right. Only for the people in it.
  const covered = new Set(before ? thisYear.filter(m => m.tax_month > run.tax_month).flatMap(m => Object.keys(m.what?.people || {})) : []);
  ids.sort((a, b) => Number(nos.get(a)?.payroll_no || 0) - Number(nos.get(b)?.payroll_no || 0) || a.localeCompare(b));

  for (const id of ids) {
    const p = nos.get(id), s = now.find(x => x.user_id === id), year = upTo.filter(x => x.user_id === id), was = before?.[id];
    if (covered.has(id)) continue;
    if (!p) { need(id, 'Their pay details are missing.'); continue; }
    const dir = directorOf(year, was, p), had = thisYear.map(m => m.what?.people?.[id]).filter(Boolean), ever = (k) => had.some(x => r2(x.ytd?.[k]) || r2(x.full?.[k]));
    const d = s?.detail || {}, code = d.taxCode || was?.code || p.tax_code, after = d.after || [];
    const ytd = { pay: sum(year, x => x.gross), tax: sum(year, x => x.tax), loan: sum(year, loanOf), pg: sum(year, pgOf), pension: Math.max(0, sum(year, x => x.pension_employee)), ni: niToDate(year, p, run.tax_year, dir) };
    const own = (k) => Number(s?.[k] || 0);
    let now_ = { pay: own('gross'), tax: own('tax'), loan: s ? loanOf(s) : 0, pg: s ? pgOf(s) : 0, pension: own('pension_employee'),
      extra: r2(after.filter(x => x.amount > 0).reduce((n, x) => n + x.amount, 0) + own('expenses')), off: r2(own('pension_employee') - after.filter(x => x.amount < 0).reduce((n, x) => n + x.amount, 0)),
      after: r2(own('gross') - own('tax') - own('employee_ni') - own('loans')), ni: {} };
    const leaver = p.leave_on && p.leave_on <= run.period_end ? p.leave_on : null, letter = d.niLetter || p.ni_letter || 'A';
    if (s) now_.ni[letter] = { gross: own('gross'), er: own('employer_ni'), ee: own('employee_ni') };
    const full = now_;                                   // the whole month, for the next correction
    if (was) {
      // A correction: only what changed since HMRC last heard.
      if (same(ytd, was.ytd) && code === was.code && (!leaver || was.leaver)) continue;
      for (const k of Object.keys(was.ytd.ni)) ytd.ni[k] ||= { gross: 0, lel: 0, pt: 0, uel: 0, er: 0, ee: 0 };
      const less = (k) => r2(full[k] - Number(was.full?.[k] || 0)), ni = {};
      for (const [k, v] of Object.entries(ytd.ni)) { const o = was.ytd.ni[k] || { gross: 0, er: 0, ee: 0 }; ni[k] = { gross: r2(v.gross - o.gross), er: r2(v.er - o.er), ee: r2(v.ee - o.ee) }; }
      now_ = { pay: less('pay'), tax: less('tax'), loan: less('loan'), pg: less('pg'), pension: less('pension'), extra: less('extra'), off: less('off'), after: less('after'), ni };
    }

    const name = splitName(p.first_names, p.last_name), address = splitAddress(p.address, p.postcode), who = (t) => need(id, t), pc = postText(p.postcode);
    personMissing(p).forEach(who);
    if (p.ni_number && !cleanNino(p.ni_number)) who('The National Insurance number is not one HMRC uses. Check it, or leave it empty.');
    const tc = splitTaxCode(code); if (!tc) who('The tax code is not one HMRC uses.');
    const starter = !told.has(id) && !was && !!p.pay_from, dec = p.starter_code || (/^[ABC]$/.test(p.starter || '') ? p.starter : '');
    if (starter && !dec) who('Pick what they said about other jobs: statement A, B or C.');
    const gone = counted(messages, 'fps').map(m => m.what?.people?.[id]?.leaver).filter(Boolean).pop();
    if (gone && p.pay_from > gone) who('They left and came back. HMRC needs a new payroll number for that, so ask Claude to set it up first.');
    if (!told.has(id) && !was && !p.pay_from) who('Add the first day ServOS pays them from.');
    if (dir.is && !dir.from) who('Add the date they became a director.');
    if (dir.is && dir.from > `${run.tax_year}-04-06` && year.some(x => x.payday && x.payday < dir.from)) who('They became a director after being paid this year. National Insurance for that has to be checked by hand first.');
    if (Object.keys(ytd.ni).length > 4) who('More than four National Insurance letters this year. HMRC takes four.');
    // The plan is the one the loan was taken under, even after the loan itself has ended.
    const taken = s && loanOf(s) ? s : [...year].reverse().find(loanOf), plan = taken ? taken.detail?.loanPlan || p.student_loan || had.map(x => x.plan).filter(Boolean).pop() : had.map(x => x.plan).filter(Boolean).pop() || p.student_loan;
    out.push({ id, p, fix: !!was, dir, keep: { loan: ever('loan'), pg: ever('pg'), pension: ever('pension') }, name, address: address || [], postcode: pc, tc, code, starter: starter ? { date: p.pay_from, dec } : null, leaver, hours: hoursBand(p), period: now_, full, ytd,
      director: dir.is ? { week: dir.from > `${run.tax_year}-04-06` ? taxWeek(dir.from, run.tax_year) : null } : null, plan: plan || null });
  }
  return { people: out, missing, correction: !!before, nothing: !!before && !out.length && !missing.length, payday, final: run.tax_month === 12, late: out.some(x => !x.fix) && today > payday };
}

/** What is kept about a report once it is sent: enough to correct it later. */
export const reportWhat = (report) => ({ payday: report.payday, correction: report.correction, order: report.people.map(x => x.id),
  people: Object.fromEntries(report.people.map(x => [x.id, { name: [...x.name.fore, x.name.sur].join(' '), code: x.code, plan: x.plan, director: x.dir, starter: !!x.starter, leaver: x.leaver, full: x.full, period: x.period, ytd: x.ytd }])) });

const personXml = (x, run, report, late) => {
  const { p, period: n, ytd: y, keep } = x, nino = cleanNino(p.ni_number);
  const details = el('EmployeeDetails', opt('NINO', nino) + el('Name', x.name.fore.map(f => el('Fore', esc(f))).join('') + el('Sur', esc(x.name.sur)))
    + el('Address', x.address.map(l => el('Line', esc(l))).join('') + opt('UKPostcode', x.postcode)) + opt('BirthDate', p.dob) + el('Gender', p.gender));
  const starter = x.starter ? el('Starter', opt('StartDate', x.starter.date) + opt('StartDec', x.starter.dec) + opt('StudentLoan', !!p.student_loan) + opt('PostgradLoan', !!p.postgrad_loan)) : '';
  const attrs = `${x.tc.month1 ? ' BasisNonCumulative="yes"' : ''}${x.tc.regime ? ` TaxRegime="${x.tc.regime}"` : ''}`;
  // Once HMRC has had a loan or pension figure this year, it is sent every time, even at nothing. Left out, they keep the old one.
  const loan = r2(n.loan) || r2(y.loan) || keep.loan ? el('StudentLoanRecovered', money(n.loan), ` PlanType="0${x.plan || 1}"`) : '';
  const payment = el('Payment', el('PayFreq', 'M1') + el('PmtDate', report.payday) + opt('LateReason', x.fix ? 'H' : report.late ? late : '') + el('MonthNo', run.tax_month) + el('PeriodsCovered', '1')
    + el('HoursWorked', x.hours) + el('TaxCode', x.tc.code, attrs) + cash('TaxablePay', n.pay, true) + cash('NonTaxOrNICPmt', n.extra) + cash('DednsFromNetPay', n.off) + cash('PayAfterStatDedns', n.after, true)
    + cash('EmpeePenContribnsNotPaid', n.pension) + loan + cash('PostgradLoanRecovered', n.pg, r2(y.pg) || keep.pg) + cash('TaxDeductedOrRefunded', n.tax, true));
  const ni = Object.entries(y.ni).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => { const o = n.ni[k] || { gross: 0, er: 0, ee: 0 };
    return el('NIlettersAndValues', el('NIletter', k) + cash('GrossEarningsForNICsInPd', o.gross, true) + cash('GrossEarningsForNICsYTD', v.gross, true) + cash('AtLELYTD', k === 'X' ? 0 : v.lel, true) + cash('LELtoPTYTD', k === 'X' ? 0 : v.pt, true) + cash('PTtoUELYTD', k === 'X' ? 0 : v.uel, true)
      + cash('TotalEmpNICInPd', o.er, true) + cash('TotalEmpNICYTD', v.er, true) + cash('EmpeeContribnsInPd', o.ee, true) + cash('EmpeeContribnsYTD', v.ee, true)); }).join('');
  const employment = el('Employment', (x.director ? el('DirectorsNIC', 'AN') + opt('TaxWkOfApptOfDirector', x.director.week) : '') + starter + opt('PayId', p.payroll_no) + opt('LeavingDate', x.leaver)
    + el('FiguresToDate', cash('TaxablePay', y.pay, true) + cash('TotalTax', y.tax, true) + cash('StudentLoansTD', y.loan, keep.loan) + cash('PostgradLoansTD', y.pg, keep.pg) + cash('EmpeePenContribnsNotPaidYTD', y.pension, keep.pension)) + payment + ni);
  return el('Employee', details + employment);
};

const refs = (e) => { const r = splitPaye(e.paye_reference); return { ...r, ao: accountsRef(e.accounts_office_ref) }; };
const empRefs = (e) => { const r = refs(e); return el('EmpRefs', el('OfficeNo', r.office) + el('PayeRef', esc(r.ref)) + el('AORef', r.ao)); };

/** What is missing about us before anything can be sent. */
export function employerMissing(e) {
  const out = [];
  if (!splitPaye(e.paye_reference)) out.push(e.paye_reference ? 'The PAYE reference should look like 123/AB456.' : 'Add the PAYE reference. It comes in the letter from HMRC.');
  if (!accountsRef(e.accounts_office_ref)) out.push(e.accounts_office_ref ? 'The Accounts Office reference should look like 123PA00012345.' : 'Add the Accounts Office reference. It is in the same letter.');
  if (!/^\d{4}$/.test(e.hmrc_vendor_id || '')) out.push("Add the vendor ID. HMRC's software team emails it to you.");
  return out;
}

export const fpsInner = (e, run, report, late) => empRefs(e) + el('RelatedTaxYear', RTI_YEARS[run.tax_year].label) + report.people.map(x => personXml(x, run, report, late)).join('') + (report.final ? el('FinalSubmission', el('ForYear', 'yes')) : '');
/** allowance: true claims it, false takes the claim back. noPay: { from, to } when nobody was paid. */
export const epsInner = (e, year, { allowance, noPay } = {}) => empRefs(e) + (noPay ? el('NoPaymentForPeriod', 'yes') + el('NoPaymentDates', el('From', noPay.from) + el('To', noPay.to)) : '')
  + (allowance === undefined ? '' : el('EmpAllceInd', allowance ? 'yes' : 'no')) + el('RelatedTaxYear', RTI_YEARS[year].label);
export function nvrInner(e, people) {
  return empRefs(e) + people.map(p => { const n = splitName(p.first_names, p.last_name), a = splitAddress(p.address, p.postcode) || [];
    return el('Employee', el('EmployeeDetails', el('Name', n.fore.map(f => el('Fore', esc(f))).join('') + el('Sur', esc(n.sur))) + el('Address', a.map(l => el('Line', esc(l))).join('') + opt('UKPostcode', postText(p.postcode)))
      + el('BirthDate', p.dob) + el('Gender', p.gender)) + el('Employment', opt('PayId', p.payroll_no))); }).join('');
}

// ── HMRC's proof mark, and the envelope ─────────────────────────────────────
const bytes = (s) => new TextEncoder().encode(s), b64 = (u) => btoa(String.fromCharCode(...u));
const keysOf = (e) => { const r = refs(e); return el('Key', r.office, ' Type="TaxOfficeNumber"') + el('Key', esc(r.ref), ' Type="TaxOfficeReference"'); };

/** The body HMRC keeps, with its IRmark. kind: fps, eps or nvr. */
export async function makeBody(kind, e, year, inner) {
  const root = KINDS[kind][1], ns = `${TAX}${root}/${kind === 'nvr' ? '1' : RTI_YEARS[year].ns}`;
  const doc = (mark) => el('IRenvelope', el('IRheader', el('Keys', keysOf(e)) + el('PeriodEnd', RTI_YEARS[year].end) + el('DefaultCurrency', 'GBP') + mark + el('Sender', 'Employer')) + el(root, inner), ` xmlns="${ns}"`);
  const mark = b64(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes(el('Body', doc(''), ` xmlns="${ENV}"`)))));
  return { irmark: mark, body: el('Body', doc(el('IRmark', mark, ' Type="generic"'))) };
}
/** mode: live, til (HMRC checks it and records nothing) or ets (the test service). */
export const classOf = (kind, mode) => KINDS[kind][0] + (mode === 'til' ? '-TIL' : '');
const head = (cls, qualifier, fn, correlation, mode) => el('MessageDetails', el('Class', cls) + el('Qualifier', qualifier) + el('Function', fn) + el('CorrelationID', correlation) + el('Transformation', 'XML') + (mode === 'ets' ? el('GatewayTest', '1') : ''));
const wrap = (inner) => `<?xml version="1.0" encoding="UTF-8"?>\n${el('GovTalkMessage', el('EnvelopeVersion', '2.0') + inner, ` xmlns="${ENV}"`)}`;

export const submitXml = ({ kind, mode, employer: e, userId, password, body, version, clock }) => wrap(el('Header', head(classOf(kind, mode), 'request', 'submit', '', mode)
  + el('SenderDetails', el('IDAuthentication', el('SenderID', esc(userId)) + el('Authentication', el('Method', 'clear') + el('Role', 'principal') + el('Value', esc(password))))))
  + el('GovTalkDetails', el('Keys', keysOf(e)) + el('TargetDetails', el('Organisation', 'IR')) + el('ChannelRouting', el('Channel', el('URI', e.hmrc_vendor_id) + el('Product', PRODUCT) + el('Version', esc(version))) + opt('Timestamp', clock))) + body);
export const pollXml = (cls, correlation, mode) => wrap(el('Header', head(cls, 'poll', 'submit', correlation, mode) + el('SenderDetails', '')) + el('GovTalkDetails', el('Keys', '')) + el('Body', ''));
export const deleteXml = (cls, correlation, mode) => wrap(el('Header', head(cls, 'request', 'delete', correlation, mode) + el('SenderDetails', '')) + el('GovTalkDetails', el('Keys', '')) + el('Body', ''));

export const URLS = { live: 'https://transaction-engine.tax.service.gov.uk', til: 'https://transaction-engine.tax.service.gov.uk', ets: 'https://test-transaction-engine.tax.service.gov.uk' };
/** Where to ask next. Only ever HMRC's own address, whatever a reply says. */
export function pollUrl(said, mode) {
  try { const u = new URL(said); if (u.protocol === 'https:' && u.origin === URLS[mode]) return u.href; } catch { /* not an address */ }
  return `${URLS[mode]}/poll`;
}

// ── Reading what HMRC says back ─────────────────────────────────────────────
const unesc = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&').trim();
const all = (xml, tag) => [...String(xml || '').matchAll(new RegExp(`<(?:[\\w-]+:)?${tag}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>)`, 'g'))].map(m => ({ attrs: m[1] || '', text: m[2] || '' }));
const one = (xml, tag) => all(xml, tag)[0];

export function readReply(xml) {
  const q = unesc(one(xml, 'Qualifier')?.text).toLowerCase(), end = one(xml, 'ResponseEndPoint');
  if (!q) return null;
  const list = (src) => all(src, 'Error').map(x => ({ number: unesc(one(x.text, 'Number')?.text), type: unesc(one(x.text, 'Type')?.text), by: unesc(one(x.text, 'RaisedBy')?.text), text: all(x.text, 'Text').map(t => unesc(t.text)).join(' '), at: unesc(one(x.text, 'Location')?.text) }));
  const gateway = list(one(xml, 'GovTalkErrors')?.text), own = list(one(xml, 'ErrorResponse')?.text), success = one(xml, 'SuccessResponse')?.text;
  return { kind: q === 'acknowledgement' || q === 'acknowledgment' ? 'waiting' : q === 'response' ? 'accepted' : 'error', fn: unesc(one(xml, 'Function')?.text), correlation: unesc(one(xml, 'CorrelationID')?.text), url: unesc(end?.text), wait: Math.min(60, Math.max(2, Number(end?.attrs.match(/PollInterval=["'](\d+)/)?.[1] || 10))),
    errors: own.length ? own : gateway, own: own.length > 0, gateway: gateway[0]?.number || '', receipt: success ? all(success, 'Message').map(m => unesc(m.text)).join('\n') : '', accepted: unesc(one(success, 'AcceptedTime')?.text) };
}

/** What a reply means for the message. */
export function outcome(r) {
  if (!r) return 'unsure';
  if (r.kind !== 'error') return r.kind;
  if (['2000', '2005'].includes(r.gateway)) return 'unsure';          // HMRC has lost track of it, or never heard back from its own system
  return ['1000', '3000'].includes(r.gateway) && !r.errors.some(e => e.number && !['1000', '3000'].includes(e.number)) ? 'failed' : 'rejected';
}

const NAMES = { GENDER: 'sex', DATEOFBIRTH: 'date of birth', STARTDATE: 'start date', LEAVINGDATE: 'leaving date', NINO: 'National Insurance number', NILETTER: 'National Insurance letter', TAXCODE: 'tax code', PMTDATE: 'payday' };
const inWords = (t) => String(t || '').replace(/\[([A-Z]+)\]/g, (_, k) => NAMES[k] || k.toLowerCase()).replace(/[.\s]*Please check[.\s]*$/, '.');

/** HMRC's errors in words we use. what.order says who each Employee was. */
export function plainErrors(errors, what = {}) {
  return (errors || []).map(e => {
    const n = e.at?.match(/Employee\[(\d+)\]/), id = n ? what.order?.[Number(n[1]) - 1] : null, who = id ? what.people?.[id]?.name || '' : '';
    const text = ['1046', '1002'].includes(e.number) ? 'HMRC did not accept the user ID and password. Check them, and check PAYE for Employers is switched on for that login.'
      : e.number === '1000' || e.number === '3000' ? "HMRC's system had a fault. Nothing was recorded. Try again later."
        : e.number === '2021' ? 'The proof mark did not match. Tell Claude, this one is ours to fix.' : inWords(e.text) || `HMRC error ${e.number}`;
    return { number: e.number, who, user_id: id, text };
  });
}

/** Why a report is going after payday. */
export const LATE = [['G', 'The PAYE reference had not come yet, or another good reason'], ['', 'No good reason']];

/** The tax month a date is in, as HMRC writes it: the 6th to the 5th. */
export function taxMonthDates(year, month) {
  const at = (m, d) => new Date(Date.UTC(year, 2 + m, d)).toISOString().slice(0, 10);
  return { from: at(month, 6), to: at(month + 1, 5) };
}

/** A made up company's report, for HMRC's test service only. */
export function exampleReport(year) {
  const gross = 2500, person = { user_id: 'sam', payroll_no: 1, first_names: 'Sam', last_name: 'Example', dob: '1990-05-05', gender: 'M', address: '1 High Street, Leeds', postcode: 'LS1 4AB', ni_letter: 'A', tax_code: '1257L', starter: 'A', starter_code: 'A', pay_from: `${year}-12-27`, weekly_hours: 40 };
  const run = { id: 'example', tax_year: year, tax_month: 10, payday: `${year + 1}-01-26`, period_end: `${year + 1}-01-26` };
  const slip = { user_id: 'sam', run_id: 'example', tax_year: year, tax_month: 10, payday: run.payday, gross, tax: 0, employee_ni: 116.16, employer_ni: 312.45, loans: 0, pension_employee: 0, expenses: 0, detail: { taxCode: '1257L', niLetter: 'A' } };
  return { run, report: payReport({ employer: { payday: 26 }, run, slips: [slip], people: [person], messages: [], today: run.payday }) };
}

/** Tax months that have ended with nobody paid, and HMRC not told. Oldest first. */
export function emptyMonths({ employer, runs, messages, today }) {
  const out = [], first = counted(messages, 'fps')[0];
  for (const year of Object.keys(RTI_YEARS).map(Number)) for (let m = 1; m <= 12; m++) {
    const d = taxMonthDates(year, m);
    if (d.to >= today) return out;
    const known = (employer.registered_on && employer.registered_on <= d.from) || (first && (first.tax_year < year || (first.tax_year === year && first.tax_month < m)));
    if (known && !runs.some(r => r.tax_year === year && r.tax_month === m) && !counted(messages, 'eps').some(x => x.tax_year === year && x.tax_month === m && x.what?.noPay)) out.push({ year, month: m, ...d });
  }
  return out;
}

/** Where one approved month stands with HMRC. */
export function monthState(ctx) {
  const { run, messages = [] } = ctx, mine = messages.filter(m => m.run_id === run.id && m.kind === 'fps').sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at)));
  const open = mine.find(m => ['sending', 'waiting', 'unsure'].includes(m.status) && m.mode === 'live'), report = payReport(ctx), good = mine.find(m => m.status === 'accepted' && ['live', 'other'].includes(m.mode));
  const bad = mine.find(m => ['rejected', 'failed'].includes(m.status) && m.mode === 'live' && (!good || m.sent_at > good.sent_at));
  return { report, open, good, bad: good && report.nothing ? undefined : bad, test: mine.find(m => m.mode === 'til'), state: open ? (open.status === 'unsure' ? 'unsure' : 'waiting') : good && report.nothing ? 'done' : good ? 'changed' : 'todo' };
}

/** The Employment Allowance: what HMRC has been told this year against what we want. Undefined means nothing to say. */
export function allowanceToTell(employer, year, messages) {
  const last = counted(messages, 'eps').filter(m => m.tax_year === year && typeof m.what?.allowance === 'boolean').pop()?.what.allowance ?? false, want = employer.claim_allowance !== false;
  return want === last ? undefined : want;
}
