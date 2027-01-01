import { useEffect, useState, useCallback, useMemo } from 'react';
import { Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { computeTotals, computeTotalsInclusive, lineNet, vatFractionOfGross, round2, fmtMoney, currencySymbol, taxLabelFor, defaultTaxRateFor } from '../../lib/money.js';
import { currencyForCountry } from '../../lib/region.js';
import { isUkVat } from '../../lib/branding.js';
import { canDeleteBill, deleteBill, billLabel } from '../../lib/billOps.js';
import AttachmentsCard from '../crm/AttachmentsCard.jsx';
import SearchSelect from '../SearchSelect.jsx';
import { accountLabel } from '../../lib/paidFrom.js';
import { dayKey } from '../../lib/taskGrouping.js';

const STATUS = ['draft', 'to_pay', 'partially_paid', 'paid', 'void'];
const STATUS_LABEL = { draft: 'Draft', to_pay: 'To pay', partially_paid: 'Partially paid', paid: 'Paid', void: 'Void' };

export default function BillBuilder({ billId, profile, onClose, onNavigate }) {
  const [bill, setBill] = useState(null);
  const [lines, setLines] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [locations, setLocations] = useState([]);
  const [deals, setDeals] = useState([]);
  const [categories, setCategories] = useState([]);
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState('');
  // The status as last saved. Delete is offered on this, not on the working
  // copy — picking "Draft" in the dropdown must not make Delete appear for a
  // bill that is still to_pay in the database.
  const [savedStatus, setSavedStatus] = useState(null);
  const [newSup, setNewSup] = useState(null);   // the New supplier form, when open
  const [sources, setSources] = useState([]);    // cards and banks a bill can be paid from (the books)
  const [paying, setPaying] = useState(null);    // the Mark paid form, when open
  const canWrite = profile.role === 'owner' || profile.role === 'editor';
  const uk = isUkVat();

  const load = useCallback(async () => {
    const [b, li, s, c, l, d, cat, pf] = await Promise.all([
      supabase.from('bills').select('*').eq('id', billId).single(),
      supabase.from('bill_line_items').select('*').eq('bill_id', billId).order('sort'),
      supabase.from('inv_suppliers').select('id, name, vat_number, default_category_id').order('name'),
      supabase.from('companies').select('id, name, country').order('name'),
      supabase.from('locations').select('id, name, company_id, country').order('name'),
      supabase.from('deals').select('id, title, company_id').order('created_at', { ascending: false }).limit(500),
      supabase.from('expense_categories').select('id, label, default_tax_rate, reclaimable').eq('active', true).order('sort'),
      supabase.from('ledger_accounts').select('id, code, name, owner, last4, currency, active').eq('is_paid_from', true).order('code'),
    ]);
    setBill(b.data); setSavedStatus(b.data?.status ?? null); setLines((li.data || []).map(x => ({ ...x })));
    setSuppliers(s.data || []); setCompanies(c.data || []); setLocations(l.data || []);
    setDeals(d.data || []); setCategories(cat.data || []); setSources(pf.data || []);
  }, [billId]);
  useEffect(() => { load(); }, [load]);

  // Inc-VAT mode: entered prices are gross; net/VAT are extracted, never guessed.
  const inc = !!bill?.amounts_inclusive;
  const totals = useMemo(() => inc ? computeTotalsInclusive(lines) : computeTotals(lines), [lines, inc]);
  const lNet = (l) => inc ? round2(lineNet(l) - vatFractionOfGross(lineNet(l), Number(l.tax_rate) || 0)) : lineNet(l);

  if (!bill) return <div className="h-full flex items-center justify-center text-dim text-sm">Loading bill…</div>;

  const set = (k, v) => setBill(p => ({ ...p, [k]: v }));
  const setLine = (i, patch) => setLines(ls => ls.map((l, j) => j === i ? { ...l, ...patch } : l));
  // The bill's own currency drives every symbol, label and default below: a US
  // supplier's bill is dollars and sales tax, never £ and VAT.
  const cur = bill.currency || 'GBP';
  const m = (v) => fmtMoney(v, cur);
  const sym = currencySymbol(cur);
  const taxLbl = taxLabelFor(cur);
  // Currency is settled while the bill is a draft; once raised it is part of
  // the payables record and stays put (savedStatus, not the working copy).
  const ccyEditable = canWrite && savedStatus === 'draft';
  // Changing currency re-bases the DEFAULT tax rates (20 GBP / 0 USD): lines
  // still on the old default follow, custom rates are left alone.
  const changeCurrency = (next) => {
    if (next === cur) return;
    const oldDef = defaultTaxRateFor(cur), newDef = defaultTaxRateFor(next);
    setLines(ls => ls.map(l => Number(l.tax_rate ?? oldDef) === oldDef ? { ...l, tax_rate: newDef } : l));
    set('currency', next);
  };
  // A draft follows its customer: the site's country first, then the company's.
  const followCustomer = (locationId, companyId) => {
    if (!ccyEditable) return;
    const loc = locations.find(l => l.id === locationId);
    const co = companies.find(c => c.id === (companyId || loc?.company_id));
    if (loc || co) changeCurrency(currencyForCountry(loc?.country || co?.country));
  };
  const addLine = () => setLines(ls => [...ls, { name: '', description: '', qty: 1, unit_price: 0, tax_rate: defaultTaxRateFor(cur), category_id: bill.category_id || null }]);
  const removeLine = (i) => setLines(ls => ls.filter((_, j) => j !== i));
  const notify = (msg) => { setFlash(msg); setTimeout(() => setFlash(''), 2500); };
  const locs = locations.filter(l => !bill.company_id || l.company_id === bill.company_id);

  // When a supplier is picked, default the category + snapshot their VAT number.
  const pickSupplier = (id) => {
    const s = suppliers.find(x => x.id === id);
    setBill(p => ({ ...p, supplier_id: id || null,
      category_id: p.category_id || s?.default_category_id || null,
      supplier_vat_number: p.supplier_vat_number || s?.vat_number || null }));
  };

  // New supplier from the bill. The name starts as the bill name (the bank
  // payee when the bill came from the bank feed), tidied of card noise.
  const startNewSupplier = () => {
    const guess = String(bill?.description || '').replace(/\s*\*.*$/, '').replace(/\s{2,}/g, ' ').trim();
    const dupe = suppliers.find(x => x.name.toLowerCase() === guess.toLowerCase());
    if (dupe) { pickSupplier(dupe.id); return; }
    setNewSup({ name: guess, vat_number: bill?.supplier_vat_number || '', email: '', default_category_id: bill?.category_id || '', saving: false, error: '' });
  };
  const saveNewSupplier = async () => {
    const name = newSup.name.trim();
    const dupe = suppliers.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (dupe) { pickSupplier(dupe.id); setNewSup(null); return; }
    setNewSup(v => ({ ...v, saving: true, error: '' }));
    const { data, error } = await supabase.from('inv_suppliers').insert({
      name, vat_number: newSup.vat_number.trim().toUpperCase().replace(/\s/g, '') || null,
      email: newSup.email.trim().toLowerCase() || null, default_category_id: newSup.default_category_id || null,
    }).select('id, name, vat_number, default_category_id').single();
    if (error) { setNewSup(v => ({ ...v, saving: false, error: error.message })); return; }
    setSuppliers(list => [...list, data].sort((a, b) => a.name.localeCompare(b.name)));
    setBill(p => ({ ...p, supplier_id: data.id,
      category_id: p.category_id || data.default_category_id || null,
      supplier_vat_number: p.supplier_vat_number || data.vat_number || null }));
    setNewSup(null);
    notify(`Added ${data.name}. Save the bill to keep it on this bill.`);
  };

  const save = async (extra = {}) => {
    setSaving(true);
    const reclaim = bill.vat_reclaim_amount === '' || bill.vat_reclaim_amount == null ? null : Number(bill.vat_reclaim_amount);
    const patch = {
      supplier_id: bill.supplier_id || null, category_id: bill.category_id || null,
      company_id: bill.company_id || null, location_id: bill.location_id || null, deal_id: bill.deal_id || null,
      cost_context: bill.cost_context || 'ongoing', status: bill.status,
      description: (bill.description || '').trim() || null, supplier_ref: (bill.supplier_ref || '').trim() || null,
      issue_date: bill.issue_date, due_date: bill.due_date || null, currency: cur, ledger_company: bill.ledger_company || null,
      subtotal: totals.net, tax_amount: totals.vat, total: totals.gross,
      amounts_inclusive: inc,
      vat_reclaimable: !!bill.vat_reclaimable, vat_reclaim_amount: reclaim,
      has_vat_invoice: !!bill.has_vat_invoice, supplier_vat_number: (bill.supplier_vat_number || '').trim() || null,
      amount_paid: Number(bill.amount_paid) || 0, paid_at: bill.paid_at || null,
      payment_method: (bill.payment_method || '').trim() || null, paid_from_id: bill.paid_from_id || null, payment_reference: (bill.payment_reference || '').trim() || null,
      notes: (bill.notes || '').trim() || null, updated_at: new Date().toISOString(), ...extra,
    };
    const { error } = await supabase.from('bills').update(patch).eq('id', billId);
    if (!error) {
      await supabase.from('bill_line_items').delete().eq('bill_id', billId);
      const clean = lines.filter(l => (l.name || '').trim());
      if (clean.length) {
        await supabase.from('bill_line_items').insert(clean.map((l, i) => ({
          bill_id: billId, name: l.name.trim(), description: (l.description || '').trim() || null,
          qty: Number(l.qty) || 1, unit_price: Number(l.unit_price) || 0, tax_rate: Number(l.tax_rate) || 0,
          category_id: l.category_id || null, line_total: lNet(l), sort: i,
        })));
      }
    }
    setSaving(false);
    if (error) { alert(error.message); return false; }
    notify('Saved'); load();
    return true;
  };

  // Mark paid asks where the money came from, so the books and the
  // statement check know. The date defaults to today.
  const markPaid = () => setPaying({ paid_from_id: bill.paid_from_id || '', date: dayKey(new Date()), amount: totals.gross });
  const confirmPaid = async () => {
    if (!paying.paid_from_id) { alert('Pick the card or bank it was paid from'); return; }
    const amt = Number(paying.amount) || 0;
    const status = amt + 0.005 >= totals.gross ? 'paid' : amt > 0 ? 'partially_paid' : bill.status;
    const patch = { status, amount_paid: amt, paid_at: new Date(paying.date + 'T12:00:00').toISOString(), paid_from_id: paying.paid_from_id };
    setBill(p => ({ ...p, ...patch }));
    const ok = await save(patch);
    if (ok) setPaying(null);
  };

  // Drafts only — anything raised is voided instead, so the record survives.
  const removeBill = async () => {
    if (!confirm(`Delete ${billLabel(bill, suppliers.find(s => s.id === bill.supplier_id)?.name)}?\n\nIts lines and attachments go with it. This cannot be undone.`)) return;
    setSaving(true);
    const res = await deleteBill(supabase, billId);
    setSaving(false);
    if (!res.ok) { alert('Could not delete: ' + res.error); load(); return; }
    onClose();
  };

  const input = "w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper placeholder-dim focus:outline-none focus:border-ember";
  const label = "text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block";
  const cell = "px-2 py-1.5 bg-card border border-bdr rounded-lg text-sm text-paper focus:outline-none focus:border-ember";

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 border-b border-bdr flex items-center gap-3 flex-wrap">
        <button onClick={onClose} className="text-muted hover:text-paper text-lg">&larr;</button>
        <div className="flex-1 min-w-0">
          <div className="text-xl font-bold text-paper">Bill #{bill.bill_number}</div>
          <div className="text-xs text-muted mt-0.5">{suppliers.find(s => s.id === bill.supplier_id)?.name || 'No supplier'}{bill.supplier_ref ? ` · ref ${bill.supplier_ref}` : ''}</div>
        </div>
        {canWrite && (
          <div className="flex items-center gap-2">
            {flash && <span className="text-sm text-emerald-600 font-medium">✓ {flash}</span>}
            <button onClick={() => save()} disabled={saving} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
            {bill.status !== 'paid' && <button onClick={markPaid} className="px-4 py-2 text-sm font-semibold rounded-xl bg-emerald-100 text-emerald-700 border border-emerald-200 hover:bg-emerald-200">Mark paid</button>}
            {canDeleteBill({ status: savedStatus }, profile) && (
              <button onClick={removeBill} disabled={saving} title="Delete this draft"
                className="flex items-center gap-1.5 px-3 py-2 text-sm font-semibold rounded-xl text-red-600 border border-red-200 hover:bg-red-50 transition disabled:opacity-50">
                <Trash2 size={15} /> Delete
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="grid grid-cols-12 gap-4 max-w-[1200px]">
          {/* Left: lines */}
          <div className="col-span-8 space-y-4">
            <div className="glass-card rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
                <h3 className="text-sm font-bold text-paper">Line items</h3>
                <div className="flex items-center gap-1 ml-3">
                  <button onClick={() => canWrite && set('amounts_inclusive', false)}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg transition ${!inc ? 'bg-ember text-white' : 'bg-card text-muted hover:text-paper'}`}>Ex {taxLbl}</button>
                  <button onClick={() => canWrite && set('amounts_inclusive', true)}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg transition ${inc ? 'bg-ember text-white' : 'bg-card text-muted hover:text-paper'}`}>Inc {taxLbl}</button>
                </div>
                {canWrite && <button onClick={addLine} className="ml-auto text-xs text-ember hover:text-ember-deep font-medium">+ Add line</button>}
              </div>
              <div className="p-3 space-y-2">
                {lines.length === 0 && <div className="text-xs text-dim italic py-4 text-center">No lines yet.</div>}
                {lines.map((l, i) => (
                  <div key={i} className="glass-inner rounded-xl p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <input className={cell + ' flex-1'} value={l.name} onChange={e => setLine(i, { name: e.target.value })} placeholder="Item / description" />
                      <button onClick={() => removeLine(i)} className="text-red-500 hover:text-red-600 text-sm shrink-0">×</button>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                      <div><span className="text-[9px] text-dim block">Qty</span><input type="number" className={cell + ' w-full'} value={l.qty} onChange={e => setLine(i, { qty: e.target.value })} /></div>
                      <div><span className="text-[9px] text-dim block">{inc ? `Unit ${sym} (inc ${taxLbl})` : `Unit ${sym} (net)`}</span><input type="number" className={cell + ' w-full'} value={l.unit_price} onChange={e => setLine(i, { unit_price: e.target.value })} /></div>
                      <div><span className="text-[9px] text-dim block">{taxLbl} %</span><input type="number" className={cell + ' w-full'} value={l.tax_rate ?? defaultTaxRateFor(cur)} onChange={e => setLine(i, { tax_rate: e.target.value })} /></div>
                      <div className="col-span-2"><span className="text-[9px] text-dim block">Category</span>
                        <SearchSelect className={cell + ' w-full'} value={l.category_id || ''} onChange={e => setLine(i, { category_id: e.target.value || null })}>
                          <option value="">—</option>{categories.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </SearchSelect></div>
                    </div>
                    <div className="text-right text-xs text-muted">{inc && <>Inc <span className="text-paper font-mono">{m(lineNet(l))}</span> · </>}Net <span className="text-paper font-mono font-semibold">{m(lNet(l))}</span></div>
                  </div>
                ))}
              </div>
            </div>
            <div className="glass-card rounded-2xl p-4">
              <label className={label}>Notes (internal)</label>
              <textarea className={input + ' resize-none'} rows={2} value={bill.notes || ''} onChange={e => set('notes', e.target.value)} placeholder="Internal notes" />
            </div>
            <AttachmentsCard subjectType="bill" subjectId={billId} profile={profile} />
          </div>

          {/* Right: details + totals + pay */}
          <div className="col-span-4 space-y-4">
            <div className="glass-card rounded-2xl p-4">
              <div className="text-sm font-bold text-paper mb-1">Totals</div>
              <Row k="Net" v={m(totals.net)} />
              <Row k={taxLbl} v={m(totals.vat)} />
              <Row k="Gross" v={m(totals.gross)} bold />
            </div>

            <div className="glass-card rounded-2xl p-4 space-y-3">
              <div className="text-sm font-bold text-paper">Bill details</div>
              <div><label className={label}>Bill name</label>
                <input className={input} value={bill.description || ''} onChange={e => set('description', e.target.value)}
                  placeholder="e.g. July electricity" />
                <div className="text-[10px] text-dim mt-1">Shown in the bills list when there's no supplier.</div></div>
              <div><label className={label}>Supplier</label>
                {!newSup ? (
                  <>
                    <SearchSelect className={input} value={bill.supplier_id || ''} onChange={e => (e.target.value === '__new' ? startNewSupplier() : pickSupplier(e.target.value))}>
                      <option value="">—</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                      <option value="__new">+ New supplier…</option>
                    </SearchSelect>
                    <button type="button" onClick={startNewSupplier} className="text-[11px] text-ember font-semibold mt-1">+ New supplier</button>
                  </>
                ) : (
                  // A supplier made here, without leaving the bill: most bank
                  // lines are from someone who is not on the list yet.
                  <div className="glass-inner rounded-xl p-3 space-y-2 border border-bdr">
                    <input autoFocus className={input} placeholder="Supplier name" value={newSup.name} onChange={e => setNewSup(v => ({ ...v, name: e.target.value }))} />
                    <input className={input} placeholder="VAT number (optional), e.g. GB123456789" value={newSup.vat_number} onChange={e => setNewSup(v => ({ ...v, vat_number: e.target.value }))} />
                    <input className={input} placeholder="Email (optional)" value={newSup.email} onChange={e => setNewSup(v => ({ ...v, email: e.target.value }))} />
                    <SearchSelect className={input} value={newSup.default_category_id} onChange={e => setNewSup(v => ({ ...v, default_category_id: e.target.value }))}>
                      <option value="">Usual category (optional)</option>{categories.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                    </SearchSelect>
                    <div className="flex gap-2">
                      <button type="button" disabled={!newSup.name.trim() || newSup.saving} onClick={saveNewSupplier} className="btn-glass px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50">{newSup.saving ? 'Adding…' : 'Add supplier'}</button>
                      <button type="button" onClick={() => setNewSup(null)} className="btn-ghost px-3 py-1.5 rounded-lg text-xs">Cancel</button>
                    </div>
                    {newSup.error && <div className="text-[11px] text-red-600">{newSup.error}</div>}
                  </div>
                )}</div>
              <div><label className={label}>Supplier ref (their invoice no.)</label><input className={input} value={bill.supplier_ref || ''} onChange={e => set('supplier_ref', e.target.value)} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><label className={label}>Issue date</label><input type="date" className={input} value={bill.issue_date || ''} onChange={e => set('issue_date', e.target.value)} /></div>
                <div><label className={label}>Due date</label><input type="date" className={input} value={bill.due_date || ''} onChange={e => set('due_date', e.target.value)} /></div>
              </div>
              <div><label className={label}>Currency</label>
                <SearchSelect className={input} disabled={!ccyEditable} value={cur} onChange={e => changeCurrency(e.target.value)}>
                  <option value="GBP">GBP £ (UK, VAT)</option>
                  <option value="USD">USD $ (US, sales tax)</option>
                </SearchSelect>
                {savedStatus && savedStatus !== 'draft' && <div className="text-[10px] text-dim mt-1">Fixed once the bill is raised.</div>}</div>
              <div><label className={label}>Whose cost</label>
                <SearchSelect className={input} disabled={!canWrite} value={bill.ledger_company || ''} onChange={e => set('ledger_company', e.target.value || null)}>
                  <option value="">{cur === 'USD' ? 'ServOS US' : 'ServOS UK'} (from the currency)</option>
                  <option value="UK">ServOS UK</option><option value="US">ServOS US</option>
                </SearchSelect></div>
              <div><label className={label}>Default category</label>
                <SearchSelect className={input} value={bill.category_id || ''} onChange={e => set('category_id', e.target.value || null)}>
                  <option value="">—</option>{categories.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                </SearchSelect></div>
            </div>

            <div className="glass-card rounded-2xl p-4 space-y-3">
              <div className="text-sm font-bold text-paper">Attribution</div>
              <div><label className={label}>Cost context</label>
                <div className="flex gap-1 bg-card rounded-xl p-0.5">
                  {['ongoing', 'deal'].map(c => (
                    <button key={c} onClick={() => set('cost_context', c)} className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-semibold ${bill.cost_context === c ? 'bg-ember text-white' : 'text-muted'}`}>{c === 'deal' ? 'Deal cost' : 'Ongoing'}</button>
                  ))}
                </div>
                <div className="text-[10px] text-dim mt-1">{bill.cost_context === 'deal' ? 'Cost of winning/delivering a specific deal.' : 'Recurring cost of servicing this customer/location.'}</div>
              </div>
              <div><label className={label}>Customer</label>
                <SearchSelect className={input} value={bill.company_id || ''} onChange={e => { const id = e.target.value || null; set('company_id', id); set('location_id', null); if (id) followCustomer(null, id); }}>
                  <option value="">—</option>{companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </SearchSelect></div>
              <div><label className={label}>Location</label>
                <SearchSelect className={input} value={bill.location_id || ''} onChange={e => { const id = e.target.value || null; set('location_id', id); if (id) followCustomer(id, bill.company_id); }}>
                  <option value="">—</option>{locs.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </SearchSelect></div>
              <div><label className={label}>Deal</label>
                <SearchSelect className={input} value={bill.deal_id || ''} onChange={e => set('deal_id', e.target.value || null)}>
                  <option value="">—</option>{deals.filter(d => !bill.company_id || d.company_id === bill.company_id).map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
                </SearchSelect></div>
            </div>

            {/* HMRC input-VAT reclaim: UK instance AND a sterling bill. A dollar
                bill carries sales tax, which is never reclaimed, so the card
                (and its VAT wording) stays UK-only by construction. */}
            {uk && cur === 'GBP' && (
              <div className="glass-card rounded-2xl p-4 space-y-3">
                <div className="text-sm font-bold text-paper">VAT reclaim</div>
                <div><label className={label}>Supplier VAT number (optional)</label><input className={input} value={bill.supplier_vat_number || ''} onChange={e => set('supplier_vat_number', e.target.value)} placeholder="GB123456789" /></div>
                <Check label="Valid VAT invoice held" checked={!!bill.has_vat_invoice} onChange={v => set('has_vat_invoice', v)} />
                <Check label="Input VAT reclaimable" checked={!!bill.vat_reclaimable} onChange={v => set('vat_reclaimable', v)} />
                <div><label className={label}>Reclaim amount (blank = full VAT {m(totals.vat)})</label><input type="number" className={input} value={bill.vat_reclaim_amount ?? ''} onChange={e => set('vat_reclaim_amount', e.target.value)} placeholder={String(totals.vat)} /></div>
                {!bill.has_vat_invoice && bill.vat_reclaimable && totals.vat > 0 &&
                  <div className="text-[11px] text-amber-600">⚠ Not yet reclaimable — check "Valid VAT invoice held" once you have the invoice or receipt.</div>}
              </div>
            )}

            <div className="glass-card rounded-2xl p-4 space-y-3">
              <div className="text-sm font-bold text-paper">Payment</div>
              <div><label className={label}>Status</label>
                <SearchSelect className={input} value={bill.status} onChange={e => set('status', e.target.value)}>
                  {STATUS.map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                </SearchSelect>
                {savedStatus && savedStatus !== 'draft' && (
                  <div className="text-[10px] text-dim mt-1">Raised bills can't be deleted — set <span className="text-paper">Void</span> to retire one. Only drafts can be deleted.</div>
                )}</div>
              <div className="grid grid-cols-2 gap-3">
                <div><label className={label}>Amount paid {sym}</label><input type="number" className={input} value={bill.amount_paid || 0} onChange={e => set('amount_paid', e.target.value)} /></div>
                <div><label className={label}>Paid date</label><input type="date" className={input} value={bill.paid_at ? bill.paid_at.slice(0, 10) : ''} onChange={e => set('paid_at', e.target.value || null)} /></div>
                <div><label className={label}>Paid from</label>
                  <SearchSelect className={input} value={bill.paid_from_id || ''} onChange={e => set('paid_from_id', e.target.value || null)}>
                    <option value="">Not set</option>
                    {sources.filter(a => a.active || a.id === bill.paid_from_id).map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                  </SearchSelect>
                  {bill.payment_method && !bill.paid_from_id && <div className="text-[10px] text-dim mt-1">Noted before as: {bill.payment_method}</div>}</div>
                <div><label className={label}>Reference</label><input className={input} value={bill.payment_reference || ''} onChange={e => set('payment_reference', e.target.value)} /></div>
              </div>
            </div>
          </div>
        </div>
      </div>
      {paying && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setPaying(null)}>
          <div className="glass-card rounded-2xl w-full max-w-md p-5 space-y-3" onClick={e => e.stopPropagation()}>
            <div className="text-base font-bold text-paper">Mark paid</div>
            <div><label className={label}>Paid from</label>
              <SearchSelect className={input} value={paying.paid_from_id} onChange={e => setPaying(p => ({ ...p, paid_from_id: e.target.value }))}>
                <option value="">Pick the card or bank…</option>
                {sources.filter(a => a.active).map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
              </SearchSelect>
              {!sources.length && <div className="text-xs text-muted mt-1">No cards or banks yet. Add them in Finance, Books, Paid from.</div>}</div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className={label}>Paid on</label><input type="date" className={input} value={paying.date} onChange={e => setPaying(p => ({ ...p, date: e.target.value }))} /></div>
              <div><label className={label}>Amount {sym}</label><input type="number" className={input} value={paying.amount} onChange={e => setPaying(p => ({ ...p, amount: e.target.value }))} /></div>
            </div>
            <div className="flex gap-2 pt-1">
              <button onClick={confirmPaid} disabled={saving} className="px-4 py-2 text-sm font-semibold rounded-xl bg-emerald-100 text-emerald-700 border border-emerald-200 hover:bg-emerald-200 disabled:opacity-50">Mark paid</button>
              <button onClick={() => setPaying(null)} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ k, v, bold }) {
  return <div className="flex justify-between py-1 text-sm"><span className="text-muted">{k}</span><span className={`font-mono ${bold ? 'text-paper font-bold' : 'text-paper'}`}>{v}</span></div>;
}
function Check({ label, checked, onChange }) {
  return (
    <button type="button" onClick={() => onChange(!checked)} className="flex items-center gap-2 text-sm text-paper">
      <span className={`w-4 h-4 rounded border flex items-center justify-center text-[10px] ${checked ? 'bg-ember border-ember text-white' : 'border-bdr'}`}>{checked ? '✓' : ''}</span>
      {label}
    </button>
  );
}
