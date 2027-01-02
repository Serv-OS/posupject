import { Download } from 'lucide-react';
import { hair } from '../crm/ui.jsx';
import { Go, MoneyModal } from '../money/shared.jsx';
import { downloadPayslip, takenOff, gbp, weAdd } from '../../lib/payslipPdf.js';

export function Sums({ rows, total }) {
  return <div className="rounded-[14px] border overflow-hidden" style={{ borderColor: 'var(--bdr)' }}>{rows.map(([l, a, n], i) => <div key={i} className="px-4 py-2.5 flex items-baseline gap-3 border-b text-[15px] text-paper" style={hair}><span className="flex-1">{l}{n && <span className="block text-[13px] text-muted">{n}</span>}</span><span className="tabular-nums">{gbp(a)}</span></div>)}
    <div className="px-4 py-3 flex gap-3 text-[16px] font-bold text-paper" style={{ background: 'var(--ink-soft)' }}><span className="flex-1">{total[0]}</span><span className="tabular-nums">{gbp(total[1])}</span></div></div>;
}

/** A payslip on the screen, the same for payroll and for the person paid. */
export function SlipBody({ s, mine }) {
  return <div className="space-y-4">
    <Sums rows={s.lines.map(l => [l.label, l.amount, l.note])} total={['Pay before tax', s.gross]} />
    <Sums rows={[...takenOff(s).map(([l, a]) => [l, -a]), ...s.after.map(a => [a.label, a.amount, a.note]), ...(s.expenses ? [['Expenses paid back, no tax', s.expenses]] : [])]} total={[mine ? 'Paid to you' : 'Paid to them', s.toPay]} />
    {s.message && <div className="text-[15px] text-paper whitespace-pre-wrap">{s.message}</div>}
    <div className="text-[14px] text-muted">Tax code {s.taxCode}.{mine ? '' : ` We also pay ${gbp(s.employerNi)} National Insurance${weAdd(s) ? ` and ${gbp(weAdd(s))} into the pension` : ''}.`}{mine && weAdd(s) ? ` We paid ${gbp(weAdd(s))} into your pension, and the government adds ${gbp(s.pensionRelief)} in tax relief.` : ''}</div>
  </div>;
}

export default function SlipView({ name, s, mine, onClose, children }) {
  return <MoneyModal title={name} sub={`Payslip, ${s.print?.month}`} onClose={onClose}><div className="space-y-4"><SlipBody s={s} mine={mine} />
    <div className="flex gap-2 flex-wrap"><Go onClick={() => downloadPayslip(s)}><span className="flex items-center gap-1.5"><Download size={16} /> Download PDF</span></Go>{children}</div></div></MoneyModal>;
}
