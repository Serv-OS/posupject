// The US sales tax for the document's site, looked up once per site (us-tax-rate).
import { useEffect, useState } from 'react';
import { supabase } from './supabase';

export function useUsTax(locationId, currency) {
  const [tax, setTax] = useState(null);
  useEffect(() => {
    let live = true;
    setTax(null);
    if (currency !== 'USD' || !locationId) return () => { live = false; };
    supabase.functions.invoke('us-tax-rate', { body: { location_id: locationId } })
      .then(({ data, error }) => { if (live) setTax(error ? { error: error.message } : data); })
      .catch((e) => { if (live) setTax({ error: e.message }); });
    return () => { live = false; };
  }, [locationId, currency]);
  return tax;
}
