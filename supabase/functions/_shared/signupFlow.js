// Website sign up (stage 3, 3 Dec 2026): checking what the website sends, and the small rules the
// sign up and its finish share. PURE: vitest loads it and the edge functions import it under Deno.
//
// What the website sends to website-signup { action: 'start' }:
//   request_id      the website's own id for this sign up (the same one sent twice is one sign up)
//   currency        'GBP' | 'USD'
//   owner           { first_name, last_name, email, phone }      the person signing up; owns the ServOS account
//   company         { type, legal_name, reg_number, tax_number, address, city, postcode, state, website }
//   finance         'now' | 'spread'                              hardware paid now, or over time
//   accept_terms    true
//   sites           [{ key, name, address, city, postcode, state, venue_type,
//                      company: 'main' | 'new' | 'site:<key>', co: { ...company fields } when 'new',
//                      menu: 'msm' | 'copy' | 'own',
//                      plan_key, setup_key, devices: {...}, hardware: { hw_pos: 2, ... },
//                      addons: { delivery_apps: true, custom_app: true }, delivery_apps: ['Uber Eats', ...] }]
//   needs_call      true when any answer was "Not sure" (4 Dec 2026): staff call them
//   unsure          the questions answered "Not sure", in plain words

import { MAX_SITES } from './signupOrder.js';

const text = (v, max = 200) => Array.from(String(v ?? ''), (ch) => {
  const c = ch.charCodeAt(0);
  return c < 32 || c === 127 ? ' ' : ch;
}).join('').trim().slice(0, max);
export const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '').trim());

const US_STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'];

/** The time zone most of a state is in. Staff can change a site's zone in Back Office. */
export const US_STATE_TZ = {
  AL: 'America/Chicago', AK: 'America/Anchorage', AZ: 'America/Phoenix', AR: 'America/Chicago', CA: 'America/Los_Angeles',
  CO: 'America/Denver', CT: 'America/New_York', DE: 'America/New_York', DC: 'America/New_York', FL: 'America/New_York',
  GA: 'America/New_York', HI: 'Pacific/Honolulu', ID: 'America/Boise', IL: 'America/Chicago', IN: 'America/Indiana/Indianapolis',
  IA: 'America/Chicago', KS: 'America/Chicago', KY: 'America/New_York', LA: 'America/Chicago', ME: 'America/New_York',
  MD: 'America/New_York', MA: 'America/New_York', MI: 'America/Detroit', MN: 'America/Chicago', MS: 'America/Chicago',
  MO: 'America/Chicago', MT: 'America/Denver', NE: 'America/Chicago', NV: 'America/Los_Angeles', NH: 'America/New_York',
  NJ: 'America/New_York', NM: 'America/Denver', NY: 'America/New_York', NC: 'America/New_York', ND: 'America/Chicago',
  OH: 'America/New_York', OK: 'America/Chicago', OR: 'America/Los_Angeles', PA: 'America/New_York', RI: 'America/New_York',
  SC: 'America/New_York', SD: 'America/Chicago', TN: 'America/Chicago', TX: 'America/Chicago', UT: 'America/Denver',
  VT: 'America/New_York', VA: 'America/New_York', WA: 'America/Los_Angeles', WV: 'America/New_York', WI: 'America/Chicago',
  WY: 'America/Denver',
};

/** A site's time zone: London for the UK, the state's zone in the US (null when the state is unknown). */
export function siteTimezone(currency, state) {
  if (currency !== 'USD') return 'Europe/London';
  return US_STATE_TZ[String(state || '').toUpperCase()] || null;
}

function company(raw, currency, label) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const type = c.type === 'Individual' ? 'Individual' : 'Organisation';
  const out = {
    type,
    legal_name: text(c.legal_name, 160),
    reg_number: text(c.reg_number, 40),
    tax_number: text(c.tax_number, 40),
    address: text(c.address, 300),
    city: text(c.city, 100),
    postcode: text(c.postcode, 20),
    state: text(c.state, 2).toUpperCase(),
    website: text(c.website, 200),
  };
  if (out.legal_name.length < 2) return { error: `${label}: enter the legal ${type === 'Individual' ? 'name (your own full name)' : 'company name'}.` };
  if (!out.address) return { error: `${label}: enter the registered address.` };
  if (currency === 'USD' && out.state && !US_STATES.includes(out.state)) return { error: `${label}: choose a US state.` };
  return { value: out };
}

