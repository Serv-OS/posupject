import { describe, it, expect } from 'vitest';
import { priceOrder, deviceCount, companyKeyOf, catalogueFor, PLAN_DEVICES } from '../../supabase/functions/_shared/signupOrder.js';

const P = [
  { id: 'p1', signup_key: 'plan_start', name: 'Start', category: 'saas', billing_type: 'monthly', default_price: 99, default_price_usd: 149 },
  { id: 'p2', signup_key: 'plan_grow', name: 'Grow', category: 'saas', billing_type: 'monthly', default_price: 199, default_price_usd: 299 },
  { id: 'p3', signup_key: 'plan_scale', name: 'Scale', category: 'saas', billing_type: 'monthly', default_price: 299, default_price_usd: 399 },
  { id: 's1', signup_key: 'setup_self', name: 'Self service', category: 'services', billing_type: 'one_off', default_price: 0, default_price_usd: 0 },
  { id: 's3', signup_key: 'setup_full', name: 'Full service', category: 'services', billing_type: 'one_off', default_price: 2500, default_price_usd: 3500 },
  { id: 'h1', signup_key: 'hw_pos', name: 'ServOS POS', category: 'hardware', billing_type: 'one_off', default_price: 459, default_price_usd: 782 },
  { id: 'h2', signup_key: 'hw_kds', name: 'KDS', category: 'hardware', billing_type: 'one_off', default_price: 466, default_price_usd: null },
  { id: 'h3', signup_key: 'hw_old', name: 'Old', category: 'hardware', billing_type: 'one_off', default_price: 1, active: false },
];
const UK = () => 20;
const site = (o = {}) => ({ key: 'a', name: 'Leeds', company: 'main', plan_key: 'plan_start', setup_key: 'setup_self', devices: { pos: 2 }, hardware: { hw_pos: 2 }, ...o });

describe('devices', () => {
  it('counts menu boards and each ordering channel as a device', () => {
    expect(deviceCount({ pos: 1, handheld: 1, kiosk: 1, kds: 1, menu_boards: 2, channels: { online: true, qr: true, catering: false } })).toBe(8);
    expect(deviceCount({})).toBe(0);
    expect(deviceCount({ pos: -3, kds: 'x' })).toBe(0);
  });
  it('refuses more devices than the plan allows', () => {
    const r = priceOrder('GBP', P, { sites: [site({ devices: { pos: 2, channels: { online: true, qr: true } } })] }, UK);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/more than the plan allows/);
    expect(PLAN_DEVICES.plan_start).toBe(3);
  });
});

describe('pricing one site in the UK', () => {
  it('charges the first month, set up and hardware today, with VAT', () => {
    const r = priceOrder('GBP', P, { sites: [site({ setup_key: 'setup_full' })] }, UK);
    expect(r.ok).toBe(true);
    const co = r.companies[0];
    expect(co.key).toBe('main');
    expect(co.first.subtotal).toBe(99 + 2500 + 918);
    expect(co.first.tax).toBe(703.4);
    expect(co.first.total).toBe(4220.4);
    expect(co.monthly).toBe(99);
    expect(co.lines.find((l) => l.signup_key === 'plan_start').first_month).toBe(true);
  });
  it('leaves hardware off today when it is paid over time', () => {
    const r = priceOrder('GBP', P, { finance: 'spread', sites: [site()] }, UK);
    expect(r.companies[0].first.subtotal).toBe(99);
    expect(r.companies[0].financed).toBe(918);
  });
  it('never takes a price from the website', () => {
    const r = priceOrder('GBP', P, { sites: [site({ hardware: { hw_pos: 1 }, price: 1, unit_price: 1 })] }, UK);
    expect(r.companies[0].lines.find((l) => l.signup_key === 'hw_pos').unit_price).toBe(459);
  });
});

describe('US', () => {
  it('uses dollar prices, the tax rule per category, and holds unpriced items to confirm', () => {
    const tax = (cat) => (cat === 'hardware' ? 7.25 : 0);
    const r = priceOrder('USD', P, { sites: [site({ devices: { pos: 1, kds: 1 }, hardware: { hw_pos: 1, hw_kds: 1 } })] }, tax);
    const co = r.companies[0];
    expect(co.first.subtotal).toBe(149 + 782);
    expect(co.first.tax).toBe(56.7);
    expect(co.toConfirm).toEqual([{ site_key: 'a', signup_key: 'hw_kds', name: 'KDS', qty: 1 }]);
  });
});

