/* What card processing COSTS us, per region.
 *
 * A card costs us three things, not two:
 *
 *     buy %   = interchange %     + scheme %     + markup %
 *     buy fee = interchange fixed + scheme fixed + markup fixed
 *
 * INTERCHANGE goes to the card issuer. SCHEME FEES (assessments, authorisation
 * and clearing fees) go to Visa and Mastercard. MARKUP is our acquirer's own
 * cut, currently 0.10% + 5p.
 *
 * The scheme layer is separate because it is a pass-through we do not control
 * and because it is easy to forget: quoting "interchange plus 0.10% and 5p"
 * sounds complete, and it is not. On US credit the scheme layer is about
 * 0.14% + 2c, which is roughly 6% of the margin on a $45 ticket. In the UK it
 * is far smaller, nearer 0.03% + 0.8p card present, because Visa and
 * Mastercard price Europe differently.
 *
 * Whether scheme fees sit inside a given acquirer's markup or on top of it is
 * a CONTRACT question, not a research one. Under IC++ they are passed through
 * at cost and belong here; under IC+ the markup absorbs them and these fields
 * should be left empty. Set them to nothing and the maths is exactly what it
 * was before this layer existed.
 *
 * All three are stored apart because they change for different reasons:
 * interchange moves when a scheme or a regulator changes it, per card type and
 * country; scheme fees move on the networks' own schedules; the markup moves
 * only when we renegotiate. Keeping them separate also means the quote screen
 * can show a rep exactly where a cost came from.
 *
 * Fixed amounts are in the region's MINOR unit: pence in the UK, cents in the
 * US. The rest of the app already works in pence for per-transaction fees.
 *
 * Degrading: with no template for a region every caller gets nulls rather than
 * a guess. A missing cost must read as missing, never as free, or we would
 * quote margin we are not making.
 */

// No Supabase import on purpose: the caller passes its client in, which keeps
// this module pure and testable outside a browser.
export const DEFAULT_TZ_REGION = 'UK';

/** 'GB' → 'UK'. Anything we do not trade in falls back to UK. */
export const regionForCountry = (country) => (String(country || '').toUpperCase() === 'US' ? 'US' : 'UK');

/* What our acquirer adds on top of interchange, if the template does not say.
 *
 * The fixed part is 5 CENTS, and that is about 3 PENCE, so the two regions do
 * NOT carry the same number. Substituting the unit rather than converting the
 * money put 5p on every UK card, which is two thirds too much on a transaction
 * whose entire fixed cost is this fee, because UK interchange has no
 * per-transaction element at all. */
export const DEFAULT_MARKUP = { rate_pct: 0.10, txn_minor: 5 };
// 19 Dec 2026: the signed FranPOS agreement (8 Dec 2026, Schedule 1) sets the UK
// fixed part at 2p, not 3p. USD stays 5c.
export const MARKUP_BY_REGION = { UK: { rate_pct: 0.10, txn_minor: 2 }, US: { rate_pct: 0.10, txn_minor: 5 } };
export const defaultMarkupFor = (regionCode) => MARKUP_BY_REGION[regionCode] || DEFAULT_MARKUP;

/* REAL COSTS (19 Dec 2026). Peter: "we need to be able to factor in real data and
 * all these fees to be able to actually do real quotes on what we can do".
 *
 * Under the signed FranPOS agreement a card payment costs us four things:
 *   interchange, Visa and Mastercard scheme fees, and Adyen's own per payment fee,
 *   all passed through at cost (clause 1, 4.4), plus FranPOS's margin of
 *   0.10% + 2p (UK) or 0.10% + 5c (US) on top (Schedule 1).
 * The typed template had no scheme fees and no Adyen fee, so every quote showed
 * margin we do not make (UK debit: typed 0.30% + 3p, real about 0.44% + 2.9p).
 *
 * ServOS's POS server works out each card type's real cost from the last 90 days
 * of Adyen's settlement reports (payments-admin crm_card_costs, reached through
 * the card-figures edge function). A card type with enough real payments uses
 * them; one without keeps its typed interchange and gets the scheme fee and
 * Adyen fee below, so it is never priced as if those did not exist. */
