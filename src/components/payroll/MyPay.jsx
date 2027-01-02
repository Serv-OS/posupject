import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { fmtMoney } from '../../lib/money.js';
import { downloadPayslip } from '../../lib/payslipPdf.js';
import SlipView from './SlipView.jsx';
import MyDetails from './MyDetails.jsx';
import MyPension from './MyPension.jsx';

/* My pay: a person's own payslips, once the month is approved. The database
 * only ever returns their own. */
export default function MyPay({ profile }) {
  const [rows, setRows] = useState(null);
  const [dates, setDates] = useState(null);
  const [err, setErr] = useState(''), [open, setOpen] = useState(null);
  useEffect(() => {
    supabase.from('payroll_slips').select('id, to_pay, paid_at, detail, run:payroll_runs(payday)').eq('user_id', profile.id)
      .then(({ data, error }) => { if (error) setErr('Your payslips could not be loaded.'); setRows((data || []).sort((a, b) => String(b.run?.payday).localeCompare(String(a.run?.payday)))); });
    supabase.rpc('payroll_dates').then(({ data }) => setDates(data?.[0] || null));
  }, [profile.id]);
  const nth = (n) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
  return (<div className="space-y-5"><MyDetails profile={profile} />
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b border-bdr">
        <div className="text-base font-bold text-paper">My pay</div>
        {dates && <div className="text-[13px] text-muted">Payday is the {nth(dates.payday)}. Send expenses by the {nth(dates.claims_by)} to get them in the same month.</div>}
      </div>
      {err ? <div className="p-5 text-[14px] text-red-600">{err}</div> : !rows ? <div className="p-5 text-[14px] text-muted">Loading</div>
        : rows.length === 0 ? <div className="p-5 text-[14px] text-muted">No payslips yet. They show here once a month is approved.</div>
          : rows.map(r => (
            <div key={r.id} className="px-5 py-3.5 flex items-center gap-3 max-sm:!flex-wrap border-b border-bdr last:border-0">
              <div className="flex-1 min-w-0 max-sm:min-w-[55%]"><div className="text-[15px] font-semibold text-paper">{r.detail?.print?.month}</div><div className="text-[13px] text-muted">{r.paid_at ? 'Paid' : 'To be paid'} {new Date(`${r.paid_at || r.run?.payday}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}</div></div>
              <div className="text-[16px] font-semibold text-paper tabular-nums">{fmtMoney(r.to_pay, 'GBP')}</div>
              <button onClick={() => setOpen(r.detail)} className="min-h-[42px] px-3 rounded-[10px] border border-bdr text-[14px] font-semibold text-paper hover:bg-card">View</button>
              <button onClick={() => downloadPayslip(r.detail)} aria-label={`Download ${r.detail?.print?.month} payslip`} className="min-h-[42px] px-3 rounded-[10px] border border-bdr text-[14px] font-semibold text-paper hover:bg-card flex items-center gap-1.5"><Download size={16} /> PDF</button>
            </div>))}
      {open && createPortal(<SlipView name="Your payslip" s={open} mine onClose={() => setOpen(null)} />, document.body)}
    </div><MyPension rows={rows} failed={!!err} userId={profile.id} /></div>
  );
}
