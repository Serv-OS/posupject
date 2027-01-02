// New starters: the questions, and what the answers mean for pay. Nothing here
// touches the database or the screen.
//
// Sources (read 1 Jan 2027):
//  * HMRC starter checklist, 12/25: the tax and student loan questions
//  * GOV.UK "Work out your new employee's tax code", every branch
//  * Home Office employer's guide to right to work checks, October 2026
import { TAX_YEARS, taxPeriod, readTaxCode, pensionDuty, minimumWage, ageOn, niLetterFor } from './ukPay.js';

const iso = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const yes = (v) => v === true || v === 'yes';
const no = (v) => v === false || v === 'no';

// ── Checks on what is typed ─────────────────────────────────────────────────
// As HMRC writes them, the same rule as ServOS Workforce (staffIdRules.js).
export const NI_RE = /^(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$/;
export const cleanNi = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const digits = (v) => String(v || '').replace(/\D/g, '');
export const cleanPostcode = (v) => { const s = String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return s.length > 4 ? `${s.slice(0, -3)} ${s.slice(-3)}` : s; };
const POSTCODE = /^(GIR 0AA|[A-PR-UWYZ]([0-9]{1,2}|[A-HK-Y][0-9]([0-9]|[ABEHMNPRV-Y])?|[0-9][A-HJKPS-UW]) [0-9][ABD-HJLNP-UW-Z]{2})$/;
export const cleanShare = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const money = (v) => v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) >= 0;

// ── Tax ─────────────────────────────────────────────────────────────────────
/** The tax year their first pay falls in: when they start, or now if that has passed. */
export const starterYear = (start, today) => taxPeriod(start && start > today ? start : today).year;
/** The tax year a form is about. Payroll works it out from the first payday and keeps it with the job. */
export const caseYear = (terms, today) => Number(terms?.tax_year) || starterYear(terms?.start_date, today);
/** What the questions need to know about a form. */
export const ctxFor = (x, today) => ({ today, year: caseYear(x?.terms, today), start: x?.terms?.start_date, docs: x?.docs || [], offer: x?.offerText, accepted: !!x?.offerAccepted, signed: !!x?.signature });
// Someone who starts before the new tax year, and is first paid in it, has had no other job in it.
const before = (year, start) => !!start && start < `${year}-04-06`;
/** A P45 counts when the job ended this tax year or last. Older, and HMRC asks the three questions instead. */
export const p45Counts = (a, year) => yes(a.has_p45) && !!a.p45_left && a.p45_left >= `${year - 1}-04-06`;
/** HMRC wants a letter even with a P45: C for BR, 0T and the D codes, else B. */
export const p45Letter = (code) => (/^[SC]?(BR|0T|D[0-3])/.test(String(code || '').toUpperCase().replace(/\s/g, '')) ? 'C' : 'B');

/** What the tax answers mean. { starter, starter_code, tax_code, p45_pay, p45_tax, p45_year, why, warn } */
export function taxFor(a, { year, start }) {
  const plain = TAX_YEARS[year]?.defaultCode || '1257L', none = { p45_pay: 0, p45_tax: 0, p45_year: null };
  if (p45Counts(a, year)) {
    const code = readTaxCode(a.p45_code)?.text || '', letter = p45Letter(code), thisYear = a.p45_left >= `${year}-04-06`, m1 = yes(a.p45_month1) || readTaxCode(a.p45_code)?.month1;
    if (thisYear) return { starter: 'p45', starter_code: letter, tax_code: m1 ? `${code} M1` : code, p45_year: year, p45_pay: m1 ? 0 : Number(a.p45_pay || 0), p45_tax: m1 ? 0 : Number(a.p45_tax || 0),
      why: m1 ? 'The code on their P45, one month at a time, as the P45 says.' : 'The code on their P45, carrying on from their last job.' };
    if (letter === 'C') return { ...none, starter: 'p45', starter_code: 'C', tax_code: code, why: 'The code on their P45 from last tax year.' };
    return { ...none, starter: 'p45', starter_code: 'B', tax_code: `${plain} M1`, why: 'Their P45 is from last tax year, so HMRC says the normal code, one month at a time.',
      warn: start && start < `${year}-05-25` ? 'They started before 25 May with a P45 from last tax year. Check the code on GOV.UK.' : '' };
  }
  if (yes(a.other_job) || yes(a.has_pension)) return { ...none, starter: 'C', starter_code: 'C', tax_code: 'BR', why: yes(a.other_job) ? 'They have another job, so the tax free amount is used there.' : 'They get a pension, so the tax free amount is used there.' };
  if (yes(a.since_april) && !before(year, start)) return { ...none, starter: 'B', starter_code: 'B', tax_code: `${plain} M1`, why: 'They had another job or a taxable benefit since April, and there is no P45.' };
  if (no(a.other_job) && no(a.has_pension) && (no(a.since_april) || before(year, start))) return { ...none, starter: 'A', starter_code: 'A', tax_code: plain, why: 'This is their first job since April. They get the tax free amount from April onwards.' };
  return null;
}