export const DEFAULT_SCHEME_BY_REGION = {
  // From 67,000 UK payments, Oct to Dec 2026: about 0.03% + 0.9p.
  UK: { rate_pct: 0.03, txn_minor: 1 },
  // US research (8 Sep 2026): about 0.14% + 2c on Visa and Mastercard.
  US: { rate_pct: 0.14, txn_minor: 2 },
};
// Adyen's own fee per payment, for a region with no real reports yet (the US
// until Mozz trades). UK reports show about 0.06%; 0.10% is used so a US quote
// never counts on a fee we have not seen.
export const DEFAULT_ADYEN_FEE = { rate_pct: 0.10, txn_minor: 0 };

const ccyForRegion = (region) => (region === 'US' ? 'USD' : 'GBP');

/**
 * Fold the real costs into a region's template. Pure: real is the card-figures
 * { costs: true } answer ({ buy, regions, from, to }) or null. With no real
 * answer the template comes back exactly as it was.
 */
export function mergeRealCosts(template, real, region = 'UK') {
  if (!real || !real.buy) return template;
  const base = template || { rows: {}, markup: defaultMarkupFor(region), source: 'none', effectiveFrom: null, id: null };
  const ccy = ccyForRegion(region);
  const markup = {
    rate_pct: Number(real.buy.percent ?? base.markup?.rate_pct ?? 0.10),
    txn_minor: Number(real.buy.fixedByCurrency?.[ccy] ?? base.markup?.txn_minor ?? defaultMarkupFor(region).txn_minor),
  };
  const realRows = real.regions?.[region]?.rows || {};
  const anyReal = Object.values(realRows).find((r) => r && r.real);
  const adyenDefault = anyReal ? { rate_pct: anyReal.adyen_rate_pct, txn_minor: anyReal.adyen_txn_minor } : DEFAULT_ADYEN_FEE;
  const scheme = DEFAULT_SCHEME_BY_REGION[region] || DEFAULT_SCHEME_BY_REGION.UK;
  const rows = {};
  for (const key of new Set([...Object.keys(base.rows || {}), ...Object.keys(realRows)])) {
    const typed = (base.rows || {})[key] || {};
    const rr = realRows[key];
    if (typed.not_offered) { rows[key] = typed; continue; }
    if (rr && rr.real) {
      rows[key] = { ...typed,
        ic_rate_pct: rr.ic_rate_pct, ic_txn_minor: rr.ic_txn_minor,
        scheme_rate_pct: rr.scheme_rate_pct, scheme_txn_minor: rr.scheme_txn_minor,
        adyen_rate_pct: rr.adyen_rate_pct, adyen_txn_minor: rr.adyen_txn_minor,
        source: 'real', payments: rr.payments, avg_ticket_minor: rr.avg_ticket_minor };
      continue;
    }
    if (typed.ic_rate_pct == null || typed.ic_rate_pct === '') { rows[key] = typed; continue; }
    const amex = key.endsWith('amex');
    rows[key] = { ...typed,
      // Amex is not on the Visa and Mastercard scheme schedule.
      scheme_rate_pct: typed.scheme_rate_pct ?? (amex ? 0 : scheme.rate_pct),
      scheme_txn_minor: typed.scheme_txn_minor ?? (amex ? 0 : scheme.txn_minor),
      adyen_rate_pct: typed.adyen_rate_pct ?? adyenDefault.rate_pct,
      adyen_txn_minor: typed.adyen_txn_minor ?? adyenDefault.txn_minor,
      source: 'typed', payments: rr?.payments || 0 };
  }
  return { ...base, rows, markup, real: { from: real.from, to: real.to, read: real.read } };
}

let realCostsPromise = null;
/** The real costs, read once per page load (about 90 days of payments). null when
 *  ServOS cannot be reached: callers then price on the typed template alone. */
export function loadRealCosts(client) {
  if (!client?.functions?.invoke) return Promise.resolve(null);
  if (!realCostsPromise) {
    realCostsPromise = client.functions.invoke('card-figures', { body: { costs: true } })
      .then(({ data, error }) => (error || !data?.ok ? null : data))
      .catch(() => null)
      .then((d) => { if (!d) realCostsPromise = null; return d; });
  }
  return realCostsPromise;
}

/**
 * The costs in force for a region today.
 * @returns {{ rows: object, markup: object, source: 'template'|'none', effectiveFrom: string|null, id: string|null }}
 */
