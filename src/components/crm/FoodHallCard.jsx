import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import EntityPicker from './EntityPicker.jsx';

// Food hall groups (Peter, 31 Dec 2026). A food hall is a company that pays
// for its units; each unit is its own company, marked Part of the hall, with
// its own site. On a unit this card says which hall it is part of; on a hall
// it lists the units and adds new ones.
export default function FoodHallCard({ company, profile, onNavigate, onChanged }) {
  const [parent, setParent] = useState(null);
  const [units, setUnits] = useState([]);       // [{ company, sites: [] }]
  const [picking, setPicking] = useState(null); // 'parent' | 'unit' | null
  const [busy, setBusy] = useState(false);
  // Find a unit by its SITE (Peter, 31 Dec 2026: the CW kitchens were sites
  // with no company, so a company search found nothing).
  const [siteQ, setSiteQ] = useState('');
  const [siteHits, setSiteHits] = useState([]);
  const canWrite = profile.role === 'owner' || profile.role === 'editor';

  const load = async () => {
    const [p, kids] = await Promise.all([
      company.parent_company_id ? supabase.from('companies').select('id, name').eq('id', company.parent_company_id).maybeSingle() : Promise.resolve({ data: null }),
      supabase.from('companies').select('id, name').eq('parent_company_id', company.id).order('name'),
    ]);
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

  useEffect(() => {
    const q = siteQ.replace(/[,()%*]/g, ' ').trim();
    if (!q) { setSiteHits([]); return; }
    const h = setTimeout(async () => {
      const { data } = await supabase.from('locations').select('id, name, company_id, venue_code, company:companies(id, name, parent_company_id)')
        .ilike('name', `%${q}%`).order('name').limit(60);
      const mine = new Set([company.id, ...units.map(u => u.company.id)]);
      setSiteHits((data || []).filter(l => !mine.has(l.company_id)));
    }, 200);
    return () => clearTimeout(h);
  }, [siteQ, units]); // eslint-disable-line react-hooks/exhaustive-deps

  // "CW - Dodo Chicken" -> "Dodo Chicken": the unit company is named after
  // the kitchen, without the hall's short prefix. Rename it any time.
  const unitNameFromSite = (n) => { const i = n.indexOf(' - '); return (i > 0 && i <= 20 ? n.slice(i + 3) : n).trim() || n; };

  // Make these sites units of the hall. A site on its own company: that
  // company joins the hall. A site with no company: a unit company is made
  // for it, Part of the hall, and the site moves onto it.
  const addSites = async (sites) => {
    if (!sites.length) return;
    if (sites.length > 1 && !confirm(`Add ${sites.length} sites as units of ${company.name}?`)) return;
    setBusy(true);
    let failed = 0;
    for (const l of sites) {
      if (l.company_id) {
        const { error } = await supabase.from('companies').update({ parent_company_id: company.id }).eq('id', l.company_id);
        if (error) failed++;
        continue;
      }
      const { data: co, error } = await supabase.from('companies').insert({
        name: unitNameFromSite(l.name), parent_company_id: company.id, country: company.country || null,
        address: company.address || null, city: company.city || null, postcode: company.postcode || null,
        owner_id: profile.id, created_by: profile.id,
      }).select('id').single();
      if (error) { failed++; continue; }
      const { error: e2 } = await supabase.from('locations').update({ company_id: co.id }).eq('id', l.id);
      if (e2) failed++;
    }
    setBusy(false);
    if (failed) alert(`${failed} could not be added. Try those again.`);
    setSiteQ(''); setSiteHits([]);
    load();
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

  const isHall = units.length > 0;
  const row = 'flex items-center gap-3 p-3 glass-inner rounded-xl';

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-bdr flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-bold text-paper">Food hall</h3>
          {isHall && <span className="text-xs text-dim font-mono">({units.length} unit{units.length === 1 ? '' : 's'})</span>}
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
            <EntityPicker table="companies" searchCols={['name']} placeholder="Search a company to add as a unit…"
              exclude={new Set([company.id, ...units.map(u => u.company.id)])}
              labelOf={c => c.name} subOf={c => (c.parent_company_id ? 'already part of a food hall' : '')}
              onPick={c => setPartOf(c.id, company.id)} />
            <div className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim pt-1">Or find its site</div>
            <input value={siteQ} onChange={e => setSiteQ(e.target.value)} placeholder="Search sites, for example CW…"
              className="w-full px-3 py-2 bg-card border border-bdr rounded text-sm text-paper placeholder-dim focus:outline-none focus:border-ember" />
            {siteHits.length > 1 && (
              <button onClick={() => addSites(siteHits.filter(l => l.company?.id !== company.id))} disabled={busy} className="w-full btn-glass px-3 py-2 rounded-xl text-xs font-semibold">
                Add all {siteHits.length} sites as units
              </button>
            )}
            {siteHits.length > 0 && (
              <div className="max-h-60 overflow-y-auto border border-bdr rounded-lg divide-y divide-bdr">
                {siteHits.map(l => (
                  <button key={l.id} type="button" disabled={busy} onClick={() => addSites([l])} className="w-full text-left px-3 py-2 hover:bg-ember/10 transition">
                    <div className="text-sm text-paper truncate">{l.name}</div>
                    <div className="text-xs text-dim truncate">
                      {l.company ? `${l.company.name}${l.company.parent_company_id ? ' · already part of a food hall' : ''}` : `No company yet: adds unit "${unitNameFromSite(l.name)}"`}
                    </div>
                  </button>
                ))}
              </div>
            )}
            {siteQ.trim() && siteHits.length === 0 && <div className="text-xs text-dim italic px-1">No sites match.</div>}
            <button onClick={newUnit} disabled={busy} className="w-full text-xs text-ember hover:text-ember-deep font-medium py-1">+ Create a new unit company and its site</button>
          </div>
        )}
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
        {isHall && <div className="text-[11px] text-dim">Quote the hall once: each line can be for one unit or for all units. The hall signs once and gets one bill.</div>}
      </div>
    </div>
  );
}
