import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Plus, Upload } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { templatesOf, FIELDS, SAMPLE, merge, gaps, insertAt, readFile } from '../../lib/contracts.js';
import { Card } from '../crm/ui.jsx';
import { H } from '../money/MoneyHome.jsx';
import { Line, Go, Plain } from '../money/shared.jsx';
import SearchSelect from '../SearchSelect.jsx';
import { field } from './PersonSheet.jsx';
import { Words } from './StarterForm.jsx';

/* Contracts and offer letters: the ready made ones, and your own. A change
 * here is used for the next person, never for one already sent. */
export default function Contracts({ d, busy, go }) {
  const [edit, setEdit] = useState(null);
  const copy = (t) => setEdit({ kind: t.kind, body: t.body, name: `${t.name} (copy)` });
  const list = (kind) => templatesOf(d.templates, kind).map(t => <Line key={t.id} icon={FileText} title={t.name} sub={t.builtin ? 'Ready made. Copy it to change the words.' : `Changed ${new Date(t.updated_at || t.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`}>
    {t.builtin ? <Plain onClick={() => copy(t)}>Copy and change</Plain> : <><Plain onClick={() => setEdit(t)}>Change</Plain><Plain onClick={() => copy(t)}>Copy</Plain><Plain disabled={busy} onClick={() => confirm(`Delete ${t.name}? Contracts already sent are not touched.`) && go(async () => { const { error } = await supabase.from('wf_doc_templates').delete().eq('id', t.id); if (error) throw new Error(error.message); }, 'Deleted.')}>Delete</Plain></>}</Line>);
  const save = (f) => go(async () => { const row = { kind: f.kind, name: f.name.trim(), body: f.body, updated_at: new Date().toISOString() }, q = supabase.from('wf_doc_templates'), { error } = f.id ? await q.update(row).eq('id', f.id) : await q.insert(row); if (error) throw new Error(error.message); }, `${f.name.trim()} is saved.`);
  return <>
    <section><div className="flex items-end justify-between gap-3 flex-wrap mb-1"><H>Contracts</H><Go onClick={() => setEdit({ kind: 'contract', name: '', body: '' })}><span className="inline-flex items-center gap-1.5"><Plus size={16} /> New template</span></Go></div><Card>{list('contract')}</Card></section>
    <section><H>Offer letters</H><Card>{list('offer')}</Card></section>
    <p className="text-[14px] text-muted">The ready made contract covers what GOV.UK says staff must be told on day one. Ask someone who knows employment law to read yours before anyone signs it.</p>
    {edit && createPortal(<Editor t={edit} busy={busy} onClose={() => setEdit(null)} onSave={async (f) => { const ok = await save(f); if (ok) setEdit(null); return ok; }} />, document.body)}
  </>;
}

