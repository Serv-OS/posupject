// Staff actions on a saved billing card (JWT, owner or editor).
//
//   remove   delete the card on Adyen so it can never be charged again, and
//            switch it off here. Autopay then stops for that company or
//            location until a new card is saved.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { adyenConfig, deleteStoredCard } from "../_shared/adyen.ts";
import { companyCurrency } from "../_shared/billingCards.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { autoRefreshToken: false, persistSession: false } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Unauthorized" }, 401);
    const { data: { user } } = await admin.auth.getUser(authHeader.replace("Bearer ", ""));
    if (!user) return json({ error: "Invalid token" }, 401);
    const { data: me } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (!["owner", "editor"].includes(me?.role)) return json({ error: "Only owners and editors can change billing cards." }, 403);

    const { action, card_id } = await req.json().catch(() => ({}));
    if (action !== "remove" || !card_id) return json({ error: "Unknown action" }, 400);

    const { data: card } = await admin.from("billing_cards").select("*").eq("id", card_id).maybeSingle();
    if (!card) return json({ error: "Card not found" }, 404);
    if (!card.active) return json({ ok: true, already: true });

    // Removed from the account that holds it: the one for the company's currency.
    const cfg = adyenConfig(await companyCurrency(admin, card.company_id));
    if (cfg) {
      try { await deleteStoredCard(cfg, card.stored_payment_method_id, card.shopper_reference); }
      catch (e) {
        // Already gone on Adyen is fine; anything else must stop us claiming it is removed.
        if (!/\(404|not found/i.test((e as Error).message)) return json({ error: `Adyen did not remove the card: ${(e as Error).message}` }, 502);
      }
    }
    const { error } = await admin.from("billing_cards")
      .update({ active: false, removed_at: new Date().toISOString(), removed_by: user.id }).eq("id", card.id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
