// Adyen, for the money ServOS takes on its own quotes and invoices.
//
// Pay by Link, not a hosted session: one server call returns a url, the quote
// page redirects to it, and the link can live for weeks, which is what an
// emailed quote needs. Hosted Checkout sessions die after an hour.
//
// Everything here is pure except the three calls that talk to Adyen, so the
// rules that bite (minor units, the live path, the signing string) are covered
// by tests in src/lib/adyen.test.js rather than discovered in production.
//
// Set per instance, as Supabase secrets, never in the database:
//   ADYEN_API_KEY          the web service credential's key, x-API-key
//   ADYEN_MERCHANT_ACCOUNT the merchant account these payments belong to
//   ADYEN_ENV              "test" (default) or "live"
//   ADYEN_LIVE_PREFIX      live only: from Customer Area, Developers, API URLs
//   ADYEN_STORE            our OWN store's reference at Adyen (16 characters at most). See storeFor.
//   ADYEN_STORE_CURRENCIES which currencies ride that store, e.g. "GBP". Unset means every currency.
//   ADYEN_SHOPPER_STATEMENT the name on the payer's card statement, e.g. "ServOS" (22 characters at most)
//   ADYEN_HMAC_KEY         the webhook's HMAC key, for the signature check
//   ADYEN_WEBHOOK_USER / ADYEN_WEBHOOK_PASSWORD   the webhook's basic auth
//
// TWO ACCOUNTS (Peter, 3 Dec 2026): UK and US have separate Adyen accounts.
// The names above are the UK account, which takes GBP (and, until the US one
// is set, everything else, exactly as before). The US account uses the same
// names with ADYEN_US_ in front (ADYEN_US_API_KEY, ADYEN_US_MERCHANT_ACCOUNT,
// ADYEN_US_ENV, ADYEN_US_LIVE_PREFIX, ADYEN_US_BALANCE_ACCOUNT, ADYEN_US_STORE,
// ADYEN_US_SHOPPER_STATEMENT, ADYEN_US_HMAC_KEY ...). Once ADYEN_US_API_KEY and
// ADYEN_US_MERCHANT_ACCOUNT are both set, every USD payment, saved card and
// refund goes through the US account. Nothing in the US account is borrowed
// from the UK one except ADYEN_ENV when ADYEN_US_ENV is unset.

const API_VERSION = "v71";

/** Pennies, as an integer. £298.80 is 29880, never 298.8 and never a string. */
export function minorUnits(amount: number | string): number {
  // Number('') and Number(null) are both 0. A blank amount must never become a
  // zero charge, so it is refused before the conversion.
  if (amount === null || amount === undefined || String(amount).trim() === "") {
    throw new Error("adyen: amount is missing");
  }
  const n = Number(amount);
  if (!Number.isFinite(n)) throw new Error(`adyen: amount is not a number: ${amount}`);
  // Binary floats cut both ways: 29.07 * 100 is 2906.9999999999995 (a penny
  // short) and 1.005 * 100 is 100.49999999999999 (a penny short the other
  // way). Settling the product to 6 decimals first removes the noise, then the
  // rounding is the one we mean.
  return Math.round(Number((n * 100).toFixed(6)));
}

/** Back to pounds for our own books. */
export const fromMinorUnits = (value: number) => Math.round(Number(value)) / 100;

/**
 * The Checkout host. Live is NOT the test host with a word swapped: it carries
 * the merchant's own prefix AND an extra /checkout/ segment. Building it by
 * string replacement is the classic way to get a 404 on go live day.
 */
export function checkoutBase(env: string | undefined, livePrefix: string | undefined): string {
  if ((env || "test").toLowerCase() !== "live") return `https://checkout-test.adyen.com/${API_VERSION}`;
  const prefix = (livePrefix || "").trim();
  if (!prefix) throw new Error("adyen: ADYEN_LIVE_PREFIX is required in live (Customer Area, Developers, API URLs)");
  return `https://${prefix}-checkout-live.adyenpayments.com/checkout/${API_VERSION}`;
}

