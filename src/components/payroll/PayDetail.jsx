import { createContext, useContext, useEffect, useState } from 'react';
import { ArrowLeft, Plus, AlertTriangle, Info, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { Card, Segmented, hair } from '../crm/ui.jsx';
import { H } from '../money/MoneyHome.jsx';
import { Go, Plain, MoneyModal } from '../money/shared.jsx';
import { regularsDue, plural } from '../../lib/payRun.js';
import { buildApprovePatch } from '../../lib/expenseOps.js';
import { gbp } from '../../lib/payslipPdf.js';
import { dayKey } from '../../lib/taskGrouping.js';
import { F, field } from './PersonSheet.jsx';
import { SlipBody } from './SlipView.jsx';
import SearchSelect from '../SearchSelect.jsx';

const at = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }) : '');
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
const money = (x) => Math.round(Number(x) * 100) / 100;
// taxed: part of pay, so tax and National Insurance change with it.
const ADD = [['Overtime', { hours: true }], ['Bonus'], ['Commission'], ['Allowance'], ['Back pay'], ['Money back, no tax', { taxed: false, hint: 'Only for money that is not pay, like a deduction you are giving back.' }]];
const OFF = [['Staff loan or advance', { taxed: false, total: true }], ['Court order', { taxed: false, total: true, hint: 'Copy the amount from the order. Some orders say how much pay must be left.' }], ['Union fees', { taxed: false }],
  ['Paid too much before', { taxed: true, hint: 'Comes off before tax, so the tax they paid on it goes back too.' }], ['Salary sacrifice', { taxed: true, hint: 'Comes off before tax. It cannot take them under the minimum wage.' }], ['Something else, after tax', { taxed: false }]];
const Row = ({ title, sub, amount, children }) => <div className="px-4 lg:px-5 py-3.5 flex items-center gap-x-4 gap-y-3 max-sm:!flex-wrap border-b last:border-0" style={hair}>
  <span className="flex-1 min-w-0 max-sm:min-w-[55%]"><span className="block text-[16px] font-semibold text-paper leading-snug">{title}</span>{sub && <span className="block text-[14px] text-muted leading-snug mt-0.5">{sub}</span>}</span>
  {amount && <span className="text-[16px] font-semibold text-paper tabular-nums shrink-0">{amount}</span>}{children && <span className="flex gap-2 flex-wrap max-sm:!flex-wrap max-sm:w-full max-sm:pt-2 shrink-0">{children}</span>}</div>;
const LEAVE = { holiday: 'Holiday', sick: 'Sick', unpaid: 'Unpaid time off' };

/* One person, one month: everything that makes up their pay, and the payslip
 * beside it (Peter, 1 Jan 2027). Each change is saved as it is made. */
