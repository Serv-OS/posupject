import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlarmClock, Play } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { getRunning, startTimer } from '../lib/timer';
import { needsClockIn, needsTimer, timerSubject, recordName } from '../lib/workReminders';

// Peter, 19 Dec 2026: two bars at the top of the page that stay until fixed.
// Red: your rota shift has started and you have not clocked in (every screen).
// Amber: you are on a record with a timer and no timer is running anywhere.
// They cannot be closed; doing the thing is the only way to clear them.

// 'YYYY-MM-DD' to the day before, in plain calendar terms.
const prevDay = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

export default function WorkReminders({ profile, view, detailId }) {
  const [shift, setShift] = useState(null);   // { startMs, endMs } or null
  const [clockedIn, setClockedIn] = useState(true);
  const [running, setRunning] = useState(undefined);
  const [record, setRecord] = useState(null); // { name, label }
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const loadClock = useCallback(async () => {
    try {
      const { data: day } = await supabase.rpc('business_today');
      if (!day) return;
      const [{ data: sh }, { data: open }] = await Promise.all([
        // Yesterday too: a night shift that started yesterday can still be on now.
        supabase.from('shifts').select('date, start_time, finish_time')
          .eq('user_id', profile.id).in('date', [prevDay(day), day]).eq('status', 'published')
          .order('date', { ascending: true }).order('start_time', { ascending: true }),
        supabase.from('shift_punches').select('id').eq('user_id', profile.id).is('clock_out', null).limit(1),
      ]);
      setClockedIn(!!open?.length);
      const rows = sh || [];
      if (!rows.length) { setShift(null); return; }
      // Several shifts in one day: the bar follows the one that is on now, else the next.
      const windows = await Promise.all(rows.map(async (r) => {
        const [{ data: s }, { data: e }] = await Promise.all([
          supabase.rpc('shift_start_at', { p_date: r.date, p_start: r.start_time }),
          supabase.rpc('shift_end_at', { p_date: r.date, p_start: r.start_time, p_finish: r.finish_time }),
        ]);
        return s ? { startMs: Date.parse(s), endMs: e ? Date.parse(e) : null, startText: r.start_time } : null;
      }));
      const t = Date.now();
      const live = windows.filter(Boolean);
      setShift(live.find(w => w.endMs == null || t < w.endMs) || null);
    } catch { /* a failed check shows nothing; it tries again in a minute */ }
  }, [profile.id]);

  const loadTimer = useCallback(() => {
    getRunning(profile.id).then(setRunning).catch(() => {});
  }, [profile.id]);

  useEffect(() => {
    loadClock(); loadTimer();
    const onTimer = () => loadTimer();
    const onClock = () => loadClock();
    window.addEventListener('timer-changed', onTimer);
    window.addEventListener('clock-changed', onClock);
    const a = setInterval(() => { loadClock(); loadTimer(); }, 60000);
    const b = setInterval(() => setNow(Date.now()), 30000);
    return () => {
      window.removeEventListener('timer-changed', onTimer);
      window.removeEventListener('clock-changed', onClock);
      clearInterval(a); clearInterval(b);
    };
  }, [loadClock, loadTimer]);

  const subject = timerSubject(view, detailId);
  const subjectKey = subject ? `${subject.type}:${subject.id}` : '';

  useEffect(() => {
    setRecord(null);
    if (!subject) return;
    let off = false;
    supabase.from(subject.table).select('*').eq('id', subject.id).maybeSingle().then(({ data }) => {
      if (off) return;
      const name = recordName(subject.type, data);
      const label = subject.type === 'ticket' ? (data?.subject || name) : name;
      setRecord({ name, label: label || subject.word });
    });
    return () => { off = true; };
  }, [subjectKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const clockIn = async () => {
    setBusy('clock'); setError('');
    const evidence = {
      ua: navigator.userAgent.slice(0, 120),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      at_device: new Date().toISOString(),
    };
    const { error: e } = await supabase.rpc('punch', { p_action: 'in', p_note: null, p_evidence: evidence });
    if (e) setError(e.message.replace(/^.*?:\s*/, ''));
    window.dispatchEvent(new Event('clock-changed'));
    setBusy('');
  };

  const start = async () => {
    setBusy('timer'); setError('');
    try {
      await startTimer({ subjectType: subject.type, subjectId: subject.id, label: record?.label || subject.word, profileId: profile.id });
    } catch (e) { setError(e.message || String(e)); }
    setBusy('');
  };

  const showClock = needsClockIn({ shiftStartMs: shift?.startMs ?? null, shiftEndMs: shift?.endMs ?? null, clockedIn, nowMs: now });
  const showTimer = running !== undefined && needsTimer({ subject, running });
  if (!showClock && !showTimer) return null;

  const btn = 'shrink-0 min-h-[44px] px-4 rounded-xl text-sm font-bold text-white flex items-center gap-2 disabled:opacity-50';

  // Peter, 19 Dec 2026: the clock in warning sits in the middle of the screen over
  // everything, and nothing behind it can be used until you clock in.
  const clockWall = showClock && createPortal(
    <div role="alertdialog" aria-modal="true" aria-labelledby="clockin-title"
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl bg-card border-2 border-red-600 shadow-2xl p-6 text-center">
        <div className="mx-auto w-14 h-14 rounded-full bg-red-600 text-white flex items-center justify-center">
          <AlarmClock size={28} />
        </div>
        <h2 id="clockin-title" className="mt-4 text-xl font-bold text-paper">You are not clocked in</h2>
        <p className="mt-2 text-[17px] text-muted">
          Your shift started at {shift.startText}. Clock in to use the CRM.
        </p>
        <button onClick={clockIn} disabled={busy === 'clock'} autoFocus
          className="mt-5 w-full min-h-[48px] rounded-xl bg-red-600 hover:bg-red-700 text-white text-[17px] font-bold disabled:opacity-50">
          {busy === 'clock' ? 'Clocking in' : 'Clock in'}
        </button>
        {error && <div className="mt-3 text-sm text-red-700">{error}</div>}
      </div>
    </div>,
    document.body,
  );

  return (
    <>
      {clockWall}
      {showTimer && (
        <div role="status" className="shrink-0 flex items-center gap-3 px-4 py-2 bg-amber-deep text-white">
          <Play size={18} fill="currentColor" className="shrink-0" />
          <div className="flex-1 min-w-0 text-[15px] font-semibold truncate">
            No timer running. Start timer on {subject.word}{record?.name ? ` ${record.name}` : ''}.
          </div>
          <button onClick={start} disabled={busy === 'timer'} className={`${btn} bg-white/20 hover:bg-white/30 border border-white/40`}>
            {busy === 'timer' ? 'Starting' : 'Start timer'}
          </button>
        </div>
      )}
      {!showClock && error && <div className="shrink-0 px-4 py-1.5 bg-red-50 text-red-700 text-sm">{error}</div>}
    </>
  );
}
