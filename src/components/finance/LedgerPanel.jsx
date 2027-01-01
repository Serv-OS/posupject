import { useEffect, useState, useCallback, useMemo } from 'react';
import { BookOpen, Plus, X, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { fmtMoney } from '../../lib/money.js';
import SearchSelect from '../SearchSelect.jsx';
import { dayKey } from '../../lib/taskGrouping.js';
import {
  OWNERS, OWNER_LABEL, KINDS, KIND_LABEL, billsFor, statementTotals, owedBack, moneyList, accountLabel,
} from '../../lib/paidFrom.js';
import { signed } from '../../lib/moneyHome.js';
import { canSeeBank } from './BankFeedPanel.jsx';
import { CompanyPick, useCompany } from '../money/shared.jsx';
import { TYPE_ORDER, TYPE_LABEL, trialBalance, journalBalanced, paidFromAccountRow } from '../../lib/ledger.js';

/* The books: accounts with balances, Paid from statements to check off,
 * journals, and the trial balance. Sales, bills, expenses and every bank
 * line post here by themselves (SQL 152, 153); only manual journals are typed
 * on this page. Same rule as the bank feed for who can see it. */

const TABS = [['accounts', 'Accounts'], ['paid_from', 'Paid from'], ['journals', 'Journals'], ['trial', 'Trial balance']];
const thisMonth = () => dayKey(new Date()).slice(0, 7);

export default function LedgerPanel({ profile, onNavigate }) {
  const [tab, setTab] = useState('accounts');
  const [co, setCo] = useCompany();
  const [accounts, setAccounts] = useState([]);
  const [balances, setBalances] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [editAcct, setEditAcct] = useState(null);
  const canWrite = canSeeBank(profile);
  const shownBalances = useMemo(() => balances.filter(b => co === 'all' || b.company === co), [balances, co]);

  const load = useCallback(async () => {
    setLoading(true);
    const [a, b] = await Promise.all([
      supabase.from('ledger_accounts').select('*').order('code'),
      supabase.from('ledger_balances').select('*'),
    ]);
    if (a.error) setErr(a.error.message);
    setAccounts(a.data || []); setBalances(b.data || []); setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!canWrite) return <div className="p-10 text-center text-dim text-sm">The books are private. Ask the owner to switch on bank feed access for you in Users.</div>;

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-5 border-b border-bdr flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2.5">
          <BookOpen size={20} className="text-ember" />
          <div>
            <div className="text-xl font-bold text-paper">The books</div>
            <div className="text-xs text-muted">Every sale, bill and bank line posts here by itself</div>
          </div>
        </div>
        <div className="flex items-center gap-1 flex-wrap">
          <CompanyPick value={co} onChange={setCo} />
          {TABS.map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)}
              className={`px-3.5 py-2 rounded-xl text-sm font-semibold ${tab === k ? 'btn-glass' : 'text-muted hover:text-paper'}`}>{l}</button>
          ))}
        </div>
      </div>
      {err && <div className="mx-6 mt-4 p-3 rounded-xl bg-red-50 text-red-700 text-sm">{err}</div>}
      <div className="flex-1 overflow-y-auto p-6">
        {loading ? <div className="text-center text-dim text-sm">Loading…</div>
          : tab === 'accounts' ? <AccountsTab accounts={accounts} balances={shownBalances} onEdit={setEditAcct} />
          : tab === 'paid_from' ? <PaidFromTab accounts={accounts} profile={profile} onNavigate={onNavigate} onAddAccount={() => setEditAcct({ is_paid_from: true })} onChanged={load} />
          : tab === 'journals' ? <JournalsTab accounts={accounts} profile={profile} co={co} onChanged={load} />
          : <TrialTab accounts={accounts} balances={shownBalances} />}
      </div>
      {editAcct && <AccountModal acct={editAcct} accounts={accounts} onClose={() => setEditAcct(null)} onSaved={() => { setEditAcct(null); load(); }} />}
    </div>
  );
}

const input = "w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper placeholder-dim focus:outline-none focus:border-ember";
const label = "text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block";
const head = "px-5 py-2.5 border-b border-bdr text-[10px] font-mono font-bold uppercase tracking-[0.12em] text-dim";

