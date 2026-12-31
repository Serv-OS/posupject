// Each venue's ServOS plan, read from its monthly invoice here in the CRM, and
// sent to ServOS (payments-admin, action crm_plan_sync) so the admin Plan box
// is filled in automatically. Peter, 1 Dec 2026: "once a site goes live and
// starts raising invoices can it update this?"
//
// Matched by the venue code (locations.venue_code, SV-1012), the same key the
// Back Office Billing page uses, with the shared secret CRM_BILLING_SECRET.
//
// Which plan: the "ServOS Software License" line of the venue's active monthly
// invoice. Its name says Start / Grow / Scale (or Full); a line named only
// "ServOS Software License" is matched on its price against the CRM's own
// products. Lines naming extra or additional devices count devices; a HubRise
// line switches HubRise on. A venue with no licence line sends nothing, so
// ServOS keeps whatever it has.
//
// Billing warning (part 1, 4 Dec 2026): each venue also carries what it owes,
// so ServOS can warn the site's staff before it pauses (14 days after an
// invoice goes overdue). overdue_since is the due date of the oldest unpaid
// overdue invoice, overdue_amount the unpaid balance of every overdue invoice,
// billing_exempt the CRM's "free of charge" switch. A venue with no licence
// line still gets these, in the separate `billing` list, which ServOS reads
// without touching the plan (an older ServOS ignores that list altogether).
//
// Billing pause (parts 2 and 3, 4 Dec 2026): each venue also carries pay_url,
// the PUBLIC pay page (/i/<token>, no login) of its oldest overdue invoice, on
// the customer address billing.serv-os.app (customerHost.js serves /i/ there),
// never posupject.vercel.app or the staff address crm.serv-os.app.
// ServOS shows it as Pay now and a QR code on the pause screen, and only
// accepts https links on the CRM's own addresses. Paying there goes through
// invoice-checkout and the Adyen webhook, which sends this sync again at once,
// so the site unpauses by itself.

import { balanceDue } from "./invoiceEmail.ts";
import { unitShareOwed } from "./hallBilling.ts";

export type PlanKey = "starter" | "growth" | "scale";

// The CRM's licence prices (products "ServOS Software License - Start/Grow/Scale").
const PRICE_PLAN: Record<string, Record<number, PlanKey>> = {
  // Final prices (Peter, 1 Dec 2026): UK £99 / £199 / £299, US $149 / $299 / $399.
  // £149 stays as Grow: the price Grow venues were signed at before.
  GBP: { 99: "starter", 149: "growth", 199: "growth", 299: "scale" },
  USD: { 149: "starter", 299: "growth", 399: "scale" },
};

const isLicence = (name: string) => /software\s+licen[cs]e|servos\s+(start|grow|scale|full)\b/i.test(name);

export function planFromName(name: string): PlanKey | null {
  const n = String(name || "").toLowerCase();
  if (/\bstart(er)?\b/.test(n)) return "starter";
  if (/\bgrow(th)?\b/.test(n)) return "growth";
  if (/\b(scale|full)\b/.test(n)) return "scale";
  return null;
}

/** { plan, extra_devices, hubrise, monthly_fee } from monthly lines, or null when they bill no licence.
 *  monthly_fee is what the CRM really bills a month (licence + extras + HubRise),
 *  so ServOS shows the real price even when it is not a list price (Mozz $349).
 *  plan is null when neither the name nor the price says which plan. */
