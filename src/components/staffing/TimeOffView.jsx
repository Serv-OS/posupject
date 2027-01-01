import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { Plane, Thermometer, Check, X, Plus, CalendarOff } from 'lucide-react';
import { isoDate } from '../../lib/staffing';
import { leaveDays, holidayBalance } from '../../lib/ukPay.js';
import SearchSelect from '../SearchSelect.jsx';

const KIND = { holiday: 'Holiday', sick: 'Sick', unpaid: 'Unpaid leave' };
const dayWord = (n) => `${Number(n)} ${Number(n) === 1 ? 'day' : 'days'}`;
const short = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const needsNote = (r) => r.type === 'sick' && Date.parse(r.end_date) - Date.parse(r.start_date) >= 7 * 86400000;   // over 7 days
const span = (r) => (r.end_date === r.start_date ? short(r.start_date) : `${short(r.start_date)} to ${short(r.end_date)}`);
function KindIcon({ type }) {
  const Icon = type === 'sick' ? Thermometer : type === 'unpaid' ? CalendarOff : Plane;
  return <span className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${type === 'sick' ? 'bg-red-100 text-red-600' : type === 'unpaid' ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-600'}`}><Icon size={16} /></span>;
}

export default function TimeOffView({ profile }) {
  const [requests, setRequests] = useState([]);
  const [staff, setStaff] = useState([]);
  const [adding, setAdding] = useState(false);
  const blank = () => ({ user_id: profile.id, type: 'holiday', start_date: isoDate(new Date()), end_date: isoDate(new Date()), half_day: false, note: '' });
  const [form, setForm] = useState(blank);
  const canWrite = profile.role === 'owner' || profile.role === 'editor';

  useEffect(() => { load(); }, []);
  const load = async () => {
    const [r, p] = await Promise.all([
      supabase.from('time_off').select('*').order('created_at', { ascending: false }),
      supabase.from('profiles').select('id, display_name, email, leave_entitlement_days, work_days, employed_from').order('display_name'),
    ]);
    setRequests(r.data || []); setStaff(p.data || []);
  };

  const nameOf = (id) => { const p = staff.find(s => s.id === id); return p?.display_name || p?.email?.split('@')[0] || '?'; };
  const pending = requests.filter(r => r.status === 'pending');
  // Approved leave that hasn't finished yet — the "booked" days on the balance
  // bar. These were invisible: once approved, an entry could be neither seen
  // nor cancelled, so a wrongly-booked fortnight was stuck on the balance.
  const todayIso = isoDate(new Date());
  const upcoming = requests
    .filter(r => r.status === 'approved' && r.end_date >= todayIso)
    .sort((a, b) => a.start_date.localeCompare(b.start_date));

  const gone = requests.filter(r => r.status === 'approved' && r.end_date < todayIso && r.end_date.slice(0, 4) === todayIso.slice(0, 4)).sort((a, b) => b.start_date.localeCompare(a.start_date));
  const workOf = (id) => staff.find(s => s.id === id)?.work_days;
  const fitNote = async (r) => {
    const { error } = await supabase.from('time_off').update({ fit_note: !r.fit_note }).eq('id', r.id);
    if (error) { alert(error.message); return; }
    load();
  };

  const cancelBooking = async (r) => {
    if (!confirm(`Remove ${nameOf(r.user_id)}'s ${KIND[r.type].toLowerCase()} (${dayWord(r.days)}, ${span(r)})?${r.type === 'holiday' ? '\n\nThe days go straight back on their balance.' : ''}`)) return;
    const { error } = await supabase.from('time_off').delete().eq('id', r.id);
    if (error) { alert('Could not remove it: ' + error.message); return; }
    load();
  };

  const decide = async (id, status) => {
    const { error } = await supabase.from('time_off').update({ status, decided_by: profile.id, decided_at: new Date().toISOString() }).eq('id', id);
    if (error) { alert(error.message); return; }
    load();
  };

  // Dates already behind us are a record, not a request — there is nobody to
  // approve leave that has already been taken. It used to be refused outright
  // ("Holiday must be a future date"), which meant holiday taken before this
  // module existed could never be logged and every balance showed 0 taken.
  // Sick days are a record too: nobody approves being ill.
  const isBackfill = canWrite && (form.start_date < todayIso || (form.type === 'sick' && form.start_date <= todayIso));
  const last = form.half_day ? form.start_date : form.end_date;
  const asking = last >= form.start_date ? leaveDays({ ...form, end_date: last }, workOf(form.user_id)) : 0;

  const addRequest = async () => {
    if (!form.user_id) { alert('Pick a staff member'); return; }
    if (last < form.start_date) { alert('The last day is before the first day.'); return; }
    if (!asking) { alert('None of those are working days, so there is nothing to take off.'); return; }
    const row = {
      user_id: form.user_id, type: form.type, start_date: form.start_date, end_date: last, half_day: form.half_day,
      days: asking, note: form.note.trim() || null,
      ...(isBackfill
        ? { status: 'approved', decided_by: profile.id, decided_at: new Date().toISOString() }
        : { status: 'pending' }),
    };
    const { error } = await supabase.from('time_off').insert(row);
    if (error) { alert(error.message); return; }
    setForm(blank());
    setAdding(false); load();
  };

  const input = "w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper focus:outline-none focus:border-ember";
  const label = "text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block";

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-5 border-b border-bdr flex items-center justify-between">
        <div>
          <div className="text-xl font-bold text-paper">Time Off</div>
          <div className="text-xs text-muted">Holiday, sick days and unpaid leave</div>
        </div>
        <button onClick={() => setAdding(v => !v)} className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-1.5"><Plus size={15} /> {canWrite ? 'Add time off' : 'Ask for time off'}</button>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-[1100px] mx-auto space-y-6">

          {adding && (
            <div className="glass-card rounded-2xl p-5 space-y-3">
              <div className="text-sm font-bold text-paper">Time off</div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div><label className={label}>Staff</label>
                  <SearchSelect className={input} value={form.user_id} onChange={e => setForm({ ...form, user_id: e.target.value })}>
                    {staff.filter(s => canWrite || s.id === profile.id).map(s => <option key={s.id} value={s.id}>{s.display_name || s.email}</option>)}
                  </SearchSelect></div>
                <div><label className={label}>Type</label>
                  <SearchSelect className={input} value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
                    <option value="holiday">Holiday</option><option value="sick">Sick</option><option value="unpaid">Unpaid leave</option>
                  </SearchSelect></div>
                <div><label className={label}>From</label><input type="date" className={input} value={form.start_date} onChange={e => setForm({ ...form, start_date: e.target.value })} /></div>
                <div><label className={label}>To</label><input type="date" className={input} disabled={form.half_day} value={last} onChange={e => setForm({ ...form, end_date: e.target.value })} /></div>
              </div>
              <div className="flex items-center gap-4 flex-wrap text-[14px] text-paper"><label className="flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={form.half_day} onChange={e => setForm({ ...form, half_day: e.target.checked })} /> Half a day</label>
                <span className="text-muted">{dayWord(asking)} {form.type === 'holiday' ? 'off the holiday balance. Weekends are not counted.' : form.type === 'sick' ? 'off sick. Holiday is not touched.' : 'with no pay. Holiday is not touched.'}</span></div>
              <input className={input} placeholder="Note (optional)" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} />
              {isBackfill && (
                <div className="text-xs text-amber-600 bg-amber-500/10 border border-amber-500/25 rounded-xl px-3 py-2">
                  This is saved straight away, with nobody needing to approve it.
                </div>
              )}
              <div className="flex gap-2"><button onClick={addRequest} className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold">{isBackfill ? 'Save' : 'Send request'}</button>
                <button onClick={() => setAdding(false)} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button></div>
            </div>
          )}

          {/* Request queue */}
          <div>
            <div className="text-[11px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-2">Pending requests ({pending.length})</div>
            {pending.length === 0 ? <div className="glass-card rounded-2xl p-6 text-center text-dim text-sm italic">No pending requests</div>
              : <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {pending.map(r => (
                  <div key={r.id} className="glass-card rounded-2xl p-4">
                    <div className="flex items-center gap-2 mb-2">
                      <KindIcon type={r.type} />
                      <div className="flex-1">
                        <div className="text-sm font-semibold text-paper">{nameOf(r.user_id)}</div>
                        <div className="text-xs text-muted">{KIND[r.type]}, {dayWord(r.days)}</div>
                      </div>
                    </div>
                    <div className="text-xs text-muted mb-2">
                      {span(r)}
                      {r.note && <span className="block text-dim mt-0.5">"{r.note}"</span>}
                    </div>
                    {canWrite && (
                      <div className="flex gap-2">
                        <button onClick={() => decide(r.id, 'approved')} className="flex-1 flex items-center justify-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-700 border border-emerald-500/30 text-xs font-semibold hover:bg-emerald-500/25"><Check size={14} /> Approve</button>
                        <button onClick={() => decide(r.id, 'denied')} className="flex-1 flex items-center justify-center gap-1 px-3 py-1.5 rounded-xl bg-red-500/10 text-red-600 border border-red-500/25 text-xs font-semibold hover:bg-red-500/20"><X size={14} /> Deny</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>}
          </div>

          {/* Upcoming approved leave — visible, and removable while it still matters */}
          <div>
            <div className="text-[11px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-2">Upcoming &amp; booked ({upcoming.length})</div>
            {upcoming.length === 0
              ? <div className="glass-card rounded-2xl p-6 text-center text-dim text-sm italic">Nothing booked ahead</div>
              : <div className="glass-card rounded-2xl overflow-hidden divide-y divide-bdr">
                {upcoming.map(r => (
                  <div key={r.id} className="px-5 py-3 flex items-center gap-3">
                    <KindIcon type={r.type} />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold text-paper truncate">{nameOf(r.user_id)}</div>
                      <div className="text-xs text-muted">
                        {span(r)}
                        {', '}{dayWord(r.days)}, {KIND[r.type].toLowerCase()}
                        {r.start_date <= todayIso && <span className="text-emerald-600 font-semibold"> Now</span>}
                        {r.note && <span className="text-dim"> "{r.note}"</span>}
                      </div>
                    </div>
                    {canWrite && (
                      <button onClick={() => cancelBooking(r)}
                        className="shrink-0 flex items-center gap-1 px-3 py-1.5 rounded-xl bg-red-500/10 text-red-600 border border-red-500/25 text-xs font-semibold hover:bg-red-500/20">
                        <X size={13} /> Remove
                      </button>
                    )}
                  </div>
                ))}
              </div>}
          </div>

          {/* Taken this year: sick days and holiday behind us, and the fit note */}
          {gone.length > 0 && <div>
            <div className="text-[11px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-2">Taken this year ({gone.length})</div>
            <div className="glass-card rounded-2xl overflow-hidden divide-y divide-bdr">{gone.map(r => (
              <div key={r.id} className="px-5 py-3 flex items-center gap-3 flex-wrap"><KindIcon type={r.type} />
                <div className="flex-1 min-w-[150px]"><div className="text-sm font-semibold text-paper">{nameOf(r.user_id)}</div><div className="text-xs text-muted">{span(r)}, {dayWord(r.days)}, {KIND[r.type].toLowerCase()}{r.note ? ` "${r.note}"` : ''}</div></div>
                {needsNote(r) && <label className="flex items-center gap-2 text-[13px] text-paper cursor-pointer"><input type="checkbox" checked={!!r.fit_note} disabled={!canWrite} onChange={() => fitNote(r)} /> Fit note seen</label>}
                {canWrite && <button onClick={() => cancelBooking(r)} className="shrink-0 px-3 py-1.5 rounded-xl border border-bdr text-muted text-xs font-semibold hover:text-paper">Remove</button>}
              </div>))}</div></div>}

          {/* Balances */}
          <div className="glass-card rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-bdr"><h3 className="text-[15px] font-bold text-paper">Holiday left in {todayIso.slice(0, 4)}</h3></div>
            <div className="divide-y divide-bdr">
              {staff.map(s => {
                const b = holidayBalance(requests.filter(r => r.user_id === s.id), { entitlement: s.leave_entitlement_days ?? 28, startDate: s.employed_from, workDays: s.work_days, today: todayIso });
                const sick = requests.filter(r => r.user_id === s.id && r.type === 'sick' && r.status === 'approved' && r.start_date.slice(0, 4) === todayIso.slice(0, 4)).reduce((n, r) => n + Number(r.days), 0);
                const used = b.taken + b.booked;
                const pct = b.entitled > 0 ? (used / b.entitled) * 100 : 0;
                return (
                  <div key={s.id} className="px-5 py-3 flex items-center gap-x-4 gap-y-2 flex-wrap">
                    <div className="w-40 text-sm text-paper truncate">{s.display_name || s.email?.split('@')[0]}</div>
                    <div className="flex-1">
                      <div className="h-2 rounded-full bg-card overflow-hidden"><div className="h-full bg-ember rounded-full" style={{ width: `${Math.min(100, pct)}%` }} /></div>
                    </div>
                    <div className="text-[13px] text-muted w-full sm:w-auto sm:min-w-[300px] sm:text-right tabular-nums">
                      <span className="text-paper font-semibold">{b.remaining} of {b.entitled} left</span>, {b.taken} taken{b.booked ? `, ${b.booked} booked` : ''}{b.asked ? `, ${b.asked} asked for` : ''}{sick ? `, ${dayWord(sick)} sick` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
