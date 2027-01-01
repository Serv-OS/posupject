/* Bills from email, the words and sums Money home shows. The rules for what
 * goes in by itself are in supabase/functions/_shared/billRules.ts. */
import { ccy, day, namesCount, sumBy } from './moneyHome.js';

export const supplierOf = (r) => r.data?.supplier || r.from_name || r.from_email || 'An email';
export const totalOf = (r) => Number(r.data?.paid_amount && r.data?.kind === 'receipt' ? r.data.paid_amount : r.data?.total) || 0;

/** What the system added by itself: how many, whose, how much, and when last. */
export function emailDone(rows = []) {
  const mine = rows.filter(r => r.status === 'booked' && r.done_by === 'ai');
  return { n: mine.length, names: namesCount(mine, supplierOf), money: sumBy(mine.map(r => ({ currency: ccy(r.data), amount: totalOf(r) }))), last: mine.map(r => day(r.done_at)).sort().pop() };
}

/** What happened to one email, in a few words. */
export function outcome(r, billNumber) {
  const b = billNumber ? `BILL-${billNumber}` : 'a bill';
  if (r.status === 'booked') return r.done_by === 'ai' ? `Added by itself as ${b}` : `You added it as ${b}`;
  if (r.status === 'attached') return r.data?.kind === 'receipt' ? `Receipt put on ${b}` : `Same purchase, put on ${b}`;
  if (r.status === 'skipped') return 'Not a bill';
  if (r.status === 'held') return 'Order, waiting to be paid or invoiced';
  return 'Waiting for you';
}

/** The form as it opens: filled in where the email was clear, empty where a person must say. */
export function startForm(r, sources = []) {
  const why = (r.plan?.reasons || []).join('|'), b = r.plan?.bill || {}, pay = r.plan?.pay;
  const card = r.data?.card_last4, hit = card ? sources.filter(s => s.last4 === card) : [];
  return {
    supplier_id: r.supplier_id || '', company: /UK or US/.test(why) ? '' : b.ledger_company || '', category: b.category || '',
    paid: !!pay, paid_from_id: pay?.account_id || (hit.length === 1 ? hit[0].id : ''), remember: !!r.checked,
  };
}
export function formProblem(f, kind) {
  if (kind === 'bill' && !f.supplier_id && !f.supplier_name) return 'Choose the supplier';
  if (kind === 'bill' && !f.company) return 'Choose UK or US';
  if ((kind === 'pay' || f.paid) && !f.paid_from_id) return 'Say which card or account paid';
  return null;
}