export default function PayDetail({ name, row, period, d, me, extras, adjust, busy, err, clearErr, onMonth, go, onBack, onPerson, onGo, onOpenClaim }) {
  const [sheet, openSheet] = useState(null), setSheet = (x) => { clearErr(); openSheet(x); }, { person, slip } = row, id = person.user_id, hourly = person.pay_type === 'hourly';
  const approvedBefore = d.slips.filter(s => d.runs.find(r => r.id === s.run_id)?.status === 'approved' && s.user_id === id), regs = regularsDue(person, period, approvedBefore, adjust.skip);
  const month = (x, text) => onMonth({ extras, adjust, ...x }, text);
  const setRegs = (list, text) => go(async () => must(await supabase.rpc('payroll_person_save', { p: { user_id: id, regulars: list } })), text);
  const claims = d.expenses.filter(x => x.paid_by !== 'company_card' && (x.currency || 'GBP') === 'GBP' && (x.reimburse_to_user_id || x.submitter_id) === id && !d.paid.has(`expense:${x.id}`));
  const leave = d.leave.filter(x => x.user_id === id && x.status !== 'declined' && x.status !== 'rejected' && x.start_date <= period.end && x.end_date >= period.start).sort((a, b) => a.start_date.localeCompare(b.start_date));
  const event = (x, to, note) => supabase.from('expense_events').insert({ expense_id: x.id, actor_id: me.id, from_status: x.status, to_status: to, note });
  const now = () => new Date().toISOString();
  const approveClaim = (x) => go(async () => { const b = buildApprovePatch(x, me.id, now()); must(await supabase.from('expenses').update({ ...b.patch, updated_at: now() }).eq('id', x.id)); await event(x, b.status, 'Approved in payroll'); }, 'The claim is approved and in this month.');
  const later = (x, on) => month({ adjust: { ...adjust, later: on ? [...(adjust.later || []), x.id] : (adjust.later || []).filter(k => k !== x.id) } }, on ? 'Left for next month.' : 'Back in this month.');
  const skip = (g) => month({ adjust: { ...adjust, skip: g.skipped ? adjust.skip.filter(k => k !== g.id) : [...(adjust.skip || []), g.id] } }, g.skipped ? 'Back in this month.' : 'Skipped this month.');
  const changed = adjust.basic != null || adjust.hours != null;
  const basic = hourly ? null : slip?.lines.find(l => l.label === 'Salary' || l.label === 'Salary this month');
  const items = (minus) => [...regs.filter(g => (g.amount < 0) === minus).map(g => <Row key={g.id} title={g.label} amount={gbp(g.now)}
    sub={[g.skipped ? 'Skipped this month' : 'Every month', g.note, g.until && `until ${at(g.until)}`].filter(Boolean).join(', ')}>
    <Plain disabled={busy} onClick={() => skip(g)}>{g.skipped ? 'Put it back' : 'Skip this month'}</Plain><Plain disabled={busy} onClick={() => confirm(`Stop ${g.label} for good? Months already approved stay as they are.`) && setRegs(person.regulars.filter(k => k.id !== g.id), `${g.label} is stopped.`)}>Stop it</Plain></Row>),
  ...extras.map((e, i) => (Number(e.amount) < 0) === minus && <Row key={`x${i}`} title={e.label} amount={gbp(e.amount)} sub={['This month only', e.taxed === false ? 'after tax' : 'before tax', e.note].filter(Boolean).join(', ')}>
    <button disabled={busy} onClick={() => month({ extras: extras.filter((_, k) => k !== i) }, `${e.label} is removed.`)} aria-label={`Remove ${e.label}`} className="min-h-[42px] min-w-[42px] flex items-center justify-center text-muted hover:text-paper"><Trash2 size={18} /></button></Row>)].filter(Boolean);
  const more = (label, onClick) => <button disabled={busy} onClick={onClick} className="w-full min-h-[52px] px-4 lg:px-5 flex items-center gap-2 text-[15px] font-semibold text-paper hover:bg-card transition disabled:opacity-50"><Plus size={18} /> {label}</button>;
  const close = () => setSheet(null), done = async (p) => { if (await p) close(); };

  return <>
    <div><button onClick={onBack} className="min-h-[42px] flex items-center gap-1.5 text-[15px] font-semibold text-muted hover:text-paper"><ArrowLeft size={18} /> Everyone</button>
      <div className="flex items-end justify-between gap-4 flex-wrap"><div><h2 className="text-[24px] font-bold text-paper">{name}</h2><div className="text-[15px] text-muted">{period.name}, paid on {at(period.payday)}. Changes save as you make them.</div></div><Plain onClick={onPerson}>Pay details</Plain></div></div>
    {row.stop.length + row.check.length > 0 && <Card><ul className="px-4 lg:px-5 py-4 space-y-2">{[...row.stop.map(x => [x, true]), ...row.check.map(x => [x])].map(([x, stop]) => { const Icon = stop ? AlertTriangle : Info; return <li key={x} className={`flex gap-2.5 text-[15px] ${stop ? 'font-semibold text-paper' : 'text-paper'}`}><Icon size={18} className="shrink-0 mt-0.5" style={{ color: stop ? 'rgb(var(--c-amber-deep))' : 'rgb(var(--c-muted))' }} />{x}</li>; })}</ul></Card>}
    <div className="grid gap-7 lg:grid-cols-[minmax(0,1fr)_380px] items-start">
      <div className="space-y-7 min-w-0">
        <section><H>Pay</H><Card>
          <Row title={hourly ? `${slip?.hours ?? 0} hours at ${gbp(person.hourly_rate || 0)}` : 'Salary this month'} amount={hourly ? gbp((slip?.hours || 0) * Number(person.hourly_rate || 0)) : basic ? gbp(basic.amount) : undefined}
            sub={changed ? `Changed by ${adjust.by || 'hand'}: ${adjust.why}` : hourly ? 'From the approved shifts' : basic?.note || `From ${gbp(person.annual_salary || 0)} a year`}>
            {changed && <Plain disabled={busy} onClick={() => { const { basic: _b, hours: _h, why: _w, by: _y, ...rest } = adjust; month({ adjust: rest }, 'Back to the worked out amount.'); }}>Undo</Plain>}<Plain disabled={busy} onClick={() => setSheet('pay')}>Change</Plain></Row>
          {items(false)}{more('Add overtime, a bonus or other pay', () => setSheet('add'))}</Card></section>
        <section><H>Deductions</H><Card>{items(true)}{more('Add a deduction', () => setSheet('off'))}</Card>
          <p className="text-[14px] text-muted mt-2">Tax, National Insurance, student loans and pension come off by themselves.</p></section>
        <section><H count={claims.length}>Expenses</H><Card>
          {claims.map(x => { const out = (adjust.later || []).includes(x.id), ok = x.status === 'approved';
            return <Row key={x.id} title={x.description || `Claim ${x.expense_number}`} amount={gbp(x.total)} sub={[at(x.expense_date), !ok ? 'waiting for a yes' : out ? 'left for next month' : 'in this month'].filter(Boolean).join(', ')}>
              {!ok && <Go disabled={busy} onClick={() => approveClaim(x)}>Approve</Go>}{ok && <Plain disabled={busy} onClick={() => later(x, !out)}>{out ? 'Pay it now' : 'Next month'}</Plain>}<Plain disabled={busy} onClick={() => setSheet({ claim: x })}>Change</Plain><Plain onClick={() => onOpenClaim(x.id)}>Open</Plain></Row>; })}
          {more('Add an expense', () => setSheet('expense'))}</Card></section>
        <section><H>Days off</H><Card>
          {leave.map(x => <Row key={x.id} title={LEAVE[x.type]} sub={[x.start_date === x.end_date ? at(x.start_date) : `${at(x.start_date)} to ${at(x.end_date)}`, x.half_day ? 'half a day' : plural(Number(x.days), 'day'), x.status === 'approved' ? '' : 'waiting for a yes'].filter(Boolean).join(', ')}>
            {x.status === 'pending' && <Go disabled={busy} onClick={() => go(async () => must(await supabase.from('time_off').update({ status: 'approved', decided_by: me.id, decided_at: now() }).eq('id', x.id)), 'The time off is approved.')}>Approve</Go>}<Plain onClick={() => onGo('timeoff')}>Open</Plain></Row>)}
          {more('Add a day off', () => setSheet('leave'))}</Card></section>
      </div>
      <section className="lg:sticky lg:top-4"><H>Payslip</H>{slip ? <SlipBody s={slip} /> : <Card><Row title="Cannot be worked out yet" sub="Fix the points above first." /></Card>}
        <div className="mt-3"><Plain disabled={busy} onClick={() => setSheet('message')}>{adjust.message ? 'Change the message' : 'Add a message to the payslip'}</Plain></div></section>
    </div>
    <Refused.Provider value={err}>
    {sheet === 'pay' && <ChangePay hourly={hourly} busy={busy} now={hourly ? slip?.hours : basic?.amount} why={adjust.why} onClose={close} onSave={(n, why) => done(month({ adjust: { ...adjust, [hourly ? 'hours' : 'basic']: n, why, by: me.display_name } }, 'Pay changed for this month.'))} />}
    {(sheet === 'add' || sheet === 'off') && <AddItem minus={sheet === 'off'} rate={hourly ? Number(person.hourly_rate) : Number(person.annual_salary || 0) / (52 * (Number(person.weekly_hours) || 40))} busy={busy} onClose={close}
      onSave={(x) => done(x.every ? setRegs([...(person.regulars || []), { id: crypto.randomUUID(), label: x.label, amount: x.amount, taxed: x.taxed, from: period.start, until: x.until || null, total: x.total || null }], `${x.label} is added every month.`) : month({ extras: [...extras, { label: x.label, amount: x.amount, taxed: x.taxed, ...(x.note ? { note: x.note } : {}) }] }, `${x.label} is added.`))} />}
    {sheet === 'expense' && <Claim busy={busy} onClose={close} onSave={(x) => done(go(async () => { const row2 = must(await supabase.from('expenses').insert({ submitter_id: id, reimburse_to_user_id: id, created_by: me.id, paid_by: 'personal', type: 'staff_claim', currency: 'GBP', status: 'approved', submitted_at: now(), approver_id: me.id, approved_at: now(), expense_date: x.date, description: x.label, category_id: x.category || null, subtotal: x.amount, tax_amount: 0, total: x.amount }).select('id').single()); await event({ id: row2.id, status: null }, 'approved', 'Added in payroll'); }, 'The expense is added.'))} />}
    {sheet?.claim && <Claim claim={sheet.claim} busy={busy} onClose={close} onSave={(x) => done(go(async () => { const c = sheet.claim, tax = Number(c.total) > 0 ? money(Number(c.tax_amount || 0) * x.amount / Number(c.total)) : 0; must(await supabase.from('expenses').update({ total: x.amount, tax_amount: tax, subtotal: money(x.amount - tax), updated_at: now() }).eq('id', c.id)); await event(c, c.status, `Amount changed from ${gbp(c.total)} to ${gbp(x.amount)} in payroll: ${x.why}`); }, 'The claim is changed.'))} />}
    {sheet === 'leave' && <DayOff period={period} busy={busy} onClose={close} onSave={(x) => done(go(async () => must(await supabase.from('time_off').insert({ user_id: id, type: x.type, start_date: x.from, end_date: x.half ? x.from : x.to, half_day: x.half, status: 'approved', decided_by: me.id, decided_at: now() })), 'The time off is added.'))} />}
    {sheet === 'message' && <Message busy={busy} was={adjust.message} onClose={close} onSave={(message) => done(month({ adjust: { ...adjust, message } }, 'Saved.'))} />}
    </Refused.Provider>
  </>;
}

