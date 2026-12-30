import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
// Deals carry their own currency (GBP or USD, set from the quote): never a bare £.
import { fmtMoney0 } from '../../lib/money';
import TimerButton from './TimerButton.jsx';
import AssociationManager from './AssociationManager.jsx';
import ActivityTimeline from './ActivityTimeline.jsx';
import OnboardingPackCard from './OnboardingPackCard.jsx';
import AttachmentsCard from './AttachmentsCard.jsx';
import { fmtDay } from '../../lib/day';
import SearchSelect from '../SearchSelect.jsx';

const STAGES = [
  'kickoff','hardware_ordered','hardware_shipped','account_menu_config',
  'staff_training','go_live_scheduled','live','handover_to_support'
];
// 'on_hold' is deliberately NOT in STAGES: the stepper marks progress with
// STAGES.indexOf(stage), so a parked record must sit outside that ladder
// (indexOf -> -1 leaves every step neutral) and gets its own chip instead.
const ON_HOLD = 'on_hold';
const STAGE_LABELS = {
  kickoff:'Kickoff', hardware_ordered:'HW Ordered', hardware_shipped:'HW Shipped',
  account_menu_config:'Config', staff_training:'Training', go_live_scheduled:'Go-Live Sched.',
  live:'Live', handover_to_support:'Handover', on_hold:'On Hold',
};

