import { useState } from 'react';
import { supabase } from '../../lib/supabase';
import { Gift } from 'lucide-react';

// Free of charge (Peter, 3 Nov 2026): a site we do not bill is never charged
// automatically, and never warned or locked in ServOS for billing. Only an
// owner can switch it (the database refuses anyone else, migration 122), and
// the reason is kept so it is clear later why a site is not billed.
export default function BillingExemptCard({ location, profile, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState(location.billing_exempt_reason || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const isOwner = profile?.role === 'owner';
  const on = !!location.billing_exempt;

  // Before migration 122 the column is not there: say nothing rather than
  // showing a switch that cannot save.
  if (location.billing_exempt === undefined) return null;

  const save = async (next) => {
    if (next && !reason.trim()) { setErr('Say why this site is free of charge.'); return; }
    setBusy(true); setErr('');
    const patch = { billing_exempt: next, billing_exempt_reason: next ? reason.trim() : null };
    const { error } = await supabase.from('locations').update(patch).eq('id', location.id);
    setBusy(false);
    if (error) { setErr(error.message); return; }
    setEditing(false);
    onSaved?.(patch);
  };

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
        <Gift size={15} className="text-ember" />
        <h3 className="text-sm font-bold text-paper">Software billing</h3>
        <span className={`ml-auto text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg ${on ? 'bg-violet-100 text-violet-700' : 'bg-emerald-100 text-emerald-700'}`}>
          {on ? 'Free of charge' : 'Billed'}
        </span>
      </div>
      <div className="p-4 text-xs space-y-2">
        {on ? (
          <>
            <div className="text-paper">Never charged automatically, never warned or locked for billing.</div>
            {location.billing_exempt_reason && <div className="text-muted">Why: {location.billing_exempt_reason}</div>}
            {location.billing_exempt_at && <div className="text-dim">Set {new Date(location.billing_exempt_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</div>}
          </>
        ) : (
          <div className="text-muted">Software invoices are charged to the saved card, and an unpaid bill can lock this site in ServOS.</div>
        )}
        {err && <div className="text-red-600">{err}</div>}
        {isOwner && !editing && (
          <button onClick={() => (on ? save(false) : setEditing(true))} disabled={busy}
            className="text-ember hover:text-ember-deep font-medium disabled:opacity-50">
            {busy ? 'Saving…' : on ? 'Start billing this site' : 'Mark as free of charge'}
          </button>
        )}
        {editing && (
          <div className="space-y-2">
            <input value={reason} onChange={e => setReason(e.target.value)} placeholder="Why, e.g. founder's own site, pilot until March"
              className="w-full bg-card border border-bdr rounded-lg px-2.5 py-1.5 text-sm text-paper" />
            <div className="flex gap-2">
              <button onClick={() => save(true)} disabled={busy} className="btn-glass px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50">
                {busy ? 'Saving…' : 'Mark free of charge'}
              </button>
              <button onClick={() => { setEditing(false); setErr(''); }} className="btn-ghost px-3 py-1.5 rounded-lg text-xs">Cancel</button>
            </div>
          </div>
        )}
        {!isOwner && <div className="text-dim">Only an owner can change this.</div>}
      </div>
    </div>
  );
}
