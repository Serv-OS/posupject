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

const SERVOS_URL = () => Deno.env.get("SERVOS_PLAN_URL") || "https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/payments-admin";

/** Read every active monthly invoice and send the plans to ServOS. Never throws. */
export async function syncServosPlans(supabase: any): Promise<{ ok: boolean; sent: number; results?: any[]; error?: string }> {
  try {
    const secret = Deno.env.get("CRM_BILLING_SECRET") || "";
    if (!secret) return { ok: false, sent: 0, error: "CRM_BILLING_SECRET not set" };
    const { data, error } = await supabase.from("recurring_invoices")
      .select("id, active, currency, lines, updated_at, created_at, location:locations(venue_code)").eq("active", true);
    if (error) return { ok: false, sent: 0, error: error.message };
    const { data: won, error: qErr } = await supabase.from("quotes")
      .select("quote_number, currency, status, updated_at, created_at, location:locations(venue_code), lines:quote_line_items(name, qty, unit_price, discount, line_total, billing_type)")
      .in("status", ["won", "paid"]);
    if (qErr) return { ok: false, sent: 0, error: qErr.message };
    const venues = venuesFromRecurring(data || [], won || []);
    // Never send an empty "complete" list: ServOS would set every fee to 0.
    if (!venues.length) return { ok: true, sent: 0, results: [] };
    const res = await fetch(SERVOS_URL(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-servos-billing-secret": secret },
      // complete: this is every venue the CRM bills; ServOS sets the rest to 0.
      body: JSON.stringify({ action: "crm_plan_sync", venues, complete: true }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, sent: venues.length, error: j?.error || `HTTP ${res.status}` };
    return { ok: true, sent: venues.length, results: j?.results || [] };
  } catch (e) {
    return { ok: false, sent: 0, error: (e as Error).message };
  }
}
