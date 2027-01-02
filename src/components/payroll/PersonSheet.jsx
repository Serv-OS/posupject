import { useState } from 'react';
import { supabase } from '../../lib/supabase';
import { MoneyModal, Go, Plain } from '../money/shared.jsx';
import SearchSelect from '../SearchSelect.jsx';
import { NI_LETTERS, readTaxCode, MON_FRI } from '../../lib/ukPay.js';
import { taxYearNow } from '../../lib/payRun.js';
import { p45Letter } from '../../lib/starter.js';
import { cleanNino } from '../../../supabase/functions/_shared/rti.js';

export const field = 'w-full px-3 py-2.5 border border-[rgb(var(--c-text)/.22)] rounded-[10px] text-[15px] text-paper focus:outline-none focus:border-ember';
export function F({ label, hint, wide, children }) {
  return <label className={`block ${wide ? 'col-span-2' : 'max-sm:col-span-2'}`}><span className="block text-[14px] font-medium text-paper mb-1">{label}</span>{children}{hint && <span className="block text-[13px] text-muted mt-1">{hint}</span>}</label>;
}
const Head = ({ children }) => <div className="col-span-2 text-[16px] font-bold text-paper mt-4 first:mt-0">{children}</div>;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const NUM = ['annual_salary', 'hourly_rate', 'weekly_hours', 'p45_pay', 'p45_tax', 'full_sick_days', 'leave_entitlement_days'];
const BLANK = { active: true, pay_type: 'salary', weekly_hours: 40, tax_code: '1257L', ni_letter: 'A', pension: 'check', p45_pay: 0, p45_tax: 0, full_sick_days: 0 };