export function planFromLines(lines: any[], currency = "GBP"): { plan: PlanKey | null; extra_devices: number; hubrise: boolean; monthly_fee: number } | null {
  const cur = String(currency || "GBP").toUpperCase() === "USD" ? "USD" : "GBP";
  let plan: PlanKey | null = null;
  let licence = false;
  let fee = 0;
  let extra = 0;
  let hubrise = false;
  for (const l of Array.isArray(lines) ? lines : []) {
    const name = String(l?.name ?? l?.description ?? "");
    const qty = Math.max(0, Math.round(Number(l?.qty ?? l?.quantity ?? 1) || 0));
    // What the line really charges, discount included: a quote line's own
    // line_total when it has one (Peter gives venues discounts), else qty x price.
    const total = Number(l?.line_total);
    const lineFee = l?.line_total != null && l?.line_total !== "" && Number.isFinite(total) ? total : qty * (Number(l?.unit_price) || 0);
    if (/hub\s*rise/i.test(name)) { hubrise = true; fee += lineFee; continue; }
    if (/(extra|additional)\s+(pos\s+)?(device|terminal|till|licen[cs]e)s?/i.test(name)) { extra += qty; fee += lineFee; continue; }
    if (isLicence(name)) {
      licence = true;
      fee += lineFee;
      if (!plan) plan = planFromName(name) ?? PRICE_PLAN[cur][Math.round(Number(l?.unit_price) || 0)] ?? null;
    }
  }
  return licence ? { plan, extra_devices: extra, hubrise, monthly_fee: Math.round(fee * 100) / 100 } : null;
}

/** One entry per venue code: the most recently changed active monthly invoice
 *  wins; a venue with none uses its newest WON quote's monthly lines (a site
 *  that has signed but has not had its first monthly invoice yet). */
export function venuesFromRecurring(rows: any[], wonQuotes: any[] = []): any[] {
  const best = new Map<string, any>();
  for (const r of rows || []) {
    const code = String(r?.location?.venue_code ?? "").trim().toUpperCase();
    if (!code || !r?.active) continue;
    const prev = best.get(code);
    if (!prev || String(r.updated_at || r.created_at || "") > String(prev.updated_at || prev.created_at || "")) best.set(code, r);
  }
  const out: any[] = [];
  for (const [code, r] of best) {
    const p = planFromLines(r.lines, r.currency);
    if (p) out.push({ venue_code: code, currency: String(r.currency || "GBP").toUpperCase(), source: "monthly_invoice", ...p });
  }
  const done = new Set(out.map((o) => o.venue_code));
  const newestQuote = new Map<string, any>();
  for (const q of wonQuotes || []) {
    const code = String(q?.location?.venue_code ?? "").trim().toUpperCase();
    if (!code || done.has(code)) continue;
    const prev = newestQuote.get(code);
    if (!prev || String(q.updated_at || q.created_at || "") > String(prev.updated_at || prev.created_at || "")) newestQuote.set(code, q);
  }
  for (const [code, q] of newestQuote) {
    const monthly = (q.lines || []).filter((l: any) => String(l?.billing_type || "monthly") === "monthly");
    const p = planFromLines(monthly, q.currency);
    if (p) out.push({ venue_code: code, currency: String(q.currency || "GBP").toUpperCase(), source: `quote ${q.quote_number}`, ...p });
  }
  return out;
}

/**
 * Food hall bills name no site: each line names its unit instead. Split a
 * hall's schedule, and a hall's won quote, into one row per unit with that
 * unit's venue code, so each unit's plan reaches ServOS like any other
 * venue's. A schedule line counts once it has started and until it stops.
 */
export function splitHallRows(rows: any[], wonQuotes: any[], codeById: Map<string, string>, today: string): { rows: any[]; quotes: any[] } {
  const byUnit = (lines: any[], keep: (l: any) => boolean) => {
    const m = new Map<string, any[]>();
    for (const l of Array.isArray(lines) ? lines : []) {
      const id = l?.unit_location_id;
      if (!id || !codeById.get(id) || !keep(l)) continue;
      if (!m.has(id)) m.set(id, []);
      m.get(id)!.push(l);
    }
    return m;
  };
  const outRows: any[] = [];
  for (const r of rows || []) {
    if (!r?.is_group) { outRows.push(r); continue; }
    const live = (l: any) => !!l.starts_on && (!l.ends_on || String(l.ends_on) > today);
    for (const [id, lines] of byUnit(r.lines, live)) outRows.push({ ...r, lines, location: { venue_code: codeById.get(id) } });
  }
  const outQuotes: any[] = [];
  for (const q of wonQuotes || []) {
    const units = byUnit(q.lines, () => true);
    if (!units.size) { outQuotes.push(q); continue; }
    for (const [id, lines] of units) outQuotes.push({ ...q, lines, location: { venue_code: codeById.get(id) } });
  }
  return { rows: outRows, quotes: outQuotes };
}

