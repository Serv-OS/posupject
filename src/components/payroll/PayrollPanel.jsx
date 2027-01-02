import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, Plus } from 'lucide-react';
import { changesBank } from '../../lib/starter.js';
import { supabase } from '../../lib/supabase';
import { PageTitle, Card, Segmented, SkeletonList, Avatar, hair } from '../crm/ui.jsx';
import { dayKey } from '../../lib/taskGrouping.js';
import { matchPay, undoLine } from '../../lib/bankActions.js';
import { buildMonth, currentPeriod, periodFor, slipRow, emptyRow, payBy, payLines, plural } from '../../lib/payRun.js';
import { runTotals } from '../../lib/ukPay.js';
import { gbp } from '../../lib/payslipPdf.js';
import { canSeeBank } from '../finance/BankFeedPanel.jsx';
import { H, Tile, Banner } from '../money/MoneyHome.jsx';
import { Line, Go, Plain, MoneyModal } from '../money/shared.jsx';
import PersonSheet, { F, field } from './PersonSheet.jsx';
import PayDetail from './PayDetail.jsx';
import SlipView, { Sums } from './SlipView.jsx';
import SearchSelect from '../SearchSelect.jsx';
import { StartSheet, StarterList, CasePage } from './Starters.jsx';
import Contracts from './Contracts.jsx';
import { HmrcMonth, HmrcReceipt, HmrcSend, HmrcTestService, HmrcTop, loadHmrc } from './Hmrc.jsx';
import Pension, { NestAnswers, PensionTop, loadPension } from './Pension.jsx';
import { nestId, nestSource } from '../../lib/pension.js';
import { accountsRef, splitPaye } from '../../../supabase/functions/_shared/rti.js';

const at = (d, o = { day: 'numeric', month: 'long' }) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', o) : '');
const withDay = { weekday: 'long', day: 'numeric', month: 'long' };
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data || []; };
// The database hands back 1,000 rows at a time.
async function every(make) { const out = []; for (let i = 0; ; i += 1000) { const rows = must(await make().range(i, i + 999)); out.push(...rows); if (rows.length < 1000) return out; } }

/** Everything a pay month is worked out from, read fresh each time. */
async function loadAll(bank) {
  const ago = new Date(); ago.setDate(ago.getDate() - 800);
  const [emp, people, runs, slips, profiles, punches, leave, expenses, items, set, lines, starters, templates, hmrc, pension] = await Promise.all([
    supabase.from('payroll_employer').select('*').eq('company', 'UK').maybeSingle().then(({ data, error }) => { if (error) throw new Error(error.message); return data || {}; }),
    supabase.rpc('payroll_people_list', { p_why: 'pay run' }).then(must), supabase.from('payroll_runs').select('*').order('payday').then(must),
    supabase.rpc('payroll_slips_list', { p_why: 'pay run' }).then(must), supabase.from('profiles').select('*').order('display_name').then(must),
    every(() => supabase.from('shift_punches').select('id, user_id, business_date, worked_minutes, status').gte('business_date', dayKey(ago)).order('id')),
    every(() => supabase.from('time_off').select('*').order('id')),
    every(() => supabase.from('expenses').select('id, submitter_id, reimburse_to_user_id, status, paid_by, currency, total, tax_amount, expense_date, description, expense_number').in('status', ['approved', 'submitted']).order('id')),
    every(() => supabase.from('payroll_items').select('kind, ref').order('kind').order('ref')),
    supabase.from('support_settings').select('pay_period_start_day').eq('id', 1).maybeSingle().then(x => x.data),
    bank ? supabase.from('bank_transactions').select('id, booking_date, amount, currency, payee, description, reconciled').eq('reconciled', false).lt('amount', 0).limit(1000).then(must) : [],
    supabase.rpc('onboarding_list', { p_why: 'payroll' }).then(must), supabase.from('wf_doc_templates').select('*').order('created_at').then(must), loadHmrc(), loadPension(),
  ]);
  return { employer: emp, people, runs, slips, profiles, punches, leave, expenses, paid: new Set(items.map(i => `${i.kind}:${i.ref}`)), startDay: set?.pay_period_start_day || 1, lines, cases: starters.cases || [], changes: starters.changes || [], templates, hmrc, ...pension };
}
const work = (d, period, today, typed) => {
  const byRun = new Map(d.runs.map(r => [r.id, r])), run = d.runs.find(r => r.tax_year === period.year && r.tax_month === period.month && r.status === 'draft');
  const draft = d.slips.filter(s => s.run_id === run?.id), extras = typed?.extras || Object.fromEntries(draft.map(s => [s.user_id, s.extras || []])), adjust = typed?.adjust || Object.fromEntries(draft.map(s => [s.user_id, s.detail?.adjust || {}]));
  const slips = d.slips.filter(s => byRun.get(s.run_id)?.status === 'approved').map(s => ({ ...s, payday: byRun.get(s.run_id).payday, tax_year: byRun.get(s.run_id).tax_year }));
  return { run, extras, adjust, ...buildMonth(period, d.people, { ...d, slips, extras, adjust, today, claiming: d.employer.claim_allowance !== false }) };
};
const fingerprint = (m) => JSON.stringify(m.rows.map(r => [r.person.user_id, r.slip?.toPay, r.slip?.employerNi, r.stop.length]));

