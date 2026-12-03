// US sales tax for ServOS's own quotes and invoices (Peter, 1 Dec 2026: "tax is
// added based on the state the customer is in", as automatic as possible;
// 2 Dec 2026: built from public information, no paid tax software).
//
// The rules, in plain terms:
//  - Tax follows the state the customer's site is in, never where we work from.
//  - We only charge a state's tax once we are registered there. Today that is
//    California only (we are based there). Every other state: no tax.
//  - What is taxed changes over time, so each state keeps DATED rules. The rule
//    used is the one in force on the document's date (invoice issue date).
//  - California's exact rate for the site's address (city and district taxes)
//    comes from the state's own free lookup (CDTFA), via _shared/usTaxRate.ts.
// Adding a state = one entry here once ServOS registers there.

export const TAX_CATEGORIES = ['hardware', 'saas', 'services', 'payments'];

export const US_TAX_RULES = {
  CA: {
    name: 'California',
    registered: true,
    rules: [
      // SB 122: software as a service and other digital products become taxable.
      { from: '2027-01-01', taxable: { hardware: true, saas: true, payments: false, services: false },
        source: 'California SB 122 (2025), CDTFA Special Notice L-1036' },
      { from: '1900-01-01', taxable: { hardware: true, saas: false, payments: false, services: false },
        source: 'CDTFA Publication 109; Regulation 1502' },
    ],
  },
};

const todayIso = () => new Date().toISOString().slice(0, 10);

// Since 0.67.0 the live table is in the database (us_tax_states + us_tax_rules,
// edited on Settings > US sales tax). lookupUsTax attaches the site's state as
// `tax.table`; everything below uses that when it is there, else the built in
// rules above (so nothing breaks before the table exists).
function entryFor(state, tax) {
  if (tax?.table && tax.table.state === state) return tax.table;
  return US_TAX_RULES[state] || null;
}
/** The rule in force on a date from a list of dated rules (newest first). */
export function pickRule(rules, date) {
  const d = String(date || todayIso()).slice(0, 10);
  return (rules || []).find((r) => r.from <= d) || null;
}
/** The next dated rule after a date, or null. */
export function pickNext(rules, date) {
  const d = String(date || todayIso()).slice(0, 10);
  return [...(rules || [])].reverse().find((r) => r.from > d) || null;
}

/** The rule in force in a state on a date ('YYYY-MM-DD'), or null. */
export function ruleOn(state, date, tax) {
  return pickRule(entryFor(state, tax)?.rules, date);
}

/** The next dated change after a date, or null (for "changes on ..." notes). */
export function nextChange(state, date, tax) {
  return pickNext(entryFor(state, tax)?.rules, date);
}

/** Database rows -> one state entry { state, name, registered, rules } (rules newest first). */
export function entryFromRows(stateRow, ruleRows) {
  if (!stateRow) return null;
  const rules = (ruleRows || []).filter((r) => r.state === stateRow.state).map((r) => ({
    from: String(r.from_date).slice(0, 10),
    taxable: { hardware: !!r.hardware, saas: !!r.saas, services: !!r.services, payments: !!r.payments },
    share: r.saas_share != null ? { saas: Number(r.saas_share) } : undefined,
    rate: r.saas_rate_pct != null ? { saas: Number(r.saas_rate_pct) } : undefined,
    source: r.source || '', note: r.note || '', checked: r.checked_on || null,
  })).sort((a, b) => (a.from < b.from ? 1 : -1));
  return { state: stateRow.state, name: stateRow.name, registered: !!stateRow.registered, rules };
}

/** Back compatible view: each state with the rule in force today. */
export const US_TAX_STATES = Object.fromEntries(Object.entries(US_TAX_RULES)
  .map(([k, v]) => [k, { name: v.name, registered: v.registered, taxable: ruleOn(k)?.taxable || {} }]));