// ── Student loans ───────────────────────────────────────────────────────────
export const LOAN_FROM = [['england', 'Student Finance England'], ['wales', 'Student Finance Wales'], ['scotland', 'Student Awards Agency Scotland'], ['ni', 'Student Finance Northern Ireland'], ['unsure', 'I am not sure']];
export const LOAN_WHEN = { england: [['before2012', 'Before 1 September 2012'], ['to2023', '1 September 2012 to 31 July 2023'], ['from2023', '1 August 2023 or later'], ['pg', "It was for a master's or doctorate"]],
  wales: [['before2012', 'Before 1 September 2012'], ['from2012', '1 September 2012 or later'], ['pg', "It was for a master's or doctorate"]] };
const PLAN = { england: { before2012: '1', to2023: '2', from2023: '5', pg: 'pg' }, wales: { before2012: '1', from2012: '2', pg: 'pg' }, scotland: '4', ni: '1', unsure: '5' };
const planOf = (l) => (typeof PLAN[l?.from] === 'string' ? PLAN[l.from] : PLAN[l?.from]?.[l?.when]) || null;
export const loanDone = (l) => !!planOf(l);

export function loanFrom(a, year = 2026) {
  const nothing = { student_loan: null, postgrad_loan: false };
  if (!yes(a.has_loan)) return { ...nothing, why: 'They have no student loan.' };
  if (yes(a.loan_stop)) return { ...nothing, why: 'They have a loan, but nothing is taken yet: still studying, finished this tax year, paid off, or paying by Direct Debit.' };
  const loans = (a.loans || []).map(planOf).filter(Boolean), over = (TAX_YEARS[year] || TAX_YEARS[2026]).loans;
  const plans = [...new Set(loans.filter(x => x !== 'pg'))].sort((x, y) => over[x][0] - over[y][0]), pg = loans.includes('pg');
  return { student_loan: plans[0] || null, postgrad_loan: pg,
    why: [plans.length > 1 ? `They have plans ${plans.join(' and ')}. HMRC says take the one with the lowest starting point, plan ${plans[0]}.` : plans[0] ? `Plan ${plans[0]}, from where and when they studied.` : '',
      (a.loans || []).some(l => l.from === 'unsure') ? 'They were not sure which. GOV.UK says use plan 5 until HMRC tells us.' : '', pg ? 'They also have a postgraduate loan.' : ''].filter(Boolean).join(' ') };
}

