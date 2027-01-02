import { describe, it, expect } from 'vitest';
import { taxFor, loanFrom, p45Letter, p45Counts, stepsFor, firstOpen, tidy, NI_RE, cleanNi, cleanPostcode, readCase, personFrom, starterYear } from './starter.js';
import { readTaxCode } from './ukPay.js';
import { BUILT_IN, varsFor, merge, gaps, insertAt, dayWords, isHeading, FIELDS, SAMPLE, readFile, contractPdf, templatesOf } from './contracts.js';

const Y = { year: 2026, start: '2026-12-27' }, NO = { has_p45: false, other_job: false, has_pension: false, since_april: false };
const tax = (a, y = Y) => { const t = taxFor({ ...NO, ...a }, y); return t && [t.starter, t.starter_code, t.tax_code, t.p45_pay, t.p45_tax, t.p45_year]; };

describe('HMRC tax code rules', () => {
  it('no P45: statements A, B and C', () => {
    expect(tax({})).toEqual(['A', 'A', '1257L', 0, 0, null]);
    expect(tax({ since_april: true })).toEqual(['B', 'B', '1257L M1', 0, 0, null]);
    expect(tax({ other_job: true })).toEqual(['C', 'C', 'BR', 0, 0, null]);
    expect(tax({ has_pension: true, since_april: true })).toEqual(['C', 'C', 'BR', 0, 0, null]);
  });
  it('unanswered is never guessed', () => { expect(taxFor({ has_p45: false }, Y)).toBe(null); expect(taxFor({ ...NO, since_april: null }, Y)).toBe(null); });
  it('P45 from this tax year keeps its code and carries the totals', () => {
    expect(tax({ has_p45: true, p45_left: '2026-10-31', p45_code: '1100L', p45_pay: '15000', p45_tax: '1500' })).toEqual(['p45', 'B', '1100L', 15000, 1500, 2026]);
    expect(tax({ has_p45: true, p45_left: '2026-10-31', p45_code: 'BR', p45_pay: '100', p45_tax: '20' })).toEqual(['p45', 'C', 'BR', 100, 20, 2026]);
  });
  it('a month 1 P45 carries nothing over', () => {
    expect(tax({ has_p45: true, p45_left: '2026-10-31', p45_code: '1257L', p45_month1: true, p45_pay: '900', p45_tax: '90' })).toEqual(['p45', 'B', '1257L M1', 0, 0, 2026]);
    expect(tax({ has_p45: true, p45_left: '2026-10-31', p45_code: '1257L M1', p45_pay: '900', p45_tax: '90' })).toEqual(['p45', 'B', '1257L M1', 0, 0, 2026]);
  });
  it('P45 from last tax year', () => {
    expect(tax({ has_p45: true, p45_left: '2026-04-05', p45_code: '1257L' })).toEqual(['p45', 'B', '1257L M1', 0, 0, null]);
    expect(tax({ has_p45: true, p45_left: '2025-04-06', p45_code: 'D0' })).toEqual(['p45', 'C', 'D0', 0, 0, null]);
    expect(taxFor({ has_p45: true, p45_left: '2026-03-01', p45_code: '1257L' }, { year: 2026, start: '2026-05-01' }).warn).toMatch(/GOV.UK/);
  });
  it('an older P45 does not count, so the questions are asked', () => {
    const a = { ...NO, has_p45: true, p45_left: '2025-04-05' };
    expect(p45Counts(a, 2026)).toBe(false); expect(tax(a)[0]).toBe('A');
    expect(stepsFor(a, { today: '2027-01-01', year: 2026, docs: [] }).map(s => s.id)).toContain('other_job');
  });
  it('letters', () => { expect(['1257L', 'K100', 'BR', '0T M1', 'D1', 'SBR', 'SD2', 'C1257L'].map(p45Letter)).toEqual(['B', 'B', 'C', 'C', 'C', 'C', 'C', 'B']); });
  it('every code it gives can be read by the pay engine', () => { for (const a of [{}, { since_april: true }, { other_job: true }]) expect(readTaxCode(tax(a)[2])).toBeTruthy(); });
  it('the tax year is the one their first pay falls in', () => { expect(starterYear('2026-12-27', '2027-01-01')).toBe(2026); expect(starterYear('2027-05-01', '2027-03-01')).toBe(2027); });
});

