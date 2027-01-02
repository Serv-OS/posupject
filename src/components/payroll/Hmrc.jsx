import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Clock, Info } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { gbp } from '../../lib/payslipPdf.js';
import { plural } from '../../lib/payRun.js';
import { LATE, RTI_YEARS, allowanceToTell, emptyMonths, employerMissing, epsInner, fpsInner, makeBody, monthState, nvrInner, personMissing, plainErrors, taxMonthDates, ukToday } from '../../../supabase/functions/_shared/rti.js';
import { Card, Segmented, hair } from '../crm/ui.jsx';
import { H } from '../money/MoneyHome.jsx';
import { Line, Go, Plain, MoneyModal } from '../money/shared.jsx';
import SearchSelect from '../SearchSelect.jsx';
import { F, field } from './PersonSheet.jsx';

/* Telling HMRC (Peter, 1 Jan 2027). The HMRC user ID and password are typed
 * each time, held only while the box is open, and never saved anywhere. */
const at = (d, o = { day: 'numeric', month: 'long' }) => (d ? new Date(String(d).length > 10 ? d : `${d}T00:00:00`).toLocaleDateString('en-GB', o) : '');
const when = (d) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const coral = { color: 'rgb(var(--c-coral-deep))' };
const PAYE = 'https://www.tax.service.gov.uk/gg/sign-in?continue=/business-account/epaye/&origin=PAYE-frontend';
const PayeLink = () => <a className="underline" href={PAYE} target="_blank" rel="noreferrer">PAYE Online account</a>;
const open = (m) => ['sending', 'waiting'].includes(m?.status);

/** The columns the screen needs. The message itself stays in the database. */
export const loadHmrc = () => supabase.from('hmrc_messages').select('id, kind, mode, run_id, tax_year, tax_month, status, what, irmark, sent_by, sent_at, asked_at, done_at, receipt, accepted_at, errors, wait').order('sent_at', { ascending: false }).limit(1000)
  .then(({ data, error }) => { if (error) throw new Error(error.message); return data || []; });

async function call(body) {
  const { data, error } = await supabase.functions.invoke('hmrc-send', { body });
  if (error) { const said = await error.context?.json?.().catch(() => null); throw new Error(said?.error || 'The connection dropped. Close this and look at where the report stands before you send again.'); }
  return data.message;
}

/** Everything a month's report is worked out from. */
export function hmrcCtx(d, run, today) {
  const runs = new Map(d.runs.filter(r => r.status === 'approved').map(r => [r.id, r]));
  const slips = d.slips.filter(s => runs.has(s.run_id)).map(s => { const r = runs.get(s.run_id); return { ...s, tax_year: r.tax_year, tax_month: r.tax_month, payday: r.payday }; });
  return { employer: d.employer, run, slips, people: d.people, messages: d.hmrc, today };
}
const daysTo = (d, today) => Math.round((Date.parse(d) - Date.parse(today)) / 86400000);

/** The answer never came, and someone has looked in the PAYE account. */
const settler = (go) => (id, got) => go(async () => { const { error } = await supabase.rpc('hmrc_settle', { p_id: id, p_got: got }); if (error) throw new Error(error.message); }, got ? 'Noted. HMRC has it.' : 'Noted. You can send it again.');