// ── The questions, one screen each ──────────────────────────────────────────
const need = (a, pairs) => pairs.find(([k]) => !String(a[k] ?? '').trim())?.[1] || '';
/** check(a, c) gives the words to show, or '' when it is fine. c: { today, year, docs, offer } */
export const STEPS = [
  { id: 'offer', part: 'Your job', title: 'Your offer', when: (a, c) => !!c.offer, check: (a, c) => (c.accepted ? '' : 'Press Accept the offer to carry on.') },
  { id: 'job', part: 'Your job', title: 'Is this right?', keys: ['terms_ok', 'terms_note'], check: (a) => (a.terms_ok == null ? 'Choose yes or no.' : no(a.terms_ok) && !String(a.terms_note || '').trim() ? 'Say what is wrong.' : '') },
  { id: 'name', part: 'About you', title: 'What is your full legal name?', hint: 'As on your passport or birth certificate. No short names or initials.', keys: ['first_names', 'last_name'], check: (a) => need(a, [['first_names', 'Add your first names.'], ['last_name', 'Add your last name.']]) },
  { id: 'dob', part: 'About you', title: 'When were you born?', keys: ['dob'], check: (a, c) => (!a.dob ? 'Add your date of birth.' : a.dob >= c.today || ageOn(a.dob, c.today) > 100 ? 'Check the year.' : ageOn(a.dob, c.today) < 16 ? 'You have to be 16 or over to use this form. Check the year.' : '') },
  { id: 'gender', part: 'About you', title: 'What is your sex?', hint: 'HMRC asks for this. It is what is on your birth certificate or gender recognition certificate.', keys: ['gender'], check: (a) => (['M', 'F'].includes(a.gender) ? '' : 'Choose one.') },
  { id: 'address', part: 'About you', title: 'Where do you live?', keys: ['address', 'postcode'], check: (a) => need(a, [['address', 'Add your address.'], ['postcode', 'Add your postcode.']]) || (POSTCODE.test(cleanPostcode(a.postcode)) ? '' : 'That postcode does not look right.') },
  { id: 'mobile', part: 'About you', title: 'What is your mobile number?', keys: ['mobile'], check: (a) => (digits(a.mobile).length >= 10 ? '' : 'Add your mobile number.') },
  { id: 'ni', part: 'About you', title: 'What is your National Insurance number?', hint: 'It is on an old payslip, a P60, or in the HMRC app.', keys: ['ni_number', 'no_ni'], check: (a) => (yes(a.no_ni) ? '' : !a.ni_number ? 'Add your number, or say you do not have one.' : NI_RE.test(cleanNi(a.ni_number)) ? '' : 'It should look like AB 12 34 56 C.') },
  { id: 'emergency', part: 'About you', title: 'Who should we call in an emergency?', keys: ['ec_name', 'ec_phone', 'ec_relationship'], check: (a) => need(a, [['ec_name', 'Add their name.']]) || (digits(a.ec_phone).length >= 10 ? '' : 'Add their phone number.') },
  { id: 'p45', part: 'Tax', title: 'Do you have a P45 from your last job?', hint: 'It is the form an employer gives you when you leave. If you only worked for yourself, say no.', keys: ['has_p45'], check: (a) => (a.has_p45 == null ? 'Choose yes or no.' : '') },
  { id: 'p45_left', part: 'Tax', title: 'When did that job end?', hint: 'It is the leaving date on your P45.', keys: ['p45_left'], when: (a) => yes(a.has_p45), check: (a, c) => (!a.p45_left ? 'Add the leaving date.' : a.p45_left > c.today ? 'That date is in the future.' : '') },
  { id: 'p45_rest', part: 'Tax', title: 'What does your P45 say?', hint: 'Copy these from part 2 or part 3.', keys: ['p45_code', 'p45_month1', 'p45_pay', 'p45_tax'], when: (a, c) => p45Counts(a, c.year),
    check: (a, c) => (!readTaxCode(a.p45_code) ? 'The tax code should look like 1257L.' : !c.docs.some(d => d.type === 'p45') ? 'Add a photo of your P45.' : a.p45_left >= `${c.year}-04-06` && !yes(a.p45_month1) && !(money(a.p45_pay) && money(a.p45_tax)) ? 'Add the total pay and total tax. Put 0 if it says 0.' : a.p45_left >= `${c.year}-04-06` && !yes(a.p45_month1) && Number(a.p45_tax) > Number(a.p45_pay) ? 'The tax is more than the pay. Check them.' : '') },
  { id: 'other_job', part: 'Tax', title: 'Do you have another job?', hint: 'A job where someone employs you. Working for yourself does not count.', keys: ['other_job'], when: (a, c) => !p45Counts(a, c.year), check: (a) => (a.other_job == null ? 'Choose yes or no.' : '') },
  { id: 'has_pension', part: 'Tax', title: 'Do you get a pension?', hint: 'A State, workplace or private pension that pays you money now. Paying into one does not count.', keys: ['has_pension'], when: (a, c) => !p45Counts(a, c.year) && no(a.other_job), check: (a) => (a.has_pension == null ? 'Choose yes or no.' : '') },
  { id: 'since_april', part: 'Tax', title: (a, c) => `Since 6 April ${c.year}, have you had any of these?`, keys: ['since_april'], when: (a, c) => !p45Counts(a, c.year) && no(a.other_job) && no(a.has_pension) && !before(c.year, c.start),
    bullets: ['Another job that has ended', "Jobseeker's Allowance", 'Employment and Support Allowance', 'Incapacity Benefit'], hint: 'Working for yourself does not count. Put what you earned on your Self Assessment tax return.', check: (a) => (a.since_april == null ? 'Choose yes or no.' : '') },
  { id: 'loan', part: 'Student loan', title: 'Do you have a student or postgraduate loan?', keys: ['has_loan'], check: (a) => (a.has_loan == null ? 'Choose yes or no.' : '') },
  { id: 'loan_stop', part: 'Student loan', title: 'Are any of these true?', keys: ['loan_stop'], when: (a) => yes(a.has_loan), bullets: (a, c) => ['You are still on the course the loan is for', `You finished or left the course after 6 April ${c.year}`, 'You have paid it all back', 'You pay the Student Loans Company by Direct Debit, near the end of the loan'], check: (a) => (a.loan_stop == null ? 'Choose yes or no.' : '') },
  { id: 'loans', part: 'Student loan', title: 'Where did the loan come from?', keys: ['loans'], when: (a) => yes(a.has_loan) && no(a.loan_stop), check: (a) => ((a.loans || []).length && a.loans.every(loanDone) ? '' : 'Choose where it came from and when the course started.') },
  { id: 'bank', part: 'Your pay', title: 'Where should we pay you?', keys: ['bank_account_name', 'sort_code', 'account_number'], check: (a) => need(a, [['bank_account_name', 'Add the name on the account.']]) || (digits(a.sort_code).length !== 6 ? 'A sort code is 6 numbers.' : digits(a.account_number).length !== 8 ? 'An account number is 8 numbers. Put a 0 in front if yours has 7.' : '') },
  { id: 'british', part: 'Right to work', title: 'Are you a British or Irish citizen?', hint: 'We have to check that everyone we employ is allowed to work in the UK.', keys: ['british'], check: (a) => (a.british == null ? 'Choose yes or no.' : '') },
  { id: 'id_doc', part: 'Right to work', title: 'Add a photo of your ID', keys: ['id_kind'], when: (a) => yes(a.british), check: (a, c) => (!a.id_kind ? 'Choose what you have.' : c.docs.filter(d => d.type === 'RTW').length < (a.id_kind === 'passport' ? 1 : 2) ? (a.id_kind === 'passport' ? 'Add the photo page of your passport.' : 'Add both: the certificate and the letter.') : '') },
  { id: 'share', part: 'Right to work', title: 'What is your share code?', hint: 'It is 9 letters and numbers and starts with W.', keys: ['share_code'], when: (a) => no(a.british), check: (a) => (/^W[A-Z0-9]{8}$/.test(cleanShare(a.share_code)) ? '' : 'A right to work share code is 9 letters and numbers and starts with W.') },
  { id: 'check', part: 'Finish', title: 'Check your answers', keys: ['declared'], check: (a) => (yes(a.declared) ? '' : 'Confirm your answers are right.') },
  { id: 'contract', part: 'Finish', title: 'Read and sign your contract', check: (a, c) => (c.signed ? '' : 'Sign the contract to finish.') },
];
export const stepsFor = (a, c) => STEPS.filter(s => !s.when || s.when(a, c));
export const say = (x, a, c) => (typeof x === 'function' ? x(a, c) : x);
/** The first screen that still needs something. */
export function firstOpen(a, c) { const list = stepsFor(a, c), i = list.findIndex(s => s.check(a, c)); return i < 0 ? list.length - 1 : i; }
/** Tidied before it is saved. */
export function tidy(a) {
  const out = { ...a };
  if ('ni_number' in out) out.ni_number = yes(out.no_ni) ? '' : cleanNi(out.ni_number);
  if ('postcode' in out) out.postcode = cleanPostcode(out.postcode);
  if ('sort_code' in out) out.sort_code = digits(out.sort_code);
  if ('account_number' in out) out.account_number = digits(out.account_number);
  if ('share_code' in out) out.share_code = cleanShare(out.share_code);
  for (const k of ['p45_pay', 'p45_tax']) if (typeof out[k] === 'string') out[k] = out[k].replace(/[£,\s]/g, '');
  if ('p45_code' in out && out.p45_code) out.p45_code = String(out.p45_code).toUpperCase().trim();
  for (const k of ['first_names', 'last_name', 'address', 'ec_name', 'ec_phone', 'mobile', 'bank_account_name']) if (typeof out[k] === 'string') out[k] = out[k].trim();
  return out;
}

