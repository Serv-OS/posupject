import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  BookOpen, ExternalLink, Plus, Pencil, Trash2, ChevronDown, ChevronRight, ArrowLeft, Sparkles, Search,
  Heading2, Heading3, Bold, ListOrdered, List, Lightbulb, AlertTriangle, Link2, Image as ImageIcon, History, Eye, Clock, CornerDownLeft, X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { slug, toc, readMinutes, matches, wrapSelection, insertBlock, htmlToMarkdown } from '../lib/guides';
import SearchSelect from './SearchSelect.jsx';

// User Guides (Peter, 30 Nov 2026): "be able to add info into them rather than
// an external doc link then the AI could read these and advise! Make this a
// much more robust guide and how to do things experience."
//
// A guide is a page written here (markdown) under a module, with an optional
// Google Doc link. Every save keeps the old version (guide_versions, by
// trigger). "Ask the guides" sends the question to ai-ask with scope 'guides',
// which answers only from what is written here. Peter decides what goes in:
// nothing here adds guides on its own.

const FN = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
const AUDIENCE = { staff: 'Staff', customer: 'Customers', both: 'Staff and customers' };
const nodeText = (n) => (n?.type === 'text' ? n.value : (n?.children || []).map(nodeText).join(''));
const when = (ts) => ts ? new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

const STARTER = `## Before you start

- What the person needs set up first

## Step 1: First thing to do

1. Go to ...
2. Press ...

> **Tip:** A shortcut or something worth knowing.

## Step 2: Next thing

1. ...

## Common questions

**What if ...?**
Answer.
`;

export default function GuidesPanel({ project, profile }) {
  const [modules, setModules] = useState([]);
  const [guides, setGuides] = useState([]);
  const [people, setPeople] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  const [screen, setScreen] = useState({ mode: 'list' }); // list | read | edit
  const canWrite = profile.role === 'owner' || profile.role === 'editor';

  const load = async () => {
    const [f, g, p] = await Promise.all([
      supabase.from('features').select('*').order('name'),
      supabase.from('guides').select('id, feature_id, title, summary, body, external_url, audience, status, tags, position, created_by, updated_by, created_at, updated_at'),
      supabase.from('profiles').select('id, display_name, email'),
    ]);
    setModules(f.data || []);
    setGuides(g.data || []);
    setPeople(p.data || []);
    setMissing(!!g.error);
    setLoaded(true);
  };
  useEffect(() => { load(); }, [project.id]);

  const moduleOf = (g) => modules.find(m => m.id === g?.feature_id);
  const person = (id) => { const p = people.find(x => x.id === id); return p ? (p.display_name || p.email) : ''; };
  const open = (id) => setScreen({ mode: 'read', id });

  if (loaded && missing) {
    return <div className="p-8 text-sm text-muted">User Guides needs a database update. Run SQL file 137_guides.sql in Supabase, then reload.</div>;
  }

  const current = guides.find(g => g.id === screen.id);
  if (screen.mode === 'read' && current) {
    return <GuideReader guide={current} module={moduleOf(current)} person={person} canWrite={canWrite}
      onBack={() => setScreen({ mode: 'list' })} onEdit={() => setScreen({ mode: 'edit', id: current.id })}
      onRestored={load} />;
  }
  if (screen.mode === 'edit') {
    return <GuideEditor guide={current || screen.draft} modules={modules} profile={profile} project={project} guides={guides}
      onCancel={() => setScreen(current ? { mode: 'read', id: current.id } : { mode: 'list' })}
      onSaved={async (id) => { await load(); setScreen(id ? { mode: 'read', id } : { mode: 'list' }); }} />;
  }
  return <GuideList modules={modules} guides={guides} canWrite={canWrite} loaded={loaded} moduleOf={moduleOf} person={person}
    onOpen={open} onAdd={(m) => setScreen({ mode: 'edit', draft: { feature_id: m?.id || '', title: m ? `${m.name}: ` : '', body: STARTER, status: 'draft', audience: 'staff', tags: [] } })} />;
}

/* ── List ─────────────────────────────────────────────────────────────────── */