/** What to say at the top of Payroll: a payday close, or gone, and HMRC not told. */
export function HmrcTop({ d, shownId, busy, go, onOpen, onSend }) {
  const today = ukToday(), settle = settler(go);
  const list = useMemo(() => d.runs.filter(r => r.status === 'approved' && r.id !== shownId && RTI_YEARS[r.tax_year] && daysTo(r.payday, today) <= 5).map(r => ({ r, s: monthState(hmrcCtx(d, r, today)).state })).filter(x => x.s !== 'done'), [d, today, shownId]);
  const empty = useMemo(() => emptyMonths({ employer: d.employer, runs: d.runs, messages: d.hmrc, today }), [d, today]);
  if (!list.length && !empty.length) return null;
  const name = (r) => at(r.payday, { month: 'long' });
  return <section><H count={list.length + empty.length}>HMRC</H><Card>
    {list.map(({ r, s }) => <Line key={r.id} icon={s === 'waiting' ? Clock : AlertTriangle} tone="warn" title={s === 'waiting' ? `HMRC is checking the ${name(r)} report` : s === 'unsure' ? `HMRC has not answered about ${name(r)}` : s === 'changed' ? `HMRC has old figures for ${name(r)}` : `HMRC has not been told about ${name(r)}'s pay`} sub={r.payday < today ? `Payday was ${at(r.payday)}, so send it as soon as you can.` : `It has to go on or before payday, ${at(r.payday)}.`}><Plain onClick={() => onOpen(r.id)}>Open</Plain></Line>)}
    {empty.map(m => { const on = d.hmrc.find(x => x.kind === 'eps' && x.tax_year === m.year && x.tax_month === m.month && x.mode === 'live'); return <Line key={m.from} icon={open(on) ? Clock : Info} tone="warn" title={`Nobody was paid from ${at(m.from)} to ${at(m.to)}`} sub={open(on) ? 'HMRC is checking it.' : on?.status === 'unsure' ? <>HMRC has not answered. Look for it in your <PayeLink />.</> : on?.status === 'rejected' ? `HMRC did not accept it: ${plainErrors(on.errors)[0]?.text || ''}` : today > `${m.to.slice(0, 8)}19` ? `HMRC wanted this by ${at(`${m.to.slice(0, 8)}19`)}. Send it now, or they guess what you owe.` : `Tell HMRC by ${at(`${m.to.slice(0, 8)}19`)}, or they guess what you owe.`}>{on?.status === 'unsure' ? <><Go disabled={busy} onClick={() => settle(on.id, true)}>It is there</Go><Plain disabled={busy} onClick={() => settle(on.id, false)}>It is not there</Plain></> : !open(on) && <Plain onClick={() => onSend({ kind: 'eps', empty: m })}>Tell HMRC</Plain>}</Line>; })}
  </Card></section>;
}

