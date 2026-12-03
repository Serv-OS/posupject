// Website sign up (stage 3, 3 Dec 2026): what happens once a company's first payment is in.
//
// Called by the Adyen webhook when a sign up invoice is paid, and again by the website's
// "status" check while the customer waits on the thank you page, so a finish that stopped
// half way (a timeout, an email that failed) carries on the next time. Every step is written
// down on the sign up's own row when it is done, and only a step not yet done runs again.
// One finish at a time per sign up (finishing_at claim, stale after 5 minutes).
//
// For each company that has paid:
//   1. won      the quote is won, the deal closed won, the onboarding made (execute_quote)
//   2. receipt  the paid invoice is emailed to the customer
//   3. servos   the ServOS account and sites are made (ServOS signup-provision); the venue
//               code (SV-...) and the ServOS location id are written onto each CRM site
//   4. billing  one monthly schedule per site, charged to the saved card from next month
//   5. packs    one onboarding pack per site, pre-filled from the sign up, emailed
// Then the plans are sent to ServOS (syncServosPlans) so each site's plan and fee show there.

import { invoiceEmailHtml, sendInvoiceEmail, balanceDue } from "./invoiceEmail.ts";
import { invoiceSeller } from "./region.ts";
import { customerUrl } from "./customerUrl.ts";
import { syncServosPlans } from "./servosPlan.ts";
import { SERVOS_PLAN } from "./signupOrder.js";
import { siteTimezone, nextBill, regionToday, packAnswers, companyDetails } from "./signupFlow.js";