// Why the last change was refused, shown in the box it was made in.
const Refused = createContext('');
function Foot({ ok, busy, label = 'Save', onSave, onClose }) {
  const err = useContext(Refused);
  return <>{err && <div role="alert" className="col-span-2 text-[14px]" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}
    <div className="col-span-2 mt-2 flex gap-2"><Go disabled={busy || !ok} onClick={onSave}>{busy ? 'Saving' : label}</Go><Plain onClick={onClose}>Cancel</Plain></div></>;
}

function ChangePay({ hourly, now, why, busy, onSave, onClose }) {
  const [n, setN] = useState(now ?? ''), [w, setW] = useState(why || '');
  return <MoneyModal title={hourly ? 'Change the hours' : 'Change the salary'} sub="For this month only." onClose={onClose}><div className="grid grid-cols-2 gap-3">
    <F label={hourly ? 'Hours to pay' : 'Salary this month, £'} hint={hourly ? 'Instead of the clocked hours.' : 'Before tax.'}><input className={field} inputMode="decimal" value={n} onChange={e => setN(e.target.value)} /></F>
    <F label="Why" wide hint="They see this on the payslip."><input className={field} value={w} onChange={e => setW(e.target.value)} /></F>
    <Foot busy={busy} ok={n !== '' && Number(n) >= 0 && w.trim()} onSave={() => onSave(money(n), w.trim())} onClose={onClose} /></div></MoneyModal>;
}