/* Payroll (Peter, 1 Jan 2027): one month at a time. What needs fixing, what
 * everyone gets, approve, then match the payments when they leave the bank. */
export default function PayrollPanel({ profile, onGo, onNavigate }) {
  const bank = canSeeBank(profile), today = dayKey(new Date());
  const [tab, setTab] = useState('run'), [d, setD] = useState(null), [err, setErr] = useState(''), [note, setNote] = useState(null);
  const [pick, setPick] = useState(null), [busy, setBusy] = useState(false), [slip, setSlip] = useState(null), [open, setOpen] = useState(null), [person, setPerson] = useState(null), [asking, setAsking] = useState(false), [starting, setStarting] = useState(null), [caseId, setCaseId] = useState(null), [tell, setTell] = useState(null);

  const load = useCallback(async () => {
    try { const x = await loadAll(bank); setD(x); return x; } catch (e) { setErr(`Payroll could not be loaded. ${e.message}`); setD(v => v || { failed: true }); return null; }
  }, [bank]);
  useEffect(() => { load(); }, [load]);

  const v = useMemo(() => {
    if (!d || d.failed) return null;
    const now = currentPeriod(d.runs, today, d.startDay, d.employer.payday || 26, d.people), done = d.runs.filter(r => r.status === 'approved').sort((a, b) => b.payday.localeCompare(a.payday));
    return { now, done, month: work(d, now, today), nameOf: (id) => d.people.find(p => p.user_id === id)?.legal_name || d.profiles.find(p => p.id === id)?.display_name || '' };
  }, [d, today]);

  const go = async (fn, text) => {
    setBusy(true); setErr(''); setNote(null);
    try { await fn(); setNote(text); await load(); return true; } catch (e) {
      // Someone else got there first: show what it is now, then they can look again.
      if (/changed since you opened it/.test(e.message)) { await load(); setErr('This changed since you opened it. The page now shows the latest. Look again, then press it.'); } else setErr(e.message);
      return false; } finally { setBusy(false); }
  };
  const saveMonth = async (m) => {
    const p = v.now, id = must(await supabase.rpc('payroll_run_start', { p_tax_year: p.year, p_tax_month: p.month, p_start: p.start, p_end: p.end, p_payday: p.payday }));
    const rows = m.rows.map(r => { const x = m.extras[r.person.user_id] || [], a = m.adjust[r.person.user_id] || {}; return r.slip ? slipRow(r, x) : x.length || Object.keys(a).length ? emptyRow(r.person.user_id, x, a) : null; }).filter(Boolean);
    must(await supabase.rpc('payroll_slips_save', { p_run: id, p_slips: rows, p_allowance: m.totals.allowance }));
    return id;
  };
  // A change that would break the payslip is refused. A problem that was there already is not in the way.
  const setMonth = (userId, x, text) => go(async () => {
    const was = v.month.rows.find(r => r.person.user_id === userId)?.stop || [], m = work(d, v.now, today, { extras: { ...v.month.extras, [userId]: x.extras }, adjust: { ...v.month.adjust, [userId]: x.adjust } });
    const stop = m.rows.find(r => r.person.user_id === userId)?.stop.find(t => !was.includes(t));
    if (stop) throw new Error(stop);
    await saveMonth(m);
  }, text);
  const send = (run, ids) => go(async () => {
    const { data, error } = await supabase.functions.invoke('payslip-send', { body: { run_id: run.id, user_ids: ids } });
    if (error) { const said = await error.context?.json?.().catch(() => null); throw new Error(said?.error || 'The payslips could not be sent. Try again.'); }
    if (data?.failed?.length) { await load(); throw new Error(`Not sent: ${data.failed.join('. ')}.`); }
  }, ids?.length === 1 ? 'The payslip is sent.' : 'The payslips are sent.');
  const approve = () => go(async () => {
    const fresh = await loadAll(bank), m = work(fresh, v.now, today);
    if (fingerprint(m) !== fingerprint(v.month)) { setD(fresh); setAsking(false); throw new Error('Something changed since you opened this page, so the amounts are different. Check them and approve again.'); }
    const id = await saveMonth(m);
    must(await supabase.rpc('payroll_run_approve', { p_run: id }));
    setAsking(false); setPick(id);
  }, `${v.now.name} is approved. Now tell HMRC and send the payslips.`);

  const head = (
    <div className="flex items-center justify-between gap-4 flex-wrap"><PageTitle size={30}>Payroll</PageTitle>
      <Segmented value={tab} options={[['run', 'Pay run'], ['people', 'People'], ['pension', 'Pension'], ['contracts', 'Contracts'], ['setup', 'Set up']]} onChange={(k) => { setTab(k); setCaseId(null); }} /></div>);
  const wrap = (body, ownErr) => <div className="h-full overflow-y-auto"><div className="max-w-[1180px] mx-auto px-4 lg:px-8 py-6 lg:py-8 space-y-7 pb-28 lg:pb-10">{head}
    {err && !ownErr && <Banner tone="coral" onClose={() => setErr('')}>{err}</Banner>}{note && <Banner onClose={() => setNote(null)}>{note}</Banner>}{body}</div></div>;
  if (!v) return wrap(d?.failed ? null : <SkeletonList rows={4} />);

  const openPerson = (id) => setPerson({ profile: d.profiles.find(p => p.id === id), person: d.people.find(p => p.user_id === id) });
  const sheets = (<>
    {person && <PersonSheet {...person} onClose={() => setPerson(null)} onSaved={(t) => { setPerson(null); setNote(t); load(); }} />}
    {slip && <SlipView name={slip.name} s={slip.saved} onClose={() => setSlip(null)}><Plain disabled={busy} onClick={async () => { if (await send(slip.run, [slip.userId])) setSlip(null); }}>{slip.sent ? 'Send it again' : 'Send it to them'}</Plain></SlipView>}
    {tell && !person && (tell.kind === 'receipt' ? <HmrcReceipt job={tell} onClose={() => setTell(null)} /> : <HmrcSend job={tell} d={d} v={v} onClose={() => setTell(null)} onChanged={load} onPerson={openPerson} onSetup={() => { setTell(null); setTab('setup'); }} />)}
  </>);
  const start = starting && <StartSheet d={d} edit={starting.id ? starting : null} onClose={() => setStarting(null)} onSaved={(t, bad) => { setStarting(null); if (bad) { setErr(t); setNote(null); } else { setErr(''); setNote(t); } load(); }} />;
  const one = tab === 'people' && d.cases.find(x => x.id === caseId);
  if (one) return wrap(<><CasePage key={`${one.id}${one.answers?.share_code || ''}${one.answers?.british}`} o={one} d={d} busy={busy} err={err} clearErr={() => setErr('')} go={go} onBack={() => { setCaseId(null); setErr(''); }} onEdit={setStarting} onDone={() => setCaseId(null)} />{start}</>, true);
  if (tab === 'people') return wrap(<><StarterList d={d} busy={busy} onNew={() => setStarting({})} onOpen={(id) => { setCaseId(id); setNote(null); }} onDecide={(c, ok) => (ok || confirm('Say no to this change?')) && go(async () => must(await supabase.rpc('detail_change_decide', { p_id: c.id, p_yes: ok })), ok ? 'The change is made.' : 'The change was not made.')} /><People d={d} onOpen={openPerson} onCase={setCaseId} />{sheets}{start}</>);
  if (tab === 'pension') return wrap(<><Pension d={d} month={{ ...v.month, period: v.now }} bank={bank} busy={busy} err={err} clearErr={() => setErr('')} go={go} onPerson={openPerson} onSetup={() => setTab('setup')} />{sheets}</>);
  if (tab === 'contracts') return wrap(<Contracts d={d} busy={busy} go={go} />);
  if (tab === 'setup') return wrap(<SetUp d={d} owner={profile.role === 'owner'} onSaved={(t) => { setNote(t); load(); }} onGo={onGo} />);

  // The month on screen: the one picked, else one still to be paid, else the next.
  const unpaid = v.done.find(r => d.slips.some(s => s.run_id === r.id && !s.paid_at && Number(s.to_pay) > 0));
  const shown = pick === 'now' ? null : d.runs.find(r => r.id === pick && r.status === 'approved') || unpaid;
  const months = [['now', v.now.name], ...v.done.map(r => [r.id, periodFor(r.period_end, d.startDay, d.employer.payday || 26).name])];
  const picker = v.done.length > 0 && <div className="w-full sm:w-[240px]"><SearchSelect className={field} value={shown?.id || 'now'} onChange={e => setPick(e.target.value)}>{months.map(([k, l]) => <option key={k} value={k}>{l}{k === 'now' ? ', not approved' : ''}</option>)}</SearchSelect></div>;

  const top = <HmrcTop d={d} shownId={shown?.id} busy={busy} go={go} onOpen={setPick} onSend={setTell} />, pensionTop = <PensionTop d={d} rows={v.month.rows} onOpen={() => { setErr(''); setNote(null); setTab('pension'); }} />;
  if (shown) return wrap(<>{top}{pensionTop}<Approved today={today} go={go} reload={load} onTell={setTell} onPeople={() => setTab('people')} run={shown} d={d} v={v} bank={bank} busy={busy} picker={picker} onSlip={(s) => setSlip({ userId: s.user_id, name: v.nameOf(s.user_id), saved: s.detail, run: shown, sent: s.sent_at })} onSend={(ids) => send(shown, ids)}
    onMatch={(s, t) => go(() => matchPay(s.id, t.id), `${v.nameOf(s.user_id)} is paid and matched.`)} onUnmatch={(s) => go(() => undoLine(s.bank_txn_id), 'The match is undone.')}
    onReopen={() => confirm('Open this month again? The payslips go back to draft and the books are undone.') && go(async () => { must(await supabase.rpc('payroll_run_reopen', { p_run: shown.id })); setPick('now'); }, 'The month is open again.')} />{sheets}</>);

  const on = open && v.month.rows.find(r => r.person.user_id === open);
  if (on) return wrap(<><PayDetail key={open} name={v.nameOf(open)} row={on} period={v.now} d={d} me={profile} extras={v.month.extras[open] || []} adjust={v.month.adjust[open] || {}} busy={busy} err={err} clearErr={() => setErr('')} go={go} onMonth={(x, text) => setMonth(open, x, text)} onBack={() => { setOpen(null); setErr(''); setNote(null); }} onPerson={() => openPerson(open)} onGo={onGo} onOpenClaim={(id) => onNavigate?.('expense', id)} />{sheets}</>);

  const { rows, totals: t, stopped } = v.month, due = payBy(v.now), e = d.employer;
  const todo = rows.flatMap(r => [...r.stop.map(x => ({ r, x, stop: true })), ...r.check.map(x => ({ r, x }))]).sort((a, b) => !!b.stop - !!a.stop);
  const waiting = d.cases.filter(x => x.status === 'submitted').length, slow = d.cases.filter(x => x.status === 'inProgress' && x.meta?.terms?.start_date <= v.now.end).length, starters = [slow > 0 && [`${plural(slow, 'new starter')} who should be in this month`, 'The form is not finished, so they will not be paid yet.'], waiting > 0 && [`${plural(waiting, 'new starter')} to check`, 'They are not in this month until you approve them.'], d.changes.length > 0 && [`${plural(d.changes.length, 'change')} to someone's details`, 'Say yes or no before you send the payments.']].filter(Boolean);
  const setup = [!e.paye_reference && ['ServOS is not set up with HMRC yet', 'Register before the first payday, then add the PAYE reference.'], !e.insurance_expires && ["No employers' liability insurance date", 'The law asks for it from the first day someone is employed.'],
    e.insurance_expires && e.insurance_expires < v.now.payday && ["The employers' liability insurance runs out before payday", at(e.insurance_expires)]].filter(Boolean);
  return wrap(<>{top}{pensionTop}
    <div className="flex items-end justify-between gap-4 flex-wrap"><div><h2 className="text-[24px] font-bold text-paper">{v.now.name}</h2><div className="text-[15px] text-muted">Work from {at(v.now.start)} to {at(v.now.end)}. Payday is {at(v.now.payday, withDay)}.</div></div>{picker}</div>
    {rows.length === 0 ? <Card><Line icon={Info} title="Nobody is on the payroll yet" sub="Add each person's pay, tax code and start date."><Go onClick={() => setTab('people')}>Add people</Go></Line></Card> : <>
      <Totals t={t} due={due} />
      <section><H count={todo.length + setup.length + starters.length}>Check first</H><Card>
        {todo.length + setup.length + starters.length === 0 && <Line icon={CheckCircle2} tone="ok" title="Nothing to fix" sub="Hours, time off, claims and details all look right." />}
        {todo.map(({ r, x, stop }, i) => <Line key={i} icon={stop ? AlertTriangle : Info} tone={stop ? 'warn' : undefined} title={v.nameOf(r.person.user_id)} sub={x}><Plain onClick={() => (/(in|join|of) the pension/.test(x) ? setTab('pension') : /shift/.test(x) ? onGo('timesheets') : /time off|fit note/.test(x) ? onGo('timeoff') : /claim|taken off|hours|missed pay/.test(x) ? setOpen(r.person.user_id) : openPerson(r.person.user_id))}>{stop ? 'Fix it' : 'Look'}</Plain></Line>)}
        {starters.map(([a, b]) => <Line key={a} icon={Info} title={a} sub={b}><Plain onClick={() => setTab('people')}>Open</Plain></Line>)}
        {setup.map(([a, b]) => <Line key={a} icon={Info} title={a} sub={b}><Plain onClick={() => setTab('setup')}>Set up</Plain></Line>)}
      </Card></section>
      <section><H>What everyone gets</H><p className="text-[14px] text-muted -mt-1 mb-3">Open someone to change their pay, expenses, deductions or days off.</p><Card>{rows.map(r => <PersonRow key={r.person.user_id} id={r.person.user_id} name={v.nameOf(r.person.user_id)} s={r.slip} onClick={() => setOpen(r.person.user_id)} />)}</Card></section>
      <div className="flex items-center gap-3 flex-wrap"><Go disabled={stopped || busy} onClick={() => setAsking(true)}>Approve {v.now.name}</Go><span className="text-[14px] text-muted">{stopped ? 'Fix the points marked with a warning first.' : 'Nothing is paid until you send the money from the bank.'}</span></div>
    </>}
    {asking && <MoneyModal title={`Approve ${v.now.name}?`} sub={`${plural(t.people, 'person', 'people')}, paid on ${at(v.now.payday)}`} onClose={() => setAsking(false)}>
      <Sums rows={[['To pay staff', t.toPay], ['To pay HMRC', t.hmrc], ['To pay the pension', t.pension]]} total={['Leaves the bank in all', t.toPay + t.hmrc + t.pension]} />
      <ul className="mt-4 space-y-1.5 text-[15px] text-paper list-disc pl-5"><li>Everyone sees their own payslip straight away.</li><li>The hours, days off and claims in it are locked.</li><li>It goes into the books. You send the money yourself.</li>{today < v.now.end && <li>The month runs to {at(v.now.end)}. Anything after today goes into next month.</li>}<li>HMRC must be told by payday. You send that on the next page.</li></ul>
      <div className="mt-5 flex gap-2"><Go disabled={busy} onClick={approve}>{busy ? 'Approving' : 'Approve'}</Go><Plain onClick={() => setAsking(false)}>Not yet</Plain></div></MoneyModal>}
    {sheets}</>);
}

