// Card fees on a paid invoice (Peter, 3 Dec 2026). Adyen sweeps ServOS card
// money into the POSUP Monzo, so this CRM's bank feed never sees it. Here you
// type what actually reached the bank and the gap is booked as a paid bill in
// Card processing fees (SQL 142, book_invoice_card_fee).
import { useEffect, useState, useCallback } from 'react';
import { supabase } from '../../lib/supabase';
import { X } from 'lucide-react';
import { fmtMoney } from '../../lib/money.js';
import SearchSelect from '../SearchSelect.jsx';

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const fm = (n, c) => (Number(n) < 0 ? '-' + fmtMoney(-Number(n), c || 'GBP') : fmtMoney(Number(n) || 0, c || 'GBP'));

export default function CardFeeButton({ inv, canWrite }) {
  const [payout, setPayout] = useState(undefined); // undefined = loading, null = none
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    if (!inv?.id) return;
    const { data, error } = await supabase.from('card_payout_items').select('payout:card_payouts(*)').eq('invoice_id', inv.id).maybeSingle();
    setPayout(error ? null : (data?.payout || null));
  }, [inv?.id]);
  useEffect(() => { load(); }, [load]);

  const paid = r2(Number(inv?.amount_paid) || 0);
  if (!inv || paid <= 0 || payout === undefined) return null;
  const ccy = inv.currency || 'GBP';

  if (payout) {
    return (
      <>
        <button onClick={() => setOpen(true)} title="Fees taken off before the money reached the bank"
          className="px-3 py-2 rounded-xl text-sm flex items-center gap-1.5 whitespace-nowrap bg-slate-100 text-slate-700 border border-slate-300 font-semibold">
          Fee {fm(payout.fees, ccy)}
        </button>
        {open && <FeeModal inv={inv} payout={payout} canWrite={canWrite} onClose={() => setOpen(false)} onChanged={() => { setOpen(false); load(); }} />}
      </>
    );
  }
  if (!canWrite) return null;
  return (
    <>
      <button onClick={() => setOpen(true)} title="The card company (or PayPal) took a fee before the money reached the bank? Book it here."
        className="btn-ghost px-3 py-2 rounded-xl text-sm whitespace-nowrap">Card fees…</button>
      {open && <FeeModal inv={inv} payout={null} canWrite={canWrite} onClose={() => setOpen(false)} onChanged={() => { setOpen(false); load(); }} />}
    </>
  );
}

