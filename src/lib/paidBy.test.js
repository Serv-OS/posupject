import { describe, it, expect } from 'vitest';
import { cardPayments, paidBySummary, brandName } from './paidBy.js';

// The shape of INV-1024: paid on the pay link with a Visa, card saved for next time.
const inv = { amount_paid: 178.8, stripe_paid_sessions: ['TR5WJGFGGKVW2GQ9'], paid_into: null };
const ev = [{ psp_reference: 'TR5WJGFGGKVW2GQ9', event_code: 'AUTHORISATION', success: true, created_at: '2026-12-29T14:07:59Z',
  payload: { paymentMethod: 'visa', amount: { value: 17880, currency: 'GBP' },
    additionalData: { cardSummary: '3004', paymentLinkId: 'PL2B00EB078944B619E01E2E6', recurringProcessingModel: 'UnscheduledCardOnFile' } } }];

describe('how an invoice was paid', () => {
  it('reads a pay link card payment from Adyen', () => {
    const [c] = cardPayments(inv, ev);
    expect(c).toMatchObject({ provider: 'Adyen', brand: 'Visa', last4: '3004', amount: 178.8, currency: 'GBP', how: 'link', refunded: false });
    expect(paidBySummary(inv, ev, [])).toBe('Card (Visa ending 3004) through Adyen');
  });
  it('an autopay charge has no pay link', () => {
    const e2 = [{ ...ev[0], payload: { ...ev[0].payload, additionalData: { cardSummary: '3004' } } }];
    expect(cardPayments(inv, e2)[0].how).toBe('saved');
  });
  it('still says card when the Adyen details cannot be read (not an owner)', () => {
    expect(paidBySummary(inv, [], [])).toBe('Card through Adyen');
    expect(cardPayments(inv, [])[0].how).toBeNull();
  });
  it('marked paid by hand, and into POSUP', () => {
    const hand = { amount_paid: 100, stripe_paid_sessions: [], paid_into: 'posup' };
    expect(paidBySummary(hand, [], [{ kind: 'payment' }])).toBe('Marked paid by hand, into the POSUP account');
    expect(paidBySummary({ amount_paid: 50 }, [], [])).toBe('Marked paid by hand');
    expect(paidBySummary({ amount_paid: 0 }, [], [])).toBeNull();
  });
  it('a refund is shown', () => {
    const r = [...ev, { psp_reference: 'XYZ', event_code: 'REFUND', success: true, payload: { originalReference: 'TR5WJGFGGKVW2GQ9' } }];
    expect(cardPayments(inv, r)[0].refunded).toBe(true);
  });
  it('wallet brands', () => { expect(brandName('mc_applepay')).toBe('Mastercard (Apple Pay)'); });
});
