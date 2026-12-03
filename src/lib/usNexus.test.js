import { describe, it, expect } from 'vitest';
import { salesByState, nexusStatus, netSales, siteState } from './usNexus';

describe('US sales per state (nexus tracker)', () => {
  const today = new Date('2026-12-03T12:00:00Z');
  const invs = [
    { issue_date: '2026-03-01', subtotal: 60000, total: 64000, st: 'UT' },
    { issue_date: '2026-11-01', subtotal: 20000, total: 21000, st: 'UT' },
    { issue_date: '2025-06-01', subtotal: 50000, total: 50000, st: 'UT' },
    { issue_date: '2025-12-20', subtotal: 1000, total: 1000, st: 'UT' },
    { issue_date: '2024-12-31', subtotal: 999999, total: 999999, st: 'UT' },
    { issue_date: '2026-05-01', subtotal: 500, total: 500, st: null },
  ];
  const r = salesByState(invs, (i) => i.st, today);
  it('splits this year, last year and the last 12 months; ignores older', () => {
    expect(r.byState.UT.thisYear).toBe(80000);
    expect(r.byState.UT.lastYear).toBe(51000);
    expect(r.byState.UT.last12).toBe(81000);
    expect(r.unplaced).toEqual({ amount: 500, count: 1 });
  });
  it('warns at 75%, flags over 100%', () => {
    expect(nexusStatus({ nexus_sales_usd: 100000 }, r.byState.UT).level).toBe('close');
    expect(nexusStatus({ nexus_sales_usd: 80000 }, r.byState.UT).level).toBe('over');
    expect(nexusStatus({ nexus_sales_usd: 500000 }, r.byState.UT).level).toBe('ok');
    expect(nexusStatus({ has_sales_tax: false, nexus_sales_usd: null }, r.byState.UT).level).toBe('none');
  });
  it('either test vs both tests (New York)', () => {
    const s = { thisYear: 10000, lastYear: 0, last12: 10000, countThisYear: 250, countLastYear: 0, count12: 250 };
    expect(nexusStatus({ nexus_sales_usd: 100000, nexus_transactions: 200, nexus_note: 'either test' }, s).level).toBe('over');
    expect(nexusStatus({ nexus_sales_usd: 500000, nexus_transactions: 100, nexus_note: 'BOTH tests' }, s).level).toBe('ok');
  });
  it('credit notes come off, ZIP from the address line', () => {
    expect(netSales({ subtotal: 100, total: 110, amount_credited: 55 })).toBe(50);
    expect(siteState({ postcode: '', address: '1 Main St, Provo UT 84604' })).toBe('UT');
  });
});
