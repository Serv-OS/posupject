import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Download, Info } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { Card, hair } from '../crm/ui.jsx';
import { H } from '../money/MoneyHome.jsx';
import { Go, Line, MoneyModal, Plain } from '../money/shared.jsx';
import { gbp } from '../../lib/payslipPdf.js';
import { ukToday } from '../../../supabase/functions/_shared/rti.js';
import { approvedSlips, askStarts, declaration, delayFor, joinFile, joinMissing, moneyDue, nestMissing, nestMonth, nestLines, pensionPeople, pensionTasks, toJoin } from '../../lib/pension.js';
import { longDate, pensionLetter } from '../../../supabase/functions/_shared/pension.js';
import { Sums } from './SlipView.jsx';
import { F, field } from './PersonSheet.jsx';
import SearchSelect from '../SearchSelect.jsx';

const at = (d, o = { day: 'numeric', month: 'long' }) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', o) : '');
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
const NEST = 'https://www.nestpensions.org.uk', TPR = 'https://www.thepensionsregulator.gov.uk/en/employers/new-employers/im-an-employer-who-has-to-provide-a-pension/declare-your-compliance';
const Out = ({ href, children }) => <a className="underline text-paper" href={href} target="_blank" rel="noreferrer">{children}</a>;
const Err = ({ children }) => (children ? <div role="alert" className="mt-3 text-[14px]" style={{ color: 'rgb(var(--c-coral-deep))' }}>{children}</div> : null);
const Steps = ({ children }) => <ol className="list-decimal pl-5 space-y-1.5 text-[15px] text-paper">{children}</ol>;
const Gaps = ({ list, onFix }) => <ul className="rounded-[14px] border divide-y" style={{ borderColor: 'var(--bdr)' }}>{list.map(([text, id], i) => <li key={i} className="px-4 py-3 flex items-center gap-3 max-sm:!flex-wrap text-[15px] text-paper" style={hair}><AlertTriangle size={17} className="shrink-0" style={{ color: 'rgb(var(--c-amber-deep))' }} /><span className="flex-1 min-w-0 max-sm:min-w-[70%]">{text}</span><Plain onClick={() => onFix(id)}>Fix it</Plain></li>)}</ul>;
function save({ name, text }) { const a = document.createElement('a'), url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000); }

export const loadPension = async () => { const [a, b] = await Promise.all([supabase.from('pension_events').select('*').order('at').limit(1000), supabase.from('pension_months').select('*').limit(1000)]); return { pension: must(a) || [], pensionMonths: must(b) || [] }; };
/** The legal dates still to come, for the top of the pay run. */
export function PensionTop({ d, rows, onOpen }) {
  const today = ukToday(), list = useMemo(() => pensionTasks(d, { draft: rows, today }), [d, rows, today]);
  if (!list.length) return null;
  return <section><H count={list.length}>Pension</H><Card>{list.map((t, i) => <button key={i} onClick={onOpen} className="w-full px-4 lg:px-5 py-3 flex items-center gap-x-4 max-sm:!flex-wrap text-left border-b last:border-0 hover:bg-card transition" style={hair}>
    <span className="flex-1 min-w-0 max-sm:min-w-full text-[15px] font-semibold text-paper">{t.title}</span><When t={t} /></button>)}</Card></section>;
}
const When = ({ t, long }) => (t.by ? <span className="text-[14px] shrink-0" style={{ color: t.late ? 'rgb(var(--c-coral-deep))' : 'rgb(var(--c-muted))' }}>{t.late ? 'Was due' : long ? 'Do it by' : 'By'} {at(t.by)}</span> : null);

const BUTTON = { setup: 'Set it up', letter: 'See the letter', join: 'Get the file', money: 'Get the file', owed: 'It is paid', leaver: 'Add it', declare: 'See the answers', again: 'It is done' };
/* The pension (Peter, 1 Jan 2027). Everyone the law names goes in by themselves.
 * Only the person can choose to leave, and they do that with Nest. */