// First three ZIP digits -> state (USPS ranges).
const ZIP3 = [
  [5, 5, 'NY'], [6, 9, 'PR'], [10, 27, 'MA'], [28, 29, 'RI'], [30, 38, 'NH'], [39, 49, 'ME'], [50, 59, 'VT'],
  [60, 69, 'CT'], [70, 89, 'NJ'], [100, 149, 'NY'], [150, 196, 'PA'], [197, 199, 'DE'], [200, 205, 'DC'],
  [206, 219, 'MD'], [220, 246, 'VA'], [247, 268, 'WV'], [270, 289, 'NC'], [290, 299, 'SC'], [300, 319, 'GA'],
  [320, 349, 'FL'], [350, 369, 'AL'], [370, 385, 'TN'], [386, 397, 'MS'], [398, 399, 'GA'], [400, 427, 'KY'],
  [430, 459, 'OH'], [460, 479, 'IN'], [480, 499, 'MI'], [500, 528, 'IA'], [530, 549, 'WI'], [550, 567, 'MN'],
  [570, 577, 'SD'], [580, 588, 'ND'], [590, 599, 'MT'], [600, 629, 'IL'], [630, 658, 'MO'], [660, 679, 'KS'],
  [680, 693, 'NE'], [700, 714, 'LA'], [716, 729, 'AR'], [730, 749, 'OK'], [750, 799, 'TX'], [800, 816, 'CO'],
  [820, 831, 'WY'], [832, 838, 'ID'], [840, 847, 'UT'], [850, 865, 'AZ'], [870, 884, 'NM'], [885, 885, 'TX'],
  [889, 898, 'NV'], [900, 961, 'CA'], [967, 968, 'HI'], [970, 979, 'OR'], [980, 994, 'WA'], [995, 999, 'AK'],
];

/** "94066" or "94066-1234" -> "CA"; null when it is not a US ZIP. */
export function stateFromZip(zip) {
  const m = /^\s*(\d{5})(?:-\d{4})?\s*$/.exec(String(zip ?? ''));
  if (!m) return null;
  const z3 = Number(m[1].slice(0, 3));
  const hit = ZIP3.find(([a, b]) => z3 >= a && z3 <= b);
  return hit ? hit[2] : null;
}

/** A line's category for tax: saas, payments, services or hardware (the default). */
export function taxCategory(line, products = []) {
  const p = line?.product_id ? products.find((x) => x.id === line.product_id) : null;
  const c = String(line?.category || p?.category || '').toLowerCase();
  if (c === 'saas' || c === 'payments' || c === 'services') return c;
  if (!c && /software\s+licen[cs]e|subscription/i.test(String(line?.name || ''))) return 'saas';
  if (!c && /install|set ?up|training|onboarding|labou?r/i.test(String(line?.name || ''))) return 'services';
  return 'hardware';
}

/** The sales tax % for one line of a USD document on a date. tax = { state, rate_pct } from us-tax-rate. */
export function usLineTaxRate(tax, category, date) {
  const st = entryFor(tax?.state, tax);
  if (!st || !st.registered) return 0;
  const rule = pickRule(st.rules, date);
  if (!rule?.taxable[category]) return 0;
  // Some states tax software differently: a part of the price (Texas 80%) or its own rate (Connecticut 1%).
  const base = rule.rate?.[category] != null ? Number(rule.rate[category]) : Number(tax.rate_pct) || 0;
  const share = rule.share?.[category] != null ? Number(rule.share[category]) : 1;
  return Math.round(base * share * 1000) / 1000;
}

const LABEL = { hardware: 'hardware', saas: 'software', services: 'set up', payments: 'card processing' };
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** One plain sentence for the screen, for a document dated `date`. */
export function usTaxSentence(tax, date) {
  if (!tax) return '';
  if (!tax.state) return 'Sales tax: add a US ZIP code to the site so the tax can be worked out.';
  const st = entryFor(tax.state, tax);
  if (!st?.registered) return `Sales tax: none. We are not registered in ${st?.name || tax.state}.`;
  if (tax.rate_pct == null) return `Sales tax: the ${st.name} rate could not be looked up. ${tax.error || ''}`.trim();
  const rule = pickRule(st.rules, date);
  const yes = TAX_CATEGORIES.filter((c) => rule?.taxable[c]).map((c) => LABEL[c]);
  const no = TAX_CATEGORIES.filter((c) => !rule?.taxable[c]).map((c) => LABEL[c]);
  let out = `Sales tax: ${tax.rate_pct}% (${tax.jurisdiction || st.name}) on ${list(yes) || 'nothing'}.`;
  if (no.length) out += ` ${list(no).replace(/^./, (c) => c.toUpperCase())} ${no.length > 1 ? 'are' : 'is'} not taxed in ${st.name}.`;
  const next = pickNext(st.rules, date);
  if (next) {
    const added = TAX_CATEGORIES.filter((c) => next.taxable[c] && !rule?.taxable[c]).map((c) => LABEL[c]);
    if (added.length) out += ` From ${new Date(next.from + 'T00:00:00').toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })}, ${list(added)} ${added.length > 1 ? 'are' : 'is'} taxed too.`;
  }
  return out;
}
