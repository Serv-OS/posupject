// Customer billing portal (/account). No JWT: the customer signs in with a one
// time code sent to their email, and gets a session token kept in their
// browser. Every action below checks the session, then works out afresh which
// companies that email belongs to, so taking a contact off a company in the
// CRM takes their access away at once. Service role, so nothing here may ever
// return a row the session's companies do not own.
//
//   brand         name, logo and colour for the sign in page
//   request_code  { email }        email a six digit code (only to CRM contacts on a company)
//   verify_code   { email, code }  swap the code for a session token
//   load          { session }     companies, sites, saved cards, invoices
//   change_card   { session, company_id, location_id }  a fresh /card/<token> link
//   remove_card   { session, card_id }   delete on Adyen and switch off here
//   logout        { session }

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { adyenConfig, deleteStoredCard } from "../_shared/adyen.ts";
import { cardsOn, cardLabel } from "../_shared/billingCards.ts";
import { sendInvoiceEmail } from "../_shared/invoiceEmail.ts";
import {
  normalizeEmail, makeCode, makeToken, codeHash, tokenHash, codeAllowed, codeUsable, companyIdsFor,
  portalInvoice, sortInvoices, billingScopes, VISIBLE_STATUSES, CODE_MINUTES, SESSION_DAYS,
} from "../_shared/portal.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { autoRefreshToken: false, persistSession: false } });

async function seller() {
  const { data } = await db.from("support_settings").select("business_name, business_email, quote_accent, logo_url").eq("id", 1).maybeSingle();
  return { business: data?.business_name || "ServOS", email: data?.business_email || "", accent: data?.quote_accent || "#15C26A", logo: data?.logo_url || null };
}

/** The CRM contacts with this email, and the companies they belong to. */
async function whoIs(email: string): Promise<{ contactIds: string[]; companyIds: string[] }> {
  // ilike with no wildcards is a case blind equals; escape the two wildcard characters.
  const { data: contacts } = await db.from("contacts").select("id").ilike("email", email.replace(/[\\%_]/g, (c) => `\\${c}`));
  const contactIds = (contacts || []).map((c: any) => c.id);
  if (!contactIds.length) return { contactIds, companyIds: [] };
  const [{ data: a1 }, { data: a2 }] = await Promise.all([
    db.from("associations").select("from_type, from_id, to_type, to_id").eq("from_type", "contact").in("from_id", contactIds),
    db.from("associations").select("from_type, from_id, to_type, to_id").eq("to_type", "contact").in("to_id", contactIds),
  ]);
  const links = [...(a1 || []), ...(a2 || [])];
  const locIds = links.flatMap((a: any) => [a.from_type === "location" ? a.from_id : null, a.to_type === "location" ? a.to_id : null]).filter(Boolean);
  const { data: locs } = locIds.length ? await db.from("locations").select("id, company_id").in("id", locIds) : { data: [] };
  return { contactIds, companyIds: companyIdsFor(contactIds, links, locs || []) };
}

/** The signed in email for a session token, or null. */
async function sessionEmail(token: unknown): Promise<string | null> {
  if (!token || typeof token !== "string" || token.length < 32) return null;
  const { data } = await db.from("portal_sessions").select("id, email, expires_at, revoked_at").eq("token_hash", await tokenHash(token)).maybeSingle();
  if (!data || data.revoked_at || Date.parse(data.expires_at) <= Date.now()) return null;
  await db.from("portal_sessions").update({ last_seen_at: new Date().toISOString() }).eq("id", data.id);
  return data.email;
}

/** A line on the company's CRM timeline. */
async function timeline(companyId: string, contactId: string | null, body: string, meta: Record<string, unknown> = {}) {
  const { error } = await db.from("crm_activities").insert({
    type: "note", subject_type: "company", subject_id: companyId, contact_id: contactId,
    direction: "inbound", is_internal: true, body, channel_metadata: { portal: true, ...meta },
  });
  if (error) console.error(`customer-portal: timeline not written: ${error.message}`);
}

