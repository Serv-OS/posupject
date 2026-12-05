// website-signup: the ServOS website's sign up (stage 3, 3 Dec 2026). Public (verify_jwt = false).
//
// Actions (POST JSON):
//   catalogue  { currency }                 the products the website shows, priced here (null = price to confirm)
//   start      { ...see _shared/signupFlow.js }
//              Checks the sign up, prices it from the CRM's own products (the website never sends prices),
//              and creates, per company billed: the company, its sites, a deal, a signed quote and an
//              invoice for today (each site's first month, set up, and hardware unless paid over time),
//              plus a card payment link that also saves the card for the monthly bills.
//              Answers { token, status, companies: [{ key, name, total, monthly, pay_url }] }.
//   status     { token }                    which companies have paid; also carries on the finish
//                                           (_shared/signupFinish.ts) if the webhook's run stopped half way.
//
// "Not sure" (4 Dec 2026): when the customer answered Not sure anywhere (needs_call, unsure), every
// company's deal, quote and activity note start with NEEDS A CALL and the questions, and a P1 task
// "Call ..." is made on the company for today, so staff see it.
// Add ons (4 Dec 2026): delivery apps and the customer app are monthly lines priced in priceOrder.
//
// Spam: reCAPTCHA when RECAPTCHA_SECRET_KEY is set, and at most 5 sign ups an hour from one address.
// Card payments need the account for the currency with cards saving on (cardsOn): until then (US today)
// the sign up is saved as "needs_contact" and the team calls the customer.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { adyenConfig, createPaymentLink } from "../_shared/adyen.ts";
import { invoiceReference } from "../_shared/adyenWebhook.ts";
import { shopperReferenceFor, cardsOn } from "../_shared/billingCards.ts";
import { lookupUsTax } from "../_shared/usTaxRate.ts";
import { usLineTaxRate } from "../_shared/usTax.js";
import { priceOrder, catalogueFor, companyKeyOf, round2 } from "../_shared/signupOrder.js";
import { validateStart, companyDetails, signupAllowed, siteMonthly, regionToday, callNote } from "../_shared/signupFlow.js";
import { finishSignup } from "../_shared/signupFinish.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-customer-ip",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const RETURN_URL = () => (Deno.env.get("SIGNUP_RETURN_URL") || "https://serv-os.app/signup/done").replace(/\/$/, "");
const TERMS_URL = () => Deno.env.get("SIGNUP_TERMS_URL") || "https://www.serv-os.app/legal";
const PRODUCT_COLS = "id, name, description, category, billing_type, signup_key, default_price, default_price_usd, active, image_url";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const action = String(body?.action || "");
  try {
    if (action === "catalogue") {
      const { data, error } = await db.from("products").select(PRODUCT_COLS).not("signup_key", "is", null).eq("active", true);
      if (error) throw new Error(error.message);
      return json({ ok: true, currency: body?.currency === "USD" ? "USD" : "GBP", products: catalogueFor(body?.currency, data || []) });
    }
    if (action === "status") return json(await status(String(body?.token || "")));
    if (action === "start") return await start(req, body);
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(`website-signup ${action}: ${(e as Error).message}`);
    return json({ error: "Something went wrong on our side. Please try again, or call us." }, 500);
  }
});

async function status(token: string) {
  if (!/^[a-f0-9]{32}$/.test(token)) return { error: "Not found" };
  const { data: row } = await db.from("website_signups").select("id, status, companies").eq("token", token).maybeSingle();
  if (!row) return { error: "Not found" };
  let current = row;
  const unpaidOrUnfinished = (row.companies || []).some((c: any) => !c.paid || !c.noted);
  if (row.status !== "finished" && unpaidOrUnfinished && (row.companies || []).length) {
    await finishSignup(db, row.id);
    const { data } = await db.from("website_signups").select("id, status, companies").eq("id", row.id).maybeSingle();
    if (data) current = data;
  }
  return {
    ok: true, status: current.status,
    companies: (current.companies || []).map((c: any) => ({
      key: c.key, name: c.name, total: c.total, currency: c.currency, paid: !!c.paid,
      pay_url: c.paid ? null : c.pay_url || null,
      sites: (c.sites || []).map((s: any) => ({ name: s.name, venue_code: s.venue_code || null })),
    })),
  };
}

