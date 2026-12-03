import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { pickRule, pickNext } from '../../lib/usTax';
import { useUsTaxTable } from '../../lib/useUsTaxTable';
import { salesByState, nexusStatus, siteState } from '../../lib/usNexus';

// Our USD invoices since 1 January last year, placed in the state of the site
// (or the company's first site), for the "must register" tracker.
function useSalesByState() {
  const [res, setRes] = useState(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const since = `${new Date().getUTCFullYear() - 1}-01-01`;
      const invs = [];
      for (let from = 0; ; from += 1000) { // PostgREST returns at most 1000 rows a call
        let q = await supabase.from('invoices').select('issue_date, subtotal, total, amount_credited, location_id, company_id, status')
          .eq('currency', 'USD').in('status', ['sent', 'viewed', 'paid']).gte('issue_date', since).order('issue_date').range(from, from + 999);
        if (q.error) q = await supabase.from('invoices').select('issue_date, subtotal, total, location_id, company_id, status')
          .eq('currency', 'USD').in('status', ['sent', 'viewed', 'paid']).gte('issue_date', since).order('issue_date').range(from, from + 999);
        if (q.error) { if (live) setRes({ error: q.error.message }); return; }
        invs.push(...(q.data || []));
        if ((q.data || []).length < 1000) break;
      }
      const locIds = [...new Set(invs.map((i) => i.location_id).filter(Boolean))];
      const coIds = [...new Set(invs.filter((i) => !i.location_id && i.company_id).map((i) => i.company_id))];
      const locs = {}; const coLoc = {};
      for (let i = 0; i < locIds.length; i += 200) {
        const { data } = await supabase.from('locations').select('id, postcode, address').in('id', locIds.slice(i, i + 200));
        for (const l of data || []) locs[l.id] = l;
      }
      for (let i = 0; i < coIds.length; i += 200) {
        const { data } = await supabase.from('locations').select('company_id, postcode, address').in('company_id', coIds.slice(i, i + 200));
        for (const l of data || []) if (!coLoc[l.company_id] && siteState(l)) coLoc[l.company_id] = l;
      }
      const out = salesByState(invs, (inv) => siteState(inv.location_id ? locs[inv.location_id] : coLoc[inv.company_id]));
      if (live) setRes(out);
    })().catch((e) => { if (live) setRes({ error: e.message }); });
    return () => { live = false; };
  }, []);
  return res;
}
// Findings from the monthly law check (us-tax-law-check) that wait for the owner.
function useLawChecks() {
  const [rows, setRows] = useState(null);
  const load = async () => {
    const { data, error } = await supabase.from('us_tax_law_checks').select('*').order('run_at', { ascending: false }).limit(300);
    setRows(error ? [] : data || []);
  };
  useEffect(() => { load(); }, []);
  return [rows, load];
}

