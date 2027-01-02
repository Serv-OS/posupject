import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, FileText, Plus, Trash2, Upload, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { dayKey } from '../../lib/taskGrouping.js';
import { stepsFor, firstOpen, say, tidy, yes, ctxFor, STEPS, p45Counts, LOAN_FROM, LOAN_WHEN } from '../../lib/starter.js';
import { dayWords, rateWords, isHeading, downloadContract } from '../../lib/contracts.js';
import { Go, Plain } from '../money/shared.jsx';

const box = 'w-full px-4 py-3.5 border border-[rgb(var(--c-text)/.22)] rounded-[12px] text-[17px] text-paper bg-transparent focus:outline-none focus:border-ember';
const at = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const rpc = async (name, args) => { const { data, error } = await supabase.rpc(name, args); if (error) throw new Error(error.message); return data; };

/** A contract or offer, set out to read. */
export const Words = ({ text }) => <div className="text-[16px] leading-relaxed text-paper">{String(text || '').split('\n').map((l, i) => (!l.trim() ? <div key={i} className="h-2.5" /> : isHeading(l) ? <div key={i} className="font-bold mt-3 mb-0.5">{l}</div> : <div key={i}>{l}</div>))}</div>;

/** Puts one file in the person's private folder, then tells the database. */
export async function addFile(userId, file, type, save) {
  if (!['image/jpeg', 'image/png', 'application/pdf'].includes(file.type)) throw new Error('Add a photo (JPG or PNG) or a PDF.');
  if (file.size > 10 * 1024 * 1024) throw new Error('That file is over 10 MB. Take the photo again at a smaller size.');
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' }[file.type], path = `${userId}/${type}-${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('wf-documents').upload(path, file, { contentType: file.type });
  if (error) throw new Error('The file did not upload. Check your signal and try again.');
  try { await save(path, file.name); } catch (e) { await supabase.storage.from('wf-documents').remove([path]); throw e; }
}
export function FileButton({ label, disabled, onFile }) {
  const ref = useRef(null);
  return <><input ref={ref} type="file" accept="image/jpeg,image/png,application/pdf" className="hidden" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
    <button type="button" disabled={disabled} onClick={() => ref.current?.click()} className="w-full min-h-[56px] px-4 rounded-[12px] border border-dashed text-[16px] font-semibold text-paper flex items-center justify-center gap-2 disabled:opacity-50" style={{ borderColor: 'rgb(var(--c-text) / .35)' }}><Upload size={18} /> {label}</button></>;
}

/* The new starter form: one question on the screen at a time, made for a
 * phone. Every answer is saved as they go. */
