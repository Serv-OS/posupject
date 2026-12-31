import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import EntityPicker from './EntityPicker.jsx';

// Food hall groups (Peter, 31 Dec 2026). A food hall is ONE company and its
// units are its own sites (Peter: "the food hall would be the company, then
// it would be locations inside the food hall"). A unit that is its own
// business can also be its own company, marked Part of the hall. On a hall
// this card lists the units and finds sites to add; on a unit company it
// says which hall it is part of.
export default function FoodHallCard({ company, profile, onNavigate, onChanged }) {
  const [parent, setParent] = useState(null);
  const [units, setUnits] = useState([]);       // [{ company, sites: [] }] unit companies
  const [ownSites, setOwnSites] = useState([]); // the hall's own sites = its units
  const [siteQ, setSiteQ] = useState('');
  const [siteHits, setSiteHits] = useState([]);
  const [picking, setPicking] = useState(null); // 'parent' | 'unit' | null
  const [busy, setBusy] = useState(false);
  const canWrite = profile.role === 'owner' || profile.role === 'editor';

  const load = async () => {
    const [p, kids, own] = await Promise.all([
      company.parent_company_id ? supabase.from('companies').select('id, name').eq('id', company.parent_company_id).maybeSingle() : Promise.resolve({ data: null }),
      supabase.from('companies').select('id, name').eq('parent_company_id', company.id).order('name'),
      supabase.from('locations').select('id, name, venue_code, status').eq('company_id', company.id).order('name'),
    ]);
    setOwnSites(own.data || []);
    setParent(p.data || null);
    const ids = (kids.data || []).map(k => k.id);
    const { data: sites } = ids.length ? await supabase.from('locations').select('id, name, company_id, venue_code, status').in('company_id', ids).order('name') : { data: [] };
    setUnits((kids.data || []).map(k => ({ company: k, sites: (sites || []).filter(s => s.company_id === k.id) })));
  };
  useEffect(() => { load(); }, [company.id, company.parent_company_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const setPartOf = async (companyId, parentId) => {
    if (companyId === parentId) return;
    setBusy(true);
    const { error } = await supabase.from('companies').update({ parent_company_id: parentId }).eq('id', companyId);
    setBusy(false);
    if (error) { alert('Could not save: ' + error.message); return; }
    setPicking(null);
    if (companyId === company.id) onChanged?.(); else load();
  };

  // Find sites to make units of this hall (any site, also one with no company).
  useEffect(() => {
    const q = siteQ.replace(/[,()%*]/g, ' ').trim();
    if (!q) { setSiteHits([]); return; }
    const h = setTimeout(async () => {
      const { data } = await supabase.from('locations').select('id, name, company_id, venue_code, company:companies(name)')
        .ilike('name', `%${q}%`).neq('company_id', company.id).order('name').limit(60);
      // .neq drops rows with no company in PostgREST, so fetch those too.
      const { data: loose } = await supabase.from('locations').select('id, name, company_id, venue_code')
        .ilike('name', `%${q}%`).is('company_id', null).order('name').limit(60);
      const all = [...(loose || []), ...(data || [])];
      setSiteHits(all.filter((l, i) => all.findIndex(x => x.id === l.id) === i).sort((a, b) => a.name.localeCompare(b.name)));
    }, 200);
    return () => clearTimeout(h);
  }, [siteQ, ownSites]); // eslint-disable-line react-hooks/exhaustive-deps

  // Move these sites onto the hall: they become its units.
  const addSites = async (sites) => {
    if (!sites.length) return;
    const elsewhere = sites.filter(l => l.company_id);
    const msg = sites.length > 1 ? `Add ${sites.length} sites to ${company.name} as units?` : null;
    const warn = elsewhere.length ? `\n\n${elsewhere.length === 1 ? `${elsewhere[0].name} is on ${elsewhere[0].company?.name || 'another company'}` : `${elsewhere.length} of them are on other companies`} and will move to ${company.name}.` : '';
    if ((msg || warn) && !confirm((msg || `Add ${sites[0].name} to ${company.name}?`) + warn)) return;
    setBusy(true);
    const { error } = await supabase.from('locations').update({ company_id: company.id }).in('id', sites.map(l => l.id));
    setBusy(false);
    if (error) { alert('Could not add: ' + error.message); return; }
    setSiteQ(''); setSiteHits([]);
    load(); onChanged?.();
  };

  // A new site on the hall.
  const newSite = async () => {
    const name = prompt(`New unit site in ${company.name} (for example CW - Pizza Co):`);
    if (!name?.trim()) return;
    setBusy(true);
    const { error } = await supabase.from('locations').insert({
      company_id: company.id, name: name.trim(), owner_id: profile.id,
      address: company.address || null, city: company.city || null, postcode: company.postcode || null, country: company.country || null,
    });
    setBusy(false);
    if (error) { alert('Could not add the site: ' + error.message); return; }
    load(); onChanged?.();
  };

  // A brand new unit: its company (Part of this hall) and its site, in one go.
  const newUnit = async () => {
    const name = prompt('Unit company name (for example Pizza Co Ltd):');
    if (!name?.trim()) return;
    const site = prompt('Its site name in the hall (for example Pizza Co, Harbour Food Hall):', name.trim());
    setBusy(true);
    const { data: co, error } = await supabase.from('companies').insert({
      name: name.trim(), parent_company_id: company.id, country: company.country || null,
      address: company.address || null, city: company.city || null, postcode: company.postcode || null,
      owner_id: profile.id, created_by: profile.id,
    }).select('id').single();
    if (!error && site?.trim()) {
      await supabase.from('locations').insert({
        company_id: co.id, name: site.trim(), owner_id: profile.id,
        address: company.address || null, city: company.city || null, postcode: company.postcode || null, country: company.country || null,
      });
    }
    setBusy(false);
    if (error) { alert('Could not add the unit: ' + error.message); return; }
    load();
  };

  const isHall = units.length > 0 || ownSites.length > 1;
  const unitCount = ownSites.length + units.length;
  const row = 'flex items-center gap-3 p-3 glass-inner rounded-xl';

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-bdr flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-bold text-paper">Food hall</h3>
          {isHall && <span className="text-xs text-dim font-mono">({unitCount} unit{unitCount === 1 ? '' : 's'})</span>}
        </div>
        {canWrite && !parent && (
          <div className="flex gap-3">
            <button onClick={() => setPicking(picking === 'unit' ? null : 'unit')} className="text-xs text-ember hover:text-ember-deep font-medium">{picking === 'unit' ? 'Done' : '+ Unit'}</button>
          </div>
        )}
      </div>
      <div className="p-4 space-y-2">
        {/* Part of */}
        {parent ? (
          <div className={row}>
            <div className="flex-1 min-w-0">
              <div className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim">Part of</div>
              <button onClick={() => onNavigate?.('company', parent.id)} className="text-sm font-semibold text-ember hover:underline text-left">{parent.name}</button>
              <div className="text-[11px] text-muted">The hall pays this unit's bills unless a quote says otherwise.</div>
            </div>
            {canWrite && <button disabled={busy} onClick={() => { if (confirm(`Take ${company.name} out of ${parent.name}?`)) setPartOf(company.id, null); }} className="text-xs text-red-600 hover:underline shrink-0">Remove</button>}
          </div>
        ) : !isHall && (
          <div className="text-xs text-muted">
            Not part of a food hall.
            {canWrite && <button onClick={() => setPicking(picking === 'parent' ? null : 'parent')} className="ml-2 text-ember hover:text-ember-deep font-medium">{picking === 'parent' ? 'Cancel' : 'Set Part of'}</button>}
          </div>
        )}
        {picking === 'parent' && (
          <div className="border border-bdr rounded-xl p-2 bg-card/40">
            <EntityPicker table="companies" searchCols={['name']} placeholder="Search for the food hall…"
              exclude={new Set([company.id])} labelOf={c => c.name} onPick={c => setPartOf(company.id, c.id)} />
          </div>
        )}

        {/* Units of a hall */}
        {picking === 'unit' && (
          <div className="border border-bdr rounded-xl p-2 bg-card/40 space-y-2">
            <input autoFocus value={siteQ} onChange={e => setSiteQ(e.target.value)} placeholder="Search sites to add, for example CW…"
              className="w-full px-3 py-2 bg-card border border-bdr rounded text-sm text-paper placeholder-dim focus:outline-none focus:border-ember" />
            {siteHits.length > 1 && (
              <button onClick={() => addSites(siteHits)} disabled={busy} className="w-full btn-glass px-3 py-2 rounded-xl text-xs font-semibold">
                Add all {siteHits.length} sites as units
              </button>
            )}
            {siteHits.length > 0 && (
              <div className="max-h-64 overflow-y-auto border border-bdr rounded-lg divide-y divide-bdr">
                {siteHits.map(l => (
                  <button key={l.id} type="button" disabled={busy} onClick={() => addSites([l])} className="w-full text-left px-3 py-2 hover:bg-ember/10 transition">
                    <div className="text-sm text-paper truncate">{l.name}</div>
                    <div className="text-xs text-dim truncate">{l.company_id ? `On ${l.company?.name || 'another company'}: moves here` : 'No company yet'}</div>
                  </button>
                ))}
              </div>
            )}
            {siteQ.trim() && siteHits.length === 0 && <div className="text-xs text-dim italic px-1">No sites match.</div>}
            <button onClick={newSite} disabled={busy} className="w-full text-xs text-ember hover:text-ember-deep font-medium py-1">+ New site in {company.name}</button>
            <details className="text-xs">
              <summary className="cursor-pointer text-dim">A unit that is its own business (own company)</summary>
              <div className="pt-2 space-y-2">
                <EntityPicker table="companies" searchCols={['name']} placeholder="Search a company to add as a unit…" autoFocus={false}
                  exclude={new Set([company.id, ...units.map(u => u.company.id)])}
                  labelOf={c => c.name} subOf={c => (c.parent_company_id ? 'already part of a food hall' : '')}
                  onPick={c => setPartOf(c.id, company.id)} />
                <button onClick={newUnit} disabled={busy} className="w-full text-xs text-ember hover:text-ember-deep font-medium py-1">+ Create a new unit company and its site</button>
              </div>
            </details>
          </div>
        )}
        {ownSites.length > 1 && ownSites.map(l => (
          <div key={l.id} className={row}>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-paper truncate">{l.name}</div>
              <div className="text-xs text-muted truncate">{l.venue_code || 'No venue code yet'}</div>
            </div>
          </div>
        ))}
        {units.map(u => (
          <div key={u.company.id} className={row}>
            <div className="flex-1 min-w-0">
              <button onClick={() => onNavigate?.('company', u.company.id)} className="text-sm font-medium text-paper hover:text-ember text-left">{u.company.name}</button>
              <div className="text-xs text-muted truncate">
                {u.sites.length ? u.sites.map(s => [s.name, s.venue_code].filter(Boolean).join(' ')).join(', ') : <span className="text-amber-600">No site yet. Open the unit and add one.</span>}
              </div>
            </div>
            {canWrite && <button disabled={busy} title="Take this unit out of the hall" onClick={() => { if (confirm(`Take ${u.company.name} out of ${company.name}?`)) setPartOf(u.company.id, null); }} className="text-red-400 hover:text-red-600 font-bold leading-none px-1 shrink-0">×</button>}
          </div>
        ))}
        {!isHall && !parent && <div className="text-[11px] text-dim">A food hall is one company with a site for each unit. Click + Unit to add its sites.</div>}
        {isHall && <div className="text-[11px] text-dim">Quote the hall once: each line can be for one unit or for all units. The hall signs once and gets one bill.</div>}
      </div>
    </div>
  );
}
