// Where customers open their quotes, invoices, card links and billing portal.
// Staff use crm.serv-os.app; anything sent to a customer uses
// billing.serv-os.app. On localhost or a preview the page's own address is
// kept, so testing never sends people to live.
export const CUSTOMER_HOST = 'https://billing.serv-os.app';
const LIVE = /^https:\/\/((crm|billing)\.serv-os\.app|posupject\.vercel\.app)$/;

export function customerBase(origin) {
  const o = origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  return LIVE.test(o || '') ? CUSTOMER_HOST : (o || CUSTOMER_HOST);
}
