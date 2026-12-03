// The US sales tax rate for a customer's site, from public sources only.
// State from the ZIP; California's exact address rate (city and district taxes)
// from the state's own free lookup (CDTFA GetRateByAddress). Other states return
// no rate: we only charge where we are registered (_shared/usTax.js).
// Used by the us-tax-rate function (screens) and invoice-recurring (monthly bills).
import { stateFromZip, US_TAX_RULES, entryFromRows } from "./usTax.js";

/** The state's live entry from Settings > US sales tax (database), or null when the table is not there yet. */
export async function loadTaxEntry(supabase: any, state: string) {
  try {
    const [s, r] = await Promise.all([
      supabase.from("us_tax_states").select("*").eq("state", state).maybeSingle(),
      supabase.from("us_tax_rules").select("*").eq("state", state),
    ]);
    if (s.error || r.error || !s.data) return null;
    return entryFromRows(s.data, r.data || []);
  } catch { return null; }
}

export type UsTax = {
  state: string | null; registered?: boolean; rate_pct: number | null;
  jurisdiction?: string; county?: string; confidence?: string | null;
  checked_two?: boolean; source?: string; error?: string; table?: any;
};

export async function lookupUsTax(
  supabase: any,
  input: { location_id?: string | null; address?: string | null; city?: string | null; zip?: string | null },
): Promise<UsTax & { notFound?: boolean }> {
  let { address, city, zip } = input;
  if (input.location_id) {
    const { data: loc } = await supabase.from("locations").select("address, city, postcode").eq("id", input.location_id).maybeSingle();
    if (!loc) return { state: null, rate_pct: null, notFound: true };
    address = loc.address; city = loc.city; zip = loc.postcode;
  }
  // A ZIP written inside the address line ("..., San Bruno CA 94066") counts too.
  if (!zip) zip = (String(address || "").match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/) || [])[1] || "";
  const state = stateFromZip(zip);
  if (!state) return { state: null, rate_pct: null };
  const table = await loadTaxEntry(supabase, state);
  const registered = table ? table.registered : !!(US_TAX_RULES as any)[state]?.registered;
  if (!registered) return { state, registered: false, rate_pct: 0, ...(table ? { table } : {}) };
  const res = await rateFor(state, address, city, zip);
  return table ? { ...res, table } : res;
}

async function rateFor(state: string, address: any, city: any, zip: any): Promise<UsTax> {

  if (state === "CA") {
    // The street line only: strip the city, state and ZIP if they were typed into it.
    const street = String(address || "").split(",")[0].trim();
    const u = `https://services.maps.cdtfa.ca.gov/api/taxrate/GetRateByAddress?address=${encodeURIComponent(street)}&city=${encodeURIComponent(city || "")}&zip=${encodeURIComponent(String(zip).slice(0, 5))}`;
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(12000) });
      const d = await r.json();
      const rates = (d?.taxRateInfo || []).filter((x: any) => Number.isFinite(Number(x.rate)));
      if (!rates.length) return { state, registered: true, rate_pct: null, error: "California's lookup did not recognise this address." };
      // On a boundary it can return two places: the one matching the city, else the higher rate (never under charge).
      const want = String(city || "").trim().toUpperCase();
      const pick = rates.find((x: any) => want && String(x.city).toUpperCase() === want)
        || rates.sort((a: any, b: any) => Number(b.rate) - Number(a.rate))[0];
      return {
        state, registered: true,
        rate_pct: Math.round(Number(pick.rate) * 100000) / 1000,
        jurisdiction: pick.jurisdiction, county: pick.county,
        confidence: d?.geocodeInfo?.confidence || null,
        checked_two: rates.length > 1,
        source: "CDTFA",
      };
    } catch (e) {
      return { state, registered: true, rate_pct: null, error: `California's lookup did not answer: ${(e as Error).message}` };
    }
  }
  return { state, registered: true, rate_pct: null, error: "No rate source for this state yet." };
}
