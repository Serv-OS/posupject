// Recurring invoice generator. Called by pg_cron. Two passes, deliberately split:
//   1. GENERATE — for every active schedule whose next_run is due in its own
//      region's day: create the invoice from the template lines and advance
//      next_run. Cheap: no PDF, no email.
//   2. SEND — email at most ONE recurring draft per invocation (PDF included).
// They are split because building a PDF costs more CPU than an edge function
// gets for an entire invocation. Doing it inline killed the worker partway
// through pass 1, so the remaining schedules were never even CREATED — the
// month's invoices dribbled out one a day instead of going out together.
// Idempotent: next_run moves forward after generation, so repeat calls no-op.
// Deployed --no-verify-jwt (cron has no JWT); uses the service role internally.

import { syncServosPlans } from "../_shared/servosPlan.ts";
import { lookupUsTax } from "../_shared/usTaxRate.ts";
import { taxCategory, usLineTaxRate } from "../_shared/usTax.js";
import { customerUrl } from "../_shared/customerUrl.ts";
import { invoiceSeller } from "../_shared/region.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { invoiceEmailHtml, sendInvoiceEmail, moneyFor, taxLabelFor, dateLocaleFor, balanceDue, amountAllocated } from "../_shared/invoiceEmail.ts";
import { buildInvoicePdfBytes } from "../_shared/invoicePdf.ts";
import { adyenConfig, chargeStoredCard } from "../_shared/adyen.ts";
import { invoiceReference } from "../_shared/adyenWebhook.ts";
import { cardForInvoice, cardLabel, nextAttemptDate, cardsOn } from "../_shared/billingCards.ts";
import { groupRun } from "../_shared/hallBilling.ts";

// "Today" in a named timezone. The cron fires at 06:00 UTC, which is still
// YESTERDAY evening on the US west coast — a USD schedule dated by UTC would
// issue and advance a day early. GBP schedules keep London's calendar.
function todayIn(tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
function addDaysIso(iso: string, days: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

// Next occurrence: advance by the frequency, clamped to day_of_month (1-28).
function advance(fromIso: string, frequency: string, dayOfMonth: number): string {
  const d = new Date(fromIso + "T00:00:00Z");
  const months = frequency === "annual" ? 12 : frequency === "quarterly" ? 3 : 1;
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, Math.min(dayOfMonth, 28)));
  return next.toISOString().slice(0, 10);
}

// Advance to the first occurrence AFTER today.
//
// Stepping a single period was the bug behind duplicate invoices: a schedule
// that had fallen behind (next_run 1 Jul, today 3 Aug) advanced only to 1 Aug,
// which is still due — so the daily cron billed it again the next morning, and
// the next, until it caught up. One invoice per day instead of per month.
function advancePastToday(fromIso: string, frequency: string, dayOfMonth: number, todayIso: string): string {
  let next = advance(fromIso, frequency, dayOfMonth);
  for (let i = 0; i < 120 && next <= todayIso; i++) {
    next = advance(next, frequency, dayOfMonth);
  }
  return next;
}

// A unit can go live (and its lines join the schedule) while this run is
// billing. Save the schedule's lines as they are NOW, with the first bill
// marked only on the lines this run billed, so a unit added meanwhile is kept.
async function freshGroupLines(supabase: any, id: string, saved: any[]): Promise<any[]> {
  const key = (l: any) => [l?.quote_id || "", l?.unit_location_id || "", l?.name || "", l?.starts_on || ""].join("|");
  const billed = new Set(saved.filter((l) => l?.billed_once).map(key));
  const { data } = await supabase.from("recurring_invoices").select("lines").eq("id", id).maybeSingle();
  const now = Array.isArray(data?.lines) ? data.lines : saved;
  return now.map((l: any) => (billed.has(key(l)) ? { ...l, billed_once: true } : l));
}

serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  try {
    // Latest calendar wins for the DUE query (a schedule is picked up when it
    // is due anywhere we trade); each schedule then dates its invoice in its
    // own region's day below.
    const todayLondon = todayIn("Europe/London");
    const todayPacific = todayIn("America/Los_Angeles");
    const todayIso = todayLondon > todayPacific ? todayLondon : todayPacific;
    const { data: due } = await supabase.from("recurring_invoices")
      .select("*").eq("active", true).lte("next_run", todayIso);

    const results: any[] = [];
    for (const sched of (due || [])) {
      try {
        let lines = Array.isArray(sched.lines) ? sched.lines : [];
        const currency = sched.currency || "GBP";
        const schedToday = currency === "USD" ? todayPacific : todayLondon;

        // The due query used the LATER calendar, which over-fetches by up to a
        // day for USD schedules (06:00 UTC is still yesterday evening on the
        // west coast). Each schedule only bills once its own region reaches
        // the date — otherwise every USD invoice would be issued and dated a
        // day early, forever.
        if (sched.next_run > schedToday) {
          results.push({ schedule: sched.id, skipped: `not yet ${sched.next_run} in ${currency === "USD" ? "US" : "UK"} time` });
          continue;
        }
        const dueDate = addDaysIso(schedToday, Number(sched.due_days) || 14);

        // A food hall's one schedule: each unit's lines from its own go live,
        // a part period where it starts or stops (_shared/hallBilling.ts).
        // The lines saved back remember which have had their first bill.
        let groupSaved: any[] | null = null;
        if (sched.is_group) {
          const run = groupRun(lines, sched.next_run, sched.frequency, sched.day_of_month);
          lines = run.bill;
          groupSaved = run.saved;
          if (!lines.length) {
            await supabase.from("recurring_invoices").update({
              next_run: advancePastToday(sched.next_run, sched.frequency, sched.day_of_month, todayIso),
              last_run_at: new Date().toISOString(), lines: await freshGroupLines(supabase, sched.id, groupSaved),
            }).eq("id", sched.id);
            results.push({ schedule: sched.id, skipped: "food hall: no unit billed this period" });
            continue;
          }
        }

        // US sales tax is rechecked on every bill (2 Dec 2026): the site's rate
        // today and the state's rule in force on the invoice date, so a law
        // change (California taxes software from 1 Jan 2027) or a new local rate
        // reaches the next bill on its own. If the lookup fails, the lines keep
        // the rate they were saved with and the result says so.
        let taxNote: string | null = null;
        if (currency === "USD" && sched.location_id && lines.length) {
          const tax = await lookupUsTax(supabase, { location_id: sched.location_id });
          if (tax.state && !(tax.registered && tax.rate_pct == null)) {
            const ids = [...new Set(lines.map((l: any) => l.product_id).filter(Boolean))];
            const { data: prods } = ids.length ? await supabase.from("products").select("id, category").in("id", ids) : { data: [] };
            lines = lines.map((l: any) => ({ ...l, tax_rate: usLineTaxRate(tax, taxCategory(l, prods || []), schedToday) }));
          } else if (tax.state) {
            taxNote = `tax lookup failed, kept saved rates: ${tax.error || "no rate"}`;
          }
        }
        const subtotal = lines.reduce((s: number, l: any) => s + (Number(l.qty) || 1) * (Number(l.unit_price) || 0), 0);
        const taxAmount = lines.reduce((s: number, l: any) =>
          s + (Number(l.qty) || 1) * (Number(l.unit_price) || 0) * (Number(l.tax_rate ?? sched.tax_rate) || 0) / 100, 0);
        const total = subtotal + taxAmount;

        const { data: inv, error: invErr } = await supabase.from("invoices").insert({
          company_id: sched.company_id, location_id: sched.location_id, contact_id: sched.contact_id,
          currency,
          recurring_id: sched.id, status: "draft", issue_date: schedToday, due_date: dueDate,
          recurring_period: sched.next_run,   // unique per schedule — the DB rejects a repeat
          tax_rate: sched.tax_rate, subtotal, tax_amount: taxAmount, total,
          terms: sched.terms, notes: sched.notes, email_to: sched.email_to,
          created_by: sched.created_by,
        }).select().single();
        if (invErr) {
          // 23505 = the one-per-period guard. Someone/something already billed
          // this occurrence, so skip it and move the schedule on.
          if ((invErr as any).code === "23505") {
            await supabase.from("recurring_invoices").update({
              next_run: advancePastToday(sched.next_run, sched.frequency, sched.day_of_month, todayIso),
              last_run_at: new Date().toISOString(),
            }).eq("id", sched.id);
            results.push({ schedule: sched.id, skipped: "already invoiced for this period" });
            continue;
          }
          throw invErr;
        }

        if (lines.length) {
          await supabase.from("invoice_line_items").insert(lines.map((l: any, i: number) => ({
            invoice_id: inv.id, name: l.name || "Item", description: l.description || null,
            qty: Number(l.qty) || 1, unit_price: Number(l.unit_price) || 0,
            tax_rate: Number(l.tax_rate ?? sched.tax_rate) || 0, sort: i,
            unit_location_id: l.unit_location_id || null,
          })));
        }

        // Generation stops here on purpose — no PDF, no email. Building the PDF
        // costs more CPU than this worker gets for the whole invocation, so
        // sending inline meant schedule #2 onwards was never even created.
        // Everything due gets an invoice, dated in its own region's day; the
        // capped send pass below then works through them.

        // Advance the schedule so repeat runs don't duplicate
        await supabase.from("recurring_invoices").update({
          next_run: advancePastToday(sched.next_run, sched.frequency, sched.day_of_month, todayIso),
          last_run_at: new Date().toISOString(),
          ...(groupSaved ? { lines: await freshGroupLines(supabase, sched.id, groupSaved) } : {}),
        }).eq("id", sched.id);

        results.push({ schedule: sched.id, invoice: inv.invoice_number, currency, ...(taxNote ? { taxNote } : {}) });
      } catch (e) {
        results.push({ schedule: sched.id, error: (e as Error).message });
      }
    }
    // ── Pass 2: send, one at a time ───────────────────────────────────────
    // Every due invoice now EXISTS and is dated correctly, which is the part
    // that must never slip. Emailing is what costs CPU (the PDF), so it is
    // capped and whatever is left waits for the next run rather than killing
    // this one. ONE, not two: WORKER_RESOURCE_LIMIT on the catch-up run proved
    // two PDFs in a single invocation still exhaust the worker.
    const SEND_PER_RUN = 1;
    const sends: any[] = [];
    try {
      const { data: pending } = await supabase.from("invoices")
        .select("*, recurring:recurring_invoices!inner(auto_send, email_to, contact_id, autopay)")
        .eq("status", "draft").not("recurring_id", "is", null).is("sent_at", null)
        .order("invoice_number", { ascending: true }).limit(SEND_PER_RUN * 4);

      for (const inv of (pending || [])) {
        if (sends.length >= SEND_PER_RUN) break;
        const sched: any = (inv as any).recurring;
        if (!sched?.auto_send) continue;
        // Never ask for money a credit note, or credit applied from another
        // invoice's credit note, has already cancelled out. The database only
        // credits sent, viewed or paid invoices and only applies credit to
        // sent or viewed ones, so a draft here should never carry either; this
        // keeps it that way if one ever does. balanceDue takes both off. A
        // zero-total draft with no credit still goes out as it always has.
        const anyCredit = Number((inv as any).amount_credited || 0) > 0 || amountAllocated(inv) > 0;
        if (anyCredit && balanceDue(inv) <= 0) continue;
        let recipient = (sched.email_to || "").trim();
        if (!recipient && sched.contact_id) {
          const { data: c } = await supabase.from("contacts").select("email").eq("id", sched.contact_id).maybeSingle();
          recipient = c?.email || "";
        }
        if (!recipient) continue;               // stays a draft for a human to send
        try {
          // The INVOICE's own currency drives money, tax wording and dates, so a
          // USD invoice picked up on a later pass still reads as dollars and
          // 'Sales tax' — the schedule that made it isn't consulted again.
          const currency = (inv as any).currency || "GBP";
          const { data: lines } = await supabase.from("invoice_line_items").select("*").eq("invoice_id", inv.id).order("sort");
          const { data: seller } = await invoiceSeller(supabase, currency);
          const appUrl = customerUrl();
          // A saved card that will pay this: the email says so (the charge
          // pass below takes it straight after the invoice is sent).
          const autopayCard = sched.autopay && cardsOn(inv.currency || "GBP") && adyenConfig(inv.currency || "GBP") ? await cardForInvoice(supabase, inv) : null;
          const { subject, html } = invoiceEmailHtml(inv, seller || {}, `${appUrl}/i/${inv.public_token}`,
            { autopayCard: autopayCard ? cardLabel(autopayCard) : undefined,
              savesCard: !autopayCard && !!sched.autopay && cardsOn(inv.currency || "GBP") && !!adyenConfig(inv.currency || "GBP") && !!inv.company_id });

          // Bill-to parties for the PDF (contact is the customer; company/location shown when linked).
          const [{ data: contact }, { data: company }, { data: location }] = await Promise.all([
            inv.contact_id ? supabase.from("contacts").select("first_name, last_name, email").eq("id", inv.contact_id).maybeSingle() : Promise.resolve({ data: null }),
            inv.company_id ? supabase.from("companies").select("name").eq("id", inv.company_id).maybeSingle() : Promise.resolve({ data: null }),
            inv.location_id ? supabase.from("locations").select("name").eq("id", inv.location_id).maybeSingle() : Promise.resolve({ data: null }),
          ]);
          const contactName = contact ? [(contact as any).first_name, (contact as any).last_name].filter(Boolean).join(" ") : "";
          const pdfBytes = await buildInvoicePdfBytes({
            inv: { ...inv, terms: (inv as any).terms || (seller as any)?.invoice_terms || null }, lines: lines || [],
            totals: { subtotal: inv.subtotal, tax: inv.tax_amount, total: inv.total },
            // logo_data is the pre-encoded logo: the fetch+base64 of logo_url on
            // every build was the dominant CPU cost. logo_url stays the fallback.
            seller: { name: (seller as any)?.business_name, email: (seller as any)?.business_email, phone: (seller as any)?.business_phone, accent: (seller as any)?.quote_accent, logo_url: (seller as any)?.logo_url, logo_data: (seller as any)?.logo_pdf_data, address: (seller as any)?.business_address, footer: (seller as any)?.invoice_footer },
            billTo: { companyName: (company as any)?.name || "", contactName, contactEmail: recipient, locationName: (location as any)?.name || "" },
            fmt: moneyFor(currency),
            // The emailed PDF used the builder's defaults ('Tax', en-US) while
            // the in-app PDF of the same invoice said 'VAT' — both now follow
            // the invoice's currency.
            taxLabel: taxLabelFor(currency),
            dateLocale: dateLocaleFor(currency),
          });

          await sendInvoiceEmail(supabase, recipient, subject, html, { filename: `INV-${inv.invoice_number}.pdf`, bytes: pdfBytes });
          await supabase.from("invoices").update({ status: "sent", sent_at: new Date().toISOString(), email_to: recipient }).eq("id", inv.id);
          sends.push({ invoice: inv.invoice_number, to: recipient, currency, sent: true });
        } catch (e) {
          // Leave it a draft: the next run retries it, and a human can send it.
          sends.push({ invoice: inv.invoice_number, sent: false, error: (e as Error).message });
        }
      }
    } catch (e) {
      sends.push({ error: (e as Error).message });
    }

    // ── Pass 3: charge saved cards ─────────────────────────────────────────
    const charges = await chargePass(supabase, todayLondon, todayPacific);

    // ── Pass 4: each venue's plan to ServOS (never fails the run) ─────────
    const plans = await syncServosPlans(supabase);
    if (!plans.ok) console.error(`invoice-recurring: plan sync: ${plans.error}`);

    return json({ generated: results.length, results, sent: sends.length, sends, charged: charges.length, charges, plans });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});

