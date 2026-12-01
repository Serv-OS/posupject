// Price one venue's real month of card payments at the rates on its CRM
// processing account (Card processing: our rate and buy rate per card type).
// ServOS sends the month split by its card type and channel; this maps each to
// the CRM's card type and works out, in minor units (pence or cents):
//   at_our_rates  what the venue should have paid at our CRM rates
//   at_buy_rates  what it should have cost us at the CRM buy rates
// so the report can check what Adyen really charged and cost against the CRM.

// ServOS rate_category|channel -> CRM processing_rates.category, best first.
export function crmCategories(rateCategory: string, channel: string): string[] {
  const online = !/^(pos|terminal|in_?person|card_present)$/i.test(String(channel || "")) && !/^card_present/.test(String(rateCategory || ""));
  const rc = String(rateCategory || "");
  if (rc === "amex") return online ? ["cnp_amex", "amex"] : ["cp_amex", "amex"];
  if (rc === "card_present_debit") return ["cp_vm_debit", "visa_mc_cp"];
  if (rc === "card_present" || rc === "card_present_credit") return ["cp_vm_credit", "visa_mc_cp"];
  if (rc === "card_not_present_debit") return ["cnp_vm_debit", "visa_mc_cnp"];
  if (online) return ["cnp_vm_credit", "cnp_vm_debit", "visa_mc_cnp"];
  return ["cp_vm_credit", "visa_mc_cp"];
}

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

/** rates: the venue's processing_rates rows. byType: { "card_present_debit|pos": { payments, volume } }. */
export function priceAtCrmRates(byType: Record<string, any>, rates: any[]) {
  const byCat = new Map((rates || []).map((r: any) => [r.category, r]));
  let ours = 0, buy = 0, priced = 0, unpriced = 0;
  const missing = new Set<string>();
  for (const [key, t] of Object.entries(byType || {})) {
    const [rc, ch] = key.split("|");
    const cat = crmCategories(rc, ch).find((c) => num(byCat.get(c)?.our_rate_pct) != null);
    const vol = Number(t?.volume) || 0, n = Number(t?.payments) || 0;
    if (!cat) { unpriced += vol; missing.add(crmCategories(rc, ch)[0]); continue; }
    const r: any = byCat.get(cat);
    ours += vol * (num(r.our_rate_pct) || 0) / 100 + n * (num(r.our_txn_fee) || 0);
    buy += vol * (num(r.buy_rate_pct) || 0) / 100 + n * (num(r.buy_txn_fee) || 0);
    priced += vol;
  }
  return { at_our_rates: Math.round(ours), at_buy_rates: Math.round(buy), priced_volume: priced, unpriced_volume: unpriced, missing_types: [...missing] };
}
