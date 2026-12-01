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
  GBP: { 99: "starter", 149: "growth", 299: "scale" },
  USD: { 149: "starter", 199: "growth", 299: "growth", 399: "scale" },
};

const isLicence = (name: string) => /software\s+licen[cs]e|servos\s+(start|grow|scale|full)\b/i.test(name);

export function planFromName(name: string): PlanKey | null {
  const n = String(name || "").toLowerCase();
  if (/\bstart(er)?\b/.test(n)) return "starter";
  if (/\bgrow(th)?\b/.test(n)) return "growth";
  if (/\b(scale|full)\b/.test(n)) return "scale";
  return null;
}

/** { plan, extra_devices, hubrise } from a monthly invoice's lines, or null when it bills no licence. */
export function planFromLines(lines: any[], currency = "GBP"): { plan: PlanKey; extra_devices: number; hubrise: boolean } | null {
  const cur = String(currency || "GBP").toUpperCase() === "USD" ? "USD" : "GBP";
  let plan: PlanKey | null = null;
  let extra = 0;
  let hubrise = false;
  for (const l of Array.isArray(lines) ? lines : []) {
    const name = String(l?.name ?? l?.description ?? "");
    const qty = Math.max(0, Math.round(Number(l?.qty ?? l?.quantity ?? 1) || 0));
    if (/hub\s*rise/i.test(name)) { hubrise = true; continue; }
    if (/(extra|additional)\s+(pos\s+)?(device|terminal|till|licen[cs]e)s?/i.test(name)) { extra += qty; continue; }
    if (!plan && isLicence(name)) {
      plan = planFromName(name) ?? PRICE_PLAN[cur][Math.round(Number(l?.unit_price) || 0)] ?? null;
    }
  }
  return plan ? { plan, extra_devices: extra, hubrise } : null;
}

/** One entry per venue code: the most recently changed active monthly invoice wins. */
export function venuesFromRecurring(rows: any[]): any[] {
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
    if (p) out.push({ venue_code: code, currency: String(r.currency || "GBP").toUpperCase(), ...p });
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
    const venues = venuesFromRecurring(data || []);
    if (!venues.length) return { ok: true, sent: 0, results: [] };
    const res = await fetch(SERVOS_URL(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-servos-billing-secret": secret },
      body: JSON.stringify({ action: "crm_plan_sync", venues }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, sent: venues.length, error: j?.error || `HTTP ${res.status}` };
    return { ok: true, sent: venues.length, results: j?.results || [] };
  } catch (e) {
    return { ok: false, sent: 0, error: (e as Error).message };
  }
}