// ── Accounts ─────────────────────────────────────────────────────────────────
function AccountsTab({ accounts, balances, onEdit }) {
  const bal = useMemo(() => {
    const m = {};
    for (const b of balances) { const x = (m[b.account_id] ||= {}); x[b.currency] = Math.round(((x[b.currency] || 0) + (Number(b.balance) || 0)) * 100) / 100; }
    return m;
  }, [balances]);
  // Show balances the way people read them: money owed shows as a positive number.
  const shown = (a, cur, v) => signed(a.type === 'asset' || a.type === 'expense' ? v : -v, cur);
  return (
    <div className="max-w-4xl mx-auto space-y-4">
      <div className="flex justify-end">
        <button onClick={() => onEdit({})} className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-1.5"><Plus size={15} /> New account</button>
      </div>
      {TYPE_ORDER.map(t => {
        const list = accounts.filter(a => a.type === t);
        if (!list.length) return null;
        return (
          <div key={t} className="glass-card rounded-2xl overflow-hidden">
            <div className={head}>{TYPE_LABEL[t]}</div>
            {list.map(a => (
              <div key={a.id} onClick={() => onEdit(a)}
                className={`px-5 py-2.5 flex items-center gap-3 border-b border-bdr/60 last:border-0 hover:bg-card/50 cursor-pointer ${!a.active ? 'opacity-50' : ''}`}>
                <span className="font-mono text-[11px] text-dim w-12">{a.code}</span>
                <span className="text-sm text-paper flex-1 min-w-0 truncate">{a.name}{a.last4 ? ` ••${a.last4}` : ''}</span>
                {a.is_paid_from && <span className="text-[10px] px-2 py-0.5 rounded-md border border-bdr text-muted">Paid from{a.owner !== 'servos' ? ` · ${OWNER_LABEL[a.owner]}` : ''}</span>}
                <span className="font-mono text-sm text-paper text-right min-w-[110px]">
                  {bal[a.id] ? Object.entries(bal[a.id]).map(([c, v]) => <div key={c}>{shown(a, c, v)}</div>) : <span className="text-dim">0.00</span>}
                </span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function AccountModal({ acct, accounts, onClose, onSaved }) {
  const a = acct || {};
  const paidFrom = !!a.is_paid_from;
  const [f, setF] = useState({
    code: a.code || '', name: a.name || '', type: a.type || 'expense', kind: a.subtype === 'bank' ? 'bank' : a.subtype === 'card' ? 'card' : (a.subtype === 'intercompany' ? 'card' : 'card'),
    owner: a.owner || 'servos', last4: a.last4 || '', currency: a.currency || 'GBP', active: a.active ?? true,
  });
  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  const save = async () => {
    if (!f.name.trim()) { alert('Give it a name'); return; }
    let row;
    if (paidFrom) {
      row = paidFromAccountRow({ ...f, existingCodes: accounts.map(x => x.code), code: a.code });
    } else {
      if (!f.code.trim()) { alert('Give it a code'); return; }
      row = { code: f.code.trim(), name: f.name.trim(), type: f.type, currency: f.currency, active: !!f.active };
    }
    const { error } = a.id
      ? await supabase.from('ledger_accounts').update(row).eq('id', a.id)
      : await supabase.from('ledger_accounts').insert(row);
    if (error) { alert(error.message); return; }
    onSaved();
  };
  const del = async () => {
    if (!confirm(`Delete ${a.name}? Only an account with nothing posted to it can be deleted.`)) return;
    const { error } = await supabase.from('ledger_accounts').delete().eq('id', a.id);
    if (error) { alert(error.message.includes('foreign key') ? 'It has entries posted to it, so it stays. Switch off Active to hide it.' : error.message); return; }
    onSaved();
  };
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="glass-card rounded-2xl w-full max-w-lg" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-bdr flex items-center justify-between">
          <div className="text-base font-bold text-paper">{a.id ? `Edit ${a.name}` : paidFrom ? 'Add a card or bank account' : 'New account'}</div>
          <button onClick={onClose} className="text-muted hover:text-paper"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-3">
          <div><label className={label}>Name</label><input className={input} value={f.name} onChange={e => set('name', e.target.value)} placeholder={paidFrom ? 'POSUP Amex' : 'Hosting'} /></div>
          {paidFrom ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div><label className={label}>What is it</label>
                  <SearchSelect className={input} value={f.kind} onChange={e => set('kind', e.target.value)}>
                    {KINDS.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</SearchSelect></div>
                <div><label className={label}>Whose money</label>
                  <SearchSelect className={input} value={f.owner} onChange={e => set('owner', e.target.value)}>
                    {OWNERS.map(k => <option key={k} value={k}>{OWNER_LABEL[k]}</option>)}</SearchSelect></div>
                <div><label className={label}>Last 4 digits</label><input className={input} value={f.last4} maxLength={4} onChange={e => set('last4', e.target.value.replace(/\D/g, ''))} /></div>
                <div><label className={label}>Currency</label>
                  <SearchSelect className={input} value={f.currency} onChange={e => set('currency', e.target.value)}>
                    {['GBP', 'USD', 'EUR'].map(c => <option key={c} value={c}>{c}</option>)}</SearchSelect></div>
              </div>
              {f.owner !== 'servos' && <div className="text-xs text-muted">Bills paid from this are ServOS costs paid with {OWNER_LABEL[f.owner]}'s money, so the books show them as owed back to {OWNER_LABEL[f.owner]}.</div>}
            </>
          ) : (
            <div className="grid grid-cols-3 gap-3">
              <div><label className={label}>Code</label><input className={input} value={f.code} onChange={e => set('code', e.target.value)} placeholder="6500" disabled={!!a.system_key} /></div>
              <div className="col-span-2"><label className={label}>Type</label>
                <SearchSelect className={input} value={f.type} onChange={e => set('type', e.target.value)} disabled={!!a.system_key}>
                  {TYPE_ORDER.map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</SearchSelect></div>
            </div>
          )}
          <button type="button" onClick={() => set('active', !f.active)} className="flex items-center gap-2 text-sm text-paper">
            <span className={`w-4 h-4 rounded border flex items-center justify-center text-[10px] ${f.active ? 'bg-ember border-ember text-white' : 'border-bdr'}`}>{f.active ? '✓' : ''}</span>Active</button>
          <div className="flex items-center gap-2 pt-1">
            <button onClick={save} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold">Save</button>
            <button onClick={onClose} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button>
            {a.id && !a.system_key && <button onClick={del} className="ml-auto text-red-600 hover:bg-red-50 p-2 rounded-xl"><Trash2 size={16} /></button>}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Paid from: check bills off each statement ─────────────────────────────────
function PaidFromTab({ accounts, profile, onNavigate, onAddAccount, onChanged }) {
  const sources = accounts.filter(a => a.is_paid_from && a.active);
  const [bills, setBills] = useState([]);
  const [sel, setSel] = useState(null);
  const [month, setMonth] = useState(thisMonth());
  const [allMonths, setAllMonths] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data } = await supabase.from('bills')
      .select('id, bill_number, description, status, currency, total, amount_paid, paid_at, paid_from_id, reconciled_at, supplier:inv_suppliers(name)')
      .neq('status', 'void').gt('amount_paid', 0).order('paid_at');
    setBills(data || []);
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!sel && sources.length) setSel(sources[0].id); }, [sources, sel]);

  const owed = owedBack(bills, accounts);
  const rows = sel ? billsFor(bills, sel, allMonths ? '' : month) : [];
  const t = statementTotals(rows);
  const m = (map) => moneyList(map, fmtMoney);
  const noneCount = billsFor(bills, 'none').length;

  const tick = async (b) => {
    setBusy(true);
    const on = !b.reconciled_at;
    await supabase.from('bills').update({ reconciled_at: on ? new Date().toISOString() : null, reconciled_by: on ? profile.id : null }).eq('id', b.id);
    setBusy(false); load();
  };
  const setSource = async (b, id) => {
    setBusy(true);
    await supabase.from('bills').update({ paid_from_id: id || null }).eq('id', b.id);
    setBusy(false); load(); onChanged();
  };

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      {Object.entries(owed).map(([o, map]) => (
        <div key={o} className="glass-card rounded-2xl px-5 py-3 flex items-center gap-3">
          <span className="text-sm text-muted">ServOS owes {OWNER_LABEL[o] || o} for bills paid with its money</span>
          <span className="ml-auto font-mono text-lg font-bold text-paper">{m(map)}</span>
        </div>
      ))}
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-12 md:col-span-4 glass-card rounded-2xl overflow-hidden self-start">
          <div className={head}>Cards and bank accounts</div>
          {sources.map(a => {
            const open = billsFor(bills, a.id).filter(b => !b.reconciled_at).length;
            return (
              <button key={a.id} onClick={() => setSel(a.id)}
                className={`w-full text-left px-5 py-2.5 border-b border-bdr/60 flex items-center gap-2 ${sel === a.id ? 'bg-card' : 'hover:bg-card/50'}`}>
                <span className="text-sm text-paper flex-1 min-w-0 truncate">{accountLabel(a)}</span>
                {open > 0 && <span className="text-[10px] font-mono text-amber-700">{open} to check</span>}
              </button>
            );
          })}
          <button onClick={() => setSel('none')}
            className={`w-full text-left px-5 py-2.5 border-b border-bdr/60 flex items-center gap-2 ${sel === 'none' ? 'bg-card' : 'hover:bg-card/50'}`}>
            <span className="text-sm text-paper flex-1">Not set yet</span>
            {noneCount > 0 && <span className="text-[10px] font-mono text-red-600">{noneCount}</span>}
          </button>
          <button onClick={onAddAccount} className="w-full text-left px-5 py-2.5 text-sm text-ember font-semibold flex items-center gap-1.5"><Plus size={14} /> Add a card or bank account</button>
        </div>

        <div className="col-span-12 md:col-span-8 space-y-3">
          <div className="flex items-center gap-3 flex-wrap">
            <input type="month" className={input + ' !w-44'} value={month} onChange={e => setMonth(e.target.value)} disabled={allMonths} />
            <button type="button" onClick={() => setAllMonths(v => !v)} className="flex items-center gap-2 text-sm text-paper">
              <span className={`w-4 h-4 rounded border flex items-center justify-center text-[10px] ${allMonths ? 'bg-ember border-ember text-white' : 'border-bdr'}`}>{allMonths ? '✓' : ''}</span>All months</button>
          </div>
          <div className="grid grid-cols-3 gap-3">
            {[['Paid', t.paid], ['Seen on a statement', t.ticked], ['Not seen yet', t.open]].map(([k, v]) => (
              <div key={k} className="glass-card rounded-2xl px-4 py-3">
                <div className={label}>{k}</div><div className="font-mono text-base font-bold text-paper">{m(v)}</div>
              </div>
            ))}
          </div>
          <div className="glass-card rounded-2xl overflow-hidden">
            <div className={head + ' grid grid-cols-12 gap-2'}>
              <span className="col-span-1">Seen</span><span className="col-span-2">Paid</span><span className="col-span-5">Bill</span>
              <span className="col-span-2 text-right">Amount</span><span className="col-span-2"></span>
            </div>
            {!rows.length && <div className="p-6 text-center text-dim text-sm">{sel === 'none' ? 'Every paid bill has a card or bank set.' : 'No bills paid from this in that month.'}</div>}
            {rows.map(b => (
              <div key={b.id} className="px-5 py-2.5 grid grid-cols-12 gap-2 items-center border-b border-bdr/60 last:border-0">
                <span className="col-span-1">
                  {sel !== 'none' && (
                    <button disabled={busy} onClick={() => tick(b)} title={b.reconciled_at ? 'Seen on the statement' : 'Check it when you see it on the statement'}
                      className={`w-5 h-5 rounded border-2 flex items-center justify-center text-[11px] ${b.reconciled_at ? 'bg-ember border-ember text-white' : 'border-dim bg-card'}`}>{b.reconciled_at ? '✓' : ''}</button>
                  )}
                </span>
                <span className="col-span-2 text-xs text-muted">{b.paid_at ? new Date(b.paid_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''}</span>
                <button onClick={() => onNavigate?.('bill', b.id)} className="col-span-5 text-left text-sm text-paper truncate hover:underline">
                  {b.supplier?.name || b.description || 'Bill'} <span className="text-dim">#{b.bill_number}</span>
                </button>
                <span className="col-span-2 text-right font-mono text-sm text-paper">{fmtMoney(b.amount_paid, b.currency)}</span>
                <span className="col-span-2">
                  {sel === 'none' && (
                    <SearchSelect className={input + ' !py-1 !text-xs'} value="" onChange={e => setSource(b, e.target.value)}>
                      <option value="">Set paid from…</option>
                      {sources.map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                    </SearchSelect>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Journals ─────────────────────────────────────────────────────────────────
const SOURCE_LABEL = { manual: 'Manual', bill: 'Bill', bill_payment: 'Bill paid', invoice: 'Sale', invoice_payment: 'Sale paid', credit_note: 'Credit note', credit_refund: 'Refund', expense: 'Expense', expense_payment: 'Expense paid', bank: 'Bank', bank_opening: 'Bank at the start', card_payout: 'Card payout', payroll: 'Payroll', payroll_paid: 'Pay sent' };

function JournalsTab({ accounts, profile, co, onChanged }) {
  const [rows, setRows] = useState([]);
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  const byId = useMemo(() => new Map(accounts.map(a => [a.id, a])), [accounts]);
  const load = useCallback(async () => {
    let q = supabase.from('journals').select('*, lines:journal_lines(*)');
    if (co !== 'all') q = q.eq('company', co);
    const { data } = await q.order('date', { ascending: false }).order('number', { ascending: false }).limit(300);
    setRows(data || []);
  }, [co]);
  useEffect(() => { load(); }, [load]);
  const remove = async (j) => {
    if (!confirm(`Delete manual journal ${j.number}?`)) return;
    const { error } = await supabase.from('journals').delete().eq('id', j.id);
    if (error) { alert(error.message); return; }
    load(); onChanged();
  };
  return (
    <div className="max-w-4xl mx-auto space-y-3">
      <div className="flex justify-end">
        <button onClick={() => setAdding(true)} className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-1.5"><Plus size={15} /> Manual journal</button>
      </div>
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className={head + ' grid grid-cols-12 gap-2'}><span className="col-span-1">No.</span><span className="col-span-2">Date</span><span className="col-span-2">From</span><span className="col-span-5">Memo</span><span className="col-span-2 text-right">Amount</span></div>
        {!rows.length && <div className="p-6 text-center text-dim text-sm">Nothing posted yet.</div>}
        {rows.map(j => {
          const amt = (j.lines || []).reduce((s, l) => s + Number(l.debit || 0), 0);
          return (
            <div key={j.id} className="border-b border-bdr/60 last:border-0">
              <button onClick={() => setOpen(open === j.id ? null : j.id)} className="w-full px-5 py-2.5 grid grid-cols-12 gap-2 text-left hover:bg-card/50">
                <span className="col-span-1 font-mono text-xs text-dim">{j.number}</span>
                <span className="col-span-2 text-xs text-muted">{j.date}</span>
                <span className="col-span-2 text-xs text-muted">{SOURCE_LABEL[j.source_type] || j.source_type}</span>
                <span className="col-span-5 text-sm text-paper truncate">{j.memo}</span>
                <span className="col-span-2 text-right font-mono text-sm text-paper">{fmtMoney(amt, j.currency)}</span>
              </button>
              {open === j.id && (
                <div className="px-5 pb-3">
                  {(j.lines || []).sort((a, b) => a.sort - b.sort).map(l => (
                    <div key={l.id} className="grid grid-cols-12 gap-2 text-xs py-1">
                      <span className="col-span-6 text-paper">{byId.get(l.account_id)?.code} {byId.get(l.account_id)?.name}</span>
                      <span className="col-span-3 text-right font-mono">{Number(l.debit) ? fmtMoney(l.debit, j.currency) : ''}</span>
                      <span className="col-span-3 text-right font-mono">{Number(l.credit) ? fmtMoney(l.credit, j.currency) : ''}</span>
                    </div>
                  ))}
                  {j.source_type === 'manual' && <button onClick={() => remove(j)} className="mt-2 text-xs text-red-600 hover:underline">Delete this journal</button>}
                  {j.source_type !== 'manual' && <div className="mt-2 text-[11px] text-dim">Posted by the system. Change the invoice, bill or bank line and this changes with it.</div>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {adding && <JournalModal accounts={accounts} profile={profile} startIn={co === 'US' ? 'US' : 'UK'} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); onChanged(); }} />}
    </div>
  );
}

function JournalModal({ accounts, profile, startIn, onClose, onSaved }) {
  const [date, setDate] = useState(dayKey(new Date()));
  const [memo, setMemo] = useState('');
  const [company, setCompany] = useState(startIn);
  const [currency, setCurrency] = useState(startIn === 'US' ? 'USD' : 'GBP');
  const [lines, setLines] = useState([{ account_id: '', debit: '', credit: '' }, { account_id: '', debit: '', credit: '' }]);
  const setLine = (i, p) => setLines(ls => ls.map((l, j) => j === i ? { ...l, ...p } : l));
  const check = journalBalanced(lines);
  const save = async () => {
    if (!memo.trim()) { alert('Say what it is for'); return; }
    if (!check.ok) { alert(check.reason); return; }
    const { data: j, error } = await supabase.from('journals').insert({ date, memo: memo.trim(), company, currency, source_type: 'manual', created_by: profile.id }).select('id').single();
    if (error) { alert(error.message); return; }
    const { error: e2 } = await supabase.from('journal_lines').insert(check.lines.map((l, i) => ({ ...l, journal_id: j.id, sort: i })));
    if (e2) { await supabase.from('journals').delete().eq('id', j.id); alert(e2.message); return; }
    onSaved();
  };
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="glass-card rounded-2xl w-full max-w-2xl" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-bdr flex items-center justify-between">
          <div className="text-base font-bold text-paper">Manual journal</div>
          <button onClick={onClose} className="text-muted hover:text-paper"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div><label className={label}>Company</label>
              <SearchSelect className={input} value={company} onChange={e => { setCompany(e.target.value); setCurrency(e.target.value === 'US' ? 'USD' : 'GBP'); }}><option value="UK">ServOS UK</option><option value="US">ServOS US</option></SearchSelect></div>
            <div><label className={label}>Date</label><input type="date" className={input} value={date} onChange={e => setDate(e.target.value)} /></div>
            <div className="col-span-2"><label className={label}>What for</label><input className={input} value={memo} onChange={e => setMemo(e.target.value)} placeholder="Opening balances" /></div>
            <div><label className={label}>Currency</label>
              <SearchSelect className={input} value={currency} onChange={e => setCurrency(e.target.value)}>{['GBP', 'USD', 'EUR'].map(c => <option key={c}>{c}</option>)}</SearchSelect></div>
          </div>
          <div className="grid grid-cols-12 gap-2 text-[10px] font-mono font-bold uppercase tracking-[0.12em] text-dim"><span className="col-span-6">Account</span><span className="col-span-3 text-right">Debit</span><span className="col-span-3 text-right">Credit</span></div>
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-12 gap-2">
              <div className="col-span-6">
                <SearchSelect className={input} value={l.account_id} onChange={e => setLine(i, { account_id: e.target.value })}>
                  <option value="">Pick an account…</option>
                  {accounts.filter(a => a.active).map(a => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                </SearchSelect>
              </div>
              <input type="number" className={input + ' col-span-3 text-right'} value={l.debit} onChange={e => setLine(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} />
              <input type="number" className={input + ' col-span-3 text-right'} value={l.credit} onChange={e => setLine(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} />
            </div>
          ))}
          <div className="flex items-center gap-3">
            <button onClick={() => setLines(ls => [...ls, { account_id: '', debit: '', credit: '' }])} className="text-sm text-ember font-semibold flex items-center gap-1"><Plus size={14} /> Line</button>
            <span className={`ml-auto text-xs font-mono ${check.ok ? 'text-emerald-600' : 'text-amber-700'}`}>
              Debits {fmtMoney(check.debit, currency)} · Credits {fmtMoney(check.credit, currency)}{check.ok ? ' · balances' : ''}
            </span>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <button onClick={save} disabled={!check.ok} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50">Post</button>
            <button onClick={onClose} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Trial balance ────────────────────────────────────────────────────────────
function TrialTab({ accounts, balances }) {
  const tb = trialBalance(accounts, balances);
  return (
    <div className="max-w-3xl mx-auto space-y-4">
      {!tb.length && <div className="text-center text-dim text-sm">Nothing posted yet.</div>}
      {tb.map(c => (
        <div key={c.currency} className="glass-card rounded-2xl overflow-hidden">
          <div className={head + ' grid grid-cols-12 gap-2'}><span className="col-span-6">Account ({c.currency})</span><span className="col-span-3 text-right">Debit</span><span className="col-span-3 text-right">Credit</span></div>
          {c.rows.map(r => (
            <div key={r.account.id} className="px-5 py-2 grid grid-cols-12 gap-2 border-b border-bdr/60 text-sm">
              <span className="col-span-6 text-paper"><span className="font-mono text-[11px] text-dim mr-2">{r.account.code}</span>{r.account.name}</span>
              <span className="col-span-3 text-right font-mono">{r.debit ? fmtMoney(r.debit, c.currency) : ''}</span>
              <span className="col-span-3 text-right font-mono">{r.credit ? fmtMoney(r.credit, c.currency) : ''}</span>
            </div>
          ))}
          <div className="px-5 py-2.5 grid grid-cols-12 gap-2 text-sm font-bold">
            <span className="col-span-6 text-paper">Total {c.balanced ? '' : '(does not balance)'}</span>
            <span className="col-span-3 text-right font-mono">{fmtMoney(c.debit, c.currency)}</span>
            <span className="col-span-3 text-right font-mono">{fmtMoney(c.credit, c.currency)}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