async function start(req: Request, body: any) {
  // Spam first: nothing is read or written for a request that fails it.
  const rcSecret = Deno.env.get("RECAPTCHA_SECRET_KEY");
  if (rcSecret) {
    const r = await fetch("https://www.google.com/recaptcha/api/siteverify", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret: rcSecret, response: String(body?.recaptcha_token || "") }),
    });
    const rj = await r.json().catch(() => ({}));
    if (!rj.success) return json({ error: "The spam check failed. Please try again." }, 400);
  }

  const v = validateStart(body);
  if (!v.ok) return json({ error: v.error }, 422);
  const s = v.value;

  // The same sign up sent twice (a double click, a reload) is one sign up.
  const { data: again } = await db.from("website_signups").select("token, status").eq("request_id", s.request_id).maybeSingle();
  if (again) {
    if (again.status === "failed") return json({ error: "This sign up could not be finished. Please call us and we will sort it out." }, 409);
    return json({ ...(await status(again.token)), token: again.token });
  }

  // The website calls us server to server, so x-forwarded-for can be the website's own address:
  // it sends the customer's address as x-customer-ip, which we use first when present.
  const ip = (req.headers.get("x-customer-ip") || "").trim().slice(0, 64)
    || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null;
  if (ip) {
    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await db.from("website_signups").select("id", { count: "exact", head: true }).eq("ip", ip).gte("created_at", hourAgo);
    if (!signupAllowed(count)) return json({ error: "Too many sign ups from this connection. Please try again in an hour, or call us." }, 429);
  }

  // Prices come from the CRM, never from the website.
  const { data: products, error: pErr } = await db.from("products").select(PRODUCT_COLS).not("signup_key", "is", null);
  if (pErr) throw new Error(pErr.message);

  // Tax per company. UK: 20% VAT on everything. US: the state's rules at the company's first site.
  const today = regionToday(s.currency);
  const byKey: Record<string, any> = Object.fromEntries(s.sites.map((x: any) => [x.key, x]));
  const usTax: Record<string, any> = {};
  if (s.currency === "USD") {
    for (const site of s.sites) {
      const ck = companyKeyOf(site, byKey);
      if (!ck || usTax[ck]) continue;
      const t = await lookupUsTax(db, { address: site.address, city: site.city, zip: site.postcode });
      // Never guess low: a state where we charge tax whose rate we could not find stops the sign up.
      if (t.registered && t.rate_pct == null) {
        return json({ error: `We could not check the sales tax for ${site.name}. Check the street address, city and ZIP code, or call us.` }, 422);
      }
      usTax[ck] = t;
    }
  }
  const taxFor = (category: string, ck: string) => s.currency === "USD" ? usLineTaxRate(usTax[ck], category, today) : 20;

  const priced = priceOrder(s.currency, products || [], { finance: s.finance, sites: s.sites }, taxFor);
  if (!priced.ok) return json({ error: priced.error }, 422);

  const { data: row, error: rowErr } = await db.from("website_signups").insert({
    request_id: s.request_id, status: "started", currency: s.currency, email: s.owner.email, ip,
    payload: { start: s, priced },
  }).select("id, token").single();
  if (rowErr) {
    // Two copies of the same sign up raced: answer with the one that won.
    const { data: won } = await db.from("website_signups").select("token").eq("request_id", s.request_id).maybeSingle();
    if (won) return json({ ...(await status(won.token)), token: won.token });
    throw new Error(rowErr.message);
  }

  try {
    const takeCards = !!adyenConfig(s.currency) && cardsOn(s.currency);
    const contactId = await contactFor(s.owner);
    const companies: any[] = [];
    for (const co of priced.companies) {
      companies.push(await createCompany(s, co, contactId, row, takeCards, today));
      await db.from("website_signups").update({ companies, updated_at: new Date().toISOString() }).eq("id", row.id);
    }
    const payable = companies.every((c) => c.pay_url);
    const st = payable ? "awaiting_payment" : "needs_contact";
    await db.from("website_signups").update({ status: st, companies, updated_at: new Date().toISOString() }).eq("id", row.id);
    return json({
      ok: true, token: row.token, status: st,
      companies: companies.map((c) => ({
        key: c.key, name: c.name, total: c.total, monthly: c.monthly, currency: c.currency,
        pay_url: c.pay_url || null, to_confirm: c.to_confirm, financed: c.financed,
      })),
    });
  } catch (e) {
    await db.from("website_signups").update({ status: "failed", error: (e as Error).message.slice(0, 2000), updated_at: new Date().toISOString() }).eq("id", row.id);
    throw e;
  }
}

