// billing.serv-os.app is the CUSTOMER address: it only ever shows customer
// pages (invoices, quotes, card set up, credit notes, forms, bookings,
// onboarding packs and the billing account). Anything else there, the bare
// address included, goes to the billing account sign in, never the staff CRM.
// Peter, 1 Dec 2026: "they both take you to the same place, isn't one supposed
// to be the customer portal?"
export const CUSTOMER_HOSTS = ['billing.serv-os.app'];
const CUSTOMER_PATH = /^\/(account\/?$|i\/|q\/|c\/|card\/|f\/|book\/|onboarding\/|u\/)/;

/** Where to send this page instead, or null to show it. */
export function customerHostRedirect(host, path) {
  if (!CUSTOMER_HOSTS.includes(String(host || '').toLowerCase())) return null;
  return CUSTOMER_PATH.test(String(path || '/')) ? null : '/account';
}
