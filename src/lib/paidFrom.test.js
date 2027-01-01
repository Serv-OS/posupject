import { describe, it, expect } from 'vitest';
import { billsFor, statementTotals, owedBack, accountLabel, isPaidBill, moneyList } from './paidFrom.js';

const A = { id: 'a', name: 'POSUP Amex', last4: '1234', owner: 'posup' };
const S = { id: 's', name: 'ServOS Monzo', owner: 'servos' };
const bill = (o) => ({ status: 'paid', currency: 'GBP', amount_paid: 10, paid_at: '2026-12-05T10:00:00Z', ...o });

describe('paidFrom', () => {
  it('only counts bills with money paid, never void', () => {
    expect(isPaidBill(bill())).toBe(true);
    expect(isPaidBill(bill({ amount_paid: 0 }))).toBe(false);
    expect(isPaidBill(bill({ status: 'void' }))).toBe(false);
  });
  it('lists bills for one account and month, and the ones with no account', () => {
    const bills = [bill({ id: 1, paid_from_id: 'a' }), bill({ id: 2, paid_from_id: 'a', paid_at: '2026-11-30' }), bill({ id: 3 })];
    expect(billsFor(bills, 'a', '2026-12').map(b => b.id)).toEqual([1]);
    expect(billsFor(bills, 'a').map(b => b.id)).toEqual([2, 1]);
    expect(billsFor(bills, 'none').map(b => b.id)).toEqual([3]);
  });
  it('splits paid into ticked and not ticked, per currency', () => {
    const t = statementTotals([bill({ reconciled_at: 'x' }), bill({ amount_paid: 5.5 }), bill({ currency: 'USD', amount_paid: 3 })]);
    expect(t.paid).toEqual({ GBP: 15.5, USD: 3 });
    expect(t.ticked).toEqual({ GBP: 10 });
    expect(t.open).toEqual({ GBP: 5.5, USD: 3 });
    expect(t.openCount).toBe(2);
  });
  it('owes back only what was paid with money that is not ServOS', () => {
    const bills = [bill({ paid_from_id: 'a' }), bill({ paid_from_id: 'a', amount_paid: 2.25 }), bill({ paid_from_id: 's' }), bill({})];
    expect(owedBack(bills, [A, S])).toEqual({ posup: { GBP: 12.25 } });
  });
  it('labels an account with its last 4 and owner', () => {
    expect(accountLabel(A)).toBe('POSUP Amex ••1234 (POSUP)');
    expect(accountLabel(S)).toBe('ServOS Monzo');
  });
  it('joins currencies', () => {
    expect(moneyList({ GBP: 1, USD: 2 }, (n, c) => `${c}${n}`)).toBe('GBP1 + USD2');
  });
});
