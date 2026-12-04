// Adyen standard webhook: the only thing that marks a card payment received.
//
// The browser coming back from the payment page proves nothing (the customer
// can close the tab, and a failed page looks the same), so the money is
// recorded here and only here, through record_invoice_payment, the same
// database function the Stripe webhook used. The ledger, the locking and the
// credit note handling do not change: only the front door does.
//
// Deployed with verify_jwt = false. Adyen cannot send a Supabase JWT, and with
// the default on, every delivery 401s and Adyen marks the endpoint failing.
//
// THE RULE THIS FILE LIVES BY: never answer 2xx for a notification we have not
// finished with. Adyen retries a non-2xx for days, and a retry is safe because
// record_invoice_payment refuses a pspReference it has already recorded. A 200
// is final: anything we drop after sending one is money nobody ever sees.
//
// Secrets: ADYEN_HMAC_KEY (+ ADYEN_HMAC_KEY_PREV while rotating),
//          ADYEN_WEBHOOK_USER / ADYEN_WEBHOOK_PASSWORD,
//          ADYEN_ENV, ADYEN_MERCHANT_ACCOUNT.
// Two accounts (3 Dec 2026): the US account's notifications come to this same
// url. They are checked with ADYEN_US_HMAC_KEY (+ _PREV), may use their own
// ADYEN_US_WEBHOOK_USER / _PASSWORD, and must name ADYEN_US_MERCHANT_ACCOUNT.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { verifyItem, decide, isTrue, sameString } from "../_shared/adyenWebhook.ts";
import { recordInvoicePayment, logPayment } from "../_shared/invoicePayment.ts";
import { adyenConfig, adyenAccounts, adyenConfigForMerchant } from "../_shared/adyen.ts";
import { cardSetupIdFromReference, saveCardFromAdyen, consentText, tokenHint, quoteHasSoftware, cardLabel } from "../_shared/billingCards.ts";
import { finishSignupForInvoice } from "../_shared/signupFinish.ts";
import { syncServosPlans } from "../_shared/servosPlan.ts";

const accepted = () => new Response("[accepted]", { status: 200, headers: { "Content-Type": "text/plain" } });
const retry = (why: string, status = 503) => new Response(why, { status });

