// The live US sales tax table (Settings > US sales tax), as state entries
// { state, name, registered, rules }. Falls back to the built in rules when the
// table is not there yet.
import { useCallback, useEffect, useState } from 'react';
import { supabase } from './supabase';
import { US_TAX_RULES, entryFromRows } from './usTax';

const builtIn = () => Object.fromEntries(Object.entries(US_TAX_RULES).map(([k, v]) => [k, { state: k, ...v, has_sales_tax: true }]));

export function useUsTaxTable() {
  const [table, setTable] = useState(null); // { entries: {XX: entry}, states: [rows], rules: [rows], live: bool }
  const load = useCallback(async () => {
    const [s, r] = await Promise.all([
      supabase.from('us_tax_states').select('*').order('name'),
      supabase.from('us_tax_rules').select('*'),
    ]);
    if (s.error || r.error || !(s.data || []).length) {
      setTable({ entries: builtIn(), states: [], rules: [], live: false, error: s.error?.message || r.error?.message || null });
      return;
    }
    const entries = {};
    for (const st of s.data) entries[st.state] = { ...entryFromRows(st, r.data || []), has_sales_tax: st.has_sales_tax };
    setTable({ entries, states: s.data, rules: r.data || [], live: true });
  }, []);
  useEffect(() => { load(); }, [load]);
  return [table, load];
}
