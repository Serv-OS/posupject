// How an invoice was paid, in words a person reads: "Card, Visa ending 3004,
// through Adyen". Built from three things the CRM already keeps:
//   - invoices.stripe_paid_sessions: one id per card payment (on Adyen it is the
//     pspReference; the column kept its Stripe name, see migration 120)
//   - adyen_events: Adyen's own notification for that payment (card, last 4,
//     amount, when). Only an owner can read these, so a card payment still
//     shows, with less detail, for anyone else.
//   - invoice_payment_adjustments: Mark paid (kind 'payment') and Change.

const BRANDS = {
  visa: 'Visa', mc: 'Mastercard', mastercard: 'Mastercard', amex: 'American Express',
  maestro: 'Maestro', discover: 'Discover', diners: 'Diners', jcb: 'JCB', cup: 'UnionPay',
  applepay: 'Apple Pay', googlepay: 'Google Pay', paywithgoogle: 'Google Pay',
};

export function brandName(method) {
  if (!method) return null;
  const key = String(method).toLowerCase();
  if (BRANDS[key]) return BRANDS[key];
  // visa_applepay, mc_googlepay and the like: brand first, then the wallet.
  const [card, wallet] = key.split('_');
  if (BRANDS[card] && wallet && BRANDS[wallet]) return `${BRANDS[card]} (${BRANDS[wallet]})`;
  if (BRANDS[card]) return BRANDS[card];
  return key.charAt(0).toUpperCase() + key.slice(1);
}

// events: adyen_events rows for this invoice (may be [] when not readable).
// Returns one entry per card payment id on the invoice, newest last.
export function cardPayments(invoice, events = []) {
  const ids = Array.isArray(invoice?.stripe_paid_sessions) ? invoice.stripe_paid_sessions.filter(Boolean) : [];
  return ids.map((psp) => {
    const auth = events.find(e => e.psp_reference === psp && e.event_code === 'AUTHORISATION' && e.success !== false);
    const p = auth?.payload || {};
    const extra = p.additionalData || {};
    const value = p.amount?.value;
    const refunded = events.some(e => e.event_code === 'REFUND' && e.success !== false
      && (e.payload?.originalReference === psp || e.psp_reference === psp));
    return {
      psp,
      provider: /^(cs_|pi_|ch_)/.test(psp) ? 'Stripe' : 'Adyen',
      brand: brandName(p.paymentMethod),
      last4: extra.cardSummary || null,
      amount: Number.isFinite(Number(value)) ? Number(value) / 100 : null,
      currency: p.amount?.currency || null,
      at: auth?.created_at || null,
      // Read from the payment itself: a pay link payment carries its link id
      // (and may carry recurringProcessingModel too, when the card was saved
      // for next time), an autopay charge has no link. null = not known.
      how: auth ? (extra.paymentLinkId ? 'link' : 'saved') : null,
      refunded,
    };
  }).sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
}

// The one line the invoice header shows: "Card (Visa ending 3004) through Adyen".
export function paidBySummary(invoice, events = [], history = []) {
  const cards = cardPayments(invoice, events);
  const byHand = history.filter(h => h.kind === 'payment');
  const parts = [];
  if (cards.length) {
    const c = cards[cards.length - 1];
    const card = c.brand ? ` (${c.brand}${c.last4 ? ` ending ${c.last4}` : ''})` : '';
    parts.push(`Card${card} through ${c.provider}${cards.length > 1 ? `, ${cards.length} payments` : ''}`);
  }
  if (byHand.length) parts.push('marked paid by hand');
  // Paid before the payment history existed, and not by card.
  if (!parts.length && Number(invoice?.amount_paid) > 0) parts.push('marked paid by hand');
  if (!parts.length) return null;
  let s = parts.join(', and ');
  s = s.charAt(0).toUpperCase() + s.slice(1);
  if (invoice?.paid_into === 'posup') s += ', into the POSUP account';
  return s;
}
