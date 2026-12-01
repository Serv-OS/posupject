import { describe, it, expect } from 'vitest';
import { crmCategories, priceAtCrmRates } from '../../supabase/functions/_shared/cardRates.ts';

const castleford = [
  { category: 'cp_vm_credit', our_rate_pct: '0.9', our_txn_fee: '0', buy_rate_pct: '0.4', buy_txn_fee: '3' },
  { category: 'cp_vm_debit', our_rate_pct: '0.85', our_txn_fee: '0', buy_rate_pct: '0.3', buy_txn_fee: '3' },
  { category: 'cp_amex', our_rate_pct: '2.5', our_txn_fee: '10', buy_rate_pct: '1.9', buy_txn_fee: '3' },
];
describe('pricing a real month at the CRM rates', () => {
  it('maps ServOS card types to CRM card types', () => {
    expect(crmCategories('card_present_debit', 'pos')[0]).toBe('cp_vm_debit');
    expect(crmCategories('card_present', 'pos')[0]).toBe('cp_vm_credit');
    expect(crmCategories('amex', 'pos')[0]).toBe('cp_amex');
    expect(crmCategories('amex', 'online')[0]).toBe('cnp_amex');
    expect(crmCategories('card_not_present', 'online')[0]).toBe('cnp_vm_credit');
  });
  it('works out our fee and buy cost in pence', () => {
    const r = priceAtCrmRates({
      'card_present_debit|pos': { payments: 100, volume: 100000 }, // £1,000 at 0.85% = 850p; buy 0.3% + 3p = 300 + 300
      'amex|pos': { payments: 10, volume: 10000 },                // £100 at 2.5% + 10p = 250 + 100; buy 190 + 30
      'card_not_present|online': { payments: 1, volume: 500 },    // no online rates set
    }, castleford);
    expect(r.at_our_rates).toBe(850 + 350);
    expect(r.at_buy_rates).toBe(600 + 220);
    expect(r.unpriced_volume).toBe(500);
    expect(r.missing_types).toEqual(['cnp_vm_credit']);
  });
});
