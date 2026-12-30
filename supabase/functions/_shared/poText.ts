// Purchase orders sent to suppliers (UK and US). Pure: no Deno or browser
// imports, so the Purchasing screen (src) and the po-send function share it,
// and the preview Peter sees is the exact text the supplier gets.

export type Region = "UK" | "US";

/** How one of our companies (UK or US) orders from this supplier. */
// deno-lint-ignore no-explicit-any
export function supplierFor(s: any, region: Region) {
  const us = region === "US";
  const method = s?.order_method === "online" ? "online" : "email";
  return {
    method,
    email: String((us ? s?.email_us : s?.email) || "").trim(),
    contact: String((us ? s?.contact_name_us : s?.contact_name) || "").trim(),
    url: String((us ? (s?.order_url_us || s?.order_url) : s?.order_url) || "").trim(),
    onAccount: !!(us ? s?.credit_us : s?.credit_uk),
    accountNo: String((us ? s?.account_no_us : s?.account_no_uk) || "").trim(),
    termsDays: Number((us ? s?.terms_days_us : s?.terms_days_uk) || 0) || null,
  };
}

/** A PO's currency: stored on new POs; old POs follow their supplier. */
// deno-lint-ignore no-explicit-any
export function poCurrency(order: any, supplier: any): "GBP" | "USD" {
  const c = order?.currency || (order?.region === "US" ? "USD" : supplier?.default_currency);
  return c === "USD" ? "USD" : "GBP";
}

/** The payment line on the order: charge our account, or send a pro forma. */
export function paymentLine(sup: ReturnType<typeof supplierFor>, buyerEmail?: string | null): string {
  if (sup.onAccount) {
    const acc = sup.accountNo ? ` ${sup.accountNo}` : "";
    const terms = sup.termsDays ? ` on our usual ${sup.termsDays} day terms` : "";
    return `Please charge this order to our account${acc}${terms}.`;
  }
  const to = buyerEmail ? ` to ${buyerEmail}` : "";
  return `We do not hold a credit account with you. Please send a pro forma invoice${to} and we will pay before dispatch.`;
}

/** Greeting: first name of the contact, else the supplier. */
export function greeting(sup: ReturnType<typeof supplierFor>, supplierName?: string | null): string {
  const first = sup.contact.split(/\s+/)[0];
  return `Hi ${first || String(supplierName || "").trim() || "there"},`;
}

/** What the PO card shows about money after it is sent. */
// deno-lint-ignore no-explicit-any
export function payState(order: any): "on_account" | "awaiting_pro_forma" | "paid" | null {
  if (!order?.sent_at) return null;
  if (order.on_account) return "on_account";
  return order.paid_at ? "paid" : "awaiting_pro_forma";
}
