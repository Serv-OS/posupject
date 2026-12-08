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
import { MapPin, Building2, Maximize2, Minimize2, ArrowLeft, Pause, Play, Check } from 'lucide-react';

const STAGES = [
  'kickoff','hardware_ordered','hardware_shipped','account_menu_config',
  'staff_training','go_live_scheduled','live','handover_to_support'
];
// 'on_hold' is deliberately NOT in STAGES: the stepper marks progress with
// STAGES.indexOf(stage), so a parked record must sit outside that ladder
// (indexOf -> -1 leaves every step neutral) and gets its own chip instead.
const ON_HOLD = 'on_hold';
const STAGE_LABELS = {
  kickoff:'Kickoff', hardware_ordered:'Hardware ordered', hardware_shipped:'Hardware shipped',
  account_menu_config:'Account and menu', staff_training:'Staff training', go_live_scheduled:'Go live booked',
  live:'Live', handover_to_support:'Handed to support', on_hold:'On hold',
};
// Peter, 8 Dec 2026: "impossible to see what is in what box and what each
// section is for". Every stage says what it means, so the stepper explains itself.
const STAGE_HINTS = {
  kickoff: 'Intro call booked and the onboarding pack sent to the customer.',
  hardware_ordered: 'Hardware ordered for the venue.',
  hardware_shipped: 'Hardware on its way to the venue.',
  account_menu_config: 'We build their account, menu, users and printers from the pack.',
  staff_training: 'Training the venue team on the POS.',
  go_live_scheduled: 'Go live date agreed with the customer.',
  live: 'The venue is trading on ServOS.',
  handover_to_support: 'Handed over to the support team. Onboarding is finished.',
  on_hold: 'Parked. Waiting on the customer, the premises or something else.',
};

