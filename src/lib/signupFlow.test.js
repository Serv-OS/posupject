import { describe, it, expect } from 'vitest';
import { hasNetworkKit, validateStart, callNote, cleanAddons, textList, siteTimezone, nextBill, regionToday, packAnswers, companyDetails, signupAllowed, siteMonthly, US_STATE_TZ } from '../../supabase/functions/_shared/signupFlow.js';

const good = (o = {}) => ({
  request_id: 'req_12345678', currency: 'GBP', accept_terms: true,
  owner: { first_name: 'Sam', last_name: 'Lee', email: 'Sam@Example.com ', phone: '07700 900123' },
  company: { type: 'Organisation', legal_name: 'Leeds Pizza Ltd', reg_number: '12345678', tax_number: 'GB123', address: '1 High St', city: 'Leeds', postcode: 'LS1 1AA' },
  sites: [{ key: 'a', name: 'Leeds', address: '1 High St', city: 'Leeds', postcode: 'LS1 1AA', plan_key: 'plan_start', setup_key: 'setup_self', devices: { pos: 1 }, hardware: {}, internet_confirmed: true }],
  ...o,
});

describe('validateStart', () => {
  it('accepts a good sign up and tidies it', () => {
    const r = validateStart(good());
    expect(r.ok).toBe(true);
    expect(r.value.owner.email).toBe('sam@example.com');
    expect(r.value.finance).toBe('now');
    expect(r.value.sites[0].company).toBe('main');
    expect(r.value.sites[0].menu).toBe('own');
  });
  it('needs the terms, a country, a request id and a real email', () => {
    expect(validateStart(good({ accept_terms: false })).error).toMatch(/terms/);
    expect(validateStart(good({ currency: 'EUR' })).error).toMatch(/country/);
    expect(validateStart(good({ request_id: 'x' })).error).toMatch(/reload/);
    expect(validateStart(good({ owner: { first_name: 'a', last_name: 'b', email: 'nope', phone: '0770090012' } })).error).toMatch(/email/);
  });
  it('a site that is its own company needs that company', () => {
    const s = good();
    s.sites.push({ key: 'b', name: 'York', address: '2 St', postcode: 'YO1 1AA', company: 'new', plan_key: 'plan_start', setup_key: 'setup_self', internet_confirmed: true });
    expect(validateStart(s).error).toMatch(/York company/);
    s.sites[1].co = { type: 'Organisation', legal_name: 'York Pizza Ltd', address: '2 St' };
    expect(validateStart(s).value.sites[1].co.legal_name).toBe('York Pizza Ltd');
  });
  it('US sites need a state and a 5 digit ZIP', () => {
    const us = good({ currency: 'USD', company: { legal_name: 'Provo Pizza LLC', address: '1 Main', state: 'UT' } });
    us.sites[0] = { ...us.sites[0], state: 'UT', postcode: 'LS1' };
    expect(validateStart(us).error).toMatch(/ZIP/);
    us.sites[0].postcode = '84601';
    expect(validateStart(us).ok).toBe(true);
    us.sites[0].state = 'ZZ';
    expect(validateStart(us).error).toMatch(/state/);
  });
  it('strips control characters', () => {
    const s = good();
    s.sites[0].name = 'Leeds\u0000\u0007 Arcade';
    expect(validateStart(s).value.sites[0].name).toBe('Leeds   Arcade');
  });
});

describe('small rules', () => {
  it('time zone: London in the UK, the state in the US', () => {
    expect(siteTimezone('GBP', '')).toBe('Europe/London');
    expect(siteTimezone('USD', 'ut')).toBe('America/Denver');
    expect(siteTimezone('USD', '')).toBeNull();
    expect(Object.keys(US_STATE_TZ)).toHaveLength(51);
  });
  it('next bill is the same day next month, the 28th at most', () => {
    expect(nextBill('2026-12-03')).toEqual({ next_run: '2027-01-03', day_of_month: 3 });
    expect(nextBill('2027-01-31')).toEqual({ next_run: '2027-02-28', day_of_month: 28 });
    expect(nextBill('2027-03-15')).toEqual({ next_run: '2027-04-15', day_of_month: 15 });
  });
  it('today in the region', () => {
    const t = new Date('2026-12-04T05:00:00Z');
    expect(regionToday('GBP', t)).toBe('2026-12-04');
    expect(regionToday('USD', t)).toBe('2026-12-03');
  });
  it('five sign ups an hour from one address', () => {
    expect(signupAllowed(4)).toBe(true);
    expect(signupAllowed(5)).toBe(false);
  });
  it('a site monthly fee is its monthly lines only', () => {
    const lines = [{ site_key: 'a', billing_type: 'monthly', qty: 1, unit_price: 99 }, { site_key: 'a', billing_type: 'one_off', qty: 2, unit_price: 459 }, { site_key: 'b', billing_type: 'monthly', qty: 1, unit_price: 199 }];
    expect(siteMonthly(lines, 'a')).toBe(99);
  });
  it('company details by key', () => {
    const v = validateStart(good()).value;
    expect(companyDetails(v, 'main').legal_name).toBe('Leeds Pizza Ltd');
    expect(companyDetails(v, 'site:zz')).toBeNull();
  });
});