const STEPS = ["won", "receipt", "servos", "billing", "packs"] as const;
const newToken = () => crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
const esc = (s: unknown) => String(s ?? "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]!));
const SERVOS_SIGNUP_URL = () => Deno.env.get("SERVOS_SIGNUP_URL") || "https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/signup-provision";

/** The webhook's door: the sign up this invoice belongs to, if any, is finished as far as it can be. Never throws. */
export async function finishSignupForInvoice(supabase: any, invoiceId: string) {
  try {
    const { data } = await supabase.from("website_signups").select("id")
      .contains("companies", JSON.stringify([{ invoice_id: invoiceId }])).limit(1);
    if (!data?.length) return null;
    return await finishSignup(supabase, data[0].id);
  } catch (e) {
    console.error(`signup finish for invoice ${invoiceId}: ${(e as Error).message}`);
    return null;
  }
}

/** Run every step not yet done for every company that has paid. Never throws. */
export async function finishSignup(supabase: any, signupId: string): Promise<{ ok: boolean; status?: string; busy?: boolean; error?: string }> {
  const stale = new Date(Date.now() - 5 * 60_000).toISOString();
  const { data: claimed, error: claimErr } = await supabase.from("website_signups")
    .update({ finishing_at: new Date().toISOString() })
    .eq("id", signupId).neq("status", "finished")
    .or(`finishing_at.is.null,finishing_at.lt.${stale}`)
    .select("*");
  if (claimErr) return { ok: false, error: claimErr.message };
  const row = claimed?.[0];
  if (!row) return { ok: true, busy: true };

  const errors: string[] = [];
  const companies: any[] = Array.isArray(row.companies) ? row.companies.map((c: any) => ({ ...c, steps: { ...(c.steps || {}) } })) : [];
  const start = row.payload?.start || {};
  const owner = start.owner || {};
  let orgId: string | null = row.servos_org_id || null;
  let provisioned = false;

  const save = async (extra: Record<string, unknown> = {}) => {
    const { error } = await supabase.from("website_signups")
      .update({ companies, servos_org_id: orgId, updated_at: new Date().toISOString(), ...extra }).eq("id", row.id);
    if (error) console.error(`signup ${row.id}: progress not saved: ${error.message}`);
  };

  try {
    for (const c of companies) {
      if (!c.paid) {
        const { data: inv } = await supabase.from("invoices").select("*").eq("id", c.invoice_id).maybeSingle();
        if (!inv || !(String(inv.status) === "paid" || balanceDue(inv) <= 0)) continue;
        c.paid = true;
        c.paid_at = new Date().toISOString();
        await save();
      }
      const step = async (name: typeof STEPS[number], fn: () => Promise<void>) => {
        if (c.steps[name]) return;
        try {
          await fn();
          c.steps[name] = new Date().toISOString();
          await save();
        } catch (e) {
          errors.push(`${c.name}: ${name}: ${(e as Error).message}`);
          console.error(`signup ${row.id} ${c.name}: ${name} failed: ${(e as Error).message}`);
        }
      };

      await step("won", async () => {
        const { error } = await supabase.rpc("execute_quote", { p_quote_id: c.quote_id });
        if (error) throw new Error(error.message);
        await supabase.from("companies").update({ lead_status: "customer", became_customer_at: new Date().toISOString() }).eq("id", c.company_id);
        await supabase.from("locations").update({ status: "onboarding", lead_status: "customer" }).in("id", c.sites.map((s: any) => s.location_id));
      });

      await step("receipt", async () => {
        const { data: inv } = await supabase.from("invoices").select("*").eq("id", c.invoice_id).single();
        const { data: seller } = await invoiceSeller(supabase, inv.currency);
        const { subject, html } = invoiceEmailHtml(inv, seller || {}, `${customerUrl()}/i/${inv.public_token}`, { paid: true });
        await sendInvoiceEmail(supabase, owner.email, subject, html);
        await supabase.from("invoices").update({ sent_at: new Date().toISOString(), email_to: owner.email }).eq("id", inv.id);
      });

      await step("servos", async () => {
        const secret = Deno.env.get("CRM_BILLING_SECRET") || "";
        if (!secret) throw new Error("CRM_BILLING_SECRET is not set");
        const mainName = companies.find((x) => x.key === "main")?.name || c.name;
        const body = {
          request_id: `web-${row.id}-${c.key.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 80),
          org: orgId ? { id: orgId } : { name: mainName },
          owner: { email: owner.email, full_name: `${owner.first_name || ""} ${owner.last_name || ""}`.trim() },
          sites: c.sites.map((s: any) => ({
            key: s.key, name: s.name, address: s.address_line,
            currency: row.currency, timezone: siteTimezone(row.currency, s.state),
            plan: SERVOS_PLAN[s.plan_key as keyof typeof SERVOS_PLAN], monthly_fee: s.monthly,
          })),
        };
        const res = await fetch(SERVOS_SIGNUP_URL(), {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-servos-billing-secret": secret },
          body: JSON.stringify(body),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j?.ok) throw new Error(j?.error || `ServOS answered ${res.status}`);
        orgId = j.org_id || orgId;
        for (const made of j.sites || []) {
          const s = c.sites.find((x: any) => x.key === made.key);
          if (!s) continue;
          s.venue_code = made.venue_code || null;
          s.pos_location_id = made.location_id || null;
          const { error } = await supabase.from("locations")
            .update({ venue_code: s.venue_code, pos_location_id: s.pos_location_id }).eq("id", s.location_id);
          if (error) throw new Error(`venue code not written on ${s.name}: ${error.message}`);
        }
        provisioned = true;
      });

      await step("billing", async () => {
        const today = regionToday(row.currency);
        const { next_run, day_of_month } = nextBill(today);
        let first = true;
        for (const s of c.sites) {
          const { data: have } = await supabase.from("recurring_invoices").select("id")
            .eq("location_id", s.location_id).eq("active", true).eq("source", "website_signup").limit(1);
          if (have?.length) { first = false; continue; }
          const lines = (c.monthly_lines || []).filter((l: any) => l.site_key === s.key)
            .map((l: any) => ({ name: l.base_name || l.name, description: l.description, qty: l.qty, unit_price: l.unit_price, tax_rate: l.tax_rate }));
          if (!lines.length) continue;
          // The first site carries the quote, so the go live trigger sees billing has started and makes no second schedule.
          const { data: carrying } = await supabase.from("recurring_invoices").select("id")
            .eq("quote_id", c.quote_id).eq("frequency", "monthly").eq("active", true).limit(1);
          const { error } = await supabase.from("recurring_invoices").insert({
            label: `Software · ${c.name}${c.sites.length > 1 ? ` (${s.name})` : ""}`,
            company_id: c.company_id, location_id: s.location_id, contact_id: c.contact_id,
            email_to: owner.email, frequency: "monthly", day_of_month, next_run, due_days: 14,
            tax_rate: Number(lines[0].tax_rate) || 0, lines,
            notes: `Started by the website sign up on ${today}. The first month was paid at sign up.`,
            auto_send: true, active: true, currency: row.currency,
            quote_id: first && !carrying?.length ? c.quote_id : null,
            source: "website_signup", autopay: true,
          });
          if (error) throw new Error(`monthly billing for ${s.name}: ${error.message}`);
          first = false;
        }
      });

      await step("packs", async () => {
        const co = companyDetails(start, c.key) || {};
        const { data: ob } = await supabase.from("onboardings").select("id").eq("deal_id", c.deal_id).limit(1);
        for (const s of c.sites) {
          const { data: have } = await supabase.from("onboarding_form_requests").select("id").eq("location_id", s.location_id).limit(1);
          if (have?.length) continue;
          const siteIn = (start.sites || []).find((x: any) => x.key === s.key) || { name: s.name };
          const token = newToken();
          const { error } = await supabase.from("onboarding_form_requests").insert({
            onboarding_id: ob?.[0]?.id || null, location_id: s.location_id, company_id: c.company_id, contact_id: c.contact_id,
            token, sent_to: owner.email, answers: packAnswers(co, siteIn, owner, row.currency),
          });
          if (error) throw new Error(`pack for ${s.name}: ${error.message}`);
          const link = `${customerUrl()}/onboarding/${token}`;
          await sendInvoiceEmail(supabase, owner.email, `Your onboarding pack for ${s.name}`, packEmail(owner.first_name, s.name, link, row.currency));
          await supabase.from("onboarding_form_requests").update({ sent_at: new Date().toISOString() }).eq("token", token);
        }
      });

      if (STEPS.every((n) => c.steps[n]) && !c.noted) {
        await supabase.from("crm_activities").insert({
          type: "note", subject_type: "company", subject_id: c.company_id, contact_id: c.contact_id, is_internal: true,
          subject: "Website sign up paid",
          body: `Paid on the website. ServOS account made (${c.sites.map((s: any) => `${s.name} ${s.venue_code || ""}`.trim()).join(", ")}), monthly billing set up, onboarding pack${c.sites.length > 1 ? "s" : ""} sent to ${owner.email}.`,
          channel_metadata: { kind: "website_signup", signup_id: row.id },
        });
        c.noted = true;
      }
    }

    if (provisioned) {
      const r = await syncServosPlans(supabase);
      if (!r.ok) errors.push(`plans to ServOS: ${r.error}`);
    }
  } catch (e) {
    errors.push((e as Error).message);
  }

  const allDone = companies.length > 0 && companies.every((c) => c.paid && STEPS.every((n) => c.steps[n]));
  const anyPaid = companies.some((c) => c.paid);
  const status = allDone ? "finished" : anyPaid ? "paid" : row.status;
  await save({
    status, finishing_at: null, error: errors.length ? errors.join(" | ").slice(0, 2000) : null,
    ...(allDone ? { finished_at: new Date().toISOString() } : {}),
  });
  return { ok: errors.length === 0, status, ...(errors.length ? { error: errors.join(" | ") } : {}) };
}

function packEmail(firstName: string, venue: string, link: string, _currency: string) {
  return `
  <div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;color:#0f1211">
    <p style="font-size:15px">Hi ${esc(firstName || "there")},</p>
    <p style="font-size:15px;line-height:1.55">Welcome to ServOS. Your payment is in and your account for <strong>${esc(venue)}</strong> is ready.
      You will get a separate email to set your Back Office password.</p>
    <p style="font-size:15px;line-height:1.55">To set up your new POS, we need a few more details. We have filled in what you told us when you signed up,
      so you only need to fill the gaps: your menu, your staff, how your kitchen tickets print, and your bank and ID details for card payments.</p>
    <p style="margin:26px 0"><a href="${link}" style="background:#15C26A;color:#06130C;padding:13px 26px;border-radius:10px;text-decoration:none;font-weight:700;font-size:15px;display:inline-block">Complete your onboarding pack</a></p>
    <p style="font-size:13px;color:#5e665e;line-height:1.5">It saves as you go, so you can stop and come back. We only ever ask for bank or ID details inside this secure page, never by email.</p>
    <p style="font-size:13px;color:#5e665e">Thanks,<br>The ServOS team</p>
    <p style="font-size:11px;color:#8c938c;margin-top:22px">If the button does not work, paste this into your browser:<br>${link}</p>
  </div>`;
}
