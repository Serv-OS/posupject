import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { BarChart3, ArrowUpDown } from 'lucide-react';
import { invStatus } from './InvoicesPanel.jsx';
import { fmtMoney, CURRENCIES } from '../../lib/money';
import { balanceDue, amountPaid, creditUse } from '../../lib/creditNotes';
import { toDayISO } from '../../lib/day';
import SearchSelect from '../SearchSelect.jsx';

// ── date helpers ────────────────────────────────────────────────────────────
const iso = (d) => toDayISO(d);
const monthKey = (dstr) => (dstr || '').slice(0, 7);           // 'YYYY-MM'
const monthLabel = (key) => { const [y, m] = key.split('-'); return new Date(+y, +m - 1, 1).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }); };
const startOfMonth = (d) => { const x = new Date(d); x.setDate(1); x.setHours(0, 0, 0, 0); return x; };
const addMonths = (d, n) => { const x = new Date(d); x.setMonth(x.getMonth() + n); return x; };
const inRange = (dstr, from, to) => { const d = (dstr || '').slice(0, 10); return !!d && d >= from && d <= to; };
const acctDate = (i) => (i.issue_date || i.created_at || '').slice(0, 10);   // when invoiced
const billed = (i) => Number(i.total || 0);
// Still outstanding: total less payments less issued credit notes less credit
// applied from other invoices, never below 0.
const owed = (i) => balanceDue(i);
const creditAmt = (c) => Number(c.total || 0);
// Cash only. Credit applied from another invoice's credit note is neither
// revenue nor cash: Invoiced keeps the invoice's full total (the credit note
// that gave the credit already came off Invoiced where it was issued), and
// Collected counts what was actually paid, so a 1,000 invoice settled by 224
// of credit and 776 in cash collects 776.
const collectedAmt = (i) => amountPaid(i);
// Money handed back on a credit note, taken off Collected in the period it was
// refunded: a March payment refunded in April still counts in March, and April
// shows the money going back out. Only what was refunded: credit used on
// another invoice never left the business.
const refundAmt = (c) => creditUse(c).refunded;
const isRefunded = (c) => !!c.refunded_at && refundAmt(c) > 0;

// ── tiny UI atoms (match the codebase idiom) ────────────────────────────────
function Stat({ label, value, tone, sub }) {
  const color = tone === 'good' ? 'text-emerald-600' : tone === 'bad' ? 'text-red-600' : tone === 'accent' ? 'text-ember' : 'text-paper';
  return (
    <div className="glass-card rounded-2xl p-4">
      <div className="text-[10px] font-mono font-bold uppercase tracking-[0.14em] text-dim mb-1">{label}</div>
      <div className={`text-2xl font-bold tabular-nums ${color}`}>{value}</div>
      {sub && <div className="text-[11px] text-muted mt-0.5">{sub}</div>}
    </div>
  );
}

const PRESETS = [
  ['This month', () => { const n = new Date(); return [iso(startOfMonth(n)), iso(n)]; }],
  ['Last month', () => { const n = new Date(); const s = startOfMonth(addMonths(n, -1)); const e = new Date(startOfMonth(n).getTime() - 86400000); return [iso(s), iso(e)]; }],
  ['This quarter', () => { const n = new Date(); const q = Math.floor(n.getMonth() / 3) * 3; return [iso(new Date(n.getFullYear(), q, 1)), iso(n)]; }],
  ['YTD', () => { const n = new Date(); return [iso(new Date(n.getFullYear(), 0, 1)), iso(n)]; }],
  ['Last 12m', () => { const n = new Date(); return [iso(startOfMonth(addMonths(n, -11))), iso(n)]; }],
];

