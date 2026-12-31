import { useUsTax } from '../../lib/useUsTax';
import { usLineTaxRate, taxCategory, usTaxSentence } from '../../lib/usTax';
import { customerBase } from '../../lib/customerUrl';
import { useEffect, useState, useMemo, useRef } from 'react';
import { supabase } from '../../lib/supabase';
import { handleClosedWon } from '../../lib/dealHelpers';
import { AccountModal, accountSavings, ccyOf, moneyFor, pct2, RATE_CATEGORIES, rowCalc, isPriced } from './PaymentsPanel.jsx';
import { listPrice, unitPriceFor, isPricedIn, lineDescriptionFor, BUNDLE_SELECT, isSellable } from '../../lib/catalogue';
import { fmtMoney, currencySymbol, taxLabelFor, defaultTaxRateFor, round2, lineNet } from '../../lib/money';
import { paymentsArrFromRates } from '../../lib/paymentsArr';
import { sortQuoteLines, saasStartText, customerRecurring } from '../../lib/quoteLines';
import { deleteQuote, QUOTE_DELETABLE, QUOTE_ACCEPTED_MSG, NOT_ON_DEAL_MSG } from './QuotesPanel.jsx';
import { Card, Mono, MobileSheet, SheetRow, EditSheet, PrimaryBtn, GhostBtn } from './ui.jsx';
import OrderHardwareModal from '../inventory/OrderHardwareModal.jsx';
import SearchSelect from '../SearchSelect.jsx';

// Build the customer-safe card-processing breakdown frozen onto the quote.
// Excludes buy rate & margin — customer only sees current vs our effective rate + saving.
// Customer-facing snapshot = the rate card we're offering: our % + per-transaction fee
// per card type. No current rates, no savings, no effective-rate headline.
const cardSnapshot = (acc) => {
  if (!acc) return null;
  // Iterate the canonical 6 card types (skips legacy 3-category rows + unpriced rows).
  const rows = RATE_CATEGORIES.map(c => {
    const r = (acc.rates || []).find(x => x.category === c.key);
    if (!r || !isPriced(r)) return null;
    return {
      channel: c.channelLabel,
      label: c.label,
      rate: Number(r.our_rate_pct),
      txn: (r.our_txn_fee === '' || r.our_txn_fee == null) ? null : Number(r.our_txn_fee),
    };
  }).filter(Boolean);
  // The per-transaction fee is in the CARD's minor unit, cents on a US card and
  // pence on a UK one, and a card can now be attached to a quote of the other
  // currency. Without this the customer's copy took its suffix from the QUOTE
  // and printed 15 cents as 15p.
  return rows.length ? { rows, currency: ccyOf(acc) } : null;
};

const CAT_LABEL = { hardware: 'Hardware', services: 'Services', saas: 'SaaS', payments: 'Payments' };
// A product carries a pound price and a dollar price, different prices, not
// conversions. A line takes the price in the QUOTE's currency; a product not
// priced in it lands at 0 to be typed, and the screen says which ones.
const STATUS_STYLES = {
  draft: 'bg-slate-100 text-slate-600 border border-slate-200',
  sent: 'bg-blue-100 text-blue-700 border border-blue-200',
  viewed: 'bg-indigo-100 text-indigo-700 border border-indigo-200',
  signed: 'bg-purple-100 text-purple-700 border border-purple-200',
  paid: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
  won: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
  declined: 'bg-red-100 text-red-700 border border-red-200',
  expired: 'bg-slate-100 text-slate-500 border border-slate-200',
  void: 'bg-slate-100 text-slate-500 border border-slate-200',
};

// qty x unit price less the discount, rounded to pennies like every other
// money figure. The unrounded product was stored as line_total and summed, so
// the database held 175.39999999999998 and the customer's page printed it.
const lineTotal = (it) => lineNet(it);

// Two lines that are the same product at the same price and quantity are a
// double click or a save that ran twice, never a real quote: Q-1020 carried
// two software licences and its deal read twice the ARR. Blank custom lines
// are left alone until they are named.
// A food hall quote has the same line once per unit, which is not a double.
const dupKey = (it) => [it.product_id || '', String(it.name || '').trim().toLowerCase(), it.billing_type, Number(it.unit_price) || 0, Number(it.qty) || 0, it.unit_location_id || ''].join('|');
const DUP_MSG = 'This quote has the same line twice. Remove one before sending.';
// Statuses a quote with a duplicate line may not be saved in: anything the
// customer sees or has accepted. A draft may still be saved and tidied up.
const DUP_BLOCKED = ['sent', 'viewed', 'signed', 'paid', 'won'];