export default function Pension({ d, month, bank, busy, err, clearErr, go, onPerson, onSetup }) {
  const today = ukToday(), { rows } = month, [job, openJob] = useState(null), setJob = (x) => { clearErr(); openJob(x); };
  const tasks = useMemo(() => pensionTasks(d, { draft: rows, today }), [d, rows, today]), people = useMemo(() => pensionPeople(d, rows), [d, rows]);
  const slips = useMemo(() => approvedSlips(d), [d]), runs = d.runs.filter(r => r.status === 'approved' && (d.pensionMonths.some(m => m.run_id === r.id))).sort((a, b) => b.payday.localeCompare(a.payday));
  const emailOf = (id) => d.profiles.find(p => p.id === id)?.email, call = (fn, args) => async () => must(await supabase.rpc(fn, args));
  const match = (run, t) => go(call('pension_match_line', { p_run: run, p_txn: t.id }), 'The pension money is matched.');
  const act = (t) => (t.kind === 'setup' ? onSetup() : t.kind === 'leaver' ? onPerson(t.user_id) : t.kind === 'match' ? match(t.run_id, t.txn)
    : t.kind === 'again' ? confirm('Is everyone looked at again, and the new declaration made?') && go(call('payroll_employer_save', { p: { pension_declared_on: today } }), 'Noted as done.')
    : t.kind === 'owed' ? confirm('Has the money left the bank?') && go(call('pension_mark', { p_kind: 'refund_paid', p_user: t.user_id, p_join: t.owed.join, p_on: today }), 'Noted as paid back.') : setJob(t));
  const status = (x) => { const s = x.state, p = x.person;
    if (s.in) return [CheckCircle2, 'ok', `In since ${longDate(s.join.date)}${s.nest ? '' : '. Nest does not have them yet'}`];
    if (s.out) return [Info, undefined, `${s.out.kind === 'opted_out' ? 'Opted out with Nest' : 'Stopped paying in'} on ${longDate(s.out.on_date)}${s.owed ? `. ${gbp(s.owed.employee)} ${x.gone ? 'has to be sent back to them' : 'goes back to them on the next payday'}` : ''}${s.ask ? `. They asked to come back on ${at(s.ask.on_date)}` : ''}`];
    if (x.next) return [Info, undefined, x.next.type === 'AE' ? `Goes in on this payday, from ${longDate(x.next.date)}. The law says they must` : `Goes in on this payday, as they asked. From ${longDate(x.next.date)}`];
    if (s.ask) return [Info, undefined, `Asked to join on ${longDate(s.ask.on_date)}. They go in from ${longDate(askStarts(s.ask.on_date, x.slips))}`];
    if (s.delay && s.delay.detail.until > today) return [Clock, undefined, `Held off until ${longDate(s.delay.detail.until)}. Then ServOS looks again`];
    if (!p.dob) return [AlertTriangle, 'warn', 'Add their date of birth, so ServOS can tell if they must be in it'];
    if (p.director) return [Info, undefined, 'A director, so the law does not put them in'];
    return [Info, undefined, 'Does not have to be in it, by age or pay. They can ask']; };
  const Sheet = job && ({ letter: Letter, delay: Letter, join: Join, money: Money, declare: Declare, unpaid: Money, leave: Leave, kept: Kept }[job.kind]);
  const ctx = { job, d, people, slips, today, busy, err, clearErr, go, call, emailOf, close: () => setJob(null), fix: (id) => { if (id.letter) { setJob({ kind: 'letter', letter: 'joined', user_id: id.letter }); return; } setJob(null); if (id === 'setup') onSetup(); else onPerson(id); } };
  return <>
    <section><H count={tasks.length}>To do</H><Card>
      {tasks.length === 0 && <Line icon={CheckCircle2} tone="ok" title="Nothing to do" sub="Every letter and payment is up to date." />}
      {tasks.map((t, i) => <Line key={i} icon={t.late ? AlertTriangle : t.kind === 'match' ? CheckCircle2 : Info} tone={t.late ? 'warn' : undefined} title={t.title} sub={<>{t.sub}{t.by && <span className="block font-semibold"><When t={t} long /></span>}</>}>
        {t.kind === 'match' ? <Go disabled={busy} onClick={() => act(t)}>Yes, that is it</Go> : t.kind === 'unpaid' ? <Plain onClick={() => act(t)}>Look at it</Plain> : <Go disabled={busy} onClick={() => act(t)}>{BUTTON[t.kind]}</Go>}</Line>)}
    </Card></section>
    <section><H>People</H><p className="text-[14px] text-muted -mt-1 mb-3">The law puts anyone in who is 22 or over and paid more than £833 in the month. Only they can choose to leave.</p><Card>
      {people.length === 0 && <Line icon={Info} title="Nobody is on the payroll yet" />}
      {people.map(x => { const [Icon, tone, text] = status(x), id = x.person.user_id, waits = x.next?.type === 'AE' ? delayFor({ person: x.person, state: x.state, slips: x.slips, start: x.start, period: month.period, today }) : [];
        return <Line key={id} icon={Icon} tone={tone} title={x.name} sub={`${text}.`}>
          {!x.person.dob && <Plain onClick={() => onPerson(id)}>Fix it</Plain>}{waits.length > 0 && <Plain onClick={() => setJob({ kind: 'delay', letter: 'delayed', user_id: id, waits })}>Hold off</Plain>}
          {x.state.in && <Plain onClick={() => setJob({ kind: 'leave', user_id: id })}>They want to leave</Plain>}
          {(x.state.letters.length > 0 || x.state.nest || x.state.out) && <Plain onClick={() => setJob({ kind: 'kept', user_id: id })}>Letters and notes</Plain>}</Line>; })}
    </Card></section>
    {runs.length > 0 && <section><H>Sent to Nest</H><Card>{runs.map(r => { const m = d.pensionMonths.find(x => x.run_id === r.id), hit = !m.paid_on && nestLines(m, d.lines || [], r.payday)[0];
      return <Line key={r.id} icon={m.paid_on ? CheckCircle2 : Clock} tone={m.paid_on ? 'ok' : undefined} title={at(r.period_end, { month: 'long', year: 'numeric' })} amount={gbp(m.total)}
        sub={m.paid_on ? `Left the bank on ${at(m.paid_on)}` : Number(m.total) > 0 ? `Sent ${at(m.sent_at)}. ${bank ? 'It matches itself when it shows in the bank.' : 'Someone with the bank feed can match it.'}` : `Sent ${at(m.sent_at)}. Nothing to pay.`}>
        {!m.paid_on && !hit && <Plain disabled={busy} onClick={() => confirm('Mark this as not sent?') && go(call('pension_month_sent', { p_run: r.id, p_total: 0, p_yes: false }), 'Marked as not sent.')}>Not sent after all</Plain>}</Line>; })}</Card></section>}
    {Sheet && <Sheet key={`${job.kind}${job.user_id || job.run_id || ''}`} {...ctx} />}</>;
}

