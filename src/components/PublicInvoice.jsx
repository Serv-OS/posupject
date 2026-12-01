import { useEffect, useState } from 'react';
import { fmtMoney, taxLabelFor } from '../lib/money';
import { amountPaid, balanceDue, creditableLeft, creditNoteLabel, creditState, markPaidAmount, settledAmount } from '../lib/creditNotes';

// Public hosted invoice page (/i/<token>). Branded from support_settings,
// customer pays by card via Stripe Checkout. Credit notes against the invoice
// are listed under the totals, credit applied from another invoice's credit
// note shows as "Credit applied CN-1001" above the balance due, and the Pay
// button asks only for what is left.

const FN = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
const money = (v, currency = 'GBP') => fmtMoney(v, currency);
// A bare date ('2026-09-05') is read as local midnight. new Date() alone reads
// it as UTC midnight, which is still the day before for anyone behind UTC, so a
// US customer saw every date a day early.
const fmtDate = (d) => {
  if (!d) return '';
  const date = new Date(String(d).length <= 10 ? `${d}T00:00:00` : d);
  return isNaN(date) ? String(d) : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
};

export default function PublicInvoice({ token }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [paying, setPaying] = useState(false);
  const qs = new URLSearchParams(window.location.search);
  // Stripe only sent the customer back here when the payment succeeded. Adyen
  // sends them back whatever happened, so that return is not proof of payment:
  // the page shows it as still owing until the webhook says otherwise.
  const justPaid = qs.get('paid') === '1';
  const backFromAdyen = qs.get('from') === 'adyen';

  useEffect(() => { (async () => {
    try {
      const res = await fetch(`${FN}/invoice-public?token=${encodeURIComponent(token)}`);
      const d = await res.json();
      if (!res.ok) setError(d.error || 'Invoice not found.');
      else setData(d);
    } catch { setError('Could not load this invoice.'); }
    setLoading(false);
  })(); }, [token]);

  const pay = async () => {
    setPaying(true); setError('');
    try {
      const res = await fetch(`${FN}/invoice-checkout`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, origin: window.location.origin }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Could not start payment.');
      window.location.href = d.url;
      return;
    } catch (e) { setError(e.message); }
    setPaying(false);
  };

  if (loading) return <Page><div className="text-center text-slate-400 py-20">Loading invoice…</div></Page>;
  if (error && !data) return <Page><div className="text-center text-slate-600 py-20">{error}</div></Page>;

  const { invoice: inv, seller, company, contact, location, items } = data;
  const creditNotes = data.credit_notes || [];
  const accent = seller.accent || '#15C26A';
  const isPaid = inv.status === 'paid' || justPaid;
  const currency = inv.currency || 'GBP';
  const taxLabel = taxLabelFor(currency);

  // The app and the edge functions deploy separately, so an invoice-public
  // without amount_credited, amount_allocated or balance_due can still answer
  // for a while. The same rules from creditNotes.js fill balance_due in (as no
  // credit) rather than break the page.
  const credited = Number(inv.amount_credited) || 0;
  const allocated = Number(inv.amount_allocated) || 0;
  const sums = { ...inv, amount_credited: credited, amount_allocated: allocated };
  const balance = inv.balance_due != null ? Math.max(0, Number(inv.balance_due) || 0) : balanceDue(sums);
  const paid = amountPaid(sums);
  const credit = creditState(sums);
  // Nothing left to pay (credit, or credit plus a payment) settles the invoice:
  // it is not overdue and there is no Pay button.
  const settled = !isPaid && balance <= 0;
  const overdue = !isPaid && !settled && !!inv.overdue;
  const showBalance = credited > 0 || allocated > 0 || (paid > 0 && !isPaid);

  // Credit applied from other invoices' credit notes: one row each. Without
  // the rows (an older invoice-public) the total still shows as one row.
  const applied = (data.credit_applied || []).filter((a) => Number(a?.amount) > 0);
  const appliedRows = applied.length ? applied : allocated > 0 ? [{ amount: allocated }] : [];
  // Back from Stripe before the payment has been recorded: the card paid the
  // balance, so the rows show it paid rather than a balance still owing.
  const pendingPaid = justPaid && inv.status !== 'paid';
  const confirming = backFromAdyen && inv.status !== 'paid';
  const cashRow = pendingPaid ? markPaidAmount(sums) : paid;
  const balanceRow = pendingPaid ? 0 : balance;
  // Settled beyond what the invoice now asks for (paid, then credited): that
  // money is on the invoice's credit notes, so the rows say so rather than
  // print sums that do not add up.
  const overpaid = inv.status === 'paid' ? Math.max(0, Math.round((settledAmount(sums) - creditableLeft(sums)) * 100) / 100) : 0;

  return (
    <Page>
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        {/* Header */}
        <div className="px-8 py-6 flex items-start justify-between gap-4 border-b border-slate-100">
          <div>
            {seller.logo_url
              ? <img src={seller.logo_url} alt={seller.name} className="h-12 object-contain mb-2" />
              : <div className="text-2xl font-bold text-slate-900 mb-1">{seller.name}</div>}
            <div className="text-xs text-slate-500 whitespace-pre-line">{[seller.address, seller.email, seller.phone].filter(Boolean).join('\n')}</div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-xs font-bold uppercase tracking-widest text-slate-400">Invoice</div>
            <div className="text-xl font-bold text-slate-900">INV-{inv.number}</div>
            <div className="text-xs text-slate-500 mt-1">Issued {fmtDate(inv.issue_date)}</div>
            {inv.due_date && <div className="text-xs text-slate-500">Due {fmtDate(inv.due_date)}</div>}
            {inv.po_number && <div className="text-xs text-slate-500">PO {inv.po_number}</div>}
            <div className="mt-2 flex flex-wrap justify-end gap-1.5">
              {isPaid || (settled && paid > 0)
                ? <Badge bg="#d1fae5" color="#065f46">Paid</Badge>
                : settled && credit !== 'none'
                  ? <Badge bg="#e0e7ff" color="#3730a3">Credited</Badge>
                  : overdue
                    ? <Badge bg="#fee2e2" color="#991b1b">Overdue</Badge>
                    : <Badge bg="#fef3c7" color="#92400e">Awaiting payment</Badge>}
              {credit === 'part' && <Badge bg="#f1f5f9" color="#475569">Part credited</Badge>}
              {credit === 'full' && (isPaid || paid > 0) && <Badge bg="#f1f5f9" color="#475569">Credited</Badge>}
            </div>
          </div>
        </div>

        {/* Bill to */}
        {(company || contact || location) && (
          <div className="px-8 py-4 border-b border-slate-100">
            <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-1">Billed to</div>
            <div className="text-sm text-slate-800 font-semibold">{company?.name || contact?.name}</div>
            {location && <div className="text-xs text-slate-500">{location.name}{location.address ? ` · ${location.address}` : ''}</div>}
            {company?.address && <div className="text-xs text-slate-500">{company.address}</div>}
            {contact && company && <div className="text-xs text-slate-500">Attn: {contact.name}</div>}
          </div>
        )}

        {/* Lines */}
        <div className="px-8 py-5">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-[10px] font-bold uppercase tracking-widest text-slate-400 border-b border-slate-100">
                <th className="text-left py-2 font-bold">Item</th>
                <th className="text-right py-2 font-bold w-14">Qty</th>
                <th className="text-right py-2 font-bold w-24">Price</th>
                <th className="text-right py-2 font-bold w-14">{taxLabel}</th>
                <th className="text-right py-2 font-bold w-24">Amount</th>
              </tr>
            </thead>
            <tbody>
              {items.map(it => (
                <tr key={it.id} className="border-b border-slate-50">
                  <td className="py-2.5">
                    <div className="text-slate-800 font-medium">{it.name}</div>
                    {it.description && <div className="text-xs text-slate-500 whitespace-pre-line">{it.description}</div>}
                  </td>
                  <td className="py-2.5 text-right text-slate-600 tabular-nums">{Number(it.qty)}</td>
                  <td className="py-2.5 text-right text-slate-600 tabular-nums">{money(it.unit_price, currency)}</td>
                  <td className="py-2.5 text-right text-slate-600 tabular-nums">{Number(it.tax_rate ?? 0)}%</td>
                  <td className="py-2.5 text-right text-slate-800 font-medium tabular-nums">{money(Number(it.qty) * Number(it.unit_price), currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Totals */}
          <div className="flex justify-end mt-4">
            <div className="w-60 space-y-1.5 text-sm">
              <div className="flex justify-between text-slate-500"><span>Subtotal</span><span className="tabular-nums">{money(inv.subtotal, currency)}</span></div>
              <div className="flex justify-between text-slate-500"><span>{taxLabel}</span><span className="tabular-nums">{money(inv.tax_amount, currency)}</span></div>
              {showBalance ? <>
                <div className="flex justify-between font-semibold text-slate-800 pt-1.5 border-t border-slate-200"><span>Total</span><span className="tabular-nums">{money(inv.total, currency)}</span></div>
                {credited > 0 && <div className="flex justify-between text-slate-500"><span>Credit notes</span><span className="tabular-nums">-{money(credited, currency)}</span></div>}
                {/* A paid invoice that was credited afterwards was paid more than
                    it now asks for. That refund lives on the credit note, so
                    here the rows stop at what the invoice now comes to. With
                    credit applied from another invoice, the rows go on down to
                    the balance, since the credit is part of how it was settled. */}
                {isPaid && !appliedRows.length ? (
                  <div className="flex justify-between text-base font-bold text-slate-900 pt-1.5 border-t border-slate-200"><span>Total after credit</span><span className="tabular-nums">{money(creditableLeft(sums), currency)}</span></div>
                ) : <>
                  {appliedRows.map((a, i) => {
                    const label = creditNoteLabel(a.number);
                    return (
                      <div key={`${label}-${i}`} className="flex justify-between gap-3 text-slate-500">
                        {/* CN-1003 kept whole, so a narrow phone never breaks it at the hyphen. */}
                        <span className="min-w-0">
                          Credit applied{label ? ' ' : ''}
                          {label && (a.public_token
                            ? <a href={`/c/${encodeURIComponent(a.public_token)}`} className="font-semibold whitespace-nowrap" style={{ color: accent }}>{label}</a>
                            : <span className="whitespace-nowrap">{label}</span>)}
                        </span>
                        <span className="tabular-nums shrink-0">-{money(a.amount, currency)}</span>
                      </div>
                    );
                  })}
                  {cashRow > 0 && <div className="flex justify-between text-slate-500"><span>Paid</span><span className="tabular-nums">-{money(cashRow, currency)}</span></div>}
                  <div className="flex justify-between text-base font-bold text-slate-900 pt-1.5 border-t border-slate-200"><span>Balance due</span><span className="tabular-nums">{money(balanceRow, currency)}</span></div>
                  {overpaid > 0 && <div className="text-xs text-slate-500 text-right">{money(overpaid, currency)} more was paid than is now owed.{creditNotes.length ? ' It is on the credit notes below.' : ''}</div>}
                </>}
              </> : (
                <div className="flex justify-between text-base font-bold text-slate-900 pt-1.5 border-t border-slate-200"><span>Total due</span><span className="tabular-nums">{money(inv.total, currency)}</span></div>
              )}
            </div>
          </div>
        </div>

        {/* Credit notes: each opens its own page (/c/<token>) */}
        {creditNotes.length > 0 && (
          <div className="px-8 pb-5">
            <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-1.5">Credit notes</div>
            <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
              {creditNotes.map((cn) => {
                const label = creditNoteLabel(cn.number ?? cn.credit_number);
                const body = <>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-800">{label}</div>
                    {cn.issue_date && <div className="text-xs text-slate-500">Issued {fmtDate(cn.issue_date)}</div>}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-sm font-semibold text-slate-800 tabular-nums">-{money(cn.total, currency)}</span>
                    {cn.public_token && <span className="text-xs font-semibold" style={{ color: accent }}>View</span>}
                  </div>
                </>;
                const row = 'flex items-center justify-between gap-3 px-4 py-2.5';
                return cn.public_token
                  ? <a key={cn.public_token} href={`/c/${encodeURIComponent(cn.public_token)}`} className={`${row} hover:bg-slate-50`}>{body}</a>
                  : <div key={label} className={row}>{body}</div>;
              })}
            </div>
          </div>
        )}

        {/* Pay */}
        <div className="px-8 pb-6">
          {isPaid ? (
            <div className="rounded-xl p-4 text-center font-semibold" style={{ background: '#ecfdf5', color: '#065f46' }}>
              ✓ Paid{inv.paid_at ? ` on ${fmtDate(inv.paid_at.slice(0, 10))}` : ''} — thank you!
            </div>
          ) : settled ? (
            <div className="rounded-xl p-4 text-center font-semibold bg-slate-50 text-slate-700">
              Nothing left to pay on this invoice.
            </div>
          ) : (
            <>
              {/* Back from the card page: the payment is confirmed by the
                  webhook, not by the customer landing here, so the page says
                  it is checking rather than claiming either way. */}
              {confirming && (
                <div className="rounded-xl p-3 mb-2 text-center text-sm bg-slate-50 text-slate-600">
                  Checking your payment with the bank. If it went through, this page will show it shortly.
                </div>
              )}
              {/* Monthly invoices (Peter, 1 Dec 2026): paying with no card on file
                  saves the card, so the next invoices charge themselves. Said
                  plainly before they press Pay; the same words are kept with
                  the card. */}
              {inv.saves_card && (
                <div className="rounded-xl p-4 mb-3 text-left border-2" style={{ borderColor: '#f59e0b', background: '#fffbeb' }}>
                  <div className="font-bold text-slate-900 text-base">This is a monthly invoice: your card will be saved</div>
                  <div className="text-sm text-slate-700 mt-1">When you pay, we save your card and charge it automatically for each monthly invoice on its date. You get a receipt every time. Contact us to change or remove the card.</div>
                  {inv.card_consent && <div className="text-[11px] text-slate-500 mt-2">{inv.card_consent}</div>}
                </div>
              )}
              {inv.card_on_file && (
                <div className="rounded-xl p-3 mb-3 text-sm bg-slate-50 text-slate-600 text-center">
                  Future monthly invoices are charged automatically to your {inv.card_on_file}.
                </div>
              )}
              <button onClick={pay} disabled={paying}
                className="w-full py-3.5 rounded-xl text-white font-bold text-base transition hover:opacity-90 disabled:opacity-50"
                style={{ background: accent }}>
                {paying ? 'Redirecting…' : inv.saves_card ? `Pay ${money(balance, currency)} and save card` : `Pay ${money(balance, currency)} by card`}
              </button>
              {error && <div className="text-sm text-red-600 text-center mt-2">{error}</div>}
              <div className="text-[11px] text-slate-400 text-center mt-2">Secure card payment</div>
            </>
          )}
        </div>

        {/* Terms */}
        {(inv.terms || inv.notes) && (
          <div className="px-8 py-4 bg-slate-50 border-t border-slate-100">
            {inv.notes && <div className="text-xs text-slate-600 mb-2 whitespace-pre-wrap">{inv.notes}</div>}
            {inv.terms && <>
              <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-1">Terms</div>
              <div className="text-[11px] text-slate-500 whitespace-pre-wrap leading-relaxed">{inv.terms}</div>
            </>}
          </div>
        )}
      </div>
      <div className="mt-4 bg-white rounded-2xl border border-slate-200 border-l-4 px-6 py-4" style={{ borderLeftColor: accent }}>
        <div className="text-sm font-bold text-slate-900">Your billing account</div>
        <div className="text-sm text-slate-600 mt-1">See all your invoices, pay, and change or remove your saved card. Sign in with your email address.</div>
        <a href="/account" className="inline-block mt-3 px-4 py-2 rounded-lg border-2 text-sm font-semibold" style={{ borderColor: accent, color: accent }}>Open my billing account</a>
        <div className="text-xs text-slate-500 mt-3">Use ServOS? It is also in your Back Office under <b>Settings &gt; Billing</b>.</div>
      </div>
      {seller.footer && <div className="text-center text-[11px] text-slate-500 whitespace-pre-line pt-3 px-2">{seller.footer}</div>}
      <div className="text-center text-[10px] text-slate-300 pt-3">Powered by ServOS</div>
    </Page>
  );
}

// Shared with PublicCreditNote so the two public pages keep the same look.
export function Page({ children }) {
  return (
    <div className="min-h-screen w-full bg-slate-100 py-8 px-4">
      <div className="max-w-2xl mx-auto">{children}</div>
    </div>
  );
}
export function Badge({ bg, color, children }) {
  return <span className="inline-block px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase tracking-wide" style={{ background: bg, color }}>{children}</span>;
}
