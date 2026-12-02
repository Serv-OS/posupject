// The US sales tax for a customer's site: its state from the ZIP, and for
// California the exact rate for that address from the state's own free lookup
// (CDTFA GetRateByAddress, city and district taxes included). Other states
// return no rate: we only charge where we are registered (src/lib/usTax.js).
// Auth: a signed in CRM user.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { stateFromZip, US_TAX_STATES } from "../_shared/usTax.js";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  // verify_jwt is on, so the gateway has checked the signature; the service role passes on its claim.
  let role = "";
  try { role = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role || ""; } catch { /* not a JWT */ }
  if (role !== "service_role") {
    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) return json({ error: "Please sign in again." }, 401);
  }

  const body = await req.json().catch(() => ({}));
  let { address, city, zip } = body || {};
  if (body?.location_id) {
    const { data: loc } = await supabase.from("locations").select("address, city, postcode").eq("id", body.location_id).maybeSingle();
    if (!loc) return json({ error: "Site not found." }, 404);
    address = loc.address; city = loc.city; zip = loc.postcode;
  }
  // A ZIP written inside the address line ("..., San Bruno CA 94066") counts too.
  if (!zip) zip = (String(address || "").match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/) || [])[1] || "";
  const state = stateFromZip(zip);
  if (!state) return json({ state: null, rate_pct: null });
  if (!US_TAX_STATES[state]?.registered) return json({ state, registered: false, rate_pct: 0 });

  if (state === "CA") {
    // The street line only: strip the city, state and ZIP if they were typed into it.
    const street = String(address || "").split(",")[0].trim();
    const u = `https://services.maps.cdtfa.ca.gov/api/taxrate/GetRateByAddress?address=${encodeURIComponent(street)}&city=${encodeURIComponent(city || "")}&zip=${encodeURIComponent(String(zip).slice(0, 5))}`;
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(12000) });
      const d = await r.json();
      const rates = (d?.taxRateInfo || []).filter((x: any) => Number.isFinite(Number(x.rate)));
      if (!rates.length) return json({ state, registered: true, rate_pct: null, error: "California's lookup did not recognise this address." });
      // On a boundary it can return two places: the one matching the city, else the higher rate (never under charge).
      const want = String(city || "").trim().toUpperCase();
      const pick = rates.find((x: any) => want && String(x.city).toUpperCase() === want)
        || rates.sort((a: any, b: any) => Number(b.rate) - Number(a.rate))[0];
      return json({
        state, registered: true,
        rate_pct: Math.round(Number(pick.rate) * 100000) / 1000,
        jurisdiction: pick.jurisdiction, county: pick.county,
        confidence: d?.geocodeInfo?.confidence || null,
        checked_two: rates.length > 1,
        source: "CDTFA",
      });
    } catch (e) {
      return json({ state, registered: true, rate_pct: null, error: `California's lookup did not answer: ${(e as Error).message}` });
    }
  }
  return json({ state, registered: true, rate_pct: null, error: "No rate source for this state yet." });
});