function FeeModal({ inv, payout, canWrite, onClose, onChanged }) {
  const ccy = inv.currency || 'GBP';
  const paid = r2(Number(inv.amount_paid) || 0);
  const cardPaid = Array.isArray(inv.stripe_paid_sessions) && inv.stripe_paid_sessions.length > 0;
  const [received, setReceived] = useState('');
  const [fee, setFee] = useState('');
  const [date, setDate] = useState(String(inv.paid_at || new Date().toISOString()).slice(0, 10));
  const [provider, setProvider] = useState(cardPaid ? 'adyen' : 'paypal');
  const [toPosup, setToPosup] = useState(inv.paid_into === 'posup' || cardPaid);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const rec = Number(received) || 0;
  const feeNow = r2(paid - rec);
  const input = 'w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper';
  const stop = (e) => e.stopPropagation();

  const book = async () => {
    setBusy(true); setErr('');
    const { error } = await supabase.rpc('book_invoice_card_fee', {
      p_invoices: [inv.id], p_received: rec, p_date: date, p_provider: provider, p_note: note || null, p_landed_in: toPosup ? 'posup' : null,
    });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    onChanged();
  };
  const undo = async () => {
    setBusy(true); setErr('');
    const { error } = await supabase.rpc('undo_card_payout', { p_payout_id: payout.id });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    onChanged();
  };

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 text-left font-normal" onClick={(e) => { stop(e); onClose(); }}>
      <div className="glass-card w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl" onClick={stop}>
        <div className="px-5 py-4 border-b border-bdr flex items-center justify-between">
          <div className="text-base font-bold text-paper">Card fees · INV-{inv.invoice_number}</div>
          <button onClick={onClose} className="text-muted hover:text-paper"><X size={18} /></button>
        </div>
        <div className="p-4 space-y-3 text-sm">
          {payout ? (
            <>
              <div className="rounded-xl bg-card border border-bdr p-3 space-y-1 tabular-nums">
                <div className="flex justify-between"><span className="text-muted">Customer paid</span><span>{fm(payout.gross, ccy)}</span></div>
                <div className="flex justify-between"><span className="text-muted">{payout.provider === 'stripe' ? 'Stripe' : payout.provider === 'paypal' ? 'PayPal' : 'Adyen'} fees</span><span>{fm(-payout.fees, ccy)}{payout.gross ? ` (${((payout.fees / payout.gross) * 100).toFixed(2)}%)` : ''}</span></div>
                <div className="flex justify-between font-semibold border-t border-bdr pt-1"><span>Reached the bank{payout.landed_in === 'posup' ? ' (POSUP)' : ''}</span><span>{fm(payout.received, ccy)}</span></div>
              </div>
              <div className="text-xs text-muted">Booked {payout.payout_date}{payout.bank_txn_id ? ' from the bank feed' : ''}. The fee is a paid bill in Card processing fees.{payout.note ? ` Note: ${payout.note}` : ''}</div>
              {canWrite && <button disabled={busy} onClick={undo} className="btn-ghost w-full py-2 rounded-xl text-sm disabled:opacity-50">{busy ? 'Working…' : 'Undo the fee'}</button>}
            </>
          ) : (
            <>
              <div className="text-muted">The customer paid {fm(paid, ccy)}. Type what actually reached the bank. The difference is booked as a fee (a paid bill in Card processing fees, no VAT).</div>
              <div className="grid grid-cols-2 gap-2">
                <div><div className="text-[11px] text-dim mb-1">Reached the bank</div>
                  <input autoFocus inputMode="decimal" className={input} value={received} placeholder="0.00"
                    onChange={e => { setReceived(e.target.value); setFee(e.target.value ? String(r2(paid - Number(e.target.value))) : ''); }} /></div>
                <div><div className="text-[11px] text-dim mb-1">Or the fee</div>
                  <input inputMode="decimal" className={input} value={fee} placeholder="0.00"
                    onChange={e => { setFee(e.target.value); setReceived(e.target.value ? String(r2(paid - Number(e.target.value))) : ''); }} /></div>
                <div><div className="text-[11px] text-dim mb-1">Date it landed</div>
                  <input type="date" className={input} value={date} onChange={e => setDate(e.target.value)} /></div>
                <div><div className="text-[11px] text-dim mb-1">Taken by</div>
                  <SearchSelect className={input} value={provider} onChange={e => setProvider(e.target.value)}>
                    <option value="adyen">Adyen</option><option value="stripe">Stripe</option><option value="paypal">PayPal</option>
                  </SearchSelect></div>
              </div>
              <label className="flex items-center gap-2 text-paper"><input type="checkbox" checked={toPosup} onChange={e => setToPosup(e.target.checked)} /> It landed in the POSUP bank</label>
              <input className={input} value={note} onChange={e => setNote(e.target.value)} placeholder="Note, e.g. the Adyen sweep reference (optional)" />
              {rec > 0 && (
                <div className={`text-xs ${feeNow < 0 ? 'text-red-600' : feeNow / paid > 0.05 ? 'text-amber-700' : 'text-muted'}`}>
                  Fee {fm(feeNow, ccy)}{paid ? ` (${((feeNow / paid) * 100).toFixed(2)}%)` : ''}{feeNow < 0 ? '. More than was paid; check the amount.' : feeNow / paid > 0.05 ? '. That is a high fee; check the amount.' : ''}
                </div>
              )}
              {err && <div className="text-xs text-red-600">{err}</div>}
              <button disabled={busy || !(rec > 0) || feeNow < 0} onClick={book} className="btn-glass w-full py-2 rounded-xl font-semibold disabled:opacity-50">
                {busy ? 'Booking…' : `Book ${fm(Math.max(0, feeNow), ccy)} fee`}
              </button>
            </>
          )}
          {payout && err && <div className="text-xs text-red-600">{err}</div>}
        </div>
      </div>
    </div>
  );
}