function GuideList({ modules, guides, canWrite, loaded, moduleOf, person, onOpen, onAdd }) {
  const [search, setSearch] = useState('');
  const [openIds, setOpenIds] = useState({});
  const [showEmpty, setShowEmpty] = useState(false);
  const q = search.trim();

  const byModule = useMemo(() => {
    const map = {};
    guides.filter(g => matches(g, moduleOf(g)?.name, q))
      .forEach(g => { const k = g.feature_id || 'none'; (map[k] = map[k] || []).push(g); });
    Object.values(map).forEach(l => l.sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || (a.title || '').localeCompare(b.title || '')));
    return map;
  }, [guides, modules, q]);

  const hasGuide = (m) => guides.some(g => g.feature_id === m.id);
  const withGuides = modules.filter(m => byModule[m.id]?.length);
  const withoutGuides = q ? [] : modules.filter(m => !hasGuide(m));
  const covered = modules.filter(hasGuide).length;
  const unlinked = byModule.none || [];

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 border-b border-bdr flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-lg font-bold text-paper">User Guides</div>
          <div className="text-[10px] text-dim font-mono uppercase tracking-[0.18em]">{guides.length} guides · {covered} of {modules.length} modules covered</div>
        </div>
        {canWrite && (
          <button onClick={() => onAdd(null)} className="px-3 py-1.5 bg-ember text-ink text-sm font-semibold rounded hover:bg-ember-deep transition inline-flex items-center gap-1">
            <Plus size={14} /> Add guide
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="flex gap-6 items-start">
        <div className="max-w-3xl flex-1 min-w-0 space-y-4">
          <AskGuides onOpen={onOpen} disabled={!guides.some(g => g.body?.trim())} />

          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search every guide, word by word"
              className="w-full pl-9 pr-3 py-2 bg-card border border-bdr rounded-lg text-sm text-paper placeholder-dim focus:outline-none focus:border-ember" />
          </div>

          <div className="bg-card border border-bdr rounded-xl divide-y divide-bdr overflow-hidden">
            {withGuides.map(m => {
              const list = byModule[m.id];
              const isOpen = q ? true : !!openIds[m.id];
              return (
                <div key={m.id}>
                  <button onClick={() => setOpenIds(o => ({ ...o, [m.id]: !o[m.id] }))} className="w-full px-5 py-3 flex items-center gap-3 text-left hover:bg-[var(--panel-bg)]">
                    {isOpen ? <ChevronDown size={16} className="text-dim shrink-0" /> : <ChevronRight size={16} className="text-dim shrink-0" />}
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: m.color || '#E8743C' }} />
                    <span className="text-base font-semibold text-paper flex-1">{m.name}</span>
                    <span className="text-xs text-dim">{list.length} {list.length === 1 ? 'guide' : 'guides'}</span>
                  </button>
                  {isOpen && (
                    <div className="pb-2">
                      {list.map(g => <GuideRow key={g.id} g={g} onOpen={onOpen} />)}
                      {canWrite && !q && (
                        <button onClick={() => onAdd(m)} className="ml-12 mt-1 mb-1 text-xs text-muted hover:text-paper inline-flex items-center gap-1">
                          <Plus size={12} /> Another guide for {m.name}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {unlinked.length > 0 && (
              <div className="pb-2">
                <div className="px-5 py-3 text-base font-semibold text-paper">Not linked to a module</div>
                {unlinked.map(g => <GuideRow key={g.id} g={g} onOpen={onOpen} />)}
              </div>
            )}
            {loaded && !withGuides.length && !unlinked.length && (
              <div className="px-5 py-8 text-sm text-dim text-center">{q ? 'No guide mentions that.' : 'No guides yet. Press Add guide.'}</div>
            )}
          </div>

          {withoutGuides.length > 0 && (
            <div className="text-sm">
              <button onClick={() => setShowEmpty(v => !v)} className="text-muted hover:text-paper inline-flex items-center gap-1">
                {showEmpty ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Modules with no guide yet ({withoutGuides.length})
              </button>
              {showEmpty && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {withoutGuides.map(m => (
                    <button key={m.id} disabled={!canWrite} onClick={() => onAdd(m)}
                      className="px-2.5 py-1 text-xs border border-bdr rounded-full text-muted hover:text-paper hover:border-ember inline-flex items-center gap-1">
                      {canWrite && <Plus size={11} />} {m.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <RecentlyUpdated guides={guides} moduleOf={moduleOf} person={person} canWrite={canWrite} onOpen={onOpen} />
        </div>
      </div>
    </div>
  );
}

/* ── Recently updated (for training) ──────────────────────────────────────── */

// Peter, 30 Nov 2026: "a guides recently updated so people can see whats
// updated for training". Newest first; a dot marks anything changed since this
// person last opened User Guides (kept in this browser only).
const SEEN_KEY = 'guides_last_seen';
const ago = (ts) => {
  const mins = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000));
  if (mins < 60) return mins <= 1 ? 'just now' : `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} ${hrs === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.round(hrs / 24);
  if (days < 14) return days === 1 ? 'yesterday' : `${days} days ago`;
  return when(ts);
};

function RecentlyUpdated({ guides, moduleOf, person, canWrite, onOpen }) {
  const [lastSeen] = useState(() => { try { return localStorage.getItem(SEEN_KEY) || ''; } catch { return ''; } });
  useEffect(() => { try { localStorage.setItem(SEEN_KEY, new Date().toISOString()); } catch { /* private window */ } }, []);
  const list = guides
    .filter(g => canWrite || g.status === 'published')
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
    .slice(0, 10);
  return (
    <aside className="hidden lg:block w-80 shrink-0 sticky top-0">
      <div className="bg-card border border-bdr rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
          <Clock size={14} className="text-ember" />
          <span className="text-sm font-semibold text-paper flex-1">Recently updated</span>
          <span className="text-[10px] text-dim font-mono uppercase tracking-[0.14em]">For training</span>
        </div>
        {!list.length && <div className="px-4 py-6 text-xs text-dim text-center">Nothing yet.</div>}
        <div className="divide-y divide-bdr">
          {list.map(g => {
            const isNew = Math.abs(new Date(g.updated_at) - new Date(g.created_at)) < 5 * 60000;
            const unseen = lastSeen && new Date(g.updated_at) > new Date(lastSeen);
            const m = moduleOf(g);
            return (
              <button key={g.id} onClick={() => onOpen(g.id)} className="w-full text-left px-4 py-2.5 hover:bg-[var(--panel-bg)] flex gap-2.5">
                <span className={`w-1.5 h-1.5 rounded-full mt-2 shrink-0 ${unseen ? 'bg-ember' : 'bg-transparent'}`} title={unseen ? 'Changed since you last looked' : ''} />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-paper font-medium truncate">{g.title}</span>
                  <span className="flex items-center gap-1.5 mt-0.5 text-[11px] text-dim">
                    <span className={`px-1.5 py-px text-[9px] font-bold uppercase rounded ${isNew ? 'bg-green-100 text-green-700' : 'bg-blue-100 text-blue-700'}`}>{isNew ? 'New' : 'Updated'}</span>
                    {g.status === 'draft' && <span className="px-1.5 py-px text-[9px] font-bold uppercase rounded bg-amber-100 text-amber-700">Draft</span>}
                    <span className="truncate">{m?.name ? `${m.name} · ` : ''}{ago(g.updated_at)}{person(g.updated_by) ? ` · ${person(g.updated_by)}` : ''}</span>
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}

function GuideRow({ g, onOpen }) {
  return (
    <button onClick={() => onOpen(g.id)} className="w-full text-left pl-12 pr-5 py-2 flex items-start gap-2 hover:bg-[var(--panel-bg)]">
      <BookOpen size={14} className="text-dim shrink-0 mt-1" />
      <span className="flex-1 min-w-0">
        <span className="text-sm text-paper font-medium">{g.title}</span>
        {g.status === 'draft' && <span className="ml-2 px-1.5 py-0.5 text-[9px] font-bold uppercase rounded bg-amber-100 text-amber-700">Draft</span>}
        {g.audience !== 'staff' && <span className="ml-2 px-1.5 py-0.5 text-[9px] font-bold uppercase rounded bg-blue-100 text-blue-700">{AUDIENCE[g.audience]}</span>}
        {g.summary && <span className="block text-xs text-muted mt-0.5 truncate">{g.summary}</span>}
        {!g.body?.trim() && g.external_url && <span className="block text-xs text-dim mt-0.5">Google Doc only, nothing written here yet</span>}
      </span>
      {g.external_url && <ExternalLink size={12} className="text-dim shrink-0 mt-1.5" />}
    </button>
  );
}

/* ── Ask the guides ───────────────────────────────────────────────────────── */

function AskGuides({ onOpen, disabled }) {
  const [q, setQ] = useState('');
  const [thread, setThread] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const ask = async (e) => {
    e?.preventDefault();
    const text = q.trim();
    if (!text || busy) return;
    setQ(''); setError(''); setBusy(true);
    const next = [...thread, { role: 'user', content: text }];
    setThread(next);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${FN}/ai-ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify({ question: text, scope: { type: 'guides' }, history: thread }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'The assistant could not answer.');
      setThread([...next, { role: 'assistant', content: d.answer || '(no answer)' }]);
    } catch (x) { setError(x.message); }
    setBusy(false);
  };

  // Answers link guides as (#guide-<id>); those open the guide here.
  const link = ({ href, children }) => {
    const m = String(href || '').match(/^#guide-([0-9a-f-]{36})$/);
    if (m) return <a href={href} onClick={(e) => { e.preventDefault(); onOpen(m[1]); }} className="text-ember underline">{children}</a>;
    return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
  };

  return (
    <div className="bg-card border border-bdr rounded-xl p-4">
      <form onSubmit={ask} className="flex items-center gap-2">
        <Sparkles size={16} className="text-ember shrink-0" />
        <input value={q} onChange={e => setQ(e.target.value)} disabled={disabled}
          placeholder={disabled ? 'Write a guide here first, then ask how to do things' : 'Ask how to do something, e.g. how do I run payroll?'}
          className="flex-1 bg-transparent text-sm text-paper placeholder-dim focus:outline-none" />
        {thread.length > 0 && <button type="button" onClick={() => { setThread([]); setError(''); }} title="Clear" className="p-1 text-dim hover:text-paper"><X size={14} /></button>}
        <button type="submit" disabled={busy || !q.trim()} className="px-2.5 py-1 bg-ember text-ink text-xs font-semibold rounded disabled:opacity-40 inline-flex items-center gap-1">
          {busy ? 'Reading' : <>Ask <CornerDownLeft size={12} /></>}
        </button>
      </form>
      {(thread.length > 0 || error) && (
        <div className="mt-3 space-y-3 max-h-[420px] overflow-y-auto">
          {thread.map((m, i) => m.role === 'user'
            ? <div key={i} className="text-sm font-semibold text-paper">{m.content}</div>
            : <div key={i} className="text-sm text-paper guide-body"><ReactMarkdown components={{ a: link }}>{m.content}</ReactMarkdown></div>)}
          {busy && <div className="text-xs text-dim">Reading the guides…</div>}
          {error && <div className="text-sm text-red-600">{error}</div>}
        </div>
      )}
    </div>
  );
}

/* ── Reader ───────────────────────────────────────────────────────────────── */

function Markdown({ body }) {
  const counts = {};
  const heading = (Tag) => function H({ node, children }) {
    let id = slug(nodeText(node));
    counts[id] = (counts[id] || 0) + 1;
    if (counts[id] > 1) id = `${id}-${counts[id]}`;
    return <Tag id={id}>{children}</Tag>;
  };
  const quote = ({ node, children }) => {
    const t = nodeText(node).trim().toLowerCase();
    const warn = /^(warning|important|careful|do not|don't)/.test(t);
    return (
      <div className={`guide-callout ${warn ? 'guide-warn' : 'guide-tip'}`}>
        {warn ? <AlertTriangle size={16} className="shrink-0 mt-0.5" /> : <Lightbulb size={16} className="shrink-0 mt-0.5" />}
        <div className="min-w-0">{children}</div>
      </div>
    );
  };
  return (
    <div className="guide-body">
      <ReactMarkdown components={{
        h2: heading('h2'), h3: heading('h3'), blockquote: quote,
        a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
        img: ({ src, alt }) => <img src={src} alt={alt || ''} loading="lazy" />,
      }}>{body}</ReactMarkdown>
    </div>
  );
}

function GuideReader({ guide, module, person, canWrite, onBack, onEdit, onRestored }) {
  const [showHistory, setShowHistory] = useState(false);
  const contents = toc(guide.body);
  const jump = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-3 border-b border-bdr flex items-center gap-2 flex-wrap">
        <button onClick={onBack} className="inline-flex items-center gap-1 text-sm text-muted hover:text-paper"><ArrowLeft size={15} /> All guides</button>
        <div className="flex-1" />
        <button onClick={() => setShowHistory(h => !h)} className="px-2.5 py-1 text-xs border border-bdr rounded text-muted hover:text-paper inline-flex items-center gap-1"><History size={13} /> History</button>
        {guide.external_url && (
          <a href={guide.external_url} target="_blank" rel="noreferrer" className="px-2.5 py-1 text-xs border border-bdr rounded text-muted hover:text-paper inline-flex items-center gap-1"><ExternalLink size={13} /> Google Doc</a>
        )}
        {canWrite && <button onClick={onEdit} className="px-3 py-1 bg-ember text-ink text-xs font-semibold rounded inline-flex items-center gap-1"><Pencil size={13} /> Edit</button>}
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-5xl mx-auto px-6 py-6 flex gap-8">
          <article className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap text-xs mb-2">
              {module && <span className="px-2 py-0.5 rounded-full border font-semibold" style={{ borderColor: (module.color || '#E8743C') + '60', color: module.color || '#E8743C' }}>{module.name}</span>}
              {guide.status === 'draft' && <span className="px-1.5 py-0.5 text-[10px] font-bold uppercase rounded bg-amber-100 text-amber-700">Draft</span>}
              <span className="text-dim">For {AUDIENCE[guide.audience] || 'Staff'}</span>
            </div>
            <h1 className="text-2xl font-bold text-paper leading-tight">{guide.title}</h1>
            {guide.summary && <p className="text-base text-muted mt-2">{guide.summary}</p>}
            <div className="text-xs text-dim mt-2 flex items-center gap-3 flex-wrap">
              {guide.body?.trim() && <span className="inline-flex items-center gap-1"><Clock size={12} /> {readMinutes(guide.body)} min read</span>}
              <span>Updated {when(guide.updated_at)}{person(guide.updated_by) ? ` by ${person(guide.updated_by)}` : ''}</span>
              {(guide.tags || []).map(t => <span key={t} className="px-1.5 py-0.5 border border-bdr rounded">{t}</span>)}
            </div>

            {showHistory && <VersionHistory guide={guide} person={person} canWrite={canWrite} onRestored={() => { setShowHistory(false); onRestored(); }} />}

            <div className="mt-6">
              {guide.body?.trim()
                ? <Markdown body={guide.body} />
                : <div className="bg-card border border-bdr rounded-xl p-6 text-sm text-muted">
                    Nothing is written here yet{guide.external_url ? ', only the Google Doc link above' : ''}.
                    {canWrite && <> Press <b>Edit</b> and paste the guide in: the Google Doc formatting comes across. Once it is written here, the AI can read it.</>}
                  </div>}
            </div>
          </article>

          {contents.length > 1 && (
            <aside className="hidden lg:block w-56 shrink-0">
              <div className="sticky top-0">
                <div className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-2">In this guide</div>
                <nav className="flex flex-col gap-1 border-l border-bdr">
                  {contents.map(c => (
                    <button key={c.id} onClick={() => jump(c.id)}
                      className={`text-left text-xs text-muted hover:text-paper -ml-px border-l border-transparent hover:border-ember ${c.level === 3 ? 'pl-5' : 'pl-3'} py-0.5`}>
                      {c.text}
                    </button>
                  ))}
                </nav>
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}

function VersionHistory({ guide, person, canWrite, onRestored }) {
  const [versions, setVersions] = useState(null);
  const [view, setView] = useState(null);
  useEffect(() => {
    supabase.from('guide_versions').select('*').eq('guide_id', guide.id).order('created_at', { ascending: false }).limit(50)
      .then(({ data }) => setVersions(data || []));
  }, [guide.id, guide.updated_at]);

  const restore = async (v) => {
    if (!confirm(`Put back the version from ${new Date(v.created_at).toLocaleString('en-GB')}? What is there now is kept in the history.`)) return;
    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from('guides').update({ title: v.title, summary: v.summary, body: v.body || '', updated_by: user?.id }).eq('id', guide.id);
    onRestored();
  };

  return (
    <div className="mt-4 bg-card border border-bdr rounded-xl p-4">
      <div className="text-sm font-semibold text-paper mb-2">Earlier versions</div>
      {versions === null && <div className="text-xs text-dim">Loading…</div>}
      {versions?.length === 0 && <div className="text-xs text-dim">No earlier versions yet. Every save keeps the one before it.</div>}
      <div className="divide-y divide-bdr">
        {(versions || []).map(v => (
          <div key={v.id} className="py-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="text-paper">{new Date(v.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
              <span className="text-dim flex-1">{person(v.edited_by)}</span>
              <button onClick={() => setView(view === v.id ? null : v.id)} className="text-muted hover:text-paper inline-flex items-center gap-1"><Eye size={12} /> {view === v.id ? 'Hide' : 'View'}</button>
              {canWrite && <button onClick={() => restore(v)} className="text-ember hover:underline">Restore</button>}
            </div>
            {view === v.id && <div className="mt-2 p-3 border border-bdr rounded-lg max-h-80 overflow-y-auto"><div className="font-semibold text-paper mb-1">{v.title}</div><Markdown body={v.body || ''} /></div>}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Editor ───────────────────────────────────────────────────────────────── */

function Tool({ icon: Icon, title, onClick }) {
  return (
    <button type="button" title={title} onMouseDown={e => e.preventDefault()} onClick={onClick}
      className="p-1.5 rounded text-muted hover:text-paper hover:bg-[var(--panel-bg)]"><Icon size={15} /></button>
  );
}

function GuideEditor({ guide, modules, profile, project, guides, onCancel, onSaved }) {
  const isNew = !guide?.id;
  const [d, setD] = useState(() => ({
    title: guide?.title || '', summary: guide?.summary || '', body: guide?.body ?? STARTER,
    feature_id: guide?.feature_id || '', newModule: '', external_url: guide?.external_url || '',
    audience: guide?.audience || 'staff', status: guide?.status || 'draft', tags: (guide?.tags || []).join(', '),
  }));
  const [tab, setTab] = useState('write'); // phones: write or preview; wide screens show both
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState('');
  const [dirty, setDirty] = useState(false);
  const ta = useRef(null);

  const set = (k, v) => { setD(x => ({ ...x, [k]: v })); setDirty(true); };
  const input = 'w-full px-3 py-2 bg-card border border-bdr rounded text-sm text-paper placeholder-dim focus:outline-none focus:border-ember';
  const label = 'text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block';

  const applyBody = (value, s, e = s) => {
    set('body', value);
    requestAnimationFrame(() => { const t = ta.current; if (t) { t.focus(); t.setSelectionRange(s, e); } });
  };
  const wrap = (before, after, ph) => {
    const t = ta.current; if (!t) return;
    const r = wrapSelection(d.body, t.selectionStart, t.selectionEnd, before, after, ph);
    applyBody(r.value, r.start, r.end);
  };
  const block = (text) => {
    const t = ta.current; if (!t) return;
    const r = insertBlock(d.body, t.selectionEnd, text);
    applyBody(r.value, r.cursor);
  };

  // Paste from a Google Doc or a web page keeps headings, bold, lists and links.
  const onPaste = (e) => {
    const html = e.clipboardData?.getData('text/html');
    if (!html) return;
    const md = htmlToMarkdown(new DOMParser().parseFromString(html, 'text/html').body);
    if (!md) return;
    e.preventDefault();
    const t = ta.current;
    const s = t.selectionStart, en = t.selectionEnd;
    applyBody(d.body.slice(0, s) + md + d.body.slice(en), s + md.length);
  };

  const uploadImage = async (file) => {
    if (!file) return;
    setUploading(true); setErr('');
    const path = `guides/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const { error } = await supabase.storage.from('item-images').upload(path, file);
    if (error) { setErr(`Picture upload failed: ${error.message}`); setUploading(false); return; }
    const { data } = supabase.storage.from('item-images').getPublicUrl(path);
    block(`![${file.name.replace(/\.[^.]+$/, '')}](${data.publicUrl})`);
    setUploading(false);
  };

  const save = async () => {
    if (!d.title.trim()) { setErr('Give the guide a name.'); return; }
    setBusy(true); setErr('');
    try {
      let featureId = d.feature_id;
      if (featureId === '__new') {
        const name = d.newModule.trim();
        if (!name) throw new Error('Type the new module name.');
        const { data, error } = await supabase.from('features').insert({ project_id: project.id, name, color: '#E8743C' }).select().single();
        if (error) throw error;
        featureId = data.id;
      }
      const row = {
        title: d.title.trim(), summary: d.summary.trim() || null,
        body: d.body.trim() === STARTER.trim() ? '' : d.body,
        feature_id: featureId || null, external_url: d.external_url.trim() || null,
        audience: d.audience, status: d.status, updated_by: profile.id,
        tags: d.tags.split(',').map(s => s.trim()).filter(Boolean),
      };
      let id = guide?.id;
      if (isNew) {
        const pos = guides.filter(g => g.feature_id === row.feature_id).reduce((n, g) => Math.max(n, g.position ?? 0), 0) + 1;
        const { data, error } = await supabase.from('guides').insert({ ...row, position: pos, created_by: profile.id }).select('id').single();
        if (error) throw error;
        id = data.id;
      } else {
        const { error } = await supabase.from('guides').update(row).eq('id', id);
        if (error) throw error;
      }
      onSaved(id);
    } catch (x) { setErr(x.message || 'Could not save.'); setBusy(false); }
  };

  const remove = async () => {
    if (!confirm(`Delete "${guide.title}"? Its history goes with it. A linked Google Doc is not touched.`)) return;
    const { error } = await supabase.from('guides').delete().eq('id', guide.id);
    if (error) { setErr(error.message); return; }
    onSaved(null);
  };

  const cancel = () => { if (!dirty || confirm('Leave without saving your changes?')) onCancel(); };

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-3 border-b border-bdr flex items-center gap-2 flex-wrap">
        <button onClick={cancel} className="inline-flex items-center gap-1 text-sm text-muted hover:text-paper"><ArrowLeft size={15} /> {isNew ? 'All guides' : 'Back to the guide'}</button>
        <div className="flex-1" />
        {!isNew && <button onClick={remove} className="px-2.5 py-1 text-xs text-red-600 border border-red-500/30 rounded inline-flex items-center gap-1"><Trash2 size={13} /> Delete</button>}
        <button onClick={save} disabled={busy} className="px-4 py-1.5 bg-ember text-ink text-sm font-semibold rounded disabled:opacity-50">{busy ? 'Saving' : 'Save guide'}</button>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-6xl mx-auto px-6 py-5 space-y-4">
          {err && <div className="text-sm text-red-600">{err}</div>}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="md:col-span-2">
              <label className={label}>Guide name</label>
              <input className={input + ' text-base font-semibold'} value={d.title} onChange={e => set('title', e.target.value)} placeholder="e.g. Payroll: run a weekly pay run" autoFocus={isNew} />
            </div>
            <div className="md:col-span-2">
              <label className={label}>One line summary</label>
              <input className={input} value={d.summary} onChange={e => set('summary', e.target.value)} placeholder="What this guide helps someone do" />
            </div>
            <div>
              <label className={label}>Module</label>
              <SearchSelect className={input} value={d.feature_id} onChange={e => set('feature_id', e.target.value)}>
                <option value="">No module</option>
                {modules.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                <option value="__new">+ New module</option>
              </SearchSelect>
              {d.feature_id === '__new' && <input className={input + ' mt-2'} value={d.newModule} onChange={e => set('newModule', e.target.value)} placeholder="New module name" autoFocus />}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label}>Status</label>
                <SearchSelect className={input} value={d.status} onChange={e => set('status', e.target.value)}>
                  <option value="draft">Draft</option>
                  <option value="published">Published</option>
                </SearchSelect>
              </div>
              <div>
                <label className={label}>Who it is for</label>
                <SearchSelect className={input} value={d.audience} onChange={e => set('audience', e.target.value)}>
                  {Object.entries(AUDIENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </SearchSelect>
              </div>
            </div>
            <div>
              <label className={label}>Google Doc link (optional)</label>
              <input className={input} value={d.external_url} onChange={e => set('external_url', e.target.value)} placeholder="https://docs.google.com/document/d/..." />
            </div>
            <div>
              <label className={label}>Tags (comma separated)</label>
              <input className={input} value={d.tags} onChange={e => set('tags', e.target.value)} placeholder="weekly, US, setup" />
            </div>
          </div>

          <div>
            <div className="flex items-center gap-1 flex-wrap border border-bdr border-b-0 rounded-t-lg bg-card px-2 py-1">
              <Tool icon={Heading2} title="Section heading" onClick={() => block('## Section')} />
              <Tool icon={Heading3} title="Step heading" onClick={() => block('### Step: ')} />
              <Tool icon={Bold} title="Bold" onClick={() => wrap('**', '**', 'bold')} />
              <Tool icon={ListOrdered} title="Numbered steps" onClick={() => block('1. First\n2. Then\n3. Finally')} />
              <Tool icon={List} title="Bullet list" onClick={() => block('- One\n- Two')} />
              <Tool icon={Lightbulb} title="Tip box" onClick={() => block('> **Tip:** ')} />
              <Tool icon={AlertTriangle} title="Warning box" onClick={() => block('> **Warning:** ')} />
              <Tool icon={Link2} title="Link" onClick={() => wrap('[', '](https://)', 'link text')} />
              <label title="Add a picture" className={`p-1.5 rounded text-muted hover:text-paper hover:bg-[var(--panel-bg)] cursor-pointer ${uploading ? 'opacity-50 pointer-events-none' : ''}`}>
                <ImageIcon size={15} />
                <input type="file" accept="image/*" className="hidden" onChange={e => { uploadImage(e.target.files?.[0]); e.target.value = ''; }} />
              </label>
              {uploading && <span className="text-xs text-dim">Uploading…</span>}
              <div className="flex-1" />
              <div className="lg:hidden flex text-xs border border-bdr rounded overflow-hidden">
                <button onClick={() => setTab('write')} className={`px-2 py-0.5 ${tab === 'write' ? 'bg-ember text-ink' : 'text-muted'}`}>Write</button>
                <button onClick={() => setTab('preview')} className={`px-2 py-0.5 ${tab === 'preview' ? 'bg-ember text-ink' : 'text-muted'}`}>Preview</button>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 border border-bdr rounded-b-lg overflow-hidden">
              <textarea ref={ta} value={d.body} onChange={e => set('body', e.target.value)} onPaste={onPaste}
                placeholder="Write the guide, or paste it from a Google Doc"
                className={`${tab === 'preview' ? 'hidden lg:block' : ''} w-full min-h-[520px] p-4 bg-card text-sm text-paper font-mono leading-relaxed resize-y focus:outline-none lg:border-r border-bdr`} />
              <div className={`${tab === 'write' ? 'hidden lg:block' : ''} p-4 min-h-[520px] max-h-[75vh] overflow-y-auto`}>
                {d.body.trim() ? <Markdown body={d.body} /> : <div className="text-sm text-dim">The preview shows here.</div>}
              </div>
            </div>
            <div className="text-xs text-dim mt-2">
              Paste straight from a Google Doc and the headings, bold, lists and links come across. ## makes a section, 1. makes a step, &gt; makes a tip box. Every save keeps the previous version.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
