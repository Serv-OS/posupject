// Card money for one month, per venue, straight from ServOS's copy of every
// Adyen payment (payments-admin action crm_card_figures, shared secret
// CRM_BILLING_SECRET). Read live each time, so the figures are always current.
// Auth: a signed in CRM user (any role that can see Reporting).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { priceAtCrmRates } from "../_shared/cardRates.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const SERVOS_URL = () => Deno.env.get("SERVOS_PLAN_URL") || "https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/payments-admin";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  // verify_jwt is on, so the gateway has checked the signature already.
  let claimRole = "";
  try { claimRole = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role || ""; } catch { /* not a JWT */ }
  if (claimRole !== "service_role") {
    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) return json({ error: "Please sign in again." }, 401);
    const { data: prof } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (!prof || prof.role === "viewer") return json({ error: "Not allowed." }, 403);
  }

  const body = await req.json().catch(() => ({}));
  const secret = Deno.env.get("CRM_BILLING_SECRET") || "";
  if (!secret) return json({ error: "The link to ServOS is not set up." }, 503);

  // 19 Dec 2026: what each card type really costs us, from the last 90 days of
  // Adyen's reports (payments-admin crm_card_costs), for quotes. Same sign in.
  if (body?.costs === true) {
    let rc: Response;
    try {
      rc = await fetch(SERVOS_URL(), { method: "POST", headers: { "Content-Type": "application/json", "x-servos-billing-secret": secret }, body: JSON.stringify({ action: "crm_card_costs" }) });
    } catch (e) {
      return json({ error: `ServOS could not be reached: ${(e as Error).message}` }, 502);
    }
    const d = await rc.json().catch(() => ({}));
    if (!rc.ok || !d?.ok) return json({ error: d?.error || `ServOS answered ${rc.status}` }, 502);
    return json({ ok: true, from: d.from, to: d.to, read: d.read, buy: d.buy, regions: d.regions || {} });
  }

  const month = String(body?.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return json({ error: "Pick a month." }, 400);

  let r: Response;
  try {
    r = await fetch(SERVOS_URL(), { method: "POST", headers: { "Content-Type": "application/json", "x-servos-billing-secret": secret }, body: JSON.stringify({ action: "crm_card_figures", month }) });
  } catch (e) {
    return json({ error: `ServOS could not be reached: ${(e as Error).message}` }, 502);
  }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 || (r.status === 400 && /crm_plan_sync/.test(String(data?.error)))) return json({ error: "ServOS has not been updated for card figures yet (5.12.181)." }, 502);
  if (!r.ok) return json({ error: data?.error || `ServOS answered ${r.status}` }, 502);

  // Venue names from the CRM, by venue code.
  const codes = (data.venues || []).map((v: any) => v.venue_code).filter((c: string) => /^SV-/i.test(c));
  const { data: locs } = codes.length
    ? await supabase.from("locations").select("id, name, venue_code, company:companies(name)").in("venue_code", codes)
    : { data: [] };
  const byCode = new Map((locs || []).map((l: any) => [String(l.venue_code).toUpperCase(), l]));
  // Each venue's Card processing rates (per card type) from its processing account.
  const locIds = (locs || []).map((l: any) => l.id);
  const { data: accts } = locIds.length
    ? await supabase.from("processing_accounts").select("id, location_id, rates:processing_rates(category, our_rate_pct, our_txn_fee, buy_rate_pct, buy_txn_fee)").in("location_id", locIds)
    : { data: [] };
  const ratesByLoc = new Map((accts || []).map((a: any) => [a.location_id, a.rates || []]));
  const venues = (data.venues || []).map((v: any) => {
    const l: any = byCode.get(v.venue_code);
    const rates = l ? ratesByLoc.get(l.id) : null;
    const crm = rates && rates.length ? priceAtCrmRates(v.by_type || {}, rates) : null;
    const { by_type, ...rest } = v;
    return { ...rest, name: l?.name || null, company: l?.company?.name || null, location_id: l?.id || null, crm };
  });
  return json({ ok: true, month, buy: data.buy, read: data.read, venues, servos_billing: data.servos_billing || {} });
});