function AddItem({ minus, rate, busy, onSave, onClose }) {
  const kinds = minus ? OFF : ADD, [x, setX] = useState({ kind: kinds[0][0], label: kinds[0][0], amount: '', hours: '', rate: rate ? String(money(rate)) : '', every: false, total: '', until: '' });
  const o = kinds.find(k => k[0] === x.kind)[1] || {}, put = (k) => (e) => setX({ ...x, [k]: e.target.value });
  const amount = o.hours ? money(Number(x.hours) * Number(x.rate)) : money(x.amount), every = x.every && !o.hours, ok = amount > 0 && x.label.trim() && (!every || !x.total || Number(x.total) > 0);
  return <MoneyModal title={minus ? 'Add a deduction' : 'Add to their pay'} sub={minus ? 'They must have agreed to it in writing, unless the law or a court says so.' : undefined} onClose={onClose}><div className="grid grid-cols-2 gap-3">
    <F label="What is it?" wide hint={o.hint}><SearchSelect className={field} value={x.kind} onChange={e => setX({ ...x, kind: e.target.value, label: x.label === x.kind ? e.target.value : x.label })}>{kinds.map(([k]) => <option key={k} value={k}>{k}</option>)}</SearchSelect></F>
    <F label="Name on the payslip" wide><input className={field} value={x.label} onChange={put('label')} /></F>
    {o.hours ? <><F label="Hours"><input className={field} inputMode="decimal" value={x.hours} onChange={put('hours')} /></F><F label="Pay an hour, £" hint={amount > 0 ? `Comes to ${gbp(amount)}` : 'Change it if overtime pays more.'}><input className={field} inputMode="decimal" value={x.rate} onChange={put('rate')} /></F></>
      : <><F label={every ? 'Amount each month, £' : 'Amount, £'} wide><input className={field} inputMode="decimal" value={x.amount} onChange={put('amount')} /></F>
        <div className="col-span-2"><Segmented value={x.every ? 'every' : 'once'} options={[['once', 'This month only'], ['every', 'Every month']]} onChange={(k) => setX({ ...x, every: k === 'every' })} /></div>
        {every && o.total && <F label="To pay back in all, £" hint="Stops by itself when it is paid back."><input className={field} inputMode="decimal" value={x.total} onChange={put('total')} /></F>}
        {every && <F label="Last day" hint="Leave empty to carry on."><input type="date" className={field} value={x.until} onChange={put('until')} /></F>}</>}
    <div className="col-span-2 text-[14px] text-muted">{o.taxed === false ? 'After tax. It does not change their tax or National Insurance.' : minus ? 'Before tax. Their tax and National Insurance go down with it.' : 'Taxed like the rest of their pay.'}</div>
    <Foot busy={busy} ok={ok} label="Add it" onClose={onClose} onSave={() => onSave({ label: x.label.trim(), amount: minus ? -amount : amount, taxed: o.taxed !== false, every, until: every ? x.until : '', total: every && o.total ? money(x.total) : 0, note: o.hours ? `${Number(x.hours)} hours at £${Number(x.rate).toFixed(2)}` : '' })} /></div></MoneyModal>;
}