// ── What payroll gets ───────────────────────────────────────────────────────
export const monthlyPay = (t) => (t.pay_type === 'hourly' ? Number(t.hourly_rate || 0) * Number(t.weekly_hours || 0) * 52 / 12 : Number(t.annual_salary || 0) / 12);

/** One new starter, worked out: pay details, the reasons, what stops it and what to look at.
 *  paid: their pay details if they are on the payroll already. payYear: the tax year of their first payday as it is now. */
export function readCase(o, today, { paid = null, payYear = null } = {}) {
  const a = { ...(o.answers || {}), loans: Array.isArray(o.answers?.loans) ? o.answers.loans.filter(l => l && typeof l === 'object') : [] }, t = o.meta?.terms || {};
  const c = ctxFor({ ...o.meta, docs: o.docs }, today), { year } = c;
  const tax = taxFor(a, { year, start: t.start_date }), loan = loanFrom(a, year), rtw = o.meta?.rtw, list = stepsFor(a, c), left = list.filter(s => s.check(a, c));
  const pay = monthlyPay(t), duty = TAX_YEARS[year] ? pensionDuty({ dob: a.dob, pay, payday: today, year }) : 'unknown';
  const pension = { must_join: 'ServOS puts them in the pension on their first payday, as the law says. They pay 5% and ServOS pays 3%.', can_ask: 'They do not have to join the pension, but they can ask to. ServOS tells them so.', none: 'They are not the right age for the pension.', unknown: 'Needs their date of birth.' }[duty];
  const stop = [], look = [];
  if (o.status === 'inProgress') stop.push(o.meta?.note ? 'They have been asked to change something.' : left.length ? `They have ${left.length} ${left.length === 1 ? 'question' : 'questions'} left.` : 'They have not pressed Finish yet.');
  if (o.status !== 'inProgress') { if (!paid && (!tax || !readTaxCode(tax.tax_code))) stop.push('The tax code cannot be worked out. Ask them to check the tax questions.'); if (!rtw) stop.push('Check their right to work, and record it below.'); }
  if (!paid && payYear && payYear !== year) stop.push(`Their first payday is now in the ${payYear} to ${payYear + 1} tax year. Press Change the terms and send it again, so the tax questions are right.`);
  if (paid?.regulars?.length) look.push('They have repeating pay or deductions set up already. Look at them on their pay.');
  if (no(a.terms_ok)) look.push(`They say the job details are wrong: ${a.terms_note}`);
  if (!paid && tax?.warn) look.push(tax.warn);
  if (rtw && t.start_date && rtw.checkedOn > t.start_date) look.push(`The right to work check was on ${iso(rtw.checkedOn)}, after they started. It should be done before.`);
  if (!rtw && t.start_date && t.start_date <= today) look.push('Their start date has passed and their right to work is not checked yet. Do it now.');
  if (o.meta?.signature && t.start_date && String(o.meta.signature.signedAt).slice(0, 10) > t.start_date) look.push('They signed the contract after their first day. They should have it on or before day one.');
  if (yes(a.no_ni)) look.push('They have no National Insurance number yet. They can apply on GOV.UK. Leave it empty until it comes.');
  const wage = t.pay_type === 'hourly' ? Number(t.hourly_rate) : Number(t.annual_salary || 0) / (52 * Number(t.weekly_hours || 40)), min = a.dob && t.start_date ? minimumWage(a.dob, t.start_date) : 0;
  if (min && wage < min) look.push(`£${(Math.floor(wage * 100 + 1e-6) / 100).toFixed(2)} an hour is under the minimum wage of £${min.toFixed(2)}.`);
  const letter = niLetterFor(a.dob, t.start_date && t.start_date > today ? t.start_date : today);
  return { a, t, year, tax, loan, letter, pension, duty, stop, look, left, total: list.length, name: [a.first_names, a.last_name].filter(Boolean).join(' ') };
}

