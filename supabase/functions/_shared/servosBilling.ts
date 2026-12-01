// ServOS Back Office billing (servos-billing): the pure rules, tested in
// src/lib/servosBilling.test.js. The edge function does the I/O.
//
// The ServOS POS asks, server to server with a shared secret, for the bills of
// the venues its signed in user may see, by venue code (SV-1012). A venue code
// is short and guessable, so it is never taken from a browser: only the POS
// function, after its own venue check, sends it here.

import { portalInvoice, sortInvoices, VISIBLE_STATUSES } from "./portal.ts";
import { cardForScope } from "./billingCards.ts";

export const MAX_CODES = 50;

/** "sv-1012 " -> "SV-1012". "" when it is not a venue code at all. */
export function normalizeVenueCode(raw: unknown): string {
  const c = String(raw ?? "").trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z]{1,6}-?[0-9]{1,10}$/.test(c) ? c : "";
}

/** The distinct, valid codes asked for, at most MAX_CODES. */
export function codesFrom(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  const out: string[] = [];
  for (const r of list) {
    const c = normalizeVenueCode(r);
    if (c && !out.includes(c)) out.push(c);
    if (out.length >= MAX_CODES) break;
  }
  return out;
}

/** Same length and same bytes, in time that does not depend on where they differ. */
export function secretOk(given: unknown, expected: string | null | undefined): boolean {
  const e = String(expected || "");
  const g = typeof given === "string" ? given : "";
  if (e.length < 24 || g.length !== e.length) return false;
  let diff = 0;
  for (let i = 0; i < e.length; i++) diff |= e.charCodeAt(i) ^ g.charCodeAt(i);
  return diff === 0;
}

/** "/i/abc" on the CRM's own site -> an absolute link the POS can open. */
export function absolute(base: string, path: string | null): string | null {
  if (!path) return null;
  return `${String(base || "").replace(/\/+$/, "")}${path.startsWith("/") ? "" : "/"}${path}`;
}

type Loc = { id: string; name: string; company_id: string | null; venue_code: string | null; billing_exempt?: boolean | null };
type Co = { id: string; name: string };
type CardRow = { id: string; company_id: string; location_id: string | null; active: boolean; brand?: string | null; last4?: string | null; expiry_month?: number | null; expiry_year?: number | null };

/** The location row for each code asked for (codes with no row are left out). */
export function matchCodes(codes: string[], locations: Loc[]): Map<string, Loc> {
  const byCode = new Map<string, Loc>();
  for (const l of locations || []) {
    const c = normalizeVenueCode(l.venue_code);
    if (c && l.company_id && codes.includes(c) && !byCode.has(c)) byCode.set(c, l);
  }
  return byCode;
}

/**
 * What one venue sees: its own invoices plus the company's invoices that name
 * no site, never another site's, never a draft or a void.
 */
export function venueInvoices(invoices: any[], companyId: string, locationId: string, base: string) {
  const rows = (invoices || []).filter((i) =>
    i.company_id === companyId && (i.location_id === locationId || !i.location_id) && VISIBLE_STATUSES.includes(i.status));
  return sortInvoices(rows.map((i) => {
    const p = portalInvoice(i);
    const { location_id, ...rest } = p;
    return { ...rest, site_wide: !location_id, pay_url: absolute(base, p.pay_url) };
  }));
}

/** The card that would pay this venue's bills: its own, else the company's. */
export function venueCard(cards: CardRow[], companyId: string, locationId: string) {
  const c = cardForScope(cards || [], companyId, locationId);
  if (!c) return null;
  return {
    brand: c.brand || null,
    last4: c.last4 || null,
    expiry: c.expiry_month && c.expiry_year ? `${String(c.expiry_month).padStart(2, "0")}/${String(c.expiry_year).slice(-2)}` : "",
    company_wide: !c.location_id,
  };
}

/** The whole answer for one venue code. */
export function venueBilling(code: string, loc: Loc, company: Co | null, invoices: any[], cards: CardRow[], opts: { base: string; currency: string; cardsOn: boolean }) {
  const companyId = loc.company_id as string;
  return {
    venue_code: code,
    location_name: loc.name,
    company_name: company?.name || null,
    currency: opts.currency,
    free: !!loc.billing_exempt,
    cards_on: !!opts.cardsOn && !loc.billing_exempt,
    card: venueCard(cards, companyId, loc.id),
    invoices: venueInvoices(invoices, companyId, loc.id, opts.base),
  };
}

/**
 * Which billing scope a Change card from one venue saves to. A one site
 * company keeps one company wide card (as the portal shows it); a venue of a
 * group gets its own card, so one site never changes the card of the others.
 * A venue that already has a card of its own always changes that one.
 */
export function changeScope(companyId: string, locationId: string, siteCount: number, hasOwnCard = false): { company_id: string; location_id: string | null } {
  return siteCount <= 1 && !hasOwnCard ? { company_id: companyId, location_id: null } : { company_id: companyId, location_id: locationId };
}