export default function QuoteBuilder({ quoteId, profile, onClose, onNavigate }) {
  const [quote, setQuote] = useState(null);
  const [ordering, setOrdering] = useState(false);   // Order hardware window
  const [items, setItems] = useState([]);
  const [products, setProducts] = useState([]);
  const [bundleRows, setBundleRows] = useState([]);
  const [company, setCompany] = useState(null);
  const [contact, setContact] = useState(null);
  const [locations, setLocations] = useState([]);
  const [companies, setCompanies] = useState([]);   // every customer, for the company picker
  const [siteCompany, setSiteCompany] = useState(null); // the company the chosen site belongs to now
  // Food hall (31 Dec 2026): the quote's company's units (each unit company's
  // sites), so a line can be for one unit; and the hall this company is part
  // of, so a unit's own quote can be billed to it.
  const [units, setUnits] = useState([]);          // [{ id: location id, label }]
  const [hall, setHall] = useState(null);          // { id, name } when the company is part of a hall
  const [procAccounts, setProcAccounts] = useState([]);
  const [newProc, setNewProc] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // The deal this quote is on, so the link is visible and the site's deal can
  // be seen to arrive after a save.
  const [deal, setDeal] = useState(null);
  const [deleting, setDeleting] = useState(false);
  // Set for the whole of a save. State alone is not enough: a second click
  // between the click and the re-render would start a second save.
  const savingRef = useRef(false);
  // Phone builder (21): which sheet is open — 'settings' | 'add' | 'terms' | 'savings' | 'link' | { item: idx }
  const [sheet, setSheet] = useState(null);
  const [itemQ, setItemQ] = useState('');

  const canWrite = profile.role === 'owner' || profile.role === 'editor';

  // Quote currency drives every figure, label and tax default on this screen.
  const cur = quote?.currency || 'GBP';
  // US sales tax by the site's state (1 Dec 2026): California at the address's exact rate on hardware.
  const usTax = useUsTax(quote?.location_id, cur);
  const lineTax = (line) => (cur === 'USD' && usTax && usTax.state ? usLineTaxRate(usTax, taxCategory(line, products), (quote?.go_live_date || undefined)) : defaultTaxRateFor(cur));
  // What the pickers offer: parts only products stay out (they still price lines already on the quote).
  const forSale = products.filter(isSellable);
  const unpriced = forSale.filter(p => !isPricedIn(p, cur));
  // Changing the quote's currency re-prices every catalogue line in the new
  // money and moves lines still on the old default tax rate to the new one.
  // A price is never carried across: £149 is not $149. Custom lines have no
  // catalogue price to take, so they keep what was typed.
  const changeCurrency = (next) => {
    if (!next || next === cur || curLocked) return;
    const oldDef = defaultTaxRateFor(cur), newDef = defaultTaxRateFor(next);
    setItems(p => p.map(it => {
      const prod = it.product_id ? products.find(x => x.id === it.product_id) : null;
      const l = Number(it.tax_rate ?? oldDef) === oldDef ? { ...it, tax_rate: newDef } : { ...it };
      if (!prod) return l;
      // A bundle's parts differ by market, so its parts list follows the money.
      const desc = prod.is_bundle ? { description: lineDescriptionFor(prod, bundleRows, products, next) } : {};
      return { ...l, ...desc, unit_price: unitPriceFor(prod, next) };
    }));
    setQ('currency', next);
  };
  const money = (v) => fmtMoney(v, cur);
  // Draft only: a sent quote may already have a Stripe checkout out in the
  // wild, and flipping its currency behind that session is how a $ payment
  // meets a £ document.
  const curLocked = !quote || quote.status !== 'draft';

  useEffect(() => { load(); }, [quoteId]);

  const load = async () => {
    const [q, li, pr] = await Promise.all([
      supabase.from('quotes').select('*').eq('id', quoteId).single(),
      supabase.from('quote_line_items').select('*').eq('quote_id', quoteId).order('sort'),
      supabase.from('products').select('*').eq('active', true).order('category').order('name'),
    ]);
    setQuote(q.data);
    setItems(sortQuoteLines((li.data || []).map(x => ({ ...x }))));
    setProducts(pr.data || []);
    // Bundle parts, for the "Includes:" text under a bundle line. Staff only.
    supabase.from('product_bundle_items').select(BUNDLE_SELECT).then(r => setBundleRows(r.data || []));
    if (q.data?.deal_id) supabase.from('deals').select('id, name, stage').eq('id', q.data.deal_id).maybeSingle().then(r => setDeal(r.data || null));
    else setDeal(null);
    supabase.from('companies').select('id, name, country').order('name').then(r => setCompanies(r.data || []));
    if (q.data?.company_id) {
      supabase.from('companies').select('id, name, country').eq('id', q.data.company_id).single().then(r => setCompany(r.data));
      loadProc(q.data.company_id);
    } else setCompany(null);
    loadSites(q.data?.company_id || null, q.data?.location_id || null);
    loadHall(q.data?.company_id || null);
    if (q.data?.contact_id) supabase.from('contacts').select('id, first_name, last_name, email').eq('id', q.data.contact_id).single().then(r => setContact(r.data));
    // The row as the database now holds it, for callers whose closure is stale.
    return q.data;
  };

  // The sites the picker offers: the quote's customer's sites, plus the site
  // the quote already names even when it now belongs to someone else. A site
  // moved to another company used to vanish from the list, so the quote could
  // neither show it nor be pointed anywhere sensible.
  const loadSites = async (companyId, locationId) => {
    const q = supabase.from('locations').select('id, name, company_id').order('name');
    const { data } = companyId ? await q.eq('company_id', companyId) : await q.limit(200);
    let list = data || [];
    let current = locationId ? list.find(l => l.id === locationId) : null;
    if (locationId && !current) {
      const { data: one } = await supabase.from('locations').select('id, name, company_id').eq('id', locationId).maybeSingle();
      if (one) { current = one; list = [one, ...list]; }
    }
    setLocations(list);
    if (current?.company_id && current.company_id !== companyId) {
      const { data: co } = await supabase.from('companies').select('id, name').eq('id', current.company_id).maybeSingle();
      setSiteCompany(co || null);
    } else setSiteCompany(null);
  };

  // The food hall around this customer: its units (when it is a hall) and
  // the hall it is part of (when it is a unit).
  const loadHall = async (companyId) => {
    if (!companyId) { setUnits([]); setHall(null); return; }
    const [{ data: me }, { data: kids }] = await Promise.all([
      supabase.from('companies').select('id, parent_company_id').eq('id', companyId).maybeSingle(),
      supabase.from('companies').select('id, name').eq('parent_company_id', companyId).order('name'),
    ]);
    // Units: the hall's own sites (when it has 2 or more), and the sites of
    // any unit companies Part of it.
    const ids = (kids || []).map(k => k.id);
    const [{ data: own }, { data: sites }] = await Promise.all([
      supabase.from('locations').select('id, name, company_id').eq('company_id', companyId).order('name'),
      ids.length ? supabase.from('locations').select('id, name, company_id').in('company_id', ids).order('name') : Promise.resolve({ data: [] }),
    ]);
    setUnits([
      ...((own || []).length > 1 ? own.map(l => ({ id: l.id, label: l.name, short: l.name })) : []),
      ...(sites || []).map(l => {
        const co = (kids || []).find(k => k.id === l.company_id)?.name || '';
        return { id: l.id, label: co && co !== l.name ? `${co} (${l.name})` : (co || l.name), short: co || l.name };
      }),
    ]);
    if (me?.parent_company_id) {
      const { data: h } = await supabase.from('companies').select('id, name').eq('id', me.parent_company_id).maybeSingle();
      setHall(h || null);
    } else setHall(null);
  };
  const unitName = (id) => units.find(u => u.id === id)?.short || '';
  /** One line becomes the same line for every unit (hardware for each kitchen). */
  const copyForEachUnit = (idx) => {
    if (!units.length) return;
    const it = items[idx];
    setItems([...items.slice(0, idx), ...units.map(u => ({ ...it, id: undefined, unit_location_id: u.id })), ...items.slice(idx + 1)]);
  };
  // Each unit's part of the quote, for the summary under the totals.
  const byUnit = useMemo(() => {
    if (!units.length) return [];
    const rows = new Map();
    items.forEach(it => {
      if (it.category === 'payments') return;
      const k = it.unit_location_id || '';
      const r = rows.get(k) || { id: k, oneOff: 0, monthly: 0, annual: 0 };
      const lt = lineTotal(it);
      if (it.billing_type === 'one_off') r.oneOff += lt; else if (it.billing_type === 'monthly') r.monthly += lt; else if (it.billing_type === 'annual') r.annual += lt;
      rows.set(k, r);
    });
    return [...rows.values()].sort((a, b) => (a.id ? 0 : 1) - (b.id ? 0 : 1) || unitName(a.id).localeCompare(unitName(b.id)));
  }, [items, units]); // eslint-disable-line react-hooks/exhaustive-deps

  // Accepted quotes are a contract with that customer: their company stays put.
  const companyLocked = !quote || ['signed', 'paid', 'won'].includes(quote.status);
  /** Put the quote on another customer. Keeps the site only when it is that customer's. */
  const changeCompany = async (companyId) => {
    if (companyLocked || !companyId || companyId === quote.company_id) return;
    const site = locations.find(l => l.id === quote.location_id);
    const keepSite = site && site.company_id === companyId;
    setQuote(prev => ({ ...prev, company_id: companyId, location_id: keepSite ? prev.location_id : null }));
    setCompany(companies.find(c => c.id === companyId) || null);
    loadProc(companyId);
    loadHall(companyId);
    await loadSites(companyId, keepSite ? quote.location_id : null);
  };

  // Card-processing proposals for the attach picker + savings preview.
  //
  // Every card, not just this company's. A group is rarely one company: Coffee
  // Boy is six sites across three of them, and one rate card covers the lot, so
  // filtering by company_id left the Castleford quote with nothing to attach and
  // no way to put Barnsley on the rate the rest of the estate already has.
  // The picker labels whose card each one is instead, and puts this company's
  // own at the top.
  const loadProc = async (companyId) => {
    const { data: accs } = await supabase
      .from('processing_accounts').select('*, location:locations(name), company:companies(name)')
      .order('created_at', { ascending: false });
    const ids = (accs || []).map(a => a.id);
    let rates = [];
    if (ids.length) { const { data } = await supabase.from('processing_rates').select('*').in('account_id', ids); rates = data || []; }
    const own = (a) => (a.company_id === companyId ? 0 : 1);
    setProcAccounts((accs || [])
      .map(a => ({ ...a, rates: rates.filter(r => r.account_id === a.id), isOwn: a.company_id === companyId }))
      .sort((a, b) => own(a) - own(b)));
  };

  /** How a card reads in the picker: its own name, plus whose it is when it is not this customer's. */
  const procLabel = (a) => {
    const name = a.label || a.location?.name || 'Proposal';
    return a.isOwn ? name : `${name} · ${a.company?.name || 'another customer'}`;
  };

  const setQ = (k, v) => setQuote(prev => ({ ...prev, [k]: v }));
  const updateItem = (idx, patch) => setItems(items.map((it, i) => i === idx ? { ...it, ...patch } : it));
  const removeItem = (idx) => setItems(items.filter((_, i) => i !== idx));
  const addCustom = () => setItems([...items, { product_id: null, name: '', description: '', category: 'hardware', billing_type: 'one_off', qty: 1, unit_price: 0, discount: 0, tax_rate: lineTax({ category: 'hardware' }) }]);
  const addProduct = (p) => setItems([...items, {
    product_id: p.id, name: p.name, description: lineDescriptionFor(p, bundleRows, products, cur), category: p.category,
    billing_type: p.billing_type, qty: 1, unit_price: unitPriceFor(p, cur), discount: 0, tax_rate: lineTax({ product_id: p.id, category: p.category, name: p.name }),
  }]);
  const applyUsTax = () => setItems(items.map((it) => ({ ...it, tax_rate: lineTax(it) })));

  // Which lines are one of a pair, by index, for the warning and the red ring.
  const duplicateIdx = useMemo(() => {
    const seen = new Map(); const dup = new Set();
    items.forEach((it, i) => {
      if (!it.product_id && !String(it.name || '').trim()) return;
      const k = dupKey(it);
      if (seen.has(k)) { dup.add(i); dup.add(seen.get(k)); } else seen.set(k, i);
    });
    return dup;
  }, [items]);
  const hasDuplicates = duplicateIdx.size > 0;

  const totals = useMemo(() => {
    // Every price on a quote is EX VAT and tax goes on top — including the
    // recurring lines, which used to carry no tax at all, so the subscription
    // price we quoted was really the inc-VAT price.
    // Card processing is a financial service and is VAT exempt, so a payments
    // line is zero-rated unless someone deliberately puts a rate on it.
    let oneOff = 0, tax = 0, saasArr = 0, paymentsArr = 0;
    items.forEach(it => {
      const lt = lineTotal(it);
      const rate = Number(it.tax_rate) || 0;
      if (it.category === 'saas') {
        saasArr += it.billing_type === 'monthly' ? lt * 12 : lt;
      } else if (it.category === 'payments') {
        paymentsArr += lt;
      } else if (it.billing_type === 'one_off') { oneOff += lt; tax += lt * rate / 100; }
    });
    // What the customer is shown for software: the monthly lines as a monthly
    // price, the yearly ones as a yearly price. The same function the public
    // page uses, so the two screens cannot disagree.
    const cr = customerRecurring(items.map(it => ({ ...it, line_total: lineTotal(it) })));
    // Payments ARR from the ATTACHED RATE CARD. A quote that names a card is
    // selling that card, so its margin is the payments ARR — the same figure
    // the deal shows. Before this, the line read zero unless someone typed a
    // 'payments' line item by hand, which nobody does because the card is
    // supposed to be the source.
    //
    // A typed line is an explicit override and wins, otherwise the same money
    // would be counted twice. And a card priced in another currency is left
    // out entirely: we hold no exchange rate, and putting dollars into a pound
    // total is worse than showing nothing.
    const acc = procAccounts.find(a => a.id === quote?.processing_account_id);
    const cardArr = acc ? paymentsArrFromRates(acc.rates).arr : 0;
    const cardCcy = acc ? ccyOf(acc) : null;
    const cardUsable = cardArr > 0 && cardCcy === cur;
    const paymentsFromCard = paymentsArr === 0 && cardUsable;
    if (paymentsFromCard) paymentsArr = cardArr;

    // Rounded to pennies here, once, so the screen and the saved row hold the
    // same figures: sums are rounded, then the totals of those sums, the way
    // money.js computeTotals does it.
    oneOff = round2(oneOff); tax = round2(tax); saasArr = round2(saasArr); paymentsArr = round2(paymentsArr);
    const recurringArr = round2(saasArr + paymentsArr);
    return {
      oneOff, tax, oneOffTotal: round2(oneOff + tax), saasArr, paymentsArr, recurringArr,
      softwareMonthly: cr.monthlyEx, hasMonthly: cr.hasMonthly, hasAnnual: cr.hasAnnual,
      paymentsFromCard,
      cardLabel: paymentsFromCard ? (acc.label || acc.location?.name || 'Proposal') : null,
      cardIgnoredForCurrency: cardArr > 0 && cardCcy !== cur ? cardCcy : null,
    };
  }, [items, procAccounts, quote?.processing_account_id, cur]);

  /** Save the quote and its lines. Resolves with the quote row as the database
   *  now holds it (the save may have just put it on its site's deal), or false
   *  when nothing was written. */
  const save = async () => {
    // One save at a time. The lines are replaced by delete then insert, so two
    // saves running together (a double click, or Mark Won while a save is in
    // flight) could both insert and leave every line on the quote twice.
    if (savingRef.current) return false;
    if (hasDuplicates && DUP_BLOCKED.includes(quote.status)) { alert(DUP_MSG); return false; }
    savingRef.current = true;
    setSaving(true); setSaved(false);
    try {
      // Persist quote fields + totals. Every money figure is already rounded
      // to pennies in `totals`; recurring_arr stays software ARR plus card
      // margin because the pipeline and the quote lists read it.
      const { error: qErr } = await supabase.from('quotes').update({
        valid_until: quote.valid_until || null, go_live_date: quote.go_live_date || null,
        payment_terms: quote.payment_terms, deposit_percent: Number(quote.deposit_percent) || 0,
        tax_rate: Number(quote.tax_rate) || 0, terms: quote.terms || null, notes: quote.notes || null,
        status: quote.status, location_id: quote.location_id || null,
        company_id: quote.company_id || null,
        currency: cur,
        // Days after go-live before software billing starts; shown to the customer and used by the go-live trigger.
        saas_start_days: Math.max(0, Math.min(365, Number(quote.saas_start_days) || 0)),
        processing_account_id: quote.processing_account_id || null,
        // Food hall: who pays (null = this quote's company).
        bill_to_company_id: hall && quote.bill_to_company_id === hall.id ? hall.id : null,
        card_processing: cardSnapshot(procAccounts.find(a => a.id === quote.processing_account_id)),
        one_off_subtotal: round2(totals.oneOff), tax_amount: round2(totals.tax), one_off_total: round2(totals.oneOffTotal),
        recurring_arr: round2(totals.recurringArr),
      }).eq('id', quoteId);
      if (qErr) throw qErr;
      // Replace line items
      const { error: dErr } = await supabase.from('quote_line_items').delete().eq('quote_id', quoteId);
      if (dErr) throw dErr;
      if (items.length) {
        const { error: iErr } = await supabase.from('quote_line_items').insert(sortQuoteLines(items).map((it, i) => ({
          quote_id: quoteId, product_id: it.product_id || null, name: it.name || 'Item',
          description: it.description || null, category: it.category, billing_type: it.billing_type,
          qty: Number(it.qty) || 0, unit_price: Number(it.unit_price) || 0, discount: Number(it.discount) || 0,
          tax_rate: Number(it.tax_rate) || 0, line_total: lineTotal(it), sort: i,
          // Food hall: the unit this line is for (only units of this customer).
          unit_location_id: it.unit_location_id && units.some(u => u.id === it.unit_location_id) ? it.unit_location_id : null,
        })));
        if (iErr) throw iErr;
      }
      setSaved(true); setTimeout(() => setSaved(false), 2500);
      // Read the row back: the database may have just put the quote on its
      // site's deal (and filled the company), and the screen should show it.
      // The caller gets that row too: the `quote` in its closure is stale now.
      const fresh = await load();
      return fresh || false;
    } catch (e) {
      alert('Could not save the quote: ' + (e?.message || e));
      return false;
    } finally {
      savingRef.current = false; setSaving(false);
    }
  };

  // Delete this quote. The rule and the wording live with the quotes list so
  // the two screens cannot drift. Afterwards go where the quote came from:
  // its deal when it had one, else the list.
  const removeQuote = async () => {
    if (deleting || saving) return;
    setDeleting(true);
    try {
      const r = await deleteQuote(quote);
      if (!r.ok) return;
      if (r.deal_id) onNavigate?.('deal', r.deal_id); else onClose?.();
    } finally { setDeleting(false); }
  };
  const canDelete = QUOTE_DELETABLE.includes(quote?.status);

  // Mark the quote won -> close the deal -> auto onboarding (interim manual path until Stripe phase)
  const markWon = async () => {
    if (saving) return;
    // A won quote drives the deal's figures straight from its lines, so a
    // doubled line would double the ARR on the pipeline.
    if (hasDuplicates) { alert(DUP_MSG); return; }
    // Winning is the moment the rate card becomes real money, so the deal takes
    // its payments ARR from the attached account rather than waiting for someone
    // to type it. Without this the pipeline reports payments ARR as zero forever.
    const acc = procAccounts.find(x => x.id === quote.processing_account_id);
    const our = acc ? paymentsArrFromRates(acc.rates) : null;

    // A rate card usually covers a whole group, so several quotes share it, and
    // its margin is earned ONCE however many quotes are won on it. Without this
    // check three Coffee Boy sites closing on one card would each write the full
    // ARR to their own deal and treble it in the pipeline.
    let claimedBy = null;
    if (our?.priced && acc) {
      const { data: siblings } = await supabase
        .from('quotes').select('deal_id').eq('processing_account_id', acc.id).neq('id', quoteId).not('deal_id', 'is', null);
      const dealIds = [...new Set((siblings || []).map(q => q.deal_id))];
      if (dealIds.length) {
        const { data: claimed } = await supabase
          .from('deals').select('id, name, payments_arr').in('id', dealIds).gt('payments_arr', 0).limit(1);
        claimedBy = claimed?.[0] || null;
      }
    }

    // deals.payments_arr is a bare number read everywhere as the DEAL's currency,
    // and a card can now be attached to a quote of another one. Writing a
    // dollar figure onto a pound deal is not a rounding error, it is a wrong
    // number in every pipeline total, so it is refused rather than converted:
    // we hold no exchange rate and inventing one would be worse.
    const cardCcy = acc ? ccyOf(acc) : null;
    const dealCcy = quote.currency || 'GBP';
    const ccyClash = !!(our?.priced && cardCcy && cardCcy !== dealCcy);

    const arrNote = !our?.priced ? ''
      : ccyClash
        ? `\n\nThe rate card is priced in ${cardCcy} and this quote is in ${dealCcy}, so its payments ARR is NOT being written to the deal. Put the card on a ${cardCcy} quote, or price a ${dealCcy} card for this customer.`
        : claimedBy
          ? `\n\nThe attached rate card is already earning on "${claimedBy.name}", so its payments ARR stays there. This deal closes without it, otherwise the same card would be counted twice.`
          : `\n\nPayments ARR of ${moneyFor(ccyOf(acc)).m0(our.arr)} will be set on the deal from the attached rate card.`;
    if (!confirm(`Mark this quote as Won? This closes the deal and starts onboarding.${arrNote}`)) return;
    const fresh = await save();
    if (!fresh) return;
    // The deal to close comes from the row the save returned, not from the
    // state this click started with: a quote made with a site and no deal is
    // put on the site's deal by that save (migration 118), and the old
    // `quote.deal_id` here would still read null, leaving the deal open with
    // a won quote on it.
    const dealId = fresh.deal_id;
    // A food hall quote: the database makes one onboarding for each unit on it.
    if (items.some(it => it.unit_location_id)) {
      const { error } = await supabase.rpc('execute_quote', { p_quote_id: quoteId });
      if (error) { alert('Could not mark it won: ' + error.message); return; }
      if (dealId && our?.priced && !claimedBy && !ccyClash) await supabase.from('deals').update({ payments_arr: Math.round(our.arr * 100) / 100 }).eq('id', dealId);
      load();
      return;
    }
    await supabase.from('quotes').update({ status: 'won' }).eq('id', quoteId);
    if (dealId) {
      const patch = { stage: 'closed_won', closed_at: new Date().toISOString() };
      if (our?.priced && !claimedBy && !ccyClash) patch.payments_arr = Math.round(our.arr * 100) / 100;
      await supabase.from('deals').update(patch).eq('id', dealId);
      await supabase.from('stage_history').insert({ object_type: 'deal', object_id: dealId, to_stage: 'closed_won', changed_by: profile.id });
      try { await handleClosedWon(dealId, profile.id); } catch (e) { console.error(e); }
    }
    load();
  };

  const publicUrl = quote ? `${customerBase()}/q/${quote.public_token}` : '';
  // There is no quote email: a quote is sent by copying this link. So a draft
  // with a doubled line must not be copied either, or the customer opens it
  // and sees the line twice and a doubled monthly price. Preview stays open,
  // that is Peter looking at the page, not the customer.
  const copyLink = () => {
    if (hasDuplicates) { alert(DUP_MSG); return; }
    navigator.clipboard.writeText(publicUrl); alert('Quote link copied');
  };

  if (!quote) return <div className="h-full flex items-center justify-center text-dim text-sm">Loading...</div>;

  const input = "w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper placeholder-dim focus:outline-none focus:border-ember";
  const label = "text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block";
  const cell = "px-2 py-1.5 bg-card border border-bdr rounded-lg text-sm text-paper focus:outline-none focus:border-ember";

  return (
    <div className="h-full flex flex-col">
      {/* Phone (21): header collapsed to a summary bar, items as rows each edited in a sheet, total docked. */}
      <div className="lg:hidden flex-1 min-h-0 flex flex-col">
        <div className="px-[18px] pt-3 pb-3 border-b" style={{ borderColor: 'var(--hair)' }}>
          <button onClick={onClose} className="text-[13px] text-dim">&larr; Quotes</button>
          <div className="font-display text-[21px] font-extrabold text-paper truncate">Quote — {company?.name || `#${quote.quote_number}`}</div>
          <button onClick={() => canWrite && setSheet('settings')} className="mt-2 w-full flex items-center gap-2.5 px-[13px] py-[11px] rounded-[11px] border text-left" style={{ background: 'var(--surface-solid)', borderColor: 'var(--ink-line)' }}>
            <span className="flex-1 min-w-0">
              <span className="block text-[13px] font-medium text-paper truncate">{quote.status}{quote.valid_until ? ` · valid until ${new Date(quote.valid_until + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''} · {taxLabelFor(cur)} per line</span>
              <span className="block text-[12px] text-dim truncate">{contact ? [contact.first_name, contact.last_name].filter(Boolean).join(' ') : 'No contact'} · terms: {quote.payment_terms === 'deposit' ? `deposit ${quote.deposit_percent || 0}%` : quote.payment_terms === 'invoice_later' ? 'invoice later' : 'pay now'}</span>
            </span>
            {canWrite && <span className="text-[13px] font-semibold" style={{ color: 'rgb(var(--c-primary-deep))' }}>Edit</span>}
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-[14px] pb-[calc(150px+env(safe-area-inset-bottom))] flex flex-col gap-3">
          <Card>
            <div className="px-[15px] py-3 border-b flex items-center gap-2" style={{ borderColor: 'var(--hair)' }}>
              <span className="text-[14px] font-bold text-paper">Items</span><Mono>{items.length}</Mono>
            </div>
            {hasDuplicates && <div className="px-[15px] py-2.5 text-[12px] font-semibold border-b" style={{ color: 'rgb(var(--c-coral-deep))', background: 'rgb(var(--c-coral) / .08)', borderColor: 'var(--hair)' }}>{DUP_MSG}</div>}
            {items.length === 0 && <div className="px-[15px] py-4 text-[13px] text-dim">No items yet.</div>}
            {items.map((it, idx) => (
              <button key={idx} onClick={() => canWrite && setSheet({ item: idx })} className="w-full text-left px-[15px] py-3 border-b" style={{ borderColor: 'var(--hair)', ...(duplicateIdx.has(idx) ? { boxShadow: 'inset 3px 0 0 rgb(var(--c-coral))' } : null) }}>
                <div className="flex items-baseline gap-2.5">
                  <span className="text-[14px] font-medium text-paper flex-1 min-w-0 truncate">{it.name || 'Item'}</span>
                  <span className="font-mono text-[14px] font-semibold text-paper">{money(lineTotal(it))}{it.billing_type === 'monthly' ? '/mo' : it.billing_type === 'annual' ? '/yr' : ''}</span>
                </div>
                <div className="text-[12px] text-muted">{it.qty} × {money(it.unit_price)}{Number(it.discount) ? ` · discount ${it.discount}%` : ''}{it.category === 'saas' || it.category === 'payments' ? ` · ${CAT_LABEL[it.category]}` : ` · ${taxLabelFor(cur)} ${it.tax_rate ?? defaultTaxRateFor(cur)}%`}{units.length > 0 ? ` · ${it.unit_location_id ? unitName(it.unit_location_id) : 'All units'}` : ''}</div>
              </button>
            ))}
            {canWrite && (
              <button onClick={() => { setItemQ(''); setSheet('add'); }} className="w-full px-[15px] py-[13px] flex items-center gap-2.5 text-[14px] font-semibold" style={{ color: 'rgb(var(--c-primary-deep))' }}>
                <span className="text-[17px]">+</span> Add item — search the catalogue
              </button>
            )}
          </Card>
          <Card>
            <div className="px-[15px] py-2.5 border-b font-mono text-[9px] font-bold tracking-[.18em] uppercase text-dim" style={{ borderColor: 'var(--hair)' }}>Also on this quote</div>
            {[['terms', 'Terms & notes', quote.terms ? 'set' : 'none'], ['savings', 'Card-processing savings', quote.processing_account_id ? 'attached' : 'none'], ['link', 'Customer link', hasDuplicates ? 'blocked' : 'copy']].map(([k, l, v]) => (
              <button key={k} onClick={() => setSheet(k)} className="w-full px-[15px] py-3 flex items-center text-left border-b" style={{ borderColor: 'var(--hair)' }}>
                <span className="text-[15px] text-paper">{l}</span><span className="ml-auto text-[12px] text-dim">{v}</span>
              </button>
            ))}
            {/* The deal this quote counts towards. A site with no deal is said plainly, so it cannot hide. */}
            {quote.deal_id ? (
              <button onClick={() => onNavigate?.('deal', quote.deal_id)} className={`w-full px-[15px] py-3 flex items-center text-left ${canWrite ? 'border-b' : ''}`} style={{ borderColor: 'var(--hair)' }}>
                <span className="text-[15px] text-paper">Deal</span><span className="ml-auto text-[12px] truncate max-w-[60%]" style={{ color: 'rgb(var(--c-primary-deep))' }}>{deal?.name || 'open'}</span>
              </button>
            ) : (
              <div className={`w-full px-[15px] py-3 flex items-center ${canWrite ? 'border-b' : ''}`} style={{ borderColor: 'var(--hair)' }}>
                <span className="text-[15px] text-paper">Deal</span>
                <span className="ml-auto text-[12px] text-right" style={{ color: quote.location_id ? 'rgb(var(--c-amber-deep))' : undefined }}>{quote.location_id ? `${NOT_ON_DEAL_MSG}, then save` : 'none. Pick a site to join its deal'}</span>
              </div>
            )}
            {canWrite && (canDelete
              ? <button onClick={removeQuote} disabled={deleting || saving} className="w-full px-[15px] py-3 flex items-center text-left disabled:opacity-50">
                  <span className="text-[15px] font-semibold" style={{ color: 'rgb(var(--c-coral-deep))' }}>{deleting ? 'Deleting…' : 'Delete quote'}</span>
                </button>
              : <div className="px-[15px] py-3 text-[12px] text-dim">{QUOTE_ACCEPTED_MSG}</div>)}
          </Card>
        </div>
        {/* Docked total */}
        <div className="fixed inset-x-0 z-30 px-[14px] pt-2.5 pb-2.5 border-t" style={{ bottom: 'calc(56px + env(safe-area-inset-bottom))', background: 'var(--panel-bg)', backdropFilter: 'blur(12px)', borderColor: 'var(--hair)' }}>
          <div className="flex items-baseline gap-2">
            <span className="text-[12px] text-muted flex-1">Net {money(totals.oneOff)} · {taxLabelFor(cur)} {money(totals.tax)}{totals.hasMonthly ? ` · Software ${money(totals.softwareMonthly)}/mo` : ''}{totals.recurringArr ? ` · ARR ${money(totals.recurringArr)} internal` : ''}</span>
            <span className="font-display text-[20px] font-extrabold text-paper">{money(totals.oneOffTotal)}</span>
          </div>
          <div className="flex gap-2 mt-2">
            <GhostBtn className="flex-1 justify-center !py-[11px]" onClick={() => window.open(publicUrl, '_blank')}>Preview</GhostBtn>
            {canWrite && quote.status !== 'won' && <GhostBtn className="flex-1 justify-center !py-[11px]" onClick={markWon} disabled={saving}>Mark won</GhostBtn>}
            {canWrite && <PrimaryBtn className="flex-1 justify-center !py-[11px]" onClick={save} disabled={saving}>{saving ? 'Saving…' : saved ? 'Saved ✓' : 'Save'}</PrimaryBtn>}
          </div>
        </div>

        {sheet === 'settings' && (
          <EditSheet title="Quote settings" values={quote} onChange={(k, v) => (k === 'currency' ? changeCurrency(v) : k === 'company_id' ? changeCompany(v) : setQ(k, v))} onCancel={() => setSheet(null)} onSave={() => setSheet(null)} openSections={2}
            sections={[
              { title: 'Status & currency', fields: [
                { key: 'status', label: 'Status', type: 'select', options: ['draft', 'sent', 'viewed', 'signed', 'paid', 'won', 'declined', 'expired', 'void'].map(x => [x, x]) },
                { key: 'currency', label: 'Currency', type: 'select', options: [['GBP', 'GBP £'], ['USD', 'USD $']] },
                ...(companyLocked ? [] : [{ key: 'company_id', label: 'Customer (company)', type: 'select', options: companies.map(c => [c.id, c.name]),
                  hint: siteCompany ? `This site now belongs to ${siteCompany.name}. Pick it here to move the quote.` : undefined }]),
                { key: 'location_id', label: 'Location (install site)', type: 'select', options: [['', '— None —'], ...locations.map(l => [l.id, l.name])] },
              ] },
              { title: 'Dates & terms', fields: [
                { key: 'valid_until', label: 'Valid until', type: 'date' }, { key: 'go_live_date', label: 'Go-live date', type: 'date' },
                { key: 'saas_start_days', label: 'Software billing starts (days after go-live)', type: 'number', hint: 'Billing is set up automatically when the site goes live. 0 = from the go-live day.' },
                { key: 'payment_terms', label: 'Payment terms', type: 'select', options: [['pay_now', 'Charge full now'], ['deposit', 'Deposit'], ['invoice_later', 'Invoice later']] },
                { key: 'deposit_percent', label: 'Deposit %', type: 'number' },
                ...(hall && !companyLocked ? [{ key: 'bill_to_company_id', label: 'Bill to', type: 'select', options: [['', `${company?.name || 'This unit'} pays`], [hall.id, `${hall.name} pays (food hall bill)`]] }] : []),
              ] },
            ]} />
        )}
        {sheet === 'add' && (
          <MobileSheet title="Add item" sub={unpriced.length ? `${unpriced.length} product${unpriced.length === 1 ? ' has' : 's have'} no ${currencySymbol(cur)} price yet and will land at 0 to type. Set it under Products.` : 'Search the catalogue, or add a custom line'} onClose={() => setSheet(null)} tall>
            <input autoFocus value={itemQ} onChange={e => setItemQ(e.target.value)} placeholder="Search products…" className="w-full px-[15px] py-[13px] rounded-[12px] border bg-transparent text-[15px] text-paper placeholder-dim focus:outline-none" style={{ background: 'var(--surface-solid)', borderColor: 'var(--ink-line)' }} />
            {forSale.filter(p => !itemQ.trim() || `${p.name} ${CAT_LABEL[p.category]}`.toLowerCase().includes(itemQ.trim().toLowerCase())).slice(0, 40).map(p => (
              <SheetRow key={p.id} sub={`${CAT_LABEL[p.category]} · ${p.billing_type === 'monthly' ? 'monthly' : 'one-off'}`} trailing={<span className="font-mono text-[13px] text-paper">{listPrice(p, cur)}</span>} onClick={() => { addProduct(p); setSheet({ item: items.length }); }}>{p.name}</SheetRow>
            ))}
            <SheetRow onClick={() => { addCustom(); setSheet({ item: items.length }); }} sub="Name, price and tax by hand">+ Custom item</SheetRow>
          </MobileSheet>
        )}
        {sheet && typeof sheet === 'object' && items[sheet.item] && (() => {
          const idx = sheet.item; const it = items[idx];
          return (
            <EditSheet title={it.name || 'Item'} values={it} onChange={(k, v) => updateItem(idx, { [k]: v ?? '' })} onCancel={() => setSheet(null)} onSave={() => setSheet(null)} openSections={2}
              sections={[
                { title: 'Item', fields: [
                  { key: 'name', label: 'Name' }, { key: 'description', label: 'Description (shown on the quote)', type: 'textarea' },
                  { key: 'category', label: 'Category', type: 'select', options: Object.entries(CAT_LABEL) },
                  { key: 'billing_type', label: 'Billing', type: 'select', options: [['one_off', 'One-off'], ['monthly', 'Monthly'], ['annual', 'Annual'], ['usage', 'Usage']] },
                  ...(units.length ? [{ key: 'unit_location_id', label: 'Food hall unit', type: 'select', options: [['', 'All units'], ...units.map(u => [u.id, u.label])] }] : []),
                ] },
                { title: 'Price', summary: money(lineTotal(it)), fields: [
                  { key: 'qty', label: 'Qty', type: 'number' }, { key: 'unit_price', label: `Unit ${currencySymbol(cur)}`, type: 'number' },
                  { key: 'discount', label: 'Discount %', type: 'number' }, { key: 'tax_rate', label: `${taxLabelFor(cur)} %`, type: 'number' },
                ] },
              ]} />
          );
        })()}
        {sheet && typeof sheet === 'object' && items[sheet.item] && (
          <button onClick={() => { removeItem(sheet.item); setSheet(null); }} className="fixed z-[71] left-[14px] text-[13px] font-semibold" style={{ bottom: 'calc(14px + env(safe-area-inset-bottom))', color: 'rgb(var(--c-coral-deep))' }}>Remove item</button>
        )}
        {sheet === 'terms' && (
          <MobileSheet title="Terms & notes" onClose={() => setSheet(null)} footer={<PrimaryBtn className="flex-1 justify-center" onClick={() => setSheet(null)}>Done</PrimaryBtn>}>
            <textarea rows={4} value={quote.terms || ''} onChange={e => setQ('terms', e.target.value)} placeholder="Terms & conditions shown on the quote" className="w-full px-[13px] py-[11px] rounded-[12px] border text-[15px] text-paper placeholder-dim focus:outline-none resize-none" style={{ background: 'var(--surface-solid)', borderColor: 'var(--ink-line)' }} />
            <textarea rows={3} value={quote.notes || ''} onChange={e => setQ('notes', e.target.value)} placeholder="Internal notes (not shown to customer)" className="w-full px-[13px] py-[11px] rounded-[12px] border text-[15px] text-paper placeholder-dim focus:outline-none resize-none" style={{ background: 'var(--surface-solid)', borderColor: 'var(--ink-line)' }} />
          </MobileSheet>
        )}
        {sheet === 'savings' && (
          <MobileSheet title="Card-processing savings" sub="Shown to the customer as their savings" onClose={() => setSheet(null)}>
            {!company ? <div className="text-[13px] text-dim px-1">Add a company to the quote to attach a savings proposal.</div> : (
              <>
                {(() => {
                  const a = procAccounts.find(x => x.id === quote.processing_account_id);
                  const our = a ? paymentsArrFromRates(a.rates) : null;
                  if (!our?.priced) return null;
                  return (
                    <div className="rounded-[12px] px-[15px] py-3 border" style={{ background: 'rgb(var(--c-amber) / .10)', borderColor: 'rgb(var(--c-amber) / .30)' }}>
                      <div className="flex items-baseline justify-between">
                        <span className="text-[13px] font-semibold" style={{ color: 'rgb(var(--c-amber-deep))' }}>We earn</span>
                        <span className="text-[16px] font-bold tabular-nums" style={{ color: 'rgb(var(--c-amber-deep))' }}>{moneyFor(ccyOf(a)).m0(our.arr)}/yr</span>
                      </div>
                      <div className="text-[11px] text-dim mt-0.5">Internal only. Never on the customer’s copy.</div>
                    </div>
                  );
                })()}
                <SheetRow active={!quote.processing_account_id} onClick={() => { setQ('processing_account_id', null); setSheet(null); }}>None</SheetRow>
                {procAccounts.map(a => <SheetRow key={a.id} active={quote.processing_account_id === a.id} sub={`saves ${moneyFor(ccyOf(a)).m0(accountSavings(a.rates).saving)}/mo${a.isOwn ? '' : ' · shared'}`} onClick={() => { setQ('processing_account_id', a.id); setSheet(null); }}>{procLabel(a)}</SheetRow>)}
              </>
            )}
          </MobileSheet>
        )}
        {sheet === 'link' && (
          <MobileSheet title="Customer link" onClose={() => setSheet(null)} footer={<PrimaryBtn className="flex-1 justify-center" disabled={hasDuplicates} onClick={() => { copyLink(); setSheet(null); }}>Copy link</PrimaryBtn>}>
            <div className="font-mono text-[12px] text-paper break-all px-1">{publicUrl}</div>
            {hasDuplicates && <div className="mt-3 px-1 text-[12px] font-semibold" style={{ color: 'rgb(var(--c-coral-deep))' }}>{DUP_MSG}</div>}
          </MobileSheet>
        )}
      </div>

      {ordering && <OrderHardwareModal quote={quote} profile={profile} onClose={() => setOrdering(false)} onDone={(to) => { setOrdering(false); if (to) onNavigate?.('inv_to_order'); }} />}
      {/* Header */}
      <div className="hidden lg:flex px-6 py-4 border-b border-bdr items-center gap-3 flex-wrap">
        <button onClick={onClose} className="text-muted hover:text-paper text-lg">&larr;</button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <div className="text-xl font-bold text-paper">Quote #{quote.quote_number}</div>
            <span className={`px-2 py-0.5 text-[10px] font-bold uppercase rounded ${STATUS_STYLES[quote.status]}`}>{quote.status}</span>
          </div>
          <div className="text-xs text-muted mt-0.5">
            {company?.name || 'No company'}{contact ? ` · ${[contact.first_name, contact.last_name].filter(Boolean).join(' ')}` : ''}
          </div>
        </div>
        {canWrite && (
          <div className="flex items-center gap-2">
            {saved && <span className="text-sm text-emerald-600 font-medium">✓ Saved</span>}
            <button onClick={save} disabled={saving} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
            <button onClick={() => setOrdering(true)} disabled={saving} title="Orders the hardware on the saved quote" className="px-4 py-2 text-sm font-semibold rounded-xl border border-bdr hover:bg-card disabled:opacity-50">Order hardware</button>
            {quote.status !== 'won' && <button onClick={markWon} disabled={saving} className="px-4 py-2 text-sm font-semibold rounded-xl bg-emerald-100 text-emerald-700 border border-emerald-200 hover:bg-emerald-200 disabled:opacity-50">Mark Won</button>}
            {canDelete
              ? <button onClick={removeQuote} disabled={deleting || saving} className="px-3 py-2 text-xs text-red-600 border border-red-200 rounded-xl hover:bg-red-50 transition disabled:opacity-50">{deleting ? 'Deleting…' : 'Delete'}</button>
              : <span className="text-[11px] text-dim leading-tight max-w-[200px]">{QUOTE_ACCEPTED_MSG}</span>}
          </div>
        )}
      </div>

      <div className="hidden lg:block flex-1 overflow-y-auto p-6">
        <div className="grid grid-cols-12 gap-4 max-w-[1200px]">
          {/* Line items */}
          <div className="col-span-8 space-y-4">
            <div className="glass-card rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
                <h3 className="text-sm font-bold text-paper">Line items</h3>
                {cur === 'USD' && quote?.location_id && (
                  <span className="text-[11px] text-muted ml-2">
                    {usTax ? usTaxSentence(usTax, (quote?.go_live_date || undefined)) : 'Sales tax: looking up the site\'s rate…'}
                    {usTax?.state && <button type="button" onClick={applyUsTax} className="ml-2 text-ember font-semibold hover:underline">Apply to all lines</button>}
                  </span>
                )}
                {canWrite && (
                  <div className="ml-auto flex items-center gap-2">
                    <SearchSelect className={cell + ' text-xs'} value="" onChange={e => { const p = products.find(x => x.id === e.target.value); if (p) addProduct(p); e.target.value = ''; }}>
                      <option value="">+ Add product…</option>
                      {forSale.map(p => <option key={p.id} value={p.id}>{CAT_LABEL[p.category]}: {p.name} ({listPrice(p, cur)})</option>)}
                    </SearchSelect>
                    <button onClick={addCustom} className="text-xs text-ember hover:text-ember-deep font-medium">+ Custom</button>
                  </div>
                )}
              </div>
              <div className="p-3 space-y-2">
                {canWrite && unpriced.length > 0 && (
                  <div className="text-[11px] text-dim italic">{unpriced.length} product{unpriced.length === 1 ? ' has' : 's have'} no {currencySymbol(cur)} price yet: {unpriced.map(p => p.name).join(', ')}. They land at 0 to type. Set the {currencySymbol(cur)} price under Products.</div>
                )}
                {hasDuplicates && <div className="rounded-xl px-3 py-2 border border-red-300 bg-red-50/60 text-[11px] text-red-700 font-semibold">{DUP_MSG}</div>}
                {items.length === 0 && <div className="text-xs text-dim italic py-4 text-center">No line items yet. Add products from your catalogue.</div>}
                {items.map((it, idx) => (
                  <div key={idx} className={`glass-inner rounded-xl p-3 space-y-2${duplicateIdx.has(idx) ? ' ring-1 ring-red-300' : ''}`}>
                    <div className="flex items-center gap-2">
                      <input className={cell + ' flex-1'} value={it.name} onChange={e => updateItem(idx, { name: e.target.value })} placeholder="Item name" />
                      <button onClick={() => removeItem(idx)} className="text-red-500 hover:text-red-600 text-sm shrink-0">×</button>
                    </div>
                    <textarea className={cell + ' w-full text-xs resize-none'} rows={Math.max(1, String(it.description || '').split('\n').length)} value={it.description || ''} onChange={e => updateItem(idx, { description: e.target.value })} placeholder="Description (shown on the quote)" />
                    {units.length > 0 && (
                      <div className="flex items-center gap-2">
                        <span className="text-[9px] text-dim">Food hall unit</span>
                        <SearchSelect className={cell + ' text-xs flex-1'} value={it.unit_location_id || ''} onChange={e => updateItem(idx, { unit_location_id: e.target.value || null })}>
                          <option value="">All units (the hall)</option>
                          {units.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}
                        </SearchSelect>
                        {canWrite && !it.unit_location_id && units.length > 1 && (
                          <button type="button" onClick={() => copyForEachUnit(idx)} className="text-[11px] text-ember hover:text-ember-deep font-semibold shrink-0">Copy for each unit</button>
                        )}
                      </div>
                    )}
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                      <div><span className="text-[9px] text-dim block">Category</span>
                        <SearchSelect className={cell + ' w-full text-xs'} value={it.category} onChange={e => updateItem(idx, { category: e.target.value })}>
                          {Object.entries(CAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</SearchSelect></div>
                      <div><span className="text-[9px] text-dim block">Billing</span>
                        <SearchSelect className={cell + ' w-full text-xs'} value={it.billing_type} onChange={e => updateItem(idx, { billing_type: e.target.value })}>
                          <option value="one_off">One-off</option><option value="monthly">Monthly</option><option value="annual">Annual</option><option value="usage">Usage</option></SearchSelect></div>
                      <div><span className="text-[9px] text-dim block">Qty</span><input type="number" className={cell + ' w-full'} value={it.qty} onChange={e => updateItem(idx, { qty: e.target.value })} /></div>
                      <div><span className="text-[9px] text-dim block">Unit {currencySymbol(cur)}</span><input type="number" className={cell + ' w-full'} value={it.unit_price} onChange={e => updateItem(idx, { unit_price: e.target.value })} /></div>
                      <div><span className="text-[9px] text-dim block">Disc %</span><input type="number" className={cell + ' w-full'} value={it.discount} onChange={e => updateItem(idx, { discount: e.target.value })} /></div>
                      <div><span className="text-[9px] text-dim block">{taxLabelFor(cur)} %</span><input type="number" className={cell + ' w-full'} value={it.tax_rate ?? defaultTaxRateFor(cur)} onChange={e => updateItem(idx, { tax_rate: e.target.value })} /></div>
                    </div>
                    <div className="text-right text-xs text-muted">Line total: <span className="text-paper font-mono font-semibold">{money(lineTotal(it))}</span>{it.billing_type === 'monthly' ? '/mo' : it.billing_type === 'annual' ? '/yr' : it.category === 'payments' ? '/yr (internal margin)' : ''}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="glass-card rounded-2xl p-4 space-y-2">
              <div className="text-sm font-bold text-paper mb-1">Terms &amp; notes</div>
              <textarea className={input + ' resize-none'} rows={2} value={quote.terms || ''} onChange={e => setQ('terms', e.target.value)} placeholder="Terms & conditions shown on the quote" />
              <textarea className={input + ' resize-none'} rows={2} value={quote.notes || ''} onChange={e => setQ('notes', e.target.value)} placeholder="Internal notes (not shown to customer)" />
            </div>
          </div>

          {/* Sidebar: totals + settings */}
          <div className="col-span-4 space-y-4">
            <div className="glass-card rounded-2xl p-4">
              <div className="text-sm font-bold text-paper mb-3">Totals</div>
              <Row k="One-off subtotal" v={money(totals.oneOff)} />
              <Row k={`${taxLabelFor(cur)} (per line)`} v={money(totals.tax)} />
              <Row k="One-off total" v={money(totals.oneOffTotal)} bold />
              <div className="border-t border-bdr my-2" />
              {/* What the customer pays for software, then what we make, kept
                  apart. One "Recurring ARR" row used to add our card margin to
                  the software and the same figure went out on the customer's
                  page as their yearly total, which is why two sites on the same
                  software showed different years. */}
              <Row k={`Software per month (ex ${taxLabelFor(cur)})`} v={money(totals.softwareMonthly)} />
              <Row k={`Software per year (ex ${taxLabelFor(cur)})`} v={money(totals.saasArr)} />
              {totals.hasAnnual && <div className="text-[10px] text-dim -mt-1 mb-1">Includes lines billed yearly. The customer sees those as a yearly price, not spread into the month.</div>}
              {totals.paymentsArr > 0 && (
                <Row k={totals.paymentsFromCard ? `Card processing margin per year (internal, from card ${totals.cardLabel})` : 'Payments lines per year (internal)'} v={money(totals.paymentsArr)} sub />
              )}
              {totals.paymentsFromCard && <div className="text-[10px] text-dim -mt-1 mb-1">What we charge minus what the cards cost us, times twelve.</div>}
              {totals.cardIgnoredForCurrency && <div className="text-[10px] text-red-600 -mt-1 mb-1">The attached rate card is priced in {totals.cardIgnoredForCurrency} and this quote is in {cur}, so its margin is not counted here.</div>}
              <Row k="Recurring ARR (internal)" v={money(totals.recurringArr)} bold />
              <div className="text-[10px] text-dim mt-1">The customer sees the monthly software price and their card rates. Card margin and ARR are internal.</div>
              <div className="text-[10px] text-dim mt-2 leading-relaxed">{`Software is not charged here: a monthly schedule is created automatically when the site goes live, ${saasStartText(quote.saas_start_days)}. One-off total is what checkout captures.`}</div>
              {byUnit.length > 0 && (
                <div className="mt-3 pt-3 border-t border-bdr">
                  <div className="text-xs font-bold text-paper mb-1">By unit (ex {taxLabelFor(cur)})</div>
                  {byUnit.map(r => (
                    <div key={r.id || 'all'} className="flex items-baseline gap-2 text-xs py-0.5">
                      <span className="flex-1 text-muted truncate">{r.id ? unitName(r.id) : 'All units'}</span>
                      <span className="font-mono text-paper">{money(r.oneOff)}</span>
                      <span className="font-mono text-muted w-24 text-right">{r.monthly ? `${money(r.monthly)}/mo` : r.annual ? `${money(r.annual)}/yr` : ''}</span>
                    </div>
                  ))}
                  <div className="text-[10px] text-dim mt-1">The hall signs once and gets one bill. Each unit's monthly charge starts on its own go live day.</div>
                </div>
              )}
            </div>

            <div className="glass-card rounded-2xl p-4 space-y-3">
              <div className="text-sm font-bold text-paper">Settings</div>
              <div className="grid grid-cols-2 gap-3">
                <div><label className={label}>Status</label><SearchSelect className={input} value={quote.status} onChange={e => setQ('status', e.target.value)}>
                  {['draft','sent','viewed','signed','paid','won','declined','expired','void'].map(s => <option key={s} value={s}>{s}</option>)}</SearchSelect></div>
                <div><label className={label}>Currency</label><SearchSelect className={input} value={cur} onChange={e => changeCurrency(e.target.value)} disabled={curLocked}>
                  <option value="GBP">GBP £</option><option value="USD">USD $</option></SearchSelect></div>
                <div className="col-span-2"><label className={label}>Customer (company)</label>
                  <SearchSelect className={input} value={quote.company_id || ''} onChange={e => changeCompany(e.target.value)} disabled={companyLocked || !canWrite}>
                    {!quote.company_id && <option value="">— None —</option>}
                    {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </SearchSelect>
                  {companyLocked && <div className="text-[11px] text-dim mt-1">An accepted quote stays with the customer who accepted it.</div>}
                  {siteCompany && !companyLocked && (
                    <div className="mt-2 flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-[12px] text-amber-900">
                      <span className="flex-1">This site now belongs to <b>{siteCompany.name}</b>, but the quote is still on {company?.name || 'another customer'}.</span>
                      {canWrite && <button onClick={() => changeCompany(siteCompany.id)} className="shrink-0 font-semibold text-amber-900 underline">Move quote to {siteCompany.name}</button>}
                    </div>
                  )}
                </div>
                <div className="col-span-2"><label className={label}>Location (install site)</label>
                  <SearchSelect className={input} value={quote.location_id || ''} onChange={e => setQ('location_id', e.target.value || null)}>
                    <option value="">— None —</option>
                    {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </SearchSelect>
                  {/* The deal this quote counts towards. The database puts a
                      quote on its site's deal when it is saved, so a site
                      with no deal is said plainly rather than left blank. */}
                  <div className="text-[11px] mt-1.5">
                    {quote.deal_id
                      ? <span className="text-muted">On deal: <button onClick={() => onNavigate?.('deal', quote.deal_id)} className="text-ember hover:text-ember-deep font-medium">{deal?.name || 'open deal'}</button></span>
                      : quote.location_id
                        ? <span className="text-amber-600 font-medium">{NOT_ON_DEAL_MSG}, then save.</span>
                        : <span className="text-dim">Not on a deal. Pick the install site and the quote joins that site's deal when saved.</span>}
                  </div></div>
                <div><label className={label}>Valid until</label><input type="date" className={input} value={quote.valid_until || ''} onChange={e => setQ('valid_until', e.target.value)} /></div>
                <div><label className={label}>Go-live date</label><input type="date" className={input} value={quote.go_live_date || ''} onChange={e => setQ('go_live_date', e.target.value)} /></div>
                <div><label className={label}>Software billing starts</label>
                  <div className="flex items-center gap-2">
                    <input type="number" min="0" max="365" className={input + ' !w-24'} value={quote.saas_start_days ?? 0} onChange={e => setQ('saas_start_days', e.target.value)} />
                    <span className="text-xs text-muted">days after go-live</span>
                  </div></div>
                <div><label className={label}>Payment terms</label><SearchSelect className={input} value={quote.payment_terms} onChange={e => setQ('payment_terms', e.target.value)}>
                  <option value="pay_now">Charge full now</option><option value="deposit">Deposit</option><option value="invoice_later">Invoice later</option></SearchSelect></div>
                {quote.payment_terms === 'deposit' && <div><label className={label}>Deposit %</label><input type="number" className={input} value={quote.deposit_percent || 0} onChange={e => setQ('deposit_percent', e.target.value)} /></div>}
                {hall && (
                  <div className="col-span-2"><label className={label}>Bill to</label>
                    <SearchSelect className={input} value={quote.bill_to_company_id === hall.id ? hall.id : ''} onChange={e => setQ('bill_to_company_id', e.target.value || null)} disabled={companyLocked || !canWrite}>
                      <option value="">{company?.name || 'This unit'} pays</option>
                      <option value={hall.id}>{hall.name} pays (on the food hall's one bill)</option>
                    </SearchSelect>
                    <div className="text-[11px] text-dim mt-1">This company is part of {hall.name}.</div>
                  </div>
                )}
              </div>
            </div>

            <div className="glass-card rounded-2xl p-4 space-y-3">
              <div className="flex items-center gap-2">
                <div className="text-sm font-bold text-paper">Card-processing savings</div>
                {canWrite && company && <button onClick={() => setNewProc(true)} className="ml-auto text-xs text-ember hover:text-ember-deep font-medium">+ New</button>}
              </div>
              {!company ? <div className="text-[11px] text-dim">Add a company to the quote to attach a savings proposal.</div> : (<>
                <SearchSelect className={input} value={quote.processing_account_id || ''} onChange={e => setQ('processing_account_id', e.target.value || null)}>
                  <option value="">— None —</option>
                  {[['This customer', true], ['Other customers', false]].map(([groupLabel, own]) => {
                    const group = procAccounts.filter(a => !!a.isOwn === own);
                    if (!group.length) return null;
                    return (
                      <optgroup key={groupLabel} label={groupLabel}>
                        {group.map(a => <option key={a.id} value={a.id}>{procLabel(a)} · saves {moneyFor(ccyOf(a)).m0(accountSavings(a.rates).saving)}/mo</option>)}
                      </optgroup>
                    );
                  })}
                </SearchSelect>
                {(() => {
                  // A card is priced in its own region's currency. Attaching a US
                  // card to a GBP quote would put dollars on a pound document and
                  // write the wrong number to the deal's payments ARR, so say so
                  // rather than rendering a figure that looks right and is not.
                  const a = procAccounts.find(x => x.id === quote.processing_account_id);
                  if (!a) return null;
                  const cardCcy = ccyOf(a);
                  if (cardCcy === (quote.currency || 'GBP')) return null;
                  return (
                    <div className="rounded-xl p-3 border border-red-300 bg-red-50/60 text-[11px] text-red-700">
                      This proposal is priced in <b>{cardCcy}</b> but the quote is in <b>{quote.currency || 'GBP'}</b>. Change the quote's currency, or build the proposal against the other region's costs. Figures below are in {cardCcy}.
                    </div>
                  );
                })()}
                {(() => {
                  const a = procAccounts.find(x => x.id === quote.processing_account_id);
                  if (!a) return <div className="text-[11px] text-dim">Pick or create a proposal to show the customer their card-processing savings on the quote.</div>;
                  const s = accountSavings(a.rates);
                  const { m0 } = moneyFor(ccyOf(a));
                  return (
                    <div className="glass-inner rounded-xl p-3 text-center">
                      <div className="text-xl font-bold text-emerald-600 tabular-nums">{m0(s.savingYr)}<span className="text-xs text-emerald-700/70"> /yr</span></div>
                      <div className="text-[11px] text-muted">{s.vol ? `${m0(s.saving)}/mo · ${pct2(s.currentEff)} → ${pct2(s.ourEff)} effective` : 'Add volumes to this proposal to calculate savings'}</div>
                    </div>
                  );
                })()}
                {(() => {
                  // What the account is worth to US. Internal only: this figure
                  // never reaches cardSnapshot, so it cannot land on the customer's copy.
                  const a = procAccounts.find(x => x.id === quote.processing_account_id);
                  if (!a) return null;
                  const our = paymentsArrFromRates(a.rates);
                  if (!our.priced) return null;
                  const { m0, m2 } = moneyFor(ccyOf(a));
                  return (
                    <div className="rounded-xl p-3 border" style={{ background: 'rgb(var(--c-amber) / .10)', borderColor: 'rgb(var(--c-amber) / .30)' }}>
                      <div className="flex items-baseline justify-between">
                        <span className="text-[11px] font-semibold" style={{ color: 'rgb(var(--c-amber-deep))' }}>We earn</span>
                        <span className="text-base font-bold tabular-nums" style={{ color: 'rgb(var(--c-amber-deep))' }}>{m0(our.arr)}<span className="text-[11px]"> /yr</span></span>
                      </div>
                      <div className="text-[10px] text-dim mt-0.5">{m2(our.marginMonthly)}/mo margin across {our.priced} priced card type{our.priced === 1 ? '' : 's'}. This is the deal's payments ARR.</div>
                    </div>
                  );
                })()}
                <div className="text-[10px] text-dim">The customer sees only our rate card. Their saving, our cost and “We earn” never appear on their copy.</div>
              </>)}
            </div>

            <div className="glass-card rounded-2xl p-4">
              <div className="text-sm font-bold text-paper mb-2">Customer link</div>
              <div className="flex gap-2">
                <input readOnly value={publicUrl} className={input + ' font-mono text-[10px]'} onFocus={e => e.target.select()} />
                <button onClick={copyLink} disabled={hasDuplicates} title={hasDuplicates ? DUP_MSG : undefined} className="px-2 py-1 text-xs btn-ghost rounded-xl shrink-0 disabled:opacity-50">Copy</button>
              </div>
              {hasDuplicates && <div className="text-[10px] text-red-700 font-semibold mt-1">{DUP_MSG}</div>}
              <div className="text-[10px] text-dim mt-1">The sign &amp; pay page activates with the Stripe phase.</div>
            </div>
          </div>
        </div>
      </div>
      {newProc && company && <AccountModal account={{ company_id: company.id }} companies={[company]} locations={locations}
        onClose={() => setNewProc(false)} onSaved={() => { setNewProc(false); loadProc(company.id); }} />}
    </div>
  );
}

function Row({ k, v, bold, sub }) {
  return (
    <div className="flex justify-between py-1 text-sm">
      <span className={sub ? 'text-muted text-xs' : 'text-muted'}>{k}</span>
      <span className={`font-mono ${bold ? 'text-paper font-bold' : sub ? 'text-muted text-xs' : 'text-paper'}`}>{v}</span>
    </div>
  );
}