/** The currency this company is billed in: its latest invoice or schedule, else GBP. */
async function currencyOf(companyId: string): Promise<string> {
  const [{ data: inv }, { data: rec }] = await Promise.all([
    db.from("invoices").select("currency").eq("company_id", companyId).order("created_at", { ascending: false }).limit(1),
    db.from("recurring_invoices").select("currency").eq("company_id", companyId).limit(1),
  ]);
  return String(rec?.[0]?.currency || inv?.[0]?.currency || "GBP").toUpperCase();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "brand") return json(await seller());

    if (action === "request_code") {
      const email = normalizeEmail(body.email);
      if (!email) return json({ error: "Please enter a valid email address." }, 400);
      const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null;
      const hourAgo = new Date(Date.now() - 3600_000).toISOString();
      const [{ data: recent }, { count: ipCount }] = await Promise.all([
        db.from("portal_login_codes").select("created_at").eq("email", email).gte("created_at", hourAgo),
        ip ? db.from("portal_login_codes").select("id", { count: "exact", head: true }).eq("ip", ip).gte("created_at", hourAgo) : Promise.resolve({ count: 0 }),
      ]);
      const allowed = codeAllowed((recent || []).map((r: any) => r.created_at), ipCount || 0);
      if (!allowed.ok) return json({ error: allowed.reason }, 429);

      const { companyIds } = await whoIs(email);
      const expires = new Date(Date.now() + CODE_MINUTES * 60_000).toISOString();
      if (!companyIds.length) {
        // Recorded for the rate limit, nothing sent, and the same answer as a
        // known email so the page never tells a stranger who is a customer.
        await db.from("portal_login_codes").insert({ email, ip, code_hash: null, expires_at: expires });
        console.log("customer-portal: code asked for by an email with no company");
        return json({ ok: true });
      }
      // A new code replaces any earlier one still waiting.
      await db.from("portal_login_codes").update({ used_at: new Date().toISOString() }).eq("email", email).is("used_at", null);
      const code = makeCode();
      const { error } = await db.from("portal_login_codes").insert({ email, ip, code_hash: await codeHash(email, code), expires_at: expires });
      if (error) return json({ error: "We could not make a code. Please try again." }, 500);
      const s = await seller();
      const html = `
<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1a1a1a">
  ${s.logo ? `<img src="${esc(s.logo)}" alt="${esc(s.business)}" style="height:40px;margin-bottom:20px" />` : `<div style="font-size:20px;font-weight:700;margin-bottom:20px">${esc(s.business)}</div>`}
  <div style="border:1px solid #e5e5e5;border-radius:12px;padding:24px">
    <div style="font-size:15px;color:#333;margin-bottom:12px">Your code to sign in to your ${esc(s.business)} account:</div>
    <div style="font-size:34px;font-weight:700;letter-spacing:8px;margin-bottom:12px">${code}</div>
    <div style="font-size:13px;color:#777">It works for ${CODE_MINUTES} minutes. If you did not ask for it, you can ignore this email.</div>
  </div>
</div>`;
      try {
        await sendInvoiceEmail(db, email, `${code} is your ${s.business} sign in code`, html);
      } catch (e) {
        console.error(`customer-portal: code email not sent: ${(e as Error).message}`);
        return json({ error: "We could not send the email. Please try again in a minute." }, 502);
      }
      return json({ ok: true });
    }

    if (action === "verify_code") {
      const email = normalizeEmail(body.email);
      const code = String(body.code || "").replace(/\D/g, "");
      if (!email || code.length !== 6) return json({ error: "Please enter the 6 digit code from the email." }, 400);
      const { data: rows } = await db.from("portal_login_codes").select("*").eq("email", email)
        .not("code_hash", "is", null).order("created_at", { ascending: false }).limit(1);
      const row = rows?.[0] || null;
      if (!codeUsable(row)) return json({ error: "That code has expired. Please ask for a new one." }, 400);
      if (row.code_hash !== await codeHash(email, code)) {
        await db.from("portal_login_codes").update({ attempts: (row.attempts || 0) + 1 }).eq("id", row.id);
        return json({ error: "That code is not right. Please check the email and try again." }, 400);
      }
      // Used once only: the update only lands if nobody used it first.
      const { data: claimed } = await db.from("portal_login_codes").update({ used_at: new Date().toISOString() })
        .eq("id", row.id).is("used_at", null).select("id");
      if (!claimed?.length) return json({ error: "That code has been used. Please ask for a new one." }, 400);
      const { companyIds } = await whoIs(email);
      if (!companyIds.length) return json({ error: "We could not find an account for this email." }, 403);
      const token = makeToken();
      const { error } = await db.from("portal_sessions").insert({
        token_hash: await tokenHash(token), email,
        expires_at: new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString(),
      });
      if (error) return json({ error: "We could not sign you in. Please try again." }, 500);
      return json({ session: token });
    }

    // Everything below needs a signed in browser.
    const email = await sessionEmail(body.session);
    if (!email) return json({ error: "Please sign in again.", signed_out: true }, 401);

    if (action === "logout") {
      await db.from("portal_sessions").update({ revoked_at: new Date().toISOString() }).eq("token_hash", await tokenHash(body.session));
      return json({ ok: true });
    }

    const { contactIds, companyIds } = await whoIs(email);
    if (!companyIds.length) return json({ error: "This email is no longer linked to an account. Please contact us.", signed_out: true }, 403);
    const contactId = contactIds[0] || null;

    if (action === "load") {
      const [{ data: companies }, { data: locations }, { data: cards }, { data: invoices }] = await Promise.all([
        db.from("companies").select("id, name").in("id", companyIds).order("name"),
        db.from("locations").select("id, company_id, name, billing_exempt, status").in("company_id", companyIds).order("name"),
        db.from("billing_cards").select("id, company_id, location_id, active, brand, last4, expiry_month, expiry_year").in("company_id", companyIds).eq("active", true),
        db.from("invoices").select("id, invoice_number, company_id, location_id, status, issue_date, due_date, total, amount_paid, amount_credited, amount_allocated, currency, public_token, autopay_status")
          .in("company_id", companyIds).in("status", VISIBLE_STATUSES).order("issue_date", { ascending: false }).limit(500),
      ]);
      const out = [];
      for (const co of companies || []) {
        const locs = (locations || []).filter((l: any) => l.company_id === co.id);
        const currency = await currencyOf(co.id);
        out.push({
          id: co.id, name: co.name, currency,
          cards_on: cardsOn(currency),
          locations: locs.map((l: any) => ({ id: l.id, name: l.name })),
          scopes: billingScopes(co, locs, cards || []),
          invoices: sortInvoices((invoices || []).filter((i: any) => i.company_id === co.id).map(portalInvoice)),
        });
      }
      // The signed in email last: seller() also carries an email (the business one).
      return json({ ...(await seller()), email, companies: out });
    }

    if (action === "change_card") {
      const companyId = String(body.company_id || "");
      const locationId = body.location_id ? String(body.location_id) : null;
      if (!companyIds.includes(companyId)) return json({ error: "Not found" }, 404);
      if (locationId) {
        const { data: loc } = await db.from("locations").select("id, company_id, name, billing_exempt").eq("id", locationId).maybeSingle();
        if (!loc || loc.company_id !== companyId) return json({ error: "Not found" }, 404);
        if (loc.billing_exempt) return json({ error: "This site is free of charge, so it needs no card." }, 400);
      }
      const currency = await currencyOf(companyId);
      if (!cardsOn(currency)) return json({ error: "Saving a card is not open yet for your account. You can still pay each invoice by card." }, 503);
      // Earlier open links for the same site step aside, so only the newest works.
      let old = db.from("card_setup_requests").update({ status: "cancelled" }).eq("company_id", companyId).eq("status", "open");
      old = locationId ? old.eq("location_id", locationId) : old.is("location_id", null);
      await old;
      const { data: made, error } = await db.from("card_setup_requests").insert({
        company_id: companyId, location_id: locationId, contact_id: contactId, currency: currency === "USD" ? "USD" : "GBP",
      }).select("public_token").single();
      if (error) return json({ error: "We could not open the card page. Please try again." }, 500);
      return json({ url: `/card/${made.public_token}` });
    }

    if (action === "remove_card") {
      const { data: card } = await db.from("billing_cards").select("*").eq("id", String(body.card_id || "")).maybeSingle();
      if (!card || !companyIds.includes(card.company_id)) return json({ error: "Not found" }, 404);
      if (!card.active) return json({ ok: true, already: true });
      const cfg = adyenConfig(await currencyOf(card.company_id));
      if (cfg) {
        try { await deleteStoredCard(cfg, card.stored_payment_method_id, card.shopper_reference); }
        catch (e) {
          if (!/\(404|not found/i.test((e as Error).message)) {
            console.error(`customer-portal: Adyen did not remove card ${card.id}: ${(e as Error).message}`);
            return json({ error: "We could not remove the card just now. Please try again or contact us." }, 502);
          }
        }
      }
      const { error } = await db.from("billing_cards").update({ active: false, removed_at: new Date().toISOString() }).eq("id", card.id);
      if (error) return json({ error: "We could not remove the card. Please try again." }, 500);
      let site = "";
      if (card.location_id) {
        const { data: loc } = await db.from("locations").select("name").eq("id", card.location_id).maybeSingle();
        site = loc?.name ? ` for ${loc.name}` : "";
      }
      await timeline(card.company_id, contactId, `Customer removed their saved card (${cardLabel(card)})${site} in the billing portal (${email}). Monthly invoices for it will not be charged automatically until a new card is added.`, { card_id: card.id, action: "remove_card" });
      return json({ ok: true });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(`customer-portal: ${(e as Error).message}`);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
