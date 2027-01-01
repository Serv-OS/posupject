import { useCallback, useEffect, useMemo, useState } from 'react';
import { TrendingUp, CreditCard, Receipt, Sparkles, Clock, CheckCircle2, AlertTriangle, HelpCircle, ArrowLeftRight, Landmark, ChevronRight } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { PageTitle, Card, hair, SkeletonList } from '../crm/ui.jsx';
import { fmtMoney } from '../../lib/money.js';
import { dayKey } from '../../lib/taskGrouping.js';
import { matchLine, lineToAccount, undoLine } from '../../lib/bankActions.js';
import { ccy, companyOf, inCompany, sumBy, moneyText, signed, explainLine, paidNotSeen, doneGroups, bankTiles, posupNet, tidyName, day } from '../../lib/moneyHome.js';
import { invoiceBalance } from '../../lib/bankRecon.js';
import { canSeeBank } from '../finance/BankFeedPanel.jsx';
import { CompanyPick, SomethingElse, MoneyModal, useCompany } from './shared.jsx';

const short = (d) => (d ? new Date(day(d) + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const ICON = { investment: TrendingUp, posup: ArrowLeftRight, transfer: ArrowLeftRight, tax: Landmark, loan: Landmark, company_card: CreditCard, new_bill: CreditCard };

/* Money home (Peter's Money plan, 1 Jan 2027): what we have, what needs a
 * person, what is only waiting, and what was done without anyone. */
export default function MoneyHome({ profile, onNavigate, onGo }) {
  const [co, setCo] = useCompany();
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(null);
  const [asking, setAsking] = useState(null);   // the line Something else is open for
  const [showLate, setShowLate] = useState(false);
  const [note, setNote] = useState(null);       // { text, undo }
  const bank = canSeeBank(profile);

  const load = useCallback(async () => {
    const none = Promise.resolve({ data: [] });
    const r = await Promise.all([
      supabase.from('ledger_companies').select('*').order('sort'),
      supabase.from('invoices').select('*, company:companies(name)').in('status', ['sent', 'viewed']).limit(1000),
      supabase.from('invoices').select('id, invoice_number, total, amount_paid, currency, paid_at, due_date, issue_date, paid_into, stripe_paid_sessions, company:companies(name)').eq('status', 'paid').order('paid_at', { ascending: false }).limit(1000),
      supabase.from('bills').select('id, bill_number, total, amount_paid, currency, due_date, issue_date, paid_at, status, description, paid_from_id, reconciled_at, supplier:inv_suppliers(name)').neq('status', 'void').neq('status', 'draft').order('issue_date', { ascending: false }).limit(1000),
      supabase.from('expenses').select('id, expense_number, total, currency, expense_date, description, paid_by, submitter:profiles!expenses_submitter_id_fkey(display_name)').eq('status', 'approved'),
      supabase.from('support_regions').select('code, tax_number'),
      supabase.from('ledger_accounts').select('*').order('code'),
      bank ? supabase.from('ledger_balances').select('*') : none,
      bank ? supabase.from('bank_accounts').select('*') : none,
      bank ? supabase.from('bank_transactions').select('*').eq('reconciled', false).order('booking_date', { ascending: false }).limit(500) : none,
      bank ? supabase.from('bank_transactions').select('*').eq('reconciled', true).order('booking_date', { ascending: false }).limit(1000) : none,
      bank ? supabase.from('card_payout_items').select('invoice_id') : none,
      bank ? supabase.from('ledger_errors').select('*') : none,
    ]);
    const bad = r.find(x => x.error);
    if (bad) { setErr('Could not load everything. ' + bad.error.message); if (!d) setD({ failed: true }); return; }
    const [cos, open, paid, bills, exps, regions, accounts, balances, bankAccounts, lines, done, items, errors] = r.map(x => x.data || []);
    const name = (x) => ({ ...x, company_name: x.company?.name });
    const sup = (x) => ({ ...x, supplier_name: x.supplier?.name || x.submitter?.display_name || x.description });
    setErr('');
    setD({ starts: Object.fromEntries(cos.map(c => [c.code, c.books_start])), open: open.map(name).filter(i => invoiceBalance(i) > 0), paid: paid.map(name), bills: bills.map(sup),
      expenses: exps.filter(e => e.paid_by !== 'company_card').map(sup), regions, accounts, balances, bankAccounts, lines, done, errors,
      linked: new Set(done.filter(t => t.matched_type === 'invoice').map(t => t.matched_id)), payoutIds: new Set(items.map(i => i.invoice_id)) });
  }, [bank]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const v = useMemo(() => {
    if (!d || d.failed) return null;
    const mine = inCompany(co), today = dayKey(new Date());
    const started = (t) => day(t.booking_date) >= (d.starts[companyOf(t)] || '');
    const balances = d.balances.filter(b => co === 'all' || b.company === co);
    const openBills = d.bills.filter(b => ['to_pay', 'partially_paid'].includes(b.status));
    const ctx = { invoices: d.open, paid: d.paid, linked: d.linked, bills: openBills, expenses: d.expenses };
    const seen = paidNotSeen({ paid: d.paid.filter(mine), linked: d.linked, payoutIds: d.payoutIds, starts: d.starts, today });
    const posupIds = new Set(d.accounts.filter(a => a.owner === 'posup').map(a => a.id));
    const taxKeys = d.accounts.find(a => a.system_key === 'vat_output');
    const vat = co === 'US' ? 0 : -d.balances.filter(b => b.account_id === taxKeys?.id && b.company === 'UK').reduce((s, b) => s + Number(b.balance), 0);
    return {
      lines: d.lines.filter(t => mine(t) && started(t) && t.status !== 'pending').map(t => ({ t, x: explainLine(t, ctx) })),
      tiles: bankTiles({ bankAccounts: d.bankAccounts, accounts: d.accounts, balances: d.balances }).filter(b => mine(b)),
      owed: d.open.filter(mine), toPay: openBills.filter(mine), ...seen,
      statement: d.bills.filter(b => mine(b) && posupIds.has(b.paid_from_id) && Number(b.amount_paid) > 0 && !b.reconciled_at && day(b.paid_at) >= (d.starts[companyOf(b)] || '')),
      posup: posupNet(d.accounts, balances), done: doneGroups(d.done.filter(t => mine(t) && started(t))),
      vat: vat > 0 && !d.regions.find(r => r.code === 'UK')?.tax_number ? vat : 0, today,
    };
  }, [d, co]);

  const run = async (key, fn, text, undoId) => {
    setBusy(key); setErr('');
    try { const said = await fn(); setNote({ text: text || said, undo: undoId }); await load(); return true; }
    catch (e) { setErr(e.message); return false; }
    finally { setBusy(null); }
  };
  const press = (t, act) => {
    if (act.do === 'match') return run(t.id, () => matchLine(t, act.type, act.id, profile.id), null, t.id);
    if (act.do === 'account') {
      const a = d.accounts.find(x => x.system_key === act.key);
      return run(t.id, () => lineToAccount(t.id, a?.id), `Booked to ${a?.name}.`, t.id);
    }
    return openFeed(t);
  };
  // Banks and cards opens on this line, with its search already up.
  const openFeed = (t) => { try { sessionStorage.setItem('money.line', t.id); } catch { /* private mode */ } onGo('bank_feed'); };
  const wentToPosup = (i, on) => run(i.id, async () => {
    const { error } = await supabase.from('invoices').update({ paid_into: on ? 'posup' : null }).eq('id', i.id);
    if (error) throw new Error(error.message);
  }, `INV-${i.invoice_number} marked as paid into POSUP.`);

  const head = (
    <div className="flex items-center justify-between gap-4 flex-wrap">
      <PageTitle size={30}>Money</PageTitle>
      <CompanyPick value={co} onChange={setCo} />
    </div>
  );
  const wrap = (body) => <div className="h-full overflow-y-auto"><div className="max-w-[1180px] mx-auto px-4 lg:px-8 py-6 lg:py-8 space-y-7 pb-28 lg:pb-10">{head}{err && <Banner tone="coral" onClose={() => setErr('')}>{err}</Banner>}{body}</div></div>;
  if (!v) return wrap(d?.failed ? null : <SkeletonList rows={4} />);

  const needs = v.lines.length + (v.late.length ? 1 : 0) + (v.vat ? 1 : 0) + (d.errors.length ? 1 : 0) + v.tiles.filter(t => !t.agrees).length;
  const banks = v.tiles.filter(t => !t.card);
  const byCo = [['UK', 'GBP'], ['US', 'USD']].map(([k, c]) => ({ k, c, list: banks.filter(b => b.currency === c) })).filter(x => x.list.length);
  const posupIn = Object.values(v.posup).some(n => n > 0), posupOnlyBack = !posupIn && Object.values(v.posup).some(n => n < 0);
  const overdue = v.toPay.filter(b => b.due_date && day(b.due_date) < v.today);
  const next = v.toPay.map(b => day(b.due_date)).filter(x => x >= v.today).sort()[0];

  return wrap(
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[repeat(4,minmax(0,1fr))] gap-3 lg:gap-4">
        {byCo.map(x => <Tile key={x.k} label={`In the bank, ${x.k}`} value={moneyText(sumBy(x.list, b => b.bank), x.c)} onClick={() => onGo('bank_feed')}
          sub={x.list.every(b => b.agrees) ? 'The books agree' : 'The books do not agree'} tone={x.list.every(b => b.agrees) ? 'ok' : 'bad'} />)}
        <Tile label="Customers owe us" value={moneyText(sumBy(v.owed, invoiceBalance), co === 'US' ? 'USD' : 'GBP')} sub={v.owed.length ? plural(v.owed.length, 'invoice') : 'Nothing outstanding'} onClick={() => onGo('invoices')} />
        {bank ? <Tile label={posupOnlyBack ? 'POSUP holds for us' : 'POSUP has put in'} onClick={() => onGo('posup_account')} sub={d.starts.UK ? `Since ${short(d.starts.UK)}` : ''}
          value={moneyText(posupOnlyBack ? Object.fromEntries(Object.entries(v.posup).map(([c, n]) => [c, -n])) : v.posup, co === 'US' ? 'USD' : 'GBP')} />
          : <Tile label="Bills to pay" value={moneyText(sumBy(v.toPay, b => b.total - (b.amount_paid || 0)))} sub={plural(v.toPay.length, 'bill')} onClick={() => onGo('bills')} />}
      </div>

      {note && <Banner onClose={() => setNote(null)} action={note.undo && ['Undo', () => run('undo', () => undoLine(note.undo), 'Undone. The line is back in your list.')]}>{note.text}</Banner>}

      <section>
        <H count={needs}>Needs you</H>
        <Card>
          {needs === 0 && <Line icon={CheckCircle2} tone="ok" title="Nothing needs you" sub={bank ? 'Every bank line is booked.' : 'Nothing to do here.'} />}
          {v.lines.map(({ t, x }) => (
            <Line key={t.id} icon={ICON[t.ai_match?.kind] || (Number(t.amount) > 0 ? Receipt : x.act ? CreditCard : HelpCircle)} title={tidyName(t.payee || t.description)} ai={!!t.ai_match} sub={x.why}
              amount={signed(t.amount, ccy(t))} when={`${Number(t.amount) > 0 ? 'In' : 'Out'}, ${short(t.booking_date)}`}>
              {x.act && <Go disabled={!!busy} onClick={() => press(t, x.act)}>{busy === t.id ? 'Booking…' : x.act.label}</Go>}
              <Plain disabled={!!busy} onClick={() => setAsking(t)}>{x.act ? 'Something else' : 'Say what it was'}</Plain>
            </Line>
          ))}
          {v.late.length > 0 && <Line icon={AlertTriangle} tone="warn" title={`${plural(v.late.length, 'payment')} never reached the bank`} sub="Marked paid over 10 days ago. Did the money go to POSUP?" amount={moneyText(sumBy(v.late, i => i.amount_paid || i.total))}>
            <Plain onClick={() => setShowLate(true)}>Look at them</Plain></Line>}
          {v.tiles.filter(t => !t.agrees).map(t => <Line key={t.id} icon={AlertTriangle} tone="warn" title={`${t.name} and the books do not agree`} sub={`The bank says ${signed(t.bank, t.currency)}, the books say ${signed(t.books, t.currency)}. Refresh the feed first.`} amount={signed(t.bank - t.books, t.currency)}>
            <Plain onClick={() => onGo('bank_feed')}>Open the feed</Plain></Line>)}
          {v.vat > 0 && <Line icon={AlertTriangle} tone="warn" title="VAT is being charged with no VAT number" sub="ServOS UK has no VAT number yet. Ask your accountant, or add the number when it arrives." amount={fmtMoney(v.vat)} when="On invoices so far">
            <Plain onClick={() => onGo('settings')}>Add the number</Plain></Line>}
          {d.errors.length > 0 && <Line icon={AlertTriangle} tone="warn" title={`${plural(d.errors.length, 'item')} did not reach the books`} sub={d.errors[0].message} />}
        </Card>
      </section>

      <div className="grid lg:grid-cols-2 gap-7 lg:gap-5">
        <section>
          <H>Waiting, nothing to do</H>
          <Card>
            {v.owed.length > 0 && <Line icon={Clock} tone="wait" title="Customers" sub={`${plural(v.owed.length, 'invoice')} sent, not paid yet`} amount={moneyText(sumBy(v.owed, invoiceBalance))} onClick={() => onGo('invoices')} />}
            {v.toPay.length > 0 && <Line icon={Clock} tone={overdue.length ? 'warn' : 'wait'} title="Bills to pay" sub={overdue.length ? `${overdue.length} overdue` : next ? `${plural(v.toPay.length, 'bill')}, next due ${short(next)}` : plural(v.toPay.length, 'bill')} amount={moneyText(sumBy(v.toPay, b => b.total - (b.amount_paid || 0)))} onClick={() => onGo('what_i_owe')} />}
            {bank && v.fresh.length > 0 && <Line icon={Clock} tone="wait" title="On its way to the bank" sub={`${plural(v.fresh.length, 'invoice')} just paid`} amount={moneyText(sumBy(v.fresh, i => i.amount_paid || i.total))} />}
            {v.statement.length > 0 && <Line icon={Clock} tone="wait" title="Paid on POSUP cards" sub={`${plural(v.statement.length, 'bill')} booked. Waiting for the statement`} amount={moneyText(sumBy(v.statement, b => b.amount_paid))} onClick={() => onGo('posup_account')} />}
            {!v.owed.length && !v.toPay.length && !v.statement.length && !(bank && v.fresh.length) && <Line icon={CheckCircle2} tone="ok" title="Nothing waiting" />}
          </Card>
        </section>
        {bank && <section>
          <H>Done for you</H>
          <Card>
            {v.done.map(g => <Line key={g.title} icon={CheckCircle2} tone="ok" title={g.title} sub={g.sub} amount={moneyText(g.money)} when={`Last ${short(g.last)}`} onClick={() => onGo('bank_feed')} />)}
            {!v.done.length && <Line icon={Sparkles} title="Nothing yet" sub="Exact payments are matched here without you, every half hour." />}
          </Card>
        </section>}
      </div>

      {asking && <SomethingElse t={asking} accounts={d.accounts} onClose={() => setAsking(null)} onFind={() => openFeed(asking)} onBill={() => openFeed(asking)}
        onPick={async (id, keep) => { const t = asking; if (await run(t.id, () => lineToAccount(t.id, id, keep), `Booked to ${d.accounts.find(a => a.id === id)?.name}.`, t.id)) setAsking(null); }} />}
      {showLate && <MoneyModal title="Paid, but never in the bank" sub="If the money landed in POSUP's bank, say so and it is counted as money POSUP holds for ServOS." onClose={() => setShowLate(false)}>
        <Card panel>
          {v.late.map(i => <div key={i.id} className="px-4 py-3 flex items-center gap-3 border-b last:border-0 flex-wrap" style={hair}>
            <button className="flex-1 min-w-[140px] text-left" onClick={() => onNavigate('invoice', i.id)}><span className="block text-[15px] font-semibold text-paper">INV-{i.invoice_number}</span><span className="block text-[13px] text-muted">{i.company_name || 'No customer'}, paid {short(i.paid_at || i.issue_date)}</span></button>
            <span className="text-[15px] font-semibold text-paper tabular-nums">{fmtMoney(i.amount_paid || i.total, ccy(i))}</span>
            <Plain disabled={!!busy} onClick={() => wentToPosup(i, true)}>{busy === i.id ? 'Saving…' : 'It went to POSUP'}</Plain>
          </div>)}
          {!v.late.length && <div className="p-5 text-center text-[14px] text-muted">All sorted.</div>}
        </Card>
      </MoneyModal>}
    </>
  );
}

function H({ children, count }) {
  return <h2 className="text-[19px] font-bold text-paper mb-3 flex items-center gap-2.5">{children}{count > 0 && <span className="text-[13px] font-bold rounded-full px-2.5 py-0.5" style={{ background: 'rgb(var(--c-text))', color: 'var(--on-accent)' }}>{count}</span>}</h2>;
}
function Tile({ label, value, sub, tone, onClick }) {
  const two = value.includes(' and ');
  return (
    <button onClick={onClick} className="text-left rounded-[16px] border p-4 lg:p-5 transition hover:brightness-[.99] min-w-0" style={{ background: 'var(--card-bg)', borderColor: 'var(--bdr)', boxShadow: 'var(--shadow-card)' }}>
      <div className="text-[14px] font-medium text-muted">{label}</div>
      <div className={`font-bold text-paper tabular-nums mt-1 leading-tight ${two ? 'text-[18px] lg:text-[21px]' : 'text-[20px] lg:text-[29px]'}`}>{two ? value.split(' and ').map(x => <div key={x}>{x}</div>) : value}</div>
      <div className="text-[13px] mt-1.5 flex items-center gap-1.5" style={{ color: tone === 'bad' ? 'rgb(var(--c-coral-deep))' : tone === 'ok' ? 'rgb(var(--c-primary-deep))' : 'rgb(var(--c-muted))' }}>
        {tone === 'ok' && <CheckCircle2 size={14} />}{tone === 'bad' && <AlertTriangle size={14} />}{sub}</div>
    </button>
  );
}
const TONE = { ok: 'rgb(var(--c-primary-deep))', warn: 'rgb(var(--c-amber-deep))', wait: 'rgb(var(--c-amber-deep))' };
function Line({ icon: Icon, tone, title, sub, ai, amount, when, children, onClick }) {
  const body = (
    <>
      <span className="w-10 h-10 rounded-[11px] flex items-center justify-center shrink-0" style={{ background: 'var(--ink-soft)', color: TONE[tone] || 'rgb(var(--c-text))' }}><Icon size={19} strokeWidth={1.9} /></span>
      <span className="flex-1 min-w-0"><span className="block text-[16px] font-semibold text-paper leading-snug">{title}</span>
        {sub && <span className="block text-[14px] text-muted leading-snug mt-0.5">{ai && <Sparkles size={13} className="text-uv inline -mt-0.5 mr-1" aria-label="AI" />}{sub}</span>}</span>
      {amount && <span className="text-right shrink-0"><span className="block text-[16px] font-semibold text-paper tabular-nums">{amount}</span>{when && <span className="block text-[13px] text-dim">{when}</span>}</span>}
      {onClick && <ChevronRight size={17} className="text-dim shrink-0" />}
    </>
  );
  const cls = 'w-full px-4 lg:px-5 py-4 flex items-center gap-x-3 sm:gap-x-4 gap-y-3 max-sm:!flex-wrap border-b last:border-0 text-left';
  if (onClick) return <button onClick={onClick} className={`${cls.replace('max-sm:!flex-wrap ', '')} hover:bg-card transition`} style={hair}>{body}</button>;
  return <div className={cls} style={hair}>{body}{children && <span className="flex gap-2 w-full sm:w-auto pl-[52px] max-sm:pt-3 sm:pl-0 shrink-0 flex-wrap">{children}</span>}</div>;
}
function Go({ children, onClick, disabled }) {
  return <button onClick={onClick} disabled={disabled} className="min-h-[42px] px-4 rounded-[10px] text-[14px] font-semibold disabled:opacity-50 transition hover:brightness-105" style={{ background: 'rgb(var(--c-primary))', color: 'rgb(var(--c-ink))' }}>{children}</button>;
}
function Plain({ children, onClick, disabled }) {
  return <button onClick={onClick} disabled={disabled} className="min-h-[42px] px-4 rounded-[10px] border text-[14px] font-semibold text-paper disabled:opacity-50 transition hover:bg-card" style={{ borderColor: 'rgb(var(--c-text) / .18)', background: 'var(--surface-solid)' }}>{children}</button>;
}
function Banner({ children, tone, onClose, action }) {
  return (
    <div role="status" className="rounded-[14px] border px-4 py-3 flex items-center gap-3 text-[15px] text-paper" style={{ background: tone === 'coral' ? 'rgb(var(--c-coral) / .1)' : 'rgb(var(--c-primary) / .12)', borderColor: tone === 'coral' ? 'rgb(var(--c-coral) / .3)' : 'rgb(var(--c-primary) / .35)' }}>
      <span className="flex-1">{children}</span>
      {action && <button onClick={action[1]} className="font-semibold underline underline-offset-2">{action[0]}</button>}
      <button onClick={onClose} className="text-muted hover:text-paper text-[14px]">Close</button>
    </div>
  );
}
