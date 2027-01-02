import { useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, FileText, Info, UserPlus } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { dayKey } from '../../lib/taskGrouping.js';
import { MON_FRI } from '../../lib/ukPay.js';
import { firstPayYear } from '../../lib/payRun.js';
import { readCase, taxDetails, changeWords, changesBank, yes, LOAN_FROM, LOAN_WHEN } from '../../lib/starter.js';
import { templatesOf, varsFor, merge, gaps, rateWords, dayWords, downloadContract, NOTICE } from '../../lib/contracts.js';
import { Card } from '../crm/ui.jsx';
import { H } from '../money/MoneyHome.jsx';
import { Line, Go, Plain, MoneyModal } from '../money/shared.jsx';
import SearchSelect from '../SearchSelect.jsx';
import { F, field } from './PersonSheet.jsx';
import { Words, FileButton, addFile } from './StarterForm.jsx';

const at = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
export async function emailStarter(id) {
  const { error } = await supabase.functions.invoke('starter-email', { body: { id } });
  if (error) { const said = await error.context?.json?.().catch(() => null); throw new Error(said?.error || 'The email could not be sent.'); }
}
export const DOC_NAMES = { RTW: 'ID', visaCheck: 'GOV.UK check page', p45: 'P45', shareCode: 'Share code', other: 'File' };

const yearOf = (d, start) => firstPayYear(start, d.runs, d.startDay, d.employer.payday || 26);
const paidNow = (d, id, today) => d.people.find(p => p.user_id === id && p.active && (!p.leave_on || p.leave_on >= today)) || null;
const read = (o, d, today) => readCase(o, today, { paid: paidNow(d, o.user_id, today), payYear: yearOf(d, o.meta?.terms?.start_date) });