/**
 * Check and tidy the sign up. Returns { ok: true, value } or { ok: false, error } in words the customer reads.
 * Prices are not checked here: priceOrder does that from the CRM's own products.
 */
export function validateStart(body) {
  const b = body && typeof body === 'object' ? body : {};
  const currency = b.currency === 'USD' ? 'USD' : b.currency === 'GBP' ? 'GBP' : null;
  if (!currency) return { ok: false, error: 'Choose your country.' };
  const request_id = text(b.request_id, 80);
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(request_id)) return { ok: false, error: 'This page is out of date. Please reload it.' };
  if (b.accept_terms !== true) return { ok: false, error: 'Please accept the terms to sign up.' };

  const o = b.owner && typeof b.owner === 'object' ? b.owner : {};
  const owner = {
    first_name: text(o.first_name, 80), last_name: text(o.last_name, 80),
    email: text(o.email, 200).toLowerCase(), phone: text(o.phone, 40),
  };
  if (!owner.first_name || !owner.last_name) return { ok: false, error: 'Enter your first and last name.' };
  if (!isEmail(owner.email)) return { ok: false, error: 'Enter a valid email address.' };
  if (owner.phone.replace(/\D/g, '').length < 7) return { ok: false, error: 'Enter a phone number we can reach you on.' };

  const main = company(b.company, currency, 'Your business');
  if (main.error) return { ok: false, error: main.error };

  const rawSites = Array.isArray(b.sites) ? b.sites : [];
  if (!rawSites.length) return { ok: false, error: 'Add at least one site.' };
  if (rawSites.length > MAX_SITES) return { ok: false, error: `At most ${MAX_SITES} sites can sign up online. Contact us for more.` };

  const sites = [];
  for (const [i, s0] of rawSites.entries()) {
    const s = s0 && typeof s0 === 'object' ? s0 : {};
    const name = text(s.name, 120);
    const label = name || `Site ${i + 1}`;
    if (name.length < 2) return { ok: false, error: `Site ${i + 1}: enter the site name.` };
    const site = {
      key: text(s.key, 40), name,
      address: text(s.address, 300), city: text(s.city, 100), postcode: text(s.postcode, 20),
      state: text(s.state, 2).toUpperCase(), venue_type: text(s.venue_type, 60),
      company: text(s.company, 50) || 'main',
      menu: ['msm', 'copy', 'own'].includes(s.menu) ? s.menu : 'own',
      plan_key: text(s.plan_key, 40), setup_key: text(s.setup_key, 40),
      devices: s.devices && typeof s.devices === 'object' ? s.devices : {},
      hardware: s.hardware && typeof s.hardware === 'object' && !Array.isArray(s.hardware) ? s.hardware : {},
      addons: cleanAddons(s.addons),
      delivery_apps: textList(s.delivery_apps, 10, 40),
    };
    if (!site.address || !site.postcode) return { ok: false, error: `${label}: enter the address and ${currency === 'USD' ? 'ZIP code' : 'postcode'}.` };
    if (currency === 'USD') {
      if (!US_STATES.includes(site.state)) return { ok: false, error: `${label}: choose the state.` };
      if (!/^\d{5}(-\d{4})?$/.test(site.postcode)) return { ok: false, error: `${label}: enter a 5 digit ZIP code.` };
    }
    // No network kit on the order: the customer must confirm the building has working internet (Peter, 3 Dec 2026).
    site.internet_confirmed = s.internet_confirmed === true;
    if (!hasNetworkKit(site.hardware) && !site.internet_confirmed) {
      return { ok: false, error: `${label}: you chose no network kit. Confirm the building has an active, working internet connection.` };
    }
    if (site.company === 'new') {
      const co = company(s.co, currency, `${label} company`);
      if (co.error) return { ok: false, error: co.error };
      site.co = co.value;
    }
    sites.push(site);
  }
  const unsure = textList(b.unsure, 20, 80);
  return {
    ok: true,
    value: {
      request_id, currency, owner, company: main.value, finance: b.finance === 'spread' ? 'spread' : 'now', sites,
      needs_call: b.needs_call === true || unsure.length > 0, unsure,
    },
  };
}

