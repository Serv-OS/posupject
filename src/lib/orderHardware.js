// Order a quote's hardware: which lines go to which supplier, for the UK or
// US company. Pure, so it is tested; the Order hardware screen uses it.
import { costFor } from './catalogue';
import { defaultTaxRateFor } from './money';

const isUrl = (s) => /^https?:\/\//i.test(String(s || '').trim());

/** A USD quote is ordered by the US company, anything else by the UK one. */
export const regionOfQuote = (quote) => (quote?.currency === 'USD' ? 'US' : 'UK');

/** The product's code for this country. A saved link (Amazon) is the order
 *  link, not a code. Never borrows the other country's code: they differ. */
export function codeFor(p, region) {
  const raw = String((region === 'US' ? p?.sku_us : p?.sku) || '').trim();
  return isUrl(raw) ? { code: '', link: raw } : { code: raw, link: '' };
}

/** Hardware lines grouped by supplier. Only one off lines for products that
 *  track stock are ordered; the same product on two lines is one line. */
export function groupForOrder({ lines = [], products = [], suppliers = [], region = 'UK' }) {
  const ccy = region === 'US' ? 'USD' : 'GBP';
  const groups = new Map();
  const missing = [];
  for (const l of lines) {
    const p = products.find((x) => x.id === l.product_id);
    if (!p || !p.track_inventory) continue;
    if (l.billing_type && l.billing_type !== 'one_off') continue;
    const qty = Number(l.qty) || 0;
    if (qty <= 0) continue;
    const supId = region === 'US' ? p.supplier_id_us : p.supplier_id;
    const s = suppliers.find((x) => x.id === supId);
    if (!s) { missing.push({ name: p.name, qty }); continue; }
    if (!groups.has(s.id)) groups.set(s.id, { supplier: s, lines: [] });
    const g = groups.get(s.id);
    const same = g.lines.find((x) => x.product_id === p.id);
    if (same) { same.qty += qty; continue; }
    const { code, link } = codeFor(p, region);
    g.lines.push({
      product_id: p.id, product_name: p.name, category: p.inv_category || null, qty, code, link,
      unit_cost: costFor(p, ccy),
      tax_rate: ccy === 'GBP' ? (p.cost_tax_rate ?? 20) : defaultTaxRateFor(ccy),
    });
  }
  // Missing ones merged by name too.
  const merged = [];
  for (const m of missing) {
    const x = merged.find((y) => y.name === m.name);
    if (x) x.qty += m.qty; else merged.push({ ...m });
  }
  return { groups: [...groups.values()], missing: merged };
}

/** The quote's own delivery address: the install site, else the company. */
export function quoteAddress(location, company) {
  const fmt = (r) => [r?.address, r?.city, r?.postcode].map((x) => String(x || '').trim()).filter(Boolean).join('\n');
  const site = fmt(location);
  if (site) return [location?.name, site].filter(Boolean).join('\n');
  const co = fmt(company);
  return co ? [company?.name, co].filter(Boolean).join('\n') : '';
}

/** PO money for one group, tax per line from each line's rate. */
export function poTotals(lines) {
  const subtotal = lines.reduce((s, l) => s + (Number(l.unit_cost) || 0) * (Number(l.qty) || 0), 0);
  const tax = lines.reduce((s, l) => s + (Number(l.unit_cost) || 0) * (Number(l.qty) || 0) * (Number(l.tax_rate) || 0) / 100, 0);
  return { subtotal: +subtotal.toFixed(2), tax: +tax.toFixed(2), total: +(subtotal + tax).toFixed(2) };
}
