// Helpers for Reporting, Card money. Figures are minor units (pence or cents).

/** One total per currency; never adds pounds to dollars. */
export function cardMoneyTotals(venues = []) {
  const by = new Map();
  for (const v of venues || []) {
    const c = v.currency || 'GBP';
    const t = by.get(c) || { currency: c, payments: 0, volume: 0, venue_fees: 0, adyen_cost: 0, franpos: 0, servos_keeps: 0, estimated: false };
    for (const k of ['payments', 'volume', 'venue_fees', 'adyen_cost', 'franpos', 'servos_keeps']) t[k] += Number(v[k]) || 0;
    t.estimated = t.estimated || !!v.adyen_cost_estimated;
    by.set(c, t);
  }
  return [...by.values()].sort((a, b) => (a.currency === 'GBP' ? -1 : 1) - (b.currency === 'GBP' ? -1 : 1));
}

/** This month and the n-1 before it, newest first: { value: '2026-12', label: 'December 2026' }. */
export function monthOptions(now = new Date(), n = 12) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push({ value: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`, label: d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) });
  }
  return out;
}