/** The HMRC part of an approved month. */
export function HmrcMonth({ run, d, v, due, busy, go, onPeople, onSend, reload }) {
  const today = ukToday(), settle = settler(go), ctx = useMemo(() => hmrcCtx(d, run, today), [d, run, today]), m = useMemo(() => monthState(ctx), [ctx]), { report, state } = m;
  useAsk(m.open || (open(m.test) ? m.test : null), reload);
  const month = at(run.payday, { month: 'long' }), who = (x) => d.profiles.find(p => p.id === x?.sent_by)?.display_name || 'someone', setup = employerMissing(d.employer);
  const claim = allowanceToTell(d.employer, run.tax_year, d.hmrc), claiming = d.hmrc.find(x => x.kind === 'eps' && x.tax_year === run.tax_year && !x.tax_month && x.mode === 'live');
  useAsk(open(claiming) ? claiming : null, reload);
  const noNi = m.good ? d.people.filter(p => !p.ni_number && d.slips.some(s => s.run_id === run.id && s.user_id === p.user_id)) : [];
  const errors = (x) => plainErrors(x.errors, x.what), missing = report.missing.length + setup.length;
  const test = m.test && !m.good && (!m.bad || m.test.sent_at > m.bad.sent_at) ? m.test : null;
  if (!RTI_YEARS[run.tax_year]) return null;
  return <section><H count={['todo', 'changed', 'unsure'].includes(state) ? 1 : 0}>HMRC</H><Card>
    {state === 'waiting' && <Line icon={Clock} tone="warn" title="HMRC is checking it" sub={`Sent ${when(m.open.sent_at)} by ${who(m.open)}. You can leave this page. We keep asking, and tell you when they answer.`} />}
    {state === 'unsure' && <Line icon={AlertTriangle} tone="warn" title="HMRC has not answered" sub={<>Sent {when(m.open.sent_at)}. Log in to your <PayeLink /> and look for it. It is not sent again until you say.</>}><Go disabled={busy} onClick={() => settle(m.open.id, true)}>It is there</Go><Plain disabled={busy} onClick={() => settle(m.open.id, false)}>It is not there</Plain></Line>}
    {state === 'done' && <Line icon={CheckCircle2} tone="ok" title={m.good.mode === 'other' ? 'Sent with HMRC Basic PAYE Tools' : 'HMRC accepted it'} sub={`${m.good.mode === 'other' ? 'Noted' : 'Sent'} ${when(m.good.sent_at)} by ${who(m.good)}. Pay HMRC ${gbp(due.amount)} by ${at(due.by)}${d.employer.accounts_office_ref ? `, reference ${d.employer.accounts_office_ref}` : ''}.`}>{m.good.mode !== 'other' && <Plain onClick={() => onSend({ kind: 'receipt', message: m.good, month })}>Receipt</Plain>}</Line>}
    {state === 'changed' && <Line icon={AlertTriangle} tone="warn" title="This month changed after HMRC was told" sub={`${plural(report.people.length, 'person', 'people')} to put right. HMRC gets the new figures for the year.`}><Go onClick={() => onSend({ kind: 'fps', run })}>Send the correction</Go></Line>}
    {m.bad && !m.open && <Line icon={AlertTriangle} tone="warn" title={m.bad.status === 'failed' ? 'It did not go through' : 'HMRC did not accept it'} sub={<>Nothing was recorded. {errors(m.bad).slice(0, 6).map((e, i) => <span key={i} className="block">{e.who ? `${e.who}: ` : ''}{e.text}</span>)}</>}>{errors(m.bad).some(e => e.who) && <Plain onClick={onPeople}>Open People</Plain>}</Line>}
    {state === 'todo' && <Line icon={missing ? AlertTriangle : Info} tone={missing || run.payday < today ? 'warn' : undefined} title={m.bad ? `Send ${month} again` : `Tell HMRC about ${month}'s pay`}
      sub={missing ? `${plural(missing, 'thing')} to add first. You can look at the figures now.` : run.payday < today ? `Payday was ${at(run.payday)}, so send it now.` : `It has to go on or before payday, ${at(run.payday)}. You see everything first.`}><Go onClick={() => onSend({ kind: 'fps', run })}>{missing ? 'Look at it' : 'Send to HMRC'}</Go></Line>}
    {test && <Line icon={open(test) ? Clock : test.status === 'accepted' ? CheckCircle2 : AlertTriangle} tone={test.status === 'accepted' ? 'ok' : 'warn'} title={open(test) ? 'HMRC is checking the test' : test.status === 'accepted' ? 'The test passed' : 'The test did not pass'}
      sub={open(test) ? 'Nothing is recorded from a test.' : test.status === 'accepted' ? `${when(test.sent_at)}. HMRC has recorded nothing. You still need to send it for real.` : <>{errors(test).slice(0, 6).map((e, i) => <span key={i} className="block">{e.who ? `${e.who}: ` : ''}{e.text}</span>)}</>} />}
    {claim !== undefined && (m.good || open(claiming) || claiming?.status === 'unsure') && <Line icon={open(claiming) ? Clock : claiming?.status === 'unsure' ? AlertTriangle : Info} tone="warn" title={open(claiming) ? 'HMRC is checking the allowance' : claiming?.status === 'unsure' ? 'HMRC has not answered about the allowance' : claim ? 'Claim the Employment Allowance' : 'Stop the Employment Allowance claim'}
      sub={open(claiming) ? 'You can leave this page.' : claiming?.status === 'unsure' ? <>Look for it in your <PayeLink />.</> : claiming?.status === 'rejected' ? `HMRC did not accept it: ${plainErrors(claiming.errors)[0]?.text || ''}` : claim ? 'Once a tax year. HMRC takes it off your bill only after you claim it.' : 'It is switched off in Set up, but HMRC still has the claim.'}>
      {claiming?.status === 'unsure' ? <><Go disabled={busy} onClick={() => settle(claiming.id, true)}>It is there</Go><Plain disabled={busy} onClick={() => settle(claiming.id, false)}>It is not there</Plain></> : !open(claiming) && <Plain onClick={() => onSend({ kind: 'eps', year: run.tax_year })}>{claim ? 'Claim it' : 'Tell HMRC'}</Plain>}</Line>}
    {noNi.map(p => { const x = d.hmrc.find(h => h.kind === 'nvr' && h.what?.about === p.user_id && h.mode === 'live'), ok = x?.status === 'accepted'; return <Line key={p.user_id} icon={open(x) ? Clock : Info} title={`${v.nameOf(p.user_id)} has no National Insurance number`}
      sub={open(x) ? 'HMRC has the question.' : ok ? <>Asked on {at(x.sent_at)}. HMRC puts the answer in your <PayeLink />. Add it to their pay details when it comes.</> : x?.status === 'unsure' ? 'No answer came back. You can ask again.' : x?.status === 'rejected' || x?.status === 'failed' ? `HMRC did not take the question: ${plainErrors(x.errors)[0]?.text || 'try again'}` : 'HMRC can look it up from their name, date of birth and address.'}>{x?.status === 'unsure' ? <Plain disabled={busy} onClick={() => settle(x.id, false)}>Ask again</Plain> : !open(x) && !ok && <Plain onClick={() => onSend({ kind: 'nvr', year: run.tax_year, person: p })}>Ask HMRC</Plain>}</Line>; })}
  </Card></section>;
}