// Unpaid statuses a venue can be overdue on: what the Back Office Billing page
// (servos-billing, _shared/portal.ts) shows as open, never a draft or a void.
export const UNPAID_STATUSES = ["sent", "viewed", "partially_paid", "overdue"];

const codeOf = (raw: unknown) => {
  const c = String(raw ?? "").trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z]{1,6}-?[0-9]{1,10}$/.test(c) ? c : "";
};

export type VenueBilling = { overdue_since: string | null; overdue_amount: number; billing_exempt: boolean; currency: string | null; pay_path: string | null };

/** "/i/<token>" for an invoice's public page, or null when it has no usable token. */
export function payPath(inv: any): string | null {
  const t = String(inv?.public_token ?? "").trim();
  return /^[A-Za-z0-9_-]{8,128}$/.test(t) ? `/i/${t}` : null;
}

/** The customer address of the CRM's public pages. Pay links always use it. */
export const PAY_BASE = "https://billing.serv-os.app";

/**
 * What each venue owes, by venue code. Only the venue's OWN invoices count
 * (Peter, 4 Dec 2026: "invoice should be on a site level", every invoice
 * names its site). An invoice with no site never warns any site. Overdue = unpaid, a balance left, and the due date before
 * today (the same rule as portalInvoice). A free of charge venue owes nothing.
 * Only the oldest overdue invoice's currency is summed, so a total never mixes
 * pounds and dollars.
 */
export function billingByVenue(locations: any[], invoices: any[], today: string): Map<string, VenueBilling> {
  const out = new Map<string, VenueBilling>();
  for (const loc of locations || []) {
    const code = codeOf(loc?.venue_code);
    if (!code || !loc?.company_id || out.has(code)) continue;
    const exempt = loc.billing_exempt === true;
    // A food hall unit is also warned when the hall's bill it is on is
    // overdue (Peter, 31 Dec 2026: every unit), for its own share only, and
    // with no pay link: the hall pays.
    const hallBill = (i: any) => i?.location_id !== loc.id && Array.isArray(i?.unit_location_ids) && i.unit_location_ids.includes(loc.id) && i.company_id !== loc.company_id;
    const overdue = exempt ? [] : (invoices || []).filter((i) =>
      (i?.location_id === loc.id || hallBill(i))
      && UNPAID_STATUSES.includes(String(i.status)) && i.due_date && String(i.due_date).slice(0, 10) < today
      && balanceDue(i) > 0)
      .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
    if (!overdue.length) { out.set(code, { overdue_since: null, overdue_amount: 0, billing_exempt: exempt, currency: null, pay_path: null }); continue; }
    const currency = String(overdue[0].currency || "GBP").toUpperCase();
    const same = overdue.filter((i) => String(i.currency || "GBP").toUpperCase() === currency);
    const owedOn = (i: any) => (hallBill(i) ? unitShareOwed(i, loc.id, balanceDue(i)) : balanceDue(i));
    const pennies = same.reduce((n, i) => n + Math.round(owedOn(i) * 100), 0);
    // The oldest overdue invoice's page (the next oldest with a page, if it has none). Never a hall's bill.
    const pay_path = same.filter((i) => !hallBill(i)).map(payPath).find(Boolean) ?? null;
    out.set(code, { overdue_since: String(overdue[0].due_date).slice(0, 10), overdue_amount: pennies / 100, billing_exempt: false, currency, pay_path });
  }
  return out;
}

/** Plan entries carry their venue's billing fields; venues with no plan entry go in `billing`.
 *  pay_url = https://billing.serv-os.app/i/<token> (the customer address only). */
