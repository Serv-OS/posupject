import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { PageTitle, Card, hair, SkeletonList } from '../crm/ui.jsx';
import { fmtMoney } from '../../lib/money.js';
import { posupAccountIds, signed } from '../../lib/moneyHome.js';
import { CompanyPick, useCompany } from './shared.jsx';

const OPENS = { bill: 'bill', bill_payment: 'bill', invoice: 'invoice', invoice_payment: 'invoice', expense: 'expense', expense_payment: 'expense' };
const long = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/* The POSUP account: everything POSUP paid for ServOS, everything POSUP holds
 * or has had back, and the balance after each one. It comes straight from the
 * books, so it always adds up to Money home. */
export default function PosupAccount({ onNavigate }) {
  const [co, setCo] = useCompany();
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    const a = await supabase.from('ledger_accounts').select('id, name, owner, system_key');
    const ids = posupAccountIds(a.data || []);
    const names = new Map((a.data || []).map(x => [x.id, x.name]));
    const r = a.error ? a : await supabase.from('journal_lines').select('id, debit, credit, account_id, journal:journals(id, number, date, memo, source_type, source_id, currency, company)').in('account_id', ids).limit(5000);
    if (r.error) { setErr(r.error.message); setRows([]); return; }
    setRows((r.data || []).filter(l => l.journal).map(l => ({ ...l.journal, key: l.id, via: names.get(l.account_id), n: Math.round((Number(l.credit) - Number(l.debit)) * 100) / 100 }))
      .sort((x, y) => x.date.localeCompare(y.date) || x.number - y.number));
  }, []);
  useEffect(() => { load(); }, [load]);

  const byCur = useMemo(() => {
    const out = {};
    for (const r of (rows || []).filter(x => co === 'all' || x.company === co)) {
      const c = (out[r.currency] ||= { put: 0, back: 0, bal: 0, list: [] });
      if (r.n > 0) c.put += r.n; else c.back -= r.n;
      c.bal = Math.round((c.bal + r.n) * 100) / 100;
      c.list.push({ ...r, after: c.bal });
    }
    return Object.entries(out).sort();
  }, [rows, co]);

  return (
    <div className="h-full overflow-y-auto"><div className="max-w-[980px] mx-auto px-4 lg:px-8 py-6 lg:py-8 space-y-6 pb-28 lg:pb-10">
      <div className="flex items-center justify-between gap-4 flex-wrap"><PageTitle size={28}>POSUP account</PageTitle><CompanyPick value={co} onChange={setCo} /></div>
      {err && <div className="text-[15px] text-red-600">{err}</div>}
      {!rows ? <SkeletonList rows={4} /> : !byCur.length && <Card><div className="p-8 text-center"><div className="text-[17px] font-semibold text-paper">Nothing between ServOS and POSUP yet</div><div className="text-[14px] text-muted mt-1">When a bill is marked paid from a POSUP card, it shows here.</div></div></Card>}
      {byCur.map(([cur, c]) => (
        <section key={cur} className="space-y-3">
          <Card>
            <div className="p-5 grid sm:grid-cols-[repeat(3,minmax(0,1fr))] gap-4">
              <Fig label={c.bal >= 0 ? `ServOS owes POSUP, ${cur === 'USD' ? 'dollars' : 'pounds'}` : `POSUP owes ServOS, ${cur === 'USD' ? 'dollars' : 'pounds'}`} big>{fmtMoney(Math.abs(c.bal), cur)}</Fig>
              <Fig label="POSUP paid for us">{fmtMoney(c.put, cur)}</Fig>
              <Fig label="POSUP received or got back">{fmtMoney(c.back, cur)}</Fig>
            </div>
          </Card>
          <Card>
            {[...c.list].reverse().map(r => {
              const to = OPENS[r.source_type];
              return (
                <button key={r.key} disabled={!to} onClick={() => onNavigate(to, r.source_id)} className="w-full px-4 lg:px-5 py-3.5 flex items-center gap-4 text-left border-b last:border-0 enabled:hover:bg-card transition" style={hair}>
                  <span className="w-9 h-9 rounded-[10px] hidden sm:flex items-center justify-center shrink-0" style={{ background: 'var(--ink-soft)' }}>{r.n > 0 ? <ArrowUpRight size={17} /> : <ArrowDownLeft size={17} />}</span>
                  <span className="flex-1 min-w-0"><span className="block text-[15px] font-semibold text-paper truncate">{r.memo.replace(/^Paid: /, '')}</span><span className="block text-[13px] text-muted truncate">{long(r.date)}, {r.via}{co === 'all' ? `, ServOS ${r.company}` : ''}</span></span>
                  <span className="text-right shrink-0"><span className="block text-[15px] font-semibold text-paper tabular-nums">{r.n > 0 ? '+' : ''}{signed(r.n, cur)}</span><span className="block text-[13px] text-dim tabular-nums">Balance {signed(r.after, cur)}</span></span>
                </button>
              );
            })}
          </Card>
        </section>
      ))}
    </div></div>
  );
}
function Fig({ label, children, big }) {
  return <div><div className="text-[14px] text-muted">{label}</div><div className={`font-bold text-paper tabular-nums ${big ? 'text-[27px]' : 'text-[19px] sm:mt-1.5'}`}>{children}</div></div>;
}