const Totals = ({ t, due }) => <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[repeat(4,minmax(0,1fr))] gap-3 lg:gap-4">
  <Tile label="To pay staff" value={gbp(t.toPay)} sub={t.expenses ? `${gbp(t.expenses)} of it is expenses` : plural(t.people, 'person', 'people')} /><Tile label="To pay HMRC" value={gbp(t.hmrc)} sub={`By ${at(due.hmrc)}`} />
  <Tile label="To pay the pension" value={gbp(t.pension)} sub={t.pension ? `By ${at(due.pension)}` : 'Nobody is in it yet'} /><Tile label="What it costs us" value={gbp(t.cost)} sub={t.allowance ? `After ${gbp(t.allowance)} allowance` : 'Before expenses'} /></div>;

const about = (s) => [s.hours ? `${s.hours} hours` : '', s.holidayDays ? `${plural(s.holidayDays, 'holiday day')}` : '', s.sickDays ? plural(s.sickDays, 'sick day') : '', s.unpaidDays ? plural(s.unpaidDays, 'unpaid day') : '', s.expenses ? `${gbp(s.expenses)} expenses` : ''].filter(Boolean).join(', ');
function PersonRow({ id, name, s, onClick }) {
  return <button onClick={onClick} className="w-full px-4 lg:px-5 py-4 flex items-center gap-4 border-b last:border-0 text-left hover:bg-card transition" style={hair}><Avatar id={id} name={name} size={40} />
    <span className="flex-1 min-w-0"><span className="block text-[16px] font-semibold text-paper">{name}</span><span className="block text-[14px] text-muted">{s ? about(s) || `${gbp(s.gross)} before tax` : 'Cannot be worked out yet'}</span></span>
    {s && <span className="text-right"><span className="block text-[16px] font-semibold text-paper tabular-nums">{gbp(s.toPay)}</span><span className="block text-[13px] text-muted tabular-nums">{gbp(s.gross)} before tax</span></span>}</button>;
}
function Approved({ today, go, reload, onTell, onPeople, run, d, v, bank, busy, picker, onSlip, onSend, onMatch, onUnmatch, onReopen }) {
  const list = d.slips.filter(s => s.run_id === run.id), p = periodFor(run.period_end, d.startDay, d.employer.payday || 26), sum = (k) => Math.round(list.reduce((n, s) => n + Number(s[k] || 0), 0) * 100) / 100;
  const t = { people: list.length, toPay: sum('to_pay'), expenses: sum('expenses'), allowance: Number(run.allowance), pension: runTotals(list.map(s => s.detail)).pension,
    hmrc: sum('tax') + sum('employee_ni') + sum('loans') + sum('employer_ni') - Number(run.allowance), cost: sum('gross') + sum('employer_ni') - Number(run.allowance) + sum('pension_employer') };
  const left = list.filter(s => !s.paid_at && Number(s.to_pay) > 0), toSend = list.filter(s => !s.sent_at);
  return <>
    <div className="flex items-end justify-between gap-4 flex-wrap"><div><h2 className="text-[24px] font-bold text-paper">{p.name}</h2><div className="text-[15px] text-muted">Approved by {d.profiles.find(x => x.id === run.approved_by)?.display_name || 'someone'} on {at(run.approved_at)}. {left.length ? `Send the payments on ${at(run.payday, withDay)}.` : 'Everyone is paid.'}</div></div>{picker}</div>
    <Totals t={t} due={payBy({ ...p, payday: run.payday })} />
    <HmrcMonth run={run} d={d} v={v} due={{ amount: t.hmrc, by: payBy({ ...p, payday: run.payday }).hmrc }} busy={busy} go={go} onPeople={onPeople} onSend={onTell} reload={reload} />
    <section><H count={toSend.length}>Payslips</H><Card><Line icon={toSend.length ? Info : CheckCircle2} tone={toSend.length ? undefined : 'ok'} title={toSend.length ? 'Send the payslips' : 'Everyone has been sent their payslip'}
      sub={toSend.length ? `Each person gets an email with a button to open their own. ${toSend.length < list.length ? `Still to send: ${toSend.map(s => v.nameOf(s.user_id)).join(', ')}.` : 'The email has no pay in it.'}` : `Last sent ${at(list.map(s => s.sent_at).sort().pop())}.`}>{toSend.length > 0 && <Go disabled={busy} onClick={() => onSend(toSend.map(s => s.user_id))}>{busy ? 'Sending' : `Send ${plural(toSend.length, 'payslip')}`}</Go>}</Line></Card></section>
    <section><H count={left.length}>Payments to send</H><Card>{list.map(s => {
      const who = d.people.find(x => x.user_id === s.user_id), hits = bank ? payLines(s, d.lines, run.payday) : [], asked = !s.paid_at && !hits.length && d.changes.some(x => x.user_id === s.user_id && changesBank(x.what)), name = v.nameOf(s.user_id);
      const sort = String(who?.sort_code || '').replace(/(\d\d)(?=\d)/g, '$1 ');
      return <Line key={s.id} icon={s.paid_at ? CheckCircle2 : asked ? AlertTriangle : Info} tone={s.paid_at ? 'ok' : asked ? 'warn' : undefined} title={name} amount={gbp(s.to_pay)}
        sub={s.paid_at ? `Paid ${at(s.paid_at)}, matched to the bank` : asked ? 'They asked for a new bank account. Say yes or no to it before you send this.' : hits.length ? `${gbp(s.to_pay)} left the bank on ${at(hits[0].booking_date)}${hits[0].payee ? `, to ${hits[0].payee}` : ''}. Is that it?` : who?.sort_code ? `Sort code ${sort}, account ${who.account_number}` : 'No bank details yet'}>
        {asked && <Plain onClick={onPeople}>Look at it</Plain>}{!s.paid_at && hits.length > 0 && <Go disabled={busy} onClick={() => onMatch(s, hits[0])}>Yes, that is it</Go>}{s.paid_at && s.bank_txn_id && bank && <Plain disabled={busy} onClick={() => onUnmatch(s)}>Undo</Plain>}<Plain onClick={() => onSlip(s)}>Payslip</Plain></Line>; })}</Card>
      <p className="text-[14px] text-muted mt-3">{bank ? 'Send each payment from the ServOS bank. When it shows in the bank feed you can match it here or on Money home.' : 'Send each payment from the ServOS bank. Someone with the bank feed can match them.'}</p></section>
    {left.length === list.length && <Plain disabled={busy} onClick={onReopen}>Open this month again</Plain>}</>;
}