describe('packAnswers', () => {
  const owner = { first_name: 'Sam', last_name: 'Lee' };
  it('UK: company number and VAT, trading name, never anything secure', () => {
    const co = { type: 'Organisation', legal_name: 'Leeds Pizza Ltd', reg_number: '123', tax_number: 'GB1', address: '1 High St', city: 'Leeds', postcode: 'LS1' };
    const a = packAnswers(co, { name: 'Leeds', address: '9 Other St', postcode: 'LS2' }, owner, 'GBP');
    expect(a._meta.region).toBe('UK');
    expect(a.company.company_number).toBe('123');
    expect(a.company.contact_name).toBe('Sam Lee');
    expect(a.vat).toEqual({ registered: 'Yes', number: 'GB1' });
    expect(a.trading).toEqual({ trading_name: 'Leeds', same_address: 'No', trading_address: '9 Other St, LS2' });
    expect(JSON.stringify(a)).not.toMatch(/sort_code|account_number|ssn|dob/);
  });
  it('US: EIN digits and state, no VAT', () => {
    const co = { type: 'Organisation', legal_name: 'Provo LLC', reg_number: '12-3456789', address: '1 Main', state: 'UT', postcode: '84601' };
    const a = packAnswers(co, { name: 'Provo', address: '1 Main', state: 'UT', postcode: '84601' }, owner, 'USD');
    expect(a._meta.region).toBe('US');
    expect(a.company.ein).toBe('123456789');
    expect(a.company.state).toBe('UT');
    expect(a.vat).toBeUndefined();
    expect(a.trading.same_address).toBeUndefined();
  });
  it('a sole trader has no company number', () => {
    const a = packAnswers({ type: 'Individual', legal_name: 'Sam Lee', reg_number: '1', address: 'x' }, { name: 'Cafe' }, owner, 'GBP');
    expect(a.company.company_number).toBeUndefined();
  });
});

describe('internet', () => {
  it('no network kit needs the internet confirmed', () => {
    const s = good();
    delete s.sites[0].internet_confirmed;
    expect(validateStart(s).error).toMatch(/working internet connection/);
    s.sites[0].hardware = { hw_router: 1 };
    expect(validateStart(s).ok).toBe(true);
  });
  it('network kit means we install the network on the pack', () => {
    expect(hasNetworkKit({ hw_wifi: 2 })).toBe(true);
    expect(hasNetworkKit({ hw_pos: 2 })).toBe(false);
    const co = { type: 'Organisation', legal_name: 'X Ltd', address: 'a' };
    expect(packAnswers(co, { name: 'S', hardware: {} }, { first_name: 'a', last_name: 'b' }, 'GBP').site_readiness).toEqual({ network_by_us: 'No' });
    expect(packAnswers(co, { name: 'S', hardware: { hw_4g_backup: 1 } }, { first_name: 'a', last_name: 'b' }, 'GBP').site_readiness).toEqual({ network_by_us: 'Yes' });
  });
});

describe('Not sure and add ons (4 Dec 2026)', () => {
  it('carries needs_call and the Not sure questions', () => {
    const r = validateStart(good({ needs_call: true, unsure: ['delivery apps', 'broadband', 7, ''] }));
    expect(r.value.needs_call).toBe(true);
    expect(r.value.unsure).toEqual(['delivery apps', 'broadband']);
    expect(validateStart(good()).value.needs_call).toBe(false);
    expect(validateStart(good({ unsure: ['loyalty'] })).value.needs_call).toBe(true);
  });
  it('keeps only the add ons we sell, and the delivery apps chosen', () => {
    const s = good();
    s.sites[0].addons = { delivery_apps: true, custom_app: 'yes', free_stuff: true };
    s.sites[0].delivery_apps = ['Uber Eats', { x: 1 }, 'Deliveroo'];
    const v = validateStart(s).value.sites[0];
    expect(v.addons).toEqual({ delivery_apps: true });
    expect(v.delivery_apps).toEqual(['Uber Eats', 'Deliveroo']);
    expect(cleanAddons(null)).toEqual({});
    expect(textList('x')).toEqual([]);
  });
  it('the call note staff see', () => {
    expect(callNote(false, [])).toBe('');
    expect(callNote(true, [])).toBe('NEEDS A CALL.');
    expect(callNote(false, ['broadband', 'loyalty'])).toBe('NEEDS A CALL. Not sure about: broadband, loyalty.');
  });
});
