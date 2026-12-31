import { Fragment, useEffect, useRef, useState } from 'react';
import { customerLines, customerRecurring, groupQuoteLines, lineCaption, saasStartText } from '../lib/quoteLines';
import { LogoLockup } from './ServOSLogo.jsx';
import SignaturePad from './SignaturePad.jsx';
import { fmtMoney, fmtMoney0, taxLabelFor } from '../lib/money';
import { fmtDay } from '../lib/day';

const FN = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
const money = (v, c = 'GBP') => fmtMoney(v, c);
const money0 = (v, c = 'GBP') => fmtMoney0(v, c);
const pct = (v) => v == null ? '—' : `${Number(v).toFixed(2)}%`;
const CAT = { hardware: 'Hardware', services: 'Services', saas: 'SaaS plan', payments: 'Payments' };
// The customer may be anywhere: a quote date is a day, not an instant.
const fmtDate = (d) => fmtDay(d, { day: 'numeric', month: 'long', year: 'numeric' });

export default function PublicQuote({ token }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  // Save the card used for the deposit for the monthly software invoices.
  const [saveCard, setSaveCard] = useState(false);
  const params = new URLSearchParams(window.location.search);
  const paid = params.get('paid') === '1';          // Stripe only redirects here on success
  // Adyen sends every outcome back to one url, so a return proves nothing. The
  // page waits for the webhook instead of announcing a payment that may have
  // failed, which is the mistake this whole page was fixed for.
  const [checking, setChecking] = useState(params.get('from') === 'adyen');

  const padRef = useRef(null);

  // Coming back from the card page: look again a few times while the webhook
  // lands, rather than making the customer refresh.
  useEffect(() => {
    if (!checking) return;
    let stop = false;
    const times = [3000, 6000, 12000];
    times.forEach((ms, i) => setTimeout(async () => {
      if (stop) return;
      try {
        const res = await fetch(`${FN}/quote-public?token=${encodeURIComponent(token)}`);
        const d = await res.json();
        if (res.ok && !stop) {
          setData(d);
          if (d?.quote?.paid) { setChecking(false); stop = true; }
          else if (i === times.length - 1) setChecking(false);
        }
      } catch { /* leave the page as it is */ }
    }, ms));
    return () => { stop = true; };
  }, [checking, token]);

  useEffect(() => { (async () => {
    try {
      const res = await fetch(`${FN}/quote-public?token=${encodeURIComponent(token)}`);
      const d = await res.json();
      if (!res.ok) setError(d.error || 'Quote not found.');
      else { setData(d); setName(d.contact?.name || ''); }
    } catch { setError('Could not load this quote.'); }
    setLoading(false);
  })(); }, [token]);

  const clearSig = () => padRef.current?.clear();
  const typedSig = () => {
    if (!name.trim()) { setError('Please type your full name first.'); return; }
    if (padRef.current?.signWithName(name)) setError('');
  };

  const submit = async () => {
    if (!name.trim()) { setError('Please type your full name.'); return; }
    if (!padRef.current || padRef.current.isEmpty()) { setError('Please sign in the box, or tap "Use my typed name".'); return; }
    setSubmitting(true); setError('');
    const signature = padRef.current.toDataURL();
    try {
      const res = await fetch(`${FN}/quote-public`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, name: name.trim(), signature }) });
      const d = await res.json();
      if (!res.ok) { setError(d.error || 'Could not submit.'); setSubmitting(false); return; }
      // Deal is closed-won on signature; still collect payment if the quote requires it
      if (d.needs_payment) {
        const cs = await fetch(`${FN}/quote-checkout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, origin: window.location.origin, saveCard }) });
        const cd = await cs.json();
        if (cs.ok && cd.url) { window.location.href = cd.url; return; }
        // Payment couldn't start (e.g. Stripe not connected) — signature + close already done
        setDone(true); setSubmitting(false); return;
      }
      // Signed. Never leave the button spinning, whatever came back.
      setDone(true); setSubmitting(false);
    } catch { setError('Could not submit. Please try again.'); setSubmitting(false); }
  };

  // Start the card page again for a quote that is signed but unpaid.
  const payNow = async () => {
    setSubmitting(true); setError('');
    try {
      const cs = await fetch(`${FN}/quote-checkout`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, origin: window.location.origin, saveCard }),
      });
      const cd = await cs.json();
      if (cs.ok && cd.url) { window.location.href = cd.url; return; }
      setError(cd.error || 'We could not open the payment page. Please contact us and we will send you a payment link.');
    } catch {
      setError('We could not open the payment page. Please contact us and we will send you a payment link.');
    }
    setSubmitting(false);
  };

  // No card payment at signing: go to the card set up page for monthly billing.
  const addCard = async () => {
    setSubmitting(true); setError('');
    try {
      const r = await fetch(`${FN}/card-setup`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'from_quote', quoteToken: token }),
      });
      const d = await r.json();
      if (r.ok && d.token) { window.location.href = `/card/${d.token}`; return; }
      setError(d.error || 'We could not open the card page. Please contact us.');
    } catch {
      setError('We could not open the card page. Please contact us.');
    }
    setSubmitting(false);
  };

  const wrap = (children) => (
    <div className="min-h-screen w-full bg-slate-100 py-6 px-3 sm:px-4 flex justify-center">
      <div className="w-full max-w-3xl">{children}</div>
    </div>
  );

  if (loading) return wrap(<div className="text-center text-slate-400 text-sm py-16">Loading quote…</div>);
  if (error && !data) return wrap(<div className="text-center text-slate-600 text-sm py-16">{error}</div>);

  const q = data.quote;
  const cur = q.currency || 'GBP'; // old signed quotes carry no currency -> GBP
  const seller = data.seller || {};
  const accent = seller.accent || '#E8743C';
  const accepted = paid || done || ['signed', 'paid', 'won'].includes(q.status);
  // Settled = the money is in, from the money columns (or the ?paid=1 return
  // Stripe sends us). A status of 'won' says the deal closed, never that it
  // was paid. `owes` is what puts the Pay now button on an accepted quote, so
  // a failed card page does not need a brand new quote link.
  const settled = paid || q.paid === true;
  const owes = accepted && !settled && q.owes_payment === true;
  const due = q.payment_terms === 'deposit' && q.deposit_percent
    ? Math.round(Number(q.one_off_total || 0) * Number(q.deposit_percent)) / 100
    : Number(q.one_off_total || 0);
  // What the customer pays for software, from the software lines alone.
  // quotes.recurring_arr is never used here: it includes our card margin
  // estimate, which made two quotes for the same software show different
  // yearly totals. The customer sees a monthly price (and a yearly one only
  // for lines billed yearly) plus their card rates, nothing else.
  // The lines with a payments line's figures already dropped: the price typed
  // on one is our yearly margin estimate, and the customer must never see it
  // in any column. The server drops the same fields; this is the second lock.
  const items = customerLines(data.items || []);
  const rec = customerRecurring(items);
  const tax = taxLabelFor(cur);
  const hasRates = !!(q.card_processing && (q.card_processing.rows || []).length);
  // Software billed monthly or yearly: the card can pay those invoices too.
  const software = (rec.hasMonthly || rec.hasAnnual) && q.cards_on === true;
  const cardLine = `Save this card and charge it for my ${seller.name || 'ServOS'} software invoices on their billing date. I can replace or remove it at any time.`;
  const consentBox = software && (
    <label className="flex items-start gap-2 text-left text-xs text-slate-600 mt-3 cursor-pointer">
      <input type="checkbox" checked={saveCard} onChange={e => setSaveCard(e.target.checked)} className="mt-0.5 w-4 h-4 shrink-0" />
      <span>{cardLine}</span>
    </label>
  );
  const billedHow = rec.hasMonthly && rec.hasAnnual ? 'monthly, or yearly where a line says so' : rec.hasAnnual ? 'annually' : 'monthly';
  // A payments line has no qty, unit price, discount or total to show: it is
  // charged per transaction at the rates below, so those cells read as blank.
  const isPay = (it) => it.category === 'payments';
  // Amount column: software says how often, card processing has no yearly
  // figure at all because it is charged per transaction at the rates below.
  const amountFor = (it) => {
    if (it.category === 'payments') return <span className="font-sans text-xs text-slate-500">{hasRates ? 'per transaction, see rates below' : 'per transaction'}</span>;
    return <>{money(it.line_total, cur)}{it.billing_type === 'monthly' ? '/mo' : it.billing_type === 'annual' ? '/yr' : ''}</>;
  };

  // Food hall quote: what each unit costs, one off and per month (ex tax).
  const units = (() => {
    if (!items.some(it => it.unit_name)) return [];
    const m = new Map();
    for (const it of items) {
      if (isPay(it)) continue;
      const k = it.unit_name || '';
      const r = m.get(k) || { name: k, oneOff: 0, monthly: 0, annual: 0 };
      const v = Number(it.line_total) || 0;
      if (it.billing_type === 'one_off') r.oneOff += v; else if (it.billing_type === 'monthly') r.monthly += v; else if (it.billing_type === 'annual') r.annual += v;
      m.set(k, r);
    }
    return [...m.values()].sort((a, b) => (a.name ? 0 : 1) - (b.name ? 0 : 1));
  })();

  return wrap(
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
      {/* Header */}
      <div className="px-6 sm:px-8 py-6 border-b border-slate-200 flex items-start justify-between gap-4 flex-wrap">
        {seller.logo_url ? <img src={seller.logo_url} alt={seller.name} className="h-20 sm:h-24 object-contain" /> : <LogoLockup size={48} />}
        <div className="text-right text-sm">
          <div className="text-lg font-bold text-slate-800">Order Form</div>
          <div className="text-slate-500">Quote #{q.number}</div>
          <div className="text-slate-400 text-xs mt-1">Issued {fmtDate(q.created_at)}</div>
          {q.valid_until && <div className="text-slate-400 text-xs">Valid until {fmtDate(q.valid_until)}</div>}
        </div>
      </div>

      {/* From / To */}
      <div className="px-6 sm:px-8 py-5 grid grid-cols-1 sm:grid-cols-2 gap-6 border-b border-slate-200">
        <div>
          <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-1">From</div>
          <div className="text-sm font-semibold text-slate-800">{seller.name}</div>
          {seller.address && <div className="text-xs text-slate-500 whitespace-pre-line">{seller.address}</div>}
          {seller.email && <div className="text-xs text-slate-500">{seller.email}</div>}
          {seller.phone && <div className="text-xs text-slate-500">{seller.phone}</div>}
        </div>
        <div>
          <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-1">Prepared for</div>
          <div className="text-sm font-semibold text-slate-800">{data.company?.name || data.contact?.name || '—'}</div>
          {data.company?.address && <div className="text-xs text-slate-500">{data.company.address}</div>}
          {data.location && (
            <div className="text-xs text-slate-500 mt-1">
              <span className="text-slate-400">Install at:</span> {data.location.name}{data.location.address ? `, ${data.location.address}` : ''}
            </div>
          )}
          {data.contact && (
            <div className="text-xs text-slate-500 mt-1">
              {data.contact.name}{data.contact.email ? ` · ${data.contact.email}` : ''}
            </div>
          )}
        </div>
      </div>

      {/* Line items */}
      <div className="px-6 sm:px-8 py-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-[10px] font-bold uppercase tracking-wide text-slate-400 border-b border-slate-200">
              <th className="text-left py-2">Item</th>
              <th className="text-center py-2 w-12">Qty</th>
              <th className="text-right py-2 w-20">Unit</th>
              <th className="text-right py-2 w-14">Disc</th>
              <th className="text-right py-2 w-24">Total</th>
            </tr>
          </thead>
          <tbody>
            {/* Hardware and setup first, then software, then card processing.
                Each section says when it is paid, and every software line says
                when its billing starts, because that is the promise being signed. */}
            {groupQuoteLines(items).map(g => (
              <Fragment key={g.category}>
                <tr className="bg-slate-50">
                  <td colSpan={5} className="pt-3 pb-1 pr-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    {g.title}
                    <span className="normal-case tracking-normal font-normal text-slate-400"> · {g.category === 'saas' ? `billed ${billedHow}, ${saasStartText(q.saas_start_days)}` : g.note}</span>
                  </td>
                </tr>
                {g.items.map(it => (
                  <tr key={it.id} className="border-b border-slate-100 align-top">
                    <td className="py-2.5 pr-2">
                      {it.unit_name && <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">For {it.unit_name}</div>}
                      <div className="font-medium text-slate-800">{it.name}</div>
                      {it.description && <div className="text-xs text-slate-500 mt-0.5 whitespace-pre-line">{it.description}</div>}
                      {/* Card processing has no billing schedule of its own (its
                          section already says per transaction), so a payments
                          line typed as monthly must not read "billed monthly". */}
                      {it.category !== 'payments' && lineCaption(it, q.saas_start_days) && <div className="text-[10px] text-slate-400 mt-0.5">{lineCaption(it, q.saas_start_days)}</div>}
                    </td>
                    <td className="py-2.5 text-center text-slate-600">{isPay(it) ? '—' : it.qty}</td>
                    <td className="py-2.5 text-right text-slate-600">{isPay(it) ? '—' : money(it.unit_price, cur)}</td>
                    <td className="py-2.5 text-right text-slate-500">{!isPay(it) && it.discount > 0 ? `${it.discount}%` : '—'}</td>
                    <td className="py-2.5 text-right font-mono text-slate-800">{amountFor(it)}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
        {units.length > 0 && (
          <div className="mt-4 rounded-xl border border-slate-200 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">By unit (ex {tax})</div>
            {units.map(u => (
              <div key={u.name || 'all'} className="flex items-baseline gap-3 text-sm py-0.5">
                <span className="flex-1 text-slate-700">{u.name || 'All units'}</span>
                <span className="font-mono text-slate-800">{money(u.oneOff, cur)}</span>
                <span className="font-mono text-slate-500 w-28 text-right">{u.monthly ? `${money(u.monthly, cur)}/mo` : u.annual ? `${money(u.annual, cur)}/yr` : ''}</span>
              </div>
            ))}
            <div className="text-xs text-slate-500 mt-1">One signature covers every unit. You get one bill. Each unit's software starts on the day that unit goes live.</div>
          </div>
        )}
      </div>

      {/* Totals */}
      <div className="px-6 sm:px-8 py-4 bg-slate-50 border-y border-slate-200">
        <div className="ml-auto max-w-xs space-y-1">
          <Row k={`One-off subtotal (ex ${tax})`} v={money(q.one_off_subtotal, cur)} />
          <Row k={tax} v={money(q.tax_amount, cur)} />
          <Row k="Due on acceptance" v={money(q.one_off_total, cur)} bold accent={accent} />
          {/* Software is quoted ex tax like everything else, with the tax on
              top. Monthly lines and yearly lines are never added together: a
              figure that says "per month" is exactly what leaves the account
              each month. The tax row is left out when there is none to pay. */}
          {rec.hasMonthly && (
            <div className="pt-2 mt-2 border-t border-slate-200 space-y-1">
              <Row k={`Software per month (ex ${tax})`} v={money(rec.monthlyEx, cur)} sub />
              {rec.monthlyTax > 0 && <Row k={`${tax} per month`} v={money(rec.monthlyTax, cur)} sub />}
              <Row k={`Software per month (inc ${tax})`} v={money(rec.monthlyInc, cur)} />
            </div>
          )}
          {rec.hasAnnual && (
            <div className="pt-2 mt-2 border-t border-slate-200 space-y-1">
              <Row k={`Software per year (ex ${tax})`} v={money(rec.annualEx, cur)} sub />
              {rec.annualTax > 0 && <Row k={`${tax} per year`} v={money(rec.annualTax, cur)} sub />}
              <Row k={`Software per year (inc ${tax})`} v={money(rec.annualInc, cur)} />
            </div>
          )}
        </div>
        {q.go_live_date && <div className="text-xs text-slate-500 mt-3">Planned go-live: <strong>{fmtDate(q.go_live_date)}</strong></div>}
        {(rec.hasMonthly || rec.hasAnnual) && <div className="text-xs text-slate-600 mt-1">Software is billed {billedHow}, <strong>{saasStartText(q.saas_start_days)}</strong>. Nothing for software is charged today.</div>}
      </div>

      {/* Card-processing rates */}
      {hasRates && (
        <div className="px-6 sm:px-8 py-5 border-b border-slate-200">
          <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-3">Your card processing rates</div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-[10px] font-bold uppercase tracking-wide text-slate-400 border-b border-slate-200">
                <th className="text-left py-2">Card type</th>
                <th className="text-right py-2">Rate</th>
                <th className="text-right py-2">Per transaction</th>
              </tr>
            </thead>
            <tbody>
              {(q.card_processing.rows || []).map((r, i) => (
                <tr key={i} className="border-b border-slate-100">
                  <td className="py-2 text-slate-700">{r.label}{r.channel ? <span className="text-slate-400 text-xs"> · {r.channel}</span> : ''}</td>
                  <td className="py-2 text-right text-slate-800 font-medium">{pct(r.rate)}</td>
                  <td className="py-2 text-right text-slate-800 font-medium">{r.txn != null ? `${r.txn}${(q.card_processing?.currency || cur) === 'USD' ? '¢' : 'p'}` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Terms */}
      {q.terms && (
        <div className="px-6 sm:px-8 py-4 border-b border-slate-200">
          <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-1">Terms &amp; conditions</div>
          <div className="text-xs text-slate-600 whitespace-pre-wrap leading-relaxed">{q.terms}</div>
        </div>
      )}

      {/* Acceptance */}
      <div className="px-6 sm:px-8 py-6">
        <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 mb-3">Acceptance</div>
        {accepted ? (
          <div className="text-center py-4">
            <div className={`w-12 h-12 rounded-full flex items-center justify-center text-2xl mx-auto mb-2 ${settled ? 'bg-emerald-100 text-emerald-600' : 'bg-amber-100 text-amber-600'}`}>{settled ? '✓' : '!'}</div>
            {/* Paid means PAID. The old line read the status, and 'won' is set
                the moment the deal closes on signature, so a quote nobody had
                paid told the customer "Accepted & paid". */}
            <div className="text-lg font-bold text-slate-800">{settled ? 'Accepted & paid' : 'Accepted & signed'}</div>
            {q.signed_by_name && <div className="text-sm text-slate-500">Signed by {q.signed_by_name}</div>}
            {checking ? (
              <div className="text-sm text-slate-500 mt-2">Checking your payment with the bank…</div>
            ) : owes ? (
              <>
                <div className="text-sm text-amber-700 mt-2">
                  Payment of {money(due, cur)} has not gone through yet.
                </div>
                {error && <div className="text-sm text-red-600 mt-2">{error}</div>}
                <button onClick={payNow} disabled={submitting}
                  style={{ backgroundColor: accent }}
                  className="mt-3 px-6 py-3 text-white text-sm font-semibold rounded-lg transition hover:opacity-90 disabled:opacity-50">
                  {submitting ? 'Opening…' : `Pay ${money(due, cur)} now`}
                </button>
                <div className="max-w-sm mx-auto">{consentBox}</div>
                <div className="text-xs text-slate-400 mt-2">Your signature is saved, you do not need to sign again.</div>
              </>
            ) : (
              <>
                <div className="text-sm text-slate-500">Thank you — we'll be in touch to get you started.</div>
                {software && q.payment_terms === 'invoice_later' && (
                  <div className="mt-4">
                    {error && <div className="text-sm text-red-600 mb-2">{error}</div>}
                    <button onClick={addCard} disabled={submitting}
                      className="px-5 py-2.5 text-sm font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                      {submitting ? 'Opening…' : 'Add a card for monthly billing'}
                    </button>
                    <div className="text-xs text-slate-400 mt-1.5">Your software invoices are then paid automatically.</div>
                  </div>
                )}
              </>
            )}
          </div>
        ) : q.expired ? (
          <div className="text-center text-slate-500 text-sm py-4">This quote has expired. Please contact us for an updated quote.</div>
        ) : (
          <>
            <div className="text-sm text-slate-600 mb-3">By signing below you accept this order form and its terms.</div>
            {/* text-base: iOS zooms the whole page into any input under 16px and leaves it zoomed. */}
            <input value={name} onChange={e => setName(e.target.value)} placeholder="Type your full name"
              autoComplete="name" enterKeyHint="done"
              className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-base mb-3 focus:outline-none focus:ring-2 focus:ring-orange-400" />
            <div className="text-xs text-slate-500 mb-1">Draw your signature</div>
            <SignaturePad ref={padRef} onChange={(ink) => { if (ink) setError(''); }} />
            <div className="flex items-center justify-between mt-1.5">
              <button type="button" onClick={clearSig} className="text-xs text-slate-400 py-1.5 hover:text-slate-600">Clear signature</button>
              <button type="button" onClick={typedSig} className="text-xs font-semibold py-1.5 hover:underline" style={{ color: accent }}>Use my typed name</button>
            </div>
            {q.payment_terms !== 'invoice_later' && consentBox}
            {error && <div className="text-sm text-red-600 mt-2">{error}</div>}
            <button onClick={submit} disabled={submitting}
              style={{ backgroundColor: accent }}
              className="w-full mt-3 py-3 text-white text-sm font-semibold rounded-lg transition hover:opacity-90 disabled:opacity-50">
              {submitting ? 'Processing…'
                : q.payment_terms === 'invoice_later' ? 'Accept & sign'
                : q.payment_terms === 'deposit' ? `Accept, sign & pay ${q.deposit_percent}% deposit`
                : 'Accept, sign & pay'}
            </button>
          </>
        )}
        {seller.footer && <div className="text-center text-[11px] text-slate-500 whitespace-pre-line pt-3 px-2">{seller.footer}</div>}
        <div className="text-center text-[10px] text-slate-300 pt-3">Powered by ServOS</div>
      </div>
    </div>
  );
}

function Row({ k, v, bold, sub, accent }) {
  return (
    <div className="flex justify-between text-sm">
      <span className={sub ? 'text-slate-400 text-xs' : 'text-slate-500'}>{k}</span>
      <span className="font-mono font-semibold" style={bold ? { color: accent } : undefined}>
        <span className={bold ? '' : sub ? 'text-slate-400 text-xs font-normal' : 'text-slate-700 font-normal'}>{v}</span>
      </span>
    </div>
  );
}