export type AdyenConfig = {
  /** Which of our Adyen accounts this is: "uk" (the original names) or "us" (ADYEN_US_*). */
  account?: "uk" | "us";
  apiKey: string; merchantAccount: string; env: string; livePrefix?: string;
  /** Where OUR money lands. On a reseller platform, without this the funds sit
   *  on the platform's liable account, which is not ours. */
  balanceAccount?: string;
  /** false hands the Adyen processing cost to the platform's liable account,
   *  which on a reseller platform means the reseller pays for our sales. */
  feesOnUs?: boolean;
  /** The REFERENCE of our own store at Adyen. Without a store the payment runs
   *  as the reseller's merchant account itself: the payer's statement names the
   *  reseller and a UK card is priced as a foreign one. See storeFor. */
  store?: string;
  /** The currencies that ride the store. Empty or missing means all of them. */
  storeCurrencies?: string[];
  /** The name on the payer's card statement. */
  shopperStatement?: string;
};

type EnvGet = (name: string) => string | undefined | null;
const denoEnv: EnvGet = (name) => Deno.env.get(name);

/** One account's settings, read from the names that start with `prefix` ("ADYEN_" or "ADYEN_US_"). */
function accountFromEnv(get: EnvGet, prefix: string, account: "uk" | "us"): AdyenConfig | null {
  const v = (name: string) => String(get(prefix + name) || "").trim();
  const apiKey = v("API_KEY");
  const merchantAccount = v("MERCHANT_ACCOUNT");
  if (!apiKey || !merchantAccount) return null;
  return {
    account,
    apiKey, merchantAccount,
    env: (v("ENV") || String(get("ADYEN_ENV") || "") || "test").toLowerCase(),
    livePrefix: v("LIVE_PREFIX") || undefined,
    balanceAccount: v("BALANCE_ACCOUNT") || undefined,
    feesOnUs: (v("FEES_ON_US") || "true").toLowerCase() !== "false",
    store: v("STORE") || undefined,
    storeCurrencies: currencyList(v("STORE_CURRENCIES")),
    shopperStatement: statementName(v("SHOPPER_STATEMENT")) || undefined,
  };
}

/** The US account, when its key and merchant account are both set. */
export const usAccountFromEnv = (get: EnvGet) => accountFromEnv(get, "ADYEN_US_", "us");

/**
 * The account for this currency. USD uses the US account once it is set up;
 * everything else, and USD before then, uses the UK account (as before).
 * Pure: `get` reads the settings, so a test can pass its own.
 */
export function adyenConfigFromEnv(get: EnvGet, currency?: string | null): AdyenConfig | null {
  if (String(currency || "").toUpperCase() === "USD") {
    const us = usAccountFromEnv(get);
    if (us) return us;
  }
  return accountFromEnv(get, "ADYEN_", "uk");
}

/** Every account that is set up, UK first. The webhook accepts notifications from any of them. */
export function adyenAccountsFromEnv(get: EnvGet): AdyenConfig[] {
  return [accountFromEnv(get, "ADYEN_", "uk"), usAccountFromEnv(get)].filter(Boolean) as AdyenConfig[];
}

/** The account a notification came from, by its merchant account code. */
export function adyenConfigForMerchantFromEnv(get: EnvGet, merchantAccountCode: string | null | undefined): AdyenConfig | null {
  const code = String(merchantAccountCode || "");
  return adyenAccountsFromEnv(get).find((c) => c.merchantAccount === code) || null;
}

/** Read the environment, or say plainly that Adyen is not set up here yet. Pass the money's currency. */
export const adyenConfig = (currency?: string | null) => adyenConfigFromEnv(denoEnv, currency);
export const adyenAccounts = () => adyenAccountsFromEnv(denoEnv);
export const adyenConfigForMerchant = (code: string | null | undefined) => adyenConfigForMerchantFromEnv(denoEnv, code);

