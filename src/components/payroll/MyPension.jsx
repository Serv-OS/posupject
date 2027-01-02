import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../lib/supabase';
import { askStarts, pensionState } from '../../lib/pension.js';
import { BANDS, longDate } from '../../../supabase/functions/_shared/pension.js';
import { ukToday } from '../../../supabase/functions/_shared/rti.js';
import { MoneyModal, Go, Plain } from '../money/shared.jsx';

const NEST = <a className="underline text-paper" href="https://www.nestpensions.org.uk" target="_blank" rel="noreferrer">nestpensions.org.uk</a>;
/* A person's own pension: where they stand, their letters, and the two things
 * only they can do. Asking to join is here. Leaving is with Nest, by law. */
export default function MyPension({ rows, failed, userId }) {
  const [events, setEvents] = useState(null), [open, setOpen] = useState(null), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  // Someone who runs payroll can read everyone's, so ask for their own by name.
  const load = () => supabase.from('pension_events').select('*').eq('user_id', userId).order('at').then(({ data, error }) => setEvents(error ? 'failed' : data || []));
  useEffect(() => { load(); }, [userId]);
  // Never guess: without both their payslips and their notes this would say they are not in it.
  if (!events || !rows) return null;
  if (failed || events === 'failed') return <div className="glass-card rounded-2xl p-5 text-[14px] text-red-600">Your pension could not be loaded. Load the page again.</div>;
  if (!rows.length && !events.length) return null;
  const slips = (rows || []).map(r => ({ payday: r.run?.payday, pension_employee: r.detail?.pensionEmployee, pension_employer: r.detail?.pensionEmployer, detail: r.detail })), s = pensionState(slips, events), b = BANDS[2026];
  const from = askStarts(s.ask?.on_date || ukToday(), slips);
  const ask = async () => { setBusy(true); setErr(''); const { error } = await supabase.rpc('pension_ask'); setBusy(false); if (error) setErr(error.message); else { setOpen(null); load(); } };
  const text = s.in ? `You are in the pension, with Nest, since ${longDate(s.join.date)}. 4% comes from your pay, the government adds 1%, and we pay 3%.`
    : s.ask ? `You asked to join on ${longDate(s.ask.on_date)}. You go in from ${longDate(from)}.`
      : s.out ? `You left the pension on ${longDate(s.out.on_date)}.${s.owed ? ' What was taken from your pay comes back to you on the next payday.' : ''} You can ask to come back.`
        : 'You are not in the pension at the moment. You can ask to join at any time.';
  return <div className="glass-card rounded-2xl overflow-hidden">
    <div className="px-5 py-4 border-b border-bdr"><div className="text-base font-bold text-paper">My pension</div><div className="text-[14px] text-muted mt-0.5">{text}</div></div>
    {s.in && <div className="px-5 py-3.5 border-b border-bdr last:border-0 text-[14px] text-muted">You have the right to leave. In the first month, opt out with Nest at {NEST} and what was taken is paid back to you. After that, you can stop paying in whenever you like, by telling Nest or us. Your letter says more.</div>}
    {[...s.letters].reverse().map(e => <div key={e.id} className="px-5 py-3.5 flex items-center gap-3 border-b border-bdr last:border-0"><div className="flex-1 min-w-0"><div className="text-[15px] font-semibold text-paper">{e.detail.subject}</div><div className="text-[13px] text-muted">{longDate(e.on_date)}</div></div>
      <button onClick={() => setOpen(e)} className="min-h-[42px] px-3 rounded-[10px] border border-bdr text-[14px] font-semibold text-paper hover:bg-card">Read</button></div>)}
    {!s.in && !s.ask && <div className="px-5 py-4"><Plain onClick={() => { setErr(''); setOpen('ask'); }}>Ask to join</Plain></div>}
    {open && createPortal(<MoneyModal title={open === 'ask' ? 'Ask to join the pension' : open.detail.subject} onClose={() => setOpen(null)}>{open === 'ask' ? <div className="space-y-3 text-[15px] text-paper">
      <p>You go in from {longDate(from)}. It is with Nest, the pension scheme the government set up.</p>
      <p>On your pay between £{b.lower} and £{b.upper.toLocaleString('en-GB')} a month, 4% comes from you, the government adds 1%, and we pay 3%. If you earn £{b.lower} a month or less, a pension is set up but we do not pay into it.</p>
      <p>By pressing the button you say: I am asking to join, and I am sending this myself.</p>
      {err && <div role="alert" className="text-[14px]" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}
      <div className="flex gap-2"><Go disabled={busy} onClick={ask}>{busy ? 'Sending' : 'Ask to join'}</Go><Plain onClick={() => setOpen(null)}>Not now</Plain></div></div>
      : <div className="whitespace-pre-wrap text-[15px] text-paper">{open.detail.text}</div>}</MoneyModal>, document.body)}
  </div>;
}
