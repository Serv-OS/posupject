// Screen side of card on file. The rules that charge live in
// supabase/functions/_shared/billingCards.ts; this is the same label so the
// CRM and the customer's emails name a card the same way (one cardLabel).

export { cardLabel } from '../../supabase/functions/_shared/billingCards.ts';

/** What autopay did on an invoice, for a chip. null when there is nothing to say. */
export function autopayChip(inv) {
  switch (inv?.autopay_status) {
    case 'charging': return { text: 'Charging card', kind: 'info' };
    case 'authorised': return { text: 'Paid by card on file', kind: 'ok' };
    case 'refused': return { text: `Card declined${inv.autopay_next_at ? `, retry ${inv.autopay_next_at.split('-').reverse().join('/')}` : ''}`, kind: 'warn' };
    case 'failed': return { text: 'Card declined 3 times', kind: 'bad' };
    default: return null;
  }
}