/** While something is waiting and the page is open, ask for the answer. */
function useAsk(m, done) {
  const id = m && open(m) ? m.id : null, wait = m?.wait || 10, fin = useRef(done); fin.current = done;
  useEffect(() => {
    if (!id) return undefined;
    let t, off = false;
    const again = async () => { const x = await call({ action: 'ask', id }).catch(() => null); if (off) return; if (x && !open(x)) fin.current(); else t = setTimeout(again, wait * 1000); };
    t = setTimeout(again, wait * 1000);
    return () => { off = true; clearTimeout(t); };
  }, [id, wait]);
}

const Row = ({ l, children }) => <div className="flex gap-3 py-1.5 border-b last:border-0 text-[14px]" style={hair}><span className="flex-1 text-muted">{l}</span><span className="text-right text-paper tabular-nums min-w-0 break-words">{children}</span></div>;
const Part = ({ children }) => <div className="text-[14px] font-bold text-paper mt-3 mb-0.5">{children}</div>;
const HOURS = { A: 'Under 16 a week', B: '16 to 24 a week', C: '24 to 30 a week', D: '30 or more a week', E: 'No set pattern' };
const less = (n) => (n < 0 ? `${gbp(-n)} less` : gbp(n));

/** One person, exactly as HMRC gets them. */
function Who({ x, known }) {
  const [on, setOn] = useState(false), n = x.period, y = x.ytd, p = x.p, name = [...x.name.fore, x.name.sur].join(' ') || known || 'No name yet', ee = Object.values(n.ni).reduce((t, k) => t + k.ee, 0);
  return <div className="border-b last:border-0" style={hair}>
    <button type="button" aria-expanded={on} onClick={() => setOn(!on)} className="w-full px-4 py-3 flex items-center gap-3 text-left"><span className="flex-1 min-w-0"><span className="block text-[15px] font-semibold text-paper">{name}</span><span className="block text-[14px] text-muted">{x.fix ? 'Change: ' : ''}{less(n.pay)} pay, {less(n.tax)} tax, {less(ee)} National Insurance</span></span><ChevronDown size={17} className={`text-dim shrink-0 transition ${on ? 'rotate-180' : ''}`} /></button>
    {on && <div className="px-4 pb-4">
      <Part>About them</Part><Row l="Date of birth">{at(p.dob, { day: 'numeric', month: 'long', year: 'numeric' })}</Row><Row l="Sex">{{ M: 'Male', F: 'Female' }[p.gender]}</Row><Row l="Address">{[...x.address, x.postcode].filter(Boolean).join(', ')}</Row><Row l="National Insurance number">{p.ni_number || 'None yet'}</Row><Row l="Payroll number">{p.payroll_no}</Row>
      {x.starter && <><Row l="New, paid from">{at(x.starter.date)}</Row><Row l="Starter statement">{x.starter.dec}</Row>{p.student_loan && <Row l="Has a student loan">Yes</Row>}{p.postgrad_loan && <Row l="Has a postgraduate loan">Yes</Row>}</>}{x.leaver && <Row l="Left on">{at(x.leaver)}</Row>}<Row l="Tax code">{x.code}</Row><Row l="Hours">{HOURS[x.hours]}</Row>{x.director && <Row l="Director">{x.director.week ? `Yes, from tax week ${x.director.week}` : 'Yes'}</Row>}{x.fix && <Row l="Reason">H, a correction</Row>}
      <Part>{x.fix ? 'The change' : 'This month'}</Part><Row l="Taxable pay">{less(n.pay)}</Row><Row l="Tax">{less(n.tax)}</Row><Row l="Pay after tax, National Insurance and loans">{less(n.after)}</Row>
      {!!(n.loan || y.loan || x.keep.loan) && <Row l={`Student loan, plan ${x.plan || 1}`}>{less(n.loan)}</Row>}{!!(n.pg || y.pg || x.keep.pg) && <Row l="Postgraduate loan">{less(n.pg)}</Row>}{!!n.pension && <Row l="Their pension payment">{less(n.pension)}</Row>}{!!n.extra && <Row l="Paid with no tax, such as expenses">{less(n.extra)}</Row>}{!!n.off && <Row l="Taken off after tax">{less(n.off)}</Row>}
      {Object.entries(n.ni).map(([k, o]) => <div key={k}><Row l={`Letter ${k}, pay`}>{less(o.gross)}</Row><Row l="Their National Insurance">{less(o.ee)}</Row><Row l="Ours on top">{less(o.er)}</Row></div>)}
      <Part>This tax year so far</Part><Row l="Taxable pay">{gbp(y.pay)}</Row><Row l="Tax">{gbp(y.tax)}</Row>{!!(y.loan || x.keep.loan) && <Row l="Student loan">{gbp(y.loan)}</Row>}{!!(y.pg || x.keep.pg) && <Row l="Postgraduate loan">{gbp(y.pg)}</Row>}{!!(y.pension || x.keep.pension) && <Row l="Their pension payments">{gbp(y.pension)}</Row>}
      {Object.entries(y.ni).map(([k, o]) => <div key={k}><Row l={`Letter ${k}, pay`}>{gbp(o.gross)}</Row><Row l="Up to the lower limit">{gbp(o.lel)}</Row><Row l="Lower limit to the threshold">{gbp(o.pt)}</Row><Row l="Threshold to the upper limit">{gbp(o.uel)}</Row><Row l="Theirs">{gbp(o.ee)}</Row><Row l="Ours">{gbp(o.er)}</Row></div>)}
    </div>}</div>;
}

