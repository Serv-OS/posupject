// Card payouts (Peter, 3 Dec 2026). A card provider pays several card
// payments in one bank line with its fees already taken off. These helpers
// find the card paid invoices a payout most likely holds and split the gap.

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const day = (d) => String(d || '').slice(0, 10);

/** What one card paid invoice brought in. */
export const paidAmount = (inv) => r2(Number(inv.amount_paid) || Number(inv.total) || 0);

/** Paid by card: the card payment ids record_invoice_payment keeps. */
export const isCardPaid = (inv) => Array.isArray(inv?.stripe_paid_sessions) && inv.stripe_paid_sessions.length > 0;

/**
 * Card paid invoices that could be in a payout landing on `date`: same
 * currency, paid on or before it and no more than `days` before, not already
 * linked to a bank line or another payout. Newest first.
 */
export function payoutCandidates(invoices, txn, taken = new Set(), days = 21) {
  const end = day(txn.booking_date);
  const s = new Date(end + 'T00:00:00Z'); s.setUTCDate(s.getUTCDate() - days);
  const start = s.toISOString().slice(0, 10);
  const cur = txn.currency || 'GBP';
  return (invoices || [])
    .filter(i => isCardPaid(i) && !taken.has(i.id) && (i.currency || 'GBP') === cur)
    .filter(i => { const p = day(i.paid_at); return p && p <= end && p >= start; })
    .sort((a, b) => day(b.paid_at).localeCompare(day(a.paid_at)));
}

/**
 * The set of candidates whose total, less a fee of 0 to `maxPct` of it, is the
 * money received. Smallest fee wins; then fewer invoices. Returns
 * { ids, gross, fees } or null. Looks at the newest `limit` only.
 */
export function suggestPayout(candidates, received, { maxPct = 0.05, limit = 16 } = {}) {
  const list = (candidates || []).slice(0, limit).map(i => ({ id: i.id, amt: paidAmount(i) }));
  const want = r2(received);
  let best = null;
  const n = list.length;
  for (let mask = 1; mask < (1 << n); mask++) {
    let g = 0, k = 0;
    for (let j = 0; j < n; j++) if (mask & (1 << j)) { g += list[j].amt; k++; }
    g = r2(g);
    const fee = r2(g - want);
    if (fee < 0 || fee > r2(g * maxPct) + 0.01) continue;
    if (!best || fee < best.fees - 0.001 || (Math.abs(fee - best.fees) < 0.001 && k < best.k)) best = { mask, gross: g, fees: fee, k };
  }
  if (!best) return null;
  return { ids: list.filter((_, j) => best.mask & (1 << j)).map(x => x.id), gross: best.gross, fees: best.fees };
}

/** The split for the ticked invoices: fees = gross - other - received. */
export function payoutSplit(ticked, received, other = 0) {
  const gross = r2((ticked || []).reduce((s, i) => s + paidAmount(i), 0));
  const fees = r2(gross - r2(other) - r2(received));
  return { gross, fees, pct: gross ? fees / gross : 0, ok: fees >= 0 };
}
