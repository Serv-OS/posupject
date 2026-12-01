import { customerBase } from '../../lib/customerUrl';
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { CreditCard } from 'lucide-react';
import { currencyForCountry } from '../../lib/region';
import { cardLabel } from '../../lib/billingCards';

// Saved cards that pay this company's software invoices (migration 122).
// Billing is per location: each location can have its own card, and the
// "Whole company" card pays any invoice whose location has none.
// "Copy link" makes (or reuses) a set up link to send the customer.
export default function BillingCardsCard({ companyId, locations = [], profile }) {
  const [cards, setCards] = useState([]);
  const [requests, setRequests] = useState([]);
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState('');
  const [copied, setCopied] = useState('');
  const canWrite = profile?.role === 'owner' || profile?.role === 'editor';

  const load = async () => {
    const [c, r] = await Promise.all([
      supabase.from('billing_cards').select('*').eq('company_id', companyId).eq('active', true),
      supabase.from('card_setup_requests').select('*').eq('company_id', companyId).eq('status', 'open').order('created_at', { ascending: false }),
    ]);
    if (c.error || r.error) { setBroken(true); return; }
    setCards(c.data || []);
    setRequests(r.data || []);
  };
  useEffect(() => { if (companyId) load(); }, [companyId]); // eslint-disable-line react-hooks/exhaustive-deps

  const scopes = [{ id: null, name: 'Whole company' }, ...locations.map(l => ({ id: l.id, name: l.name, foc: !!l.billing_exempt }))];
  const cardFor = (locId) => cards.find(c => (c.location_id || null) === locId);

  const copyLink = async (locId) => {
    setBusy(`link-${locId}`);
    try {
      let req = requests.find(r => (r.location_id || null) === locId);
      if (!req) {
        const { data: co } = await supabase.from('companies').select('country').eq('id', companyId).maybeSingle();
        const { data, error } = await supabase.from('card_setup_requests').insert({
          company_id: companyId, location_id: locId, currency: currencyForCountry(co?.country), created_by: profile.id,
        }).select().single();
        if (error) throw error;
        req = data;
        setRequests(p => [data, ...p]);
      }
      const url = `${customerBase()}/card/${req.public_token}`;
      await navigator.clipboard.writeText(url);
      setCopied(String(locId));
      setTimeout(() => setCopied(''), 2500);
    } catch (e) { alert(e.message || 'Could not make the link.'); }
    setBusy('');
  };

  // The portal is the same for every customer: they sign in with an email
  // that is on a contact linked to this company (or one of its sites).
  const copyPortal = async () => {
    try {
      await navigator.clipboard.writeText(`${customerBase()}/account`);
      setCopied('portal');
      setTimeout(() => setCopied(''), 2500);
    } catch { alert(`${customerBase()}/account`); }
  };

  const remove = async (card) => {
    if (!confirm(`Remove ${cardLabel(card)}? Software invoices will no longer be charged automatically until a new card is added.`)) return;
    setBusy(`rm-${card.id}`);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/billing-card`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify({ action: 'remove', card_id: card.id }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `Remove failed (${res.status})`);
      await load();
    } catch (e) { alert(e.message); }
    setBusy('');
  };

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
        <CreditCard size={15} className="text-ember" />
        <h3 className="text-sm font-bold text-paper">Billing card</h3>
        <span className="text-[10px] text-dim ml-auto">Pays software invoices automatically</span>
      </div>
      {broken ? (
        <div className="px-4 py-4 text-xs text-dim italic text-center">Billing cards are not switched on yet (migration 122).</div>
      ) : (
        <div className="divide-y divide-bdr">
          {scopes.map(s => {
            const card = cardFor(s.id);
            const key = String(s.id);
            return (
              <div key={key} className="px-4 py-2.5 flex items-center gap-2 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-paper truncate">
                    {s.name}
                    {s.foc && <span className="ml-1.5 text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-violet-100 text-violet-700">Free of charge</span>}
                  </div>
                  <div className={card ? 'text-muted' : 'text-dim italic'}>
                    {card
                      ? `${cardLabel(card)}${card.expiry_month ? `, expires ${String(card.expiry_month).padStart(2, '0')}/${String(card.expiry_year).slice(-2)}` : ''}`
                      : s.id ? 'No card, uses the company card' : 'No card'}
                  </div>
                </div>
                {canWrite && (
                  <>
                    <button onClick={() => copyLink(s.id)} disabled={!!busy}
                      className="text-ember hover:text-ember-deep font-medium shrink-0 disabled:opacity-50">
                      {copied === key ? 'Link copied' : busy === `link-${s.id}` ? 'Making…' : card ? 'Replace link' : 'Copy set up link'}
                    </button>
                    {card && (
                      <button onClick={() => remove(card)} disabled={!!busy}
                        className="text-red-500 hover:text-red-600 font-medium shrink-0 disabled:opacity-50">Remove</button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="px-4 py-2.5 border-t border-bdr flex items-center gap-2 text-xs">
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-paper">Customer portal</div>
          <div className="text-dim">The customer signs in with their email to see invoices and change their card.</div>
        </div>
        <button onClick={copyPortal}
          className="text-ember hover:text-ember-deep font-medium shrink-0">
          {copied === 'portal' ? 'Link copied' : 'Copy portal link'}
        </button>
        <a href="/account" target="_blank" rel="noreferrer"
          className="text-muted hover:text-paper font-medium shrink-0">Open</a>
      </div>
    </div>
  );
}
