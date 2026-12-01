import { describe, it, expect } from 'vitest';
import { planFromLines, planFromName, venuesFromRecurring } from '../../supabase/functions/_shared/servosPlan.ts';

describe('ServOS plan from the monthly invoice', () => {
  it('reads the plan from the licence name', () => {
    expect(planFromName('ServOS Software License - Start')).toBe('starter');
    expect(planFromName('ServOS Software License - Grow')).toBe('growth');
    expect(planFromName('ServOS Software License - Scale')).toBe('scale');
  });
  it('a plain licence line is matched on its price, per currency', () => {
    expect(planFromLines([{ name: 'ServOS Software License', unit_price: 299 }], 'GBP').plan).toBe('scale');
    expect(planFromLines([{ name: 'ServOS Software License', unit_price: 149 }], 'GBP').plan).toBe('growth');
    expect(planFromLines([{ name: 'ServOS Software License', unit_price: 149 }], 'USD').plan).toBe('starter');
    expect(planFromLines([{ name: 'ServOS Software License', unit_price: 123 }], 'GBP').plan).toBeNull();
  });
  it('counts extra devices and HubRise', () => {
    expect(planFromLines([
      { name: 'ServOS Software License - Grow', unit_price: 149 },
      { name: 'Additional device', qty: 2, unit_price: 39 },
      { name: 'HubRise integration', unit_price: 45 },
    ], 'GBP')).toEqual({ plan: 'growth', extra_devices: 2, hubrise: true, monthly_fee: 149 + 78 + 45 });
  });
  it('no licence line sends nothing', () => {
    expect(planFromLines([{ name: 'Test', unit_price: 1 }], 'GBP')).toBeNull();
  });
  it('one entry per venue code, the newest active invoice wins', () => {
    const v = venuesFromRecurring([
      { active: true, currency: 'GBP', updated_at: '2026-11-01', location: { venue_code: 'sv-1014' }, lines: [{ name: 'ServOS Software License', unit_price: 99 }] },
      { active: true, currency: 'GBP', updated_at: '2026-12-01', location: { venue_code: 'SV-1014' }, lines: [{ name: 'ServOS Software License', unit_price: 149 }] },
      { active: false, currency: 'GBP', location: { venue_code: 'SV-1015' }, lines: [{ name: 'ServOS Software License', unit_price: 299 }] },
      { active: true, currency: 'GBP', location: { venue_code: null }, lines: [{ name: 'ServOS Software License', unit_price: 299 }] },
    ]);
    expect(v).toEqual([{ venue_code: 'SV-1014', currency: 'GBP', source: 'monthly_invoice', plan: 'growth', extra_devices: 0, hubrise: false, monthly_fee: 149 }]);
  });
});

describe('signed quotes and real prices', () => {
  it('a won quote is used when there is no monthly invoice yet, at its real price', () => {
    const v = venuesFromRecurring([], [
      { quote_number: 1020, status: 'won', currency: 'USD', location: { venue_code: 'SV-1021' }, lines: [{ name: 'ServOS Software License', qty: 1, unit_price: 399, billing_type: 'monthly' }, { name: 'POS terminal', qty: 2, unit_price: 659, billing_type: 'one_off' }] },
    ]);
    expect(v).toEqual([{ venue_code: 'SV-1021', currency: 'USD', source: 'quote 1020', plan: 'scale', extra_devices: 0, hubrise: false, monthly_fee: 399 }]);
  });
  it('a price that is not a list price still sends the real fee, with no plan', () => {
    expect(planFromLines([{ name: 'ServOS Software License', unit_price: 349 }], 'USD')).toEqual({ plan: null, extra_devices: 0, hubrise: false, monthly_fee: 349 });
  });
  it('a monthly invoice beats a quote for the same venue', () => {
    const v = venuesFromRecurring(
      [{ active: true, currency: 'GBP', location: { venue_code: 'SV-1' }, lines: [{ name: 'ServOS Software License', unit_price: 149 }] }],
      [{ quote_number: 9, currency: 'GBP', location: { venue_code: 'SV-1' }, lines: [{ name: 'ServOS Software License', unit_price: 299, billing_type: 'monthly' }] }]);
    expect(v).toHaveLength(1); expect(v[0].monthly_fee).toBe(149);
  });
});

describe('discounts', () => {
  it('a discounted quote line sends what it really charges', () => {
    expect(planFromLines([{ name: 'ServOS Software License - Grow', qty: 1, unit_price: 199, discount: 50, line_total: 149, billing_type: 'monthly' }], 'GBP'))
      .toEqual({ plan: 'growth', extra_devices: 0, hubrise: false, monthly_fee: 149 });
  });
});
