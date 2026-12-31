// ServOS Back Office billing. Called ONLY by the ServOS POS edge function
// bo-billing, server to server, with the shared secret CRM_BILLING_SECRET in
// the x-servos-billing-secret header. Never from a browser: venue codes
// (SV-1012) are short and guessable, so the POS checks first that its signed in
// user really may see the venue, and only then asks here.
//
//   load         { codes: ["SV-1012", ...] }  per code: CRM site and company name,
//                that site's invoices plus the company's invoices with no site,
//                and the card that pays them. Unknown codes are left out.
//   change_card  { code, by }  a fresh /card/<token> link for that venue (older
//                open links for the same scope are cancelled, as in the portal).
//
// Service role, so nothing here may return a row the code's company does not own.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { cardsOn } from "../_shared/billingCards.ts";
import { unitHallInvoices } from "../_shared/hallBilling.ts";
import { VISIBLE_STATUSES } from "../_shared/portal.ts";
import {
  codesFrom, normalizeVenueCode, secretOk, matchCodes, venueBilling, changeScope, absolute,
} from "../_shared/servosBilling.ts";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { autoRefreshToken: false, persistSession: false } });
// ServOS (bo-billing, _shared/boBillingRules.js CRM_SITE) only passes on links
// that start with the address it trusts. Until ServOS also trusts
// billing.serv-os.app, keep the old address here; then set SERVOS_LINK_BASE.
const BASE = (Deno.env.get("SERVOS_LINK_BASE") || "https://posupject.vercel.app").replace(/\/$/, "");

/** The currency this company is billed in: its schedule, else its latest invoice, else GBP (as customer-portal). */
async function currencyOf(companyId: string): Promise<string> {
  const [{ data: inv }, { data: rec }] = await Promise.all([
    db.from("invoices").select("currency").eq("company_id", companyId).order("created_at", { ascending: false }).limit(1),
    db.from("recurring_invoices").select("currency").eq("company_id", companyId).limit(1),
  ]);
  return String(rec?.[0]?.currency || inv?.[0]?.currency || "GBP").toUpperCase();
}

