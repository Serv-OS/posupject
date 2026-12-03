// Card on file for ServOS software billing (migration 122).
//
// How a card gets here: the customer pays a quote deposit (the pay link saves
// the card) or opens a set up link we sent (a zero value check saves it). In
// both cases Adyen confirms with an AUTHORISATION webhook, and the webhook asks
// Adyen for the cards it holds under our shopperReference rather than trusting
// optional webhook fields, which only arrive when switched on in the Customer
// Area. Whatever card is new is the one the customer just gave us.
//
// Billing is per LOCATION. A location's card pays that location's invoices; a
// card saved with no location pays the company's invoices that have no
// location card of their own.

import { listStoredCards, deleteStoredCard, usAccountFromEnv, type AdyenConfig } from "./adyen.ts";

export const MAX_ATTEMPTS = 3;

/**
 * Saving and charging cards is OFF until ADYEN_CARDS_ON=true. A card saved on
 * Adyen can only ever be charged from the same Adyen account, so this stays
 * off until the CRM runs on the ServOS Adyen account (Peter, 1 Dec 2026:
 * "a new adyen account for ServOS that the CRM needs connecting to"). Cards
 * saved on the old account would be stuck there.
 */
const env = (k: string) => (typeof Deno !== "undefined" ? (Deno.env.get(k) || "") : "");
/**
 * Pass the currency where it is known. A card saved on one Adyen account can
 * only be charged from that account, so (3 Dec 2026, two accounts):
 *   USD saves cards only once the US account is set (ADYEN_US_API_KEY and
 *       ADYEN_US_MERCHANT_ACCOUNT): then it is on, with nothing else to set.
 *   Other currencies follow ADYEN_CARDS_CURRENCIES (default GBP), on the UK account.
 */
export function cardsOnFrom(get: (k: string) => string | undefined | null, currency?: string | null): boolean {
  if (String(get("ADYEN_CARDS_ON") || "").toLowerCase() !== "true") return false;
  if (!currency) return true;
  const cur = String(currency).toUpperCase();
  if (cur === "USD") return !!usAccountFromEnv(get);
  const allowed = String(get("ADYEN_CARDS_CURRENCIES") || "GBP").toUpperCase().split(/[\s,]+/).filter(Boolean);
  return allowed.includes(cur);
}
export const cardsOn = (currency?: string | null) => cardsOnFrom(env, currency);

/** The currency a company is billed in (its schedule, else its latest invoice, else GBP): it says which Adyen account holds its card. */
export async function companyCurrency(supabase: any, companyId: string): Promise<string> {
  const [{ data: rec }, { data: inv }] = await Promise.all([
    supabase.from("recurring_invoices").select("currency").eq("company_id", companyId).limit(1),
    supabase.from("invoices").select("currency").eq("company_id", companyId).order("created_at", { ascending: false }).limit(1),
  ]);
  return String(rec?.[0]?.currency || inv?.[0]?.currency || "GBP").toUpperCase();
}

/** Adyen's id for whoever owns the card: the location, else the company. */
export const shopperReferenceFor = (companyId: string, locationId?: string | null) =>
  locationId ? `servos-loc-${locationId}` : `servos-co-${companyId}`;

export const cardSetupReference = (requestId: string) => `card-${requestId}`;

export function cardSetupIdFromReference(reference: unknown): string | null {
  const m = /^card-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(String(reference || ""));
  return m ? m[1].toLowerCase() : null;
}

/** What the customer agrees to, stored word for word with the card. */
export const consentText = (business = "ServOS") =>
  `I authorise ${business} to save this card and charge it for my ${business} software invoices on their billing date, until I cancel or replace the card.`;

/** "Visa ending 4242". */
export function cardLabel(card: { brand?: string | null; last4?: string | null } | null | undefined): string {
  if (!card) return "";
  const brand = String(card.brand || "Card").replace(/^mc$/i, "Mastercard").replace(/^amex$/i, "Amex");
  const nice = brand.charAt(0).toUpperCase() + brand.slice(1);
  return card.last4 ? `${nice} ending ${card.last4}` : nice;
}

/**
 * After a declined charge: when to try again, or null when that was the last
 * try. Attempt 1 is the billing day, attempt 2 three days later, attempt 3 on
 * day 7.
 */
export function nextAttemptDate(attemptsMade: number, todayIso: string): string | null {
  if (attemptsMade >= MAX_ATTEMPTS) return null;
  const gap = attemptsMade === 1 ? 3 : 4;
  const d = new Date(todayIso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + gap);
  return d.toISOString().slice(0, 10);
}

type Card = { id: string; company_id: string; location_id: string | null; active: boolean };

/** The card that pays an invoice for this company and location, if any. */
export function cardForScope<T extends Card>(cards: T[], companyId: string | null, locationId: string | null): T | null {
  if (!companyId) return null;
  const live = (cards || []).filter((c) => c.active && c.company_id === companyId);
  return (locationId && live.find((c) => c.location_id === locationId)) || live.find((c) => !c.location_id) || null;
}