function LawFindings({ checks, states, isOwner, profile, onDone }) {
  const open = (checks || []).filter((c) => c.outcome === 'review' && !c.reviewed_at);
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState('');
  if (!open.length) return null;
  const name = (st) => states.find((s) => s.state === st)?.name || st;
  const decide = async (c, apply) => {
    setBusy(c.id); setMsg('');
    try {
      if (apply) {
        const today = new Date().toISOString().slice(0, 10);
        for (const f of c.findings || []) {
          const r = f.proposed_rule;
          if (!f.enacted || !r || !/^\d{4}-\d{2}-\d{2}$/.test(r.from || '')) continue;
          const { error } = await supabase.from('us_tax_rules').upsert({
            state: c.state, from_date: r.from, hardware: !!r.hardware, saas: !!r.saas, services: !!r.services, payments: !!r.payments,
            saas_share: r.saas_share ?? null, saas_rate_pct: r.saas_rate_pct ?? null,
            source: f.source_url || null, note: f.what || null, checked_on: today, updated_at: new Date().toISOString(), updated_by: profile?.id || null,
          }, { onConflict: 'state,from_date' });
          if (error) throw error;
        }
        if (c.nexus?.sales_usd) {
          const { error } = await supabase.from('us_tax_states').update({
            nexus_sales_usd: c.nexus.sales_usd, nexus_transactions: c.nexus.transactions ?? null, nexus_note: c.nexus.note || null,
            updated_at: new Date().toISOString(), updated_by: profile?.id || null,
          }).eq('state', c.state);
          if (error) throw error;
        }
      }
      const { error } = await supabase.from('us_tax_law_checks').update({ reviewed_at: new Date().toISOString(), reviewed_by: profile?.id || null, decision: apply ? 'applied' : 'dismissed' }).eq('id', c.id);
      if (error) throw error;
      onDone();
    } catch (e) { setMsg(e.message); }
    setBusy(null);
  };
  return (
    <div className="space-y-2">
      <div className="text-xs font-bold text-paper">Law check: {open.length} to review</div>
      {open.map((c) => {
        const applicable = (c.findings || []).some((f) => f.enacted && f.proposed_rule) || !!c.nexus?.sales_usd;
        return (
          <div key={c.id} className="rounded-xl border border-ember/30 bg-ember/5 px-3 py-2.5 space-y-1.5">
            <div className="text-xs text-paper"><b>{name(c.state)}</b> <span className="text-dim">checked {fmtDate(c.run_at)}</span></div>
            <div className="text-xs text-muted">{c.summary}</div>
            {(c.findings || []).map((f, i) => (
              <div key={i} className="text-[11px] text-muted pl-3 border-l-2 border-bdr">
                <span className={`font-bold ${f.enacted ? 'text-ember' : 'text-dim'}`}>{f.enacted ? 'LAW' : 'PROPOSED'}</span>{f.effective_from ? ` from ${fmtDate(f.effective_from)}` : ''}: {f.what}
                {f.proposed_rule && <span className="text-paper"> Would set: {CATS.filter((k) => f.proposed_rule[k.key]).map((k) => k.label).join(', ') || 'nothing'} taxed from {fmtDate(f.proposed_rule.from)}.</span>}
                {f.source_url && /^https?:\/\//.test(f.source_url) && <> <a href={f.source_url} target="_blank" rel="noreferrer" className="text-ember hover:underline">Source</a></>}
              </div>
            ))}
            {c.nexus?.sales_usd && <div className="text-[11px] text-muted pl-3 border-l-2 border-bdr">Register level now {money(c.nexus.sales_usd)}{c.nexus.transactions ? ` or ${c.nexus.transactions} sales` : ''}. {c.nexus.note}</div>}
            {isOwner && (
              <div className="flex items-center gap-2 pt-1">
                {applicable && <button disabled={busy === c.id} onClick={() => decide(c, true)} className="px-2.5 py-1 rounded-lg bg-ember text-white text-[11px] font-semibold disabled:opacity-50">Apply to the table</button>}
                <button disabled={busy === c.id} onClick={() => decide(c, false)} className="px-2.5 py-1 rounded-lg border border-bdr text-paper text-[11px] font-semibold disabled:opacity-50">{applicable ? 'Dismiss' : 'Noted'}</button>
              </div>
            )}
          </div>
        );
      })}
      {msg && <div className="text-[11px] text-red-600">{msg}</div>}
    </div>
  );
}

const LEVEL = { over: 'text-red-600', close: 'text-amber-600', ok: 'text-muted', none: 'text-dim' };

// Settings > US sales tax (3 Dec 2026). The state by state table of what we
// charge sales tax on. Built from public sources (state revenue pages and the
// Streamlined Sales Tax matrices), no paid tax software. Edits apply to new
// quotes and invoices straight away. Only the owner can edit.
const CATS = [
  { key: 'hardware', label: 'Hardware' },
  { key: 'saas', label: 'Software' },
  { key: 'services', label: 'Set up' },
  { key: 'payments', label: 'Card fees' },
];
const fmtDate = (d) => (d ? new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const money = (n) => (n == null ? '' : '$' + Number(n).toLocaleString('en-US'));
const nextJan1 = () => `${new Date().getFullYear() + 1}-01-01`;

function Mark({ rule, cat }) {
  if (!rule) return <span className="text-dim">?</span>;
  if (!rule.taxable[cat]) return <span className="text-dim">No</span>;
  const extra = cat === 'saas' && (rule.rate?.saas != null ? `${rule.rate.saas}%` : rule.share?.saas != null ? `${Math.round(rule.share.saas * 100)}% of price` : '');
  return <span className="font-semibold text-emerald-600">Yes{extra ? <span className="font-normal text-[10px] text-muted"> ({extra})</span> : null}</span>;
}

export default function UsTaxCard({ profile }) {
  const [table, reload] = useUsTaxTable();
  const sales = useSalesByState();
  const [checks, reloadChecks] = useLawChecks();
  const [open, setOpen] = useState(null);
  const [q, setQ] = useState('');
  const [show, setShow] = useState('all');
  const isOwner = profile?.role === 'owner';

  const rows = useMemo(() => {
    if (!table) return [];
    const list = table.live ? table.states : Object.values(table.entries).map((e) => ({ state: e.state, name: e.name, registered: e.registered, has_sales_tax: true }));
    return list.map((s) => {
      const e = table.entries[s.state];
      return { ...s, rule: pickRule(e?.rules), next: pickNext(e?.rules), rules: e?.rules || [], nexus: nexusStatus(s, sales?.byState?.[s.state]) };
    }).filter((r) => {
      if (q && !`${r.state} ${r.name}`.toLowerCase().includes(q.toLowerCase())) return false;
      if (show === 'registered') return r.registered;
      if (show === 'software') return r.rule?.taxable.saas;
      if (show === 'changes') return !!r.next;
      if (show === 'sales') return r.nexus.sales > 0;
      return true;
    });
  }, [table, q, show, sales]);

  if (!table) return null;
  const registered = Object.values(table.entries).filter((e) => e.registered).map((e) => e.name);
  const warn = table.live ? table.states.map((s) => ({ s, n: nexusStatus(s, sales?.byState?.[s.state]) }))
    .filter(({ s, n }) => !s.registered && (n.level === 'over' || n.level === 'close')).sort((a, b) => b.n.pct - a.n.pct) : [];
  const counts = table.live ? {
    software: table.states.filter((s) => pickRule(table.entries[s.state]?.rules)?.taxable.saas).length,
    changes: table.states.filter((s) => pickNext(table.entries[s.state]?.rules)).length,
  } : null;

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b border-bdr flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-ember/15 border border-ember/25 flex items-center justify-center text-sm font-bold text-ember">US</div>
        <div className="flex-1">
          <div className="text-base font-bold text-paper">US sales tax</div>
          <div className="text-xs text-muted">What we charge sales tax on, state by state. Changes apply to new quotes and invoices straight away.</div>
        </div>
      </div>
      <div className="p-5 space-y-3">
        <div className="text-xs text-muted leading-relaxed">
          We only charge tax in states we are registered in: <b className="text-paper">{registered.join(', ') || 'none'}</b>.
          Every other state shows what <i>would</i> be taxed if we registered there. Rate by address: California (state lookup). Other states need a rate source before we register.
          {counts && <> {counts.software} states tax software. {counts.changes} have a law change coming.</>}
        </div>
        {table.live && sales && !sales.error && (
          warn.length ? (
            <div className="space-y-1.5">
              {warn.map(({ s, n }) => (
                <div key={s.state} className={`text-xs rounded-xl px-3 py-2 border ${n.level === 'over' ? 'bg-red-50 border-red-200 text-red-700' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
                  <b>{s.name}:</b> our sales are {money(Math.round(n.sales))}{s.nexus_transactions ? ` (${n.count} invoices)` : ''}, {Math.round(n.pct * 100)}% of the {money(s.nexus_sales_usd)} level.
                  {n.level === 'over' ? ' We have passed it: we must register and start charging tax there. Speak to the accountant.' : ' Close: plan to register before we pass it.'}
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
              No state is close to its register level. We warn here at 75%.
            </div>
          )
        )}
        {table.live && <LawFindings checks={checks} states={table.states} isOwner={isOwner} profile={profile} onDone={() => { reload(); reloadChecks(); }} />}
        {sales?.unplaced?.count > 0 && (
          <div className="text-[11px] text-amber-700">{sales.unplaced.count} US invoice{sales.unplaced.count > 1 ? 's' : ''} ({money(Math.round(sales.unplaced.amount))}) have no site ZIP, so they are not counted in any state. Add a ZIP to those sites.</div>
        )}
        {sales?.error && <div className="text-[11px] text-red-600">Could not count sales per state: {sales.error}</div>}
        {!table.live && (
          <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
            The state table is not set up yet (run SQL file 139). Showing the built in California rules.
          </div>
        )}
        {table.live && (
          <div className="flex flex-wrap items-center gap-2">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a state" className="px-3 py-1.5 bg-card border border-bdr rounded-xl text-sm text-paper w-40 focus:outline-none focus:border-ember" />
            {[['all', 'All'], ['registered', 'Registered'], ['software', 'Taxes software'], ['changes', 'Changes coming'], ['sales', 'Where we sell']].map(([k, l]) => (
              <button key={k} onClick={() => setShow(k)} className={`px-3 py-1.5 rounded-xl text-xs font-semibold border ${show === k ? 'bg-ember text-white border-ember' : 'border-bdr text-muted hover:text-paper'}`}>{l}</button>
            ))}
          </div>
        )}
        <div className="overflow-x-auto -mx-5">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[10px] font-mono uppercase tracking-wider text-dim border-b border-bdr">
                <th className="text-left px-5 py-2">State</th>
                <th className="text-left px-2 py-2">Registered</th>
                {CATS.map((c) => <th key={c.key} className="text-left px-2 py-2">{c.label}</th>)}
                <th className="text-left px-2 py-2">Change coming</th>
                <th className="text-left px-2 py-2">Our sales</th>
                <th className="text-left px-2 py-2">Must register at</th>
                <th className="text-left px-2 py-2 pr-5">Checked</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <FragmentRow key={r.state} r={r} open={open === r.state} onToggle={() => setOpen(open === r.state ? null : r.state)}
                  isOwner={isOwner && table.live} profile={profile} reload={() => { reload(); reloadChecks(); }} checks={(checks || []).filter((c) => c.state === r.state)} />
              ))}
            </tbody>
          </table>
        </div>
        <div className="text-[11px] text-dim leading-snug">
          Software = our monthly POS subscription. Set up = installation, set up and training on its own line. Card fees = card processing on its own line. Our sales = our US invoices before tax, less credit notes, by the site's state: the highest of this year, last year and the last 12 months.
          Every state's law is rechecked about once a month (2 states a day); anything new waits above for you to apply. This table is our reading of public rules, not tax advice. Check big decisions with a US accountant.
        </div>
      </div>
    </div>
  );
}

function FragmentRow({ r, open, onToggle, isOwner, profile, reload, checks }) {
  return (
    <>
      <tr onClick={onToggle} className={`border-b border-bdr/60 cursor-pointer hover:bg-card/60 ${open ? 'bg-card/60' : ''}`}>
        <td className="px-5 py-2 text-paper font-semibold whitespace-nowrap">{r.name} <span className="text-dim font-mono text-[10px]">{r.state}</span></td>
        <td className="px-2 py-2">{r.registered ? <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 font-bold text-[10px]">YES</span> : <span className="text-dim">No</span>}</td>
        {r.has_sales_tax === false
          ? <td colSpan={4} className="px-2 py-2 text-dim">No state sales tax</td>
          : CATS.map((c) => <td key={c.key} className="px-2 py-2 whitespace-nowrap"><Mark rule={r.rule} cat={c.key} /></td>)}
        <td className="px-2 py-2 whitespace-nowrap">{r.next ? <span className="text-ember font-semibold">{fmtDate(r.next.from)}</span> : <span className="text-dim">None</span>}</td>
        <td className={`px-2 py-2 whitespace-nowrap ${LEVEL[r.nexus.level]}`} title="Highest of this year, last year and the last 12 months, before tax">
          {r.nexus.sales > 0 ? <><b>{money(Math.round(r.nexus.sales))}</b>{r.nexus.level !== 'none' ? <span className="text-[10px]"> ({Math.round(r.nexus.pct * 100)}%)</span> : null}</> : <span className="text-dim">None</span>}
        </td>
        <td className="px-2 py-2 whitespace-nowrap text-muted">{money(r.nexus_sales_usd)}{r.nexus_transactions ? ` or ${r.nexus_transactions} sales` : ''}</td>
        <td className="px-2 py-2 pr-5 whitespace-nowrap text-muted">{fmtDate(r.rule?.checked)}</td>
      </tr>
      {open && (
        <tr className="border-b border-bdr bg-card/40">
          <td colSpan={11} className="px-5 py-4">
            <StateEditor r={r} isOwner={isOwner} profile={profile} reload={reload} checks={checks} />
          </td>
        </tr>
      )}
    </>
  );
}

function StateEditor({ r, isOwner, profile, reload, checks }) {
  const [st, setSt] = useState({ registered: !!r.registered, registered_from: r.registered_from || '', nexus_sales_usd: r.nexus_sales_usd ?? '', nexus_transactions: r.nexus_transactions ?? '', nexus_note: r.nexus_note || '', note: r.note || '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const input = 'px-2 py-1.5 bg-card border border-bdr rounded-lg text-xs text-paper focus:outline-none focus:border-ember disabled:opacity-70';
  const label = 'text-[10px] font-mono font-bold uppercase tracking-[0.15em] text-dim mb-1 block';

  const saveState = async () => {
    if (st.registered && !r.registered && !confirm(`Start charging sales tax in ${r.name}? New quotes and invoices for sites there will add tax.`)) return;
    setBusy(true); setMsg('');
    const { error } = await supabase.from('us_tax_states').update({
      registered: st.registered, registered_from: st.registered_from || null,
      nexus_sales_usd: st.nexus_sales_usd === '' ? null : Number(st.nexus_sales_usd),
      nexus_transactions: st.nexus_transactions === '' ? null : Number(st.nexus_transactions),
      nexus_note: st.nexus_note || null, note: st.note || null,
      updated_at: new Date().toISOString(), updated_by: profile?.id || null,
    }).eq('state', r.state);
    setBusy(false);
    if (error) { setMsg(error.message); return; }
    setMsg('Saved'); reload();
  };

  const [running, setRunning] = useState(false);
  const runCheck = async () => {
    setRunning(true); setMsg('');
    const { data, error } = await supabase.functions.invoke('us-tax-law-check', { body: { state: r.state } });
    setRunning(false);
    if (error || data?.error) { setMsg(data?.error || error.message); return; }
    const res = data?.results?.[0];
    setMsg(res?.outcome === 'no_change' ? 'Law check: no change' : res?.outcome === 'review' ? 'Law check: something to review (see the top)' : `Law check failed: ${res?.summary || ''}`);
    reload();
  };
  const last = (checks || [])[0];

  const addChange = async () => {
    const cur = r.rule || { taxable: { hardware: true, saas: false, services: false, payments: false } };
    const from = prompt('Date the change starts (YYYY-MM-DD)', nextJan1());
    if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return;
    const { error } = await supabase.from('us_tax_rules').insert({
      state: r.state, from_date: from, ...cur.taxable,
      saas_share: cur.share?.saas ?? null, saas_rate_pct: cur.rate?.saas ?? null,
      source: '', note: 'New change: tick what is taxed from this date', checked_on: new Date().toISOString().slice(0, 10), updated_by: profile?.id || null,
    });
    if (error) { setMsg(error.message); return; }
    reload();
  };

  return (
    <div className="space-y-4">
      <div className="grid sm:grid-cols-4 gap-3 items-end">
        <label className="flex items-center gap-2 text-xs text-paper">
          <input type="checkbox" disabled={!isOwner} checked={st.registered} onChange={(e) => setSt({ ...st, registered: e.target.checked })} />
          Registered: we charge tax here
        </label>
        <div><span className={label}>Registered from</span><input type="date" disabled={!isOwner} className={input + ' w-full'} value={st.registered_from || ''} onChange={(e) => setSt({ ...st, registered_from: e.target.value })} /></div>
        <div><span className={label}>Must register at sales of $</span><input type="number" disabled={!isOwner} className={input + ' w-full'} value={st.nexus_sales_usd} onChange={(e) => setSt({ ...st, nexus_sales_usd: e.target.value })} /></div>
        <div><span className={label}>Or number of sales</span><input type="number" disabled={!isOwner} className={input + ' w-full'} value={st.nexus_transactions} onChange={(e) => setSt({ ...st, nexus_transactions: e.target.value })} placeholder="none" /></div>
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        <div><span className={label}>How the threshold is counted</span><input disabled={!isOwner} className={input + ' w-full'} value={st.nexus_note} onChange={(e) => setSt({ ...st, nexus_note: e.target.value })} /></div>
        <div><span className={label}>Notes</span><input disabled={!isOwner} className={input + ' w-full'} value={st.note} onChange={(e) => setSt({ ...st, note: e.target.value })} /></div>
      </div>
      {isOwner && (
        <div className="flex items-center gap-3">
          <button disabled={busy} onClick={saveState} className="px-3 py-1.5 rounded-lg bg-ember text-white text-xs font-semibold disabled:opacity-50">Save state</button>
          {msg && <span className={`text-xs ${msg === 'Saved' ? 'text-emerald-600' : 'text-red-600'}`}>{msg}</span>}
        </div>
      )}

      <div className="text-[11px] text-muted flex flex-wrap items-center gap-3">
        <span>Law check: {last ? <>{fmtDate(last.run_at)}, {last.outcome === 'no_change' ? 'no change' : last.outcome === 'review' ? (last.reviewed_at ? `reviewed (${last.decision})` : 'waiting for review') : 'failed'}{last.summary && last.outcome !== 'error' ? `. ${last.summary}` : ''}</> : 'not run yet'}</span>
        {isOwner && r.has_sales_tax !== false && <button disabled={running} onClick={runCheck} className="px-2.5 py-1 rounded-lg border border-bdr text-paper font-semibold disabled:opacity-50">{running ? 'Checking, about a minute...' : 'Check the law now'}</button>}
      </div>

      <div>
        <div className="flex items-center gap-3 mb-2">
          <div className="text-xs font-bold text-paper">What is taxed, by date</div>
          {isOwner && <button onClick={addChange} className="text-xs font-semibold text-ember hover:underline">+ Add a law change</button>}
        </div>
        <div className="space-y-2">
          {r.rules.map((rule) => <RuleEditor key={rule.from} state={r.state} rule={rule} isOwner={isOwner} profile={profile} reload={reload} only={r.rules.length === 1} />)}
          {!r.rules.length && <div className="text-xs text-dim">No rules yet.</div>}
        </div>
      </div>
    </div>
  );
}

function RuleEditor({ state, rule, isOwner, profile, reload, only }) {
  const [d, setD] = useState({
    from: rule.from, ...rule.taxable,
    saas_share: rule.share?.saas != null ? Math.round(rule.share.saas * 100) : '',
    saas_rate_pct: rule.rate?.saas ?? '', source: rule.source || '', note: rule.note || '', checked: rule.checked || '',
  });
  const [msg, setMsg] = useState('');
  const input = 'px-2 py-1.5 bg-card border border-bdr rounded-lg text-xs text-paper focus:outline-none focus:border-ember disabled:opacity-70';
  const today = new Date().toISOString().slice(0, 10);

  const save = async (markChecked) => {
    setMsg('');
    const patch = {
      from_date: d.from, hardware: !!d.hardware, saas: !!d.saas, services: !!d.services, payments: !!d.payments,
      saas_share: d.saas_share === '' ? null : Number(d.saas_share) / 100,
      saas_rate_pct: d.saas_rate_pct === '' ? null : Number(d.saas_rate_pct),
      source: d.source || null, note: d.note || null,
      checked_on: markChecked ? today : (d.checked || null),
      updated_at: new Date().toISOString(), updated_by: profile?.id || null,
    };
    const { error } = await supabase.from('us_tax_rules').update(patch).eq('state', state).eq('from_date', rule.from);
    if (error) { setMsg(error.message); return; }
    setMsg('Saved'); reload();
  };
  const remove = async () => {
    if (!confirm(`Delete the ${state} rule from ${rule.from}?`)) return;
    const { error } = await supabase.from('us_tax_rules').delete().eq('state', state).eq('from_date', rule.from);
    if (error) { setMsg(error.message); return; }
    reload();
  };

  return (
    <div className="glass-inner rounded-xl p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[10px] font-mono font-bold uppercase tracking-[0.15em] text-dim">From</span>
        {rule.from === '1900-01-01'
          ? <span className="text-xs text-paper font-semibold">Always (until a change)</span>
          : <input type="date" disabled={!isOwner} className={input} value={d.from} onChange={(e) => setD({ ...d, from: e.target.value })} />}
        {rule.from > today && <span className="px-2 py-0.5 rounded bg-ember/15 text-ember font-bold text-[10px]">COMING</span>}
        {CATS.map((c) => (
          <label key={c.key} className="flex items-center gap-1.5 text-xs text-paper">
            <input type="checkbox" disabled={!isOwner} checked={!!d[c.key]} onChange={(e) => setD({ ...d, [c.key]: e.target.checked })} />{c.label}
          </label>
        ))}
      </div>
      {d.saas && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
          Software taxed on
          <input type="number" disabled={!isOwner} className={input + ' w-16'} value={d.saas_share} onChange={(e) => setD({ ...d, saas_share: e.target.value })} placeholder="100" /> % of the price,
          at its own rate of
          <input type="number" disabled={!isOwner} className={input + ' w-16'} value={d.saas_rate_pct} onChange={(e) => setD({ ...d, saas_rate_pct: e.target.value })} placeholder="local" /> %
          <span className="text-dim">(leave blank for the full price at the local rate)</span>
        </div>
      )}
      <div className="grid sm:grid-cols-2 gap-2">
        <input disabled={!isOwner} className={input} value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} placeholder="Plain English note" />
        <input disabled={!isOwner} className={input} value={d.source} onChange={(e) => setD({ ...d, source: e.target.value })} placeholder="Source: law or web page" />
      </div>
      <div className="flex flex-wrap items-center gap-3 text-[11px] text-dim">
        {d.source && /^https?:\/\//.test(d.source) && <a href={d.source} target="_blank" rel="noreferrer" className="text-ember hover:underline">Open source</a>}
        <span>Last checked {d.checked ? fmtDate(d.checked) : 'never'}</span>
        {isOwner && <>
          <button onClick={() => save(false)} className="px-2.5 py-1 rounded-lg bg-ember text-white font-semibold">Save</button>
          <button onClick={() => save(true)} className="px-2.5 py-1 rounded-lg border border-bdr text-paper font-semibold">Save and mark checked today</button>
          {!only && <button onClick={remove} className="text-red-600 hover:underline">Delete</button>}
        </>}
        {msg && <span className={msg === 'Saved' ? 'text-emerald-600' : 'text-red-600'}>{msg}</span>}
      </div>
    </div>
  );
}
