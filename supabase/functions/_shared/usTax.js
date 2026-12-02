// US sales tax for ServOS's own quotes and invoices (Peter, 1 Dec 2026: "tax is
// added based on the state the customer is in", as automatic as possible).
//
// The rules, in plain terms:
//  - Tax follows the state the customer's site is in, never where we work from.
//  - We only charge a state's tax once we are registered there. Today that is
//    California only (we are based there). Every other state: no tax.
//  - In California, hardware is taxed; software (SaaS), card processing and
//    separately stated set up are not.
//  - California's exact rate for the site's address (city and district taxes)
//    comes from the state's own free lookup (CDTFA), via the us-tax-rate function.
// Adding a state = one line here once ServOS registers there.

export const US_TAX_STATES = {
  CA: { name: 'California', registered: true, taxable: { hardware: true, saas: false, payments: false, services: false } },
};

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

/** The sales tax % for one line of a USD document. tax = { state, rate_pct } from us-tax-rate. */
export function usLineTaxRate(tax, category) {
  const st = US_TAX_STATES[tax?.state];
  if (!st || !st.registered) return 0;
  return st.taxable[category] ? Number(tax.rate_pct) || 0 : 0;
}

/** One plain sentence for the screen. */
export function usTaxSentence(tax) {
  if (!tax) return '';
  if (!tax.state) return 'Sales tax: add a US ZIP code to the site so the tax can be worked out.';
  const st = US_TAX_STATES[tax.state];
  if (!st?.registered) return `Sales tax: none. We are not registered in ${tax.state}.`;
  if (tax.rate_pct == null) return `Sales tax: the ${st.name} rate could not be looked up. ${tax.error || ''}`.trim();
  return `Sales tax: ${tax.rate_pct}% (${tax.jurisdiction || st.name}) on hardware. Software and card processing are not taxed in ${st.name}.`;
}
