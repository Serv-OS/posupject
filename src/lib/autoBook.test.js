import { describe, it, expect } from 'vitest';
import { decide, sameName, namesInvoice, autoBook, bookInvoice } from '../../supabase/functions/_shared/autoBook.ts';

// The live lines of 23 and 24 December 2026, and the invoices they pay.
const paid = (n, total, company_name, extra = {}) => ({ id: `p${n}`, invoice_number: n, total, amount_paid: total, status: 'paid', currency: 'GBP', company_name, stripe_paid_sessions: [], ...extra });
const open = (n, total, company_name, extra = {}) => ({ id: `o${n}`, invoice_number: n, total, status: 'sent', currency: 'GBP', company_name, ...extra });
const line = (amount, payee, description = '', extra = {}) => ({ id: 't', amount, payee, description, currency: 'GBP', status: 'booked', ...extra });
const ctx = (o) => ({ invoices: [], paid: [], bills: [], ...o });
const DEC = [paid(1025, 251.4, 'NOVA Ltd'), paid(1026, 251.4, 'QRTZ BAKERY LTD'), paid(1027, 251.4, 'QRTZ BAKERY LTD'), paid(1028, 251.4, 'Bagel Box Retail'),
  paid(1029, 251.4, 'Bagel Box Retail'), paid(1030, 251.4, 'Bagel Box Retail'), paid(1039, 251.4, 'QRTZ BAKERY LTD'), paid(1040, 131.4, 'QRTZ BAKERY LTD')];
const JAN = [open(1042, 251.4, 'NOVA Ltd'), open(1043, 251.4, 'QRTZ BAKERY LTD')];

describe('what the AI books by itself', () => {
  it('links the seven December payments that name their invoice', () => {
    for (const [a, p, n] of [[131.4, 'QRTZ BAKERY LTD', 1040], [251.4, 'Bagelbox', 1030], [251.4, 'Bagelbox', 1028], [251.4, 'QRTZ BAKERY LTD', 1026], [251.4, 'QRTZ BAKERY LTD', 1027], [251.4, 'Bagelbox', 1029], [251.4, 'QRTZ BAKERY LTD', 1039]]) {
      expect(decide(line(a, p, `INV-${n}`), ctx({ paid: DEC, invoices: JAN }))).toMatchObject({ type: 'invoice_paid', id: `p${n}` });
    }
  });
  it('asks about the 10p overpayment', () => {
    expect(decide(line(251.5, 'NOVA LIMITED', '1007'), ctx({ paid: DEC, invoices: JAN }))).toBe(null);
  });
  it('asks when the reference names an invoice but the amount is off', () => {
    expect(decide(line(300, 'QRTZ BAKERY LTD', 'INV-1043'), ctx({ invoices: JAN }))).toBe(null);
  });
  it('pays an open invoice when the customer has only one for that amount', () => {
    expect(decide(line(251.4, 'NOVA LIMITED', 'thanks'), ctx({ invoices: JAN }))).toMatchObject({ type: 'invoice', id: 'o1042' });
  });
  it('asks when the customer has two for the same amount', () => {
    expect(decide(line(251.4, 'QRTZ BAKERY LTD', ''), ctx({ paid: DEC }))).toBe(null);
  });
  it('asks when the reference is an invoice it cannot find', () => {
    expect(decide(line(251.4, 'NOVA LIMITED', 'INV-9999'), ctx({ invoices: JAN }))).toBe(null);
  });
  it('never uses another currency, a card paid invoice, or one paid into POSUP', () => {
    expect(decide(line(251.4, 'NOVA', 'INV-1042', { currency: 'USD' }), ctx({ invoices: JAN }))).toBe(null);
    expect(decide(line(100, 'Verde', 'INV-1050'), ctx({ paid: [paid(1050, 100, 'Verde', { stripe_paid_sessions: ['PSP1'] })] }))).toBe(null);
    expect(decide(line(100, 'Verde', 'INV-1050'), ctx({ paid: [paid(1050, 100, 'Verde', { paid_into: 'posup' })] }))).toBe(null);
  });
  it('never books investment: no invoice fits', () => {
    expect(decide(line(15000, 'THE SAMPLE FAMILY REVOCABL', '', { currency: 'USD' }), ctx({ invoices: JAN }))).toBe(null);
  });
  const bill = (total, supplier_name) => ({ id: `b${total}`, total, amount_paid: 0, currency: 'GBP', supplier_name });
  it('pays an exact bill under 1,000, asks at 1,000, and always asks for Amazon', () => {
    expect(decide(line(-212.4, 'SCANNERCO EUROPE'), ctx({ bills: [bill(212.4, 'Scannerco')] }))).toMatchObject({ type: 'bill', id: 'b212.4' });
    expect(decide(line(-1000, 'SCANNERCO EUROPE'), ctx({ bills: [bill(1000, 'Scannerco')] }))).toBe(null);
    expect(decide(line(-20, 'Amazon'), ctx({ bills: [bill(20, 'Amazon')] }))).toBe(null);
  });
  it('leaves pending, undone and booked lines alone', () => {
    for (const x of [{ status: 'pending' }, { auto_off: true }, { reconciled: true }]) expect(decide(line(251.4, 'NOVA', 'INV-1042', x), ctx({ invoices: JAN }))).toBe(null);
  });
});