export default function OnboardingDetail({ onboardingId, profile, onClose, onNavigate }) {
  const [ob, setOb] = useState(null);
  const [company, setCompany] = useState(null);
  const [locations, setLocations] = useState([]);
  const [members, setMembers] = useState([]);
  const [history, setHistory] = useState([]);
  const [projects, setProjects] = useState([]);
  const [deal, setDeal] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({});
  const [templates, setTemplates] = useState([]);
  const [jobTypes, setJobTypes] = useState([]);
  const [showNewProject, setShowNewProject] = useState(false);
  const [applying, setApplying] = useState(false);
  const [packContacts, setPackContacts] = useState([]);   // contacts on this job, for the onboarding pack

  const canWrite = profile.role === 'owner' || profile.role === 'editor';

  useEffect(() => { load(); }, [onboardingId]);

  const load = async () => {
    const [o, m, h, prj, tpl, autos] = await Promise.all([
      supabase.from('onboardings').select('*').eq('id', onboardingId).single(),
      supabase.from('profiles').select('id, email, display_name'),
      supabase.from('stage_history').select('*').eq('object_type', 'onboarding').eq('object_id', onboardingId).order('changed_at', { ascending: false }),
      supabase.from('crm_projects').select('*').eq('subject_type', 'onboarding').eq('subject_id', onboardingId).order('created_at', { ascending: false }),
      supabase.from('project_templates').select('id, name, description').order('name'),
      supabase.from('automations').select('condition'),
    ]);
    setOb(o.data);
    setMembers(m.data || []);
    setHistory(h.data || []);
    setProjects(prj.data || []);
    setTemplates(tpl.data || []);
    setJobTypes([...new Set((autos.data || []).map(a => a.condition?.job_type).filter(Boolean))].sort());
    // The venue is fetched by ITS OWN id, never only through the company.
    // Loading "the company's sites" and then looking the venue up in that list
    // meant that the moment a job's company changed (or its venue was re-homed
    // under another company) the venue silently vanished and the screen said
    // "No venue set" about a job that had one all along. The company's other
    // sites are still loaded, for context, and the venue is merged in so it is
    // always found.
    const [c, l, v] = await Promise.all([
      o.data?.company_id ? supabase.from('companies').select('*').eq('id', o.data.company_id).single() : Promise.resolve({ data: null }),
      o.data?.company_id ? supabase.from('locations').select('*').eq('company_id', o.data.company_id).order('name') : Promise.resolve({ data: [] }),
      o.data?.location_id ? supabase.from('locations').select('*').eq('id', o.data.location_id).maybeSingle() : Promise.resolve({ data: null }),
    ]);
    setCompany(c.data);
    const own = l.data || [];
    setLocations(v.data && !own.some(x => x.id === v.data.id) ? [v.data, ...own] : own);
    // Contacts linked to this onboarding — the pack is emailed to one of them.
    const { data: assoc } = await supabase.from('associations')
      .select('from_type, from_id, to_type, to_id')
      .or(`and(from_type.eq.onboarding,from_id.eq.${onboardingId},to_type.eq.contact),and(to_type.eq.onboarding,to_id.eq.${onboardingId},from_type.eq.contact)`);
    const contactIds = (assoc || []).map(x => (x.from_type === 'contact' ? x.from_id : x.to_id));
    if (contactIds.length) {
      const { data: cts } = await supabase.from('contacts').select('id, first_name, last_name, email').in('id', contactIds);
      setPackContacts(cts || []);
    } else setPackContacts([]);

    if (o.data?.deal_id) {
      const { data: d } = await supabase.from('deals').select('*').eq('id', o.data.deal_id).single();
      setDeal(d);
    }
  };

  const startEdit = () => { setDraft({ ...ob }); setEditing(true); };
  const save = async () => {
    const oldStage = ob.stage;
    const { id, created_at, updated_at, ...patch } = draft;
    const { error } = await supabase.from('onboardings').update(patch).eq('id', onboardingId);
    if (error) { alert('Could not save: ' + error.message); return; }
    if (patch.stage !== oldStage) {
      await supabase.from('stage_history').insert({
        object_type: 'onboarding', object_id: onboardingId,
        from_stage: oldStage, to_stage: patch.stage, changed_by: profile.id,
      });
    }
    setEditing(false); load();
  };
  const set = (k, v) => setDraft({ ...draft, [k]: v });

  // Coming off hold, pick up where it was parked (stage_history is newest-first)
  // rather than dropping a nearly-live job back to Kickoff.
  const resumeStage = () => {
    const h = history.find(x => x.to_stage === ON_HOLD);
    return STAGES.includes(h?.from_stage) ? h.from_stage : 'kickoff';
  };

  const changeStage = async (newStage) => {
    if (newStage === ob.stage) return;
    await supabase.from('onboardings').update({ stage: newStage }).eq('id', onboardingId);
    await supabase.from('stage_history').insert({
      object_type: 'onboarding', object_id: onboardingId,
      from_stage: ob.stage, to_stage: newStage, changed_by: profile.id,
    });
    load();
  };

  const deleteRecord = async () => {
    if (!confirm('Delete this onboarding record?\n\nThis cannot be undone.')) return;
    await supabase.from('onboardings').delete().eq('id', onboardingId);
    onClose();
  };

  const createBlankProject = async () => {
    const name = prompt(`Project name for ${company?.name || 'this'} onboarding:`);
    if (!name?.trim()) return;
    setShowNewProject(false);
    const { data } = await supabase.from('crm_projects').insert({
      name: name.trim(), subject_type: 'onboarding', subject_id: onboardingId, owner_id: profile.id,
    }).select().single();
    if (data) onNavigate?.('project', data.id);
    else load();
  };

  // Stamp a template onto this job via the 076 engine (dedupes server-side).
  const applyTemplate = async (templateId) => {
    setApplying(true);
    const { data, error } = await supabase.rpc('apply_project_template_rpc', {
      p_template_id: templateId, p_subject_type: 'onboarding', p_subject_id: onboardingId,
      p_owner: ob.owner_id || profile.id,
    });
    setApplying(false);
    if (error) { alert('Could not apply template: ' + error.message); return; }
    setShowNewProject(false);
    load();
    if (data) onNavigate?.('project', data);
  };

  if (!ob) return <div className="h-full flex items-center justify-center text-dim text-sm">Loading...</div>;

  const ownerName = (id) => { const m = members.find(u => u.id === id); return m ? (m.display_name || m.email.split('@')[0]) : 'Unassigned'; };
  const venue = locations.find(l => l.id === ob.location_id) || null;

  const input = "w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper placeholder-dim focus:outline-none focus:border-ember";
  const label = "text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block";

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 py-5 border-b border-bdr flex items-center gap-4">
        <button onClick={onClose} className="text-muted hover:text-paper text-lg">&larr;</button>
        <div className="flex-1 min-w-0">
          <div className="text-xl font-bold text-paper truncate">
            {venue?.name || company?.name || 'Unknown'} Onboarding
          </div>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <span className="badge-status bg-orange-100 text-orange-700 border border-orange-200">{STAGE_LABELS[ob.stage]}</span>
            <span className="text-xs text-muted">Owner: {ownerName(ob.owner_id)}</span>
            {/* The venue is the primary link: this job installs a till at a
                site, not at a company. The company sits one step behind. */}
            {venue && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold rounded-lg bg-ember/10 text-ember-deep border border-ember/25 cursor-pointer hover:border-ember/50"
                onClick={() => onNavigate?.('location', venue.id)}>
                {'\u{1F4CD}'} {venue.name}{venue.city ? ` · ${venue.city}` : ''}
              </span>
            )}
            {!venue && (
              <span className="text-[10px] font-bold text-amber">No venue set — set one so the pack and files land on the site</span>
            )}
            {venue && company && venue.company_id !== company.id && (
              <span className="text-[10px] font-bold text-amber" title="The venue belongs to a different company from this job. Move the job or the venue so they agree.">
                Venue is under a different company
              </span>
            )}
            {company && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] rounded-lg bg-slate-100 text-slate-600 border border-slate-200 cursor-pointer hover:border-slate-300"
                onClick={() => onNavigate?.('company', company.id)}>
                {'\u{1F3E2}'} {company.name}
              </span>
            )}
          </div>
        </div>
        {!editing && <TimerButton subjectType="onboarding" subjectId={onboardingId} label={deal?.name || company?.name || 'Onboarding'} profile={profile} />}
        {canWrite && !editing && (
          <div className="flex gap-2">
            <button onClick={startEdit} className="btn-ghost px-4 py-2 rounded-xl text-sm">Edit</button>
            {profile.role === 'owner' && (
              <button onClick={deleteRecord} className="px-3 py-2 text-xs text-red-600 border border-red-200 rounded-xl hover:bg-red-50 transition">Delete</button>
            )}
          </div>
        )}
      </div>

      {/* Stage progress bar */}
      {canWrite && (
        <div className="px-6 py-2 border-b border-bdr flex gap-0.5 overflow-x-auto">
          {STAGES.map((s, i) => {
            const isActive = ob.stage === s;
            const isPast = STAGES.indexOf(ob.stage) > i;
            return (
              <button key={s} onClick={() => changeStage(s)}
                className={`px-2.5 py-1.5 text-[9px] font-bold uppercase rounded-xl transition whitespace-nowrap ${
                  isActive ? 'bg-ember text-white' : isPast ? 'bg-ember/20 text-ember' : 'bg-card text-dim hover:text-paper'
                }`}>
                {STAGE_LABELS[s]}
              </button>
            );
          })}
          <span className="w-px h-5 bg-bdr mx-1 self-center" />
          <button onClick={() => changeStage(ob.stage === ON_HOLD ? resumeStage() : ON_HOLD)}
            title={ob.stage === ON_HOLD ? `Resume at ${STAGE_LABELS[resumeStage()]}` : 'Park this onboarding'}
            className={`px-2.5 py-1.5 text-[9px] font-bold uppercase rounded-xl transition whitespace-nowrap ${
              ob.stage === ON_HOLD ? 'bg-amber-500 text-white' : 'bg-card text-dim hover:text-amber-600'
            }`}>
            {ob.stage === ON_HOLD ? '\u{23F8} On Hold' : 'Hold'}
          </button>
        </div>
      )}

      {/* Card grid - everything visible */}
      <div className="flex-1 overflow-y-auto p-6">
        {editing ? (
          <div className="max-w-3xl">
            <Card title="Edit Onboarding">
              <div className="grid grid-cols-2 gap-3">
                <div><label className={label}>Stage</label>
                  <SearchSelect className={input} value={draft.stage} onChange={e => set('stage', e.target.value)}>
                    {[...STAGES, ON_HOLD].map(s => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
                  </SearchSelect></div>
                <div><label className={label}>Owner</label>
                  <SearchSelect className={input} value={draft.owner_id || ''} onChange={e => set('owner_id', e.target.value || null)}>
                    <option value="">Unassigned</option>
                    {members.map(m => <option key={m.id} value={m.id}>{m.display_name || m.email}</option>)}
                  </SearchSelect></div>
                <div><label className={label}>Job type</label>
                  <SearchSelect className={input} value={draft.job_type || ''} onChange={e => set('job_type', e.target.value || null)}>
                    <option value="">— None —</option>
                    {[...new Set([...jobTypes, ...(draft.job_type ? [draft.job_type] : [])])].sort().map(jt => (
                      <option key={jt} value={jt}>{jt}</option>
                    ))}
                  </SearchSelect>
                  <div className="text-[10px] text-dim mt-1">Types come from your template auto-rules (Project templates screen). Picking one auto-creates its projects.</div></div>
              </div>
              <div className="grid grid-cols-2 gap-3 mt-3">
                <div><label className={label}>Install location</label>
                  <SearchSelect className={input} value={draft.location_id || ''} onChange={e => set('location_id', e.target.value || null)}>
                    <option value="">— None —</option>
                    {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </SearchSelect></div>
                <div><label className={label}>Onboarding call (date &amp; time)</label>
                  <input type="datetime-local" className={input} value={(draft.kickoff_at || '').slice(0, 16)} onChange={e => set('kickoff_at', e.target.value || null)} /></div>
                <div><label className={label}>Expected install date</label>
                  <input type="date" className={input} value={draft.expected_install_date || ''} onChange={e => set('expected_install_date', e.target.value || null)} /></div>
                <div><label className={label}>Actual install date</label>
                  <input type="date" className={input} value={draft.actual_install_date || ''} onChange={e => set('actual_install_date', e.target.value || null)} /></div>
                <div><label className={label}>Go-live date</label>
                  <input type="date" className={input} value={draft.target_go_live || ''} onChange={e => set('target_go_live', e.target.value || null)} /></div>
                <div><label className={label}>Activation date</label>
                  <input type="date" className={input} value={draft.activation_date || ''} onChange={e => set('activation_date', e.target.value || null)} /></div>
              </div>
              <div className="mt-3"><label className={label}>Notes</label><textarea className={input + ' resize-none'} rows={3} value={draft.notes || ''} onChange={e => set('notes', e.target.value)} /></div>
              <div className="flex gap-2 mt-4">
                <button onClick={save} className="btn-glass px-5 py-2 rounded-xl text-sm">Save</button>
                <button onClick={() => setEditing(false)} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button>
              </div>
            </Card>
          </div>
        ) : (
          <div className="grid grid-cols-12 gap-4 max-w-[1400px]">

            {/* LEFT: Key Info + Company + Locations */}
            <div className="col-span-4 space-y-4">
              <Card title="Key Info">
                <div className="space-y-3">
                  <Field label="Stage" value={STAGE_LABELS[ob.stage]} />
                  <Field label="Owner" value={ownerName(ob.owner_id)} />
                  <Field label="Job type" value={ob.job_type} />
                  <Field label="Install location" value={locations.find(l => l.id === ob.location_id)?.name} />
                  <Field label="Created" value={new Date(ob.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' })} />
                  {ob.notes && <Field label="Notes" value={ob.notes} />}
                </div>
              </Card>

              <Card title="Key Dates">
                <div className="space-y-3">
                  <Field label="Onboarding call" value={ob.kickoff_at ? new Date(ob.kickoff_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : null} />
                  <Field label="Expected install" value={fmtDay(ob.expected_install_date) || null} />
                  <Field label="Actual install" value={fmtDay(ob.actual_install_date) || null} />
                  <Field label="Go-live" value={fmtDay(ob.target_go_live) || null} />
                  <Field label="Activation" value={fmtDay(ob.activation_date) || null} />
                </div>
              </Card>

              <Card title="Venue being onboarded">
                {venue ? (
                  <div onClick={() => onNavigate?.('location', venue.id)}
                    className="p-3 glass-inner rounded-xl cursor-pointer flex items-center gap-3 border-l-2 border-ember">
                    <div className="w-10 h-10 rounded-xl bg-ember/15 border border-ember/25 flex items-center justify-center text-lg shrink-0">{'\u{1F4CD}'}</div>
                    <div className="flex-1 min-w-0">
                      <div className="text-base font-semibold text-paper truncate">{venue.name}</div>
                      <div className="text-xs text-muted">{[venue.venue_type, venue.city].filter(Boolean).join(' / ') || 'Venue'}</div>
                    </div>
                  </div>
                ) : canWrite && locations.length ? (
                  // One pick, right here: no trip into Edit.
                  <div>
                    <SearchSelect className="w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper" value=""
                      onChange={async e => {
                        if (!e.target.value) return;
                        const { error } = await supabase.from('onboardings').update({ location_id: e.target.value }).eq('id', onboardingId);
                        if (error) { alert('Could not save: ' + error.message); return; }
                        load();
                      }}>
                      <option value="">Choose the site being installed</option>
                      {locations.map(l => <option key={l.id} value={l.id}>{l.name}{l.city ? ` · ${l.city}` : ''}</option>)}
                    </SearchSelect>
                    <div className="text-[10px] text-amber mt-1">The quote had no site, so pick it once here.</div>
                  </div>
                ) : <Empty>No venue set. Use Edit to choose which site this job is for.</Empty>}
              </Card>

              <Card title="Company">
                {company ? (
                  <div onClick={() => onNavigate?.('company', company.id)}
                    className="p-3 glass-inner rounded-xl cursor-pointer flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-ember/15 border border-ember/25 flex items-center justify-center text-lg shrink-0">{'\u{1F3E2}'}</div>
                    <div className="flex-1 min-w-0">
                      <div className="text-base font-semibold text-paper">{company.name}</div>
                      <div className="text-xs text-muted">{company.domain || company.industry || 'Company'}</div>
                    </div>
                  </div>
                ) : <Empty>No company</Empty>}
              </Card>

              <Card title="Other venues at this company" count={locations.filter(l => l.id !== ob.location_id).length}>
                {locations.filter(l => l.id !== ob.location_id).length > 0 ? (
                  <div className="space-y-2">
                    {locations.filter(l => l.id !== ob.location_id).map(l => (
                      <div key={l.id} onClick={() => onNavigate?.('location', l.id)}
                        className="p-3 glass-inner rounded-xl cursor-pointer">
                        <div className="text-sm font-medium text-paper">{l.name}</div>
                        <div className="text-xs text-muted">{[l.venue_type, l.city].filter(Boolean).join(' / ')}</div>
                      </div>
                    ))}
                  </div>
                ) : <Empty>No locations</Empty>}
              </Card>

              {deal && (
                <Card title="From Deal">
                  <div onClick={() => onNavigate?.('deal', deal.id)}
                    className="p-3 glass-inner rounded-xl cursor-pointer">
                    <div className="text-sm font-medium text-paper">{deal.name}</div>
                    <div className="flex items-center gap-2 mt-1">
                      {deal.value && <span className="text-xs text-ember font-mono">{fmtMoney0(deal.value, deal.currency)}</span>}
                      <span className="text-xs text-muted">{deal.stage?.replace(/_/g, ' ')}</span>
                    </div>
                  </div>
                </Card>
              )}
            </div>

            {/* MIDDLE: Activity + Contacts */}
            <div className="col-span-4 space-y-4">
              <OnboardingPackCard
                onboarding={ob}
                company={company}
                location={venue}
                locations={locations}
                contacts={packContacts}
                profile={profile}
                onChanged={load}
              />

              {/* The customer's uploads live on the venue, but they are read
                  here — chasing a menu should not mean opening another record. */}
              {ob.location_id && (
                <AttachmentsCard
                  subjectType="location"
                  subjectId={ob.location_id}
                  profile={profile}
                  title={`Files · ${venue?.name || 'this venue'}`}
                />
              )}

              <Card title="Activity">
                <ActivityTimeline subjectType="onboarding" subjectId={onboardingId} profile={profile} />
              </Card>

              <Card title="Contacts">
                <AssociationManager subjectType="onboarding" subjectId={onboardingId} targetType="contact" profile={profile} onNavigate={onNavigate} />
              </Card>
            </div>

            {/* RIGHT: Projects + Stage History */}
            <div className="col-span-4 space-y-4">
              <Card title="Projects" count={projects.length}
                action={canWrite ? { label: '+ Create', onClick: () => setShowNewProject(true) } : null}>
                {projects.length > 0 ? (
                  <div className="space-y-2">
                    {projects.map(p => (
                      <div key={p.id} onClick={() => onNavigate?.('project', p.id)}
                        className="p-3 glass-inner rounded-xl cursor-pointer">
                        <div className="text-sm font-medium text-paper">{p.name}</div>
                        <div className="text-xs text-muted mt-0.5">{p.status}</div>
                      </div>
                    ))}
                  </div>
                ) : <Empty>No projects linked</Empty>}
              </Card>

              <Card title="Stage History" count={history.length}>
                {history.length > 0 ? (
                  <div className="space-y-2">
                    {history.map(h => (
                      <div key={h.id} className="flex items-center gap-3 text-xs py-1.5">
                        <span className="text-paper">{ownerName(h.changed_by)}</span>
                        <span className="text-muted">{h.from_stage ? STAGE_LABELS[h.from_stage] : 'Created'} &rarr; {STAGE_LABELS[h.to_stage]}</span>
                        <span className="text-dim ml-auto text-[10px]">
                          {new Date(h.changed_at).toLocaleDateString('en-GB', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' })}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : <Empty>No stage changes</Empty>}
              </Card>
            </div>
          </div>
        )}
      </div>

      {/* New project chooser: blank, or stamp from a template */}
      {showNewProject && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-6" onClick={() => setShowNewProject(false)}>
          <div className="glass-card rounded-2xl w-full max-w-md max-h-[70vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="px-4 py-3 border-b border-bdr flex items-center justify-between">
              <h3 className="text-sm font-bold text-paper">New project for this job</h3>
              <button onClick={() => setShowNewProject(false)} className="text-muted hover:text-paper">&times;</button>
            </div>
            <div className="p-4 space-y-2">
              <button onClick={createBlankProject} disabled={applying}
                className="w-full text-left p-3 glass-inner rounded-xl hover:border-ember/30 border border-transparent transition">
                <div className="text-sm font-semibold text-paper">Blank project</div>
                <div className="text-[11px] text-dim">Start from scratch and add tasks yourself.</div>
              </button>
              {templates.length > 0 && (
                <div className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim pt-2">From template</div>
              )}
              {templates.map(t => (
                <button key={t.id} onClick={() => applyTemplate(t.id)} disabled={applying}
                  className="w-full text-left p-3 glass-inner rounded-xl hover:border-ember/30 border border-transparent transition disabled:opacity-50">
                  <div className="text-sm font-semibold text-paper">{'\u{1F4CB}'} {t.name}</div>
                  {t.description && <div className="text-[11px] text-dim line-clamp-2">{t.description}</div>}
                </button>
              ))}
              {applying && <div className="text-xs text-dim text-center py-1">Creating project…</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Card({ title, count, action, children }) {
  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
        <h3 className="text-sm font-bold text-paper">{title}</h3>
        {count !== undefined && <span className="text-xs text-dim font-mono">({count})</span>}
        {action && <button onClick={action.onClick} className="ml-auto text-xs text-ember hover:text-ember-deep font-medium">{action.label}</button>}
      </div>
      <div className="p-4">{children}</div>
    </div>
  );
}

function Field({ label, value }) {
  return (
    <div>
      <div className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-0.5">{label}</div>
      <div className="text-sm text-paper break-words">{value || <span className="text-dim italic">--</span>}</div>
    </div>
  );
}

function Empty({ children }) {
  return <div className="text-xs text-dim italic py-3 text-center">{children}</div>;
}