export function withBilling(venues: any[], billing: Map<string, VenueBilling>): { venues: any[]; billing: any[] } {
  const root = PAY_BASE;
  const fields = (b: VenueBilling) => ({
    overdue_since: b.overdue_since, overdue_amount: b.overdue_amount, billing_exempt: b.billing_exempt, billing_currency: b.currency,
    pay_url: b.overdue_since && b.pay_path ? `${root}${b.pay_path}` : null,
  });
  const out = (venues || []).map((v) => { const b = billing.get(v.venue_code); return b ? { ...v, ...fields(b) } : v; });
  const done = new Set(out.map((v) => v.venue_code));
  const only: any[] = [];
  for (const [code, b] of billing) if (!done.has(code)) only.push({ venue_code: code, ...fields(b) });
  return { venues: out, billing: only };
}

const SERVOS_URL = () => Deno.env.get("SERVOS_PLAN_URL") || "https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/payments-admin";

/** Every venue's locations row and every unpaid invoice already past its due date. Throws on a read error. */
async function readBilling(supabase: any): Promise<Map<string, VenueBilling>> {
  const today = new Date().toISOString().slice(0, 10);
  const { data: locs, error: lErr } = await supabase.from("locations").select("id, company_id, venue_code, billing_exempt").not("venue_code", "is", null);
  if (lErr) throw new Error(`locations: ${lErr.message}`);
  const invoices: any[] = [];
  // A page at a time: the API returns at most 1000 rows per read.
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("invoices")
      .select("id, company_id, location_id, status, due_date, total, amount_paid, amount_credited, amount_allocated, currency, public_token, unit_location_ids, unit_amounts")
      .in("status", UNPAID_STATUSES).lt("due_date", today).order("id", { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`invoices: ${error.message}`);
    invoices.push(...(data || []));
    if (!data || data.length < 1000 || from > 50000) break;
  }
  return billingByVenue(locs || [], invoices, today);
}

/** Read every active monthly invoice and send the plans to ServOS. Never throws. */
export async function syncServosPlans(supabase: any): Promise<{ ok: boolean; sent: number; results?: any[]; error?: string }> {
  try {
    const secret = Deno.env.get("CRM_BILLING_SECRET") || "";
    if (!secret) return { ok: false, sent: 0, error: "CRM_BILLING_SECRET not set" };
    const { data, error } = await supabase.from("recurring_invoices")
      .select("id, active, is_group, currency, lines, updated_at, created_at, location:locations(venue_code)").eq("active", true);
    if (error) return { ok: false, sent: 0, error: error.message };
    const { data: won, error: qErr } = await supabase.from("quotes")
      .select("quote_number, currency, status, updated_at, created_at, location:locations(venue_code), lines:quote_line_items(name, qty, unit_price, discount, line_total, billing_type, unit_location_id)")
      .in("status", ["won", "paid"]);
    if (qErr) return { ok: false, sent: 0, error: qErr.message };
    // Food hall units: their lines on the hall's schedule or quote, by venue code.
    const { data: coded } = await supabase.from("locations").select("id, venue_code").not("venue_code", "is", null);
    const codeById = new Map<string, string>((coded || []).map((l: any) => [l.id, String(l.venue_code).trim().toUpperCase()]));
    const split = splitHallRows(data || [], won || [], codeById, new Date().toISOString().slice(0, 10));
    const planned = venuesFromRecurring(split.rows, split.quotes);
    // Never send an empty "complete" list: ServOS would set every fee to 0.
    if (!planned.length) return { ok: true, sent: 0, results: [] };
    // What each venue owes. A failed read sends the plans without billing, so
    // ServOS keeps its last word and lets it go stale (it then shows nothing).
    let billing: Map<string, VenueBilling> = new Map();
    try { billing = await readBilling(supabase); } catch (e) { console.error(`servosPlan: billing not read: ${(e as Error).message}`); }
    const { venues, billing: billingOnly } = withBilling(planned, billing);
    const res = await fetch(SERVOS_URL(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-servos-billing-secret": secret },
      // complete: this is every venue the CRM bills; ServOS sets the rest to 0.
      body: JSON.stringify({ action: "crm_plan_sync", venues, billing: billingOnly, complete: true }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, sent: venues.length, error: j?.error || `HTTP ${res.status}` };
    return { ok: true, sent: venues.length, results: j?.results || [] };
  } catch (e) {
    return { ok: false, sent: 0, error: (e as Error).message };
  }
}