describe('names', () => {
  it('knows Bagelbox is Bagel Box Retail, and short names prove nothing', () => {
    expect(sameName('Bagelbox', 'Bagel Box Retail')).toBe(true);
    expect(sameName('ABC', 'ABC Foods')).toBe(false);
    expect(sameName('', 'NOVA Ltd')).toBe(false);
  });
  it('does not read 10421 as INV-1042', () => { expect(namesInvoice('ref 10421', 1042)).toBe(false); });
});

// A tiny stand in for the database, to check the run as a whole.
function fakeDb(tables, rpcs = {}) {
  return {
    tables,
    rpc: async (n, a) => ({ data: rpcs[n]?.(a), error: null }),
    from(name) {
      let rows = tables[name] || []; let patch = null;
      const q = {
        select: () => q, order: () => q, limit: () => q,
        eq: (k, v) => { rows = rows.filter(r => r[k] === v); return q; },
        in: (k, v) => { rows = rows.filter(r => v.includes(r[k])); return q; },
        not: (k) => { rows = rows.filter(r => r[k] != null); return q; },
        update: (p) => { patch = p; return q; },
        then: (ok) => { if (patch) rows.forEach(r => Object.assign(r, patch)); return Promise.resolve({ data: rows, error: null }).then(ok); },
      };
      return q;
    },
  };
}
describe('a run', () => {
  const seed = () => fakeDb({
    bank_transactions: [
      { ...line(251.4, 'NOVA', 'INV-1042'), id: 't1', dedup_key: 'k1', reconciled: false, auto_off: false },
      { ...line(251.4, 'NOVA', 'INV-1042'), id: 't2', dedup_key: 'k2', reconciled: false, auto_off: false },
    ],
    invoices: [{ ...open(1042, 251.4), company: { name: 'NOVA Ltd' } }], bills: [],
  }, { record_invoice_payment: () => ({ recorded: true }) });
  it('books one payment and never uses the same invoice twice', async () => {
    const db = seed();
    expect(await autoBook(db)).toBe(1);
    expect(db.tables.bank_transactions.map(t => t.reconciled)).toEqual([true, false]);
    expect(db.tables.bank_transactions[0]).toMatchObject({ booked_by: 'ai', matched_id: 'o1042' });
  });
  it('will not link a second line to an invoice that has one', async () => {
    const db = fakeDb({ bank_transactions: [{ id: 'a', matched_type: 'invoice', matched_id: 'p1' }] });
    expect(await bookInvoice(db, { id: 'b', amount: 1 }, { id: 'p1', status: 'paid' }, { by: 'ai' })).toMatchObject({ ok: false, reason: 'already_linked' });
  });
});

describe('a bill already marked paid from its emailed receipt', () => {
  const b = (o = {}) => ({ id: 'b9', bill_number: 9, supplier_name: 'Cloud Hosting', total: 1200, amount_paid: 1200, currency: 'GBP', bank_account_id: 'brex', paid_at: '2026-12-15', ...o });
  const t = (o = {}) => line(-1200, 'CLOUD HOSTING INC', '', { account_id: 'brex', booking_date: '2026-12-16', ...o });
  it('links the bank line, whatever the size, and pays nothing twice', () => expect(decide(t(), ctx({ paidBills: [b()] }))).toMatchObject({ type: 'bill_paid', id: 'b9' }));
  it('only from the same account, in the same week, and when one fits', () => {
    expect(decide(t({ account_id: 'monzo' }), ctx({ paidBills: [b()] }))).toBe(null);
    expect(decide(t({ booking_date: '2027-01-15' }), ctx({ paidBills: [b()] }))).toBe(null);
    expect(decide(t(), ctx({ paidBills: [b(), b({ id: 'b10' })] }))).toBe(null);
    expect(decide(t(), ctx({ paidBills: [b()], bills: [b({ id: 'b11', amount_paid: 0 })] }))).toBe(null);
  });
});
