/* Paid from: which card or bank account paid each bill, and what is owed back.
 *
 * A bill counts once it has money paid on it (amount_paid > 0), on its paid
 * date. A bill paid from an account owned by POSUP (or a person) is a ServOS
 * cost paid with someone else's money, so it is owed back to that owner.
 * Totals are kept per currency: a dollar bill is never added to pounds.
 */

export const OWNERS = ['servos', 'posup', 'personal', 'other'];
export const OWNER_LABEL = { servos: 'ServOS', posup: 'POSUP', personal: 'Personal', other: 'Other' };
export const KINDS = ['card', 'bank', 'cash', 'other'];
export const KIND_LABEL = { card: 'Card', bank: 'Bank account', cash: 'Cash', other: 'Other' };

const amt = (b) => Number(b?.amount_paid) || 0;
export const isPaidBill = (b) => !!b && b.status !== 'void' && amt(b) > 0;

/** YYYY-MM of the paid date, or '' when there is none. */
export const paidMonth = (b) => (b?.paid_at ? String(b.paid_at).slice(0, 7) : '');

export function addTo(map, currency, n) {
  const c = currency || 'GBP';
  map[c] = Math.round(((map[c] || 0) + n) * 100) / 100;
  return map;
}

/** Bills paid from one account (id, or 'none' for no account set), optionally one month. */
export function billsFor(bills = [], accountId, month = '') {
  return bills.filter(b => isPaidBill(b)
    && (accountId === 'none' ? !b.paid_from_id : b.paid_from_id === accountId)
    && (!month || paidMonth(b) === month))
    .sort((a, b) => String(a.paid_at || '').localeCompare(String(b.paid_at || '')));
}

/** Paid, ticked and not ticked totals (per currency) plus counts, for a set of bills. */
export function statementTotals(bills = []) {
  const out = { paid: {}, ticked: {}, open: {}, count: 0, openCount: 0 };
  for (const b of bills) {
    if (!isPaidBill(b)) continue;
    out.count++;
    addTo(out.paid, b.currency, amt(b));
    if (b.reconciled_at) addTo(out.ticked, b.currency, amt(b));
    else { addTo(out.open, b.currency, amt(b)); out.openCount++; }
  }
  return out;
}

/** What ServOS owes back to each owner that is not ServOS: { posup: { GBP: 12.5 }, ... }. */
export function owedBack(bills = [], accounts = []) {
  const owner = new Map(accounts.map(a => [a.id, a.owner || 'servos']));
  const out = {};
  for (const b of bills) {
    if (!isPaidBill(b) || !b.paid_from_id) continue;
    const o = owner.get(b.paid_from_id);
    if (!o || o === 'servos') continue;
    addTo(out[o] || (out[o] = {}), b.currency, amt(b));
  }
  return out;
}

/** "£12.50 + $4.00" from a per currency map, using a formatter. */
export const moneyList = (map, fmt) => {
  const keys = Object.keys(map || {}).filter(k => map[k]);
  return keys.length ? keys.map(k => fmt(map[k], k)).join(' + ') : fmt(0, 'GBP');
};

/** How an account reads in a dropdown: "POSUP Amex ••1234 (POSUP)". */
export const accountLabel = (a) => a
  ? `${a.name}${a.last4 ? ` ••${a.last4}` : ''}${a.owner && a.owner !== 'servos' ? ` (${OWNER_LABEL[a.owner] || a.owner})` : ''}`
  : '';
