// Where customers open invoices, quotes, card links and the billing portal.
// Set CUSTOMER_URL to change it; staff links keep using APP_URL.
export function customerUrl(): string {
  return (Deno.env.get("CUSTOMER_URL") || "https://billing.serv-os.app").replace(/\/$/, "");
}
