import { describe, it, expect } from 'vitest';
import { explainLine, gapText, paidNotSeen, doneGroups, bankTiles, posupNet, moneyText, tidyName } from './moneyHome.js';
import { trialBalance } from './ledger.js';

const line = (amount, payee, ai_match, x = {}) => ({ id: 't', amount, payee, currency: 'GBP', booking_date: '2026-12-24', ai_match, ...x });
const p1025 = { id: 'p1025', invoice_number: 1025, total: 251.4, amount_paid: 251.4, status: 'paid', currency: 'GBP', company_name: 'NOVA Ltd', paid_at: '2026-12-23' };

describe('needs you', () => {
  it('says what the 10p is and offers one press', () => {
    const r = explainLine(line(251.5, 'NOVA LIMITED', { kind: 'invoice', target_id: 'p1025' }), { paid: [p1025], linked: new Set() });
    expect(r.why).toBe('NOVA Ltd invoice 1025 is £251.40. They paid 10p over.');
    expect(r.act).toMatchObject({ do: 'match', type: 'invoice_paid', id: 'p1025' });
  });
  it('does not offer a match that is pounds out', () => {
    expect(explainLine(line(300, 'NOVA', { kind: 'invoice', target_id: 'p1025' }), { paid: [p1025], linked: new Set() }).act).toBe(null);
  });
  it('the investment goes to investment, never an invoice', () => {
    expect(explainLine(line(15000, 'Trust', { kind: 'investment' }, { currency: 'USD' }), {}).act).toMatchObject({ do: 'account', key: 'investment' });
    expect(explainLine(line(-50, 'X', { kind: 'investment' }), {}).act).toBe(null);
  });
  it('an invoice already on a bank line is not offered again', () => {
    expect(explainLine(line(251.5, 'NOVA', { kind: 'invoice', target_id: 'p1025' }), { paid: [p1025], linked: new Set(['p1025']) }).act).toBe(null);
  });
  it('a pound bill is never offered for a dollar line', () => {
    const bills = [{ id: 'b', total: 50, currency: 'GBP', supplier_name: 'X' }];
    expect(explainLine(line(-50, 'X', { kind: 'bill', target_id: 'b' }, { currency: 'USD' }), { bills }).act).toBe(null);
    expect(explainLine(line(-50, 'X', null), { bills }).act).toMatchObject({ type: 'bill', id: 'b' });
  });
});

it('gaps read like a person would say them', () => {
  expect([gapText(251.5, 251.4), gapText(1, 1), gapText(8, 10, 'USD'), gapText(1, 1.05, 'USD')]).toEqual(['10p over', '', '$2.00 under', '5c under']);
});

it('paid but not in the bank: late after 10 days, POSUP and payouts left out', () => {
  const i = (id, paid_at, x = {}) => ({ id, total: 10, amount_paid: 10, currency: 'GBP', paid_at, ...x });
  const r = paidNotSeen({ paid: [i('late', '2026-12-16'), i('new', '2026-12-29'), i('posup', '2026-12-16', { paid_into: 'posup' }), i('payout', '2026-12-16'), i('linked', '2026-12-16'), i('history', '2026-11-20')],
    linked: new Set(['linked']), payoutIds: new Set(['payout']), starts: { UK: '2026-12-01' }, today: '2027-01-01' });
  expect([r.late.map(x => x.id), r.fresh.map(x => x.id)]).toEqual([['late'], ['new']]);
});

it('done for you groups by what it did', () => {
  const t = (payee, amount, by = 'ai', type = 'invoice') => ({ payee, amount, booked_by: by, matched_type: type, currency: 'GBP', booking_date: '2026-12-23' });
  const g = doneGroups([t('QRTZ BAKERY LTD', 251.4), t('QRTZ BAKERY LTD', 131.4), t('Bagelbox', 251.4), t('X', 1, 'person')]);
  expect(g).toHaveLength(1);
  expect(g[0]).toMatchObject({ title: '3 customer payments matched', sub: 'QRTZ Bakery 2, Bagelbox', money: { GBP: 634.2 } });
});

it('the bank and the books are compared to the penny', () => {
  const r = bankTiles({ bankAccounts: [{ id: 'b', active: true, balance: 4120.5 }, { id: 'x', active: false, balance: 1 }], accounts: [{ id: 'a', bank_account_id: 'b', name: 'Monzo', currency: 'GBP' }], balances: [{ account_id: 'a', balance: '2750.49' }] });
  expect(r).toHaveLength(1); expect(r[0].agrees).toBe(false);
});

it('POSUP: what it put in less what it holds, per currency', () => {
  const acc = [{ id: 'card', owner: 'posup' }, { id: 'hold', system_key: 'owed_posup' }, { id: 'o' }];
  expect(posupNet(acc, [{ account_id: 'card', currency: 'USD', balance: -1240.5 }, { account_id: 'card', currency: 'GBP', balance: -100 }, { account_id: 'hold', currency: 'GBP', balance: 30 }, { account_id: 'o', currency: 'GBP', balance: 5 }])).toEqual({ USD: 1240.5, GBP: 70 });
  expect(moneyText({ USD: 1240.5, GBP: 70 })).toBe('£70.00 and $1,240.50');
});

it('tidies bank names', () => { expect([tidyName('QRTZ BAKERY LTD'), tidyName('Bagelbox'), tidyName('NOVA LIMITED'), tidyName('THE X TRUST - Sam X Round'), tidyName('BANK OF AMERICA - P2P')]).toEqual(['QRTZ Bakery', 'Bagelbox', 'Nova', 'Sam X Round', 'Bank of America - P2P']); });

it('trial balance adds both companies for one account', () => {
  const [tb] = trialBalance([{ id: 'a', code: '1' }, { id: 'b', code: '2' }], [{ account_id: 'a', currency: 'GBP', balance: 5 }, { account_id: 'a', currency: 'GBP', balance: 7 }, { account_id: 'b', currency: 'GBP', balance: -12 }]);
  expect(tb.rows).toHaveLength(2); expect(tb.balanced).toBe(true);
});

describe('pay leaving the bank', () => {
  const line = { amount: -2014.44, currency: 'GBP', booking_date: '2027-01-26' }, pay = { slip_id: 's1', to_pay: 2014.44, payday: '2027-01-26' };
  it('one payslip of that amount is offered', () => expect(explainLine(line, { pays: [pay] }).act).toEqual({ do: 'pay', id: 's1', label: 'Yes, pay' }));
  it('two the same are left to a person, and a near miss is not pay', () => {
    expect(explainLine(line, { pays: [pay, { ...pay, slip_id: 's2' }] }).act).toBe(null);
    expect(explainLine({ ...line, amount: -2014 }, { pays: [pay] }).act).toBe(null);
    expect(explainLine({ ...line, booking_date: '2027-03-26' }, { pays: [pay] }).act).toBe(null);
  });
});
