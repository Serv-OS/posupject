import { describe, it, expect } from 'vitest';
import { cleanDoc, buildLines, madeOutTo, senderChecked, orderPaid, plan, isOurs, dated, receiptsOnly } from '../../supabase/functions/_shared/billRules.ts';

const GOOGLE = (rest) => [{ name: 'Authentication-Results', value: `mx.google.com; ${rest}` }];
const inv = (o = {}) => cleanDoc({ kind: 'invoice', supplier: 'Northwind Kiosks Ltd', number: 'NW-500', bill_to: 'ServOS App Limited', issue_date: '2026-12-20', due_date: '2027-01-19', currency: 'GBP',
  lines: [{ name: 'Printer', qty: 2, unit_price: 100, amount: 200, tax_rate: 20 }, { name: 'Shipping', qty: 1, unit_price: 12.5, amount: 12.5, tax_rate: 20 }], net: 212.5, tax: 42.5, total: 255, category: 'equipment', ...o });
const ctx = (o = {}) => ({ from: 'accounts@northwind.test', checked: true, hasFile: true, today: '2027-01-01', starts: { UK: '2026-12-01', US: '2026-12-01' },
  suppliers: [{ id: 'nw', name: 'Northwind ' }, { id: 'am', name: 'Amazon' }], senders: [{ email: 'accounts@northwind.test', supplier_id: 'nw', rule: 'always', company: 'UK', posup_ok: false }],
  bills: [], held: [], cards: [], accounts: [{ id: 'cot', last4: '0000' }, { id: 'mz', last4: null }], ...o });
const bill = (o = {}) => ({ id: 'b1', bill_number: 7, supplier_id: 'nw', supplier_name: 'Northwind', supplier_ref: 'NW-500', total: 255, amount_paid: 0, currency: 'GBP', status: 'to_pay', issue_date: '2026-12-20', ...o });
const PAID = { paid: true, paid_on: '2026-12-21', card_last4: '•••• 0000' };
const receipt = (o = {}) => cleanDoc({ kind: 'receipt', supplier: 'Northwind Kiosks', currency: 'GBP', total: 255, paid_amount: 255, number: 'PAY1', ...PAID, ...o });

describe('a new bill', () => {
  it('goes in by itself from a supplier and address we know', () => {
    const p = plan(inv(), ctx());
    expect(p).toMatchObject({ do: 'bill', auto: true, why: null, supplier_id: 'nw', pay: null });
    expect(p.bill).toMatchObject({ supplier_ref: 'NW-500', ledger_company: 'UK', subtotal: 212.5, tax_amount: 42.5, total: 255, due_date: '2027-01-19', vat_reclaimable: false });
    expect(p.lines.map(l => l.line_total)).toEqual([200, 12.5]);
  });
  it('claims VAT only once ServOS has a VAT number, and never on a POSUP invoice', () => {
    expect(plan(inv(), ctx({ ukVat: true })).bill.vat_reclaimable).toBe(true);
    const s = [{ ...ctx().senders[0], posup_ok: true }];
    const p = plan(inv({ bill_to: 'POSUP Limited' }), ctx({ ukVat: true, senders: s }));
    expect(p.auto).toBe(true);
    expect(p.bill).toMatchObject({ ledger_company: 'UK', vat_reclaimable: false });
  });
  const asks = (doc, c, why) => { const p = plan(doc, ctx(c)); expect(p.auto).toBe(false); expect(p.reasons.join('|')).toMatch(why); return p; };
  it('asks when anything is not certain', () => {
    asks(inv({ supplier: 'Brand New Co' }), {}, /New supplier/);
    asks(inv(), { from: 'someone@else.test' }, /First one from this address/);
    asks(inv(), { checked: false }, /could not confirm/);
    asks(inv({ bill_to: 'POSUP Limited' }), {}, /Was it for ServOS/);
    asks(inv({ total: 256 }), {}, /do not add up/);
    asks(inv({ net: 200 }), {}, /do not add up/);
    asks(inv({ number: null }), {}, /No invoice number/);
    asks(inv(), { hasFile: false }, /No PDF/);
    asks(inv({ currency: 'EUR' }), {}, /In EUR/);
    asks(inv({ issue_date: '2026-11-02' }), {}, /before the books/);
    asks(inv({ issue_date: '2027-02-02' }), {}, /future/);
    asks(inv({ lines: [{ name: 'Kiosk', qty: 1, unit_price: 1000, amount: 1000 }], net: 1000, tax: 200, total: 1200 }), {}, /1,000 or more/);
    asks(inv({ bank_last4: '9999' }), { banksSeen: { nw: ['1234'] } }, /bank details/);
    asks(inv({ ...PAID, card_last4: '5555' }), {}, /Which card ends 5555/);
    asks(inv({ supplier: 'Amazon' }), { from: 'a@amazon.test', senders: [{ email: 'a@amazon.test', supplier_id: 'am', rule: 'always' }] }, /Amazon/);
    asks(inv({ number: 'NW-501' }), { bills: [bill()] }, /Looks like BILL-7/);
  });
  it('does not take a known address as proof of another supplier', () => asks(inv({ supplier: 'Fabrikam Web' }), {}, /New supplier/));
  it('asks UK or US when the invoice does not say and we have not been told', () => asks(inv({ bill_to: 'Peter' }), { senders: [{ ...ctx().senders[0], company: null }] }, /UK or US/));
  it('leaves alone what he said is never ours, our own invoices, and anything else', () => {
    expect(plan(inv(), ctx({ senders: [{ ...ctx().senders[0], rule: 'never' }] })).do).toBe('ignore');
    expect(plan(inv({ supplier: 'ServOS App Limited' }), ctx()).do).toBe('ignore');
    expect(plan(cleanDoc({ kind: 'newsletter', supplier: 'X' }), ctx()).do).toBe('ignore');
    expect(isOurs('Serversos Hosting')).toBe(false);
  });
  it('is paid from the card on the receipt', () => expect(plan(inv(PAID), ctx())).toMatchObject({ auto: true, pay: { on: '2026-12-21', amount: 255, account_id: 'cot' }, bill: { due_date: null } }));
});