// Full screen is remembered per browser, so whoever likes it keeps it.
const FULL_KEY = 'crm.onboarding.full';
const readFull = () => { try { return localStorage.getItem(FULL_KEY) === '1'; } catch { return false; } };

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
  const [full, setFull] = useState(readFull);

  const canWrite = profile.role === 'owner' || profile.role === 'editor';

  useEffect(() => { load(); }, [onboardingId]);

  const toggleFull = () => setFull(f => {
    const next = !f;
    try { localStorage.setItem(FULL_KEY, next ? '1' : '0'); } catch { /* no storage: it just is not remembered */ }
    return next;
  });
  // Escape leaves full screen, never the record.
  useEffect(() => {
    if (!full) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !showNewProject) toggleFull(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full, showNewProject]);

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

  const shell = full ? 'fixed inset-0 z-40 flex flex-col' : 'h-full flex flex-col';
  const shellStyle = full ? { background: 'var(--scene-bg)' } : undefined;

  if (!ob) return <div className="h-full flex items-center justify-center text-dim text-[15px]">Loading...</div>;

  const ownerName = (id) => { const m = members.find(u => u.id === id); return m ? (m.display_name || m.email.split('@')[0]) : 'Unassigned'; };
  const venue = locations.find(l => l.id === ob.location_id) || null;
  const others = locations.filter(l => l.id !== ob.location_id);
  const stageIdx = STAGES.indexOf(ob.stage);
  const onHold = ob.stage === ON_HOLD;

  const input = "w-full px-3 py-2.5 bg-card border border-bdr rounded-xl text-[15px] text-paper placeholder-dim focus:outline-none focus:border-ember";
  const label = "text-[13px] font-semibold text-muted mb-1 block";

  const dates = [
    { k: 'Onboarding call', v: ob.kickoff_at ? new Date(ob.kickoff_at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null },
    { k: 'Expected install', v: fmtDay(ob.expected_install_date) || null },
    { k: 'Actual install', v: fmtDay(ob.actual_install_date) || null },
    { k: 'Go live', v: fmtDay(ob.target_go_live) || null },
    { k: 'Activation', v: fmtDay(ob.activation_date) || null },
  ];

  return (
    <div className={shell} style={shellStyle}>
      {/* Header: whose job this is, and the buttons for it */}
      <div className="px-6 py-4 border-b border-bdr flex items-center gap-4 flex-wrap">
        <button onClick={full ? toggleFull : onClose} title={full ? 'Leave full screen' : 'Back to the pipeline'}
          className="w-11 h-11 rounded-xl border border-bdr flex items-center justify-center text-muted hover:text-paper hover:border-paper/30 shrink-0">
          <ArrowLeft size={20} />
        </button>
        <div className="flex-1 min-w-[220px]">
          <div className="text-[13px] font-semibold text-muted">Onboarding</div>
          <div className="text-2xl font-bold text-paper leading-tight">{venue?.name || company?.name || 'Unknown venue'}</div>
          <div className="flex items-center gap-2 mt-1.5 flex-wrap text-[14px]">
            {company && (
              <button onClick={() => onNavigate?.('company', company.id)} className="inline-flex items-center gap-1.5 text-muted hover:text-paper">
                <Building2 size={15} /> {company.name}
              </button>
            )}
            <span className="text-dim">·</span>
            <span className="text-muted">Owner: <span className="text-paper font-semibold">{ownerName(ob.owner_id)}</span></span>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {!editing && <TimerButton subjectType="onboarding" subjectId={onboardingId} label={deal?.name || company?.name || 'Onboarding'} profile={profile} />}
          {canWrite && !editing && (
            <button onClick={startEdit} className="btn-ghost h-11 px-5 rounded-xl text-[15px] font-semibold">Edit details</button>
          )}
          <button onClick={toggleFull} title={full ? 'Leave full screen (Esc)' : 'Use the whole screen'}
            className="btn-ghost h-11 px-4 rounded-xl text-[15px] font-semibold inline-flex items-center gap-2">
            {full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}{full ? 'Exit full screen' : 'Full screen'}
          </button>
          {canWrite && !editing && profile.role === 'owner' && (
            <button onClick={deleteRecord} className="h-11 px-4 text-[14px] text-red-600 border border-red-200 rounded-xl hover:bg-red-50 transition">Delete</button>
          )}
        </div>
      </div>

      {/* Warnings that stop the job, said in full at the top */}
      {(!venue || (venue && company && venue.company_id !== company.id)) && (
        <div className="px-6 py-3 border-b border-amber-200 bg-amber-50 text-[15px] text-amber-800 font-semibold">
          {!venue
            ? 'No venue is set. Choose the site being installed (section 2) so the pack, menu and files land on the right venue.'
            : 'The venue belongs to a different company from this job. Move the job or the venue so they agree.'}
        </div>
      )}

      {/* Stage: where the job is, and what that stage means */}
      <div className="px-6 py-4 border-b border-bdr">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {STAGES.map((s, i) => {
            const isActive = ob.stage === s;
            const isPast = stageIdx > i;
            const cls = isActive ? 'bg-ember text-white border-ember'
              : isPast ? 'bg-ember/15 text-ember-deep border-ember/30'
                : 'bg-card text-muted border-bdr hover:text-paper';
            return (
              <button key={s} disabled={!canWrite} onClick={() => changeStage(s)} title={STAGE_HINTS[s]}
                className={`h-11 px-3.5 rounded-xl border text-[14px] font-semibold whitespace-nowrap inline-flex items-center gap-2 transition disabled:cursor-default ${cls}`}>
                <span className={`w-6 h-6 rounded-full text-[12px] flex items-center justify-center ${isActive ? 'bg-white/25' : isPast ? 'bg-ember/20' : 'bg-bdr/60'}`}>
                  {isPast ? <Check size={14} /> : i + 1}
                </span>
                {STAGE_LABELS[s]}
              </button>
            );
          })}
          {canWrite && (
            <>
              <span className="w-px h-8 bg-bdr mx-1.5 shrink-0" />
              <button onClick={() => changeStage(onHold ? resumeStage() : ON_HOLD)}
                title={onHold ? `Resume at ${STAGE_LABELS[resumeStage()]}` : 'Park this onboarding'}
                className={`h-11 px-4 rounded-xl border text-[14px] font-semibold whitespace-nowrap inline-flex items-center gap-2 transition ${
                  onHold ? 'bg-amber-500 text-white border-amber-500' : 'bg-card text-muted border-bdr hover:text-amber-700'}`}>
                {onHold ? <><Play size={15} /> Resume</> : <><Pause size={15} /> Put on hold</>}
              </button>
            </>
          )}
        </div>
        <div className="mt-2 text-[15px] text-paper">
          <span className="font-bold">{onHold ? 'On hold' : stageIdx < 0 ? `Stage: ${STAGE_LABELS[ob.stage] || String(ob.stage || 'not set').replace(/_/g, ' ')}` : `Stage ${stageIdx + 1} of ${STAGES.length}: ${STAGE_LABELS[ob.stage]}`}.</span>{' '}
          <span className="text-muted">{STAGE_HINTS[ob.stage] || ''}</span>
          {canWrite && <span className="text-dim"> Click a stage to move the job.</span>}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        {editing ? (
          <div className="p-6 max-w-4xl">
            <Section title="Edit onboarding details" hint="Stage, owner, venue and the key dates. Save when done.">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div><label className={label}>Stage</label>
                  <select className={input} value={draft.stage} onChange={e => set('stage', e.target.value)}>
                    {[...STAGES, ON_HOLD].map(s => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
                  </select></div>
                <div><label className={label}>Owner</label>
                  <select className={input} value={draft.owner_id || ''} onChange={e => set('owner_id', e.target.value || null)}>
                    <option value="">Unassigned</option>
                    {members.map(m => <option key={m.id} value={m.id}>{m.display_name || m.email}</option>)}
                  </select></div>
                <div><label className={label}>Job type</label>
                  <select className={input} value={draft.job_type || ''} onChange={e => set('job_type', e.target.value || null)}>
                    <option value="">None</option>
                    {[...new Set([...jobTypes, ...(draft.job_type ? [draft.job_type] : [])])].sort().map(jt => (
                      <option key={jt} value={jt}>{jt}</option>
                    ))}
                  </select>
                  <div className="text-[13px] text-dim mt-1">Types come from your template auto rules (Project templates screen). Picking one creates its projects.</div></div>
                <div><label className={label}>Venue being installed</label>
                  <select className={input} value={draft.location_id || ''} onChange={e => set('location_id', e.target.value || null)}>
                    <option value="">None</option>
                    {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select></div>
                <div><label className={label}>Onboarding call (date and time)</label>
                  <input type="datetime-local" className={input} value={(draft.kickoff_at || '').slice(0, 16)} onChange={e => set('kickoff_at', e.target.value || null)} /></div>
                <div><label className={label}>Expected install date</label>
                  <input type="date" className={input} value={draft.expected_install_date || ''} onChange={e => set('expected_install_date', e.target.value || null)} /></div>
                <div><label className={label}>Actual install date</label>
                  <input type="date" className={input} value={draft.actual_install_date || ''} onChange={e => set('actual_install_date', e.target.value || null)} /></div>
                <div><label className={label}>Go live date</label>
                  <input type="date" className={input} value={draft.target_go_live || ''} onChange={e => set('target_go_live', e.target.value || null)} /></div>
                <div><label className={label}>Activation date</label>
                  <input type="date" className={input} value={draft.activation_date || ''} onChange={e => set('activation_date', e.target.value || null)} /></div>
              </div>
              <div className="mt-4"><label className={label}>Notes</label><textarea className={input + ' resize-none'} rows={4} value={draft.notes || ''} onChange={e => set('notes', e.target.value)} /></div>
              <div className="flex gap-2 mt-5">
                <button onClick={save} className="btn-glass h-12 px-6 rounded-xl text-[15px] font-semibold">Save changes</button>
                <button onClick={() => setEditing(false)} className="btn-ghost h-12 px-5 rounded-xl text-[15px]">Cancel</button>
              </div>
            </Section>
          </div>
        ) : (
          <div className="p-6 space-y-6">

            {/* 1. Key dates, left to right in the order they happen */}
            <Section n={1} title="Key dates" hint="The job's timeline, in order. Use Edit details to change them.">
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
                {dates.map(d => (
                  <div key={d.k} className={`rounded-xl border px-4 py-3 ${d.v ? 'border-bdr bg-card' : 'border-dashed border-bdr'}`}>
                    <div className="text-[13px] font-semibold text-muted">{d.k}</div>
                    <div className={`text-[17px] font-semibold mt-0.5 ${d.v ? 'text-paper' : 'text-dim'}`}>{d.v || 'Not set'}</div>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3">
                <Field label="Job type" value={ob.job_type} />
                <Field label="Created" value={new Date(ob.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} />
                <Field label="Owner" value={ownerName(ob.owner_id)} />
              </div>
              {ob.notes && (
                <div className="mt-3 rounded-xl bg-card border border-bdr px-4 py-3">
                  <div className="text-[13px] font-semibold text-muted">Notes</div>
                  <div className="text-[15px] text-paper whitespace-pre-wrap mt-0.5">{ob.notes}</div>
                </div>
              )}
            </Section>

            {/* 2. The pack: the biggest thing on the page, full width */}
            <Section n={2} title="Onboarding pack" hint="What the customer tells us to build their POS: company, VAT, menu, users, printers, table plan, site checks. Send it, chase it, then read their answers here.">
              <OnboardingPackCard
                wide
                onboarding={ob}
                company={company}
                location={venue}
                locations={locations}
                contacts={packContacts}
                profile={profile}
                onChanged={load}
              />
            </Section>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              {/* 3. Files the customer sent. They live on the venue but are read here. */}
              <Section n={3} title="Files from the customer" hint={`Menu, logo, table plan and anything else uploaded. Saved on ${venue?.name || 'the venue'}.`}>
                {ob.location_id ? (
                  <AttachmentsCard subjectType="location" subjectId={ob.location_id} profile={profile} title={`Files on ${venue?.name || 'this venue'}`} />
                ) : <Empty>Set the venue first. Files attach to the venue.</Empty>}
              </Section>

              {/* 4. Who we deal with */}
              <Section n={4} title="Contacts" hint="The people at the venue for this job. The pack is emailed to one of them.">
                <AssociationManager subjectType="onboarding" subjectId={onboardingId} targetType="contact" profile={profile} onNavigate={onNavigate} />
              </Section>

              {/* 5. Work */}
              <Section n={5} title="Projects and tasks" hint="The work list for this install. Start one from a template to get the standard tasks."
                action={canWrite ? { label: 'New project', onClick: () => setShowNewProject(true) } : null}>
                {projects.length > 0 ? (
                  <div className="space-y-2">
                    {projects.map(p => (
                      <button key={p.id} onClick={() => onNavigate?.('project', p.id)}
                        className="w-full text-left px-4 py-3 rounded-xl bg-card border border-bdr hover:border-ember/40 transition flex items-center gap-3">
                        <span className="flex-1 text-[15px] font-semibold text-paper">{p.name}</span>
                        <span className="text-[13px] text-muted capitalize">{String(p.status || '').replace(/_/g, ' ')}</span>
                      </button>
                    ))}
                  </div>
                ) : <Empty>No projects yet.</Empty>}
              </Section>

              {/* 6. Where and who */}
              <Section n={6} title="Venue, company and deal" hint="The site being installed, who owns it, and the sale this job came from.">
                <div className="space-y-2">
                  {venue ? (
                    <LinkRow icon={<MapPin size={18} />} strong title={venue.name}
                      sub={['Venue being installed', venue.venue_type, venue.city].filter(Boolean).join(' · ')}
                      onClick={() => onNavigate?.('location', venue.id)} />
                  ) : canWrite && locations.length ? (
                    // One pick, right here: no trip into Edit.
                    <div>
                      <label className={label}>Venue being installed</label>
                      <select className={input} value=""
                        onChange={async e => {
                          if (!e.target.value) return;
                          const { error } = await supabase.from('onboardings').update({ location_id: e.target.value }).eq('id', onboardingId);
                          if (error) { alert('Could not save: ' + error.message); return; }
                          load();
                        }}>
                        <option value="">Choose the site being installed</option>
                        {locations.map(l => <option key={l.id} value={l.id}>{l.name}{l.city ? ` · ${l.city}` : ''}</option>)}
                      </select>
                    </div>
                  ) : <Empty>No venue set. Use Edit details to choose the site.</Empty>}
                  {company && (
                    <LinkRow icon={<Building2 size={18} />} title={company.name}
                      sub={['Company', company.domain || company.industry].filter(Boolean).join(' · ')}
                      onClick={() => onNavigate?.('company', company.id)} />
                  )}
                  {deal && (
                    <LinkRow title={deal.name}
                      sub={['Deal', deal.value ? fmtMoney0(deal.value, deal.currency) : null, deal.stage?.replace(/_/g, ' ')].filter(Boolean).join(' · ')}
                      onClick={() => onNavigate?.('deal', deal.id)} />
                  )}
                  {others.length > 0 && (
                    <div className="pt-2">
                      <div className="text-[13px] font-semibold text-muted mb-1.5">Other venues at {company?.name || 'this company'} ({others.length})</div>
                      <div className="flex flex-wrap gap-2">
                        {others.map(l => (
                          <button key={l.id} onClick={() => onNavigate?.('location', l.id)}
                            className="px-3 py-1.5 rounded-lg bg-card border border-bdr text-[14px] text-paper hover:border-ember/40">
                            {l.name}{l.city ? <span className="text-muted"> · {l.city}</span> : null}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </Section>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
              {/* 7. Everything said and done */}
              <div className="xl:col-span-2">
                <Section n={7} title="Activity and notes" hint="Calls, emails and notes on this job, newest first. Add a note to keep the team up to date.">
                  <ActivityTimeline subjectType="onboarding" subjectId={onboardingId} profile={profile} />
                </Section>
              </div>
              {/* 8. Audit of stage moves */}
              <Section n={8} title="Stage history" hint="Who moved the job, and when.">
                {history.length > 0 ? (
                  <div className="divide-y divide-bdr">
                    {history.map(h => (
                      <div key={h.id} className="py-2.5">
                        <div className="text-[15px] text-paper">
                          {h.from_stage ? STAGE_LABELS[h.from_stage] : 'Created'} <span className="text-dim">to</span> <span className="font-semibold">{STAGE_LABELS[h.to_stage]}</span>
                        </div>
                        <div className="text-[13px] text-muted">
                          {ownerName(h.changed_by)} · {new Date(h.changed_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : <Empty>No stage changes yet.</Empty>}
              </Section>
            </div>
          </div>
        )}
      </div>

      {/* New project chooser: blank, or stamp from a template */}
      {showNewProject && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-6" onClick={() => setShowNewProject(false)}>
          <div className="glass-card rounded-2xl w-full max-w-md max-h-[70vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-bdr flex items-center justify-between">
              <h3 className="text-[17px] font-bold text-paper">New project for this job</h3>
              <button onClick={() => setShowNewProject(false)} className="text-muted hover:text-paper text-xl">&times;</button>
            </div>
            <div className="p-4 space-y-2">
              <button onClick={createBlankProject} disabled={applying}
                className="w-full text-left p-3 glass-inner rounded-xl hover:border-ember/30 border border-transparent transition">
                <div className="text-[15px] font-semibold text-paper">Blank project</div>
                <div className="text-[13px] text-dim">Start from scratch and add tasks yourself.</div>
              </button>
              {templates.length > 0 && (
                <div className="text-[13px] font-semibold text-muted pt-2">From a template</div>
              )}
              {templates.map(t => (
                <button key={t.id} onClick={() => applyTemplate(t.id)} disabled={applying}
                  className="w-full text-left p-3 glass-inner rounded-xl hover:border-ember/30 border border-transparent transition disabled:opacity-50">
                  <div className="text-[15px] font-semibold text-paper">{t.name}</div>
                  {t.description && <div className="text-[13px] text-dim line-clamp-2">{t.description}</div>}
                </button>
              ))}
              {applying && <div className="text-[14px] text-dim text-center py-1">Creating project…</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// A numbered, titled box that says what it is for, so nothing on the page is a
// mystery box.
function Section({ n, title, hint, action, children }) {
  return (
    <section className="glass-card rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b border-bdr flex items-start gap-3">
        {n != null && (
          <span className="w-8 h-8 rounded-lg bg-ember/15 text-ember-deep text-[15px] font-bold flex items-center justify-center shrink-0">{n}</span>
        )}
        <div className="flex-1 min-w-0">
          <h3 className="text-[18px] font-bold text-paper leading-tight">{title}</h3>
          {hint && <div className="text-[14px] text-muted mt-0.5">{hint}</div>}
        </div>
        {action && (
          <button onClick={action.onClick} className="btn-ghost h-10 px-4 rounded-xl text-[14px] font-semibold shrink-0">{action.label}</button>
        )}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

function Field({ label, value }) {
  return (
    <div className="rounded-xl border border-bdr px-4 py-3">
      <div className="text-[13px] font-semibold text-muted">{label}</div>
      <div className="text-[15px] text-paper break-words mt-0.5">{value || <span className="text-dim">Not set</span>}</div>
    </div>
  );
}

function LinkRow({ icon, title, sub, onClick, strong }) {
  return (
    <button onClick={onClick}
      className={`w-full text-left px-4 py-3 rounded-xl border transition flex items-center gap-3 ${strong ? 'bg-ember/5 border-ember/30 hover:border-ember/60' : 'bg-card border-bdr hover:border-ember/40'}`}>
      {icon && <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${strong ? 'bg-ember/15 text-ember-deep' : 'bg-bdr/50 text-muted'}`}>{icon}</span>}
      <span className="flex-1 min-w-0">
        <span className="block text-[16px] font-semibold text-paper truncate">{title}</span>
        {sub && <span className="block text-[13px] text-muted truncate">{sub}</span>}
      </span>
    </button>
  );
}

function Empty({ children }) {
  return <div className="text-[15px] text-dim py-4 text-center">{children}</div>;
}