function People({ d, onOpen, onCase }) {
  const on = (p) => d.people.find(x => x.user_id === p.id);
  const line = (p) => { const x = on(p), was = d.cases.find(c => c.user_id === p.id && c.status === 'complete'); return <Line key={p.id} icon={x ? (x.active ? CheckCircle2 : Info) : Plus} tone={x?.active ? 'ok' : undefined} title={x?.legal_name || p.display_name}
    sub={!x ? 'Not on the payroll' : !x.active ? 'Switched off' : x.pay_type === 'hourly' ? `${gbp(x.hourly_rate || 0)} an hour, tax code ${x.tax_code}` : `${gbp(x.annual_salary || 0)} a year, tax code ${x.tax_code}`}>{was && <Plain onClick={() => onCase(was.id)}>Form and contract</Plain>}<Plain onClick={() => onOpen(p.id)}>{x ? 'Pay details' : 'Add by hand'}</Plain></Line>; };
  const ins = d.profiles.filter(on), outs = d.profiles.filter(p => !on(p));
  return <>{ins.length > 0 && <section><H>On the payroll</H><Card>{ins.map(line)}</Card></section>}{outs.length > 0 && <section><H>Not on the payroll</H><Card>{outs.map(line)}</Card></section>}</>;
}

function SetUp({ d, owner, onSaved, onGo }) {
  const [f, setF] = useState(d.employer), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [log, setLog] = useState([]), [test, setTest] = useState(false);
  useEffect(() => { if (owner) supabase.from('payroll_log').select('*').order('at', { ascending: false }).limit(15).then(({ data }) => setLog(data || [])); }, [owner]);
  const text = (k, x = {}) => <input className={field} value={f[k] ?? ''} onChange={e => setF({ ...f, [k]: e.target.value })} {...x} />;
  const save = async () => {
    const n = (x) => Number.isInteger(Number(x)) && Number(x) >= 1 && Number(x) <= 31;
    if (!n(f.payday) || !n(f.claims_by)) { setErr('Payday and the last day for expenses must be a day from 1 to 31.'); return; }
    const p = Object.fromEntries(Object.entries(f).map(([k, x]) => [k, x === '' ? null : x])); p.payday = Number(f.payday); p.claims_by = Number(f.claims_by);
    const bad = p.paye_reference && !splitPaye(p.paye_reference) ? 'The PAYE reference should look like 123/AB456.' : p.accounts_office_ref && !accountsRef(p.accounts_office_ref) ? 'The Accounts Office reference should look like 123PA00012345.' : p.hmrc_vendor_id && !/^\d{4}$/.test(p.hmrc_vendor_id.trim()) ? 'The vendor ID is four numbers.' : p.pension_ref && !nestId(p.pension_ref) ? 'The Nest ID is EMP and nine numbers.' : p.nest_source && !nestSource(p.nest_source) ? 'The payment source can only have letters, numbers and spaces. Change it in Nest if it has anything else.' : '';
    if (bad) { setErr(bad); return; }
    if (p.paye_reference) { const x = splitPaye(p.paye_reference); p.paye_reference = `${x.office}/${x.ref}`; } if (p.accounts_office_ref) p.accounts_office_ref = accountsRef(p.accounts_office_ref); if (p.hmrc_vendor_id) p.hmrc_vendor_id = p.hmrc_vendor_id.trim();
    if (p.pension_ref) p.pension_ref = nestId(p.pension_ref); if (p.nest_source) p.nest_source = nestSource(p.nest_source); if (p.pension_ref && !p.pension_provider) p.pension_provider = 'Nest';
    setBusy(true); setErr(''); const { error } = await supabase.rpc('payroll_employer_save', { p }); setBusy(false);
    if (error) setErr(error.message); else onSaved('Saved.');
  };
  const see = d.profiles.filter(p => p.role === 'owner' || p.pay_access).map(p => p.display_name), name = (id) => d.profiles.find(p => p.id === id)?.display_name || 'Someone';
  return <>
    <section><H>HMRC</H><Card><div className="p-4 lg:p-5 grid grid-cols-2 gap-x-4 gap-y-4">
      <F label="Company name, as registered" wide>{text('legal_name')}</F><F label="PAYE reference" hint="Three numbers, a slash, then letters and numbers.">{text('paye_reference')}</F><F label="Accounts Office reference" hint="You pay HMRC with this one.">{text('accounts_office_ref')}</F>
      <F label="Registered on">{text('registered_on', { type: 'date' })}</F><F label="Vendor ID" hint="Four numbers from HMRC's software team, by email.">{text('hmrc_vendor_id', { inputMode: 'numeric' })}</F>
      <label className="col-span-2 flex gap-2.5 items-start text-[15px] text-paper"><input type="checkbox" className="mt-1" checked={f.claim_allowance !== false} onChange={e => setF({ ...f, claim_allowance: e.target.checked })} /><span>Claim the Employment Allowance<span className="block text-[13px] text-muted">Takes up to £10,500 a year off employer National Insurance. Connected companies share one claim, so switch it off here if POSUP claims it.</span></span></label>
      <div className="col-span-2 text-[14px] text-muted">Not registered yet? <a className="underline text-paper" href="https://www.gov.uk/register-employer" target="_blank" rel="noreferrer">Register as an employer on GOV.UK</a>. The numbers come in the post.</div>
      <div className="col-span-2"><Plain onClick={() => setTest(true)}>Test the connection to HMRC</Plain></div></div></Card>{test && <HmrcTestService vendor={d.employer.hmrc_vendor_id} onClose={() => setTest(false)} />}</section>
    <section><H>Dates and cover</H><Card><div className="p-4 lg:p-5 grid grid-cols-2 gap-x-4 gap-y-4">
      <F label="Payday, day of the month" hint="Moves to the working day before if it is a weekend or bank holiday.">{text('payday', { inputMode: 'numeric' })}</F><F label="Send expenses by, day of the month" hint="Staff see this on My Account.">{text('claims_by', { inputMode: 'numeric' })}</F>
      <F label="Employers' liability insurance ends on">{text('insurance_expires', { type: 'date' })}</F></div></Card></section>
    <section><H>Pension</H><Card><div className="p-4 lg:p-5 grid grid-cols-2 gap-x-4 gap-y-4">
      <F label="Nest ID" hint="EMP and nine numbers, from Nest.">{text('pension_ref')}</F><F label="Payment source" hint="The name you gave it in Nest, letter for letter.">{text('nest_source')}</F><NestAnswers e={d.employer} /></div></Card></section>
    {err && <div role="alert" className="text-[14px]" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}<Go disabled={busy} onClick={save}>{busy ? 'Saving' : 'Save'}</Go>
    <section><H>Who can see pay</H><Card><Line icon={Info} title={see.join(', ')} sub="Everyone else sees only their own payslips.">{owner && <Plain onClick={() => onGo('users')}>Change</Plain>}</Line></Card></section>
    {owner && log.length > 0 && <section><H>Who looked</H><Card>{log.map(l => <div key={l.id} className="px-4 lg:px-5 py-3 border-b last:border-0 text-[14px] text-paper flex gap-3 flex-wrap" style={hair}><span className="flex-1 min-w-[200px]">{name(l.actor_id)}: {l.what}{l.about_id ? `, ${name(l.about_id)}` : ''}</span><span className="text-muted">{new Date(l.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></div>)}</Card></section>}
  </>;
}
