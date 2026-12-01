import { describe, it, expect } from 'vitest';
import {
  normalizeEmail, makeCode, makeToken, codeHash, tokenHash, codeAllowed, codeUsable,
  companyIdsFor, portalInvoice, sortInvoices, billingScopes, CODE_TRIES,
} from '../../supabase/functions/_shared/portal.ts';
import { invoiceEmailHtml } from '../../supabase/functions/_shared/invoiceEmail.ts';

const CO = 'co-1', CO2 = 'co-2';

describe('sign in', () => {
  it('cleans an email, and refuses what is not one', () => {
    expect(normalizeEmail('  Owner@Venue.CO.UK ')).toBe('owner@venue.co.uk');
    expect(normalizeEmail('not an email')).toBe('');
    expect(normalizeEmail('a@b')).toBe('');
    expect(normalizeEmail('a,b@c.com')).toBe('');
    expect(normalizeEmail(null)).toBe('');
  });
  it('makes six digit codes, keeping leading zeros', () => {
    expect(makeCode(() => new Uint8Array([0, 0, 0, 7]))).toBe('000007');
    expect(makeCode()).toMatch(/^\d{6}$/);
  });
  it('makes long random session tokens', () => {
    const t = makeToken();
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(makeToken()).not.toBe(t);
  });
  it('hashes a code with its email, so the same code for another inbox does not match', async () => {
    expect(await codeHash('a@b.com', '123456')).toBe(await codeHash('a@b.com', '123 456'));
    expect(await codeHash('a@b.com', '123456')).not.toBe(await codeHash('c@d.com', '123456'));
    expect(await tokenHash('x')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('rate limits', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const ago = (min) => new Date(now - min * 60000).toISOString();
  it('lets the first codes through', () => {
    expect(codeAllowed([], 0, now).ok).toBe(true);
    expect(codeAllowed([ago(1), ago(2)], 0, now).ok).toBe(true);
  });
  it('stops a fourth code inside 15 minutes', () => {
    expect(codeAllowed([ago(1), ago(5), ago(10)], 0, now).ok).toBe(false);
    expect(codeAllowed([ago(16), ago(20), ago(30)], 0, now).ok).toBe(true);
  });
  it('stops a seventh code inside the hour', () => {
    expect(codeAllowed([ago(16), ago(20), ago(30), ago(40), ago(50), ago(55)], 0, now).ok).toBe(false);
  });
  it('stops one address asking for lots of emails', () => {
    expect(codeAllowed([], 20, now).ok).toBe(false);
  });
  it('a code dies when used, expired, guessed wrong too often, or never sent', () => {
    const live = { code_hash: 'h', expires_at: new Date(now + 60000).toISOString(), attempts: 0, used_at: null };
    expect(codeUsable(live, now)).toBe(true);
    expect(codeUsable({ ...live, used_at: ago(1) }, now)).toBe(false);
    expect(codeUsable({ ...live, expires_at: ago(1) }, now)).toBe(false);
    expect(codeUsable({ ...live, attempts: CODE_TRIES }, now)).toBe(false);
    expect(codeUsable({ ...live, code_hash: null }, now)).toBe(false);
    expect(codeUsable(null, now)).toBe(false);
  });
});

describe('which companies an email sees', () => {
  const locs = [{ id: 'loc-1', company_id: CO }, { id: 'loc-2', company_id: CO2 }, { id: 'loc-3', company_id: null }];
  it('follows links to the company and to its sites, either way round', () => {
    const links = [
      { from_type: 'contact', from_id: 'c1', to_type: 'company', to_id: CO },
      { from_type: 'location', from_id: 'loc-2', to_type: 'contact', to_id: 'c1' },
      { from_type: 'deal', from_id: 'd1', to_type: 'contact', to_id: 'c1' },
      { from_type: 'contact', from_id: 'c1', to_type: 'location', to_id: 'loc-3' },
    ];
    expect(companyIdsFor(['c1'], links, locs)).toEqual([CO, CO2]);
  });
  it('never gives another contact\'s companies', () => {
    const links = [{ from_type: 'contact', from_id: 'someone-else', to_type: 'company', to_id: CO }];
    expect(companyIdsFor(['c1'], links, locs)).toEqual([]);
  });
});

describe('invoices in the portal', () => {
  const base = { id: 'i1', invoice_number: 1001, status: 'sent', total: 100, amount_paid: 0, currency: 'GBP', public_token: 'tok', issue_date: '2026-11-01', due_date: '2099-01-01' };
  it('shows what is left to pay and links to the pay page, nothing internal', () => {
    const p = portalInvoice({ ...base, amount_paid: 40, autopay_error: 'secret', email_to: 'x@y.com' });
    expect(p).toMatchObject({ number: 'INV-1001', balance: 60, status: 'open', pay_url: '/i/tok' });
    expect(p).not.toHaveProperty('autopay_error');
    expect(p).not.toHaveProperty('email_to');
  });
  it('marks overdue and paid', () => {
    expect(portalInvoice({ ...base, due_date: '2020-01-01' }).status).toBe('overdue');
    expect(portalInvoice({ ...base, status: 'paid', amount_paid: 100 }).status).toBe('paid');
    expect(portalInvoice({ ...base, status: 'paid' }).balance).toBe(0);
  });
  it('lists open first (oldest due first), then paid newest first', () => {
    const rows = [
      { id: 'p1', status: 'paid', issue_date: '2026-09-01', due_date: null },
      { id: 'o2', status: 'open', issue_date: '2026-11-01', due_date: '2026-12-01' },
      { id: 'p2', status: 'paid', issue_date: '2026-10-01', due_date: null },
      { id: 'o1', status: 'overdue', issue_date: '2026-10-01', due_date: '2026-10-15' },
    ];
    expect(sortInvoices(rows).map(r => r.id)).toEqual(['o1', 'o2', 'p2', 'p1']);
  });
});

describe('cards per site', () => {
  const co = { id: CO, name: 'Pizza Co' };
  const card = (id, location_id, extra = {}) => ({ id, company_id: CO, location_id, active: true, brand: 'visa', last4: '4242', expiry_month: 3, expiry_year: 2028, ...extra });
  it('one row for a company with no sites', () => {
    const rows = billingScopes(co, [], [card('k1', null)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ location_id: null, name: 'Pizza Co', own: true, card: { id: 'k1', last4: '4242', expiry: '03/28' } });
  });
  it('a row per site, using the company card where a site has none', () => {
    const rows = billingScopes(co, [{ id: 'L1', name: 'Leeds' }, { id: 'L2', name: 'York', billing_exempt: true }], [card('k1', null), card('k2', 'L1', { last4: '1111' })]);
    expect(rows.map(r => r.name)).toEqual(['Pizza Co (all sites)', 'Leeds', 'York']);
    expect(rows[1]).toMatchObject({ own: true, card: { id: 'k2' } });
    expect(rows[2]).toMatchObject({ own: false, free: true, card: { id: 'k1' } });
  });
  it('hides the empty company row when the sites carry their own cards', () => {
    const rows = billingScopes(co, [{ id: 'L1', name: 'Leeds' }], [card('k2', 'L1')]);
    expect(rows.map(r => r.name)).toEqual(['Leeds']);
  });
  it('ignores removed cards and other companies\' cards', () => {
    const rows = billingScopes(co, [], [card('k1', null, { active: false }), card('k9', null, { company_id: CO2 })]);
    expect(rows[0].card).toBeNull();
  });
});

describe('invoice email', () => {
  it('links to the portal on the same site', () => {
    const { html } = invoiceEmailHtml({ invoice_number: 1, total: 10, currency: 'GBP' }, {}, 'https://posupject.vercel.app/i/abc');
    expect(html).toContain('href="https://posupject.vercel.app/account"');
    expect(html).toContain('Open my billing account');
  });
  it('leaves the link out when the invoice link is not a pay page', () => {
    const { html } = invoiceEmailHtml({ invoice_number: 1, total: 10, currency: 'GBP' }, {}, '');
    expect(html).not.toContain('/account');
  });
});

import { portalLine, defaultPortalUrl } from './invoicePdf';
describe('invoice PDF billing account line', () => {
  it('names the portal and the Back Office page', () => {
    const t = portalLine('https://crm.test/account');
    expect(t).toContain('https://crm.test/account');
    expect(t).toContain('Settings > Billing');
    expect(portalLine('')).toBe('');
    expect(typeof defaultPortalUrl()).toBe('string');
  });
});
