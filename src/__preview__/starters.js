// Harness only: made up new starters, with the database functions of migration
// 157 and 158 faked in memory. Peter is the person logged in, so he also has a form.
import { TABLES, supabase } from './stub.js';
import { BUILT_IN, merge, varsFor, NOTICE } from '../lib/contracts.js';

export function seedStarters() {
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), now = () => new Date().toISOString(), id = () => Math.random().toString(36).slice(2), ME = 'u-peter';
  const terms = (name, job_title, x = {}) => ({ name, job_title, pay_type: 'salary', annual_salary: 30000, hourly_rate: '', weekly_hours: 40, hours_vary: false, work_days: [1, 2, 3, 4, 5], start_date: day(-5), place_of_work: 'Your home address in the UK', holiday_days: 28, probation_months: 3, notice: NOTICE, full_sick_days: 0, ...x });
  const text = (t) => merge(BUILT_IN[0].body, varsFor({ name: t.name, terms: t, employer: TABLES.payroll_employer[0], today: day(0) }));
  const make = (user_id, t, x = {}) => ({ id: id(), user_id, status: 'inProgress', answers: {}, docs: [], sent_at: now(), created_at: now(), updated_at: now(), rev: 0, meta: { terms: t, contractName: 'Standard contract', contractBody: BUILT_IN[0].body, contractText: text(t), ...x.meta }, ...x, });
  TABLES.profiles.push({ id: 'u-sam', display_name: 'Sam', email: 'sam@example.com', role: 'editor' }, { id: 'u-ash', display_name: 'Ash', email: 'ash@example.com', role: 'editor' });
  const t = terms('Sam Example', 'Support Engineer'), cases = window.__cases = [make(ME, terms('Peter Example', 'Founder', { start_date: day(5) }))];
  const done = make('u-sam', t, { status: 'submitted', docs: [{ id: 'd1', type: 'RTW', name: 'passport.jpg', file_url: 'u-sam/a.jpg', status: 'pending' }, { id: 'd2', type: 'p45', name: 'p45.pdf', file_url: 'u-sam/b.pdf', status: 'pending' }], answers: { terms_ok: false, terms_note: 'My hours are 37.5', first_names: 'Sam Lee', last_name: 'Example', dob: '1996-05-05', gender: 'F', address: '1 Example Road\nSheffield', postcode: 'S1 1AA', mobile: '07700 900111', ni_number: 'AB123456C', ec_name: 'Pat Example', ec_phone: '07700 900222', ec_relationship: 'Partner', has_p45: true, p45_left: day(-20), p45_code: '1257L', p45_month1: false, p45_pay: '15000', p45_tax: '1100', has_loan: true, loan_stop: false, loans: [{ from: 'england', when: 'to2023' }], bank_account_name: 'S Example', sort_code: '000000', account_number: '12345678', british: true, id_kind: 'passport', declared: true } });
  done.meta.signature = { name: 'Sam Lee Example', signedAt: now() }; cases.push(done);
  const changes = window.__changes = [{ id: 'ch1', user_id: 'u-sarah', what: { bank_account_name: 'S Example', sort_code: '112233', account_number: '87654321' }, status: 'waiting' }];
  TABLES.wf_doc_templates = [{ id: 'tpl1', kind: 'contract', name: 'Part time contract', body: 'CONTRACT\n\nDear {{first_name}}, you are our {{position}} from {{start_date}}.\n\n1. Pay\n{{rate}}', active: true, created_at: now(), updated_at: now() }];
  TABLES.payroll_people.push({ user_id: ME, legal_name: 'Peter Example', active: true, pay_type: 'salary', annual_salary: 12000, weekly_hours: 40, tax_code: '1257L', ni_letter: 'A', pay_from: day(-5), address: '2 Example Street', postcode: 'S2 2BB', bank_account_name: 'P Example', sort_code: '000000', account_number: '55554444', emergency_contact: { name: 'Jo', phone: '07700 900333' } });
  const inv = supabase.functions.invoke, old = supabase.rpc, ok = (data = null) => Promise.resolve({ data, error: null }), bad = (message) => Promise.resolve({ data: null, error: { message } }), of = (i) => cases.find(c => c.id === i), my = () => cases.find(c => c.user_id === ME);
  const touch = (c, x) => { Object.assign(c, x, { updated_at: now() + Math.random(), rev: (c.rev || 0) + 1 }); return ok(); }, copy = (x) => JSON.parse(JSON.stringify(x));
  supabase.functions.invoke = (n, o) => { if (n !== 'starter-email') return inv(n, o); of(o.body.id).sent_at = now(); window.__emailed = o.body.id; return Promise.resolve({ data: { ok: true }, error: null }); };
  supabase.rpc = (n, a = {}) => {
    const o = my();
    if (n === 'my_onboarding') return ok(o ? copy({ id: o.id, status: o.status, answers: o.answers, docs: o.docs, ...Object.fromEntries(['terms', 'offerText', 'offerAccepted', 'contractText', 'signature', 'note'].map(k => [k, o.meta[k]])) }) : null);
    if (n === 'my_onboarding_save') return touch(o, { answers: { ...o.answers, ...copy(a.p) } });
    if (n === 'my_onboarding_doc') return touch(o, { docs: [...o.docs, { id: id(), type: a.p_type, name: a.p_name, file_url: a.p_path, status: 'pending' }] });
    if (n === 'my_onboarding_doc_remove') return touch(o, { docs: o.docs.filter(d => d.id !== a.p_doc) });
    if (n === 'my_onboarding_accept') return touch(o, { meta: { ...o.meta, offerAccepted: { acceptedAt: now() } } });
    if (n === 'my_onboarding_sign') return a.p_name.trim().length < 3 ? bad('Type your full name to sign.') : touch(o, { meta: { ...o.meta, signature: { name: a.p_name, signedAt: now() } } });
    if (n === 'my_onboarding_submit') return touch(o, { status: 'submitted' });
    if (n === 'my_details') { const p = TABLES.payroll_people.find(x => x.user_id === ME); return ok({ address: p.address, postcode: p.postcode, mobile: '07700 900444', emergency_contact: p.emergency_contact, bank_account_name: p.bank_account_name, account_end: p.account_number.slice(-4), waiting: changes.some(c => c.user_id === ME) ? now() : null }); }
    if (n === 'my_details_ask') { changes.push({ id: id(), user_id: ME, what: a.p }); return ok(); }
    if (n === 'onboarding_list') return ok(copy({ cases, changes }));
    if (/^onboarding_(rtw|approve)$/.test(n) && a.p_rev !== of(a.p_id).rev) return bad('This form changed since you opened it. Load the page again and look first.');
    if (n === 'onboarding_start') { const { user_id, case_id, rev, ...m } = a.p, was = cases.find(c => c.user_id === user_id && c.status !== 'complete'); if (was) { const sig = was.meta.contractText === m.contractText ? was.meta.signature : undefined; touch(was, { meta: { ...was.meta, ...m, signature: sig }, status: sig ? was.status : 'inProgress' }); return ok(was.id); } const c = make(user_id, m.terms, { sent_at: null, meta: m }); cases.unshift(c); return ok(c.id); }
    if (n === 'onboarding_back') return touch(of(a.p_id), { status: 'inProgress', meta: { ...of(a.p_id).meta, note: a.p_note } });
    if (n === 'onboarding_rtw') return touch(of(a.p_id), { meta: { ...of(a.p_id).meta, rtw: { ...a.p, checkedBy: ME } } });
    if (n === 'onboarding_doc_add') return touch(of(a.p_id), { docs: [...of(a.p_id).docs, { id: id(), type: a.p_type, name: a.p_name, file_url: a.p_path }] });
    if (n === 'onboarding_approve') { const k = of(a.p_id), x = k.answers, t = k.meta.terms, p = { ...a.p_tax, user_id: k.user_id, active: true, leave_on: null, legal_name: `${x.first_names} ${x.last_name}`, dob: x.dob, bank_account_name: x.bank_account_name, sort_code: x.sort_code, account_number: x.account_number, job_title: t.job_title, pay_type: t.pay_type, annual_salary: t.annual_salary, weekly_hours: t.weekly_hours, pay_from: t.start_date }; window.__approved = p; touch(k, { status: 'complete' }); return old('payroll_person_save', { p }); }
    if (n === 'onboarding_cancel') { cases.splice(cases.indexOf(of(a.p_id)), 1); return ok(); }
    if (n === 'detail_change_decide') { const c = changes.splice(changes.findIndex(x => x.id === a.p_id), 1)[0]; if (a.p_yes) Object.assign(TABLES.payroll_people.find(p => p.user_id === c.user_id), c.what); return ok(); }
    return old(n, a);
  };
}
