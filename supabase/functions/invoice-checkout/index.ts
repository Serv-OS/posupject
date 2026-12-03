// Creates a Stripe Checkout Session for an invoice. Called from the public
// invoice page (/i/<token>), so no JWT — the unguessable token is the auth.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import Stripe from "https://esm.sh/stripe@14?target=denonext";
import { balanceDue } from "../_shared/invoiceEmail.ts";
import { adyenConfig, createPaymentLink, expirePaymentLink } from "../_shared/adyen.ts";
import { invoiceReference } from "../_shared/adyenWebhook.ts";
import { recurringCardState, shopperReferenceFor } from "../_shared/billingCards.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  try {
    const { token, origin } = await req.json();
    if (!token) return json({ error: "Missing token" }, 400);

    const { data: inv } = await supabase.from("invoices").select("*").eq("public_token", token).maybeSingle();
    if (!inv || inv.status === "void") return json({ error: "Invoice not found" }, 404);
    if (inv.status === "paid") return json({ error: "This invoice is already paid." }, 400);

    // The account for the invoice's currency: US dollars go to the US Adyen account once it is set.
    const adyen = adyenConfig(inv.currency || "GBP");
    const { data: conn } = await supabase.from("stripe_connection").select("secret_key").eq("id", 1).maybeSingle();
    if (!adyen && !conn?.secret_key) return json({ error: "Payments are not configured." }, 400);
    const stripe = conn?.secret_key ? new Stripe(conn.secret_key, { apiVersion: "2023-10-16" }) : (null as unknown as Stripe);

    // Charge what is still owed, not the invoice total: a deposit already
    // taken, a credit note already issued or credit applied from another
    // invoice's credit note must not be charged again. The same rule as the
    // balance the public page shows, to the penny. An invoice that credit
    // settled in full is paid, and was turned away above.
    const amount = balanceDue(inv);
    if (amount <= 0) return json({ error: "Nothing left to pay on this invoice." }, 400);

    const base = origin || new URL(req.url).origin;

    // Adyen when it is configured: our own account, our own money.
    if (adyen) {
      // A monthly invoice with no card on file: this payment saves the card,
      // and the page told the customer so before they pressed Pay.
      const { savesCard } = await recurringCardState(supabase, inv);
      if (inv.adyen_link_id) {
        try { await expirePaymentLink(adyen, inv.adyen_link_id); }
        catch (e) { console.error(`invoice-checkout: old link not expired: ${(e as Error).message}`); }
      }
      const link = await createPaymentLink(adyen, {
        amount, currency: inv.currency || "GBP",
        reference: invoiceReference(inv.id),
        description: `Invoice ${inv.invoice_number}`,
        shopperEmail: inv.email_to || undefined,
        countryCode: (inv.currency || "GBP").toUpperCase() === "USD" ? "US" : "GB",
        shopperLocale: (inv.currency || "GBP").toUpperCase() === "USD" ? "en-US" : "en-GB",
        returnUrl: `${base}/i/${token}?from=adyen`,
        expiresInDays: 30,
        replaces: inv.adyen_link_id || undefined,
        metadata: { invoice_number: String(inv.invoice_number) },
        storeCardFor: savesCard ? shopperReferenceFor(inv.company_id, inv.location_id) : undefined,
      });
      await supabase.from("invoices").update({ adyen_link_id: link?.id || null }).eq("id", inv.id);
      if (!link?.url) return json({ error: "Adyen did not return a payment link." }, 502);
      return json({ url: link.url });
    }
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: { currency: (inv.currency || "GBP").toLowerCase(), unit_amount: Math.round(amount * 100), product_data: { name: `Invoice INV-${inv.invoice_number}` } },
      }],
      success_url: `${base}/i/${token}?paid=1`,
      cancel_url: `${base}/i/${token}`,
      metadata: { invoice_id: inv.id },
      // An hour, not Stripe's default of a day: a page left open charges the
      // balance as it was when opened, and a credit note issued or credit
      // applied since would make that more than is owed (record_invoice_payment
      // then holds the extra as credit available on the invoice's credit
      // notes). Stripe allows 30 minutes at the least.
      expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
    });

    await supabase.from("invoices").update({ stripe_checkout_id: session.id }).eq("id", inv.id);
    return json({ url: session.url });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
