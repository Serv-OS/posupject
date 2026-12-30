import { describe, it, expect } from 'vitest';
import { supplierFor, poCurrency, paymentLine, greeting, payState } from '../../supabase/functions/_shared/poText.ts';

const jarltech = {
  name: 'Jarltech', email: 'ruby@jarltech.co.uk', contact_name: 'Ruby Smith', default_currency: 'GBP',
  email_us: 'orders@jarltech.us', contact_name_us: '', credit_uk: true, account_no_uk: 'SV1234', terms_days_uk: 30,
  credit_us: false,
};

describe('purchase order wording', () => {
  it('UK on a credit account charges the account', () => {
    const s = supplierFor(jarltech, 'UK');
    expect(s.email).toBe('ruby@jarltech.co.uk');
    expect(paymentLine(s)).toBe('Please charge this order to our account SV1234 on our usual 30 day terms.');
    expect(greeting(s, 'Jarltech')).toBe('Hi Ruby,');
  });
  it('US with no account asks for a pro forma', () => {
    const s = supplierFor(jarltech, 'US');
    expect(s.email).toBe('orders@jarltech.us');
    expect(paymentLine(s, 'accounts@serv-os.app')).toBe('We do not hold a credit account with you. Please send a pro forma invoice to accounts@serv-os.app and we will pay before dispatch.');
    expect(greeting(s, 'Jarltech')).toBe('Hi Jarltech,');
  });
  it('currency: stored, else US is USD, else the supplier', () => {
    expect(poCurrency({ currency: 'USD', region: 'UK' }, jarltech)).toBe('USD');
    expect(poCurrency({ region: 'US' }, jarltech)).toBe('USD');
    expect(poCurrency({}, { default_currency: 'USD' })).toBe('USD');
    expect(poCurrency({}, jarltech)).toBe('GBP');
  });
  it('pay state after sending', () => {
    expect(payState({})).toBe(null);
    expect(payState({ sent_at: 'x', on_account: true })).toBe('on_account');
    expect(payState({ sent_at: 'x', on_account: false })).toBe('awaiting_pro_forma');
    expect(payState({ sent_at: 'x', on_account: false, paid_at: 'y' })).toBe('paid');
  });
});