serve(async (req) => {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  // Basic auth fails CLOSED. Half a credential (one secret set, the other
  // blank) used to skip the check entirely and leave the public url open.
  // One credential per account (UK, then US). The US one may be left unset to
  // share the UK one. Any credential that is set must match; none set = open.
  const creds: string[] = [];
  for (const pre of ["ADYEN_", "ADYEN_US_"]) {
    const user = Deno.env.get(`${pre}WEBHOOK_USER`) || "";
    const pass = Deno.env.get(`${pre}WEBHOOK_PASSWORD`) || "";
    if ((user === "") !== (pass === "")) {
      console.error(`adyen-webhook: only one half of the ${pre}WEBHOOK basic auth credential is set`);
      return retry("webhook auth is misconfigured");
    }
    if (user) creds.push("Basic " + btoa(`${user}:${pass}`));
  }
  const auth = req.headers.get("authorization") || "";
  if (creds.length && !creds.some((c) => sameString(auth, c))) {
    return new Response("unauthorized", { status: 401 });
  }

  let body: any;
  try { body = await req.json(); } catch { return new Response("bad json", { status: 400 }); }

  // `live` is the STRING "true"/"false": Boolean("false") is true.
  const live = isTrue(body?.live);
  const defaultEnv = (Deno.env.get("ADYEN_ENV") || "test").toLowerCase();
  const accounts = adyenAccounts();
  const keys = ["ADYEN_HMAC_KEY", "ADYEN_HMAC_KEY_PREV", "ADYEN_US_HMAC_KEY", "ADYEN_US_HMAC_KEY_PREV"]
    .map((k) => Deno.env.get(k)).filter(Boolean) as string[];

  // A live notification with no key configured is OUR gap, not a forgery. 503
  // keeps Adyen retrying so the payment lands once the secret is set; a 401
  // would tell Adyen we reject it and the money would go unrecorded.
  if (live && !keys.length) {
    console.error("adyen-webhook: live notification refused, ADYEN_HMAC_KEY is not set");
    return retry("hmac key not configured");
  }

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const items = (Array.isArray(body?.notificationItems) ? body.notificationItems : [])
    .map((w: any) => w?.NotificationRequestItem || w).filter(Boolean);

  for (const item of items) {
    const psp = String(item?.pspReference || "");
    const code = String(item?.eventCode || "");

    if (!(await verifyItem(item, keys))) {
      // NOT an ack. A wrong or half-rotated key must not cost us the payment:
      // Adyen keeps this in its queue for days while the key is put right.
      console.error(`adyen-webhook: signature did not verify for ${code} ${psp}`);
      await mark(supabase, item, live, "signature_failed", null);
      return retry("signature did not verify");
    }

    // The notification has to be from the account we are actually watching,
    // in the environment we are actually in: a test notification must never
    // mark a live invoice paid.
    // Which of our accounts sent it. None configured at all = no merchant check (as before).
    const account = adyenConfigForMerchant(item?.merchantAccountCode);
    const env = account?.env || defaultEnv;
    if (live !== (env === "live")) {
      console.error(`adyen-webhook: ${live ? "live" : "test"} notification while ADYEN_ENV is ${env}; ignored`);
      await mark(supabase, item, live, "wrong_environment", { ignored: true });
      continue;
    }
    if (accounts.length && !account) {
      console.error(`adyen-webhook: notification for ${item?.merchantAccountCode}, not ${accounts.map((a) => a.merchantAccount).join(" or ")}; ignored`);
      await mark(supabase, item, live, "wrong_merchant", { ignored: true });
      continue;
    }

    // Claim it. The row is a CLAIM, not a tombstone: an existing row that was
    // never finished (handled_at null) is picked up again, because the money
    // not landing is worse than doing the work twice, and doing it twice is
    // already safe (record_invoice_payment refuses a pspReference it holds).
    const claim = await claimEvent(supabase, item, live);
    if (claim === "done") { console.log(`adyen-webhook: ${code} ${psp} already handled; repeat delivery`); continue; }

    // A card saved on a set up link (a zero value check, card-<request id>).
    const setupId = cardSetupIdFromReference(item?.merchantReference);
    if (setupId) {
      try {
        await finish(supabase, psp, code, await saveSetupCard(supabase, item, setupId));
      } catch (e) {
        console.error(`adyen-webhook: card for set up ${setupId} not saved: ${(e as Error).message}`);
        return retry("card not saved", 500);
      }
      continue;
    }

    const d = decide(item);

    if (d.action === "ignore") {
      console.log(`adyen-webhook: ${d.why}`);
      await finish(supabase, psp, code, { ignored: d.why });
      continue;
    }

    if (d.action === "note") {
      await noteOnInvoice(supabase, item, d.note);
      await finish(supabase, psp, code, { noted: d.note });
      continue;
    }

    // Money. Check the currency the way the Stripe webhook did: a payment in
    // the wrong currency is recorded NOWHERE and shouted about, because the
    // amount would otherwise be added to a different currency's invoice.
    const { data: inv } = await supabase.from("invoices")
      .select("id, invoice_number, currency, notes, quote_id, recurring_id, company_id, location_id").eq("id", d.invoiceId).maybeSingle();
    if (!inv) {
      console.error(`adyen-webhook: no invoice ${d.invoiceId} for ${psp}; nothing recorded`);
      await finish(supabase, psp, code, { error: "invoice not found" });
      continue;
    }
    const want = String(inv.currency || "GBP").toUpperCase();
    if (want !== d.currency.toUpperCase()) {
      const note = `⚠ PAYMENT NEEDS MANUAL RECONCILING: ${d.amount.toFixed(2)} ${d.currency} taken on Adyen (${psp}) against an invoice in ${want}.`;
      if (!String(inv.notes || "").includes(psp)) {
        await supabase.from("invoices").update({ notes: `${inv.notes ? inv.notes + "\n" : ""}${note}` }).eq("id", inv.id);
      }
      console.error(`adyen-webhook: ${note}`);
      // Deliberately a retry: the red webhook in the Customer Area is the point.
      return retry("currency does not match the invoice", 500);
    }

    try {
      // pspReference is the idempotency key: unique per payment, and stable
      // across Adyen's repeat deliveries of the same event.
      const r = await recordInvoicePayment(supabase, d.invoiceId, d.amount, d.psp);
      logPayment(r, d.psp, d.amount, d.currency);
      await finish(supabase, psp, code, r as unknown as Record<string, unknown>);
      if (r.recorded) await stampQuote(supabase, inv, r);
      if (r.recorded) await saveQuoteCard(supabase, inv, item);
      if (r.recorded) await saveRecurringInvoiceCard(supabase, inv, item);
      // A website sign up paid: set up ServOS, monthly billing and the onboarding packs. In the
      // background, after the answer: Adyen waits only 10 seconds, the money is already recorded,
      // and the thank you page's status check carries on anything this run does not finish.
      if (r.recorded && inv.quote_id && String(r.status) === "paid") {
        const job = finishSignupForInvoice(supabase, inv.id);
        const rt = (globalThis as any).EdgeRuntime;
        if (rt?.waitUntil) rt.waitUntil(job); else await job;
      } else if (r.recorded && String(r.status) === "paid") {
        // Billing warning (4 Dec 2026): a paid invoice clears the site's "overdue" warning in
        // ServOS now, not at tomorrow's daily run. In the background and never blocking: the
        // money is recorded, and syncServosPlans never throws. (The sign up path above syncs too.)
        const job = syncServosPlans(supabase).then((s) => { if (!s.ok) console.error(`adyen-webhook: ServOS billing sync: ${s.error}`); });
        const rt = (globalThis as any).EdgeRuntime;
        if (rt?.waitUntil) rt.waitUntil(job); else await job;
      }
    } catch (e) {
      // Leave the claim unfinished so the retry picks it up, and never ack.
      console.error(`adyen-webhook: recording ${psp} failed: ${(e as Error).message}`);
      return retry("not recorded", 500);
    }
  }

  return accepted();
});