/** Start someone, or change the terms of one that is open. */
export function StartSheet({ d, edit, onClose, onSaved }) {
  const openFor = new Set(d.cases.filter(x => x.status !== 'complete').map(x => x.user_id)), old = edit?.meta || {}, contracts = templatesOf(d.templates, 'contract'), offers = templatesOf(d.templates, 'offer');
  const blank = { name: '', job_title: '', pay_type: 'salary', annual_salary: '', hourly_rate: '', weekly_hours: 40, hours_vary: false, work_days: MON_FRI, start_date: '', place_of_work: 'Your home address in the UK', holiday_days: 28, probation_months: 0, notice: NOTICE, full_sick_days: 0 };
  const [who, setWho] = useState(edit?.user_id || ''), [t, setT] = useState({ ...blank, ...(old.terms || {}) }), [tpl, setTpl] = useState(contracts.find(x => x.name === old.contractName)?.id || contracts[0].id), [offer, setOffer] = useState(old.offerText ? 'keep' : '');
  const [body, setBody] = useState(old.contractBody || contracts[0].body), [look, setLook] = useState(false), [words, setWords] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const set = (k, v) => { setErr(''); setT(x => ({ ...x, [k]: v })); }, text = (k, x = {}) => <input className={field} value={t[k] ?? ''} onChange={e => set(k, e.target.value)} autoComplete="off" {...x} />;
  const choose = (id) => { const p = d.people.find(x => x.user_id === id), pr = d.profiles.find(x => x.id === id); setWho(id);
    setT(x => ({ ...x, name: p?.legal_name || pr?.display_name || '', ...(p ? { pay_type: p.pay_type, annual_salary: p.annual_salary ?? '', hourly_rate: p.hourly_rate ?? '', weekly_hours: p.weekly_hours, hours_vary: p.hours_vary, full_sick_days: p.full_sick_days, job_title: p.job_title || x.job_title, start_date: p.pay_from || x.start_date } : {}), ...(pr?.work_days?.length ? { work_days: pr.work_days } : {}) })); };
  const today = dayKey(new Date()), vars = varsFor({ name: t.name, terms: t, employer: d.employer, today }), offerBody = offers.find(x => x.id === offer)?.body, offerText = offer === 'keep' ? old.offerText : offerBody ? merge(offerBody, vars) : '';
  const num = (v) => v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) >= 0;
  const wrong = () => !who ? 'Choose who it is.' : String(t.name).trim().split(/\s+/).length < 2 ? 'Add their full name, for the contract.' : !String(t.job_title).trim() ? 'Add the job title.' : !(Number(t.pay_type === 'hourly' ? t.hourly_rate : t.annual_salary) > 0) ? 'Add their pay.' : !(Number(t.weekly_hours) > 0) ? 'Add the hours a week.' : !t.start_date ? 'Add the start date.' : !t.work_days.length ? 'Pick at least one working day.'
    : ![t.holiday_days, t.probation_months, t.full_sick_days].every(num) ? 'Holiday, probation and sick days must be numbers.' : Number(t.holiday_days) < Math.min(28, 5.6 * t.work_days.length) - 0.001 ? `The law says at least ${Math.min(28, Math.ceil(5.6 * t.work_days.length * 10) / 10)} days of holiday for ${t.work_days.length} days a week.`
      : gaps(body, vars).length ? `The contract needs: ${gaps(body, vars).join(', ')}.` : offerBody && gaps(offerBody, vars).length ? `The offer letter needs: ${gaps(offerBody, vars).join(', ')}.` : '';
  const send = async () => {
    setBusy(true); setErr('');
    const terms = { ...t, name: t.name.trim(), job_title: t.job_title.trim() }; for (const k of ['weekly_hours', 'holiday_days', 'probation_months', 'full_sick_days']) terms[k] = Number(t[k]);
    terms.tax_year = yearOf(d, t.start_date);
    let id;
    try { id = must(await supabase.rpc('onboarding_start', { p: { user_id: who, ...(edit ? { case_id: edit.id, rev: edit.rev } : {}), terms, contractName: contracts.find(x => x.id === tpl)?.name || old.contractName, contractBody: body, contractText: merge(body, vars), offerText } })); }
    catch (e) { setErr(e.message); setBusy(false); return; }
    try { await emailStarter(id); onSaved(`The form is sent to ${t.name}.`); } catch (e) { onSaved(`The form is ready for ${t.name} under My pay, but: ${e.message}`, true); }
  };
  if (look) return <MoneyModal title={`Contract for ${t.name}`} sub="This is what they will read and sign." onClose={onClose}>
    {words ? <><textarea className={`${field} font-mono !text-[14px]`} rows={18} value={body} onChange={e => { setErr(''); setBody(e.target.value); }} aria-label="Contract words" /><p className="text-[14px] text-muted mt-2">This changes it for {t.name} only. To change it for everyone, use Contracts.</p></> : <div className="rounded-[12px] border p-4 max-h-[46vh] overflow-y-auto" style={{ borderColor: 'var(--bdr)' }}><Words text={merge(body, vars)} /></div>}
    {err && <div role="alert" className="mt-4 text-[14px]" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}
    <div className="mt-5 flex gap-2 flex-wrap"><Go disabled={busy} onClick={() => { const x = wrong(); if (x) setErr(x); else send(); }}>{busy ? 'Sending' : 'Send the form'}</Go><Plain onClick={() => setWords(!words)}>{words ? 'See it filled in' : 'Change the words'}</Plain><Plain onClick={() => { setErr(''); setLook(false); }}>Back</Plain></div></MoneyModal>;
  return <MoneyModal title={edit ? `Change the terms for ${t.name}` : 'New starter'} sub={edit?.meta?.signature ? 'They have signed. If the contract changes, they sign again.' : 'You fill in the job. They fill in the rest.'} onClose={onClose}>
    <div className="grid grid-cols-2 gap-x-3 gap-y-3.5">
      {!edit && <F label="Who is it?" wide hint="Not here? Add their login in Users first."><SearchSelect className={field} value={who} onChange={e => choose(e.target.value)}><option value="">Choose</option>{d.profiles.filter(p => !openFor.has(p.id)).map(p => <option key={p.id} value={p.id}>{p.display_name || p.email}</option>)}</SearchSelect></F>}
      <F label="Full name, for the contract" wide>{text('name')}</F><F label="Job title" wide>{text('job_title')}</F>
      <F label="Paid by"><SearchSelect className={field} value={t.pay_type} onChange={e => set('pay_type', e.target.value)}><option value="salary">Salary</option><option value="hourly">The hour</option></SearchSelect></F>
      {t.pay_type === 'hourly' ? <F label="Pay an hour, £">{text('hourly_rate', { inputMode: 'decimal' })}</F> : <F label="Salary a year, £">{text('annual_salary', { inputMode: 'decimal' })}</F>}
      <F label="Start date">{text('start_date', { type: 'date' })}</F><F label="Hours a week">{text('weekly_hours', { inputMode: 'decimal' })}</F>
      <label className="col-span-2 flex items-start gap-2.5 text-[15px] text-paper"><input type="checkbox" className="mt-1" checked={!!t.hours_vary} onChange={e => set('hours_vary', e.target.checked)} />Their hours change from week to week</label>
      <div className="col-span-2"><div className="text-[14px] font-medium text-paper mb-1.5">Days they work</div><div className="flex flex-wrap gap-1.5">{DAYS.map((x, i) => { const on = t.work_days.includes(i + 1); return <button key={x} type="button" aria-pressed={on} onClick={() => set('work_days', on ? t.work_days.filter(y => y !== i + 1) : [...t.work_days, i + 1].sort())} className="min-h-[42px] px-3.5 rounded-[10px] border text-[14px] font-semibold" style={on ? { background: 'rgb(var(--c-primary))', borderColor: 'transparent', color: 'rgb(var(--c-ink))' } : { borderColor: 'var(--bdr)', color: 'rgb(var(--c-muted))' }}>{x}</button>; })}</div></div>
      <F label="Where they work" wide>{text('place_of_work')}</F>
      <F label="Holiday days a year" hint="Bank holidays included.">{text('holiday_days', { inputMode: 'decimal' })}</F><F label="Probation, months" hint="0 means none.">{text('probation_months', { inputMode: 'numeric' })}</F>
      <F label="Notice" wide hint="This is the least the law allows."><textarea rows={3} className={field} value={t.notice} onChange={e => set('notice', e.target.value)} /></F>
      <F label="Sick days at full pay, a year" hint="0 means Statutory Sick Pay only.">{text('full_sick_days', { inputMode: 'numeric' })}</F>
      <F label="Contract"><SearchSelect className={field} value={tpl} onChange={e => { setTpl(e.target.value); setBody(contracts.find(x => x.id === e.target.value).body); }}>{contracts.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</SearchSelect></F>
      <F label="Offer letter first?" wide hint="They press Accept before the questions. Skip it if they already said yes."><SearchSelect className={field} value={offer} onChange={e => setOffer(e.target.value)}><option value="">No, skip it</option>{old.offerText && <option value="keep">Keep the one they have</option>}{offers.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</SearchSelect></F>
    </div>
    {err && <div role="alert" className="mt-4 text-[14px]" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}
    <div className="mt-5 flex gap-2"><Go onClick={() => { const x = wrong(); if (x) setErr(x); else setLook(true); }}>See the contract</Go><Plain onClick={onClose}>Cancel</Plain></div></MoneyModal>;
}

/** The list on the People tab, with any changes people have asked for. */
export function StarterList({ d, busy, onNew, onOpen, onDecide }) {
  const today = dayKey(new Date()), open = d.cases.filter(x => x.status !== 'complete'), name = (id) => d.people.find(p => p.user_id === id)?.legal_name || d.profiles.find(p => p.id === id)?.display_name || 'Someone';
  return <>
    {d.changes.length > 0 && <section><H count={d.changes.length}>Changes to check</H><Card>{d.changes.map(c => <Line key={c.id} icon={changesBank(c.what) ? AlertTriangle : Info} tone={changesBank(c.what) ? 'warn' : undefined} title={name(c.user_id)} sub={changeWords(c.what)}><Go disabled={busy} onClick={() => onDecide(c, true)}>Yes, change it</Go><Plain disabled={busy} onClick={() => onDecide(c, false)}>No</Plain></Line>)}</Card></section>}
    <section><H count={open.length}>New starters</H><Card>
      {open.map(o => { const r = read(o, d, today); return <Line key={o.id} icon={o.status === 'submitted' ? CheckCircle2 : Info} tone={o.status === 'submitted' ? 'ok' : undefined} title={o.meta.terms?.name || name(o.user_id)}
        sub={o.status === 'submitted' ? 'Finished. Check the answers and approve.' : r.left.length === r.total ? `${o.sent_at ? `Sent ${at(o.sent_at)}. ` : 'Not emailed yet. '}Not started.` : `${r.total - r.left.length} of ${r.total} done.`}><Plain onClick={() => onOpen(o.id)}>{o.status === 'submitted' ? 'Check' : 'Open'}</Plain></Line>; })}
      <Line icon={UserPlus} title="Someone new" sub="You fill in the job. They answer the questions, add their ID and sign."><Go onClick={onNew}>New starter</Go></Line></Card></section>
  </>;
}

/** One new starter, to check and approve. */
export function CasePage({ o, d, busy, err, clearErr, go: run, onBack, onEdit, onDone }) {
  // What went wrong is said next to the button that was pressed.
  const [spot, setSpot] = useState('top'), go = (fn, text, at = 'top') => { setSpot(at); return run(fn, text); }, Err = (at) => err && spot === at && <div role="alert" className="rounded-[12px] px-4 py-3 text-[15px] flex gap-3" style={{ background: 'rgb(var(--c-coral) / .14)', color: 'rgb(var(--c-coral-deep))' }}><span className="flex-1">{err}</span><button onClick={clearErr} className="font-semibold underline">Close</button></div>;
  const today = dayKey(new Date()), paid = o.status !== 'complete' && paidNow(d, o.user_id, today), r = read(o, d, today), { a, t } = r, [back, setBack] = useState(null), [rtw, setRtw] = useState({ method: yes(a.british) || !o.answers.share_code ? 'photo' : 'share_code', checkedOn: '', expires: '', ...(o.meta.rtw || {}) }), [edit, setEdit] = useState(false);
  const who = t.name || r.name, by = (id) => d.profiles.find(p => p.id === id)?.display_name || 'someone', finished = o.status === 'submitted', done = o.status === 'complete';
  const see = (doc) => go(async () => { const w = window.open('', '_blank'); const { data, error } = await supabase.storage.from('wf-documents').createSignedUrl(doc.file_url, 300); if (error) { w?.close(); throw new Error('That file could not be opened.'); } if (w) { w.opener = null; w.location = data.signedUrl; } else window.location.href = data.signedUrl; });
  const facts = (rows) => <Card>{rows.filter(x => x[1]).map(([l, v]) => <div key={l} className="px-4 lg:px-5 py-3 border-b last:border-0 sm:flex gap-4" style={{ borderColor: 'var(--bdr)' }}><div className="text-[14px] text-muted sm:w-[230px] shrink-0">{l}</div><div className="text-[15px] text-paper whitespace-pre-line break-words min-w-0">{v}</div></div>)}</Card>;
  const yn = (v) => (v == null ? '' : yes(v) ? 'Yes' : 'No'), loans = (a.loans || []).map(l => [LOAN_FROM.find(x => x[0] === l.from)?.[1], (LOAN_WHEN[l.from] || []).find(x => x[0] === l.when)?.[1]].filter(Boolean).join(', ')).join('\n');
  const ids = o.docs.filter(x => x.type !== 'p45'), p45s = o.docs.filter(x => x.type === 'p45'), share = rtw.method === 'share_code';
  const doc = (x) => <Line key={x.id} icon={FileText} title={DOC_NAMES[x.type] || 'File'} sub={x.name}><Plain disabled={busy} onClick={() => see(x)}>Open</Plain></Line>;
  const saveRtw = () => go(async () => { if (!rtw.checkedOn) throw new Error('Add the day you checked it.'); must(await supabase.rpc('onboarding_rtw', { p_id: o.id, p: { method: rtw.method, checkedOn: rtw.checkedOn, expires: rtw.expires || '' }, p_rev: o.rev })); setEdit(false); }, 'The right to work check is recorded.', 'rtw');
  const remove = () => confirm(`Remove this form? ${who}'s answers and ID are deleted for good.`) && go(async () => { const paths = o.docs.map(x => x.file_url); if (paths.length) { const { error } = await supabase.storage.from('wf-documents').remove(paths); if (error) throw new Error('Their ID could not be deleted, so nothing was removed. Try again.'); } must(await supabase.rpc('onboarding_cancel', { p_id: o.id })); onBack(); }, 'The form is removed.', 'end');
  return <>
    <div><button onClick={onBack} className="text-[15px] font-semibold text-paper flex items-center gap-1.5 min-h-[42px]"><ArrowLeft size={18} /> People</button>
      <div className="flex items-end justify-between gap-4 flex-wrap mt-1"><div><h2 className="text-[24px] font-bold text-paper">{who}</h2><div className="text-[15px] text-muted">{t.job_title}, {rateWords(t)}, {t.start_date <= today ? 'started' : 'starting'} {at(t.start_date)}</div></div>
        {!done && <div className="flex gap-2 flex-wrap"><Plain disabled={busy} onClick={() => onEdit(o)}>Change the terms</Plain>{!finished && <Plain disabled={busy} onClick={() => go(() => emailStarter(o.id), 'The email is sent.')}>{o.sent_at ? 'Email them again' : 'Email them'}</Plain>}</div>}</div></div>
    {Err('top')}
    {!done && <section><H count={r.stop.length + r.look.length}>Check first</H><Card>{r.stop.length + r.look.length === 0 && <Line icon={CheckCircle2} tone="ok" title="Nothing to fix" sub="Every answer is in, and the right to work check is recorded." />}{r.stop.map(x => <Line key={x} icon={AlertTriangle} tone="warn" title={x} />)}{r.look.map(x => <Line key={x} icon={Info} title={x} />)}</Card></section>}
    <section><H>What the system worked out</H><Card>
      {paid ? <Line icon={CheckCircle2} tone="ok" title={`Tax code stays ${paid.tax_code}`} sub="They are on the payroll already, so their tax code, student loan and National Insurance letter stay as they are." /> : <>
      <Line icon={r.tax ? CheckCircle2 : Info} tone={r.tax ? 'ok' : undefined} title={r.tax ? `Tax code ${r.tax.tax_code}${r.tax.starter === 'p45' ? '' : `, statement ${r.tax.starter_code}`}` : 'Tax code'} sub={r.tax?.why || 'Waiting for their answers.'} />
      <Line icon={a.has_loan == null ? Info : CheckCircle2} tone={a.has_loan == null ? undefined : 'ok'} title={r.loan.student_loan || r.loan.postgrad_loan ? [r.loan.student_loan && `Student loan, plan ${r.loan.student_loan}`, r.loan.postgrad_loan && 'Postgraduate loan'].filter(Boolean).join(' and ') : 'Student loan: nothing to take'} sub={a.has_loan == null ? 'Waiting for their answers.' : r.loan.why} />
      {a.dob && <Line icon={CheckCircle2} tone="ok" title={`National Insurance letter ${r.letter}`} sub={{ A: 'The usual one.', M: 'They are under 21, so ServOS pays no National Insurance on most of their pay.', C: 'They have reached State Pension age, so they pay none. Ask to see proof of their age.' }[r.letter]} />}</>}
      <Line icon={Info} title="Pension" sub={r.pension} /></Card></section>
    <section><H>Right to work</H><Card>{ids.map(doc)}
      {a.share_code && <Line icon={Info} title={`Share code ${a.share_code}`} sub={`Date of birth ${at(a.dob)}. Check it on GOV.UK, save the page it gives you as a PDF, and add it here.`}><Plain onClick={() => window.open('https://www.gov.uk/view-right-to-work', '_blank', 'noopener')}>Open GOV.UK</Plain></Line>}
      {ids.length === 0 && !a.share_code && <Line icon={Info} title="No ID yet" sub="They add it as part of the form." />}
      {o.meta.rtw && !edit ? <Line icon={CheckCircle2} tone="ok" title={`Checked on ${at(o.meta.rtw.checkedOn)} by ${by(o.meta.rtw.checkedBy)}`} sub={`${{ photo: 'From the photo only.', original: 'They held the original.', share_code: 'Checked on GOV.UK.', service: 'Checked by an online ID service.' }[o.meta.rtw.method]}${o.meta.rtw.expires ? ` It runs out on ${at(o.meta.rtw.expires)}, so check again before then.` : ''} Keep the copy until 2 years after they leave.`}>{!done && <Plain onClick={() => setEdit(true)}>Change</Plain>}</Line>
        : !done && <div className="p-4 lg:p-5 space-y-4"><div><div className="text-[16px] font-semibold text-paper">Record your check</div><p className="text-[14px] text-muted mt-1">{share ? 'Use the GOV.UK page, and make sure the photo is the person you are hiring.' : 'Open the ID and make sure the name, date of birth and photo match the person.'}</p></div>
          <div className="grid grid-cols-2 gap-3"><F label="How was it checked?" wide><SearchSelect className={field} value={rtw.method} onChange={e => setRtw({ ...rtw, method: e.target.value })}><option value="photo">We looked at the photo of their ID</option><option value="original">We held the original document</option><option value="share_code">Share code, on GOV.UK</option><option value="service">An online ID service registered for right to work</option></SearchSelect></F>
            <F label="Date it was checked"><input type="date" max={today} className={field} value={rtw.checkedOn || ''} onChange={e => setRtw({ ...rtw, checkedOn: e.target.value })} /></F><F label="Runs out on" hint="Empty for British and Irish."><input type="date" className={field} value={rtw.expires || ''} onChange={e => setRtw({ ...rtw, expires: e.target.value })} /></F></div>
          {['share_code', 'service'].includes(rtw.method) && <FileButton disabled={busy} label={share ? 'Add the GOV.UK page' : 'Add their report'} onFile={(f) => go(() => addFile(o.user_id, f, 'visaCheck', async (p, n) => must(await supabase.rpc('onboarding_doc_add', { p_id: o.id, p_type: 'visaCheck', p_path: p, p_name: n }))), 'The file is added.', 'rtw')} />}
          {Err('rtw')}<Go disabled={busy} onClick={saveRtw}>Save the check</Go></div>}</Card></section>
    <section><H>Contract</H><Card><Line icon={o.meta.signature ? CheckCircle2 : Info} tone={o.meta.signature ? 'ok' : undefined} title={o.meta.signature ? `Signed by ${o.meta.signature.name} on ${at(o.meta.signature.signedAt)}` : 'Not signed yet'} sub={o.meta.contractName}><Plain onClick={() => downloadContract({ text: o.meta.contractText, signature: o.meta.signature })}>Download</Plain></Line></Card></section>
    <section><H>Their answers</H>{facts([['Legal name', r.name], ['Date of birth', at(a.dob)], ['Sex', { F: 'Female', M: 'Male' }[a.gender]], ['Address', [a.address, a.postcode].filter(Boolean).join('\n')], ['Mobile', a.mobile], ['National Insurance number', yes(a.no_ni) ? 'None yet' : a.ni_number], ['In an emergency', [a.ec_name, a.ec_relationship, a.ec_phone].filter(Boolean).join(', ')],
      ['P45', yes(a.has_p45) ? `Left ${at(a.p45_left)}${a.p45_code ? `, tax code ${a.p45_code}${yes(a.p45_month1) ? ', month 1' : ''}` : ''}${a.p45_pay ? `, pay £${a.p45_pay}, tax £${a.p45_tax}` : ''}` : yn(a.has_p45)], ['Another job', yn(a.other_job)], ['Gets a pension', yn(a.has_pension)], ['Another job or a benefit since April', yn(a.since_april)],
      ['Student loan', yes(a.has_loan) ? (yes(a.loan_stop) ? 'Yes, nothing to take yet' : loans) : yn(a.has_loan)], ['Paid into', a.sort_code && `${a.bank_account_name}\n${a.sort_code}, ${a.account_number}`], ['British or Irish', yn(a.british)], ['Hours', `${t.weekly_hours} a week, ${dayWords(t.work_days)}`], ['Holiday', `${t.holiday_days} days a year`]])}{p45s.length > 0 && <div className="mt-3"><Card>{p45s.map(doc)}</Card></div>}</section>
    {Err('end')}{!done && <div className="flex gap-2 flex-wrap items-center"><Go disabled={busy || !finished || r.stop.length > 0} onClick={() => go(async () => { must(await supabase.rpc('onboarding_approve', { p_id: o.id, p_tax: paid ? {} : taxDetails(o, today), p_rev: o.rev })); onDone(); }, `${who} is on the payroll.`, 'end')}>Approve and add to payroll</Go>{finished && <Plain disabled={busy} onClick={() => setBack('')}>Ask them to change something</Plain>}<Plain disabled={busy} onClick={remove}>Remove</Plain></div>}
    {back != null && <MoneyModal title="What needs changing?" sub={`${who} sees this at the top of the form, and gets an email.`} onClose={() => setBack(null)}><textarea rows={4} className={field} value={back} onChange={e => setBack(e.target.value)} aria-label="What needs changing" />{Err('back') && <div className="mt-4">{Err('back')}</div>}<div className="mt-5 flex gap-2"><Go disabled={busy || !back.trim()} onClick={async () => { if (await go(async () => { must(await supabase.rpc('onboarding_back', { p_id: o.id, p_note: back })); await emailStarter(o.id); }, 'Sent back to them.', 'back')) setBack(null); }}>Send it back</Go><Plain onClick={() => setBack(null)}>Cancel</Plain></div></MoneyModal>}
  </>;
}