/** Adyen's cards that we have not recorded yet. The hint, when Adyen sent one, wins. */
export function newCards<T extends { id: string }>(stored: T[], knownIds: string[], hint?: string | null): T[] {
  const known = new Set(knownIds);
  const fresh = (stored || []).filter((s) => s?.id && !known.has(s.id));
  if (hint) fresh.sort((a, b) => (a.id === hint ? 1 : 0) - (b.id === hint ? 1 : 0));
  return fresh;   // the last one is the card to use
}

/** The stored card id an AUTHORISATION carries, when the account sends it. */
export const tokenHint = (item: any): string | null =>
  item?.additionalData?.["tokenization.storedPaymentMethodId"]
  || item?.additionalData?.["recurring.recurringDetailReference"]
  || null;

/**
 * Record the card Adyen has just saved and make it the one in use for this
 * company or location. Returns the card in use, or null when Adyen holds no
 * new card (the customer did not finish, or it was already recorded).
 */
export async function saveCardFromAdyen(
  supabase: any, cfg: AdyenConfig,
  opts: { companyId: string; locationId?: string | null; source: "quote" | "link" | "invoice"; consent: string; hint?: string | null },
) {
  const shopperReference = shopperReferenceFor(opts.companyId, opts.locationId);
  const stored = await listStoredCards(cfg, shopperReference);
  const { data: known } = await supabase.from("billing_cards")
    .select("stored_payment_method_id").eq("shopper_reference", shopperReference);
  const fresh = newCards(stored, (known || []).map((k: any) => k.stored_payment_method_id), opts.hint);
  const use = fresh[fresh.length - 1];
  if (!use) return null;

  // Written switched off first, so a failed write never leaves the scope with
  // no card; then the old card steps down and the new one takes over (the
  // unique index allows one card in use per scope).
  const { data: card, error } = await supabase.from("billing_cards").insert({
    company_id: opts.companyId,
    location_id: opts.locationId || null,
    shopper_reference: shopperReference,
    stored_payment_method_id: use.id,
    brand: use.brand || null,
    last4: use.lastFour || null,
    expiry_month: Number(use.expiryMonth) || null,
    expiry_year: Number(use.expiryYear) || null,
    holder_name: use.holderName || null,
    source: opts.source,
    consent_text: opts.consent,
    active: false,
  }).select().single();
  if (error) throw new Error(`billing card not saved: ${error.message}`);

  let old = supabase.from("billing_cards").update({ active: false, removed_at: new Date().toISOString() })
    .eq("company_id", opts.companyId).eq("active", true).neq("id", card.id);
  old = opts.locationId ? old.eq("location_id", opts.locationId) : old.is("location_id", null);
  const { data: replaced, error: oldErr } = await old.select("id, brand, last4, stored_payment_method_id, shopper_reference");
  if (oldErr) throw new Error(`old billing card not retired: ${oldErr.message}`);
  const { data: live, error: liveErr } = await supabase.from("billing_cards")
    .update({ active: true }).eq("id", card.id).select().single();
  if (liveErr) throw new Error(`billing card not switched on: ${liveErr.message}`);
  // The card it replaced is deleted on Adyen too, so it can never be charged
  // again (the consent runs "until I cancel or replace the card"). Best
  // effort: the new card is already the one in use.
  for (const r of replaced || []) {
    try { await deleteStoredCard(cfg, r.stored_payment_method_id, r.shopper_reference); }
    catch (e) { console.error(`billing card ${r.id} not deleted on Adyen: ${(e as Error).message}`); }
  }
  return Object.assign(live, { replaced: replaced || [] });
}

/** The card that pays this invoice, if one is saved. */
export async function cardForInvoice(supabase: any, inv: { company_id: string | null; location_id: string | null }) {
  if (!inv.company_id) return null;
  const { data } = await supabase.from("billing_cards").select("*").eq("company_id", inv.company_id).eq("active", true);
  return cardForScope(data || [], inv.company_id, inv.location_id);
}

/**
 * Paying a monthly (recurring) invoice with no card on file saves the card
 * (Peter, 1 Dec 2026: "force them to so we can simply charge them each month").
 * Returns what the invoice page and checkout need: the card already in use,
 * or that this payment will save one. Never throws: with no billing_cards
 * table yet (migration 122 not run) it answers "nothing to do".
 */
export async function recurringCardState(supabase: any, inv: { recurring_id?: string | null; company_id: string | null; location_id: string | null }) {
  if (!cardsOn((inv as any).currency || "GBP") || !inv.recurring_id || !inv.company_id) return { card: null, savesCard: false };
  try {
    const { data, error } = await supabase.from("billing_cards").select("*").eq("company_id", inv.company_id).eq("active", true);
    if (error) return { card: null, savesCard: false };
    const card = cardForScope(data || [], inv.company_id, inv.location_id);
    return { card, savesCard: !card };
  } catch {
    return { card: null, savesCard: false };
  }
}

/** Does this quote carry software that bills monthly or yearly? Only then is the card worth saving. */
export async function quoteHasSoftware(supabase: any, quoteId: string): Promise<boolean> {
  const { data } = await supabase.from("quote_line_items")
    .select("billing_type, category").eq("quote_id", quoteId).in("billing_type", ["monthly", "annual"]);
  return (data || []).some((l: any) => (l.category || "saas") !== "payments");
}