/** Read it, then send it. */
function Letter({ job, d, people, today, busy, err, go, emailOf, close }) {
  const x = people.find(p => p.person.user_id === job.user_id), [until, setUntil] = useState(job.waits?.[0] || ''), to = emailOf(job.user_id);
  const l = pensionLetter({ kind: job.letter, name: String(x.person.first_names || x.name).split(' ')[0], company: d.employer.legal_name || 'SERVOS APP LIMITED', date: x.state.join?.date, type: x.state.join?.type, until: until || undefined, today });
  const send = async () => { if (await go(async () => {
    const { error } = await supabase.functions.invoke('pension-letter', { body: { user_id: job.user_id, letter: job.letter, until: until || undefined } });
    if (error) { const said = await error.context?.json?.().catch(() => null); throw new Error(said?.error || 'The letter could not be sent. Try again.'); }
  }, `The letter is sent to ${x.name}.`)) close(); };
  return <MoneyModal title={job.kind === 'delay' ? `Hold off for ${x.name}` : l.subject} sub={to ? `Goes to ${to}` : 'They have no email address in Users yet.'} onClose={close}>
    {job.kind === 'delay' && <div className="mb-4 space-y-3"><p className="text-[15px] text-paper">The law lets us wait up to three months before we look at whether they must join. It only counts once they have this letter, and they can still ask to join at any time.</p>
      <F label="Look again on"><SearchSelect className={field} value={until} onChange={e => setUntil(e.target.value)}>{job.waits.map(w => <option key={w} value={w}>{longDate(w)}</option>)}</SearchSelect></F></div>}
    <Words blocks={l.blocks} />
    <Err>{err}</Err><div className="mt-4 flex gap-2 flex-wrap"><Go disabled={busy || !to} onClick={send}>{busy ? 'Sending' : job.kind === 'delay' ? 'Send it and hold off' : 'Send it'}</Go><Plain onClick={close}>Not now</Plain></div></MoneyModal>;
}
export const Words = ({ blocks }) => <div className="rounded-[14px] border p-4 space-y-2.5 text-[15px] text-paper" style={{ borderColor: 'var(--bdr)' }}>{blocks.map((b, i) => (typeof b === 'string' ? <p key={i}>{b}</p> : b.head ? <p key={i} className="font-bold pt-2">{b.head}</p> : <ul key={i} className="list-disc pl-5 space-y-1">{b.list.map(t => <li key={t}>{t}</li>)}</ul>))}</div>;