describe('student loans', () => {
  const loan = (loans, x = {}) => { const l = loanFrom({ has_loan: true, loan_stop: false, loans, ...x }); return [l.student_loan, l.postgrad_loan]; };
  it('plans', () => {
    expect(loan([{ from: 'england', when: 'before2012' }])).toEqual(['1', false]); expect(loan([{ from: 'england', when: 'to2023' }])).toEqual(['2', false]); expect(loan([{ from: 'england', when: 'from2023' }])).toEqual(['5', false]);
    expect(loan([{ from: 'wales', when: 'from2012' }])).toEqual(['2', false]); expect(loan([{ from: 'scotland' }])).toEqual(['4', false]); expect(loan([{ from: 'ni' }])).toEqual(['1', false]); expect(loan([{ from: 'unsure' }])).toEqual(['5', false]);
  });
  it('two plans use the lowest starting point, and postgraduate runs beside it', () => { expect(loan([{ from: 'england', when: 'to2023' }, { from: 'england', when: 'before2012' }, { from: 'england', when: 'pg' }])).toEqual(['1', true]); expect(loan([{ from: 'england', when: 'pg' }])).toEqual([null, true]); });
  it('none when nothing is due', () => { expect(loan([{ from: 'ni' }], { loan_stop: true })).toEqual([null, false]); expect(loanFrom({ has_loan: false }).student_loan).toBe(null); });
});

const answers = { terms_ok: true, first_names: 'Sam Lee', last_name: 'Example', dob: '1995-05-05', gender: 'F', address: '1 Road', postcode: 's11aa', mobile: '07700 900111', ni_number: 'ab 12 34 56 c', ec_name: 'Pat', ec_phone: '07700900000', ...NO, has_loan: false,
  bank_account_name: 'S Example', sort_code: '00-00-00', account_number: '12345678', british: true, id_kind: 'passport', declared: true };
const terms = { name: 'Sam Example', job_title: 'Engineer', pay_type: 'salary', annual_salary: '30000', weekly_hours: 40, work_days: [1, 2, 3, 4, 5], start_date: '2026-12-27', holiday_days: 28, probation_months: 0, full_sick_days: 0, notice: 'One week', place_of_work: 'Home' };
const kase = (x = {}) => ({ user_id: 'u1', status: 'submitted', answers: tidy(answers), docs: [{ type: 'RTW' }], meta: { terms, contractText: 'x', signature: { name: 'Sam', signedAt: '2026-12-27T10:00:00Z' }, rtw: { method: 'original', checkedOn: '2026-12-20' } }, ...x });

describe('the form', () => {
  it('tidies what is typed', () => { const t = tidy(answers); expect([t.postcode, t.ni_number, t.sort_code]).toEqual(['S1 1AA', 'AB123456C', '000000']); expect(cleanPostcode('sw1a 1aa')).toBe('SW1A 1AA'); });
  it('National Insurance numbers', () => { expect(NI_RE.test(cleanNi('AB123456C'))).toBe(true); for (const x of ['QQ123456C', 'BG123456A', 'AB12345C', 'AB123456E']) expect(NI_RE.test(x)).toBe(false); });
  it('opens at the first thing missing and ends at the contract', () => {
    const c = { today: '2027-01-01', year: 2026, docs: [{ type: 'RTW' }] };
    expect(stepsFor({}, c)[firstOpen({}, c)].id).toBe('job'); expect(stepsFor(tidy(answers), c)[firstOpen(tidy(answers), c)].id).toBe('contract');
    const gone = { ...tidy(answers), sort_code: '123' }; expect(stepsFor(gone, c)[firstOpen(gone, c)].id).toBe('bank');
  });
  it('a certificate needs two photos, and a share code starts with W', () => {
    const c = { today: '2027-01-01', year: 2026, docs: [{ type: 'RTW' }], signed: true };
    expect(stepsFor({ ...answers, id_kind: 'certificate' }, c).find(s => s.id === 'id_doc').check({ ...answers, id_kind: 'certificate' }, c)).toMatch(/both/);
    const share = stepsFor({ british: false }, c).find(s => s.id === 'share'); expect(share.check({ share_code: 'w12 345 678' }, c)).toBe(''); expect(share.check({ share_code: 'R12345678' }, c)).toBeTruthy();
  });
});

