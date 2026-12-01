import { describe, it, expect } from 'vitest';
import {
  normalizeVenueCode, codesFrom, secretOk, absolute, matchCodes, venueInvoices, venueCard, venueBilling, changeScope, MAX_CODES,
} from '../../supabase/functions/_shared/servosBilling.ts';

const CO = 'co-1', CO2 = 'co-2', L1 = 'loc-1', L2 = 'loc-2';
const BASE = 'https://posupject.vercel.app';
const inv = (o) => ({ id: o.id, invoice_number: o.n || 1, company_id: CO, location_id: null, status: 'sent', issue_date: '2026-11-01', due_date: '2099-12-01', total: 100, amount_paid: 0, currency: 'GBP', public_token: `tok-${o.id}`, ...o });

describe('venue codes', () => {
  it('cleans a code and refuses what is not one', () => {
    expect(normalizeVenueCode(' sv-1012 ')).toBe('SV-1012');
    expect(normalizeVenueCode('SV 1012')).toBe('SV1012');
    expect(normalizeVenueCode('')).toBe('');
    expect(normalizeVenueCode("SV-1' or 1=1")).toBe('');
    expect(normalizeVenueCode(null)).toBe('');
  });
  it('keeps distinct valid codes, capped', () => {
    expect(codesFrom(['sv-1', 'SV-1', 'bad code!', 'SV-2'])).toEqual(['SV-1', 'SV-2']);
    expect(codesFrom('SV-9')).toEqual(['SV-9']);
    expect(codesFrom(undefined)).toEqual([]);
    expect(codesFrom(Array.from({ length: 80 }, (_, i) => `SV-${i}`))).toHaveLength(MAX_CODES);
  });
  it('matches codes to CRM locations whatever the case, never a location with no company', () => {
    const m = matchCodes(['SV-1012', 'SV-2'], [
      { id: L1, name: 'Headingly', company_id: CO, venue_code: 'sv-1012' },
      { id: L2, name: 'Orphan', company_id: null, venue_code: 'SV-2' },
      { id: 'x', name: 'Other', company_id: CO2, venue_code: 'SV-3' },
    ]);
    expect([...m.keys()]).toEqual(['SV-1012']);
    expect(m.get('SV-1012').id).toBe(L1);
  });
});

describe('the shared secret', () => {
  const S = 'a'.repeat(40);
  it('lets the exact secret in and nothing else', () => {
    expect(secretOk(S, S)).toBe(true);
    expect(secretOk('a'.repeat(39) + 'b', S)).toBe(false);
    expect(secretOk('', S)).toBe(false);
    expect(secretOk(null, S)).toBe(false);
  });
  it('fails closed when the secret is missing or short', () => {
    expect(secretOk('', '')).toBe(false);
    expect(secretOk(undefined, undefined)).toBe(false);
    expect(secretOk('short', 'short')).toBe(false);
  });
});

describe('what a venue sees', () => {
  const invoices = [
    inv({ id: 'mine', location_id: L1, n: 1 }),
    inv({ id: 'company', location_id: null, n: 2 }),
    inv({ id: 'other-site', location_id: L2, n: 3 }),
    inv({ id: 'other-company', company_id: CO2, location_id: L1, n: 4 }),
    inv({ id: 'draft', location_id: L1, status: 'draft', n: 5 }),
    inv({ id: 'void', location_id: L1, status: 'void', n: 6 }),
    inv({ id: 'paid', location_id: L1, status: 'paid', amount_paid: 100, n: 7 }),
  ];
  it('its own invoices and the company ones with no site, never another site or company, never drafts', () => {
    const rows = venueInvoices(invoices, CO, L1, BASE);
    expect(rows.map((r) => r.id).sort()).toEqual(['company', 'mine', 'paid']);
  });
  it('gives absolute pay links, the balance and a site_wide flag, and no internal fields', () => {
    const rows = venueInvoices(invoices, CO, L1, BASE);
    const mine = rows.find((r) => r.id === 'mine');
    expect(mine.pay_url).toBe(`${BASE}/i/tok-mine`);
    expect(mine.number).toBe('INV-1');
    expect(mine.balance).toBe(100);
    expect(mine.site_wide).toBe(false);
    expect(rows.find((r) => r.id === 'company').site_wide).toBe(true);
    expect(mine).not.toHaveProperty('public_token');
    expect(mine).not.toHaveProperty('location_id');
    expect(rows[rows.length - 1].status).toBe('paid');
  });
  it('a part paid invoice shows what is left', () => {
    const rows = venueInvoices([inv({ id: 'part', location_id: L1, status: 'partially_paid', amount_paid: 40 })], CO, L1, BASE);
    expect(rows[0].balance).toBe(60);
  });
  it('absolute links never double the slash', () => {
    expect(absolute(`${BASE}/`, '/card/x')).toBe(`${BASE}/card/x`);
    expect(absolute(BASE, null)).toBe(null);
  });
});

describe('the card', () => {
  const cards = [
    { id: 'c-co', company_id: CO, location_id: null, active: true, brand: 'visa', last4: '4242', expiry_month: 3, expiry_year: 2030 },
    { id: 'c-l2', company_id: CO, location_id: L2, active: true, brand: 'mc', last4: '1111', expiry_month: 12, expiry_year: 2029 },
    { id: 'c-old', company_id: CO, location_id: L1, active: false, brand: 'amex', last4: '0005' },
  ];
  it('a venue with no card of its own uses the company card', () => {
    expect(venueCard(cards, CO, L1)).toEqual({ brand: 'visa', last4: '4242', expiry: '03/30', company_wide: true });
  });
  it('a venue with its own card uses it', () => {
    expect(venueCard(cards, CO, L2)).toMatchObject({ last4: '1111', company_wide: false });
  });
  it('no card from another company', () => {
    expect(venueCard(cards, CO2, L1)).toBe(null);
  });
  it('a change saves to the company for a one site company, else to the venue', () => {
    expect(changeScope(CO, L1, 1)).toEqual({ company_id: CO, location_id: null });
    expect(changeScope(CO, L1, 1, true)).toEqual({ company_id: CO, location_id: L1 });
    expect(changeScope(CO, L1, 3)).toEqual({ company_id: CO, location_id: L1 });
  });
});

describe('the whole answer', () => {
  it('names the site and company, and a free site needs no card', () => {
    const out = venueBilling('SV-1012', { id: L1, name: 'Headingly', company_id: CO, venue_code: 'SV-1012', billing_exempt: true },
      { id: CO, name: 'Coffee Boy' }, [], [], { base: BASE, currency: 'GBP', cardsOn: true });
    expect(out).toMatchObject({ venue_code: 'SV-1012', location_name: 'Headingly', company_name: 'Coffee Boy', free: true, cards_on: false, card: null, invoices: [] });
  });
});
