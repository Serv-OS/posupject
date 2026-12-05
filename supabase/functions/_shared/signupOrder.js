// Website sign up (stage 3, 3 Dec 2026): price an order from the CRM products by their signup_key.
//
// The website sends WHAT the customer chose (keys and counts), never prices: the CRM prices it
// here from its own product list, so a changed price on the website can never under charge.
//
// Peter's rules (3 Dec 2026):
//   - Plans are fixed tiers by device count; no extra devices. More devices = the next plan.
//   - A device is a POS, handheld, kiosk, kitchen screen or menu board, and each customer
//     ordering channel (online ordering, QR code ordering, catering) counts as one too.
//     4 Dec 2026: each customer facing display and each order ready display count too.
//   - Add ons (4 Dec 2026), monthly on top of the plan: delivery apps (per site, UrbanPiper) and
//     the customer's own branded app (once for the business). Priced from the products with
//     signup_key delivery_apps / custom_app; until those exist, at the agreed ADDON_FALLBACK price.
//   - Set up: Self service and Guided free, Full service charged once.
//   - Hardware is paid now, or over time (an extra % on card payments until paid off), in which
//     case it is on the order but not charged today.
//   - Each site has its own plan. Each COMPANY is billed separately (its own invoice and card).
//
// PURE: vitest loads it and the edge functions import it under Deno.

export const PLAN_KEYS = ['plan_start', 'plan_grow', 'plan_scale'];
export const SETUP_KEYS = ['setup_self', 'setup_guided', 'setup_full'];
/** Devices each plan allows. Peter, 3 Dec 2026: Start 3, Grow 5, Scale 20. */
export const PLAN_DEVICES = { plan_start: 3, plan_grow: 5, plan_scale: 20 };
/** The ServOS plan id each key maps to (payments-admin SAAS_CATALOGS). */
export const SERVOS_PLAN = { plan_start: 'starter', plan_grow: 'growth', plan_scale: 'scale' };
export const MAX_SITES = 20;
/** Monthly add ons, by signup_key. */
export const ADDON_KEYS = ['delivery_apps', 'custom_app'];
/** Peter, 4 Dec 2026: the price until the CRM product exists. The product's price wins once it does. */
export const ADDON_FALLBACK = {
  delivery_apps: { GBP: 51, USD: 90, name: 'Delivery apps link', description: 'Orders from the delivery apps straight to the POS, per site.' },
  custom_app: { GBP: 39, USD: 59, name: 'Your own customer app', description: 'A branded customer app on iPhone and Android.' },
};
export const MAX_QTY = 50;

const priceCol = (cur) => (cur === 'USD' ? 'default_price_usd' : 'default_price');
const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
/** Pennies, then back: money never carries a float tail. */
export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** What a site's devices add up to, from the counts the website sends. */
export function deviceCount(d = {}) {
  const n = (k) => Math.max(0, Math.floor(Number(d[k]) || 0));
  const channels = ['online', 'qr', 'catering'].filter((k) => d.channels && d.channels[k]).length;
  // Customer facing displays sit on a POS, so never more of them than POS.
  const cfd = Math.min(n('cfd'), n('pos'));
  return n('pos') + cfd + n('handheld') + n('kiosk') + n('kds') + n('menu_boards') + n('order_screens') + channels;
}

/** Which company a site is billed to: 'main', or 'site:<key>' for a site that is its own company, or the company of an earlier site. */
export function companyKeyOf(site, sitesByKey) {
  const c = String(site.company || 'main');
  if (c === 'main') return 'main';
  if (c === 'new') return `site:${site.key}`;
  const m = /^site:(.+)$/.exec(c);
  if (m && sitesByKey[m[1]] && sitesByKey[m[1]].company === 'new') return `site:${m[1]}`;
  return null;
}

/**
 * Price the whole order.
 *   currency  'GBP' | 'USD'
 *   products  CRM products rows (id, name, description, category, billing_type, signup_key, default_price, default_price_usd, active)
 *   order     { finance: 'now' | 'spread', sites: [{ key, company, plan_key, setup_key, devices: {...}, hardware: { hw_pos: 2, ... } }] }
 *   taxFor    (category, companyKey) => percent. UK: 20 for everything. US: from the customer's state.
 * Returns { ok: true, companies: [...] } or { ok: false, error }.
 */
