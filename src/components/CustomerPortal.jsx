import { useEffect, useState } from 'react';
import { fmtMoney } from '../lib/money';
import { cardLabel } from '../lib/billingCards';

// Customer billing portal (/account). The venue owner signs in with a code
// sent to their email (customer-portal edge function), then sees their
// invoices and the card that pays each site, and can change or remove it.
// The session token lives in this browser only.

const FN = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/customer-portal`;
const KEY = 'servos_portal_session';

async function call(body) {
  const r = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(d.error || 'Something went wrong. Please try again.'); e.signedOut = !!d.signed_out; throw e; }
  return d;
}

const fmtDate = (d) => {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  return `${day}/${m}/${y}`;
};

const STATUS = {
  paid: { text: 'Paid', cls: 'bg-emerald-50 text-emerald-700' },
  open: { text: 'To pay', cls: 'bg-slate-100 text-slate-700' },
  overdue: { text: 'Overdue', cls: 'bg-red-50 text-red-700' },
};

export default function CustomerPortal() {
  const [brand, setBrand] = useState(null);
  const [session, setSession] = useState(() => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } });
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const signOut = async (quiet) => {
    const s = session;
    try { localStorage.removeItem(KEY); } catch { /* private mode */ }
    setSession(''); setData(null);
    if (s && !quiet) call({ action: 'logout', session: s }).catch(() => {});
  };

  const load = async (s = session) => {
    try { setData(await call({ action: 'load', session: s })); setError(''); }
    catch (e) { if (e.signedOut) signOut(true); setError(e.message); }
  };

  useEffect(() => {
    call({ action: 'brand' }).then(setBrand).catch(() => setBrand({ business: 'ServOS' }));
    if (session) load(session);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const b = data || brand || {};
  const accent = b.accent || '#15C26A';

  return (
    <div className="min-h-screen w-full bg-slate-100 py-10 px-4">
      <div className="max-w-2xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          {b.logo
            ? <img src={b.logo} alt={b.business} className="h-10" />
            : <div className="text-xl font-bold text-slate-800">{b.business || ''}</div>}
          {session && data && (
            <button onClick={() => signOut(false)} className="text-sm text-slate-500 hover:text-slate-800">Sign out</button>
          )}
        </div>

        {!session
          ? <SignIn accent={accent} business={b.business || 'ServOS'} onSignedIn={(s) => { try { localStorage.setItem(KEY, s); } catch { /* private mode */ } setSession(s); load(s); }} />
          : !data
            ? <Box><div className="text-sm text-slate-500 py-8 text-center">{error || 'Loading…'}</div></Box>
            : <Account data={data} session={session} accent={accent} reload={() => load()} />}

        <div className="text-center text-[10px] text-slate-300 pt-6">Powered by ServOS</div>
      </div>
    </div>
  );
}

function Box({ children, className = '' }) {
  return <div className={`bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8 ${className}`}>{children}</div>;
}

function SignIn({ accent, business, onSignedIn }) {
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const ask = async (e) => {
    e?.preventDefault();
    setBusy(true); setError('');
    try { await call({ action: 'request_code', email }); setStep('code'); setCode(''); }
    catch (err) { setError(err.message); }
    setBusy(false);
  };
  const verify = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { const d = await call({ action: 'verify_code', email, code }); onSignedIn(d.session); }
    catch (err) { setError(err.message); setBusy(false); }
  };

  const input = 'w-full mt-1 px-3 py-3 border border-slate-300 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-slate-300';
  const button = 'w-full mt-5 py-3 text-white text-sm font-semibold rounded-lg hover:opacity-90 disabled:opacity-50';

  return (
    <Box className="max-w-md mx-auto">
      <div className="text-lg font-bold text-slate-800">Your {business} account</div>
      {step === 'email' ? (
        <form onSubmit={ask}>
          <div className="text-sm text-slate-600 mt-2">See your invoices and change the card that pays them. Enter your email and we will send you a code.</div>
          <label className="block text-sm font-medium text-slate-700 mt-5">Email
            <input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} className={input} />
          </label>
          {error && <div className="text-sm text-red-600 mt-3">{error}</div>}
          <button type="submit" disabled={busy || !email} style={{ backgroundColor: accent }} className={button}>
            {busy ? 'Sending…' : 'Email me a code'}
          </button>
        </form>
      ) : (
        <form onSubmit={verify}>
          <div className="text-sm text-slate-600 mt-2">If <b>{email}</b> is on your account, we have sent it a 6 digit code. It works for 10 minutes.</div>
          <label className="block text-sm font-medium text-slate-700 mt-5">Code
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={7} required autoFocus value={code}
              onChange={e => setCode(e.target.value.replace(/[^\d ]/g, ''))} className={`${input} tracking-[0.4em] text-center text-xl`} />
          </label>
          {error && <div className="text-sm text-red-600 mt-3">{error}</div>}
          <button type="submit" disabled={busy || code.replace(/\D/g, '').length !== 6} style={{ backgroundColor: accent }} className={button}>
            {busy ? 'Checking…' : 'Sign in'}
          </button>
          <div className="flex justify-between text-sm mt-4">
            <button type="button" onClick={() => { setStep('email'); setError(''); }} className="text-slate-500 hover:text-slate-800">Use a different email</button>
            <button type="button" onClick={ask} disabled={busy} className="text-slate-500 hover:text-slate-800">Send a new code</button>
          </div>
          <div className="text-xs text-slate-400 mt-4">No email? Check your spam folder. The code only goes to an email we have on your account.</div>
        </form>
      )}
    </Box>
  );
}

function Account({ data, session, accent, reload }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(null);

  const change = async (company, scope) => {
    setBusy(`change-${company.id}-${scope.location_id || 'co'}`); setError('');
    try {
      const d = await call({ action: 'change_card', session, company_id: company.id, location_id: scope.location_id });
      window.location.href = d.url;
    } catch (e) { setError(e.message); setBusy(''); }
  };
  const remove = async (card) => {
    setBusy(`remove-${card.id}`); setError('');
    try { await call({ action: 'remove_card', session, card_id: card.id }); setConfirm(null); await reload(); }
    catch (e) { setError(e.message); }
    setBusy('');
  };

  if (!data.companies?.length) return <Box><div className="text-sm text-slate-600">We could not find an account for {data.email}.</div></Box>;

  return (
    <div className="space-y-6">
      <div className="text-sm text-slate-500">Signed in as <b className="text-slate-700">{data.email}</b></div>
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">{error}</div>}

      {data.companies.map(co => (
        <div key={co.id} className="space-y-4">
          {data.companies.length > 1 && <div className="text-lg font-bold text-slate-800">{co.name}</div>}

          <Box>
            <div className="text-base font-bold text-slate-800">Card for monthly billing</div>
            {!co.cards_on ? (
              <div className="text-sm text-slate-600 mt-2">Saving a card is not open yet for your account. You can pay each invoice by card from the list below.</div>
            ) : (
              <>
                <div className="text-sm text-slate-500 mt-1">Your monthly invoices are charged to this card on their billing date.</div>
                <div className="divide-y divide-slate-100 mt-3">
                  {co.scopes.map(s => {
                    const removing = confirm && s.card && confirm.id === s.card.id && s.own;
                    return (
                      <div key={s.location_id || 'co'} className="py-3 flex flex-wrap items-center gap-3">
                        <div className="flex-1 min-w-[180px]">
                          <div className="text-sm font-semibold text-slate-800">{s.name}</div>
                          <div className="text-sm text-slate-500">
                            {s.free ? 'Free of charge, no card needed'
                              : s.card ? <>{cardLabel(s.card)}{s.card.expiry ? `, expires ${s.card.expiry}` : ''}{!s.own ? ' (company card)' : ''}</>
                                : <span className="text-amber-700">No card saved</span>}
                          </div>
                        </div>
                        {!s.free && !removing && (
                          <div className="flex gap-2">
                            <button onClick={() => change(co, s)} disabled={!!busy}
                              style={{ backgroundColor: accent }} className="px-4 py-2 text-white text-sm font-semibold rounded-lg hover:opacity-90 disabled:opacity-50">
                              {busy === `change-${co.id}-${s.location_id || 'co'}` ? 'Opening…' : (s.own ? 'Change card' : 'Add card')}
                            </button>
                            {s.own && (
                              <button onClick={() => { setConfirm(s.card); setError(''); }} disabled={!!busy}
                                className="px-4 py-2 text-sm font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-50">Remove</button>
                            )}
                          </div>
                        )}
                        {removing && (
                          <div className="w-full bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-slate-700">
                            Remove your {cardLabel(s.card)}? Your monthly invoices will no longer be paid automatically, so you will need to pay each one by hand until you add a new card.
                            <div className="flex gap-2 mt-3">
                              <button onClick={() => remove(s.card)} disabled={!!busy} className="px-4 py-2 bg-red-600 text-white text-sm font-semibold rounded-lg hover:bg-red-700 disabled:opacity-50">
                                {busy === `remove-${s.card.id}` ? 'Removing…' : 'Yes, remove it'}
                              </button>
                              <button onClick={() => setConfirm(null)} disabled={!!busy} className="px-4 py-2 text-sm font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-white">Keep it</button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="text-xs text-slate-400 mt-3">Your card is held securely by our payment provider, Adyen. We never see the full number.</div>
              </>
            )}
          </Box>

          <Box>
            <div className="text-base font-bold text-slate-800">Invoices</div>
            {!co.invoices.length ? <div className="text-sm text-slate-500 mt-2">No invoices yet.</div> : (
              <div className="divide-y divide-slate-100 mt-3">
                {co.invoices.map(inv => {
                  const st = STATUS[inv.status] || STATUS.open;
                  const site = co.locations.length > 1 && inv.location_id ? co.locations.find(l => l.id === inv.location_id)?.name : '';
                  return (
                    <div key={inv.id} className="py-3 flex flex-wrap items-center gap-3">
                      <div className="flex-1 min-w-[160px]">
                        <div className="text-sm font-semibold text-slate-800">{inv.number}{site ? <span className="font-normal text-slate-500"> · {site}</span> : null}</div>
                        <div className="text-xs text-slate-500">
                          {inv.issue_date ? `Issued ${fmtDate(inv.issue_date)}` : ''}{inv.status !== 'paid' && inv.due_date ? ` · Due ${fmtDate(inv.due_date)}` : ''}
                          {inv.status !== 'paid' && inv.autopay_status === 'refused' ? ' · Card declined' : ''}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-semibold text-slate-800">{fmtMoney(inv.status === 'paid' ? inv.total : inv.balance, inv.currency)}</div>
                        <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded ${st.cls}`}>{st.text}</span>
                      </div>
                      {inv.pay_url && (
                        <a href={inv.pay_url}
                          style={inv.status !== 'paid' ? { backgroundColor: accent } : undefined}
                          className={inv.status !== 'paid'
                            ? 'px-4 py-2 text-white text-sm font-semibold rounded-lg hover:opacity-90'
                            : 'px-4 py-2 text-sm font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50'}>
                          {inv.status !== 'paid' ? 'Pay' : 'View'}
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Box>
        </div>
      ))}
    </div>
  );
}