describe('one purchase is one bill', () => {
  it('the same invoice twice only adds the PDF', () => expect(plan(inv({ number: 'nw 500' }), ctx({ bills: [bill()] }))).toMatchObject({ do: 'attach', bill_id: 'b1' }));
  it('the same number with another total is never added', () => expect(plan(inv({ total: 300, net: 257.5 }), ctx({ bills: [bill()] }))).toMatchObject({ do: 'none', auto: false }));
  it('order, receipt, invoice', () => {
    const order = inv({ kind: 'order', number: 'SO-9', currency: 'USD', bill_to: 'ServOS App Inc', lines: [{ name: 'Kiosk', qty: 1, unit_price: 600, amount: 600 }], net: 600, tax: 0, total: 600, pay_options: [600, 618] });
    expect(plan(order, ctx())).toMatchObject({ do: 'hold' });
    const held = [{ id: 'h1', data: order, from_email: 'accounts@northwind.test', checked: true, file_path: 'x' }];
    const r = receipt({ currency: 'USD', total: 618, paid_amount: 618 });
    const p = plan(r, ctx({ held, from: 'no-reply@pay.test' }));
    expect(p).toMatchObject({ do: 'bill', auto: true, held_id: 'h1', pay: { amount: 618, account_id: 'cot' }, bill: { supplier_ref: 'SO-9', total: 618, subtotal: 618, ledger_company: 'US' } });
    expect(p.lines.at(-1)).toMatchObject({ name: 'Card fee', line_total: 18 });
    const made = bill({ supplier_ref: 'SO-9', total: 618, amount_paid: 618, currency: 'USD', status: 'paid', paid_at: '2026-12-21' });
    expect(plan(inv({ number: 'INV-77', order_number: 'SO-9', currency: 'USD', total: 618, net: 618, tax: 0 }), ctx({ bills: [made] }))).toMatchObject({ do: 'attach', bill_id: 'b1' });
    expect(plan(r, ctx({ bills: [made] }))).toMatchObject({ do: 'attach', bill_id: 'b1' });
  });
  it('a second part shipment on one order asks', () => expect(plan(inv({ number: 'NW-502', order_number: 'SO-9' }), ctx({ bills: [bill({ supplier_ref: 'SO-9', total: 900 })] }))).toMatchObject({ do: 'bill', auto: false }));
  it('a receipt smaller than the order does not turn it into a bill', () => {
    const held = [{ id: 'h1', data: inv({ kind: 'order', pay_options: [100] }), checked: true }];
    expect(plan(receipt({ total: 100, paid_amount: 100 }), ctx({ held })).held_id).toBeUndefined();
  });
});

describe('receipts', () => {
  it('marks the one open bill paid', () => expect(plan(receipt(), ctx({ bills: [bill()] }))).toMatchObject({ do: 'pay', bill_id: 'b1', auto: true, pay: { account_id: 'cot' } }));
  it('asks which card, or when two bills fit', () => {
    expect(plan(receipt({ card_last4: '7777' }), ctx({ bills: [bill()] }))).toMatchObject({ do: 'pay', auto: false, why: 'Which card ends 7777?' });
    expect(plan(receipt(), ctx({ bills: [bill(), bill({ id: 'b2', supplier_ref: 'X-900' })] }))).toMatchObject({ do: 'none', auto: false });
  });
  it('with no bill at all it asks, never guesses', () => expect(plan(receipt(), ctx())).toMatchObject({ do: 'bill', auto: false }));
  it('another currency is another payment', () => expect(plan(receipt({ currency: 'USD' }), ctx({ bills: [bill()] })).do).toBe('bill'));
});