function Join({ d, people, today, busy, err, go, emailOf, close, fix }) {
  const all = toJoin(d, people), [off, setOff] = useState([]), list = all.filter(x => !off.includes(x.person.user_id)), [on, setOn] = useState(today), [done, setDone] = useState(false);
  const gaps = [...nestMissing(d.employer).map(t => [t, 'setup']), ...list.filter(x => x.state.in && !x.state.letters.some(e => e.detail.letter === 'joined' && e.detail.join === x.state.join.date)).map(x => [`Send ${x.name} their pension letter first. The file tells Nest they have had it.`, { letter: x.person.user_id }]), ...list.flatMap(x => joinMissing(x.person, emailOf(x.person.user_id)).map(t => [`${x.name} needs ${t}.`, x.person.user_id]))];
  const took = async () => { if (await go(async () => { for (const x of list) must(await supabase.rpc('pension_mark', { p_kind: 'nest_joined', p_user: x.person.user_id, p_join: x.state.join.date, p_on: on })); }, 'Marked as joined at Nest.')) close(); };
  return <MoneyModal title="Join people to Nest" sub="Leave anyone out who is not ready. They stay on the list." onClose={close}><div className="space-y-4">
    <div className="space-y-2">{all.map(x => { const id = x.person.user_id; return <label key={id} className="flex items-center gap-2.5 text-[15px] text-paper cursor-pointer"><input type="checkbox" checked={!off.includes(id)} onChange={e => setOff(e.target.checked ? off.filter(k => k !== id) : [...off, id])} />{x.name}</label>; })}</div>
    {gaps.length > 0 && <Gaps list={gaps} onFix={fix} />}
    <Steps><li>Download the file.</li><li>Log in to <Out href={NEST}>Nest</Out>, open Manage workers, then upload the file to enrol them.</li><li>Nest checks it and says when it is done. Then come back here.</li></Steps>
    <Go disabled={gaps.length > 0 || !list.length} onClick={() => { save(joinFile(d.employer, list.map(x => ({ person: x.person, email: emailOf(x.person.user_id), join: x.state.join })), today)); setDone(true); }}><span className="flex items-center gap-1.5"><Download size={16} /> Download the file</span></Go>
    <F label="Nest took them on"><input type="date" className={field} max={today} value={on} onChange={e => setOn(e.target.value)} /></F>
    <Err>{err}</Err><div className="flex gap-2 flex-wrap"><Plain disabled={busy || !on || !list.length} onClick={took}>{busy ? 'Saving' : done ? 'Nest has them now' : 'Nest has them already'}</Plain></div></div></MoneyModal>;
}