/** Write an event down without claiming it (refusals and misroutes). */
async function mark(supabase: any, item: any, live: boolean, state: string, result: Record<string, unknown> | null) {
  const { error } = await supabase.from("adyen_events").upsert({
    psp_reference: String(item?.pspReference || ""), event_code: String(item?.eventCode || ""),
    merchant_reference: item?.merchantReference || null, success: isTrue(item?.success),
    live, state, payload: item, result, handled_at: result ? new Date().toISOString() : null,
  }, { onConflict: "psp_reference,event_code", ignoreDuplicates: true });
  if (error) console.error(`adyen-webhook: could not write the event down: ${error.message}`);
}

/**
 * "fresh" when this notification still needs doing (new, or claimed before and
 * never finished), "done" when it was already handled through to the end.
 */
async function claimEvent(supabase: any, item: any, live: boolean): Promise<"fresh" | "done"> {
  const psp = String(item?.pspReference || "");
  const code = String(item?.eventCode || "");
  const { error } = await supabase.from("adyen_events").upsert({
    psp_reference: psp, event_code: code, merchant_reference: item?.merchantReference || null,
    success: isTrue(item?.success), live, state: "received", payload: item,
  }, { onConflict: "psp_reference,event_code", ignoreDuplicates: true });
  if (error) {
    // Bookkeeping must never stop a payment; worst case we do the work again,
    // and record_invoice_payment refuses the second one.
    console.error(`adyen-webhook: could not claim ${code} ${psp}: ${error.message}`);
    return "fresh";
  }
  const { data: row } = await supabase.from("adyen_events")
    .select("handled_at, state").eq("psp_reference", psp).eq("event_code", code).maybeSingle();
  // Only a FINISHED row stops us. signature_failed is never finished.
  return row?.handled_at ? "done" : "fresh";
}

const finish = (supabase: any, psp: string, code: string, result: Record<string, unknown>) =>
  supabase.from("adyen_events")
    .update({ handled_at: new Date().toISOString(), state: "handled", result })
    .eq("psp_reference", psp).eq("event_code", code);

/**
 * A paid quote should say so. The Stripe webhook stamped the quote as well as
 * the invoice, and the public quote page reads those columns to decide whether
 * it still owes money.
 */
async function stampQuote(supabase: any, inv: any, r: any) {
  if (!inv?.quote_id) return;
  const patch: Record<string, unknown> = { amount_paid: r.amount_paid ?? null };
  // Paid only when the invoice itself is settled: a deposit is not a paid quote.
  if (String(r.status) === "paid") { patch.status = "paid"; patch.paid_at = new Date().toISOString(); }
  const { error } = await supabase.from("quotes").update(patch).eq("id", inv.quote_id);
  if (error) console.error(`adyen-webhook: quote ${inv.quote_id} not stamped: ${error.message}`);
}

/** A line on the invoice's timeline for the things that are not money. */
async function noteOnInvoice(supabase: any, item: any, note: string) {
  const ref = String(item?.merchantReference || "");
  const id = /^inv-([0-9a-f-]{36})$/i.exec(ref)?.[1];
  if (!id) { console.log(`adyen-webhook: ${note} (no invoice on ${ref})`); return; }
  const { data: inv } = await supabase.from("invoices").select("id, invoice_number").eq("id", id).maybeSingle();
  if (!inv) return;
  await supabase.from("crm_activities").insert({
    type: "note", subject_type: "invoice", subject_id: inv.id, direction: "inbound", is_internal: true,
    body: `Card payment: ${note}`,
    channel_metadata: { adyen: true, psp_reference: item?.pspReference, event_code: item?.eventCode },
  });
  console.log(`adyen-webhook: INV-${inv.invoice_number}: ${note}`);
}

