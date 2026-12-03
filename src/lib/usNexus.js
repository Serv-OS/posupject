// Sales per US state against the level where each state says we must register
// for sales tax (economic nexus). Peter, 3 Dec 2026: "build the tracker".
// Sales = our USD invoices (sent, viewed or paid, not drafts or void), before
// tax, less credit notes, placed in the state of the customer's site ZIP.
import { stateFromZip } from './usTax';

const iso = (d) => d.toISOString().slice(0, 10);

/** The state an invoice's site is in, from its location's ZIP (or a ZIP typed in the address). */
export function siteState(loc) {
  if (!loc) return null;
  return stateFromZip(loc.postcode) || stateFromZip((String(loc.address || '').match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/) || [])[1]);
}

/** Net sales of one invoice before tax, less any credit (credits are taken off in proportion). */
export function netSales(inv) {
  const sub = Number(inv.subtotal) || 0;
  const tot = Number(inv.total) || 0;
  const cred = Number(inv.amount_credited) || 0;
  if (!cred || !tot) return sub;
  return Math.max(0, sub - cred * (sub / tot));
}

/**
 * invoices: [{ issue_date, subtotal, total, amount_credited, location_id, company_id }]
 * locState: (invoice) -> 'XX' | null
 * Returns { byState: { XX: { thisYear, lastYear, last12, countThisYear, countLastYear, count12 } }, unplaced: { amount, count } }
 */
export function salesByState(invoices, locState, today = new Date()) {
  const y = today.getUTCFullYear();
  const startThis = `${y}-01-01`, startLast = `${y - 1}-01-01`;
  const d12 = new Date(today); d12.setUTCFullYear(y - 1);
  const start12 = iso(d12), end = iso(today);
  const byState = {};
  const unplaced = { amount: 0, count: 0 };
  for (const inv of invoices || []) {
    const d = String(inv.issue_date || '').slice(0, 10);
    if (!d || d > end || d < startLast) continue;
    const amt = netSales(inv);
    const st = locState(inv);
    if (!st) { unplaced.amount += amt; unplaced.count += 1; continue; }
    const s = byState[st] || (byState[st] = { thisYear: 0, lastYear: 0, last12: 0, countThisYear: 0, countLastYear: 0, count12: 0 });
    if (d >= startThis) { s.thisYear += amt; s.countThisYear += 1; } else { s.lastYear += amt; s.countLastYear += 1; }
    if (d > start12) { s.last12 += amt; s.count12 += 1; }
  }
  return { byState, unplaced };
}

/**
 * Where a state stands against its threshold. We take the highest of this
 * year, last year and the last 12 months, so we warn early whichever period
 * the state uses. Connecticut and New York need BOTH tests (says the note).
 * Returns { sales, count, pct, level: 'none'|'ok'|'close'|'over' }
 */
export function nexusStatus(stateRow, s) {
  const sales = s ? Math.max(s.thisYear, s.lastYear, s.last12) : 0;
  const count = s ? Math.max(s.countThisYear, s.countLastYear, s.count12) : 0;
  const usd = Number(stateRow?.nexus_sales_usd) || 0;
  const tx = Number(stateRow?.nexus_transactions) || 0;
  if (stateRow?.has_sales_tax === false || !usd) return { sales, count, pct: 0, level: 'none' };
  const pctSales = sales / usd;
  const pctTx = tx ? count / tx : 0;
  const both = /\bboth\b/i.test(String(stateRow?.nexus_note || ''));
  const pct = both && tx ? Math.min(pctSales, pctTx) : Math.max(pctSales, pctTx);
  const level = pct >= 1 ? 'over' : pct >= 0.75 ? 'close' : 'ok';
  return { sales, count, pct, level };
}