function Editor({ t, busy, onClose, onSave }) {
  const [f, setF] = useState({ id: t.id, kind: t.kind, name: t.name, body: t.body }), [msg, setMsg] = useState(''), [show, setShow] = useState('words'), ref = useRef(null), file = useRef(null);
  const odd = gaps(f.body, SAMPLE), dirty = f.name !== t.name || f.body !== t.body || f.kind !== t.kind;
  const add = (k) => { const el = ref.current, x = insertAt(f.body, k, el?.selectionStart, el?.selectionEnd); setF({ ...f, body: x.body }); requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(x.caret, x.caret); }); };
  const read = async (e) => { const x = e.target.files?.[0]; e.target.value = ''; if (!x || (f.body.trim() && !confirm(`Replace the words in the box with ${x.name}?`))) return; try { const r = await readFile(x); if (r.error || !r.text.trim()) setMsg(r.error || 'There are no words in that file.'); else { setF(p => ({ ...p, body: r.text, name: p.name.trim() || x.name.replace(/\.(docx|txt|md)$/i, '') })); setMsg(`${x.name} is in the box. Put the fields in where a name, a date or the pay should go.`); } } catch { setMsg('That file could not be read. Save it again as a Word (.docx) file.'); } };
  const save = async () => { const bad = !f.name.trim() ? 'Give it a name.' : !f.body.trim() ? 'Add the words.' : odd.length ? `Fix this first: ${odd.join(', ')}.` : ''; if (bad) { setMsg(bad); return; } if (!await onSave(f)) setMsg('It did not save. Try again.'); };
  return <div role="dialog" aria-modal="true" aria-label="Contract template" className="!m-0 fixed inset-0 z-[60] flex flex-col" style={{ background: 'var(--surface-solid)' }}>
    <div className="shrink-0 px-4 lg:px-6 py-3 border-b flex items-center gap-2 flex-wrap" style={{ borderColor: 'rgb(var(--c-text) / .15)' }}><div className="text-[20px] font-bold text-paper flex-1 min-w-[160px]">{t.id ? 'Change template' : 'New template'}</div><input ref={file} type="file" accept=".docx,.txt,.md" className="hidden" onChange={read} />
      <Plain onClick={() => file.current?.click()}><span className="inline-flex items-center gap-1.5"><Upload size={16} /> Add a Word file</span></Plain><Plain onClick={() => (!dirty || confirm('Close without saving?')) && onClose()}>Cancel</Plain><Go disabled={busy} onClick={save}>{busy ? 'Saving' : 'Save'}</Go></div>
    <div className="shrink-0 px-4 lg:px-6 pt-3 grid sm:grid-cols-[1fr_220px] gap-3"><input className={field} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} placeholder="Name, like Full time contract" aria-label="Name" /><SearchSelect className={field} value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}><option value="contract">Contract</option><option value="offer">Offer letter</option></SearchSelect></div>
    {msg && <div role="status" className="shrink-0 px-4 lg:px-6 pt-2 text-[15px] font-medium text-paper">{msg}</div>}
    <div className="lg:hidden shrink-0 px-4 pt-3 flex gap-2">{[['words', 'Words'], ['look', 'How it looks']].map(([k, l]) => <button key={k} aria-pressed={show === k} onClick={() => setShow(k)} className="min-h-[42px] px-4 rounded-[10px] text-[14px] font-semibold border text-paper" style={show === k ? { background: 'rgb(var(--c-primary) / .2)', borderColor: 'rgb(var(--c-primary-deep))' } : { borderColor: 'rgb(var(--c-text) / .15)' }}>{l}</button>)}</div>
    <div className={`shrink-0 px-4 lg:px-6 pt-3 flex gap-1.5 flex-wrap max-lg:max-h-[112px] overflow-y-auto ${show === 'look' ? 'max-lg:hidden' : ''}`}><span className="text-[14px] text-muted self-center mr-1 w-full lg:w-auto">Press a field to put it where the cursor is</span>{FIELDS.map(([k, l]) => <button key={k} type="button" onMouseDown={e => e.preventDefault()} onClick={() => add(k)} className="min-h-[36px] px-3 rounded-[8px] border text-[14px] text-paper hover:bg-card" style={{ borderColor: 'rgb(var(--c-text) / .15)' }}>{l}</button>)}</div>
    <div className="flex-1 min-h-0 grid lg:grid-cols-2 gap-4 px-4 lg:px-6 py-3"><textarea ref={ref} aria-label="Words" className={`${field} h-full resize-none font-mono !text-[15px] leading-relaxed ${show === 'look' ? 'max-lg:hidden' : ''}`} value={f.body} onChange={e => setF({ ...f, body: e.target.value })} placeholder="Type or paste your contract, or add a Word file" />
      <div className={`h-full overflow-y-auto rounded-[12px] border p-5 ${show === 'words' ? 'max-lg:hidden' : ''}`} style={{ borderColor: 'rgb(var(--c-text) / .15)' }}><div className="text-[13px] text-muted mb-3">How it looks, with a made up person</div><Words text={merge(f.body, SAMPLE)} /></div></div></div>;
}
