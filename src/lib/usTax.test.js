import { describe, it, expect } from 'vitest';
import { entryFromRows, stateFromZip, taxCategory, usLineTaxRate, usTaxSentence, ruleOn, nextChange } from './usTax';
describe('US sales tax', () => {
  it('ZIP to state', () => {
    expect(stateFromZip('94066')).toBe('CA');
    expect(stateFromZip('84604-1234')).toBe('UT');
    expect(stateFromZip('SW1A 1AA')).toBeNull();
  });
  it('California 2026: hardware only; other states nothing', () => {
    const ca = { state: 'CA', rate_pct: 9.875 };
    expect(usLineTaxRate(ca, 'hardware', '2026-12-31')).toBe(9.875);
    expect(usLineTaxRate(ca, 'saas', '2026-12-31')).toBe(0);
    expect(usLineTaxRate(ca, 'payments', '2026-12-31')).toBe(0);
    expect(usLineTaxRate({ state: 'UT', rate_pct: 7.25 }, 'hardware', '2026-12-31')).toBe(0);
  });
  it('California from 1 Jan 2027 (SB 122): software taxed too, card processing and services still not', () => {
    const ca = { state: 'CA', rate_pct: 9.875 };
    expect(usLineTaxRate(ca, 'saas', '2027-01-01')).toBe(9.875);
    expect(usLineTaxRate(ca, 'hardware', '2027-01-01')).toBe(9.875);
    expect(usLineTaxRate(ca, 'payments', '2027-01-01')).toBe(0);
    expect(usLineTaxRate(ca, 'services', '2027-02-15')).toBe(0);
    expect(ruleOn('CA', '2027-01-01').taxable.saas).toBe(true);
    expect(nextChange('CA', '2026-12-02').from).toBe('2027-01-01');
    expect(nextChange('CA', '2027-01-01')).toBeNull();
  });
  it('line categories', () => {
    expect(taxCategory({ name: 'ServOS Software License - Grow' })).toBe('saas');
    expect(taxCategory({ category: 'hardware', name: 'POS' })).toBe('hardware');
    expect(taxCategory({ product_id: 'p1', name: 'x' }, [{ id: 'p1', category: 'payments' }])).toBe('payments');
    expect(taxCategory({ name: 'Sunmi Cloud Printer' })).toBe('hardware');
  });
  it('plain words', () => {
    expect(usTaxSentence({ state: 'UT' })).toMatch(/not registered in UT/);
    const sb = { state: 'CA', rate_pct: 9.875, jurisdiction: 'SAN BRUNO' };
    expect(usTaxSentence(sb, '2026-12-10')).toMatch(/9.875% \(SAN BRUNO\) on hardware\./);
    expect(usTaxSentence(sb, '2026-12-10')).toMatch(/From January 1, 2027, software is taxed too/);
    expect(usTaxSentence(sb, '2027-01-05')).toMatch(/on hardware and software\. Set up and card processing are not taxed/);
  });
  it('live table from the database wins, with Texas 80% and Connecticut 1%', () => {
    const tx = entryFromRows({ state: 'TX', name: 'Texas', registered: true },
      [{ state: 'TX', from_date: '1900-01-01', hardware: true, saas: true, services: false, payments: false, saas_share: 0.8 }]);
    expect(usLineTaxRate({ state: 'TX', rate_pct: 8.25, table: tx }, 'saas', '2026-12-03')).toBe(6.6);
    expect(usLineTaxRate({ state: 'TX', rate_pct: 8.25, table: tx }, 'hardware', '2026-12-03')).toBe(8.25);
    const ct = entryFromRows({ state: 'CT', name: 'Connecticut', registered: true },
      [{ state: 'CT', from_date: '1900-01-01', hardware: true, saas: true, services: true, payments: false, saas_rate_pct: 1 }]);
    expect(usLineTaxRate({ state: 'CT', rate_pct: 6.35, table: ct }, 'saas')).toBe(1);
    const caOff = entryFromRows({ state: 'CA', name: 'California', registered: false }, []);
    expect(usLineTaxRate({ state: 'CA', rate_pct: 9.875, table: caOff }, 'hardware')).toBe(0);
    expect(usTaxSentence({ state: 'TX', rate_pct: 0, table: entryFromRows({ state: 'TX', name: 'Texas', registered: false }, []) })).toBe('Sales tax: none. We are not registered in Texas.');
  });
});