function Money({ job, d, slips, busy, err, go, call, close, fix }) {
  const run = d.runs.find(r => r.id === job.run_id), m = nestMonth(run, { people: d.people, slips, events: d.pension, months: d.pensionMonths }), sent = d.pensionMonths.find(x => x.run_id === run.id);
  const gaps = [...nestMissing(d.employer).map(t => [t, 'setup']), ...m.rows.filter(r => !r.ni && !r.alt).map(r => [`${r.name} needs a National Insurance number.`, r.user_id])], stop = gaps.length > 0 || m.waiting.length > 0;
  const told = async () => { if (await go(call('pension_month_sent', { p_run: run.id, p_total: m.total, p_yes: true, p_rows: m.rows.map(r => ({ user_id: r.user_id, reason: r.reason, employee: r.employee, employer: r.employer })) }), 'Noted. It matches itself when the bank shows the money.')) close(); };
  return <MoneyModal title={`${at(run.period_end, { month: 'long' })}'s pension money`} sub={`It has to reach Nest by ${at(moneyDue(run.payday))}`} onClose={close}><div className="space-y-4">
    {sent ? <p className="text-[15px] text-paper">This was marked as sent on {at(sent.sent_at)}. In Nest, look at whether the payment was submitted. If Nest could not take it, pay it there by debit card. If it did leave the bank, book that line to Pension on the bank page and it shows here as paid.</p> : <>
      {gaps.length > 0 && <Gaps list={gaps} onFix={fix} />}{m.waiting.length > 0 && <p className="text-[15px] text-paper">Join {m.waiting.join(', ')} to Nest first. Nest will not take money for someone it does not have.</p>}
      <Sums rows={m.rows.map(r => [r.name, r.employee + r.employer, r.why || `${gbp(r.employee)} from them, ${gbp(r.employer)} from us`])} total={['Nest should show', m.total]} />
      <Steps><li>Download the file.</li><li>Log in to <Out href={NEST}>Nest</Out>, open Manage contributions, then upload it.</li><li>Look at the total in Nest is {gbp(m.total)}, then press Submit payment.</li></Steps>
      <Go disabled={stop} onClick={() => save(m.file(d.employer))}><span className="flex items-center gap-1.5"><Download size={16} /> Download the file</span></Go></>}
    <Err>{err}</Err>{!sent && <div><Plain disabled={busy || stop} onClick={told}>{busy ? 'Saving' : 'I submitted it in Nest'}</Plain></div>}</div></MoneyModal>;
}

function Leave({ job, people, today, busy, err, clearErr, go, call, close }) {
  const x = people.find(p => p.person.user_id === job.user_id), s = x.state, [how, pick] = useState(''), [on, setOn] = useState(today), setHow = (k) => { clearErr(); pick(k); };
  const ways = [['opted_out', 'They opted out with Nest', 'In their first month. Nest tells you. Everything taken goes back to them on the next payday.'], ['us', 'They told us they want to stop paying in', 'After the first month. What they saved stays in their pension.'], ['nest', 'They told Nest they want to stop paying in', 'The same, but Nest knows already.']];
  const done = async () => { if (await go(call('pension_mark', { p_kind: how === 'opted_out' ? how : 'stopped', p_user: job.user_id, p_join: s.join.date, p_on: on, p_told: how === 'opted_out' ? null : how }), how === 'opted_out' ? 'Noted. The next payday pays them back.' : 'Noted. Nothing more is taken from the next payday.')) close(); };
  return <MoneyModal title={`${x.name} wants to leave the pension`} sub="Only they can choose this. It is against the law for us to ask them to." onClose={close}><div className="space-y-4">
    {ways.map(([k, t, sub]) => <label key={k} className="flex items-start gap-2.5 text-[15px] text-paper cursor-pointer"><input type="radio" name="how" className="mt-1" checked={how === k} onChange={() => setHow(k)} /><span>{t}<span className="block text-[13px] text-muted">{sub}</span></span></label>)}
    <F label="On what day?"><input type="date" className={field} max={today} value={on} onChange={e => setOn(e.target.value)} /></F>
    <Err>{err}</Err><div className="flex gap-2"><Go disabled={busy || !how || !on} onClick={done}>{busy ? 'Saving' : 'Save'}</Go><Plain onClick={close}>Cancel</Plain></div></div></MoneyModal>;
}

