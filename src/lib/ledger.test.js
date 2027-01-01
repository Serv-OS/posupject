import { describe, it, expect } from 'vitest';
import { trialBalance, journalBalanced, paidFromAccountRow } from './ledger.js';

describe('ledger', () => {
  it('trial balance puts each account on its side and balances per currency', () => {
    const acc = [{ id: 'exp', code: '6010' }, { id: 'vat', code: '2201' }, { id: 'posup', code: '2301' }, { id: 'usd', code: '6020' }, { id: 'brex', code: '1201' }];
    const bal = [
      { account_id: 'exp', currency: 'GBP', balance: 100 }, { account_id: 'vat', currency: 'GBP', balance: 20 },
      { account_id: 'posup', currency: 'GBP', balance: -120 },
      { account_id: 'usd', currency: 'USD', balance: 50 }, { account_id: 'brex', currency: 'USD', balance: -50 },
    ];
    const tb = trialBalance(acc, bal);
    expect(tb.map(c => c.currency)).toEqual(['GBP', 'USD']);
    expect(tb[0]).toMatchObject({ debit: 120, credit: 120, balanced: true });
    expect(tb[0].rows.map(r => r.account.code)).toEqual(['2201', '2301', '6010']);
  });
  it('refuses a manual journal that does not balance, and explains why', () => {
    expect(journalBalanced([{ account_id: 'a', debit: 10 }, { account_id: 'b', credit: 9.99 }])).toMatchObject({ ok: false, reason: 'Debits and credits must be equal' });
    expect(journalBalanced([{ account_id: 'a', debit: 10 }]).ok).toBe(false);
    expect(journalBalanced([{ account_id: 'a', debit: 10, credit: 10 }, { account_id: 'b', credit: 0 }]).ok).toBe(false);
    const ok = journalBalanced([{ account_id: 'a', debit: '10.005' }, { account_id: 'b', credit: 10.01 }, { account_id: '', debit: 5 }]);
    expect(ok.ok).toBe(true);
    expect(ok.lines).toHaveLength(2);
  });
  it('a POSUP card is money owed back; ServOS card is a liability; ServOS bank is an asset', () => {
    expect(paidFromAccountRow({ name: 'POSUP Amex', owner: 'posup', last4: '12345', existingCodes: ['2301'] }))
      .toMatchObject({ code: '2302', type: 'liability', subtype: 'intercompany', last4: '2345', is_paid_from: true });
    expect(paidFromAccountRow({ name: 'ServOS Amex', kind: 'card' })).toMatchObject({ code: '2400', type: 'liability', subtype: 'card' });
    expect(paidFromAccountRow({ name: 'Brex', kind: 'bank', currency: 'USD', existingCodes: ['1200'] })).toMatchObject({ code: '1201', type: 'asset', subtype: 'bank' });
    expect(paidFromAccountRow({ name: 'x', code: '2399', owner: 'personal' }).code).toBe('2399');
  });
});
