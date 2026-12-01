// Sends each venue's plan (from its monthly invoice) to ServOS now. Called by
// the CRM after a monthly invoice is saved; the daily invoice-recurring run
// does the same. Auth: a signed in editor or owner, or the service role.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { syncServosPlans } from "../_shared/servosPlan.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  // verify_jwt is on for this function, so the gateway has already checked the
  // token's signature; a service role token is let through on its role claim.
  let role = "";
  try { role = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role || ""; } catch { /* not a JWT */ }
  if (token !== Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") && role !== "service_role") {
    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) return json({ error: "Please sign in again." }, 401);
    const { data: p } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (!["editor", "owner"].includes(p?.role)) return json({ error: "Editors and owners only." }, 403);
  }
  const r = await syncServosPlans(supabase);
  return json(r, r.ok ? 200 : 502);
});