describe('reading', () => {
  it('keeps the amount shown when a unit price has hidden decimals', () => {
    const b = buildLines(inv({ lines: [{ name: 'Hours', qty: 3, unit_price: 3.33, amount: 10 }], net: 10, tax: 2, total: 12 }));
    expect(b.ok).toBe(true);
    expect(b.lines[0]).toMatchObject({ name: 'Hours x 3', qty: 1, unit_price: 10, line_total: 10, tax_rate: 20 });
  });
  it('a card fee goes on as its own line only when there is one', () => expect(orderPaid(inv({ kind: 'order' }), receipt()).lines).toHaveLength(2));
  it('who it is made out to', () => expect(['ServOS App Inc', 'SERVOS APP LIMITED', 'POSUP Ltd', 'ServOS', 'Someone'].map(madeOutTo)).toEqual(['US', 'UK', 'posup', null, null]));
  it("only Google's own check of the sender counts", () => {
    expect(senderChecked('a@shop.test', GOOGLE('dkim=pass header.i=@shop.test; spf=pass'))).toBe(true);
    expect(senderChecked('a@mail.shop.test', GOOGLE('dkim=pass header.d=shop.test'))).toBe(true);
    expect(senderChecked('a@shop.test', GOOGLE('dkim=pass header.i=@evil.test; spf=pass; dmarc=fail'))).toBe(false);
    expect(senderChecked('a@shop.test', GOOGLE('dkim=pass header.i=@notshop.test'))).toBe(false);
    expect(senderChecked('a@shop.test', [{ name: 'Authentication-Results', value: 'evil.test; dmarc=pass' }])).toBe(false);
    expect(senderChecked('a@shop.test', [])).toBe(false);
  });
});

describe('top ups: a receipt and never an invoice', () => {
  const top = (o = {}) => receipt({ supplier: 'Northwind', number: 'TX2', total: 40.06, paid_amount: 40.06, paid_on: '2026-12-31', ...o });
  const first = bill({ supplier_ref: 'TX1', total: 40.06, amount_paid: 40.06, status: 'paid', paid_at: '2026-12-23', issue_date: '2026-12-23' });
  it('asks the first time, then goes in by itself', () => {
    expect(plan(top(), ctx({ hasFile: false, senders: [] })).auto).toBe(false);
    expect(plan(top(), ctx({ hasFile: false })).auto).toBe(false);
    expect(plan(top(), ctx({ hasFile: false, receiptsOnly: ['nw'] }))).toMatchObject({ do: 'bill', auto: true, bill: { supplier_ref: 'TX2', total: 40.06 } });
    expect(plan(top({ number: null }), ctx({ hasFile: false, receiptsOnly: ['nw'] })).auto).toBe(false);
  });
  it('still asks when its figures disagree, and never lets an invoice off', () => {
    expect(plan(top({ net: 30 }), ctx({ hasFile: false })).reasons.join()).toMatch(/do not add up/);
    expect(plan(top({ lines: [{ name: 'Credit', qty: 1, unit_price: 30, amount: 30 }] }), ctx({ hasFile: false })).reasons.join()).toMatch(/do not add up/);
    expect(plan(inv({ lines: [] }), ctx()).reasons.join()).toMatch(/do not add up/);
  });
  it('never swallows a second one of the same amount', () => {
    expect(plan(top(), ctx({ hasFile: false, receiptsOnly: ['nw'], bills: [first] }))).toMatchObject({ do: 'bill', auto: false, why: expect.stringMatching(/Looks like BILL-7/) });
  });
  it('trusts receipts only from a supplier who sends nothing else', () => {
    const r = (kind, status = 'booked', supplier_id = 'nw') => ({ supplier_id, status, data: { kind } });
    expect(receiptsOnly([r('receipt'), r('receipt')])).toEqual(['nw']);
    expect(receiptsOnly([r('receipt'), r('invoice', 'attached')])).toEqual([]);
    expect(receiptsOnly([r('receipt', 'attached')])).toEqual([]);
  });
  it('uses the day it arrived when the receipt has no date, and never on an invoice', () => {
    expect(dated(top({ paid_on: null }), '2026-12-31T11:24:40Z').paid_on).toBe('2026-12-31');
    expect(dated(top(), '2027-01-05T00:00:00Z').paid_on).toBe('2026-12-31');
    expect(dated(inv({ issue_date: null }), '2026-12-31T11:24:40Z').paid_on).toBe(null);
  });
  it('still joins a receipt to the bill it paid', () => {
    expect(plan(top({ paid_on: '2026-12-24' }), ctx({ bills: [first] }))).toMatchObject({ do: 'attach', bill_id: 'b1' });
    expect(plan(top({ number: 'TX1' }), ctx({ bills: [first] }))).toMatchObject({ do: 'attach', bill_id: 'b1' });
  });
});
