import { useEffect, useState } from 'react';

// Public "add a card for your monthly billing" page (/card/<token>). We send
// this link (or the quote page and decline emails do). The customer ticks the
// consent, Adyen's own page takes the card with a zero value check, and the
// webhook saves it: the page waits for that rather than trusting the return,
// because Adyen sends people back here whatever happened.

const FN = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;

export default function PublicCardSetup({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const back = new URLSearchParams(window.location.search).get('from') === 'adyen';
  const [waiting, setWaiting] = useState(back);

  const load = async () => {
    const r = await fetch(`${FN}/card-setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, action: 'load' }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'This link is no longer valid.');
    setData(d);
    return d;
  };

  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        let d = await load();
        // Back from Adyen: the webhook usually lands within seconds.
        for (let i = 0; back && !stop && d.status !== 'done' && i < 20; i++) {
          await new Promise(res => setTimeout(res, 3000));
          d = await load();
        }
      } catch (e) { setError(e.message); }
      if (!stop) setWaiting(false);
    })();
    return () => { stop = true; };
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    if (!agree) { setError('Please tick the box to agree first.'); return; }
    setBusy(true); setError('');
    try {
      const r = await fetch(`${FN}/card-setup`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, action: 'start', agree: true, origin: window.location.origin }),
      });
      const d = await r.json();
      if (r.ok && d.url) { window.location.href = d.url; return; }
      setError(d.error || 'We could not open the card page. Please contact us.');
    } catch { setError('We could not open the card page. Please contact us.'); }
    setBusy(false);
  };

  const accent = data?.accent || '#15C26A';
  const who = [data?.company, data?.location].filter(Boolean).join(' · ');

  return (
    <div className="min-h-screen w-full bg-slate-100 py-10 px-4 flex justify-center">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8 h-fit">
        {data?.logo
          ? <img src={data.logo} alt={data.business} className="h-10 mb-6" />
          : <div className="text-xl font-bold text-slate-800 mb-6">{data?.business || ''}</div>}

        {!data && !error && <div className="text-sm text-slate-400 py-8 text-center">Loading…</div>}
        {!data && error && <div className="text-sm text-slate-600 py-8 text-center">{error}</div>}

        {data && (data.status === 'done' ? (
          <div className="text-center py-4">
            <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center text-2xl mx-auto mb-3">✓</div>
            <div className="text-lg font-bold text-slate-800">Card saved</div>
            {data.card && <div className="text-sm text-slate-500 mt-1">{data.card.label}{data.card.expiry ? `, expires ${data.card.expiry}` : ''}</div>}
            <div className="text-sm text-slate-500 mt-3">Your software invoices{who ? ` for ${who}` : ''} will now be paid automatically on their billing date. We email a copy of every invoice.</div>
          </div>
        ) : waiting ? (
          <div className="text-center text-sm text-slate-500 py-8">Checking your card with the bank…</div>
        ) : (
          <>
            <div className="text-lg font-bold text-slate-800">Add a card for your monthly billing</div>
            {who && <div className="text-sm text-slate-500 mt-1">{who}</div>}
            <div className="text-sm text-slate-600 mt-4">
              Your {data.business} software invoices will be charged to this card on their billing date, so there is nothing to pay by hand. Nothing is charged today.
            </div>
            {back && <div className="text-sm text-amber-700 mt-3">Your card has not been saved yet. Please try again, or use a different card.</div>}
            <label className="flex items-start gap-2 text-sm text-slate-700 mt-5 cursor-pointer">
              <input type="checkbox" checked={agree} onChange={e => { setAgree(e.target.checked); setError(''); }} className="mt-0.5 w-4 h-4 shrink-0" />
              <span>{data.consent}</span>
            </label>
            {error && <div className="text-sm text-red-600 mt-3">{error}</div>}
            <button onClick={start} disabled={busy}
              style={{ backgroundColor: accent }}
              className="w-full mt-5 py-3 text-white text-sm font-semibold rounded-lg hover:opacity-90 disabled:opacity-50">
              {busy ? 'Opening…' : 'Add my card'}
            </button>
            <div className="text-xs text-slate-400 mt-3 text-center">Your card is held securely by our payment provider, Adyen. We never see the full number.</div>
          </>
        ))}
        <div className="text-center pt-6">
          <a href="/account" className="text-sm font-semibold text-slate-600 hover:text-slate-900 underline underline-offset-2">Manage your card and invoices</a>
        </div>
        <div className="text-center text-[10px] text-slate-300 pt-4">Powered by ServOS</div>
      </div>
    </div>
  );
}