// ── Autopay ─────────────────────────────────────────────────────────────────
// A sent recurring invoice is charged to the saved card for its company or
// location (billingCards.ts) once, on the billing run after it goes out. A
// decline is tried again on day 3 and day 7 (MAX_ATTEMPTS in all), and the
// customer is emailed each time with the pay link. Adyen's AUTHORISATION
// webhook records the payment exactly like a pay-link payment, because the
// reference is the same inv-<id>.
//
// Never twice: an invoice is claimed with a conditional update before Adyen is
// called (a second run that overlaps finds it no longer matches), and the
// Adyen idempotency key is per invoice per attempt.
const CHARGES_PER_RUN = 10;

async function chargePass(supabase: any, todayLondon: string, todayPacific: string) {
  const out: any[] = [];
  if (!adyenConfig() || !cardsOn()) return out;
  const latest = todayLondon > todayPacific ? todayLondon : todayPacific;
  // A run that died between claiming and hearing back from Adyen leaves
  // "charging". After an hour it is picked up again with the SAME attempt
  // number, so the same idempotency key: Adyen replays its first answer
  // instead of charging again.
  const stale = new Date(Date.now() - 3600_000).toISOString();
  const { data: rows, error } = await supabase.from("invoices")
    .select("*, recurring:recurring_invoices!inner(autopay)")
    .not("recurring_id", "is", null).in("status", ["sent", "viewed"])
    .or(`autopay_status.is.null,and(autopay_status.eq.refused,autopay_next_at.lte.${latest}),and(autopay_status.eq.charging,updated_at.lt.${stale})`)
    .order("invoice_number", { ascending: true }).limit(CHARGES_PER_RUN);
  if (error) return [{ error: error.message }];

  for (const inv of rows || []) {
    const today = (inv.currency || "GBP") === "USD" ? todayPacific : todayLondon;
    const was = inv.autopay_status;
    if (was === "refused" && inv.autopay_next_at > today) continue;   // not yet in its own region
    const claim = (patch: Record<string, unknown>) => {
      let q = supabase.from("invoices").update(patch).eq("id", inv.id);
      q = was === null ? q.is("autopay_status", null) : q.eq("autopay_status", was).eq("autopay_attempts", inv.autopay_attempts);
      return q.select("id");
    };
    try {
      if (!inv.recurring?.autopay) { await claim({ autopay_status: "off" }); continue; }
      // Free of charge sites are never charged, whatever their invoices say.
      if (inv.location_id) {
        const { data: loc } = await supabase.from("locations").select("billing_exempt").eq("id", inv.location_id).maybeSingle();
        if (loc?.billing_exempt) { await claim({ autopay_status: "off", autopay_error: "free of charge site" }); continue; }
      }
      const card = await cardForInvoice(supabase, inv);
      if (!card) { await claim({ autopay_status: "no_card" }); continue; }
      // The customer agreed to future invoices. One issued before the card was
      // saved is paid the normal way, never swept onto the new card.
      if (String(inv.issue_date || "") < String(card.created_at || "").slice(0, 10)) {
        await claim({ autopay_status: "off", autopay_error: "issued before the card was saved" });
        continue;
      }
      const amount = balanceDue(inv);
      if (amount <= 0) { await claim({ autopay_status: "off", autopay_error: "nothing left to pay" }); continue; }

      const attempt = (Number(inv.autopay_attempts) || 0) + 1;
      const { data: got } = await claim({ autopay_status: "charging", autopay_card_id: card.id });
      if (!got?.length) continue;                   // another run has it

      let res: any = null, failure = "";
      try {
        // The card lives on the account for this currency (UK or US), so it is charged from there.
        const cfg = adyenConfig(inv.currency || "GBP");
        if (!cfg || !cardsOn(inv.currency || "GBP")) throw new Error(`card payments are not set up for ${inv.currency || "GBP"}`);
        res = await chargeStoredCard(cfg, {
          storedPaymentMethodId: card.stored_payment_method_id,
          shopperReference: card.shopper_reference,
          amount, currency: inv.currency || "GBP",
          reference: invoiceReference(inv.id),
          idempotencyKey: `autopay-${inv.id}-${attempt}`,
        });
      } catch (e) {
        failure = (e as Error).message;
      }
      // Received and Pending mean Adyen has it and will tell the webhook the
      // outcome. Retrying those could charge twice, so they count as taken.
      const ok = ["Authorised", "Received", "Pending"].includes(res?.resultCode);
      if (ok) {
        await supabase.from("invoices").update({
          autopay_status: "authorised", autopay_attempts: attempt, autopay_psp: res.pspReference || null,
          autopay_error: null, autopay_next_at: null,
        }).eq("id", inv.id);
        out.push({ invoice: inv.invoice_number, charged: amount, card: cardLabel(card) });
        continue;
      }
      const reason = failure || res?.refusalReason || res?.resultCode || "declined";
      const next = nextAttemptDate(attempt, today);
      await supabase.from("invoices").update({
        autopay_status: next ? "refused" : "failed", autopay_attempts: attempt, autopay_next_at: next,
        autopay_psp: res?.pspReference || null, autopay_error: String(reason).slice(0, 300),
      }).eq("id", inv.id);
      await declinedEmail(supabase, inv, card, reason, next, attempt);
      out.push({ invoice: inv.invoice_number, declined: reason, next_try: next });
    } catch (e) {
      out.push({ invoice: inv.invoice_number, error: (e as Error).message });
    }
  }
  return out;
}