function Claim({ claim, busy, onSave, onClose }) {
  const [x, setX] = useState({ label: claim?.description || '', amount: claim ? String(claim.total) : '', date: claim?.expense_date || dayKey(new Date()), category: '', why: '' }), [cats, setCats] = useState([]), put = (k) => (e) => setX({ ...x, [k]: e.target.value });
  useEffect(() => { if (!claim) supabase.from('expense_categories').select('id, label').order('label').then(r => setCats(r.data || [])); }, [claim]);
  return <MoneyModal title={claim ? 'Change the amount' : 'Add an expense'} sub={claim ? `${claim.description || 'Claim'}, claimed ${gbp(claim.total)}` : 'Something they paid for with their own money. Paid back with no tax.'} onClose={onClose}><div className="grid grid-cols-2 gap-3">
    {!claim && <F label="What was it for?" wide><input className={field} value={x.label} onChange={put('label')} /></F>}
    <F label="Amount, £"><input className={field} inputMode="decimal" value={x.amount} onChange={put('amount')} /></F>
    {claim ? <F label="Why" wide hint="Kept on the claim."><input className={field} value={x.why} onChange={put('why')} /></F>
      : <><F label="Date"><input type="date" className={field} value={x.date} onChange={put('date')} /></F><F label="Kind of cost" wide><SearchSelect className={field} value={x.category} onChange={put('category')}><option value="">Not set</option>{cats.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</SearchSelect></F>
        <div className="col-span-2 text-[14px] text-muted">Keep the receipt. You can add it to the claim with Open.</div></>}
    <Foot busy={busy} ok={Number(x.amount) > 0 && (claim ? x.why.trim() : x.label.trim() && x.date)} onSave={() => onSave({ ...x, label: x.label.trim(), why: x.why.trim(), amount: money(x.amount) })} onClose={onClose} /></div></MoneyModal>;
}

function DayOff({ period, busy, onSave, onClose }) {
  const today = dayKey(new Date()), day = today < period.start ? period.start : today > period.end ? period.end : today, [x, setX] = useState({ type: 'holiday', from: day, to: day, half: false });
  return <MoneyModal title="Add a day off" sub="Their working days are counted. Weekends off are not." onClose={onClose}><div className="grid grid-cols-2 gap-3">
    <F label="What kind?" wide><SearchSelect className={field} value={x.type} onChange={e => setX({ ...x, type: e.target.value })}>{Object.entries(LEAVE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</SearchSelect></F>
    <F label="First day"><input type="date" className={field} value={x.from} onChange={e => setX({ ...x, from: e.target.value, to: x.to < e.target.value ? e.target.value : x.to })} /></F>
    {!x.half && <F label="Last day"><input type="date" className={field} value={x.to} min={x.from} onChange={e => setX({ ...x, to: e.target.value })} /></F>}
    <label className="col-span-2 flex items-center gap-2.5 text-[15px] text-paper"><input type="checkbox" checked={x.half} onChange={e => setX({ ...x, half: e.target.checked })} /> Half a day</label>
    <Foot busy={busy} ok={x.from && (x.half || x.to >= x.from)} onSave={() => onSave(x)} onClose={onClose} /></div></MoneyModal>;
}

function Message({ was, busy, onSave, onClose }) {
  const [t, setT] = useState(was || '');
  return <MoneyModal title="Message on the payslip" sub="Only for this month." onClose={onClose}><div className="grid grid-cols-2 gap-3"><textarea aria-label="Message" rows={3} maxLength={300} className={`${field} col-span-2`} value={t} onChange={e => setT(e.target.value)} />
    <Foot busy={busy} ok onSave={() => onSave(t.trim())} onClose={onClose} /></div></MoneyModal>;
}
