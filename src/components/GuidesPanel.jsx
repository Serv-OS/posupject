import { useEffect, useMemo, useState } from 'react';
import { BookOpen, ExternalLink, Plus, Pencil, Trash2, ChevronDown, ChevronRight } from 'lucide-react';
import { supabase } from '../lib/supabase';

// User Guides (Peter, 30 Nov 2026: "I can then compile a list of all user
// guides for every feature here"; "these need to be inline with features not
// bugs"). One row per module (the shared `features` pool), and under it the
// guides for that module. A guide is a backlog item in the User Guides project
// carrying the 'guide' label; its description holds the Google Doc link. The
// other items already in that project stay on its Board for Peter to move.

export const GUIDE_LABEL = 'guide';
const URL_RE = /https?:\/\/\S+/;
export const guideLink = (item) => (String(item?.description || '').match(URL_RE) || [])[0] || null;
export const isGuide = (item) => (item?.labels || []).includes(GUIDE_LABEL);

export default function GuidesPanel({ project, profile }) {
  const [modules, setModules] = useState([]);
  const [guides, setGuides] = useState([]);
  const [buckets, setBuckets] = useState([]);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null); // { id?, feature_id, title, link, newModule }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [openIds, setOpenIds] = useState({});
  const [showEmpty, setShowEmpty] = useState(false);
  const toggle = (id) => setOpenIds(o => ({ ...o, [id]: !o[id] }));
  const canWrite = profile.role === 'owner' || profile.role === 'editor';

  useEffect(() => { load(); }, [project.id]);

  const load = async () => {
    const [f, i, b] = await Promise.all([
      supabase.from('features').select('*').order('name'),
      supabase.from('backlog_items').select('*').eq('backlog_project_id', project.id).contains('labels', [GUIDE_LABEL]),
      supabase.from('buckets').select('id, name, position').eq('backlog_project_id', project.id).order('position'),
    ]);
    setModules(f.data || []);
    setGuides(i.data || []);
    setBuckets(b.data || []);
  };

  const byModule = useMemo(() => {
    const map = {};
    guides.forEach(g => { const k = g.feature_id || 'none'; (map[k] = map[k] || []).push(g); });
    Object.values(map).forEach(l => l.sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || (a.title || '').localeCompare(b.title || '')));
    return map;
  }, [guides]);

  const q = search.trim().toLowerCase();
  const shown = modules.filter(m => !q || m.name.toLowerCase().includes(q)
    || (byModule[m.id] || []).some(g => (g.title || '').toLowerCase().includes(q)));
  const covered = modules.filter(m => byModule[m.id]?.length).length;
  const withGuides = shown.filter(m => byModule[m.id]?.length);
  const withoutGuides = q ? [] : modules.filter(m => !byModule[m.id]?.length);
  const unlinked = (byModule.none || []).filter(g => !q || (g.title || '').toLowerCase().includes(q));

  const startAdd = (m) => setEditing({ feature_id: m?.id || '', title: m ? `${m.name} User Guide` : '', link: '', newModule: '' });
  const startEdit = (g) => setEditing({ id: g.id, feature_id: g.feature_id || '', title: g.title || '', link: guideLink(g) || g.description || '', newModule: '' });

  const save = async (e) => {
    e.preventDefault();
    if (!editing.title.trim()) return;
    setBusy(true); setErr('');
    try {
      let featureId = editing.feature_id;
      if (featureId === '__new') {
        const name = editing.newModule.trim();
        if (!name) throw new Error('Type the new module name.');
        const { data, error } = await supabase.from('features').insert({ project_id: project.id, name, color: '#E8743C' }).select().single();
        if (error) throw error;
        featureId = data.id;
      }
      const row = { title: editing.title.trim(), description: editing.link.trim() || null, feature_id: featureId || null };
      if (editing.id) {
        const { error } = await supabase.from('backlog_items').update(row).eq('id', editing.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('backlog_items').insert({
          ...row, backlog_project_id: project.id, bucket_id: buckets[0]?.id || null,
          type: 'task', priority: 'P2', labels: [GUIDE_LABEL], position: (byModule[featureId] || []).reduce((n, g) => Math.max(n, g.position ?? 0), 0) + 1, created_by: profile.id,
        });
        if (error) throw error;
      }
      setEditing(null);
      load();
    } catch (x) {
      setErr(x.message || 'Could not save.');
    } finally { setBusy(false); }
  };

  const remove = async (g) => {
    if (!confirm(`Remove "${g.title}" from User Guides? The Google Doc itself is not touched.`)) return;
    await supabase.from('backlog_items').delete().eq('id', g.id);
    load();
  };

  const input = 'w-full px-3 py-2 bg-card border border-bdr rounded text-sm text-paper placeholder-dim focus:outline-none focus:border-ember';
  const label = 'text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block';

  const GuideRow = ({ g }) => {
    const link = guideLink(g);
    return (
      <div className="flex items-center gap-2 py-1.5">
        <BookOpen size={14} className="text-dim shrink-0" />
        {link
          ? <a href={link} target="_blank" rel="noreferrer" className="text-sm text-paper hover:text-ember inline-flex items-center gap-1 min-w-0">
              <span className="truncate">{g.title}</span><ExternalLink size={12} className="shrink-0" />
            </a>
          : <span className="text-sm text-paper truncate">{g.title} <span className="text-xs text-dim">(no link yet)</span></span>}
        {canWrite && (
          <span className="ml-auto flex gap-1 shrink-0">
            <button onClick={() => startEdit(g)} title="Edit" className="p-1 text-muted hover:text-paper"><Pencil size={13} /></button>
            <button onClick={() => remove(g)} title="Remove" className="p-1 text-muted hover:text-red-600"><Trash2 size={13} /></button>
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 border-b border-bdr flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-lg font-bold text-paper">User Guides</div>
          <div className="text-[10px] text-dim font-mono uppercase tracking-[0.18em]">{covered} of {modules.length} modules have a guide</div>
        </div>
        <div className="flex gap-2 items-center">
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search guides"
            className="px-3 py-1.5 bg-card border border-bdr rounded text-sm text-paper placeholder-dim focus:outline-none focus:border-ember w-48" />
          {canWrite && (
            <button onClick={() => startAdd(null)} className="px-3 py-1.5 bg-ember text-ink text-sm font-semibold rounded hover:bg-ember-deep transition inline-flex items-center gap-1">
              <Plus size={14} /> Add guide
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl space-y-3">
          {editing && (
            <form onSubmit={save} className="bg-card border border-ember/30 rounded-xl p-5 space-y-3">
              <div className="text-sm font-semibold text-paper">{editing.id ? 'Edit guide' : 'New guide'}</div>
              <div>
                <label className={label}>Module</label>
                <select className={input} value={editing.feature_id} onChange={e => {
                  const v = e.target.value; const m = modules.find(x => x.id === v);
                  setEditing(d => ({ ...d, feature_id: v, title: !d.id && m && (!d.title || d.title.endsWith(' User Guide')) ? `${m.name} User Guide` : d.title }));
                }}>
                  <option value="">Pick a module</option>
                  {modules.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                  <option value="__new">+ New module</option>
                </select>
              </div>
              {editing.feature_id === '__new' && (
                <div>
                  <label className={label}>New module name</label>
                  <input className={input} value={editing.newModule} autoFocus placeholder="e.g. Payroll"
                    onChange={e => { const v = e.target.value; setEditing(d => ({ ...d, newModule: v, title: !d.id ? (v ? `${v} User Guide` : '') : d.title })); }} />
                </div>
              )}
              <div>
                <label className={label}>Guide name</label>
                <input className={input} value={editing.title} onChange={e => setEditing(d => ({ ...d, title: e.target.value }))} placeholder="e.g. Payroll User Guide" />
              </div>
              <div>
                <label className={label}>Google Doc link</label>
                <input className={input} value={editing.link} onChange={e => setEditing(d => ({ ...d, link: e.target.value }))} placeholder="https://docs.google.com/document/d/..." />
              </div>
              {err && <div className="text-sm text-red-600">{err}</div>}
              <div className="flex gap-2">
                <button type="submit" disabled={busy || !editing.title.trim()} className="px-4 py-2 bg-ember text-ink rounded text-sm font-semibold disabled:opacity-50">{busy ? 'Saving' : 'Save guide'}</button>
                <button type="button" onClick={() => { setEditing(null); setErr(''); }} className="px-4 py-2 bg-card border border-bdr rounded text-sm text-muted">Cancel</button>
              </div>
            </form>
          )}

          {/* FAQ style: one line per module that has a guide; click to open it. */}
          <div className="bg-card border border-bdr rounded-xl divide-y divide-bdr overflow-hidden">
            {withGuides.map(m => {
              const list = byModule[m.id] || [];
              const open = q ? true : !!openIds[m.id];
              return (
                <div key={m.id}>
                  <button onClick={() => toggle(m.id)} className="w-full px-5 py-3 flex items-center gap-3 text-left hover:bg-[var(--panel-bg)]">
                    {open ? <ChevronDown size={16} className="text-dim shrink-0" /> : <ChevronRight size={16} className="text-dim shrink-0" />}
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: m.color || '#E8743C' }} />
                    <span className="text-base font-semibold text-paper flex-1">{m.name}</span>
                    <span className="text-xs text-dim">{list.length} {list.length === 1 ? 'guide' : 'guides'}</span>
                  </button>
                  {open && (
                    <div className="px-5 pb-3 pl-12">
                      {list.map(g => <GuideRow key={g.id} g={g} />)}
                      {canWrite && (
                        <button onClick={() => startAdd(m)} className="mt-1 text-xs text-muted hover:text-paper inline-flex items-center gap-1">
                          <Plus size={12} /> Another guide for {m.name}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {!withGuides.length && <div className="px-5 py-6 text-sm text-dim text-center">{q ? 'No guides match.' : 'No guides yet. Press Add guide.'}</div>}
          </div>

          {withoutGuides.length > 0 && (
            <div className="text-sm">
              <button onClick={() => setShowEmpty(v => !v)} className="text-muted hover:text-paper inline-flex items-center gap-1">
                {showEmpty ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Modules with no guide yet ({withoutGuides.length})
              </button>
              {showEmpty && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {withoutGuides.map(m => (
                    <button key={m.id} disabled={!canWrite} onClick={() => startAdd(m)}
                      className="px-2.5 py-1 text-xs border border-bdr rounded-full text-muted hover:text-paper hover:border-ember inline-flex items-center gap-1">
                      {canWrite && <Plus size={11} />} {m.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {unlinked.length > 0 && (
            <div className="bg-card border border-bdr rounded-xl px-5 py-3">
              <div className="text-base font-semibold text-paper">Not linked to a module</div>
              <div className="mt-1">{unlinked.map(g => <GuideRow key={g.id} g={g} />)}</div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