/** "gbp, usd" as ["GBP", "USD"]. Nothing typed is an empty list, which means every currency. */
export function currencyList(raw: string | null | undefined): string[] {
  return String(raw || "").split(/[\s,;]+/).map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{3}$/.test(c));
}

/**
 * The name on the payer's card statement, as Adyen takes it: letters, numbers,
 * spaces and . , ' _ - ? + * / only, 22 characters at most (a bank cuts a longer
 * one), and never numbers alone. Anything that leaves nothing is no name at all.
 */
export function statementName(raw: string | null | undefined): string {
  const name = String(raw || "").replace(/[^a-zA-Z0-9 .,'_\-?+*/]/g, "").replace(/\s+/g, " ").trim().slice(0, 22).trim();
  return /[a-zA-Z]/.test(name) ? name : "";
}

/**
 * The store this payment rides, or none.
 *
 * WHY A STORE (27 Nov 2026). The first three invoices went out with no store.
 * Adyen then ran each one as the reseller's merchant account itself, a US
 * company: the payer's statement said the reseller's name, and UK Visa cards
 * were priced as foreign ones. Interchange 2.00% and scheme fees 2.28%, 278.80
 * on 6,415.08. The same merchant account's online payments that DO name a
 * store (38 of them, UK venues) cost 0.31% and 0.15%. A store carries the
 * business line of OUR legal entity, so the schemes see a UK seller.
 *
 * WHY THE SPLITS STILL RIDE. A store may carry a split profile (a venue's
 * store takes commission to the reseller). Adyen: "Any split instruction that
 * you send in a request overrides the automatic split". paymentSplits is that
 * instruction, so our own sale still pays no commission.
 *
 * Adyen takes the store's REFERENCE here, 16 characters at most, never its ST
 * id. A reference that cannot be one is not sent: a link with no store still
 * takes the money, a link with a broken store takes nothing.
 */
export function storeFor(cfg: AdyenConfig, currency: string): string | null {
  const store = String(cfg.store || "").trim();
  if (!store || store.length > 16 || /\s/.test(store)) return null;
  const only = cfg.storeCurrencies || [];
  if (only.length && !only.includes((currency || "GBP").toUpperCase())) return null;
  return store;
}

async function call(cfg: AdyenConfig, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = {
    "x-API-key": cfg.apiKey,           // never Authorization: Bearer
    "Content-Type": "application/json",
  };
  // Adyen keeps an idempotency key for 7 days, scoped to the company account.
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const r = await fetch(`${checkoutBase(cfg.env, cfg.livePrefix)}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* Adyen always sends json; keep the text */ }
  if (!r.ok) {
    // Adyen errors carry message + errorCode; both belong in the log.
    const msg = data?.message || text.slice(0, 300) || `HTTP ${r.status}`;
    const err = new Error(`adyen ${method} ${path} failed (${r.status}${data?.errorCode ? ` ${data.errorCode}` : ""}): ${msg}`);
    (err as Error & { status?: number }).status = r.status;
    throw err;
  }
  return data;
}

/**
 * Where the money goes.
 *
 * ONE split: the whole amount to our own balance account. No Commission split:
 * commission on a balance platform always goes to the platform's LIABLE
 * account, which here belongs to the reseller, and Peter's rule (14 Oct) is
 * that ServOS's own sales carry no commission of any kind.
 *
 * The fee split carries no amount on purpose: Adyen only knows the fee after
 * the payment, and naming an account moves the cost there. Without it the cost
 * falls on the reseller's liable account, which would mean they pay for our
 * card sales.
 *
 * A chargeback is deducted from the same account, so a dispute on our sale
 * comes out of our money and not theirs.
 *
 * These splits ride EVERY link, store or no store. When the link names a store
 * (storeFor) they are what stops that store's own split profile from taking
 * commission out of our invoice: a split in the request beats the profile.
 */
export function paymentSplits(cfg: AdyenConfig, amount: number, currency: string, reference: string) {
  if (!cfg.balanceAccount) return null;
  const splits: Record<string, unknown>[] = [{
    type: "BalanceAccount",
    account: cfg.balanceAccount,
    amount: { value: minorUnits(amount), currency: (currency || "GBP").toUpperCase() },
    reference: `${reference}-net`,
  }];
  if (cfg.feesOnUs !== false) {
    splits.push({ type: "PaymentFee", account: cfg.balanceAccount, reference: `${reference}-fee` });
  }
  return splits;
}

export type LinkInput = {
  amount: number;            // in pounds/dollars, converted here
  currency: string;          // GBP, USD
  reference: string;         // comes back as merchantReference on the webhook
  description?: string;      // shown on the page, 280 chars
  shopperEmail?: string;
  shopperLocale?: string;
  countryCode?: string;
  returnUrl?: string;
  expiresInDays?: number;    // default 30; Adyen's own default is 24 HOURS
  metadata?: Record<string, string>;
  /** Save the card for later software invoices (see billingCards.ts). The
   *  customer agreed to this on our page before they were sent to Adyen. */
  storeCardFor?: string;     // the shopperReference to save it under
  /** The link this one replaces (we expire it first). Part of the key, so
   *  Adyen makes a NEW link instead of replaying the one we just expired. */
  replaces?: string;
};

/**
 * What we send to POST /paymentLinks, built in one pure place so a test pins it.
 * `now` is the clock, passed in.
 */
export function paymentLinkBody(cfg: AdyenConfig, input: LinkInput, now: number = Date.now()): Record<string, unknown> {
  const days = Math.min(Math.max(input.expiresInDays ?? 30, 1), 70);  // Adyen's ceiling is 70 days
  const expiresAt = new Date(now + days * 86400000).toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const currency = (input.currency || "GBP").toUpperCase();
  const body: Record<string, unknown> = {
    merchantAccount: cfg.merchantAccount,
    reference: input.reference,
    amount: { currency, value: minorUnits(input.amount) },
    expiresAt,
    reusable: false,                    // one successful payment per link
  };
  if (input.description) body.description = String(input.description).slice(0, 280);
  if (input.shopperEmail) body.shopperEmail = input.shopperEmail;
  if (input.shopperLocale) body.shopperLocale = input.shopperLocale;
  if (input.countryCode) body.countryCode = input.countryCode;
  if (input.returnUrl) body.returnUrl = input.returnUrl;
  if (input.metadata) body.metadata = input.metadata;
  if (input.storeCardFor) Object.assign(body, storeCardFields(input.storeCardFor));
  // Our own store: the payer sees our name and the card is priced as a home sale.
  const store = storeFor(cfg, currency);
  if (store) body.store = store;
  const statement = statementName(cfg.shopperStatement);
  if (statement) body.shopperStatement = statement;
  const splits = paymentSplits(cfg, input.amount, input.currency, input.reference);
  if (splits) {
    body.splits = splits;
    // A dispute on our sale is ours, not the platform's.
    body.platformChargebackLogic = { behavior: "deductFromOneBalanceAccount", targetAccount: cfg.balanceAccount };
  }
  return body;
}

/**
 * Keyed on reference AND money. Adyen replays the first response for a key
 * for 7 days, so keying on the invoice alone would hand back last week's
 * link at last week's price after a re-price, a deposit, or a credit note.
 *
 * The store and the statement name are in the key for the same reason: a link
 * made before the store was set would otherwise come back for a week, still
 * with no store on it. With neither set the key is exactly what it always was.
 */
export function linkIdempotencyKey(cfg: AdyenConfig, input: LinkInput): string {
  const currency = (input.currency || "GBP").toUpperCase();
  // "-s" not "-store": a monthly invoice that saves the card, with our store
  // set, came to 65 characters and Adyen refused every pay link (3 Dec 2026).
  const base = `link-${input.reference}-${minorUnits(input.amount)}-${currency}${input.storeCardFor ? "-s" : ""}`;
  const store = storeFor(cfg, currency);
  const statement = statementName(cfg.shopperStatement);
  // Five characters, not the words: Adyen stops a key at 64 characters and the
  // invoice id already takes most of them.
  // Pressing Pay again (3 Dec 2026): we expire the old link, then the same key
  // made Adyen hand back that expired link. The old link's id changes the key.
  const extra = [store ? `${store || ""}|${statement}` : statement ? `|${statement}` : "", input.replaces ? `r:${input.replaces}` : ""].filter(Boolean).join("#");
  const key = !extra ? base : `${base}-${shortHash(input.replaces ? extra : `${store || ""}|${statement}`)}`;
  if (key.length <= 64) return key;
  // Never over 64, whatever the reference: the reference becomes two hashes.
  const rest = key.slice(5 + String(input.reference).length);
  return `link-${shortHash(String(input.reference))}${shortHash(`x${input.reference}`)}${rest}`.slice(0, 64);
}

/** A short, steady fingerprint of a string (FNV-1a, base 36, five characters). Not a secret. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return (h % 60466176).toString(36).padStart(5, "0");
}

/** Create the link the customer pays on. Returns { id, url, expiresAt }. */
export async function createPaymentLink(cfg: AdyenConfig, input: LinkInput) {
  const body = paymentLinkBody(cfg, input);
  try {
    return await call(cfg, "POST", "/paymentLinks", body, linkIdempotencyKey(cfg, input));
  } catch (e) {
    // A customer must always be able to pay. If Adyen refuses the link while it
    // names our store (the store was renamed, closed, or cannot take this
    // currency), make the link the old way, with no store, and say so loudly:
    // the money still arrives, at the dearer rate, until the store is put right.
    const status = (e as Error & { status?: number }).status ?? 0;
    if (!body.store || status < 400 || status >= 500) throw e;
    console.error(`adyen: link refused with store ${body.store} (${(e as Error).message}); made again with no store`);
    const plain: AdyenConfig = { ...cfg, store: undefined };
    const again: LinkInput = { ...input, metadata: { ...(input.metadata || {}), store_refused: String(body.store) } };
    return await call(cfg, "POST", "/paymentLinks", paymentLinkBody(plain, again), linkIdempotencyKey(plain, input));
  }
}

export const getPaymentLink = (cfg: AdyenConfig, linkId: string) =>
  call(cfg, "GET", `/paymentLinks/${encodeURIComponent(linkId)}`);

/** Kill a link: a voided quote, a re-price, or paid another way. */
export const expirePaymentLink = (cfg: AdyenConfig, linkId: string) =>
  call(cfg, "PATCH", `/paymentLinks/${encodeURIComponent(linkId)}`, { status: "expired" });

/**
 * Refund a payment. The pspReference is the PAYMENT's, from its AUTHORISATION
 * notification, and the refund gets a pspReference of its own in the response:
 * the REFUND webhook arrives under that second one, not this one.
 * The currency MUST be the currency it was taken in.
 */
export const refundPayment = (cfg: AdyenConfig, pspReference: string, amount: number, currency: string, reference: string) =>
  call(cfg, "POST", `/payments/${encodeURIComponent(pspReference)}/refunds`, {
    merchantAccount: cfg.merchantAccount,
    amount: { currency: currency.toUpperCase(), value: minorUnits(amount) },
    reference,
  }, `refund-${reference}`);

// ── Card on file (ServOS software billing) ──────────────────────────────────
//
// The card is saved under a shopperReference of ours (billingCards.ts), with
// UnscheduledCardOnFile: the amount and the day vary (credit notes, part
// months), which is what that model is for. Every later charge is ContAuth,
// the customer not present, against the stored id.

/** The fields that make Adyen save the card used for this payment. */
export const storeCardFields = (shopperReference: string) => ({
  shopperReference,
  storePaymentMethodMode: "enabled",
  recurringProcessingModel: "UnscheduledCardOnFile",
});

export type CardSetupInput = {
  reference: string;         // card-<request id>, comes back as merchantReference
  shopperReference: string;
  currency: string;
  returnUrl: string;
  shopperEmail?: string;
};

/**
 * A hosted Adyen page that saves a card without charging it (a zero value
 * check). A session lives an hour, which is fine: our own set up page makes a
 * fresh one each time the customer presses the button. Returns { id, url }.
 */
export async function createCardSetupSession(cfg: AdyenConfig, input: CardSetupInput) {
  const usd = (input.currency || "GBP").toUpperCase() === "USD";
  const body: Record<string, unknown> = {
    merchantAccount: cfg.merchantAccount,
    mode: "hosted",
    reference: input.reference,
    amount: { currency: usd ? "USD" : "GBP", value: 0 },
    returnUrl: input.returnUrl,
    countryCode: usd ? "US" : "GB",
    shopperLocale: usd ? "en-US" : "en-GB",
    allowedPaymentMethods: ["scheme"],
    shopperInteraction: "Ecommerce",
    ...storeCardFields(input.shopperReference),
  };
  const setupStore = storeFor(cfg, usd ? "USD" : "GBP");
  if (setupStore) body.store = setupStore;
  if (input.shopperEmail) body.shopperEmail = input.shopperEmail;
  return await call(cfg, "POST", "/sessions", body);
}

export type StoredCharge = {
  storedPaymentMethodId: string;
  shopperReference: string;
  amount: number;            // pounds/dollars
  currency: string;
  reference: string;         // inv-<id>, so the webhook records it like any payment
  idempotencyKey: string;    // one per invoice per attempt: a retry of the call never charges twice
};

/** Charge a saved card. Returns Adyen's answer ({ resultCode, pspReference, refusalReason }). */
export async function chargeStoredCard(cfg: AdyenConfig, input: StoredCharge) {
  const body: Record<string, unknown> = {
    merchantAccount: cfg.merchantAccount,
    reference: input.reference,
    amount: { currency: (input.currency || "GBP").toUpperCase(), value: minorUnits(input.amount) },
    paymentMethod: { type: "scheme", storedPaymentMethodId: input.storedPaymentMethodId },
    shopperReference: input.shopperReference,
    shopperInteraction: "ContAuth",
    recurringProcessingModel: "UnscheduledCardOnFile",
  };
  // Same store and statement name as the pay links: our name, home pricing.
  const chargeStore = storeFor(cfg, (input.currency || "GBP").toUpperCase());
  if (chargeStore) body.store = chargeStore;
  const chargeStatement = statementName(cfg.shopperStatement);
  if (chargeStatement) body.shopperStatement = chargeStatement;
  const splits = paymentSplits(cfg, input.amount, input.currency, input.reference);
  if (splits) {
    body.splits = splits;
    body.platformChargebackLogic = { behavior: "deductFromOneBalanceAccount", targetAccount: cfg.balanceAccount };
  }
  return await call(cfg, "POST", "/payments", body, input.idempotencyKey);
}

/** Every card Adyen holds for this shopperReference. */
export async function listStoredCards(cfg: AdyenConfig, shopperReference: string) {
  const q = `merchantAccount=${encodeURIComponent(cfg.merchantAccount)}&shopperReference=${encodeURIComponent(shopperReference)}`;
  const data = await call(cfg, "GET", `/storedPaymentMethods?${q}`);
  return Array.isArray(data?.storedPaymentMethods) ? data.storedPaymentMethods : [];
}

/** Delete a saved card on Adyen, so it can never be charged again. */
export const deleteStoredCard = (cfg: AdyenConfig, storedPaymentMethodId: string, shopperReference: string) =>
  call(cfg, "DELETE",
    `/storedPaymentMethods/${encodeURIComponent(storedPaymentMethodId)}?merchantAccount=${encodeURIComponent(cfg.merchantAccount)}&shopperReference=${encodeURIComponent(shopperReference)}`);
