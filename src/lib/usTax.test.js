import { describe, it, expect } from 'vitest';
import { stateFromZip, taxCategory, usLineTaxRate, usTaxSentence } from './usTax';
describe('US sales tax', () => {
  it('ZIP to state', () => {
    expect(stateFromZip('94066')).toBe('CA');
    expect(stateFromZip('84604-1234')).toBe('UT');
    expect(stateFromZip('SW1A 1AA')).toBeNull();
  });
  it('California taxes hardware only; other states nothing', () => {
    const ca = { state: 'CA', rate_pct: 9.875 };
    expect(usLineTaxRate(ca, 'hardware')).toBe(9.875);
    expect(usLineTaxRate(ca, 'saas')).toBe(0);
    expect(usLineTaxRate(ca, 'payments')).toBe(0);
    expect(usLineTaxRate({ state: 'UT', rate_pct: 7.25 }, 'hardware')).toBe(0);
  });
  it('line categories', () => {
    expect(taxCategory({ name: 'ServOS Software License - Grow' })).toBe('saas');
    expect(taxCategory({ category: 'hardware', name: 'POS' })).toBe('hardware');
    expect(taxCategory({ product_id: 'p1', name: 'x' }, [{ id: 'p1', category: 'payments' }])).toBe('payments');
    expect(taxCategory({ name: 'Sunmi Cloud Printer' })).toBe('hardware');
  });
  it('plain words', () => {
    expect(usTaxSentence({ state: 'UT' })).toMatch(/not registered in UT/);
    expect(usTaxSentence({ state: 'CA', rate_pct: 9.875, jurisdiction: 'SAN BRUNO' })).toMatch(/9.875% \(SAN BRUNO\) on hardware/);
  });
});
