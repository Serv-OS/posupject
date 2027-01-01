import { describe, it, expect } from 'vitest';
import { emailDone, outcome, startForm, formProblem } from './emailBills.js';
const r = (o) => ({ status: 'booked', done_by: 'ai', done_at: '2026-12-20T10:00:00Z', data: { supplier: 'Cloud Hosting', currency: 'USD', total: 20 }, ...o });
describe('bills from email', () => {
  it('counts only what went in by itself, each currency apart', () => {
    const d = emailDone([r(), r({ data: { supplier: 'Paper Co', currency: 'GBP', total: 5 } }), r({ done_by: 'person' }), r({ status: 'attached' })]);
    expect(d).toMatchObject({ n: 2, money: { USD: 20, GBP: 5 }, last: '2026-12-20' });
    expect(emailDone([]).n).toBe(0);
  });
  it('says what happened', () => {
    expect(outcome(r(), 9)).toBe('Added by itself as BILL-9');
    expect(outcome(r({ status: 'attached', data: { kind: 'receipt' } }), 9)).toBe('Receipt put on BILL-9');
  });
  it('opens filled in, but never guesses UK or US or the card', () => {
    const w = r({ status: 'waiting', checked: true, supplier_id: 's', data: { card_last4: '7777' }, plan: { reasons: ['UK or US?'], bill: { ledger_company: 'US', category: 'software' }, pay: { account_id: null } } });
    const f = startForm(w, [{ id: 'a', last4: '0000' }]);
    expect(f).toMatchObject({ company: '', paid: true, paid_from_id: '', category: 'software', remember: true });
    expect(formProblem(f, 'bill')).toBe('Choose UK or US');
    expect(formProblem({ ...f, company: 'US' }, 'bill')).toMatch(/which card/);
    expect(formProblem({ ...f, company: 'US', paid_from_id: 'a' }, 'bill')).toBe(null);
  });
});