describe('checking and approving', () => {
  it('a finished one has nothing stopping it', () => { const r = readCase(kase(), '2027-01-01'); expect(r.stop).toEqual([]); expect(r.look).toEqual([]); expect(r.duty).toBe('must_join'); });
  it('no right to work check stops it, a late one is said', () => {
    const k = kase(); expect(readCase({ ...k, meta: { ...k.meta, rtw: null } }, '2027-01-01').stop.length).toBe(1);
    expect(readCase({ ...k, meta: { ...k.meta, rtw: { checkedOn: '2027-01-02' } } }, '2027-01-03').look[0]).toMatch(/after they started/);
    const photo = readCase({ ...k, meta: { ...k.meta, rtw: { method: 'photo', checkedOn: '2026-12-20' } } }, '2027-01-01'); expect(photo.stop).toEqual([]); expect(photo.look).toEqual([]);
  });
  it('fills in the pay details', () => {
    const p = personFrom(kase(), '2027-01-01');
    expect(p).toMatchObject({ legal_name: 'Sam Lee Example', first_names: 'Sam Lee', last_name: 'Example', tax_code: '1257L', starter: 'A', starter_code: 'A', annual_salary: 30000, hourly_rate: null, sort_code: '000000', pay_from: '2026-12-27', employed_from: '2026-12-27', student_loan: null, leave_entitlement_days: 28 });
  });
  it('low pay is flagged', () => { const k = kase(); expect(readCase({ ...k, meta: { ...k.meta, terms: { ...terms, pay_type: 'hourly', hourly_rate: 9 } } }, '2027-01-01').look.join()).toMatch(/minimum wage/); });
});

describe('contracts', () => {
  const vars = varsFor({ name: 'Sam Example', terms, employer: { legal_name: 'EXAMPLE COMPANY LIMITED', payday: 26 }, today: '2027-01-01' });
  it('the ready made ones fill in with nothing left over', () => { for (const t of BUILT_IN) { expect(gaps(t.body, vars)).toEqual([]); expect(merge(t.body, vars)).not.toMatch(/\{\{|undefined|null/); } });
  it('covers every GOV.UK day one item', () => { const b = BUILT_IN[0].body; for (const x of ['business_name', 'full_name', 'position', 'start_date', 'rate', 'weekly_hours', 'working_days', 'holiday_days', 'place_of_work', 'probation', 'notice', 'sick_pay', 'payday']) expect(b).toContain(`{{${x}}}`); for (const x of ['continuous employment', 'permanent', 'Training', 'Pension', 'Other benefits', 'Other paid leave', 'disciplinary', 'Collective agreements', 'outside the UK']) expect(b).toContain(x); });
  it('names what is missing, and fields that do not exist', () => { expect(gaps('{{rate}} {{wages}}', { ...vars, rate: '' })).toEqual(['Pay', '{{wages}}, which is not a field']); });
  it('every field has an example', () => { expect(FIELDS.every(([k]) => SAMPLE[k])).toBe(true); expect(Object.keys(vars).sort()).toEqual(FIELDS.map(f => f[0]).sort()); });
  it('puts a field at the cursor', () => { expect(insertAt('Hi , ok', 'first_name', 3, 3)).toEqual({ body: 'Hi {{first_name}}, ok', caret: 17 }); });
  it('days and headings', () => { expect(dayWords([1, 2, 3, 4, 5])).toBe('Monday to Friday'); expect(dayWords([5, 1, 3])).toBe('Monday, Wednesday and Friday'); expect(isHeading('5. Pay')).toBe(true); expect(isHeading('You work 40 hours.')).toBe(false); });
  it('your own come before the ready made ones', () => { expect(templatesOf([{ id: 'a', kind: 'contract', name: 'Mine' }], 'contract').map(t => t.id)).toEqual(['a', 'builtin-contract']); });
  it('reads text files and explains the rest', async () => { expect(await readFile({ name: 'a.txt', text: async () => 'hello' })).toEqual({ text: 'hello' }); expect((await readFile({ name: 'a.pdf' })).error).toMatch(/PDF/); });
  it('makes the signed PDF', async () => { const d = await contractPdf({ text: merge(BUILT_IN[0].body, vars), signature: { name: 'Sam Example', signedAt: '2027-01-01T10:00:00Z' } }); expect(d.getNumberOfPages()).toBeGreaterThan(1); });
});