/** The set up link's card: record it and close the request. */
async function saveSetupCard(supabase: any, item: any, requestId: string): Promise<Record<string, unknown>> {
  if (String(item?.eventCode) !== "AUTHORISATION") return { ignored: "card set up, not an authorisation" };
  if (!isTrue(item?.success)) return { noted: `card not saved: ${item?.reason || "declined"}` };
  const { data: reqRow } = await supabase.from("card_setup_requests").select("*").eq("id", requestId).maybeSingle();
  if (!reqRow) return { ignored: "no such card set up request" };
  if (reqRow.status === "cancelled") return { ignored: "card set up request was cancelled" };
  // The card was saved on the account that sent this notification.
  const cfg = adyenConfigForMerchant(item?.merchantAccountCode) || adyenConfig(reqRow.currency || "GBP");
  if (!cfg) throw new Error("Adyen is not configured");
  const { data: seller } = await supabase.from("support_settings").select("business_name").eq("id", 1).maybeSingle();
  const card = await saveCardFromAdyen(supabase, cfg, {
    companyId: reqRow.company_id, locationId: reqRow.location_id, source: "link",
    consent: consentText(seller?.business_name || "ServOS"), hint: tokenHint(item),
  });
  await supabase.from("card_setup_requests").update({
    status: "done", completed_at: new Date().toISOString(), card_id: card?.id || reqRow.card_id || null,
  }).eq("id", requestId);
  if (card) await cardOnTimeline(supabase, reqRow, card);
  return { card_saved: card?.id || "already recorded" };
}

/** "Card saved: Visa ending 4242 for Leeds (replaces Mastercard ending 1111)" on the company timeline. */
async function cardOnTimeline(supabase: any, reqRow: any, card: any) {
  try {
    let site = "";
    if (reqRow.location_id) {
      const { data: loc } = await supabase.from("locations").select("name").eq("id", reqRow.location_id).maybeSingle();
      site = loc?.name ? ` for ${loc.name}` : "";
    }
    const old = (card.replaced || []).map((r: any) => cardLabel(r)).join(", ");
    const { error } = await supabase.from("crm_activities").insert({
      type: "note", subject_type: "company", subject_id: reqRow.company_id, contact_id: reqRow.contact_id || null,
      direction: "inbound", is_internal: true,
      body: `Card saved for monthly billing${site}: ${cardLabel(card)}${old ? ` (replaces ${old}, now deleted)` : ""}.`,
      channel_metadata: { adyen: true, card_id: card.id, card_setup_request: reqRow.id },
    });
    if (error) console.error(`adyen-webhook: card timeline not written: ${error.message}`);
  } catch (e) {
    console.error(`adyen-webhook: card timeline not written: ${(e as Error).message}`);
  }
}

/**
 * A monthly (recurring) invoice paid with no card on file saves that card, so
 * the next invoices charge themselves (invoice-checkout asked Adyen to store
 * it, and the invoice page said so). Best effort, like the quote card.
 */
async function saveRecurringInvoiceCard(supabase: any, inv: any, item: any) {
  if (!inv?.recurring_id || !inv.company_id) return;
  try {
    // The card was saved on the account that sent this notification.
    const cfg = adyenConfigForMerchant(item?.merchantAccountCode) || adyenConfig(inv.currency || "GBP");
    if (!cfg) return;
    const { data: seller } = await supabase.from("support_settings").select("business_name").eq("id", 1).maybeSingle();
    const card = await saveCardFromAdyen(supabase, cfg, {
      companyId: inv.company_id, locationId: inv.location_id, source: "invoice",
      consent: consentText(seller?.business_name || "ServOS"), hint: tokenHint(item),
    });
    if (card) console.log(`adyen-webhook: card ${card.id} saved for monthly billing from INV-${inv.invoice_number}`);
  } catch (e) {
    console.error(`adyen-webhook: card from INV-${inv.invoice_number} not saved: ${(e as Error).message}`);
  }
}

/**
 * A quote deposit paid by card also saves that card for the software invoices,
 * when the quote has software on it (quote-checkout only asks Adyen to store it
 * then). Best effort: the payment is already recorded, and a card that is not
 * saved here can always be added with a set up link.
 */
async function saveQuoteCard(supabase: any, inv: any, item: any) {
  if (!inv?.quote_id || inv.recurring_id || !inv.company_id) return;
  try {
    if (!(await quoteHasSoftware(supabase, inv.quote_id))) return;
    // The card was saved on the account that sent this notification.
    const cfg = adyenConfigForMerchant(item?.merchantAccountCode) || adyenConfig(inv.currency || "GBP");
    if (!cfg) return;
    const { data: seller } = await supabase.from("support_settings").select("business_name").eq("id", 1).maybeSingle();
    const card = await saveCardFromAdyen(supabase, cfg, {
      companyId: inv.company_id, locationId: inv.location_id, source: "quote",
      consent: consentText(seller?.business_name || "ServOS"), hint: tokenHint(item),
    });
    if (card) console.log(`adyen-webhook: card ${card.id} saved for software billing from INV-${inv.invoice_number}`);
  } catch (e) {
    console.error(`adyen-webhook: card from INV-${inv.invoice_number} not saved: ${(e as Error).message}`);
  }
}