/** The person signing up: an existing contact with this email is reused, never changed. */
async function contactFor(o: any): Promise<string> {
  const { data: have } = await db.from("contacts").select("id").ilike("email", o.email).limit(1);
  if (have?.length) return have[0].id;
  const { data, error } = await db.from("contacts").insert({
    first_name: o.first_name, last_name: o.last_name, email: o.email, phone: o.phone,
    source: "website_signup", lead_status: "deal_created", became_lead_at: new Date().toISOString(),
  }).select("id").single();
  if (error) throw new Error(`contact: ${error.message}`);
  return data.id;
}

const must = (r: { data: any; error: any }, what: string) => {
  if (r.error || !r.data) throw new Error(`${what}: ${r.error?.message || "not saved"}`);
  return r.data;
};

async function createCompany(s: any, co: any, contactId: string, row: any, takeCards: boolean, today: string) {
  const d = companyDetails(s, co.key) || s.company;
  const country = s.currency === "USD" ? "US" : "GB";
  const ownerName = `${s.owner.first_name} ${s.owner.last_name}`;
  const call = callNote(s.needs_call, s.unsure);
  const company = must(await db.from("companies").insert({
    name: d.legal_name, address: d.address, city: d.city || null, postcode: d.postcode || null, country,
    website: d.website || null, email: s.owner.email, phone: s.owner.phone,
    source: "website_signup", lead_status: "deal_created", lead_source: "website", became_lead_at: new Date().toISOString(),
  }).select("id").single(), "company");
  await db.from("associations").insert({ from_type: "contact", from_id: contactId, to_type: "company", to_id: company.id, label: "primary_contact" });

  const sites: any[] = [];
  for (const key of co.siteKeys) {
    const site = s.sites.find((x: any) => x.key === key);
    const loc = must(await db.from("locations").insert({
      company_id: company.id, name: site.name, address: site.address, city: site.city || null,
      postcode: site.postcode, country, email: s.owner.email, phone: s.owner.phone,
      venue_type: site.venue_type || null, status: "prospect", lead_status: "deal_created",
      notes: `Website sign up. Menu: ${site.menu === "msm" ? "shared Multi site menu" : site.menu === "copy" ? "copy of another site's menu" : "its own menu"}.`,
    }).select("id").single(), `site ${site.name}`);
    await db.from("associations").insert({ from_type: "location", from_id: loc.id, to_type: "contact", to_id: contactId, label: "owner" });
    sites.push({
      key, name: site.name, location_id: loc.id, state: site.state, plan_key: site.plan_key, menu: site.menu,
      address_line: [site.address, site.city, site.state, site.postcode].filter(Boolean).join(", "),
      monthly: siteMonthly(co.lines, key),
    });
  }
  // One site: the money and the card belong to it. Several: to the company, so one card pays every site.
  const locationId = sites.length === 1 ? sites[0].location_id : null;

  const deal = must(await db.from("deals").insert({
    company_id: company.id, name: `${d.legal_name} · website sign up`, stage: "proposal_sent",
    value: co.first.total, currency: s.currency, source: "website",
    saas_arr: round2(co.monthly * 12), notes: [call, `Signed up on the website on ${today}.`].filter(Boolean).join("\n"),
  }).select("id").single(), "deal");
  await db.from("associations").insert([
    { from_type: "deal", from_id: deal.id, to_type: "contact", to_id: contactId, label: "primary_contact" },
    ...sites.map((x) => ({ from_type: "deal", from_id: deal.id, to_type: "location", to_id: x.location_id, label: "affected_location" })),
  ]);

  const fallbackAddons = co.lines.filter((l: any) => l.addon && l.fallback_price);
  const deliveryApps = s.sites.filter((x: any) => co.siteKeys.includes(x.key) && x.addons?.delivery_apps)
    .map((x: any) => `${x.name}: ${(x.delivery_apps || []).join(", ") || "apps not chosen"}`);
  const notes = [
    call,
    "Signed up on the website.",
    deliveryApps.length ? `Delivery apps wanted (UrbanPiper): ${deliveryApps.join("; ")}.` : "",
    fallbackAddons.length ? `Add on priced at the website's agreed price (no CRM product yet): ${fallbackAddons.map((l: any) => l.base_name).join(", ")}.` : "",
    co.financed > 0 ? `Hardware paid over time (${co.financed.toFixed(2)} ${s.currency}): an extra % on card payments until paid off. Not on today's invoice.` : "",
    co.toConfirm.length ? `Price to confirm (not charged): ${co.toConfirm.map((t: any) => `${t.qty} x ${t.name}`).join(", ")}.` : "",
  ].filter(Boolean).join("\n");
  const now = new Date().toISOString();
  const quote = must(await db.from("quotes").insert({
    deal_id: deal.id, company_id: company.id, contact_id: contactId, location_id: locationId,
    status: "signed", payment_terms: "pay_now", currency: s.currency,
    tax_rate: s.currency === "USD" ? 0 : 20,
    one_off_subtotal: co.first.subtotal, tax_amount: co.first.tax, one_off_total: co.first.total,
    recurring_arr: round2(co.monthly * 12), notes,
    terms: `Accepted on the website at sign up: ${TERMS_URL()}`,
    accepted_at: now, signed_at: now, signed_by_name: ownerName, signer_ip: row.ip || null,
  }).select("id, quote_number").single(), "quote");
  const qLines = co.lines.map((l: any, i: number) => ({
    quote_id: quote.id, product_id: l.product_id, name: l.financed ? `${l.name} (paid over time)` : l.name,
    description: l.description, category: l.category, billing_type: l.billing_type,
    qty: l.qty, unit_price: l.unit_price, discount: 0, line_total: round2(l.qty * l.unit_price), sort: i, tax_rate: l.tax_rate,
  }));
  if (qLines.length) {
    const { error } = await db.from("quote_line_items").insert(qLines);
    if (error) throw new Error(`quote lines: ${error.message}`);
  }

  // Today's invoice: each site's first month, the set up and the hardware (unless paid over time).
  const todayLines = co.lines.filter((l: any) => !l.financed);
  const invoice = must(await db.from("invoices").insert({
    quote_id: quote.id, company_id: company.id, location_id: locationId, contact_id: contactId,
    status: "sent", issue_date: today, due_date: dueIn7(today), currency: s.currency,
    tax_rate: s.currency === "USD" ? 0 : 20,
    subtotal: co.first.subtotal, tax_amount: co.first.tax, total: co.first.total,
    email_to: s.owner.email, notes: `Website sign up, quote Q-${quote.quote_number}.`,
  }).select("id, invoice_number, public_token").single(), "invoice");
  if (todayLines.length) {
    const { error } = await db.from("invoice_line_items").insert(todayLines.map((l: any, i: number) => ({
      invoice_id: invoice.id, name: l.billing_type === "monthly" ? `${l.name} (first month)` : l.name,
      description: l.description, qty: l.qty, unit_price: l.unit_price, tax_rate: l.tax_rate, sort: i,
    })));
    if (error) throw new Error(`invoice lines: ${error.message}`);
  }

  let payUrl: string | null = null;
  if (takeCards && co.first.total > 0) {
    const cfg = adyenConfig(s.currency)!;
    const link = await createPaymentLink(cfg, {
      amount: co.first.total, currency: s.currency,
      reference: invoiceReference(invoice.id),
      description: `ServOS sign up · ${d.legal_name}`,
      shopperEmail: s.owner.email,
      countryCode: country, shopperLocale: s.currency === "USD" ? "en-US" : "en-GB",
      returnUrl: `${RETURN_URL()}?s=${row.token}`,
      expiresInDays: 7,
      metadata: { signup_id: String(row.id), quote_id: String(quote.id) },
      // Saved for the monthly bills, under the owner the monthly invoices carry (billingCards.ts).
      storeCardFor: shopperReferenceFor(company.id, locationId),
    });
    payUrl = link?.url || null;
    await db.from("invoices").update({ adyen_link_id: link?.id || null }).eq("id", invoice.id);
    await db.from("quotes").update({ adyen_link_id: link?.id || null }).eq("id", quote.id);
  }

  await db.from("crm_activities").insert({
    type: "note", subject_type: "company", subject_id: company.id, contact_id: contactId, is_internal: true,
    subject: call ? "Signed up on the website: needs a call" : "Signed up on the website",
    body: `${ownerName} signed up ${sites.length} site${sites.length > 1 ? "s" : ""} (${sites.map((x) => x.name).join(", ")}). `
      + `Today ${co.first.total.toFixed(2)} ${s.currency}, then ${co.monthly.toFixed(2)} a month. `
      + (payUrl ? "Waiting for the card payment." : "Card payments are not open for this currency yet: call them to take payment.")
      + (notes.split("\n").filter((x: string) => x !== "Signed up on the website.").length ? `\n${notes.split("\n").filter((x: string) => x !== "Signed up on the website.").join("\n")}` : ""),
    channel_metadata: { kind: "website_signup", signup_id: row.id, needs_call: !!call, unsure: s.unsure || [] },
  });
  if (call) {
    // A task staff see in their list. Never stops the sign up if it cannot be made.
    const { error: tErr } = await db.from("tasks").insert({
      title: `Call ${ownerName} (${d.legal_name}): website sign up`.slice(0, 120),
      description: `${call}\nThey signed up on the website on ${today}. Talk the Not sure answers through with them.`,
      priority: "P1", status: "todo", subject_type: "company", subject_id: company.id, due_date: today,
    });
    if (tErr) console.error(`website-signup call task: ${tErr.message}`);
  }

  return {
    key: co.key, name: d.legal_name, currency: s.currency,
    company_id: company.id, contact_id: contactId, deal_id: deal.id, quote_id: quote.id, invoice_id: invoice.id,
    total: co.first.total, monthly: co.monthly, financed: co.financed, to_confirm: co.toConfirm,
    pay_url: payUrl, sites,
    monthly_lines: co.lines.filter((l: any) => l.billing_type === "monthly").map((l: any) => ({
      site_key: l.site_key, name: l.name, base_name: l.base_name, description: l.description,
      qty: l.qty, unit_price: l.unit_price, tax_rate: l.tax_rate,
    })),
    paid: false, steps: {},
  };
}

/** The pay link lasts 7 days, so the invoice is due then too. */
function dueIn7(today: string) {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
}
