/* Bills from email, on Money home (Peter, 1 Jan 2027). The bill-inbox function
 * reads the mail and files what is certain. Everything here is the rest: the
 * ones waiting for a yes, what it did, and the switch. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Mail, ExternalLink, AlertTriangle, RefreshCw } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { Card, Segmented, hair } from '../crm/ui.jsx';
import { fmtMoney } from '../../lib/money.js';
import { invoke } from '../../lib/bankActions.js';
import { ccy, day } from '../../lib/moneyHome.js';
import { supplierOf, totalOf, outcome, startForm, formProblem } from '../../lib/emailBills.js';
import SearchSelect from '../SearchSelect.jsx';
import { Line, Go, Plain, MoneyModal } from './shared.jsx';

const short = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
const field = 'w-full px-3 py-2.5 bg-card border border-bdr rounded-[10px] text-[15px] text-paper';
const edge = { borderColor: 'rgb(var(--c-text) / .18)' };

export function useEmailBills(on) {
  const [s, setS] = useState({ ready: false, rows: [], settings: null, suppliers: [], cats: [], sources: [], bills: {} });
  const [open, setOpen] = useState(null);   // the email being looked at
  const [list, setList] = useState(null);   // 'done' | 'held'
  const load = useCallback(async () => {
    if (!on) return;
    const [st, rows, sup, cats, src] = await Promise.all([
      supabase.from('bill_inbox_settings').select('*').eq('id', 1).maybeSingle(),
      supabase.from('bill_inbox').select('*').in('status', ['waiting', 'held', 'booked', 'attached', 'skipped']).order('received_at', { ascending: false }).limit(300),
      supabase.from('inv_suppliers').select('id, name, active').order('name'),
      supabase.from('expense_categories').select('code, label').eq('active', true).order('sort'),
      supabase.from('ledger_accounts').select('id, name, owner, last4, currency').eq('is_paid_from', true).eq('active', true).order('code'),
    ]);
    // Before the SQL has been run there is nothing to show, and nothing to break.
    if (st.error || rows.error || !st.data) return;
    const ids = [...new Set((rows.data || []).map(r => r.bill_id || r.plan?.bill_id).filter(Boolean))];
    const b = ids.length ? await supabase.from('bills').select('id, bill_number').in('id', ids) : { data: [] };
    setS({ ready: true, settings: st.data, rows: rows.data || [], suppliers: sup.data || [], cats: cats.data || [], sources: src.data || [], bills: Object.fromEntries((b.data || []).map(x => [x.id, x.bill_number])) });
  }, [on]);
  useEffect(() => { load(); }, [load]);
  return { ...s, load, open, setOpen, list, setList };
}

async function act(body) {
  const { data, error } = await invoke('bill-inbox', body);
  if (error || data?.error) throw new Error(data?.error || error.message);
  return data || {};
}

export function EmailBillRows({ rows, mail }) {
  return rows.map(r => (
    <Line key={r.id} icon={FileText} title={supplierOf(r)} ai sub={r.why || 'From your email'} amount={totalOf(r) ? fmtMoney(totalOf(r), ccy(r.data)) : null} when={`Email, ${short(r.received_at)}`}>
      <Go onClick={() => mail.setOpen(r)}>{r.plan?.do === 'pay' ? 'Mark it paid' : 'Look and add'}</Go>
    </Line>
  ));
}

export function EmailBillModals({ mail, onNavigate, onSaid }) {
  const said = async (text) => { mail.setOpen(null); await mail.load(); await onSaid(text); };
  return (
    <>
      {mail.list && <History mail={mail} onNavigate={onNavigate} onSaid={onSaid} />}
      {mail.open && <CheckBill key={mail.open.id} r={mail.open} mail={mail} onSaid={said} />}
    </>
  );
}

function CheckBill({ r, mail, onSaid }) {
  const d = r.data || {}, kind = r.plan?.do, cur = ccy(d);
  const [f, setF] = useState(() => startForm(r, mail.sources));
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState('');
  const [never, setNever] = useState(false);
  const set = (x) => { setErr(''); setF(p => ({ ...p, ...x })); };
  const go = async (key, body, text) => {
    setBusy(key); setErr('');
    try { const x = await act({ id: r.id, ...body }); await onSaid(typeof text === 'function' ? text(x) : text); }
    catch (e) { setErr(e.message); setBusy(null); }
  };
  const save = () => {
    const name = f.supplier_id ? null : f.supplier_name ?? d.supplier, x = { ...f, supplier_name: name };
    const bad = formProblem(x, kind);
    if (bad) { setErr(bad + '.'); return; }
    if (kind === 'pay') go('save', { action: 'pay', paid_from_id: f.paid_from_id }, `BILL-${mail.bills[r.plan.bill_id] || ''} marked as paid.`);
    else go('save', { action: 'add', ...x }, (a) => `Added as BILL-${a.bill_number}${a.more ? `, and ${a.more} more from them` : ''}.${f.remember ? ' The next one goes in by itself.' : ''}`);
  };
  const sources = mail.sources.filter(s => s.owner === 'posup' || (s.currency || 'GBP') === cur || d.card_last4);
  const reasons = r.plan?.reasons?.length ? r.plan.reasons : r.why ? [r.why] : [];
  return (
    <MoneyModal title={`${supplierOf(r)}${totalOf(r) ? `, ${fmtMoney(totalOf(r), cur)}` : ''}`} sub={`${r.from_email}, ${short(r.received_at)}`} onClose={() => mail.setOpen(null)}>
      {reasons.length > 0 && <div className="rounded-[12px] border px-4 py-3 mb-4 text-[15px] text-paper" style={{ background: 'rgb(var(--c-amber) / .1)', borderColor: 'rgb(var(--c-amber) / .35)' }}>
        {reasons.map(x => <div key={x} className="flex gap-2 items-start"><AlertTriangle size={15} className="mt-[3px] shrink-0" style={{ color: 'rgb(var(--c-amber-deep))' }} />{x}</div>)}</div>}
      <FileButton r={r} />
      {(d.lines || []).length > 0 && kind !== 'pay' && <Card panel>
        {d.lines.map((l, i) => <div key={i} className="px-4 py-2.5 flex gap-3 border-b text-[14px]" style={hair}><span className="flex-1 text-paper">{l.name}{l.qty !== 1 && <span className="text-muted"> x {l.qty}</span>}</span><span className="tabular-nums text-paper">{fmtMoney(l.amount, cur)}</span></div>)}
        {d.tax > 0 && <div className="px-4 py-2.5 flex gap-3 border-b text-[14px] text-muted" style={hair}><span className="flex-1">{cur === 'USD' ? 'Sales tax' : 'VAT'}</span><span className="tabular-nums">{fmtMoney(d.tax, cur)}</span></div>}
        <div className="px-4 py-2.5 flex gap-3 text-[15px] font-semibold text-paper"><span className="flex-1">Total</span><span className="tabular-nums">{fmtMoney(totalOf(r), cur)}</span></div>
      </Card>}
      <dl className="mt-3 text-[14px] grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {[['Number', d.number], ['Dated', d.issue_date && short(d.issue_date)], ['Due', d.due_date && !d.paid && short(d.due_date)], ['Made out to', d.bill_to], ['Paid', d.paid && `${short(d.paid_on)}${d.card_last4 ? `, card ending ${d.card_last4}` : ''}`]].filter(x => x[1]).map(([k, x]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="text-paper">{x}</dd></div>)}
      </dl>

      {kind === 'bill' && <div className="mt-4 space-y-3.5">
        <L label="Supplier"><SearchSelect className={field} style={edge} value={f.supplier_id} onChange={e => set({ supplier_id: e.target.value })}>
          <option value="">{d.supplier ? `Add ${d.supplier} as new` : 'Choose'}</option>{mail.suppliers.filter(x => x.active !== false || x.id === f.supplier_id).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</SearchSelect></L>
        <L label="Whose cost is it?"><Segmented value={f.company} options={[['UK', 'ServOS UK'], ['US', 'ServOS US']]} onChange={company => set({ company })} /></L>
        <L label="What kind of cost"><SearchSelect className={field} style={edge} value={f.category} onChange={e => set({ category: e.target.value })}>
          <option value="">Choose</option>{mail.cats.map(c => <option key={c.code} value={c.code}>{c.label}</option>)}</SearchSelect></L>
        <L label="Has it been paid?"><Segmented value={f.paid ? 'yes' : 'no'} options={[['no', 'Not yet'], ['yes', 'Paid']]} onChange={x => set({ paid: x === 'yes' })} /></L>
      </div>}
      {(kind === 'pay' || (kind === 'bill' && f.paid)) && <div className="mt-3.5"><L label={d.card_last4 ? `Which is the card ending ${d.card_last4}?` : 'Paid from'}><SearchSelect className={field} style={edge} value={f.paid_from_id} onChange={e => set({ paid_from_id: e.target.value })}>
        <option value="">Choose</option>{sources.map(s => <option key={s.id} value={s.id}>{s.name}{s.last4 ? `, ending ${s.last4}` : ''}</option>)}</SearchSelect></L></div>}
      {kind === 'bill' && (r.checked ? <label className="mt-4 flex items-start gap-2.5 text-[14px] text-paper cursor-pointer">
        <input type="checkbox" className="mt-1" checked={f.remember} onChange={e => set({ remember: e.target.checked })} />
        <span>Next time, add bills from this address without asking<span className="block text-[13px] text-muted">Only when everything agrees and it is under 1,000.</span></span></label>
        : <div className="mt-4 text-[14px] text-muted">Google could not confirm this sender, so it will always ask. Check it is real before you add it.</div>)}
      {err && <div role="alert" className="mt-4 text-[14px] font-medium" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}
      <div className="mt-5 flex flex-wrap gap-2">
        {['bill', 'pay'].includes(kind) && <Go disabled={!!busy} onClick={save}>{busy === 'save' ? 'Saving…' : kind === 'pay' ? 'Mark the bill paid' : 'Add the bill'}</Go>}
        <Plain disabled={!!busy} onClick={() => go('skip', { action: 'skip', never }, never ? 'Done. Mail from that address is left alone from now on.' : 'Taken off your list.')}>{busy === 'skip' ? 'Saving…' : ['bill', 'pay'].includes(kind) ? 'Not one of ours' : 'Done, take it off my list'}</Plain>
      </div>
      {kind === 'bill' && <label className="mt-3 flex items-center gap-2.5 text-[13px] text-muted cursor-pointer"><input type="checkbox" checked={never} onChange={e => setNever(e.target.checked)} />If it is not ours, never ask about this address again</label>}
    </MoneyModal>
  );
}
const L = ({ label, children }) => <div><div className="text-[14px] font-semibold text-paper mb-1.5">{label}</div>{children}</div>;

function FileButton({ r }) {
  const [err, setErr] = useState('');
  if (!r.file_path) return <div className="mb-3 text-[14px] text-muted">No PDF came with this one. Subject: {r.subject}</div>;
  const see = async () => {
    const w = window.open('', '_blank');   // opened inside the press, or the browser blocks it
    const { data, error } = await supabase.storage.from('attachments').createSignedUrl(r.file_path, 300);
    if (error || !data?.signedUrl) { w?.close(); setErr('The file could not be opened.'); return; }
    if (w) w.location = data.signedUrl; else window.location.assign(data.signedUrl);
  };
  return <div className="mb-3"><Plain onClick={see}><span className="inline-flex items-center gap-2"><ExternalLink size={16} />Open the {r.mime_type === 'application/pdf' ? 'PDF' : 'picture'}</span></Plain>{err && <span className="ml-3 text-[14px] text-muted">{err}</span>}</div>;
}

function History({ mail, onNavigate, onSaid }) {
  const held = mail.list === 'held';
  const rows = mail.rows.filter(r => (held ? r.status === 'held' : ['booked', 'attached', 'skipped'].includes(r.status))).slice(0, 60);
  const [busy, setBusy] = useState(null), [err, setErr] = useState('');
  const run = async (r, action, text) => { setBusy(r.id); setErr(''); try { await act({ action, id: r.id }); await mail.load(); await onSaid(text); } catch (e) { setErr(e.message); } setBusy(null); };
  return (
    <MoneyModal title={held ? 'Orders from email' : 'From your email'} sub={held ? 'An order becomes a bill when its receipt or invoice arrives.' : 'Everything read as a bill, a receipt or an invoice.'} onClose={() => mail.setList(null)}>
      {err && <div role="alert" className="mb-3 text-[14px]" style={{ color: 'rgb(var(--c-coral-deep))' }}>{err}</div>}
      <Card panel>
        {rows.map(r => <div key={r.id} className="px-4 py-3 flex items-center gap-3 border-b last:border-0 flex-wrap" style={hair}>
          <button className="flex-1 min-w-[150px] text-left disabled:cursor-default" disabled={!r.bill_id} onClick={() => onNavigate('bill', r.bill_id)}><span className="block text-[15px] font-semibold text-paper">{supplierOf(r)}</span><span className="block text-[13px] text-muted">{outcome(r, mail.bills[r.bill_id])}, {short(r.received_at)}</span></button>
          <span className="text-[15px] font-semibold text-paper tabular-nums">{totalOf(r) ? fmtMoney(totalOf(r), ccy(r.data)) : ''}</span>
          {r.status === 'booked' && <Plain disabled={!!busy} onClick={() => run(r, 'undo', 'Taken back. The bill is void and it is in your list again.')}>{busy === r.id ? 'Undoing…' : 'Undo'}</Plain>}
          {held && <Plain disabled={!!busy} onClick={() => run(r, 'skip', 'Taken off the list.')}>{busy === r.id ? 'Saving…' : 'Never paid'}</Plain>}
        </div>)}
        {!rows.length && <div className="p-5 text-center text-[14px] text-muted">Nothing here yet.</div>}
      </Card>
    </MoneyModal>
  );
}

export function EmailBillCard({ profile, mail }) {
  const s = mail.settings, [busy, setBusy] = useState(null), [msg, setMsg] = useState(''), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  if (!mail.ready) return null;
  const owner = profile.role === 'owner';
  const check = async () => {
    setBusy('check'); setMsg('Reading your email…');
    try {
      let n = 0, x;
      // Six emails at a time, until there are none left.
      for (let i = 0; i < 40 && alive.current; i++) {
        x = await act({ action: 'check' }); n += x.kept || 0;
        if (x.error || x.skipped || !x.left) break;
        setMsg(`Reading your email, ${x.left} to go…`); await mail.load();
      }
      setMsg(x?.error ? `Stopped: ${x.error}` : x?.skipped ? 'It is already being read. Look again in a minute.' : n ? `${n} found.` : 'Nothing new.');
    } catch (e) { setMsg(e.message); }
    setBusy(null); mail.load();
  };
  const turn = async (on) => { setBusy('turn'); setMsg(''); try { await act({ action: on ? 'turn_on' : 'turn_off' }); await mail.load(); setBusy(null); if (on) check(); } catch (e) { setMsg(e.message); setBusy(null); } };
  const when = s.last_ok_at && new Date(s.last_ok_at);
  const last = when && (day(when.toISOString()) === day(new Date().toISOString()) ? when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : short(when));
  return (
    <section>
      <h2 className="text-[19px] font-bold text-paper mb-3">Bills from email</h2>
      <Card>
        {s.on_now ? <Line icon={s.last_error ? AlertTriangle : Mail} tone={s.last_error ? 'warn' : 'ok'} title={`Reading ${s.email}`} sub={msg || (s.last_error ? `It stopped: ${s.last_error}` : `Every 15 minutes.${last ? ` Last read ${last}.` : ''}`)}>
          <Plain disabled={!!busy} onClick={check}><span className="inline-flex items-center gap-2"><RefreshCw size={15} className={busy === 'check' ? 'animate-spin' : ''} />Check now</span></Plain>
          <Plain onClick={() => mail.setList('done')}>What it found</Plain>
          {owner && <Plain disabled={!!busy} onClick={() => turn(false)}>Turn off</Plain>}
        </Line> : <Line icon={Mail} title="Make bills from my email" sub={msg || (owner ? 'Opens only mail that looks like a bill, a receipt or an order, and the AI reads it. Nothing else is opened or kept. It never pays anyone.' : 'The owner can turn this on.')}>
          {owner && <Go disabled={!!busy} onClick={() => turn(true)}>{busy ? 'Turning on…' : 'Turn on'}</Go>}
        </Line>}
      </Card>
    </section>
  );
}
