// The public "add a card for your monthly billing" page (/c/<token>) talks to
// this. No JWT: the unguessable token on card_setup_requests is the auth, the
// same as the public invoice and quote pages.
//
//   load   what the page shows: who it is for, the wording they agree to, and
//          whether the card is already saved (the webhook marks it done)
//   from_quote  a signed quote with software and no card payment (invoice
//          later): make, or reuse, the set up link for its company or location
//          and hand back its token, so the quote page can go straight to it
//   start  the customer ticked the box: a fresh hosted Adyen page that saves
//          the card with a zero value check. A session lives an hour, so one
//          is made per press rather than stored.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { adyenConfig, createCardSetupSession } from "../_shared/adyen.ts";
import { cardSetupReference, shopperReferenceFor, consentText, cardLabel, quoteHasSoftware, cardsOn } from "../_shared/billingCards.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  try {
    const { token, action, origin, agree, quoteToken } = await req.json().catch(() => ({}));
    if (!cardsOn()) return json({ error: "Saving a card is not open yet. Please contact us." }, 503);

    if (action === "from_quote") {
      if (!quoteToken || typeof quoteToken !== "string") return json({ error: "Missing quote" }, 400);
      const { data: q } = await supabase.from("quotes")
        .select("id, status, company_id, location_id, contact_id, currency").eq("public_token", quoteToken).maybeSingle();
      if (!q || !["signed", "paid", "won"].includes(q.status)) return json({ error: "Please sign the quote first." }, 400);
      if (!cardsOn(q.currency || "GBP")) return json({ error: "Saving a card is not open yet for this currency. Please contact us." }, 503);
      if (!q.company_id || !(await quoteHasSoftware(supabase, q.id))) return json({ error: "There is no monthly billing on this quote." }, 400);
      let find = supabase.from("card_setup_requests").select("public_token, status")
        .eq("company_id", q.company_id).neq("status", "cancelled").order("created_at", { ascending: false }).limit(1);
      find = q.location_id ? find.eq("location_id", q.location_id) : find.is("location_id", null);
      const { data: existing } = await find;
      if (existing?.[0]) return json({ token: existing[0].public_token });
      const { data: made, error } = await supabase.from("card_setup_requests").insert({
        company_id: q.company_id, location_id: q.location_id, contact_id: q.contact_id,
        currency: q.currency === "USD" ? "USD" : "GBP",
      }).select("public_token").single();
      if (error) return json({ error: error.message }, 500);
      return json({ token: made.public_token });
    }

    if (!token || typeof token !== "string") return json({ error: "Missing token" }, 400);
    const { data: reqRow } = await supabase.from("card_setup_requests").select("*").eq("public_token", token).maybeSingle();
    if (!reqRow || reqRow.status === "cancelled") return json({ error: "This link is no longer valid." }, 404);
    if (!cardsOn(reqRow.currency || "GBP")) return json({ error: "Saving a card is not open yet for this currency. Please contact us." }, 503);

    const [{ data: seller }, { data: company }, { data: location }] = await Promise.all([
      supabase.from("support_settings").select("business_name, quote_accent, logo_url").eq("id", 1).maybeSingle(),
      supabase.from("companies").select("name").eq("id", reqRow.company_id).maybeSingle(),
      reqRow.location_id ? supabase.from("locations").select("name").eq("id", reqRow.location_id).maybeSingle() : Promise.resolve({ data: null }),
    ]);
    const business = seller?.business_name || "ServOS";

    if (action === "start") {
      if (reqRow.status === "done") return json({ error: "Your card is already saved." }, 400);
      if (agree !== true) return json({ error: "Please tick the box to agree first." }, 400);
      // Saved on the account that will charge it: the one for this currency.
      const cfg = adyenConfig(reqRow.currency || "GBP");
      if (!cfg) return json({ error: "Card payments are not set up yet." }, 503);
      let email: string | undefined;
      if (reqRow.contact_id) {
        const { data: c } = await supabase.from("contacts").select("email").eq("id", reqRow.contact_id).maybeSingle();
        email = c?.email || undefined;
      }
      const base = origin || new URL(req.url).origin;
      const session = await createCardSetupSession(cfg, {
        reference: cardSetupReference(reqRow.id),
        shopperReference: shopperReferenceFor(reqRow.company_id, reqRow.location_id),
        currency: reqRow.currency,
        returnUrl: `${base}/card/${token}?from=adyen`,
        shopperEmail: email,
      });
      if (!session?.url) return json({ error: "Adyen did not return a page to add the card." }, 502);
      return json({ url: session.url });
    }

    // load
    let card = null;
    if (reqRow.card_id) {
      const { data } = await supabase.from("billing_cards").select("brand, last4, expiry_month, expiry_year").eq("id", reqRow.card_id).maybeSingle();
      card = data ? { label: cardLabel(data), expiry: data.expiry_month && data.expiry_year ? `${String(data.expiry_month).padStart(2, "0")}/${String(data.expiry_year).slice(-2)}` : "" } : null;
    }
    return json({
      status: reqRow.status,
      business,
      accent: seller?.quote_accent || "#15C26A",
      logo: seller?.logo_url || null,
      company: company?.name || "",
      location: location?.name || "",
      currency: reqRow.currency,
      consent: consentText(business),
      card,
    });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