export async function loadCostTemplate(client, regionCode = 'UK', today = new Date()) {
  const [typed, real] = await Promise.all([loadTypedCostTemplate(client, regionCode, today), loadRealCosts(client)]);
  return mergeRealCosts(typed, real, regionCode);
}

/** The typed costs alone, without waiting for the real ones. */
export async function loadTypedCostTemplate(client, regionCode = 'UK', today = new Date()) {
  const none = { rows: {}, markup: defaultMarkupFor(regionCode), source: 'none', effectiveFrom: null, id: null };
  try {
    const { data, error } = await client
      .from('processing_cost_templates')
      .select('id, region_code, effective_from, rows, markup')
      .eq('region_code', regionCode)
      .lte('effective_from', today.toISOString().slice(0, 10))
      .order('effective_from', { ascending: false })
      .limit(1);
    if (error) return none;
    const row = (data || [])[0];
    if (!row || !row.rows || !Object.keys(row.rows).length) return none;
    return { rows: row.rows, markup: row.markup || defaultMarkupFor(regionCode), source: 'template', effectiveFrom: row.effective_from, id: row.id };
  } catch {
    return none;
  }
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/**
 * The cost for one rate-matrix row, e.g. 'cp_vm_debit'.
 * Returns nulls when the region has no interchange set for that card type:
 * an unknown cost must never read as a free one.
 */
export function costFor(template, key) {
  const row = template?.rows?.[key];
  const markup = template?.markup || DEFAULT_MARKUP;
  if (!row) return { buy: null, buyTxn: null, split: null, ic: null, icTxn: null, scheme: null, schemeTxn: null, adyen: null, adyenTxn: null, markup, offered: true, source: null };
  const ic = num(row.ic_rate_pct);
  const icTxn = num(row.ic_txn_minor);
  // An unset scheme fee means "we are not charged one separately", which is a
  // real answer under IC+ pricing, so it adds nothing rather than voiding the
  // buy rate. An unset INTERCHANGE is different: that is genuinely unknown,
  // and the row stays null so it cannot read as free.
  const scheme = num(row.scheme_rate_pct);
  const schemeTxn = num(row.scheme_txn_minor);
  // Adyen's own per payment fee (19 Dec 2026), passed through at cost.
  const adyen = num(row.adyen_rate_pct);
  const adyenTxn = num(row.adyen_txn_minor);
  // Some card types we simply do not sell in a region. UK Amex is the usual
  // case: the merchant holds their own agreement with American Express, so
  // there is nothing for us to buy and nothing to quote. That is a different
  // answer from "we have not looked it up yet", and the rate card should not
  // nag for a number that will never exist.
  if (row.not_offered) return { buy: null, buyTxn: null, split: num(row.split_pct), ic: null, icTxn: null, scheme: null, schemeTxn: null, adyen: null, adyenTxn: null, markup, offered: false, source: null };
  return {
    offered: true,
    ic,
    icTxn,
    scheme,
    schemeTxn,
    adyen,
    adyenTxn,
    markup,
    buy: ic === null ? null : round3(ic + Number(scheme || 0) + Number(adyen || 0) + Number(markup.rate_pct || 0)),
    buyTxn: icTxn === null ? null : round2(icTxn + Number(schemeTxn || 0) + Number(adyenTxn || 0) + Number(markup.txn_minor || 0)),
    split: num(row.split_pct),
    source: row.source || 'typed',
    payments: row.payments || 0,
    avgTicketMinor: row.avg_ticket_minor || null,
  };
}

/** Money maths deserves rounding you can predict. */
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

/** Human sentence for where a buy rate came from, for the rep on the quote. */
export function costExplain(template, key, symbol = 'p') {
  const c = costFor(template, key);
  if (c.offered === false) return 'We do not sell this card type here — the merchant holds it direct';
  if (c.ic === null) return 'No interchange set for this card type';
  const parts = [`${c.ic}% + ${c.icTxn}${symbol} interchange`];
  if (c.scheme != null || c.schemeTxn != null) parts.push(`${c.scheme ?? 0}% + ${c.schemeTxn ?? 0}${symbol} scheme fees`);
  if (c.adyen != null || c.adyenTxn != null) parts.push(`${c.adyen ?? 0}% + ${c.adyenTxn ?? 0}${symbol} Adyen fee`);
  parts.push(`${c.markup.rate_pct}% + ${c.markup.txn_minor}${symbol} FranPOS`);
  return parts.join(', plus ');
}