const NOTE = { nest_joined: 'Nest has them', opted_out: 'Opted out with Nest', stopped: 'Stopped paying in', refund_paid: 'Paid back by hand', ask: 'Asked to join' };
function Kept({ job, d, people, busy, err, go, call, close }) {
  const x = people.find(p => p.person.user_id === job.user_id), [read, setRead] = useState(null), list = d.pension.filter(e => e.user_id === job.user_id).sort((a, b) => String(b.at).localeCompare(String(a.at))), who = (id) => d.profiles.find(p => p.id === id)?.display_name || 'someone';
  return <MoneyModal title={x.name} sub="Pension letters and notes. They are kept, as the law asks." onClose={close}>{read ? <><div className="whitespace-pre-wrap text-[15px] text-paper rounded-[14px] border p-4" style={{ borderColor: 'var(--bdr)' }}>{read}</div><div className="mt-4"><Plain onClick={() => setRead(null)}>Back</Plain></div></>
    : <div className="rounded-[14px] border overflow-hidden" style={{ borderColor: 'var(--bdr)' }}>{list.map(e => <div key={e.id} className="px-4 py-3 flex items-center gap-3 max-sm:!flex-wrap border-b last:border-0" style={hair}><span className="flex-1 min-w-0 max-sm:min-w-[60%]"><span className="block text-[15px] font-semibold text-paper">{e.detail.subject || NOTE[e.kind]}</span><span className="block text-[13px] text-muted">{longDate(e.on_date)}, {e.kind === 'ask' ? 'by them' : `by ${who(e.by_id)}`}</span></span>
      {e.detail.text ? <Plain onClick={() => setRead(e.detail.text)}>Read</Plain> : e.kind !== 'ask' && <Plain disabled={busy} onClick={() => confirm('Undo this note?') && go(call('pension_unmark', { p_id: e.id }), 'Undone.')}>Undo</Plain>}</div>)}</div>}<Err>{err}</Err></MoneyModal>;
}

function Declare({ d, today, busy, err, go, call, close }) {
  const [on, setOn] = useState(today), rows = [...declaration(d), ['Letter code', 'On the letter The Pensions Regulator sends you']];
  return <MoneyModal title="The declaration of compliance" sub="A form on The Pensions Regulator's website. These are your answers." onClose={close}><div className="space-y-4">
    <div className="rounded-[14px] border overflow-hidden" style={{ borderColor: 'var(--bdr)' }}>{rows.map(([l, a]) => <div key={l} className="px-4 py-2.5 flex gap-3 border-b last:border-0 text-[15px]" style={hair}><span className="flex-1 text-muted">{l}</span><span className="text-right text-paper min-w-0 break-words">{a}</span></div>)}</div>
    <p className="text-[15px] text-paper"><Out href={TPR}>Open the form</Out>. Do it after the joining letters are sent and Nest has everyone.</p>
    <F label="Done on"><input type="date" className={field} max={today} value={on} onChange={e => setOn(e.target.value)} /></F>
    <Err>{err}</Err><Go disabled={busy || !on} onClick={async () => { if (await go(call('payroll_employer_save', { p: { pension_declared_on: on } }), 'The declaration is noted as done.')) close(); }}>{busy ? 'Saving' : 'It is done'}</Go></div></MoneyModal>;
}

/** What to pick when the account is opened. Shown in Set up. */
export function NestAnswers({ e }) {
  const rows = [['Company name', e.legal_name || 'SERVOS APP LIMITED'], ['PAYE reference', e.paye_reference || 'Add it above when it comes'], ['How you pay staff', 'Tax monthly'], ['Earnings the pension is worked on', 'Qualifying earnings'], ['Employer pays', '3%'], ['Worker pays', '5%, tax relief included'], ['Payment due date', 'The 22nd'], ['How you pay Nest', 'Direct debit from the ServOS bank'], ['Groups', 'One is enough']];
  return <div className="col-span-2"><div className="text-[15px] font-semibold text-paper">Opening the Nest account? Pick these</div><div className="mt-2 rounded-[14px] border overflow-hidden" style={{ borderColor: 'var(--bdr)' }}>{rows.map(([l, a]) => <div key={l} className="px-4 py-2.5 flex gap-3 border-b last:border-0 text-[15px]" style={hair}><span className="flex-1 text-muted">{l}</span><span className="text-right text-paper min-w-0 break-words">{a}</span></div>)}</div>
    <p className="text-[14px] text-muted mt-2">Start at <Out href={`${NEST}/schemeweb/nest/employers/set-up-your-workplace-scheme/how-to-sign-up/what-you-need.html`}>Nest, for employers</Out>. Have the PAYE reference and the bank details with you.</p></div>;
}