/** What was worked out from the answers, for payroll. Everything else is taken
 *  from the signed form by the database, never from the screen. */
export function taxDetails(o, today) {
  const { tax, loan, letter } = readCase(o, today);
  return tax ? { starter: tax.starter, starter_code: tax.starter_code, tax_code: tax.tax_code, p45_pay: tax.p45_pay, p45_tax: tax.p45_tax, p45_year: tax.p45_year, student_loan: loan.student_loan, postgrad_loan: loan.postgrad_loan, ni_letter: letter } : {};
}
/** A change someone asked for, every part of it in words. */
export function changeWords(w) {
  const e = w.emergency_contact;
  return [('address' in w || 'postcode' in w) && `Address: ${[w.address, w.postcode].filter(Boolean).join(', ') || 'empty'}`, 'mobile' in w && `Mobile: ${w.mobile || 'empty'}`, e && `Emergency contact: ${[e.name, e.relationship, e.phone].filter(Boolean).join(', ') || 'empty'}`,
    changesBank(w) && `New bank account: ${[w.bank_account_name, w.sort_code, w.account_number].filter(Boolean).join(', ')}. Ring them to check it was them before you say yes`].filter(Boolean).join('. ');
}
export const changesBank = (w) => ['bank_account_name', 'sort_code', 'account_number'].some(k => k in (w || {}));
