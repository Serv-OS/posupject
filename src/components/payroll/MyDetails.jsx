import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { dayKey } from '../../lib/taskGrouping.js';
import { stepsFor, ctxFor, cleanPostcode, digits } from '../../lib/starter.js';
import { downloadContract } from '../../lib/contracts.js';
import { MoneyModal, Go, Plain } from '../money/shared.jsx';
import { F, field } from './PersonSheet.jsx';
import StarterForm from './StarterForm.jsx';

/* On My pay: the new starter form while it is open, then the person's own
 * details, their contract, and a way to ask for a change. */
export default function MyDetails({ profile }) {
  const [o, setO] = useState(null), [me, setMe] = useState(null), [form, setForm] = useState(false), [ask, setAsk] = useState(false), [note, setNote] = useState(''), [bad, setBad] = useState(false);
  const load = useCallback(async () => { const [x, y] = await Promise.all([supabase.rpc('my_onboarding'), supabase.rpc('my_details')]); setBad(!!(x.error || y.error)); if (!x.error) setO(x.data || null); if (!y.error) setMe(y.data || null); }, []);
  useEffect(() => { load(); }, [load]);
  const again = bad && <div role="alert" className="glass-card rounded-2xl px-5 py-4 flex items-center gap-3 text-[15px] text-paper"><span className="flex-1">Your details could not be loaded. Check your signal.</span><button onClick={load} className="min-h-[42px] px-3 rounded-[10px] border border-bdr text-[14px] font-semibold text-paper hover:bg-card">Try again</button></div>;
  if (!o && !me) return again || null;
  const today = dayKey(new Date()), open = o?.status === 'inProgress', a = o?.answers || {};
  const c = o && ctxFor(o, today), list = o ? stepsFor(a, c) : [], left = list.filter(s => s.check(a, c)).length;
  const btn = 'min-h-[42px] px-3 rounded-[10px] border border-bdr text-[14px] font-semibold text-paper hover:bg-card';
  const row = (l, v) => v && <div className="px-5 py-3 border-b border-bdr last:border-0"><div className="text-[13px] text-muted">{l}</div><div className="text-[15px] text-paper whitespace-pre-line">{v}</div></div>;
  return <>
    {again}
    {open && <button onClick={() => setForm(true)} className="w-full text-left rounded-2xl px-5 py-4 flex items-center gap-3" style={{ background: 'rgb(var(--c-primary))', color: 'rgb(var(--c-ink))' }}><span className="flex-1"><span className="block text-[17px] font-bold">{o.note ? 'Your new starter form needs a change' : left === list.length ? 'Fill in your new starter form' : 'Finish your new starter form'}</span><span className="block text-[15px]">{o.note || (left ? `${left === 1 ? 'One question' : `About ${left} questions`} left. Your answers are saved as you go.` : 'Everything is answered. Open it and press Finish.')}</span></span><ChevronRight size={20} /></button>}
    {!open && (o || me) && <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b border-bdr flex items-center gap-3 flex-wrap"><div className="flex-1 min-w-[180px]"><div className="text-base font-bold text-paper">My details</div><div className="text-[13px] text-muted">{me?.waiting ? 'You asked for a change. It is waiting for a yes.' : o?.status === 'submitted' ? 'Your new starter form is being checked.' : note || 'Only you and the people who run payroll can see these. The team can see your mobile.'}</div></div>
        <div className="flex gap-2 flex-wrap">{o?.signature && <button className={btn} onClick={() => downloadContract({ text: o.contractText, signature: o.signature })}>My contract</button>}{me && <button className={btn} onClick={() => setAsk(true)}>Ask for a change</button>}</div></div>
      {me && <>{row('Address', [me.address, me.postcode].filter(Boolean).join('\n'))}{row('Mobile', me.mobile)}{row('In an emergency', [me.emergency_contact?.name, me.emergency_contact?.relationship, me.emergency_contact?.phone].filter(Boolean).join(', '))}{row('Paid into', me.account_end && `${me.bank_account_name ? `${me.bank_account_name}, ` : ''}account ending ${me.account_end}`)}</>}
    </div>}
    {form && <StarterForm profile={profile} start={o} onClose={() => { setForm(false); load(); }} />}
    {ask && createPortal(<Ask me={me} onClose={() => setAsk(false)} onDone={() => { setAsk(false); setNote('Sent. You will be told when it is done.'); load(); }} />, document.body)}
  </>;
}

