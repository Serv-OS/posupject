import { describe, it, expect } from 'vitest';
import { payoutCandidates, suggestPayout, payoutSplit, isCardPaid } from './cardPayout';

const inv = (id, amt, paid, extra = {}) => ({ id, amount_paid: amt, total: amt, paid_at: paid, currency: 'GBP', stripe_paid_sessions: ['psp' + id], ...extra });

describe('card payouts', () => {
  it('only card paid invoices count', () => {
    expect(isCardPaid(inv('a', 1, '2026-12-01'))).toBe(true);
    expect(isCardPaid({ stripe_paid_sessions: [] })).toBe(false);
    expect(isCardPaid({})).toBe(false);
  });
  it('candidates are card paid, in range, same currency, not taken', () => {
    const t = { booking_date: '2026-12-03', currency: 'GBP' };
    const list = [inv('a', 10, '2026-12-02'), inv('b', 10, '2026-10-01'), inv('c', 10, '2026-12-04'), inv('d', 10, '2026-12-01', { currency: 'USD' }), inv('e', 10, '2026-12-01'), { id: 'f', amount_paid: 10, paid_at: '2026-12-01' }];
    expect(payoutCandidates(list, t, new Set(['e'])).map(i => i.id)).toEqual(['a']);
  });
  it('finds the payments behind a payout with fees off', () => {
    const c = [inv('a', 100, '2026-12-02'), inv('b', 50, '2026-12-02'), inv('c', 79, '2026-12-01')];
    const s = suggestPayout(c, 147.2);
    expect(s.ids.sort()).toEqual(['a', 'b']);
    expect(s.fees).toBe(2.8);
    expect(s.gross).toBe(150);
  });
  it('no match when the fee would be too big or money is more than paid', () => {
    expect(suggestPayout([inv('a', 100, '2026-12-02')], 80)).toBeNull();
    expect(suggestPayout([inv('a', 100, '2026-12-02')], 101)).toBeNull();
  });
  it('splits gross, other and fees', () => {
    const s = payoutSplit([inv('a', 100), inv('b', 50)], 140, 5);
    expect(s).toMatchObject({ gross: 150, fees: 5, ok: true });
    expect(payoutSplit([inv('a', 100)], 120).ok).toBe(false);
  });
});