/** Locations carrying any of these codes (the table is small; matched on the normalised code). */
async function locationsFor(codes: string[]) {
  const { data, error } = await db.from("locations").select("id, name, company_id, venue_code, billing_exempt").not("venue_code", "is", null);
  if (error) throw new Error(`locations: ${error.message}`);
  return matchCodes(codes, data || []);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!secretOk(req.headers.get("x-servos-billing-secret"), Deno.env.get("CRM_BILLING_SECRET"))) {
    return json({ error: "Not allowed" }, 401);
  }
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "load");

    if (action === "load") {
      const codes = codesFrom(body?.codes);
      if (!codes.length) return json({ venues: [] });
      const byCode = await locationsFor(codes);
      const companyIds = [...new Set([...byCode.values()].map((l) => l.company_id as string))];
      if (!companyIds.length) return json({ venues: [] });
      const [{ data: companies }, { data: cards }, { data: invoices }] = await Promise.all([
        db.from("companies").select("id, name").in("id", companyIds),
        db.from("billing_cards").select("id, company_id, location_id, active, brand, last4, expiry_month, expiry_year").in("company_id", companyIds).eq("active", true),
        db.from("invoices").select("id, invoice_number, company_id, location_id, status, issue_date, due_date, total, amount_paid, amount_credited, amount_allocated, currency, public_token, autopay_status, unit_location_ids")
          .in("company_id", companyIds).in("status", VISIBLE_STATUSES).order("issue_date", { ascending: false }).limit(1000),
      ]);
      const currencies = new Map<string, string>();
      for (const id of companyIds) currencies.set(id, await currencyOf(id));
      // Food hall units: the hall's bills they are on, their own part only,
      // marked paid by the hall (31 Dec 2026).
      const locIds = [...byCode.values()].map((l) => l.id as string);
      const { data: hallInvs } = await db.from("invoices")
        .select("id, invoice_number, company_id, status, issue_date, due_date, total, amount_paid, amount_credited, amount_allocated, currency, unit_location_ids, unit_amounts")
        .overlaps("unit_location_ids", locIds).in("status", VISIBLE_STATUSES).order("issue_date", { ascending: false }).limit(1000);
      const hallIds = [...new Set((hallInvs || []).map((i: any) => i.company_id).filter(Boolean))];
      const { data: halls } = hallIds.length ? await db.from("companies").select("id, name").in("id", hallIds) : { data: [] };
      const hallName = (id: string) => (halls || []).find((h: any) => h.id === id)?.name || "";
      const today = new Date().toISOString().slice(0, 10);
      const venues = [];
      for (const [code, loc] of byCode) {
        const co = (companies || []).find((c: any) => c.id === loc.company_id) || null;
        const currency = currencies.get(loc.company_id as string) || "GBP";
        // A unit on the hall's bill sees its own part of it (below), never the
        // whole bill, also when the unit is one of the hall's own sites. A
        // hall site that is not a unit on that bill (its office) sees it whole.
        const isUnitOn = (i: any) => Array.isArray(i?.unit_location_ids) && i.unit_location_ids.includes(loc.id);
        const own = (invoices || []).filter((i: any) => !isUnitOn(i));
        const v: any = venueBilling(code, loc, co, own, cards || [], { base: BASE, currency, cardsOn: cardsOn(currency) });
        const mine = unitHallInvoices(hallInvs || [], loc.id as string, hallName, VISIBLE_STATUSES, today);
        if (mine.length) {
          const open = v.invoices.filter((i: any) => i.status !== "paid");
          const paid = v.invoices.filter((i: any) => i.status === "paid");
          v.invoices = [...open, ...mine.filter((i) => i.status !== "paid"), ...[...paid, ...mine.filter((i) => i.status === "paid")]
            .sort((a: any, b: any) => String(b.issue_date || "").localeCompare(String(a.issue_date || "")))];
        }
        venues.push(v);
      }
      return json({ venues });
    }

    if (action === "change_card") {
      const code = normalizeVenueCode(body?.code);
      if (!code) return json({ error: "Not found" }, 404);
      const loc = (await locationsFor([code])).get(code);
      if (!loc) return json({ error: "Not found" }, 404);
      if (loc.billing_exempt) return json({ error: "This venue is free of charge, so it needs no card." }, 400);
      const companyId = loc.company_id as string;
      const currency = await currencyOf(companyId);
      if (!cardsOn(currency)) return json({ error: "Saving a card is not open yet for your account. You can still pay each invoice by card." }, 503);
      const [{ count: siteCount }, { data: own }] = await Promise.all([
        db.from("locations").select("id", { count: "exact", head: true }).eq("company_id", companyId),
        db.from("billing_cards").select("id").eq("company_id", companyId).eq("location_id", loc.id).eq("active", true).limit(1),
      ]);
      const scope = changeScope(companyId, loc.id, siteCount || 1, !!own?.length);
      // Earlier open links for the same scope step aside, so only the newest works.
      let old = db.from("card_setup_requests").update({ status: "cancelled" }).eq("company_id", companyId).eq("status", "open");
      old = scope.location_id ? old.eq("location_id", scope.location_id) : old.is("location_id", null);
      await old;
      const { data: made, error } = await db.from("card_setup_requests").insert({
        company_id: companyId, location_id: scope.location_id, contact_id: null, currency: currency === "USD" ? "USD" : "GBP",
      }).select("public_token").single();
      if (error) return json({ error: "We could not open the card page. Please try again." }, 500);
      const by = String(body?.by || "").slice(0, 200);
      const { error: tlErr } = await db.from("crm_activities").insert({
        type: "note", subject_type: "company", subject_id: companyId, contact_id: null,
        direction: "inbound", is_internal: true,
        body: `Card change page opened from the ServOS Back Office for ${loc.name} (${code})${by ? ` by ${by}` : ""}.`,
        channel_metadata: { servos_billing: true, action: "change_card", venue_code: code },
      });
      if (tlErr) console.error(`servos-billing: timeline not written: ${tlErr.message}`);
      return json({ url: absolute(BASE, `/card/${made.public_token}`) });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(`servos-billing: ${(e as Error).message}`);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