/** A short list of plain strings from the website (never anything else). */
export function textList(v, maxItems = 20, maxLen = 80) {
  return (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string').map((x) => text(x, maxLen)).filter(Boolean).slice(0, maxItems);
}

/** Only the add ons we sell, only when ticked. */
export function cleanAddons(v) {
  const out = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const k of ['delivery_apps', 'custom_app']) if (v[k] === true) out[k] = true;
  }
  return out;
}

/**
 * The words staff see when a sign up or lead needs a call (Peter, 4 Dec 2026: "Not sure" answers
 * reach the CRM flagged as needing a call, with which questions were "Not sure"). '' = no call.
 */
export function callNote(needsCall, unsure) {
  const list = textList(unsure, 20, 80);
  if (!needsCall && !list.length) return '';
  return list.length ? `NEEDS A CALL. Not sure about: ${list.join(', ')}.` : 'NEEDS A CALL.';
}

/** Network kit the sign up can sell: any of these on a site's order means we bring the network. */
export const NETWORK_KEYS = ['hw_router', 'hw_wifi', 'hw_4g_backup'];
export const hasNetworkKit = (hardware) => NETWORK_KEYS.some((k) => Math.floor(Number(hardware?.[k]) || 0) > 0);

/** The company record a company key stands for: the main business, or the details a site gave for its own company. */
export function companyDetails(start, companyKey) {
  if (companyKey === 'main') return start.company;
  const key = String(companyKey).replace(/^site:/, '');
  return start.sites.find((s) => s.key === key)?.co || null;
}

/** Sign ups from one address in the last hour before we say "slow down". */
export const SIGNUPS_PER_IP_HOUR = 5;
export const signupAllowed = (recentFromIp) => Number(recentFromIp || 0) < SIGNUPS_PER_IP_HOUR;

/**
 * The first monthly bill after a sign up paid today: the same day next month (the 28th at the
 * latest, so every month has it). The first month is paid at sign up.
 */
export function nextBill(todayIso) {
  const [y, m, d] = String(todayIso).slice(0, 10).split('-').map(Number);
  const day = Math.min(d, 28);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return { next_run: `${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`, day_of_month: day };
}

/** Today in the customer's region, as the monthly billing decides "today". */
export function regionToday(currency, now = new Date()) {
  const tz = currency === 'USD' ? 'America/Los_Angeles' : 'Europe/London';
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/**
 * The onboarding pack answers we already know from the sign up, so the customer only fills the gaps
 * (Peter: "pre-filled from signup, only gaps asked"). Never anything secure (bank, ID, SSN).
 */
export function packAnswers(co, site, owner, currency) {
  const us = currency === 'USD';
  const a = { _meta: { region: us ? 'US' : 'UK', prefilled: 'website_signup' } };
  const companyAns = {
    entity_type: co.type,
    legal_name: co.legal_name,
    address: [co.address, co.city, co.state, co.postcode].filter(Boolean).join(', '),
    contact_name: `${owner.first_name} ${owner.last_name}`.trim(),
  };
  if (co.website) companyAns.website = co.website;
  if (co.reg_number && co.type !== 'Individual') companyAns[us ? 'ein' : 'company_number'] = us ? co.reg_number.replace(/\D/g, '') : co.reg_number;
  if (us && co.state) companyAns.state = co.state;
  a.company = companyAns;
  if (!us && co.tax_number) a.vat = { registered: 'Yes', number: co.tax_number };
  a.trading = { trading_name: site.name };
  if (site.hardware) a.site_readiness = { network_by_us: hasNetworkKit(site.hardware) ? 'Yes' : 'No' };
  const siteAddr = [site.address, site.city, site.state, site.postcode].filter(Boolean).join(', ');
  if (siteAddr && siteAddr !== companyAns.address) { a.trading.same_address = 'No'; a.trading.trading_address = siteAddr; }
  return a;
}

/** The ServOS plan's monthly fee for a site, from its priced plan line. */
export function siteMonthly(lines, siteKey) {
  return Math.round(lines.filter((l) => l.site_key === siteKey && l.billing_type === 'monthly')
    .reduce((t, l) => t + l.qty * l.unit_price, 0) * 100) / 100;
}