export default function StarterForm({ profile, start, onClose }) {
  const [o, setO] = useState(start), [a, setA] = useState(start.answers || {}), today = dayKey(new Date());
  const ctx = (x) => ctxFor(x, today);
  const [id, setId] = useState(() => stepsFor(start.answers || {}, ctx(start))[firstOpen(start.answers || {}, ctx(start))].id);
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [name, setName] = useState(''), [fix, setFix] = useState(false), top = useRef(null);
  const c = ctx(o), steps = stepsFor(a, c), i = Math.max(0, steps.findIndex(s => s.id === id)), s = steps[i], done = o.status !== 'inProgress';
  // Any change after "these are right" needs them to say it again.
  const set = (k, v) => { setErr(''); setA(x => ({ ...x, ...(k !== 'declared' && x.declared ? { declared: false } : {}), [k]: v })); };
  useEffect(() => { top.current?.scrollTo?.(0, 0); }, [id, done]);
  useEffect(() => { const was = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = was; }; }, []);

  const run = async (fn) => { setBusy(true); setErr(''); try { await fn(); return true; } catch (e) { setErr(e.message || 'That did not work. Try again.'); return false; } finally { setBusy(false); } };
  const reload = async () => { const x = await rpc('my_onboarding'); if (!x) { onClose(); return o; } setO(x); return x; };
  // Sends every answer that differs from what is saved, not only this screen's,
  // so the check page can never show something that was not kept. An answer that
  // is not finished waits until it is.
  const save = async () => {
    const t = tidy(a), p = {};
    for (const x of STEPS) if (x.keys && (x.id === 'check' || x.id === s.id || !x.check(t, c) || (x.when && !x.when(t, c)))) for (const k of x.keys) if (t[k] !== undefined && JSON.stringify(t[k]) !== JSON.stringify(o.answers?.[k])) p[k] = t[k];
    if (Object.keys(p).length) { await rpc('my_onboarding_save', { p }); setO(x => ({ ...x, answers: { ...x.answers, ...p } })); }
    setA(t); return t;
  };
  const keep = async () => { if (!s.check(tidy(a), c) || s.id === 'check') await save(); };
  const next = () => run(async () => {
    const wrong = s.check(tidy(a), c); if (wrong) throw new Error(wrong);
    const t = await save(), list = stepsFor(t, c);
    if (s.id === 'contract') { await rpc('my_onboarding_submit'); await reload(); return; }
    // After a change from the check page, go back there once nothing else is open.
    const open = list.findIndex(x => x.check(t, c)), here = list.findIndex(x => x.id === s.id);
    setId(fix ? list[Math.min(open < 0 ? list.length - 1 : open, list.findIndex(x => x.id === 'check'))].id : list[Math.min(here + 1, list.length - 1)].id);
    if (fix && (open < 0 || open >= list.findIndex(x => x.id === 'check'))) setFix(false);
  });
  const back = () => run(async () => { await keep(); setId(steps[Math.max(0, i - 1)].id); });
  const [lost, setLost] = useState(false), leave = async () => { if (done || lost || await run(keep)) onClose(); else { setLost(true); setErr('Your last answer is not saved. Check your signal and press Next, or close again to leave it.'); } };
  const upload = (type) => (file) => run(async () => { await addFile(profile.id, file, type, (p, n) => rpc('my_onboarding_doc', { p_type: type, p_path: p, p_name: n })); await reload(); });
  const drop = (d) => run(async () => { try { await rpc('my_onboarding_doc_remove', { p_doc: d.id }); await supabase.storage.from('wf-documents').remove([d.file_url]); } finally { await reload(); } });

  const input = (k, label, x = {}) => <label className="block"><span className="block text-[15px] font-medium text-paper mb-1.5">{label}</span>{x.rows ? <textarea className={box} rows={x.rows} value={a[k] ?? ''} onChange={e => set(k, e.target.value)} /> : <input className={box} value={a[k] ?? ''} onChange={e => set(k, e.target.value)} {...x} />}</label>;
  const choice = (val, opts, pick) => <div className="space-y-2.5">{opts.map(([v, l]) => { const on = val === v; return <button key={String(v)} type="button" aria-pressed={on} onClick={() => pick(v)} className="w-full min-h-[56px] px-4 py-3 rounded-[12px] border text-left text-[17px] font-medium text-paper flex items-center gap-3" style={on ? { borderColor: 'rgb(var(--c-primary-deep))', background: 'rgb(var(--c-primary) / .14)' } : { borderColor: 'rgb(var(--c-text) / .22)' }}>
    <span className="w-6 h-6 rounded-full border flex items-center justify-center shrink-0" style={{ borderColor: on ? 'rgb(var(--c-primary-deep))' : 'rgb(var(--c-text) / .35)' }}>{on && <Check size={15} />}</span>{l}</button>; })}</div>;
  const yesNo = (k) => choice(a[k] == null ? null : yes(a[k]), [[true, 'Yes'], [false, 'No']], v => set(k, v));
  const files = (type, label) => <div className="space-y-2.5">{c.docs.filter(d => d.type === type).map(d => <div key={d.id} className="min-h-[56px] px-4 rounded-[12px] border flex items-center gap-3 text-[16px] text-paper" style={{ borderColor: 'rgb(var(--c-text) / .15)' }}><FileText size={18} className="shrink-0" /><span className="flex-1 min-w-0 truncate">{d.name}</span>{d.status === 'pending' && <button type="button" aria-label={`Remove ${d.name}`} disabled={busy} onClick={() => drop(d)} className="p-3 -mr-3 text-muted hover:text-paper"><Trash2 size={18} /></button>}</div>)}
    <FileButton disabled={busy} label={busy ? 'Adding' : label} onFile={upload(type)} /></div>;
  const t = o.terms || {};
  const facts = (rows) => <dl className="rounded-[14px] border divide-y" style={{ borderColor: 'rgb(var(--c-text) / .15)' }}>{rows.filter(r => r[1]).map(([l, v, to]) => <div key={l} className="px-4 py-3 flex gap-3 items-start" style={{ borderColor: 'rgb(var(--c-text) / .15)' }}><div className="flex-1 min-w-0"><dt className="text-[14px] text-muted">{l}</dt><dd className="text-[16px] text-paper whitespace-pre-line break-words">{v}</dd></div>{to && <button type="button" onClick={() => { setFix(true); setId(to); }} className="text-[15px] font-semibold underline text-paper py-1">Change</button>}</div>)}</dl>;
  const yn = (v) => (v == null ? '' : yes(v) ? 'Yes' : 'No'), loanWords = (a.loans || []).map(l => `${LOAN_FROM.find(x => x[0] === l.from)?.[1] || ''}${l.when ? `, ${(LOAN_WHEN[l.from] || []).find(x => x[0] === l.when)?.[1]?.toLowerCase() || ''}` : ''}`).join('\n');

  const body = {
    offer: () => <><div className="rounded-[14px] border p-5" style={{ borderColor: 'rgb(var(--c-text) / .15)' }}><Words text={o.offerText} /></div>{o.offerAccepted ? <p className="text-[16px] text-paper flex items-center gap-2"><Check size={18} /> You accepted this on {at(o.offerAccepted.acceptedAt)}.</p> : <Go disabled={busy} onClick={() => run(async () => { try { await rpc('my_onboarding_accept', { p_seen: o.offerText }); } finally { await reload(); } })}>Accept the offer</Go>}</>,
    job: () => <>{facts([['Job title', t.job_title], ['Pay', `${rateWords(t)}, before tax`], ['Hours', `${t.weekly_hours} a week, ${dayWords(t.work_days)}`], ['Start date', at(t.start_date)], ['Where you work', t.place_of_work]])}{choice(a.terms_ok == null ? null : yes(a.terms_ok), [[true, 'Yes, that is right'], [false, 'No, something is wrong']], v => set('terms_ok', v))}{a.terms_ok === false && input('terms_note', 'What is wrong?', { rows: 3 })}</>,
    name: () => <>{input('first_names', 'First names', { autoComplete: 'given-name' })}{input('last_name', 'Last name', { autoComplete: 'family-name' })}</>,
    dob: () => input('dob', 'Date of birth', { type: 'date', max: today }),
    gender: () => choice(a.gender, [['F', 'Female'], ['M', 'Male']], v => set('gender', v)),
    address: () => <>{input('address', 'House, street and town', { rows: 3 })}{input('postcode', 'Postcode', { autoComplete: 'postal-code', autoCapitalize: 'characters' })}</>,
    mobile: () => input('mobile', 'Mobile number', { type: 'tel', autoComplete: 'tel' }),
    ni: () => <>{!yes(a.no_ni) && input('ni_number', 'National Insurance number', { autoCapitalize: 'characters', autoComplete: 'off', placeholder: 'AB 12 34 56 C' })}<label className="flex items-center gap-3 min-h-[48px] text-[16px] text-paper"><input type="checkbox" className="w-5 h-5" checked={yes(a.no_ni)} onChange={e => set('no_ni', e.target.checked)} /> I do not have one yet</label></>,
    emergency: () => <>{input('ec_name', 'Their name')}{input('ec_phone', 'Their phone number', { type: 'tel' })}{input('ec_relationship', 'Who they are to you', { placeholder: 'Partner, parent, friend' })}</>,
    p45: () => yesNo('has_p45'),
    p45_left: () => input('p45_left', 'Leaving date', { type: 'date', max: today }),
    p45_rest: () => <>{files('p45', 'Add a photo of your P45')}{input('p45_code', 'Tax code at leaving date', { autoCapitalize: 'characters', placeholder: '1257L' })}<label className="flex items-center gap-3 min-h-[48px] text-[16px] text-paper"><input type="checkbox" className="w-5 h-5" checked={yes(a.p45_month1)} onChange={e => set('p45_month1', e.target.checked)} /> The "Week 1/Month 1" box has an X in it</label>
      {!yes(a.p45_month1) && a.p45_left >= `${c.year}-04-06` && <>{input('p45_pay', 'Total pay to date, £', { inputMode: 'decimal' })}{input('p45_tax', 'Total tax to date, £', { inputMode: 'decimal' })}</>}</>,
    other_job: () => yesNo('other_job'), has_pension: () => yesNo('has_pension'), since_april: () => yesNo('since_april'), loan: () => yesNo('has_loan'), loan_stop: () => yesNo('loan_stop'), british: () => yesNo('british'),
    loans: () => { const list = a.loans?.length ? a.loans : [{}], put = (n, l) => set('loans', list.map((x, j) => (j === n ? l : x)));
      return <>{list.map((l, n) => <div key={n} className="space-y-4">{n > 0 && <div className="flex items-center justify-between pt-3"><span className="text-[17px] font-bold text-paper">Another loan</span><button type="button" onClick={() => set('loans', list.filter((_, j) => j !== n))} className="text-[15px] font-semibold underline text-paper p-2">Remove</button></div>}
        {choice(l.from, LOAN_FROM, v => put(n, { from: v }))}{LOAN_WHEN[l.from] && <div><div className="text-[17px] font-bold text-paper mb-2.5">When did the course start?</div>{choice(l.when, LOAN_WHEN[l.from], v => put(n, { ...l, when: v }))}</div>}</div>)}
        {list.length < 4 && <Plain onClick={() => set('loans', [...list, {}])}><span className="inline-flex items-center gap-1.5"><Plus size={16} /> I have another loan</span></Plain>}</>; },
    bank: () => <>{input('bank_account_name', 'Name on the account', { autoComplete: 'off' })}{input('sort_code', 'Sort code', { inputMode: 'numeric', autoComplete: 'off', placeholder: '00 00 00' })}{input('account_number', 'Account number', { inputMode: 'numeric', autoComplete: 'off', placeholder: '8 numbers' })}</>,
    id_doc: () => <>{choice(a.id_kind, [['passport', 'A British or Irish passport. It can be out of date'], ['certificate', 'A UK birth or adoption certificate, and a letter with my National Insurance number']], v => set('id_kind', v))}
      {a.id_kind && files('RTW', a.id_kind === 'passport' ? 'Add the photo page' : 'Add a photo of each one')}<p className="text-[15px] text-muted">Make sure the whole page shows and every word can be read.</p></>,
    share: () => <>{input('share_code', 'Share code', { autoCapitalize: 'characters', autoComplete: 'off', placeholder: 'W12 345 678' })}<p className="text-[15px] text-muted">Do not have one? <a className="underline text-paper" href="https://www.gov.uk/prove-right-to-work" target="_blank" rel="noreferrer">Get it on GOV.UK</a>. We check it with your date of birth.</p></>,
    check: () => <>{facts([['Name', [a.first_names, a.last_name].filter(Boolean).join(' '), 'name'], ['Date of birth', at(a.dob), 'dob'], ['Sex', { F: 'Female', M: 'Male' }[a.gender], 'gender'], ['Address', `${a.address || ''}\n${a.postcode || ''}`, 'address'], ['Mobile', a.mobile, 'mobile'], ['National Insurance number', yes(a.no_ni) ? 'I do not have one yet' : a.ni_number, 'ni'],
      ['In an emergency', [a.ec_name, a.ec_relationship, a.ec_phone].filter(Boolean).join(', '), 'emergency'], ['P45', yes(a.has_p45) ? (p45Counts(a, c.year) ? `Left ${at(a.p45_left)}, tax code ${a.p45_code || ''}` : `Left ${at(a.p45_left)}`) : 'No', 'p45'], ...(p45Counts(a, c.year) ? [] : [['Another job', yn(a.other_job), 'other_job'], ['A pension', yn(a.has_pension), 'has_pension'], ['A job that ended or a benefit, since April', yn(a.since_april), 'since_april']]),
      ['Student loan', !yes(a.has_loan) ? 'No' : yes(a.loan_stop) ? 'Yes, nothing to take yet' : loanWords, 'loan'], ['Paid into', `${a.bank_account_name || ''}\n${a.sort_code || ''}, ${a.account_number || ''}`, 'bank'], ['Right to work', yes(a.british) ? 'British or Irish, ID added' : `Share code ${a.share_code || ''}`, 'british']])}
      <label className="flex items-start gap-3 text-[17px] text-paper"><input type="checkbox" className="w-5 h-5 mt-1" checked={yes(a.declared)} onChange={e => set('declared', e.target.checked)} /> The information I have given is correct</label></>,
    contract: () => <><div className="rounded-[14px] border p-5" style={{ borderColor: 'rgb(var(--c-text) / .15)' }}><Words text={o.contractText} /></div>
      {o.signature ? <p className="text-[16px] text-paper flex items-center gap-2"><Check size={18} /> Signed by {o.signature.name} on {at(o.signature.signedAt)}.</p> : <><label className="block"><span className="block text-[15px] font-medium text-paper mb-1.5">Type your full name to sign</span><input className={box} value={name} onChange={e => { setErr(''); setName(e.target.value); }} autoComplete="off" /></label>
        <Go disabled={busy} onClick={() => run(async () => { try { await rpc('my_onboarding_sign', { p_name: name, p_seen: o.contractText }); } finally { await reload(); } })}>Sign the contract</Go></>}
      <Plain onClick={() => downloadContract({ text: o.contractText, signature: o.signature })}>Download a copy</Plain></>,
  };

  const shell = (head, inside, foot) => createPortal(<div className="!m-0 fixed inset-0 z-[60] flex flex-col" style={{ background: 'var(--surface-solid)' }} role="dialog" aria-modal="true" aria-label="New starter form">
    <div className="shrink-0 border-b" style={{ borderColor: 'rgb(var(--c-text) / .15)', paddingTop: 'env(safe-area-inset-top)' }}>{head}</div>
    <div ref={top} className="flex-1 min-h-0 overflow-y-auto"><div className="max-w-[640px] mx-auto px-5 py-7 space-y-6">{inside}</div></div>
    {foot && <div className="shrink-0 border-t" style={{ borderColor: 'rgb(var(--c-text) / .15)', paddingBottom: 'env(safe-area-inset-bottom)' }}><div className="max-w-[640px] mx-auto px-5 py-3.5">{foot}</div></div>}</div>, document.body);
  const close = <button onClick={leave} disabled={busy} aria-label="Close" className="p-3 -mr-3 text-muted hover:text-paper"><X size={22} /></button>;

  if (done) return shell(<div className="max-w-[640px] mx-auto px-5 py-2 flex items-center justify-end">{close}</div>, <><h1 className="text-[28px] font-bold text-paper leading-tight">All done, thank you</h1><p className="text-[17px] text-paper">We will check your answers. If anything needs changing we will tell you here.</p>
    <div className="flex gap-2 flex-wrap"><Go onClick={onClose}>Close</Go><Plain onClick={() => downloadContract({ text: o.contractText, signature: o.signature })}>Download your contract</Plain></div></>);

  const bullets = say(s.bullets, a, c);
  return shell(<div className="max-w-[640px] mx-auto px-5 pt-2 pb-3"><div className="flex items-center justify-between"><div className="flex items-center gap-1">{i > 0 && <button onClick={back} disabled={busy} aria-label="Back" className="p-3 -ml-3 text-paper"><ArrowLeft size={22} /></button>}<span className="text-[15px] font-semibold text-paper">{s.part}</span></div><div className="flex items-center gap-2"><span className="text-[14px] text-muted tabular-nums">{i + 1} of {steps.length}</span>{close}</div></div>
    <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--ink-soft)' }}><div className="h-full rounded-full transition-all" style={{ width: `${((i + 1) / steps.length) * 100}%`, background: 'rgb(var(--c-primary))' }} /></div></div>,
  <>{o.note && <div className="rounded-[12px] px-4 py-3 text-[16px] text-paper" style={{ background: 'rgb(var(--c-amber) / .16)' }}><b>Before you finish:</b> {o.note}</div>}
    <div><h1 className="text-[26px] font-bold text-paper leading-tight">{say(s.title, a, c)}</h1>{s.hint && <p className="text-[16px] text-muted mt-2">{s.hint}</p>}{bullets && <ul className="mt-4 space-y-2 list-disc pl-5 text-[17px] text-paper">{bullets.map(b => <li key={b}>{b}</li>)}</ul>}</div>
    {body[s.id]()}
    {err && <div role="alert" className="text-[16px] font-medium" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}</>,
  <button onClick={next} disabled={busy || (s.id === 'contract' && !o.signature) || (s.id === 'offer' && !o.offerAccepted)} className="w-full min-h-[54px] rounded-[12px] text-[17px] font-semibold disabled:opacity-50" style={{ background: 'rgb(var(--c-primary))', color: 'rgb(var(--c-ink))' }}>{busy ? 'Saving' : s.id === 'contract' ? 'Finish' : 'Next'}</button>);
}
