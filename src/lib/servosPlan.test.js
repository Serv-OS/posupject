import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { planFromLines, planFromName, venuesFromRecurring, billingByVenue, withBilling, payPath, PAY_BASE } from '../../supabase/functions/_shared/servosPlan.ts';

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
  it('a Delivery apps line (UrbanPiper) switches the add on on and counts in the fee', () => {
    expect(planFromLines([
      { name: 'ServOS Software License - Start', unit_price: 99 },
      { name: 'ServOS Delivery apps link', unit_price: 59 },
    ], 'GBP')).toEqual({ plan: 'starter', extra_devices: 0, hubrise: true, monthly_fee: 99 + 59 });
    expect(planFromLines([
      { name: 'ServOS Software License - Grow', unit_price: 299 },
      { name: 'ServOS Delivery apps link (Main Street)', unit_price: 99 },
    ], 'USD')).toEqual({ plan: 'growth', extra_devices: 0, hubrise: true, monthly_fee: 299 + 99 });
    expect(planFromLines([
      { name: 'ServOS Software License - Start', unit_price: 99 },
      { name: 'UrbanPiper delivery integration', unit_price: 59 },
    ], 'GBP')).toEqual({ plan: 'starter', extra_devices: 0, hubrise: true, monthly_fee: 158 });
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

describe('ServOS billing warning: what each venue owes', () => {
  const locs = [
    { id: 'L1', company_id: 'C1', venue_code: 'sv-1012', billing_exempt: false },
    { id: 'L2', company_id: 'C1', venue_code: 'SV-1013', billing_exempt: false },
    { id: 'L3', company_id: 'C2', venue_code: 'SV-1014', billing_exempt: true },
    { id: 'L4', company_id: 'C3', venue_code: 'SV-1015' },
  ];
  const inv = (o) => ({ status: 'sent', currency: 'GBP', total: 100, amount_paid: 0, amount_credited: 0, amount_allocated: 0, ...o });
  const today = '2026-12-04';

  it('the oldest overdue due date and the sum of unpaid balances, per site', () => {
    const b = billingByVenue(locs, [
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-20', total: 149 }),
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-01', total: 99, amount_paid: 40, status: 'partially_paid' }),
      inv({ company_id: 'C1', location_id: 'L2', due_date: '2026-11-15', total: 10 }),
    ], today);
    expect(b.get('SV-1012')).toEqual({ overdue_since: '2026-11-01', overdue_amount: 208, billing_exempt: false, currency: 'GBP', pay_path: null });
    expect(b.get('SV-1013').overdue_since).toBe('2026-11-15');
  });
  it('not yet due, due today, paid, draft, void and fully credited do not count', () => {
    const b = billingByVenue(locs, [
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-12-04' }),
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-12-20' }),
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-01', status: 'paid' }),
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-01', status: 'draft' }),
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-01', status: 'void' }),
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-01', amount_credited: 100 }),
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-01', amount_paid: 100 }),
    ], today);
    expect(b.get('SV-1012')).toEqual({ overdue_since: null, overdue_amount: 0, billing_exempt: false, currency: null, pay_path: null });
  });
  it('an invoice with no site warns no site (site level only, Peter 4 Dec 2026)', () => {
    const b = billingByVenue(locs, [inv({ company_id: 'C1', location_id: null, due_date: '2026-11-10' })], today);
    expect(b.get('SV-1012').overdue_since).toBeNull();
    expect(b.get('SV-1013').overdue_since).toBeNull();
    expect(b.get('SV-1015').overdue_since).toBeNull();
  });
  it('another site of the same company does not count', () => {
    const b = billingByVenue(locs, [inv({ company_id: 'C1', location_id: 'L2', due_date: '2026-11-10' })], today);
    expect(b.get('SV-1012').overdue_since).toBeNull();
  });
  it('a free of charge site is never overdue', () => {
    const b = billingByVenue(locs, [inv({ company_id: 'C2', location_id: 'L3', due_date: '2026-10-01' })], today);
    expect(b.get('SV-1014')).toEqual({ overdue_since: null, overdue_amount: 0, billing_exempt: true, currency: null, pay_path: null });
  });
  it('only the oldest invoice currency is summed', () => {
    const b = billingByVenue(locs, [
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-01', currency: 'USD', total: 349 }),
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-02', currency: 'GBP', total: 99 }),
    ], today);
    expect(b.get('SV-1012')).toMatchObject({ currency: 'USD', overdue_amount: 349 });
  });
  it('plan entries carry billing; venues with no plan go in the billing list only', () => {
    const b = billingByVenue(locs, [inv({ company_id: 'C1', location_id: 'L2', due_date: '2026-11-10', total: 50 })], today);
    const out = withBilling([{ venue_code: 'SV-1012', plan: 'growth' }], b);
    expect(out.venues).toEqual([{ venue_code: 'SV-1012', plan: 'growth', overdue_since: null, overdue_amount: 0, billing_exempt: false, billing_currency: null, pay_url: null }]);
    expect(out.billing.map((v) => v.venue_code)).toEqual(['SV-1013', 'SV-1014', 'SV-1015']);
    expect(out.billing[0]).toEqual({ venue_code: 'SV-1013', overdue_since: '2026-11-10', overdue_amount: 50, billing_exempt: false, billing_currency: 'GBP', pay_url: null });
    expect(out.billing[0].plan).toBeUndefined();
  });
  it('pay_url: the public page of the oldest overdue invoice (billing pause, 4 Dec 2026)', () => {
    const T1 = '0123456789abcdef0123456789abcdef', T2 = 'fedcba9876543210fedcba9876543210';
    const b = billingByVenue(locs, [
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-20', public_token: T2 }),
      inv({ company_id: 'C1', location_id: 'L1', due_date: '2026-11-01', public_token: T1 }),
      inv({ company_id: 'C1', location_id: 'L2', due_date: '2026-11-01', public_token: null }),
      inv({ company_id: 'C1', location_id: 'L2', due_date: '2026-11-05', public_token: T2 }),
    ], today);
    expect(b.get('SV-1012').pay_path).toBe(`/i/${T1}`);
    // the oldest has no page: the next oldest that has one
    expect(b.get('SV-1013').pay_path).toBe(`/i/${T2}`);
    const out = withBilling([{ venue_code: 'SV-1012', plan: 'growth' }], b);
    expect(out.venues[0].pay_url).toBe(`https://billing.serv-os.app/i/${T1}`);
    expect(withBilling([], b).billing.find((v) => v.venue_code === 'SV-1013').pay_url).toBe(`https://billing.serv-os.app/i/${T2}`);
    // nothing overdue = no link
    expect(withBilling([], b).billing.find((v) => v.venue_code === 'SV-1015').pay_url).toBeNull();
    // the customer address only: never posupject.vercel.app or the staff address, never an odd token
    expect(PAY_BASE).toBe('https://billing.serv-os.app');
    const src = readFileSync(new URL('../../supabase/functions/_shared/servosPlan.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/SERVOS_LINK_BASE/);
    for (const bad of [null, '', 'short', 'has space in it ok', '../../admin', 'a'.repeat(200)]) expect(payPath({ public_token: bad })).toBeNull();
    expect(payPath({ public_token: T1 })).toBe(`/i/${T1}`);
  });
});
