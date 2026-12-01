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
    expect(planFromLines([{ name: 'ServOS Software License', unit_price: 123 }], 'GBP')).toBeNull();
  });
  it('counts extra devices and HubRise', () => {
    expect(planFromLines([
      { name: 'ServOS Software License - Grow', unit_price: 149 },
      { name: 'Additional device', qty: 2, unit_price: 39 },
      { name: 'HubRise integration', unit_price: 45 },
    ], 'GBP')).toEqual({ plan: 'growth', extra_devices: 2, hubrise: true });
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
    expect(v).toEqual([{ venue_code: 'SV-1014', currency: 'GBP', plan: 'growth', extra_devices: 0, hubrise: false }]);
  });
});