export default function ReportsPanel({ profile, onNavigate }) {
  const [cur, setCur] = useState('GBP');   // currency lens — every figure below is per-currency, never mixed
  const [invoices, setInvoices] = useState([]);
  const [credits, setCredits] = useState([]);   // issued credit notes
  const [companies, setCompanies] = useState([]);
  const [out, setOut] = useState([]);          // money-out rows (paid bills + expenses)
  const [hasOut, setHasOut] = useState(false);
  const [bills, setBills] = useState([]);      // full bills for the Money-out report
  const [billCats, setBillCats] = useState([]);
  const [view, setView] = useState('in');      // 'in' = invoicing, 'out' = bills
  const [loading, setLoading] = useState(true);
  const [companyId, setCompanyId] = useState('');
  const [sort, setSort] = useState({ key: 'invoiced', dir: 'desc' });
  const n0 = new Date();
  const [from, setFrom] = useState(() => iso(startOfMonth(addMonths(n0, -11))));
  const [to, setTo] = useState(() => iso(n0));

  useEffect(() => { (async () => {
    setLoading(true);
    const INV_COLS = 'id, invoice_number, total, amount_paid, currency, status, paid_at, due_date, issue_date, created_at, company_id, location_id, company:companies(name), location:locations(name)';
    const CN_COLS = 'id, invoice_id, total, currency, status, issue_date, refund_status, refund_due, refunded_at';
    const [invA, co, cnA] = await Promise.all([
      supabase.from('invoices').select(`${INV_COLS}, amount_credited, amount_allocated`).order('issue_date', { ascending: false }),
      supabase.from('companies').select('id, name').order('name'),
      supabase.from('credit_notes').select(`${CN_COLS}, amount_allocated, refunded_amount`).eq('status', 'issued'),
    ]);
    // Guarded like money-out below: until the credit allocations migration is
    // applied amount_allocated and refunded_amount do not exist, and until the
    // credit notes one amount_credited does not either, and the whole select
    // would fail. Each step falls back to the columns before it, so the report
    // still loads with what the database has.
    let inv = invA;
    if (inv.error) inv = await supabase.from('invoices').select(`${INV_COLS}, amount_credited`).order('issue_date', { ascending: false });
    if (inv.error) inv = await supabase.from('invoices').select(INV_COLS).order('issue_date', { ascending: false });
    const cn = cnA.error ? await supabase.from('credit_notes').select(CN_COLS).eq('status', 'issued') : cnA;
    setInvoices(inv.data || []);
    setCompanies(co.data || []);
    setCredits(cn.error ? [] : (cn.data || []));
    // Money-out (bills + expenses) only exists on the finance module. Query
    // guarded — the table simply won't exist on the construction CRMs.
    const rows = []; let exists = false;
    for (const t of ['bills', 'expenses']) {
      const r = await supabase.from(t).select('total, amount_paid, currency, status, paid_at, company_id').eq('status', 'paid');
      if (!r.error) { exists = true; if (r.data) rows.push(...r.data); }
    }
    setOut(rows); setHasOut(exists);
    const b = await supabase.from('bills').select('*, supplier:inv_suppliers(name), company:companies(name)');
    if (!b.error) setBills(b.data || []);
    const ec = await supabase.from('expense_categories').select('id, label');
    if (!ec.error) setBillCats(ec.data || []);
    setLoading(false);
  })(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const live = useMemo(() => invoices.filter(i => !['draft', 'void'].includes(i.status) && (i.currency || 'GBP') === cur), [invoices, cur]);
  const scoped = useMemo(() => live.filter(i => !companyId || i.company_id === companyId), [live, companyId]);
  const outScoped = useMemo(() => out.filter(o => (o.currency || 'GBP') === cur).filter(o => !companyId || o.company_id === companyId), [out, cur, companyId]);
  // Issued credit notes, in the currency lens, against invoices that still
  // count. A credit on an invoice later voided is left out: the invoice is
  // already gone from the figures, so taking the credit off too would count
  // it twice. Each note takes its invoice's company, so the per company table
  // and the company filter match the invoices they reduce.
  const liveById = useMemo(() => new Map(live.map(i => [i.id, i])), [live]);
  const creditsLive = useMemo(() => credits
    .filter(c => (c.currency || 'GBP') === cur && liveById.has(c.invoice_id))
    .map(c => ({ ...c, company_id: liveById.get(c.invoice_id).company_id, company: liveById.get(c.invoice_id).company })),
  [credits, cur, liveById]);
  const creditsScoped = useMemo(() => creditsLive.filter(c => !companyId || c.company_id === companyId), [creditsLive, companyId]);

  // ── period + point-in-time roll-ups ──
  // Invoiced is net of credit notes, each taken off in the period of its own
  // issue date (a March credit on a January invoice reduces March).
  const creditedPeriod = creditsScoped.filter(c => inRange(c.issue_date, from, to)).reduce((s, c) => s + creditAmt(c), 0);
  const invoicedPeriod = scoped.filter(i => inRange(acctDate(i), from, to)).reduce((s, i) => s + billed(i), 0) - creditedPeriod;
  const refundedPeriod = creditsScoped.filter(c => isRefunded(c) && inRange(c.refunded_at, from, to)).reduce((s, c) => s + refundAmt(c), 0);
  const collectedPeriod = scoped.filter(i => i.paid_at && inRange(i.paid_at, from, to)).reduce((s, i) => s + collectedAmt(i), 0) - refundedPeriod;
  const outPeriod = outScoped.filter(o => o.paid_at && inRange(o.paid_at, from, to)).reduce((s, o) => s + Number(o.amount_paid ?? o.total ?? 0), 0);
  const outstandingNow = scoped.filter(i => ['sent', 'viewed'].includes(i.status)).reduce((s, i) => s + owed(i), 0);
  const overdueNow = scoped.filter(i => invStatus(i) === 'overdue').reduce((s, i) => s + owed(i), 0);

  // ── monthly series (invoiced vs collected [vs out]) across the range ──
  const months = useMemo(() => {
    const keys = []; let d = startOfMonth(new Date(from));
    const end = startOfMonth(new Date(to));
    while (d <= end && keys.length < 60) { keys.push(iso(d).slice(0, 7)); d = addMonths(d, 1); }
    return keys;
  }, [from, to]);
  const series = useMemo(() => months.map(mk => ({
    key: mk,
    invoiced: scoped.filter(i => monthKey(acctDate(i)) === mk).reduce((s, i) => s + billed(i), 0)
      - creditsScoped.filter(c => monthKey(c.issue_date) === mk).reduce((s, c) => s + creditAmt(c), 0),
    collected: scoped.filter(i => i.paid_at && monthKey(i.paid_at) === mk).reduce((s, i) => s + collectedAmt(i), 0)
      - creditsScoped.filter(c => isRefunded(c) && monthKey(c.refunded_at) === mk).reduce((s, c) => s + refundAmt(c), 0),
    out: outScoped.filter(o => o.paid_at && monthKey(o.paid_at) === mk).reduce((s, o) => s + Number(o.amount_paid ?? o.total ?? 0), 0),
  })), [months, scoped, outScoped, creditsScoped]);
  const seriesMax = Math.max(1, ...series.map(m => Math.max(m.invoiced, m.collected)));

  // ── per-company breakdown ──
  const byCompany = useMemo(() => {
    const map = new Map();
    const bump = (id, name, patch) => {
      const cur = map.get(id) || { id, name: name || 'No company', invoiced: 0, collected: 0, outstanding: 0, overdue: 0 };
      map.set(id, { ...cur, ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, cur[k] + v])) });
    };
    for (const i of live) {
      if (companyId && i.company_id !== companyId) continue;
      const id = i.company_id || '—'; const name = i.company?.name;
      if (inRange(acctDate(i), from, to)) bump(id, name, { invoiced: billed(i) });
      if (i.paid_at && inRange(i.paid_at, from, to)) bump(id, name, { collected: collectedAmt(i) });
      if (['sent', 'viewed'].includes(i.status)) bump(id, name, { outstanding: owed(i) });
      if (invStatus(i) === 'overdue') bump(id, name, { overdue: owed(i) });
    }
    for (const c of creditsLive) {
      if (companyId && c.company_id !== companyId) continue;
      // '\u2014' is the same key as the no company row the invoices use above.
      if (inRange(c.issue_date, from, to)) bump(c.company_id || '\u2014', c.company?.name, { invoiced: -creditAmt(c) });
      if (isRefunded(c) && inRange(c.refunded_at, from, to)) bump(c.company_id || '\u2014', c.company?.name, { collected: -refundAmt(c) });
    }
    const rows = [...map.values()].filter(r => r.invoiced || r.collected || r.outstanding);
    const dir = sort.dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => sort.key === 'name' ? a.name.localeCompare(b.name) * dir : (a[sort.key] - b[sort.key]) * dir);
    return rows;
  }, [live, creditsLive, companyId, from, to, sort]);

  // ── aged debtors (as of today) ──
  const aged = useMemo(() => {
    const buckets = [['Not due', 0], ['1–30', 0], ['31–60', 0], ['61–90', 0], ['90+', 0]];
    const today = iso(new Date());
    for (const i of scoped) {
      if (!['sent', 'viewed'].includes(i.status)) continue;
      const amt = owed(i); if (amt <= 0) continue;
      const due = (i.due_date || '').slice(0, 10);
      let idx = 0;
      if (due && due < today) {
        const days = Math.floor((new Date(today) - new Date(due)) / 86400000);
        idx = days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : 4;
      }
      buckets[idx][1] += amt;
    }
    return buckets;
  }, [scoped]);
  const agedMax = Math.max(1, ...aged.map(b => b[1]));

  const applyPreset = (fn) => { const [f, t] = fn(); setFrom(f); setTo(t); };
  const sortBy = (key) => setSort(s => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }));
  const input = "px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper focus:outline-none focus:border-ember";
  const th = (key, label, align = 'right') => (
    <th onClick={() => sortBy(key)} className={`px-3 py-2 text-${align} cursor-pointer select-none hover:text-paper ${sort.key === key ? 'text-ember' : ''}`}>
      <span className="inline-flex items-center gap-1">{label}{sort.key === key && <ArrowUpDown size={10} />}</span>
    </th>
  );

  return (
    <div className="h-full flex flex-col overflow-y-auto">
      <div className="px-6 py-5 border-b border-bdr flex items-center gap-2.5 flex-wrap">
        <BarChart3 size={20} className="text-ember" />
        <div>
          <div className="text-xl font-bold text-paper">Reports</div>
          <div className="text-xs text-muted">{view === 'out' ? 'Bills — what you owe, have paid, and to whom' : "Invoicing & cash flow — what you're taking, have taken, and who owes"}</div>
        </div>
        <div className="ml-auto flex items-center gap-1">
          {CURRENCIES.map(c => (
            <button key={c} onClick={() => setCur(c)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-xl transition ${cur === c ? 'bg-ember text-white' : 'bg-card text-muted hover:text-paper'}`}>{c === 'USD' ? '$ USD' : '£ GBP'}</button>
          ))}
        </div>
        {hasOut && (
          <div className="flex items-center gap-1">
            <button onClick={() => setView('in')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-xl transition ${view === 'in' ? 'bg-ember text-white' : 'bg-card text-muted hover:text-paper'}`}>Money in</button>
            <button onClick={() => setView('out')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-xl transition ${view === 'out' ? 'bg-ember text-white' : 'bg-card text-muted hover:text-paper'}`}>Money out — bills</button>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="px-6 pt-4">
        <div className="glass-card rounded-2xl p-4 flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            {PRESETS.map(([lbl, fn]) => (
              <button key={lbl} onClick={() => applyPreset(fn)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-muted hover:text-paper hover:bg-card transition">{lbl}</button>
            ))}
          </div>
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            <input type="date" className={input + ' !py-1.5 text-xs'} value={from} onChange={e => setFrom(e.target.value)} />
            <span className="text-dim text-xs">→</span>
            <input type="date" className={input + ' !py-1.5 text-xs'} value={to} onChange={e => setTo(e.target.value)} />
            <SearchSelect className={input + ' !py-1.5 text-xs'} value={companyId} onChange={e => setCompanyId(e.target.value)}>
              <option value="">All companies</option>
              {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </SearchSelect>
          </div>
        </div>
      </div>

      {loading ? <div className="p-10 text-center text-dim text-sm">Loading…</div> : view === 'out' ? (
        <BillsOutReport bills={bills} cats={billCats} from={from} to={to} companyId={companyId} cur={cur} />
      ) : (
      <div className="px-6 py-4 space-y-4">
        {/* KPI row */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Stat label="Invoiced (period)" value={fmtMoney(invoicedPeriod, cur)} tone="accent"
            sub={creditedPeriod > 0 ? `${from} → ${to}, less ${fmtMoney(creditedPeriod, cur)} credit notes` : `${from} → ${to}`} />
          <Stat label="Collected (period)" value={fmtMoney(collectedPeriod, cur)} tone="good"
            sub={refundedPeriod > 0 ? `Payments received, less ${fmtMoney(refundedPeriod, cur)} refunded` : 'Payments received'} />
          <Stat label="Outstanding (now)" value={fmtMoney(outstandingNow, cur)} sub="Sent, not yet paid, less credit" />
          <Stat label="Overdue (now)" value={fmtMoney(overdueNow, cur)} tone="bad" sub="Past due date" />
        </div>
        {hasOut && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <Stat label="Money out (period)" value={fmtMoney(outPeriod, cur)} tone="bad" sub="Bills + expenses paid" />
            <Stat label="Net cash flow (period)" value={fmtMoney(collectedPeriod - outPeriod, cur)} tone={collectedPeriod - outPeriod >= 0 ? 'good' : 'bad'} sub="Collected − paid out" />
          </div>
        )}

        {/* Revenue over time */}
        <div className="glass-card rounded-2xl p-5">
          <div className="flex items-center gap-3 mb-4">
            <h3 className="text-[13px] font-bold text-paper">Revenue over time</h3>
            <div className="flex items-center gap-3 ml-auto text-[11px] text-muted">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-ember/70" /> Invoiced</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> Collected</span>
              {hasOut && <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-red-400" /> Paid out</span>}
            </div>
          </div>
          <div className="flex items-end gap-2 h-40 overflow-x-auto">
            {series.map(m => (
              <div key={m.key} className="flex-1 min-w-[26px] flex flex-col items-center gap-1" title={`${monthLabel(m.key)}\nInvoiced ${fmtMoney(m.invoiced, cur)}\nCollected ${fmtMoney(m.collected, cur)}${hasOut ? `\nPaid out ${fmtMoney(m.out, cur)}` : ''}`}>
                <div className="w-full flex items-end justify-center gap-0.5 h-full">
                  {/* A month whose credit notes outweigh what it invoiced nets below 0:
                      no bar, rather than a negative height the browser throws away. */}
                  <div className="w-1/3 rounded-t bg-ember/70" style={{ height: `${(Math.max(0, m.invoiced) / seriesMax) * 100}%`, minHeight: m.invoiced > 0 ? 2 : 0 }} />
                  <div className="w-1/3 rounded-t bg-emerald-500" style={{ height: `${(Math.max(0, m.collected) / seriesMax) * 100}%`, minHeight: m.collected > 0 ? 2 : 0 }} />
                  {hasOut && <div className="w-1/3 rounded-t bg-red-400/80" style={{ height: `${(m.out / seriesMax) * 100}%`, minHeight: m.out ? 2 : 0 }} />}
                </div>
                <div className="text-[9px] text-dim font-mono whitespace-nowrap">{monthLabel(m.key)}</div>
              </div>
            ))}
            {series.length === 0 && <div className="text-dim text-sm italic m-auto">No data in range.</div>}
          </div>
        </div>

        {/* Per-company breakdown */}
        <div className="glass-card rounded-2xl overflow-hidden">
          <div className="px-5 py-3 border-b border-bdr flex items-center gap-2">
            <h3 className="text-[13px] font-bold text-paper">Per company</h3>
            <span className="text-xs text-dim font-mono">({byCompany.length})</span>
            <span className="text-[11px] text-dim ml-2">invoiced &amp; collected in period · outstanding &amp; overdue now</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="text-[10px] font-mono font-bold uppercase tracking-[0.12em] text-dim border-b border-bdr">
                  {th('name', 'Company', 'left')}{th('invoiced', 'Invoiced')}{th('collected', 'Collected')}{th('outstanding', 'Outstanding')}{th('overdue', 'Overdue')}
                </tr>
              </thead>
              <tbody>
                {byCompany.map(r => (
                  <tr key={r.id} onClick={() => r.id !== '—' && onNavigate?.('company', r.id)}
                    className="border-b border-bdr/60 hover:bg-card/50 cursor-pointer">
                    <td className="px-3 py-2 text-paper font-medium">{r.name}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(r.invoiced, cur)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-emerald-600">{fmtMoney(r.collected, cur)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(r.outstanding, cur)}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${r.overdue > 0 ? 'text-red-600 font-semibold' : 'text-dim'}`}>{fmtMoney(r.overdue, cur)}</td>
                  </tr>
                ))}
                {byCompany.length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-dim text-sm italic">No activity in range.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        {/* Aged debtors */}
        <div className="glass-card rounded-2xl p-5">
          <h3 className="text-[13px] font-bold text-paper mb-1">Aged debtors</h3>
          <div className="text-[11px] text-dim mb-4">Unpaid balance by how long it's been due (as of today)</div>
          <div className="space-y-2.5">
            {aged.map(([lbl, amt]) => (
              <div key={lbl} className="flex items-center gap-3">
                <div className="w-16 text-xs text-muted font-mono shrink-0">{lbl}</div>
                <div className="flex-1 h-3.5 rounded bg-card overflow-hidden">
                  <div className={`h-full rounded ${lbl === 'Not due' ? 'bg-ember/50' : lbl === '90+' ? 'bg-red-500' : 'bg-amber-400'}`} style={{ width: `${(amt / agedMax) * 100}%` }} />
                </div>
                <div className="w-24 text-right text-sm tabular-nums text-paper shrink-0">{fmtMoney(amt, cur)}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
      )}
    </div>
  );
}


// ── Money out: the bills report — billed vs paid, aging, suppliers, categories ──
function BillsOutReport({ bills, cats, from, to, companyId, cur }) {
  const acct = (b) => (b.issue_date || b.created_at || '').slice(0, 10);
  const owedB = (b) => Math.max(0, Number(b.total || 0) - Number(b.amount_paid || 0));
  const paidAmt = (b) => Number(b.amount_paid ?? b.total ?? 0);
  const today = iso(new Date());

  const live = bills.filter(b => b.status !== 'void' && (b.currency || 'GBP') === cur).filter(b => !companyId || b.company_id === companyId);
  const unpaid = live.filter(b => b.status !== 'paid' && owedB(b) > 0);
  const billName = (b) => b.supplier?.name || b.company?.name || b.description || 'Untitled bill';

  const billedPeriod = live.filter(b => inRange(acct(b), from, to)).reduce((s, b) => s + Number(b.total || 0), 0);
  const paidPeriod = live.filter(b => b.paid_at && inRange(b.paid_at, from, to)).reduce((s, b) => s + paidAmt(b), 0);
  const toPayNow = unpaid.reduce((s, b) => s + owedB(b), 0);
  const overdueNow = unpaid.filter(b => b.due_date && (b.due_date || '').slice(0, 10) < today).reduce((s, b) => s + owedB(b), 0);

  // Monthly billed vs paid across the range
  const months = (() => { const keys = []; let d = startOfMonth(new Date(from)); const end = startOfMonth(new Date(to));
    while (d <= end && keys.length < 60) { keys.push(iso(d).slice(0, 7)); d = addMonths(d, 1); } return keys; })();
  const series = months.map(mk => ({
    key: mk,
    billed: live.filter(b => monthKey(acct(b)) === mk).reduce((s, b) => s + Number(b.total || 0), 0),
    paid: live.filter(b => b.paid_at && monthKey(b.paid_at) === mk).reduce((s, b) => s + paidAmt(b), 0),
  }));
  const seriesMax = Math.max(1, ...series.map(m => Math.max(m.billed, m.paid)));

  // Per supplier
  const bySup = (() => {
    const map = new Map();
    const bump = (k, patch) => { const c = map.get(k) || { name: k, billed: 0, paid: 0, outstanding: 0, overdue: 0 };
      map.set(k, { ...c, ...Object.fromEntries(Object.entries(patch).map(([kk, v]) => [kk, c[kk] + v])) }); };
    for (const b of live) {
      const n = billName(b);
      if (inRange(acct(b), from, to)) bump(n, { billed: Number(b.total || 0) });
      if (b.paid_at && inRange(b.paid_at, from, to)) bump(n, { paid: paidAmt(b) });
      if (b.status !== 'paid' && owedB(b) > 0) {
        bump(n, { outstanding: owedB(b) });
        if (b.due_date && (b.due_date || '').slice(0, 10) < today) bump(n, { overdue: owedB(b) });
      }
    }
    return [...map.values()].filter(r => r.billed || r.paid || r.outstanding).sort((a, b) => b.billed - a.billed);
  })();

  // Spend by category (billed in period)
  const byCat = (() => { const map = new Map();
    for (const b of live) { if (!inRange(acct(b), from, to)) continue;
      const lbl = cats.find(c => c.id === b.category_id)?.label || 'Uncategorised';
      map.set(lbl, (map.get(lbl) || 0) + Number(b.total || 0)); }
    return [...map.entries()].sort((a, b) => b[1] - a[1]); })();
  const catMax = Math.max(1, ...byCat.map(([, v]) => v));

  // Aged creditors (what YOU owe, by how overdue)
  const aged = [['Not due', 0], ['1–30', 0], ['31–60', 0], ['61–90', 0], ['90+', 0]];
  for (const b of unpaid) {
    const due = (b.due_date || '').slice(0, 10); let idx = 0;
    if (due && due < today) { const days = Math.floor((new Date(today) - new Date(due)) / 86400000);
      idx = days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : 4; }
    aged[idx][1] += owedB(b);
  }
  const agedMax = Math.max(1, ...aged.map(x => x[1]));

  const upcoming = unpaid.filter(b => b.due_date).sort((a, b) => (a.due_date < b.due_date ? -1 : 1)).slice(0, 12);

  const exportBills = () => {
    const rows = live.map(b => [billName(b), b.status, b.currency || 'GBP', b.issue_date, b.due_date, b.total, b.amount_paid, owedB(b), b.paid_at]);
    const csv = [['Bill', 'Status', 'Currency', 'Issued', 'Due', 'Total', 'Paid', 'Outstanding', 'Paid at'].join(','),
      ...rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'bills-report.csv'; a.click();
  };

  return (
    <div className="px-6 py-4 space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Stat label="Billed (period)" value={fmtMoney(billedPeriod, cur)} tone="accent" sub={`${from} → ${to}`} />
        <Stat label="Paid (period)" value={fmtMoney(paidPeriod, cur)} tone="good" sub="Payments made" />
        <Stat label="To pay (now)" value={fmtMoney(toPayNow, cur)} sub={`${unpaid.length} unpaid bill${unpaid.length === 1 ? '' : 's'}`} />
        <Stat label="Overdue (now)" value={fmtMoney(overdueNow, cur)} tone="bad" sub="Past due date" />
      </div>

      <div className="glass-card rounded-2xl p-5">
        <div className="flex items-center gap-3 mb-4">
          <h3 className="text-[13px] font-bold text-paper">Spend over time</h3>
          <div className="flex items-center gap-3 ml-auto text-[11px] text-muted">
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-ember/70" /> Billed</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-red-400" /> Paid</span>
          </div>
        </div>
        <div className="flex items-end gap-2 h-40 overflow-x-auto">
          {series.map(m => (
            <div key={m.key} className="flex-1 min-w-[26px] flex flex-col items-center gap-1" title={`${monthLabel(m.key)}\nBilled ${fmtMoney(m.billed, cur)}\nPaid ${fmtMoney(m.paid, cur)}`}>
              <div className="w-full flex items-end justify-center gap-0.5 h-full">
                <div className="w-1/2 rounded-t bg-ember/70" style={{ height: `${(m.billed / seriesMax) * 100}%`, minHeight: m.billed ? 2 : 0 }} />
                <div className="w-1/2 rounded-t bg-red-400/80" style={{ height: `${(m.paid / seriesMax) * 100}%`, minHeight: m.paid ? 2 : 0 }} />
              </div>
              <div className="text-[9px] text-dim font-mono whitespace-nowrap">{monthLabel(m.key)}</div>
            </div>
          ))}
          {series.length === 0 && <div className="text-dim text-sm italic m-auto">No data in range.</div>}
        </div>
      </div>

      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-bdr flex items-center gap-2">
          <h3 className="text-[13px] font-bold text-paper">Per supplier</h3>
          <span className="text-xs text-dim font-mono">({bySup.length})</span>
          <span className="text-[11px] text-dim ml-2">billed &amp; paid in period · outstanding &amp; overdue now</span>
          <button onClick={exportBills} className="ml-auto px-3 py-1 text-xs text-muted border border-bdr rounded hover:text-paper">Export CSV</button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="text-[10px] font-mono font-bold uppercase tracking-[0.12em] text-dim border-b border-bdr">
                <th className="px-3 py-2 text-left">Supplier</th><th className="px-3 py-2 text-right">Billed</th>
                <th className="px-3 py-2 text-right">Paid</th><th className="px-3 py-2 text-right">Outstanding</th><th className="px-3 py-2 text-right">Overdue</th>
              </tr>
            </thead>
            <tbody>
              {bySup.map(r => (
                <tr key={r.name} className="border-b border-bdr/60">
                  <td className="px-3 py-2 text-paper font-medium">{r.name}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(r.billed, cur)}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-emerald-600">{fmtMoney(r.paid, cur)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(r.outstanding, cur)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${r.overdue > 0 ? 'text-red-600 font-semibold' : 'text-dim'}`}>{fmtMoney(r.overdue, cur)}</td>
                </tr>
              ))}
              {bySup.length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-dim text-sm italic">No bills in range.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <div className="glass-card rounded-2xl p-5">
          <h3 className="text-[13px] font-bold text-paper mb-1">Spend by category</h3>
          <div className="text-[11px] text-dim mb-4">Billed in period</div>
          <div className="space-y-2.5">
            {byCat.map(([lbl, amt]) => (
              <div key={lbl} className="flex items-center gap-3">
                <div className="w-32 text-xs text-muted truncate shrink-0">{lbl}</div>
                <div className="flex-1 h-3.5 rounded bg-card overflow-hidden">
                  <div className="h-full rounded bg-ember/60" style={{ width: `${(amt / catMax) * 100}%` }} />
                </div>
                <div className="w-24 text-right text-sm tabular-nums text-paper shrink-0">{fmtMoney(amt, cur)}</div>
              </div>
            ))}
            {byCat.length === 0 && <div className="text-dim text-sm italic">No spend in range.</div>}
          </div>
        </div>
        <div className="glass-card rounded-2xl p-5">
          <h3 className="text-[13px] font-bold text-paper mb-1">Aged creditors</h3>
          <div className="text-[11px] text-dim mb-4">Unpaid bills by how long overdue (as of today)</div>
          <div className="space-y-2.5">
            {aged.map(([lbl, amt]) => (
              <div key={lbl} className="flex items-center gap-3">
                <div className="w-16 text-xs text-muted font-mono shrink-0">{lbl}</div>
                <div className="flex-1 h-3.5 rounded bg-card overflow-hidden">
                  <div className={`h-full rounded ${lbl === 'Not due' ? 'bg-ember/50' : lbl === '90+' ? 'bg-red-500' : 'bg-amber-400'}`} style={{ width: `${(amt / agedMax) * 100}%` }} />
                </div>
                <div className="w-24 text-right text-sm tabular-nums text-paper shrink-0">{fmtMoney(amt, cur)}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-bdr">
          <h3 className="text-[13px] font-bold text-paper">Coming up — unpaid bills by due date</h3>
        </div>
        <div className="p-2">
          {upcoming.map(b => {
            const late = (b.due_date || '').slice(0, 10) < today;
            return (
              <div key={b.id} className="flex items-center gap-3 px-3 py-2 border-b border-bdr/60 last:border-b-0 text-sm">
                <span className="flex-1 text-paper truncate">{billName(b)}</span>
                <span className={`text-xs w-24 ${late ? 'text-red-600 font-semibold' : 'text-muted'}`}>{b.due_date}</span>
                <span className="w-24 text-right tabular-nums text-paper">{fmtMoney(owedB(b), cur)}</span>
              </div>
            );
          })}
          {upcoming.length === 0 && <div className="px-3 py-6 text-center text-dim text-sm italic">Nothing due — all bills paid. 🎉</div>}
        </div>
      </div>
    </div>
  );
}