/** Everything payroll needs to know about one person. */
export default function PersonSheet({ person, profile, onClose, onSaved }) {
  const [f, setF] = useState({ ...BLANK, legal_name: profile.display_name || '', weekly_hours: profile.default_weekly_hours || 40, ...person,
    work_days: profile.work_days?.length ? profile.work_days : MON_FRI, employed_from: profile.employed_from || '', leave_entitlement_days: profile.leave_entitlement_days ?? 28 });
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const text = (k, x = {}) => <input className={field} value={f[k] ?? ''} onChange={e => set(k, e.target.value)} autoComplete="off" {...x} />;
  const pick = (k, opts) => <SearchSelect className={field} value={f[k] ?? ''} onChange={e => set(k, e.target.value)}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</SearchSelect>;
  const check = (k, l, hint) => <label className="col-span-2 flex items-start gap-2.5 text-[15px] text-paper cursor-pointer"><input type="checkbox" className="mt-1" checked={!!f[k]} onChange={e => set(k, e.target.checked)} /><span>{l}{hint && <span className="block text-[13px] text-muted">{hint}</span>}</span></label>;
  const save = async () => {
    const code = String(f.tax_code || '').toUpperCase().trim(), ni = String(f.ni_number || '').toUpperCase().replace(/\s/g, ''), sort = String(f.sort_code || '').replace(/\D/g, ''), acc = String(f.account_number || '').replace(/\D/g, '');
    const bad = !readTaxCode(code) ? 'That tax code is not one HMRC uses. It looks like 1257L.' : ni && !cleanNino(ni) ? 'That is not a National Insurance number HMRC uses. It looks like AB 12 34 56 C.'
      : sort && sort.length !== 6 ? 'A sort code is 6 numbers.' : acc && acc.length !== 8 ? 'An account number is 8 numbers.' : !f.work_days.length ? 'Pick at least one working day.'
        : f.director && !f.director_from ? 'Add the date they became a director. National Insurance is worked out from it.' : NUM.some(k => f[k] !== '' && f[k] != null && !(Number(f[k]) >= 0)) ? 'One of the amounts is not a number.' : '';
    if (bad) { setErr(bad); return; }
    const p = { ...f, user_id: profile.id, tax_code: code, ni_number: ni, sort_code: sort, account_number: acc, p45_year: f.starter === 'p45' ? f.p45_year || taxYearNow() : null, ...(f.starter === 'p45' ? {} : { p45_pay: 0, p45_tax: 0 }) };
    for (const k of ['regulars', 'emergency_contact', 'right_to_work', 'payroll_no']) delete p[k]; // changed elsewhere, never from here
    p.starter_code = f.starter === 'p45' ? p45Letter(code) : f.starter || null;
    for (const k of Object.keys(p)) if (p[k] === '') p[k] = null;
    for (const k of NUM) if (p[k] != null) p[k] = Number(p[k]);
    for (const k of ['p45_pay', 'p45_tax', 'full_sick_days']) p[k] = p[k] ?? 0;
    p.weekly_hours = p.weekly_hours || 40; p.leave_entitlement_days = p.leave_entitlement_days ?? 28;
    setBusy(true); setErr('');
    const { error } = await supabase.rpc('payroll_person_save', { p });
    setBusy(false);
    if (error) setErr(error.message); else onSaved(`${f.legal_name || 'Pay details'} saved.`);
  };
  return (
    <MoneyModal title={f.legal_name || profile.display_name} sub="Only people who run payroll can see this." onClose={onClose}>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3.5">
        <Head>Pay</Head>
        <F label="Paid by">{pick('pay_type', [['salary', 'Salary'], ['hourly', 'The hour']])}</F>
        {f.pay_type === 'hourly' ? <F label="Pay an hour, £">{text('hourly_rate', { inputMode: 'decimal' })}</F> : <F label="Salary a year, £">{text('annual_salary', { inputMode: 'decimal' })}</F>}
        <F label="Hours a week">{text('weekly_hours', { inputMode: 'decimal' })}</F>
        <F label="First day to pay from">{text('pay_from', { type: 'date' })}</F>
        {f.pay_type === 'hourly' && check('hours_vary', 'Their hours change from week to week', 'Holiday is then paid on the average of the weeks they worked.')}
        <F label="Leaving on" hint="Leave empty if they are staying.">{text('leave_on', { type: 'date' })}</F>
        <Head>About them</Head>
        <F label="Full legal name" wide>{text('legal_name')}</F>
        <F label="First names" hint="HMRC wants them apart.">{text('first_names')}</F><F label="Last name">{text('last_name')}</F>
        <F label="Job title" wide>{text('job_title')}</F>
        <F label="Date of birth">{text('dob', { type: 'date' })}</F>
        <F label="Sex, for HMRC">{pick('gender', [['', 'Not set'], ['F', 'Female'], ['M', 'Male']])}</F>
        <F label="Home address" hint="Street, then a comma, then the town." wide>{text('address')}</F>
        <F label="Postcode">{text('postcode')}</F>
        <F label="National Insurance number">{text('ni_number')}</F>
        <Head>Tax</Head>
        <F label="What did they give you?">{pick('starter', [['', 'Not asked yet'], ['p45', 'A P45'], ['A', 'Checklist, statement A'], ['B', 'Checklist, statement B'], ['C', 'Checklist, statement C']])}</F>
        <F label="Tax code" hint={<>Add M1 at the end if it is month 1. <a href="https://www.gov.uk/new-employee-tax-code" target="_blank" rel="noreferrer" className="underline">Find it on GOV.UK</a></>}>{text('tax_code')}</F>
        {f.starter === 'p45' && <><F label="Pay so far on the P45, £">{text('p45_pay', { inputMode: 'decimal' })}</F><F label="Tax so far on the P45, £">{text('p45_tax', { inputMode: 'decimal' })}</F></>}
        <F label="National Insurance letter" hint="A for most people.">{pick('ni_letter', Object.keys(NI_LETTERS).map(k => [k, k]))}</F>
        <F label="Student loan">{pick('student_loan', [['', 'None'], ['1', 'Plan 1'], ['2', 'Plan 2'], ['4', 'Plan 4'], ['5', 'Plan 5']])}</F>
        {check('postgrad_loan', 'Has a postgraduate loan')}
        {check('director', 'Is a company director')}
        {f.director && <F label="Director since">{text('director_from', { type: 'date' })}</F>}
        <Head>Holiday and sick days</Head>
        <div className="col-span-2"><div className="text-[14px] font-medium text-paper mb-1.5">Days they work</div><div className="flex flex-wrap gap-1.5">{DAYS.map((d, i) => { const on = f.work_days.includes(i + 1);
          return <button key={d} type="button" aria-pressed={on} onClick={() => set('work_days', on ? f.work_days.filter(x => x !== i + 1) : [...f.work_days, i + 1].sort())} className="min-h-[42px] px-3.5 rounded-[10px] border text-[14px] font-semibold" style={on ? { background: 'rgb(var(--c-primary))', borderColor: 'transparent', color: 'rgb(var(--c-ink))' } : { borderColor: 'var(--bdr)', color: 'rgb(var(--c-muted))' }}>{d}</button>; })}</div></div>
        <F label="Holiday days a year" hint="28 is the least for 5 days a week, bank holidays included.">{text('leave_entitlement_days', { inputMode: 'decimal' })}</F>
        <F label="Started work on" hint="The first year's holiday is counted from here.">{text('employed_from', { type: 'date' })}</F>
        <F label="Sick days at full pay, a year" hint="0 means Statutory Sick Pay only.">{text('full_sick_days', { inputMode: 'numeric' })}</F>
        <Head>Pension</Head>
        <F label="Are they in the pension?" wide>{pick('pension', [['check', 'Not yet'], ['in', 'Yes, 5% from them and 3% from us'], ['out', 'They opted out'], ['not_needed', 'They do not have to join']])}</F>
        <Head>Bank account to pay into</Head>
        <F label="Name on the account" wide>{text('bank_account_name')}</F>
        <F label="Sort code">{text('sort_code', { inputMode: 'numeric' })}</F><F label="Account number">{text('account_number', { inputMode: 'numeric' })}</F>
        {person && check('active', 'On the payroll')}
      </div>
      {err && <div role="alert" className="mt-4 text-[14px]" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}
      <div className="mt-5 flex gap-2"><Go disabled={busy} onClick={save}>{busy ? 'Saving' : 'Save'}</Go><Plain onClick={onClose}>Cancel</Plain></div>
    </MoneyModal>
  );
}