describe('several sites and companies', () => {
  it('bills each company on its own, main first', () => {
    const r = priceOrder('GBP', P, { sites: [
      site({ key: 'york', name: 'York', company: 'new', plan_key: 'plan_grow' }),
      site({ key: 'leeds', name: 'Leeds' }),
      site({ key: 'hull', name: 'Hull', company: 'site:york' }),
    ] }, UK);
    expect(r.ok).toBe(true);
    expect(r.companies.map((c) => c.key)).toEqual(['main', 'site:york']);
    expect(r.companies[1].siteKeys).toEqual(['york', 'hull']);
    expect(r.companies[1].monthly).toBe(199 + 99);
    expect(r.companies[1].lines[0].name).toBe('Grow (York)');
  });
  it('refuses a company that is not in the sign up', () => {
    expect(companyKeyOf({ key: 'b', company: 'site:zzz' }, {})).toBeNull();
    expect(priceOrder('GBP', P, { sites: [site({ company: 'site:zzz' })] }, UK).ok).toBe(false);
  });
  it('refuses a repeated site key, unknown keys and switched off products', () => {
    expect(priceOrder('GBP', P, { sites: [site(), site()] }, UK).ok).toBe(false);
    expect(priceOrder('GBP', P, { sites: [site({ hardware: { hw_nope: 1 } })] }, UK).ok).toBe(false);
    expect(priceOrder('GBP', P, { sites: [site({ hardware: { hw_old: 1 } })] }, UK).ok).toBe(false);
    expect(priceOrder('GBP', P, { sites: [site({ hardware: { plan_scale: 1 } })] }, UK).ok).toBe(false);
    expect(priceOrder('GBP', P, { sites: [] }, UK).ok).toBe(false);
  });
});

describe('catalogue', () => {
  it('shows keyed, active products with the price for the country', () => {
    const c = catalogueFor('USD', P);
    expect(c.find((x) => x.key === 'hw_kds').price).toBeNull();
    expect(c.find((x) => x.key === 'plan_grow')).toMatchObject({ price: 299, devices: 5 });
    expect(c.find((x) => x.key === 'hw_old')).toBeUndefined();
  });
});

describe('displays count (4 Dec 2026)', () => {
  it('each customer facing display and each order ready display is a device', () => {
    expect(deviceCount({ pos: 2, cfd: 1 })).toBe(3);
    expect(deviceCount({ pos: 1, order_screens: 2, menu_boards: 1 })).toBe(4);
  });
  it('never counts more customer displays than POS', () => {
    expect(deviceCount({ pos: 1, cfd: 5 })).toBe(2);
    expect(deviceCount({ cfd: 3 })).toBe(0);
  });
  it('displays push a site past its plan', () => {
    const r = priceOrder('GBP', P, { sites: [site({ devices: { pos: 2, cfd: 1, order_screens: 1 } })] }, UK);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/4 devices is more than the plan allows \(3\)/);
  });
});

describe('add ons (4 Dec 2026)', () => {
  it('without CRM products, uses the agreed price: delivery apps £51, customer app £39', () => {
    const r = priceOrder('GBP', P, { sites: [site({ addons: { delivery_apps: true, custom_app: true } })] }, UK);
    expect(r.ok).toBe(true);
    const co = r.companies[0];
    const d = co.lines.find((l) => l.signup_key === 'delivery_apps');
    const a = co.lines.find((l) => l.signup_key === 'custom_app');
    expect(d).toMatchObject({ unit_price: 51, billing_type: 'monthly', product_id: null, fallback_price: true, first_month: true, category: 'saas' });
    expect(a.unit_price).toBe(39);
    expect(co.monthly).toBe(99 + 51 + 39);
    expect(co.first.subtotal).toBe(99 + 51 + 39 + 918);
  });
  it('US agreed prices: $90 and $59', () => {
    const r = priceOrder('USD', P, { sites: [site({ hardware: {}, addons: { delivery_apps: true, custom_app: true } })] }, () => 0);
    expect(r.companies[0].monthly).toBe(149 + 90 + 59);
  });
  it('the CRM product price wins once Peter adds it', () => {
    const withProducts = [...P,
      { id: 'a1', signup_key: 'delivery_apps', name: 'Delivery apps', category: 'saas', billing_type: 'monthly', default_price: 55, default_price_usd: 95 },
    ];
    const r = priceOrder('GBP', withProducts, { sites: [site({ addons: { delivery_apps: true } })] }, UK);
    const d = r.companies[0].lines.find((l) => l.signup_key === 'delivery_apps');
    expect(d).toMatchObject({ unit_price: 55, product_id: 'a1', fallback_price: false });
  });
  it('delivery apps per site, the customer app once for the whole sign up', () => {
    const r = priceOrder('GBP', P, { sites: [
      site({ addons: { delivery_apps: true, custom_app: true } }),
      site({ key: 'b', name: 'York', addons: { delivery_apps: true, custom_app: true } }),
    ] }, UK);
    const lines = r.companies[0].lines;
    expect(lines.filter((l) => l.signup_key === 'delivery_apps').length).toBe(2);
    expect(lines.filter((l) => l.signup_key === 'custom_app').length).toBe(1);
    expect(lines.find((l) => l.signup_key === 'delivery_apps' && l.site_key === 'b').name).toBe('Delivery apps link (York)');
  });
  it('only a ticked add on is charged', () => {
    const r = priceOrder('GBP', P, { sites: [site({ addons: { delivery_apps: 'yes', custom_app: false } })] }, UK);
    expect(r.companies[0].lines.some((l) => l.addon)).toBe(false);
  });
});
