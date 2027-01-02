import { useState } from 'react';
import { X, Search, ChevronRight, Sparkles } from 'lucide-react';
import { Segmented, Card, hair } from '../crm/ui.jsx';
import { useStickyState } from '../../lib/stickyState';
import { LINE_KINDS, signed, tidyName } from '../../lib/moneyHome.js';
import SearchSelect from '../SearchSelect.jsx';

export const COMPANIES = [['all', 'All'], ['UK', 'ServOS UK'], ['US', 'ServOS US']];
/** The UK or US choice is one choice across all the Money screens. */
export const useCompany = () => useStickyState('money.company', 'all');
export const CompanyPick = ({ value, onChange }) => <Segmented value={value} options={COMPANIES} onChange={onChange} />;

export function MoneyModal({ title, sub, onClose, children }) {
  return (
    <div className="!m-0 fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div role="dialog" aria-label={title} className="w-full sm:max-w-lg max-h-[88vh] flex flex-col rounded-t-[20px] sm:rounded-[20px] border"
        style={{ background: 'var(--surface-solid)', borderColor: 'var(--bdr)', boxShadow: 'var(--shadow-card)' }} onClick={e => e.stopPropagation()}>
        <div className="px-5 pt-5 pb-3 flex items-start gap-3">
          <div className="flex-1 min-w-0"><div className="text-[18px] font-bold text-paper leading-snug">{title}</div>{sub && <div className="text-[14px] text-muted mt-0.5">{sub}</div>}</div>
          <button onClick={onClose} aria-label="Close" className="text-muted hover:text-paper p-1"><X size={20} /></button>
        </div>
        <div className="px-5 pb-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

/** What was this line, when it is not an invoice or a bill. */
export function SomethingElse({ t, accounts, onClose, onPick, onFind, onBill }) {
  const [other, setOther] = useState('');
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const inMoney = Number(t.amount) > 0;
  const bySys = (k) => accounts.find(a => a.system_key === k);
  const go = async (id, keep) => { setBusy(true); await onPick(id, keep); setBusy(false); };
  const rows = LINE_KINDS.filter(k => bySys(k.key) && (inMoney || !k.inOnly));
  const choices = accounts.filter(a => a.active && !a.bank_account_id && !['payable', 'receivable', 'clearing', 'bank_unexplained', 'paid_from_unknown', 'opening'].includes(a.system_key) && !rows.some(r => bySys(r.key)?.id === a.id));
  const row = 'w-full min-h-[52px] px-4 py-2.5 flex items-center gap-3 text-left border-b last:border-0 hover:bg-card transition disabled:opacity-50';
  return (
    <MoneyModal title={`What was ${signed(t.amount, t.currency)}?`} sub={tidyName(t.payee || t.description)} onClose={onClose}>
      <Card panel>
        {onFind && <button className={row} style={hair} onClick={onFind}><Search size={17} className="text-muted shrink-0" /><span className="flex-1"><span className="block text-[15px] font-semibold text-paper">{inMoney ? 'It pays an invoice' : 'It pays a bill or an expense'}</span><span className="block text-[13px] text-muted">Search for it</span></span><ChevronRight size={16} className="text-dim" /></button>}
        {!inMoney && onBill && <button className={row} style={hair} onClick={onBill}><span className="flex-1"><span className="block text-[15px] font-semibold text-paper">A cost with no bill yet</span><span className="block text-[13px] text-muted">Makes the bill, already paid</span></span><ChevronRight size={16} className="text-dim" /></button>}
        {rows.map(k => (
          <button key={k.kind} disabled={busy} className={row} style={hair} onClick={() => go(bySys(k.key).id, k.remember && remember)}>
            <span className="flex-1"><span className="block text-[15px] font-semibold text-paper">{k.label}</span><span className="block text-[13px] text-muted">{k.sub}</span></span>
          </button>
        ))}
      </Card>
      <div className="mt-4 text-[14px] font-semibold text-paper">Something not listed</div>
      <div className="mt-1.5 flex gap-2">
        <div className="flex-1 min-w-0"><SearchSelect className="w-full px-3 py-2.5 bg-card border border-bdr rounded-[10px] text-[15px] text-paper" value={other} onChange={e => setOther(e.target.value)}>
          <option value="">Pick an account</option>{choices.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </SearchSelect></div>
        <button disabled={!other || busy} onClick={() => go(other, remember)} className="btn-glass px-4 rounded-[10px] text-[14px] font-semibold disabled:opacity-50">Book it</button>
      </div>
      {t.payee && <label className="mt-4 flex items-start gap-2.5 text-[14px] text-paper cursor-pointer">
        <input type="checkbox" className="mt-1" checked={remember} onChange={e => setRemember(e.target.checked)} />
        <span>Always do this for {tidyName(t.payee)}<span className="block text-[13px] text-muted">Our own accounts and accounts you pick here, under 1,000. Investment, loans, tax and POSUP always ask.</span></span></label>}
    </MoneyModal>
  );
}

/* The rows and buttons of Money home. */
const TONE = { ok: 'rgb(var(--c-primary-deep))', warn: 'rgb(var(--c-amber-deep))', wait: 'rgb(var(--c-amber-deep))' };
export function Line({ icon: Icon, tone, title, sub, ai, amount, when, children, onClick }) {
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
export function Go({ children, onClick, disabled }) {
  return <button onClick={onClick} disabled={disabled} className="min-h-[42px] px-4 rounded-[10px] text-[14px] font-semibold disabled:opacity-50 transition hover:brightness-105" style={{ background: 'rgb(var(--c-primary))', color: 'rgb(var(--c-ink))' }}>{children}</button>;
}
export function Plain({ children, onClick, disabled }) {
  return <button onClick={onClick} disabled={disabled} className="min-h-[42px] px-4 rounded-[10px] border text-[14px] font-semibold text-paper disabled:opacity-50 transition hover:bg-card" style={{ borderColor: 'rgb(var(--c-text) / .18)', background: 'var(--surface-solid)' }}>{children}</button>;
}
