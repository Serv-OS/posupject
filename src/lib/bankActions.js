/* Booking a bank line. Money home and Banks and cards both use these, so a
 * line is booked the same way wherever the button is. Each throws an Error
 * with words a person can act on. */
import { supabase } from './supabase';

// A function's own error message: supabase-js only says "non-2xx status code"
// and keeps the body on error.context.
export async function invoke(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (!error) return { data, error: null };
  let detail = null;
  try { detail = (await error.context?.json())?.error; } catch { /* not json */ }
  return { data: detail ? { error: detail } : data, error: detail ? null : error };
}
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
const byMe = (meId) => ({ booked_by: 'person', booked_by_id: meId, booked_at: new Date().toISOString(), booked_why: null });

export async function bookLine(id, patch, meId) {
  return must(await supabase.from('bank_transactions').update({ reconciled: true, ...byMe(meId), ...patch }).eq('id', id));
}

/** type: invoice (open: records the payment) | invoice_paid (links only) | bill | expense */
export async function matchLine(txn, type, id, meId) {
  if (type === 'invoice') {
    const { data, error } = await invoke('bank-connect', { action: 'match_invoice', txn_id: txn.id, invoice_id: id });
    if (error || data?.error) throw new Error(data?.error || error.message);
    return `Booked against INV-${data?.result?.invoice_number ?? ''}.`;
  }
  if (type === 'invoice_paid') {
    await bookLine(txn.id, { matched_type: 'invoice', matched_id: id }, meId);
    return 'Matched. The invoice was already paid, so nothing is recorded twice.';
  }
  const paid = { status: 'paid', amount_paid: Math.abs(txn.amount), paid_at: txn.booking_date, payment_method: 'bank', payment_reference: txn.dedup_key };
  must(await supabase.from(type === 'bill' ? 'bills' : 'expenses').update(paid).eq('id', id));
  await bookLine(txn.id, { matched_type: type, matched_id: id }, meId);
  return type === 'bill' ? 'Bill paid and matched.' : 'Expense paid and matched.';
}

export async function lineToAccount(txnId, accountId, remember = false) {
  must(await supabase.rpc('book_line_to_account', { p_txn: txnId, p_account: accountId, p_remember: !!remember }));
}
export async function matchPay(slipId, txnId) { must(await supabase.rpc('payroll_match_line', { p_slip: slipId, p_txn: txnId })); }
export async function undoLine(txnId) { must(await supabase.rpc('undo_bank_line', { p_txn: txnId })); }
