// Reporting, Card processing (1 Dec 2026). Each venue's card payments for one month,
// read live from ServOS's copy of every Adyen payment, so it is right at any
// time. What the venue paid in card fees, what Adyen cost, FranPOS's share and
// what ServOS keeps. Pounds and dollars are never added together.
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { cardMoneyTotals, monthOptions } from '../../lib/cardMoney';
import SearchSelect from '../SearchSelect.jsx';

const money = (minor, ccy) => new Intl.NumberFormat(ccy === 'USD' ? 'en-US' : 'en-GB', { style: 'currency', currency: ccy || 'GBP' }).format((Number(minor) || 0) / 100);
const whole = (minor, ccy) => new Intl.NumberFormat(ccy === 'USD' ? 'en-US' : 'en-GB', { style: 'currency', currency: ccy || 'GBP', maximumFractionDigits: 0 }).format((Number(minor) || 0) / 100);

function CrmCheck({ v }) {
  if (!v.crm) return <span className="text-dim text-xs">no rates in CRM</span>;
  const exp = v.crm.at_our_rates;
  const off = exp > 0 ? Math.abs(v.venue_fees - exp) / exp : (v.venue_fees > 0 ? 1 : 0);
  return (
    <div>
      <div className={off > 0.02 ? 'text-red-500' : 'text-paper'}>{money(exp, v.currency)}</div>
      <div className="text-[11px] text-dim">{off > 0.02 ? `${v.venue_fees > exp ? 'charged' : 'under'} ${money(Math.abs(v.venue_fees - exp), v.currency)}` : 'matches'}{v.crm.missing_types.length ? ` · no rate for ${v.crm.missing_types.join(', ')}` : ''}</div>
    </div>
  );
}

export default function CardMoneyTab() {
  const months = monthOptions(new Date(), 12);
  const [month, setMonth] = useState(months[0].value);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    let live = true;
    setData(null); setErr(null);
    supabase.functions.invoke('card-figures', { body: { month } }).then(({ data: d, error }) => {
      if (!live) return;
      if (error || d?.error) setErr(d?.error || error?.message || 'Could not load');
      else setData(d);
    });
    return () => { live = false; };
  }, [month]);

  const totals = data ? cardMoneyTotals(data.venues) : [];
  const fixed = data?.buy ? `${data.buy.percent}% + ${data.buy.fixedMinor} a payment` : '';

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="text-sm text-muted flex-1 min-w-[260px]">Card payments taken by our venues, read live from Adyen's records in ServOS. <b className="text-paper">ServOS keeps</b> = card fees the venue paid, less Adyen's cost, less FranPOS's share ({fixed || 'their buy rate'}).</div>
        <SearchSelect value={month} onChange={e => setMonth(e.target.value)} className="px-3 py-2 rounded-lg border border-bdr bg-card text-paper text-sm">
          {months.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
        </SearchSelect>
      </div>

      {err && <div className="glass-card rounded-2xl p-5 text-sm text-red-500">{err}</div>}
      {!data && !err && <div className="glass-card rounded-2xl p-6 text-sm text-dim text-center">Reading every card payment for the month…</div>}

      {data && totals.map(t => (
        <div key={t.currency} className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[
            ['Card takings', whole(t.volume, t.currency), `${t.payments.toLocaleString('en-GB')} payments`],
            ['Card fees venues paid', money(t.venue_fees, t.currency), t.volume ? `${(t.venue_fees / t.volume * 100).toFixed(2)}% of takings` : ''],
            ['Adyen cost', money(t.adyen_cost, t.currency), t.estimated ? 'part estimated: Adyen has not reported every payment yet' : 'from Adyen\'s reports'],
            ['FranPOS share', money(t.franpos, t.currency), 'from the buy rate on file'],
            ['ServOS keeps', money(t.servos_keeps, t.currency), t.servos_keeps < 0 ? 'a loss this month' : 'our card income'],
          ].map(([label, value, sub]) => (
            <div key={label} className="glass-card rounded-2xl p-4">
              <div className="text-[11px] uppercase tracking-wider text-dim">{label} ({t.currency})</div>
              <div className={`text-xl font-bold mt-1 ${label === 'ServOS keeps' ? (t.servos_keeps < 0 ? 'text-red-500' : 'text-emerald-500') : 'text-paper'}`}>{value}</div>
              <div className="text-[11px] text-dim mt-1">{sub}</div>
            </div>
          ))}
        </div>
      ))}

      {data && Object.entries(data.servos_billing || {}).map(([c, b]) => (
        <div key={c} className="text-sm text-muted">
          Not counted above: {b.payments} customer payment{b.payments === 1 ? '' : 's'} of our own invoices by card ({whole(b.volume, c)}), with {money(b.adyen_cost, c)} of Adyen fees. That is money paid to us, not a venue's sales; the card fee is our cost.
        </div>
      ))}

      {data && (
        <div className="glass-card rounded-2xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-[11px] uppercase tracking-wider text-dim text-right">
                <th className="text-left px-4 py-3">Venue</th><th className="px-3">Payments</th><th className="px-3">Takings</th>
                <th className="px-3">Fees paid</th><th className="px-3">At our CRM rates</th><th className="px-3">Adyen cost</th><th className="px-3">FranPOS</th><th className="px-3">ServOS keeps</th><th className="px-4">CRM expected margin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-bdr">
              {data.venues.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-dim">No card payments this month.</td></tr>}
              {data.venues.map(v => (
                <tr key={`${v.venue_code}|${v.currency}`} className="text-right tabular-nums">
                  <td className="text-left px-4 py-2.5"><div className="text-paper">{v.name || (v.venue_code === 'NO VENUE' ? 'Not linked to a venue' : v.venue_code)}</div><div className="text-[11px] text-dim">{v.venue_code}{v.company ? ` · ${v.company}` : ''}</div></td>
                  <td className="px-3">{v.payments.toLocaleString('en-GB')}</td>
                  <td className="px-3">{whole(v.volume, v.currency)}</td>
                  <td className="px-3">{money(v.venue_fees, v.currency)}</td>
                  <td className="px-3"><CrmCheck v={v} /></td>
                  <td className="px-3">{money(v.adyen_cost, v.currency)}{v.adyen_cost_estimated ? '*' : ''}</td>
                  <td className="px-3">{money(v.franpos, v.currency)}</td>
                  <td className={`px-3 font-semibold ${v.servos_keeps < 0 ? 'text-red-500' : 'text-paper'}`}>{money(v.servos_keeps, v.currency)}</td>
                  <td className="px-4 text-muted">{v.crm ? money(v.crm.at_our_rates - v.crm.at_buy_rates, v.currency) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="px-4 py-2 text-[11px] text-dim border-t border-bdr"><b>Fees paid</b> is what Adyen actually took from the venue. <b>At our CRM rates</b> is the same payments priced at the rates on the venue's Card processing page; red means they differ by more than 2%, so the rates in ServOS and the CRM need matching. <b>CRM expected margin</b> uses the CRM buy rates; <b>ServOS keeps</b> uses Adyen's real costs. * Adyen has not reported its cost for every payment yet, so the rest is estimated at the same cost per pound. It firms up as Adyen's reports arrive. {data.read?.toLocaleString('en-GB')} payments read.</div>
        </div>
      )}
    </div>
  );
}