function Ask({ me, onClose, onDone }) {
  const [f, setF] = useState({ address: me.address || '', postcode: me.postcode || '', mobile: me.mobile || '', ec: me.emergency_contact || {}, bank_account_name: '', sort_code: '', account_number: '' }), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const text = (k, x = {}) => <input className={field} value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })} autoComplete="off" {...x} />, ec = (k) => <input className={field} value={f.ec[k] || ''} onChange={e => setF({ ...f, ec: { ...f.ec, [k]: e.target.value } })} />;
  const send = async () => {
    const p = {}, was = me.emergency_contact || {};
    if (f.address.trim() !== (me.address || '') || cleanPostcode(f.postcode) !== (me.postcode || '')) { p.address = f.address.trim(); p.postcode = cleanPostcode(f.postcode); }
    if (f.mobile.trim() !== (me.mobile || '')) p.mobile = f.mobile.trim();
    if (['name', 'phone', 'relationship'].some(k => (f.ec[k] || '') !== (was[k] || ''))) p.emergency_contact = f.ec;
    if (f.sort_code || f.account_number || f.bank_account_name) Object.assign(p, { bank_account_name: f.bank_account_name.trim(), sort_code: digits(f.sort_code), account_number: digits(f.account_number) });
    const bad = !Object.keys(p).length ? 'Change something first.' : 'sort_code' in p && (!p.bank_account_name || p.sort_code.length !== 6 || p.account_number.length !== 8) ? 'For a new account, add the name, a 6 number sort code and an 8 number account.' : 'address' in p && (!p.address || !p.postcode) ? 'Add the whole address.' : 'mobile' in p && !p.mobile ? 'Add your mobile number.' : p.emergency_contact && !(String(f.ec.name || '').trim() && String(f.ec.phone || '').trim()) ? 'Add a name and a phone number for your emergency contact.' : '';
    if (bad) { setErr(bad); return; }
    setBusy(true); const { error } = await supabase.rpc('my_details_ask', { p }); setBusy(false); if (error) setErr(error.message); else onDone();
  };
  return <MoneyModal title="Ask for a change" sub="Whoever runs payroll checks it before it is used." onClose={onClose}><div className="grid grid-cols-2 gap-x-3 gap-y-3.5">
    <F label="Address" wide><textarea rows={2} className={field} value={f.address} onChange={e => setF({ ...f, address: e.target.value })} /></F><F label="Postcode">{text('postcode')}</F><F label="Mobile">{text('mobile', { type: 'tel' })}</F>
    <F label="Emergency contact">{ec('name')}</F><F label="Who they are to you">{ec('relationship')}</F><F label="Their phone">{ec('phone')}</F>
    <div className="col-span-2 text-[16px] font-bold text-paper mt-3">A new bank account</div><F label="Name on the account" wide hint="Leave these empty to keep the one you have.">{text('bank_account_name')}</F><F label="Sort code">{text('sort_code', { inputMode: 'numeric' })}</F><F label="Account number">{text('account_number', { inputMode: 'numeric' })}</F></div>
    {err && <div role="alert" className="mt-4 text-[14px]" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}<div className="mt-5 flex gap-2"><Go disabled={busy} onClick={send}>{busy ? 'Sending' : 'Send'}</Go><Plain onClick={onClose}>Cancel</Plain></div></MoneyModal>;
}
