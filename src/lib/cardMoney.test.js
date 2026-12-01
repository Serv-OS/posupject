import { describe, it, expect } from 'vitest';
import { cardMoneyTotals, monthOptions } from './cardMoney';
describe('card money', () => {
  it('totals per currency, never mixed', () => {
    const t = cardMoneyTotals([
      { currency: 'GBP', payments: 2, volume: 2000, venue_fees: 18, adyen_cost: 8, franpos: 6, servos_keeps: 4 },
      { currency: 'USD', payments: 1, volume: 3000, venue_fees: 80, adyen_cost: 50, franpos: 8, servos_keeps: 22, adyen_cost_estimated: true },
      { currency: 'GBP', payments: 1, volume: 1000, venue_fees: 9, adyen_cost: 4, franpos: 3, servos_keeps: 2 },
    ]);
    expect(t.map(x => x.currency)).toEqual(['GBP', 'USD']);
    expect(t[0].servos_keeps).toBe(6); expect(t[0].payments).toBe(3);
    expect(t[1].estimated).toBe(true);
  });
  it('lists months newest first', () => {
    const m = monthOptions(new Date('2026-12-01T12:00:00Z'), 3);
    expect(m.map(x => x.value)).toEqual(['2026-12', '2026-11', '2026-10']);
    expect(m[1].label).toBe('November 2026');
  });
});