/** Look, type the login, send, and wait for the answer. job: what to send. */
export function HmrcSend({ job, d, v, onClose, onChanged, onPerson, onSetup }) {
  const { kind, run } = job, today = ukToday(), person = kind === 'nvr' ? d.people.find(p => p.user_id === job.person.user_id) || job.person : null, e = d.employer, year = run?.tax_year || job.year || job.empty?.year;
  const ctx = useMemo(() => (run ? hmrcCtx(d, run, today) : null), [d, run, today]), st = useMemo(() => (ctx ? monthState(ctx) : null), [ctx]), report = st?.report;
  const passed = d.hmrc.some(m => m.status === 'accepted' && ['til', 'live'].includes(m.mode));
  const [mode, setMode] = useState(passed ? 'live' : 'til'), [late, setLate] = useState('G'), [user, setUser] = useState(''), [pass, setPass] = useState('');
  const claim = kind === 'fps' && !d.hmrc.some(m => m.kind === 'eps' && m.mode === 'live' && m.tax_year === year && !m.tax_month && ['sending', 'waiting', 'unsure'].includes(m.status)) ? allowanceToTell(e, year, d.hmrc) : undefined, [also, setAlso] = useState(true);
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [sent, setSent] = useState(null), [second, setSecond] = useState(null), [elsewhere, setElsewhere] = useState(false), [frozen, setFrozen] = useState(null);
  const shown = frozen || report, gaps = employerMissing(e), missing = frozen ? [] : report?.missing || (person ? personMissing(person).map(text => ({ user_id: person.user_id, text })) : []), ready = !gaps.length && !missing.length;
  const alive = useRef(true); useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [title] = useState(() => (kind === 'fps' ? `${at(run.payday, { month: 'long', year: 'numeric' })} for HMRC` : kind === 'nvr' ? `Ask HMRC for ${v.nameOf(job.person.user_id)}'s number` : job.empty ? 'Nobody was paid' : allowanceToTell(e, year, d.hmrc) === false ? 'Stop the Employment Allowance' : 'Claim the Employment Allowance'));

  const wait = useCallback(async (m, set) => {
    set(m);
    while (alive.current && open(m)) { await new Promise(r => setTimeout(r, (m.wait || 10) * 1000)); if (!alive.current) return m; m = await call({ action: 'ask', id: m.id }).catch(() => m); if (alive.current) set(m); }
    return m;
  }, []);
  const send = async (how = mode) => {
    if (!user.trim() || !pass) { setErr('Type the HMRC user ID and password.'); return; }
    setBusy(true); setErr(''); setSent(null); setSecond(null);
    const login = { user_id_hmrc: user.trim(), password: pass };
    try {
      const inner = kind === 'fps' ? fpsInner(e, run, report, late) : kind === 'nvr' ? nvrInner(e, [person]) : epsInner(e, year, job.empty ? { noPay: taxMonthDates(year, job.empty.month) } : { allowance: allowanceToTell(e, year, d.hmrc) });
      if (report) setFrozen(report);
      let m = await call({ kind, mode: how, run_id: run?.id, tax_year: year, tax_month: job.empty?.month, user_id: person?.user_id, late, irmark: (await makeBody(kind, e, year, inner)).irmark, ...login });
      // The claim goes with the same login, so it is typed once.
      if (how === 'live' && claim && also && !['rejected', 'failed'].includes(m.status)) call({ kind: 'eps', mode: 'live', tax_year: year, irmark: (await makeBody('eps', e, year, epsInner(e, year, { allowance: true }))).irmark, ...login }).then(x => wait(x, setSecond)).catch(x => alive.current && setSecond({ status: 'failed', errors: [{ text: x.message }] })).finally(onChanged);
      if (how === 'live' && m.status !== 'rejected') { setPass(''); setUser(''); }
      setBusy(false); onChanged(); m = await wait(m, setSent); if (alive.current && !open(m)) { if (!(how === 'live' && ['accepted', 'unsure'].includes(m.status))) setFrozen(null); if (how === 'til' && m.status === 'accepted') setMode('live'); } onChanged();
    } catch (x) { if (alive.current) { setErr(x.message); setBusy(false); setFrozen(null); } onChanged(); }
  };
  const told = async () => { setBusy(true); setErr(''); try { await call({ kind: 'fps', mode: 'other', run_id: run.id }); onChanged(); onClose(); } catch (x) { setErr(x.message); setBusy(false); } };

  const result = sent && <Result m={sent} what={title} />, live = sent?.mode === 'live', over = sent && !open(sent);
  return <MoneyModal title={title} sub={kind === 'fps' ? 'This is everything HMRC will get.' : undefined} onClose={onClose}>
    {sent && <div className="mb-4">{result}{second && <div className="mt-2"><Result m={second} claim /></div>}</div>}
    {over && sent.status === 'accepted' && live ? <Go onClick={onClose}>Done</Go> : open(sent) || sent?.status === 'unsure' ? <Plain onClick={onClose}>Close</Plain> : <>
      {(gaps.length > 0 || missing.length > 0) && <div className="mb-4 rounded-[14px] border p-4" style={{ borderColor: 'rgb(var(--c-amber) / .5)', background: 'rgb(var(--c-amber) / .1)' }}><div className="text-[15px] font-bold text-paper">Add these first</div><ul className="mt-1.5 space-y-2 text-[15px] text-paper">
        {gaps.map(t => <li key={t} className="flex gap-3 items-start"><span className="flex-1">{t}</span></li>)}{gaps.length > 0 && <li><Plain onClick={onSetup}>Open Set up</Plain></li>}
        {missing.map((x, i) => <li key={i} className="flex gap-3 items-start"><span className="flex-1">{x.user_id ? `${v.nameOf(x.user_id)}: ` : ''}{x.text}</span>{x.user_id && <button type="button" className="underline font-semibold min-h-[24px]" onClick={() => onPerson(x.user_id)}>Fix</button>}</li>)}</ul></div>}
      {kind === 'fps' && <><div className="rounded-[14px] border overflow-hidden" style={{ borderColor: 'rgb(var(--c-text) / .15)' }}>{shown.people.map(x => <Who key={x.id} x={x} known={v.nameOf(x.id)} />)}</div>
        <div className="mt-2 text-[14px] text-muted">Payday {at(shown.payday)}, tax month {run.tax_month}.{shown.correction ? ' Only the people who changed are in it.' : ''}{shown.final ? ' It also tells HMRC this is the last one of the tax year.' : ''}</div></>}
      {kind === 'nvr' && <p className="text-[15px] text-paper">HMRC gets their name, date of birth, sex and address. The answer comes into your <PayeLink />, usually not straight away.</p>}
      {kind === 'eps' && <p className="text-[15px] text-paper">{job.empty ? `This tells HMRC nobody was paid from ${at(job.empty.from)} to ${at(job.empty.to)}, so they do not send a bill for it.` : allowanceToTell(e, year, d.hmrc) === false ? 'This tells HMRC to stop taking the allowance off for this tax year.' : 'You send this once a tax year. HMRC then takes up to £10,500 off the employer National Insurance.'}</p>}
      {ready && <div className="mt-5 space-y-4">
        <div><Segmented value={mode} options={[['til', 'Test it first'], ['live', 'Send it for real']]} onChange={(k) => { setMode(k); setErr(''); }} /><div className="text-[14px] text-muted mt-2">{mode === 'til' ? 'HMRC checks it with your real login and records nothing.' : 'HMRC records it.'}</div></div>
        {kind === 'fps' && report.late && <F label="Why is it late?" hint={`Payday was ${at(report.payday)}.`}><SearchSelect className={field} value={late} onChange={x => setLate(x.target.value)}>{LATE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</SearchSelect></F>}
        {claim === true && mode === 'live' && <label className="flex gap-2.5 items-start text-[15px] text-paper"><input type="checkbox" className="mt-1" checked={also} onChange={x => setAlso(x.target.checked)} /><span>Claim the Employment Allowance too<span className="block text-[13px] text-muted">Once a tax year. HMRC takes it off your bill only after you claim it.</span></span></label>}
        <div className="grid grid-cols-2 gap-3"><F label="HMRC user ID"><input className={field} value={user} onChange={x => setUser(x.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} /></F><F label="HMRC password"><input className={field} type="password" value={pass} onChange={x => setPass(x.target.value)} autoComplete="off" /></F></div>
        <p className="text-[13px] text-muted">The same login as your PAYE Online account. It is used once and never saved. By sending, you say these figures are right.</p>
      </div>}
      {err && <div role="alert" className="mt-4 text-[14px]" style={coral}>{err}</div>}
      <div className="mt-5 flex gap-2 flex-wrap">{ready && <Go disabled={busy} onClick={() => send()}>{busy ? 'Sending' : mode === 'til' ? 'Send the test' : 'Send to HMRC'}</Go>}<Plain onClick={onClose}>{ready ? 'Not now' : 'Close'}</Plain></div>
      {kind === 'fps' && !missing.length && !sent && <div className="mt-5 pt-4 border-t text-[14px] text-muted" style={hair}>{elsewhere ? <><div className="text-paper">Give each person the same payroll number there as here. If it is different, HMRC thinks they have a second job.</div><div className="mt-2">{shown.people.map(x => <Row key={x.id} l={v.nameOf(x.id)}>Payroll number {x.p.payroll_no}</Row>)}</div><div className="text-paper mt-3">Say yes only when HMRC has accepted these exact figures and numbers. ServOS then carries on from them.</div><div className="mt-3 flex gap-2"><Go disabled={busy} onClick={told}>Yes, HMRC has these</Go><Plain onClick={() => setElsewhere(false)}>Not yet</Plain></div></> : <button type="button" className="underline" onClick={() => setElsewhere(true)}>Use HMRC Basic PAYE Tools instead</button>}</div>}
    </>}
  </MoneyModal>;
}

function Result({ m, claim }) {
  const test = m.mode === 'til' || m.mode === 'ets', say = open(m) ? ['HMRC has it and is checking', 'This can take a few minutes. You can close this and carry on.'] : m.status === 'accepted' ? (test ? ['The test passed', m.mode === 'ets' ? 'The connection to HMRC works.' : 'HMRC recorded nothing. Now send it for real.'] : ['HMRC accepted it', 'The receipt is saved.'])
    : m.status === 'unsure' ? ['HMRC has not answered', 'It may have arrived. Close this, then look in your PAYE Online account before you send again.'] : [test ? 'The test did not pass' : m.status === 'failed' ? 'It did not go through' : 'HMRC did not accept it', 'Nothing was recorded.'];
  const ok = m.status === 'accepted', Icon = open(m) ? Clock : ok ? CheckCircle2 : AlertTriangle;
  return <div role="status" className="rounded-[14px] border p-4 flex gap-3" style={{ borderColor: ok ? 'rgb(var(--c-primary) / .4)' : 'rgb(var(--c-amber) / .5)', background: ok ? 'rgb(var(--c-primary) / .12)' : 'rgb(var(--c-amber) / .1)' }}><Icon size={20} className="shrink-0 mt-0.5" /><div className="min-w-0 text-[15px] text-paper"><div className="font-bold">{claim ? 'Employment Allowance: ' : ''}{say[0]}</div><div>{say[1]}</div>
    {!ok && plainErrors(m.errors, m.what).slice(0, 10).map((e, i) => <div key={i} className="mt-1.5">{e.who ? <b>{e.who}: </b> : ''}{e.text}{e.number ? <span className="text-muted"> ({e.number})</span> : ''}</div>)}</div></div>;
}

/** What HMRC said, kept for good. */
export function HmrcReceipt({ job, onClose }) {
  const m = job.message;
  return <MoneyModal title={`${job.month} receipt`} sub={`Sent ${when(m.sent_at)}`} onClose={onClose}><div className="text-[15px] text-paper whitespace-pre-wrap break-words">{m.receipt || 'HMRC accepted it.'}</div>
    <div className="mt-4">{Object.values(m.what?.people || {}).map((p, i) => <Row key={i} l={p.name}>{less(p.period.pay)} pay, {less(p.period.tax)} tax</Row>)}{m.accepted_at && <Row l="Accepted">{m.accepted_at.replace('T', ' at ').slice(0, 19)}</Row>}</div><div className="mt-5"><Plain onClick={onClose}>Close</Plain></div></MoneyModal>;
}

/** HMRC's test service, with the test login their software team sends. */
export function HmrcTestService({ vendor, onClose }) {
  const [f, setF] = useState({ paye: '', ao: '', user: '', pass: '' }), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [m, setM] = useState(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const text = (k, x = {}) => <input className={field} value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })} autoComplete="off" autoCapitalize="none" spellCheck={false} {...x} />;
  const send = async () => {
    if (!f.paye.trim() || !f.user.trim() || !f.pass) { setErr('Fill in the test PAYE reference, user ID and password.'); return; }
    setBusy(true); setErr(''); setM(null);
    try { let x = await call({ kind: 'fps', mode: 'ets', paye_reference: f.paye, accounts_office_ref: f.ao, user_id_hmrc: f.user.trim(), password: f.pass });
      while (alive.current) { setM(x); if (!open(x)) break; await new Promise(r => setTimeout(r, (x.wait || 10) * 1000)); x = await call({ action: 'ask', id: x.id }).catch(() => x); } } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  return <MoneyModal title="Test the connection" sub="Sends a made up person to HMRC's test service." onClose={onClose}>{m && <div className="mb-4"><Result m={m} /></div>}
    {!vendor ? <p className="text-[15px] text-paper">Add the vendor ID and save it first.</p> : <div className="grid grid-cols-2 gap-3"><F label="Test PAYE reference" hint="From the same email, like 123/AB456.">{text('paye')}</F><F label="Test Accounts Office reference" hint="Leave empty if they did not give one.">{text('ao')}</F><F label="Test user ID">{text('user')}</F><F label="Test password">{text('pass', { type: 'password' })}</F><p className="col-span-2 text-[13px] text-muted">Use the test login HMRC's software team sent, not your own. It is never saved.</p></div>}
    {err && <div role="alert" className="mt-4 text-[14px]" style={coral}>{err}</div>}<div className="mt-5 flex gap-2">{vendor && <Go disabled={busy} onClick={send}>{busy ? 'Testing' : 'Send the test'}</Go>}<Plain onClick={onClose}>Close</Plain></div></MoneyModal>;
}
