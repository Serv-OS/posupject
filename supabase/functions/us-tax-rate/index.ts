// The US sales tax for a customer's site: its state from the ZIP, and for
// California the exact rate for that address from the state's own free lookup
// (CDTFA GetRateByAddress, city and district taxes included). Other states
// return no rate: we only charge where we are registered (src/lib/usTax.js).
// Auth: a signed in CRM user.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { lookupUsTax } from "../_shared/usTaxRate.ts";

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
  const { notFound, ...tax } = await lookupUsTax(supabase, body || {});
  if (notFound) return json({ error: "Site not found." }, 404);
  return json(tax);
});