export function priceOrder(currency, products, order, taxFor) {
  const cur = currency === 'USD' ? 'USD' : 'GBP';
  const byKey = new Map((products || []).filter((p) => p && p.signup_key && p.active !== false).map((p) => [p.signup_key, p]));
  const sites = Array.isArray(order?.sites) ? order.sites : [];
  if (!sites.length) return { ok: false, error: 'Add at least one site.' };
  if (sites.length > MAX_SITES) return { ok: false, error: `At most ${MAX_SITES} sites can sign up online. Contact us for more.` };
  const finance = order?.finance === 'spread' ? 'spread' : 'now';

  const sitesByKey = {};
  for (const s of sites) {
    if (!s || !/^[A-Za-z0-9_-]{1,40}$/.test(String(s.key || ''))) return { ok: false, error: 'Every site needs a key.' };
    if (sitesByKey[s.key]) return { ok: false, error: `Site key ${s.key} is used twice.` };
    sitesByKey[s.key] = s;
  }

  const companies = new Map();
  let appCharged = false;
  for (const s of sites) {
    const label = s.name || s.key;
    const ck = companyKeyOf(s, sitesByKey);
    if (!ck) return { ok: false, error: `${label}: the company it belongs to is not in this sign up.` };

    if (!PLAN_KEYS.includes(s.plan_key)) return { ok: false, error: `${label}: choose a plan.` };
    const devices = deviceCount(s.devices);
    if (devices < 1) return { ok: false, error: `${label}: add at least one device.` };
    if (devices > PLAN_DEVICES[s.plan_key]) {
      return { ok: false, error: `${label}: ${devices} devices is more than the plan allows (${PLAN_DEVICES[s.plan_key]}). Choose a bigger plan.` };
    }
    if (!SETUP_KEYS.includes(s.setup_key)) return { ok: false, error: `${label}: choose how you want to get set up.` };

    if (!companies.has(ck)) companies.set(ck, { key: ck, siteKeys: [], lines: [], toConfirm: [] });
    const co = companies.get(ck);
    co.siteKeys.push(s.key);

    const line = (key, qty, extra = {}) => {
      const p = byKey.get(key);
      if (!p) return { error: `${label}: "${key}" is not in our product list.` };
      const price = num(p[priceCol(cur)]);
      const q = Math.max(0, Math.min(MAX_QTY, Math.floor(Number(qty) || 0)));
      if (!q) return {};
      const category = String(p.category || 'hardware');
      if (price === null) {
        // Not priced in this country yet: on the order, never charged until we confirm a price.
        co.toConfirm.push({ site_key: s.key, signup_key: key, name: p.name, qty: q });
        return {};
      }
      co.lines.push({
        site_key: s.key, signup_key: key, product_id: p.id, base_name: p.name,
        name: sites.length > 1 ? `${p.name} (${label})` : p.name,
        description: p.description || null, category, billing_type: p.billing_type || 'one_off',
        qty: q, unit_price: round2(price), tax_rate: Number(taxFor(category, ck)) || 0, ...extra,
      });
      return {};
    };

    // Add ons: monthly, the first month today with the plan. The customer app is charged once per sign up.
    for (const key of ADDON_KEYS) {
      if (!(s.addons && s.addons[key] === true)) continue;
      if (key === 'custom_app') { if (appCharged) continue; appCharged = true; }
      const p = byKey.get(key);
      const fb = ADDON_FALLBACK[key];
      const price = p ? num(p[priceCol(cur)]) : null;
      const unit = price === null ? fb[cur] : price;
      co.lines.push({
        site_key: s.key, signup_key: key, product_id: p ? p.id : null, base_name: p ? p.name : fb.name,
        name: sites.length > 1 && key === 'delivery_apps' ? `${p ? p.name : fb.name} (${label})` : (p ? p.name : fb.name),
        description: (p && p.description) || fb.description, category: (p && p.category) || 'saas', billing_type: 'monthly',
        qty: 1, unit_price: round2(unit), tax_rate: Number(taxFor((p && p.category) || 'saas', ck)) || 0,
        first_month: true, addon: true, fallback_price: price === null,
      });
    }

    for (const [key, qty, extra] of [
      [s.plan_key, 1, { first_month: true }],
      [s.setup_key, 1, {}],
      ...Object.entries(s.hardware || {}).map(([k, q]) => [k, q, { financed: finance === 'spread' }]),
    ]) {
      if (key !== s.plan_key && key !== s.setup_key && !/^hw_[a-z0-9_]+$/.test(key)) return { ok: false, error: `${label}: "${key}" is not hardware.` };
      const r = line(key, qty, extra);
      if (r.error) return { ok: false, error: r.error };
    }
  }

  const out = [];
  for (const co of companies.values()) {
    // Today: each site's first month, set up, and hardware unless it is paid over time.
    const today = co.lines.filter((l) => !l.financed);
    const subtotal = round2(today.reduce((a, l) => a + l.qty * l.unit_price, 0));
    const tax = round2(today.reduce((a, l) => a + round2(l.qty * l.unit_price * l.tax_rate / 100), 0));
    const monthly = co.lines.filter((l) => l.billing_type === 'monthly');
    out.push({
      ...co,
      first: { subtotal, tax, total: round2(subtotal + tax) },
      monthly: round2(monthly.reduce((a, l) => a + l.qty * l.unit_price, 0)),
      financed: round2(co.lines.filter((l) => l.financed).reduce((a, l) => a + l.qty * l.unit_price, 0)),
    });
  }
  // The main company first: it pays first and owns the account.
  out.sort((a, b) => (a.key === 'main' ? -1 : b.key === 'main' ? 1 : 0));
  return { ok: true, currency: cur, finance, companies: out };
}

/** The catalogue the website shows: keyed products and their price in this currency (null = price to confirm). */
export function catalogueFor(currency, products) {
  const cur = currency === 'USD' ? 'USD' : 'GBP';
  return (products || []).filter((p) => p && p.signup_key && p.active !== false).map((p) => ({
    key: p.signup_key, name: p.name, description: p.description || '', category: p.category,
    billing_type: p.billing_type, price: num(p[priceCol(cur)]), image_url: p.image_url || null,
    devices: PLAN_DEVICES[p.signup_key] ?? null,
  }));
}