/** "Your card was declined": the pay link, a link to add a new card, and when we try again. */
async function declinedEmail(supabase: any, inv: any, card: any, reason: string, next: string | null, attempt: number) {
  try {
    const to = String(inv.email_to || "").trim();
    if (!to) return;
    const { data: seller } = await supabase.from("support_settings")
      .select("business_name, business_email, quote_accent").eq("id", 1).maybeSingle();
    const name = seller?.business_name || "ServOS";
    const accent = seller?.quote_accent || "#15C26A";
    const appUrl = customerUrl();
    // A fresh set up link, so they can replace the card themselves.
    const { data: setup } = await supabase.from("card_setup_requests").insert({
      company_id: card.company_id, location_id: card.location_id, contact_id: inv.contact_id,
      currency: inv.currency || "GBP",
    }).select("public_token").single();
    const fmt = moneyFor(inv.currency);
    const when = next ? `We will try your card again on ${next.split("-").reverse().join("/")}.` : `We will not try this card again (${attempt} attempts).`;
    const html = `
<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1a1a1a">
  <div style="font-size:20px;font-weight:700;margin-bottom:16px">${name}</div>
  <div style="border:1px solid #e5e5e5;border-radius:12px;padding:24px">
    <div style="font-size:18px;font-weight:700;margin-bottom:8px">Your card payment did not go through</div>
    <div style="font-size:14px;color:#555;margin-bottom:6px">Invoice INV-${inv.invoice_number} for ${fmt(balanceDue(inv))} could not be charged to your ${cardLabel(card)}.</div>
    <div style="font-size:14px;color:#555;margin-bottom:18px">${when}</div>
    <div style="margin-bottom:10px"><a href="${appUrl}/i/${inv.public_token}" style="display:inline-block;background:${accent};color:#fff;text-decoration:none;font-weight:600;padding:12px 28px;border-radius:10px">Pay invoice now</a></div>
    ${setup?.public_token ? `<div><a href="${appUrl}/card/${setup.public_token}" style="color:${accent};font-weight:600;font-size:14px">Use a different card</a></div>` : ""}
  </div>
  <div style="font-size:13px;margin-top:14px"><a href="${appUrl}/account" style="color:${accent};font-weight:600">Manage your card and invoices</a></div>
  <div style="font-size:12px;color:#999;margin-top:18px">${name}${seller?.business_email ? ` · ${seller.business_email}` : ""}</div>
</div>`;
    await sendInvoiceEmail(supabase, to, `Payment declined: invoice INV-${inv.invoice_number} from ${name}`, html);
    console.log(`invoice-recurring: decline email for INV-${inv.invoice_number} (${reason})`);
  } catch (e) {
    console.error(`invoice-recurring: decline email for INV-${inv.invoice_number} not sent: ${(e as Error).message}`);
  }
}
