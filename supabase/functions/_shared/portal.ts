// Customer billing portal (/account): the pure rules, so they are tested in
// src/lib/portal.test.js. The edge function customer-portal does the I/O.

import { balanceDue } from "./invoiceEmail.ts";

export const CODE_MINUTES = 10;          // a code lives this long
export const CODE_TRIES = 5;             // wrong guesses before a code dies
export const SESSION_DAYS = 30;          // a signed in browser stays in this long
export const EMAIL_LIMIT = { perWindow: 3, windowMinutes: 15, perHour: 6 };
export const IP_LIMIT_PER_HOUR = 20;

/** Lower case, trimmed. "" when it is not an email at all. */
export function normalizeEmail(raw: unknown): string {
  const e = String(raw ?? "").trim().toLowerCase();
  return /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/.test(e) && e.length <= 254 ? e : "";
}

/** Six digits, from the crypto random source, never Math.random. */
export function makeCode(rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const b = rand(4);
  const n = ((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3];
  return String(n % 1000000).padStart(6, "0");
}

/** A long random session token (64 hex characters). */
export function makeToken(rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return Array.from(rand(32), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** SHA-256 hex. Codes are hashed with their email so one hash fits one inbox. */
export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join("");
}
export const codeHash = (email: string, code: string) => sha256(`portal-code:${email}:${String(code).replace(/\D/g, "")}`);
export const tokenHash = (token: string) => sha256(`portal-session:${token}`);

/**
 * May this email (and this IP) have another code? `recent` is the created_at
 * of every code asked for by this email in the last hour, `ipCount` the codes
 * this IP asked for in the last hour.
 */
export function codeAllowed(recent: string[], ipCount: number, now: number = Date.now()): { ok: boolean; reason?: string } {
  if (ipCount >= IP_LIMIT_PER_HOUR) return { ok: false, reason: "Too many tries. Please wait an hour and try again." };
  const hour = (recent || []).filter((t) => now - Date.parse(t) < 3600_000);
  if (hour.length >= EMAIL_LIMIT.perHour) return { ok: false, reason: "Too many codes asked for. Please wait an hour and try again." };
  const win = hour.filter((t) => now - Date.parse(t) < EMAIL_LIMIT.windowMinutes * 60_000);
  if (win.length >= EMAIL_LIMIT.perWindow) return { ok: false, reason: `Too many codes asked for. Please wait ${EMAIL_LIMIT.windowMinutes} minutes and try again.` };
  return { ok: true };
}

/** Is this code row still usable? */
export function codeUsable(row: { expires_at: string; used_at?: string | null; attempts?: number; code_hash?: string | null } | null, now: number = Date.now()): boolean {
  return !!row && !!row.code_hash && !row.used_at && (row.attempts || 0) < CODE_TRIES && Date.parse(row.expires_at) > now;
}

type Link = { from_type: string; from_id: string; to_type: string; to_id: string };

/**
 * The companies these contacts belong to: linked to the company itself, or to
 * one of its locations (either direction of the link).
 */
export function companyIdsFor(contactIds: string[], links: Link[], locations: { id: string; company_id: string | null }[]): string[] {
  const mine = new Set(contactIds);
  const locCo = new Map((locations || []).map((l) => [l.id, l.company_id]));
  const out = new Set<string>();
  for (const a of links || []) {
    const other = a.from_type === "contact" && mine.has(a.from_id) ? { type: a.to_type, id: a.to_id }
      : a.to_type === "contact" && mine.has(a.to_id) ? { type: a.from_type, id: a.from_id } : null;
    if (!other) continue;
    if (other.type === "company") out.add(other.id);
    if (other.type === "location" && locCo.get(other.id)) out.add(locCo.get(other.id) as string);
  }
  return [...out].sort();
}

/** What the portal shows for an invoice: never internal fields. */
export function portalInvoice(inv: any) {
  const balance = inv.status === "paid" ? 0 : balanceDue(inv);
  return {
    id: inv.id,
    number: `INV-${inv.invoice_number}`,
    issue_date: inv.issue_date || null,
    due_date: inv.due_date || null,
    total: Number(inv.total) || 0,
    balance,
    currency: inv.currency || "GBP",
    status: inv.status === "paid" || balance <= 0 ? "paid" : (inv.due_date && inv.due_date < new Date().toISOString().slice(0, 10) ? "overdue" : "open"),
    location_id: inv.location_id || null,
    autopay_status: inv.autopay_status || null,
    pay_url: inv.public_token ? `/i/${inv.public_token}` : null,
  };
}

/** Open first (oldest due first), then paid (newest first). */
export function sortInvoices<T extends { status: string; due_date: string | null; issue_date: string | null }>(rows: T[]): T[] {
  const open = rows.filter((r) => r.status !== "paid").sort((a, b) => String(a.due_date || a.issue_date || "").localeCompare(String(b.due_date || b.issue_date || "")));
  const paid = rows.filter((r) => r.status === "paid").sort((a, b) => String(b.issue_date || "").localeCompare(String(a.issue_date || "")));
  return [...open, ...paid];
}

/** Statuses a customer may see. Drafts and voided invoices stay private. */
export const VISIBLE_STATUSES = ["sent", "viewed", "paid", "partially_paid", "overdue"];

/**
 * One row per billing scope: the company as a whole, then each location. The
 * card shown is the one that would pay that scope's invoices.
 */
export function billingScopes(
  company: { id: string; name: string },
  locations: { id: string; name: string; billing_exempt?: boolean | null; status?: string | null }[],
  cards: { id: string; company_id: string; location_id: string | null; active: boolean; brand?: string | null; last4?: string | null; expiry_month?: number | null; expiry_year?: number | null }[],
) {
  const live = (cards || []).filter((c) => c.active && c.company_id === company.id);
  const view = (c: any) => c ? {
    id: c.id, brand: c.brand || null, last4: c.last4 || null,
    expiry: c.expiry_month && c.expiry_year ? `${String(c.expiry_month).padStart(2, "0")}/${String(c.expiry_year).slice(-2)}` : "",
  } : null;
  const companyCard = live.find((c) => !c.location_id) || null;
  const rows = [{ location_id: null as string | null, name: locations.length ? `${company.name} (all sites)` : company.name, free: false, card: view(companyCard), own: !!companyCard }];
  for (const l of locations || []) {
    const own = live.find((c) => c.location_id === l.id) || null;
    rows.push({ location_id: l.id, name: l.name, free: !!l.billing_exempt, card: view(own || companyCard), own: !!own });
  }
  // A company with locations but no company wide card: hide the company row
  // unless it holds a card, so people see their sites, not an empty extra row.
  return locations.length && !companyCard ? rows.slice(1) : rows;
}

