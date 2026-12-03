// Creates a Stripe Checkout Session for a quote's one-off amount (full or
// deposit). Returns { url } to redirect the customer to. No auth (public quote).
//
// Required secret: STRIPE_SECRET_KEY

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import Stripe from "https://esm.sh/stripe@14?target=deno";
import { adyenConfig, createPaymentLink, expirePaymentLink } from "../_shared/adyen.ts";
import { invoiceReference } from "../_shared/adyenWebhook.ts";
import { ensureInvoiceForQuote, quoteContactEmail } from "../_shared/quoteInvoice.ts";
import { balanceDue } from "../_shared/invoiceEmail.ts";
import { shopperReferenceFor, quoteHasSoftware, cardsOn } from "../_shared/billingCards.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    // Prefer the in-app connected key; fall back to an env secret
    const { data: conn } = await supabase.from("stripe_connection").select("secret_key").eq("id", 1).maybeSingle();
    const stripeKey = conn?.secret_key || Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey && !adyenConfig()) return json({ error: "No card processor is connected yet." }, 503);
    const stripe = stripeKey
      ? new Stripe(stripeKey, { apiVersion: "2023-10-16", httpClient: Stripe.createFetchHttpClient() })
      : (null as unknown as Stripe);
    // saveCard: the customer ticked "save this card for my software invoices".
    const { token, origin, saveCard } = await req.json();
    if (!token) return json({ error: "Missing token" }, 400);

    const { data: quote } = await supabase.from("quotes").select("*").eq("public_token", token).maybeSingle();
    if (!quote) return json({ error: "Quote not found" }, 404);

    // Amount to capture (full one-off, or deposit %)
    let amount = Number(quote.one_off_total) || 0;
    let label = `Quote #${quote.quote_number}`;
    if (quote.payment_terms === "deposit" && quote.deposit_percent > 0) {
      amount = amount * Number(quote.deposit_percent) / 100;
      label += ` — ${quote.deposit_percent}% deposit`;
    }
    if (amount <= 0) return json({ error: "Nothing to charge on this quote." }, 400);

    // A signed quote already has its invoice, and a credit note or a payment
    // on that invoice lowers what is left to pay. Never charge more than the
    // invoice's balance: the webhook records this payment against it, and the
    // rest would be money taken that is not owed.
    const { data: invs } = await supabase.from("invoices").select("*").eq("quote_id", quote.id).neq("status", "void").limit(1);
    const inv = invs?.[0];
    if (inv) {
      const due = balanceDue(inv);
      if (due <= 0) return json({ error: "Nothing left to pay on this quote." }, 400);
      amount = Math.min(amount, due);
    }

    const base = origin || new URL(req.url).origin;

    // Adyen is ours; Stripe is what we are leaving. Whichever is configured on
    // this instance answers, so the switch is a secret, not a deploy.
    // The account for the quote's currency: US dollars go to the US Adyen account once it is set.
    const adyen = adyenConfig(quote.currency || "GBP");
    if (adyen) {
      // The reference the webhook maps back to money is the INVOICE's id, so
      // the invoice has to exist before the link does. For a signed quote it
      // already does; this makes sure of it either way.
      const invoice = inv || await ensureInvoiceForQuote(supabase, quote);
      if (!invoice?.id) return json({ error: "Could not raise the invoice for this quote." }, 500);
      // Kill whatever link this invoice had: Adyen keeps a link payable for
      // its whole life, so a re-priced quote would otherwise still have the
      // old amount sitting there, payable.
      if (invoice.adyen_link_id) {
        try { await expirePaymentLink(adyen, invoice.adyen_link_id); }
        catch (e) { console.error(`quote-checkout: old link not expired: ${(e as Error).message}`); }
      }
      const link = await createPaymentLink(adyen, {
        amount, currency: quote.currency || "GBP",
        reference: invoiceReference(invoice.id),
        description: label,
        shopperEmail: (await quoteContactEmail(supabase, quote)) || undefined,
        countryCode: (quote.currency || "GBP").toUpperCase() === "USD" ? "US" : "GB",
        shopperLocale: (quote.currency || "GBP").toUpperCase() === "USD" ? "en-US" : "en-GB",
        returnUrl: `${base}/q/${token}?from=adyen`,
        expiresInDays: 30,
        replaces: invoice.adyen_link_id || undefined,
        metadata: { quote_id: String(quote.id), quote_number: String(quote.quote_number) },
        // Saved under the same owner the software invoices will carry, so
        // the webhook and the monthly charge find it (billingCards.ts).
        storeCardFor: saveCard && cardsOn(invoice.currency || "GBP") && invoice.company_id && await quoteHasSoftware(supabase, quote.id)
          ? shopperReferenceFor(invoice.company_id, invoice.location_id)
          : undefined,
      });
      await supabase.from("quotes").update({ adyen_link_id: link?.id || null }).eq("id", quote.id);
      await supabase.from("invoices").update({ adyen_link_id: link?.id || null }).eq("id", invoice.id);
      if (!link?.url) return json({ error: "Adyen did not return a payment link." }, 502);
      return json({ url: link.url });
    }

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: { currency: (quote.currency || "GBP").toLowerCase(), unit_amount: Math.round(amount * 100), product_data: { name: label } },
      }],
      success_url: `${base}/q/${token}?paid=1`,
      cancel_url: `${base}/q/${token}`,
      metadata: { quote_id: quote.id, quote_token: token },
    });

    await supabase.from("quotes").update({ stripe_checkout_id: session.id }).eq("id", quote.id);
    return json({ url: session.url });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});
