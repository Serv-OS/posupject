import { useUsTax } from '../../lib/useUsTax';
import { usLineTaxRate, taxCategory, usTaxSentence } from '../../lib/usTax';
import { customerBase } from '../../lib/customerUrl';
import { useEffect, useState, useCallback } from 'react';
import { supabase } from '../../lib/supabase';
import { ArrowLeft, Send, Link2, Trash2, Plus, Check, Ban, Repeat, FileDown, FileMinus, Mail, Wallet, Layers } from 'lucide-react';
import { money, invStatus, INV_BADGE, creditMarker, CN_BADGE } from './InvoicesPanel.jsx';
import CreditNoteModal, { plainError, regionToday, loadCreditBasis } from './CreditNoteModal.jsx';
import ApplyCreditModal, { allocError } from './ApplyCreditModal.jsx';
import AmountReceivedModal from './AmountReceivedModal.jsx';
import BillInStagesModal from './BillInStagesModal.jsx';
import CardFeeButton from './CardFeeButton.jsx';
import { listPrice, unitPriceFor, isPricedIn, lineDescriptionFor, BUNDLE_SELECT, bundleParts, bundleBuildable, isSellable } from '../../lib/catalogue';
import { round2, taxLabelFor, defaultTaxRateFor, currencySymbol, currencyLocale } from '../../lib/money';
import { currencyForCountry, loadRegions, mergeSeller } from '../../lib/region';
import { downloadInvoicePdf, creditNotePdf } from '../../lib/invoicePdf';
import { savableLines, namelessWithValue, invoiceTotals } from '../../lib/invoiceLines';
import { stageLines } from '../../lib/invoiceStages';
import { autopayChip } from '../../lib/billingCards';
import { cardPayments, paidBySummary } from '../../lib/paidBy';
import {
  canRaiseCredit, balanceDue, amountPaid, creditState, creditNoteLabel, creditNoteStatusLabel, creditNoteStatusKind,
  cancelCreditEffect, overpaidAdvice, overpaidNotOnCredit, REFUND_METHODS, REASON_MIN, REASON_MAX, CREDITABLE_STATUSES,
  ALLOCATABLE_STATUSES, creditAvailable, creditUse, removeAllocationEffect, refundProblem,
} from '../../lib/creditNotes';
import SearchSelect from '../SearchSelect.jsx';

const FN = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;



export default function InvoiceBuilder({ invoiceId, profile, onClose, onNavigate }) {
  const [inv, setInv] = useState(null);
  const [lines, setLines] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [locations, setLocations] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [products, setProducts] = useState([]);
  const [bundleRows, setBundleRows] = useState([]);
  const [stockCounts, setStockCounts] = useState({});
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [settingsRow, setSettingsRow] = useState(null);
  const [regions, setRegions] = useState([]);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [flash, setFlash] = useState('');
  // Declared up here with the rest: a hook below the loading return would
  // change the hook count between the first render and the next.
  const [flipNote, setFlipNote] = useState('');
  // As last read from the database. `inv` and `lines` carry unsaved edits;
  // credit notes are always raised against what was saved and sent.
  const [savedInv, setSavedInv] = useState(null);
  const [creditNotes, setCreditNotes] = useState([]);
  // False when the credit notes table is not there yet (the migration not
  // applied): then nothing about credit notes is shown, not even the button.
  const [creditsReady, setCreditsReady] = useState(false);
  const [raising, setRaising] = useState(null);     // { invoice, lines, creditedLines } while the raise screen is open
  const [refunding, setRefunding] = useState(null);   // credit note id with the refund form open
  const [cnBusy, setCnBusy] = useState('');            // `${id}:${action}` while one runs
  // Credit applied from credit notes to invoices (credit_allocations). Removed
  // rows are kept and shown struck through, so the history reads right.
  // allocReady stays false when the table is not there yet (the credit
  // allocations migration not applied): then nothing about it is shown.
  const [allocsIn, setAllocsIn] = useState([]);       // applied TO this invoice
  const [allocsOut, setAllocsOut] = useState([]);     // applied FROM this invoice's credit notes
  const [allocReady, setAllocReady] = useState(false);
  // This customer's credit notes on OTHER invoices with credit available, in
  // this invoice's currency: the "credit available" banner on an unpaid invoice.
  // The customer is the company, or with no company the contact, the same rule
  // the apply screen uses, so a sole trader invoiced by contact gets it too.
  const [customerCredit, setCustomerCredit] = useState([]);
  const [applying, setApplying] = useState(null);     // { note } or { invoice } while the apply screen is open
  // The amount received sheet: { kind: 'correction' } from Change, { kind:
  // 'payment' } from Mark paid, with the invoice as last read.
  const [receiving, setReceiving] = useState(null);
  const [staging, setStaging] = useState(false);
  // Every change to the amount received (invoice_payment_adjustments), oldest
  // first, with who made it. historyReady stays false when the table is not
  // there yet (the amount received migration not applied): then Change and
  // the history are not shown.
  const [history, setHistory] = useState([]);
  const [historyReady, setHistoryReady] = useState(false);
  // Adyen's own record of each card payment on this invoice (card, last 4,
  // when). Owner only by RLS; for anyone else it stays [] and the card line
  // still shows, just without the card details.
  const [cardEvents, setCardEvents] = useState([]);
  const canWrite = profile.role === 'owner' || profile.role === 'editor';
  const isOwner = profile.role === 'owner';

  // The allocations on both sides, with the numbers they show (CN-1003 from
  // INV-1046, applied to INV-1050) read as plain rows rather than joins.
  const loadAllocations = useCallback(async (notes, invRow) => {
    const noteIds = (notes || []).map(c => c.id);
    const [to, from] = await Promise.all([
      supabase.from('credit_allocations').select('*').eq('invoice_id', invoiceId).order('created_at'),
      noteIds.length
        ? supabase.from('credit_allocations').select('*').in('credit_note_id', noteIds).order('created_at')
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (to.error || from.error) {
      setAllocReady(false); setAllocsIn([]); setAllocsOut([]); setCustomerCredit([]);
      return;
    }
    const toRows = to.data || [];
    const fromRows = from.data || [];
    const srcIds = [...new Set(toRows.map(a => a.credit_note_id))];
    const icur = invRow?.currency || 'GBP';
    const open = invRow && ALLOCATABLE_STATUSES.includes(invRow.status) && (invRow.company_id || invRow.contact_id);
    const byCustomer = invRow?.company_id ? ['company_id', invRow.company_id] : ['contact_id', invRow?.contact_id];
    const sameCustomer = (c) => (invRow?.company_id ? c.company_id === invRow.company_id : !!invRow?.contact_id && c.contact_id === invRow.contact_id);
    const [src, cc] = await Promise.all([
      srcIds.length ? supabase.from('credit_notes').select('id, credit_number, invoice_id').in('id', srcIds) : Promise.resolve({ data: [] }),
      open
        ? supabase.from('credit_notes').select('*').eq(byCustomer[0], byCustomer[1]).eq('status', 'issued').eq('refund_status', 'owed').eq('currency', icur).order('credit_number')
        : Promise.resolve({ data: [] }),
    ]);
    const noteOf = new Map((src.data || []).map(n => [n.id, n]));
    const ccRows = (cc.data || [])
      .filter(c => c.invoice_id !== invoiceId && sameCustomer(c) && (c.currency || 'GBP') === icur && creditAvailable(c) > 0)
      .sort((a, b) => (Number(a.credit_number) || 0) - (Number(b.credit_number) || 0));
    const invIds = [...new Set([...(src.data || []).map(n => n.invoice_id), ...fromRows.map(a => a.invoice_id)])];
    const nums = invIds.length ? await supabase.from('invoices').select('id, invoice_number').in('id', invIds) : { data: [] };
    const numOf = new Map((nums.data || []).map(i => [i.id, i.invoice_number]));
    setAllocsIn(toRows.map(a => {
      const n = noteOf.get(a.credit_note_id);
      return { ...a, note_number: n?.credit_number, source_invoice_id: n?.invoice_id, source_invoice_number: numOf.get(n?.invoice_id) };
    }));
    setAllocsOut(fromRows.map(a => ({ ...a, target_invoice_number: numOf.get(a.invoice_id) })));
    setCustomerCredit(ccRows);
    setAllocReady(true);
  }, [invoiceId]);

  const loadHistory = useCallback(async () => {
    const h = await supabase.from('invoice_payment_adjustments').select('*').eq('invoice_id', invoiceId).order('created_at', { ascending: true });
    if (h.error) { setHistoryReady(false); setHistory([]); return; }
    const rows = h.data || [];
    const ids = [...new Set(rows.map(r => r.created_by).filter(Boolean))];
    const people = ids.length ? await supabase.from('profiles').select('id, email, display_name').in('id', ids) : { data: [] };
    const nameOf = new Map((people.data || []).map(p => [p.id, p.display_name || p.email]));
    setHistory(rows.map(r => ({ ...r, who: nameOf.get(r.created_by) || (r.created_by ? 'A team member' : 'System') })));
    setHistoryReady(true);
  }, [invoiceId]);

  const loadCardEvents = useCallback(async () => {
    const r = await supabase.from('adyen_events')
      .select('psp_reference, event_code, success, payload, created_at')
      .eq('merchant_reference', `inv-${invoiceId}`).order('created_at', { ascending: true });
    setCardEvents(r.error ? [] : (r.data || []));
  }, [invoiceId]);

  const load = useCallback(async () => {
    const [i, li, c, l, ct, st, pr, sk, cn] = await Promise.all([
      supabase.from('invoices').select('*').eq('id', invoiceId).single(),
      supabase.from('invoice_line_items').select('*').eq('invoice_id', invoiceId).order('sort'),
      supabase.from('companies').select('id, name, address, city, postcode, country').order('name'),
      supabase.from('locations').select('id, name, company_id, address, city, postcode, country').order('name'),
      supabase.from('contacts').select('id, first_name, last_name, email').order('last_name'),
      supabase.from('support_settings').select('*').eq('id', 1).maybeSingle(),
      supabase.from('products').select('id, name, description, default_price, default_price_usd, cost_price_usd, category, is_bundle, track_inventory, sold_separately').eq('active', true).order('name'),
      supabase.from('inv_serials').select('product_id').eq('status', 'in_stock'),
      // Newest first. An error (the credit notes migration not applied yet)
      // reads as no credit notes, so the invoice still opens.
      supabase.from('credit_notes').select('*').eq('invoice_id', invoiceId).order('credit_number', { ascending: false }),
    ]);
    setInv(i.data);
    setSavedInv(i.data);
    setCreditNotes(cn.error ? [] : (cn.data || [])); setCreditsReady(!cn.error);
    setLines((li.data || []).length ? li.data : [{ _new: true, name: '', description: '', qty: 1, unit_price: 0, tax_rate: defaultTaxRateFor(i.data?.currency) }]);
    setCompanies(c.data || []); setLocations(l.data || []); setContacts(ct.data || []);
    setProducts(pr.data || []);
    // Bundle parts, for the "Includes:" text under a bundle line. Staff only.
    supabase.from('product_bundle_items').select(BUNDLE_SELECT).then(r => setBundleRows(r.data || []));
    const counts = {};
    (sk.data || []).forEach(r => { counts[r.product_id] = (counts[r.product_id] || 0) + 1; });
    setStockCounts(counts);
    setSettingsRow(st.data || {});
    loadRegions().then(setRegions);
    loadAllocations(cn.error ? [] : cn.data, i.data);
    loadHistory(); loadCardEvents();
  }, [invoiceId, loadAllocations, loadHistory, loadCardEvents]);
  useEffect(() => { load(); }, [load]);

  // After a credit note or applied credit action: the notes, the invoice's
  // credited and applied figures change, and a cancel or a removal can put a
  // paid invoice back to sent (with what was paid kept) while applying credit
  // can settle it, so those are taken too. Nothing else, so unsaved edits on
  // the page are kept.
  const refreshCredits = useCallback(async () => {
    const [cn, i] = await Promise.all([
      supabase.from('credit_notes').select('*').eq('invoice_id', invoiceId).order('credit_number', { ascending: false }),
      supabase.from('invoices').select('*').eq('id', invoiceId).single(),
    ]);
    if (!cn.error) { setCreditNotes(cn.data || []); setCreditsReady(true); }
    if (i.data) {
      setSavedInv(i.data);
      const { amount_credited, amount_allocated, status, amount_paid, paid_at, updated_at } = i.data;
      setInv(p => (p ? { ...p, amount_credited, amount_allocated, status, amount_paid, paid_at, updated_at } : i.data));
    }
    loadAllocations(cn.error ? [] : cn.data, i.data);
    loadHistory(); loadCardEvents();
  }, [invoiceId, loadAllocations, loadHistory, loadCardEvents]);

  // US sales tax by the site's state (1 Dec 2026): California at the address's exact rate on hardware.
  // Called before the loading return below: a hook must run on every render.
  const usTax = useUsTax(inv?.location_id, inv?.currency || 'GBP');
  if (!inv) return <div className="h-full flex items-center justify-center text-dim text-sm">Loading invoice…</div>;

  const st = invStatus(inv);
  const locked = ['paid', 'void'].includes(inv.status);
  // The invoice's own currency drives every symbol, label and default below.
  const cur = inv.currency || 'GBP';
  const lineTax = (line) => (cur === 'USD' && usTax && usTax.state ? usLineTaxRate(usTax, taxCategory(line, products), (inv.issue_date || undefined)) : defaultTaxRateFor(cur));
  const m = (v) => money(v, cur);
  const taxLbl = taxLabelFor(cur);
  // Changing currency re-bases the DEFAULT tax rates: lines still on the old
  // default (20 GBP / 0 USD) follow to the new one, so a US invoice never
  // quietly carries 20% 'Sales tax'. Custom rates are left alone.
  const changeCurrency = (next) => {
    if (next === cur) return;
    const oldDef = defaultTaxRateFor(cur), newDef = defaultTaxRateFor(next);
    // A price is never carried across currencies: a catalogue line takes the
    // product's price in the new currency (0 if it has none there), and a
    // typed line resets to 0, because its number was in the old money and no
    // exchange rate exists. This also fires when the Company or Location
    // picker flips the currency, which is why it says so on screen.
    setLines(p => p.map(l => ({
      ...l,
      tax_rate: Number(l.tax_rate ?? oldDef) === oldDef ? newDef : l.tax_rate,
      unit_price: l.product_id ? unitPriceFor(products.find(x => x.id === l.product_id), next) : 0,
      // A bundle's parts differ by market, so its parts list follows the money.
      ...(() => { const p = l.product_id && products.find(x => x.id === l.product_id); return p?.is_bundle ? { description: lineDescriptionFor(p, bundleRows, products, next) } : {}; })(),
    })));
    setFlipNote(`Currency changed to ${currencySymbol(next)}. Catalogue lines took their ${currencySymbol(next)} price; typed lines reset to 0.`);
    set('currency', next);
  };
  const set = (k, v) => setInv(p => ({ ...p, [k]: v }));
  const setLine = (i, k, v) => setLines(p => p.map((l, j) => j === i ? { ...l, [k]: v } : l));
  const locs = locations.filter(l => !inv.company_id || l.company_id === inv.company_id);

  const { subtotal, taxAmount, total } = invoiceTotals(lines);

  // Credit notes point at this invoice's lines, and what is left to credit is
  // worked out from its total. Saving re-writes every line (new ids, so those
  // links would be cut) and could drop the total below what is already
  // credited. So while a credit note is issued, lines, totals and the customer
  // are frozen; the way to reduce the invoice further is another credit note.
  // A cancelled note takes nothing off, so once every note is cancelled the
  // invoice can be corrected again (posupcrm works the same way).
  const hasCredits = creditNotes.length > 0;
  const issuedNotes = creditNotes.filter(c => c.status === 'issued');
  const noteLocked = issuedNotes.length > 0 || creditState(inv) !== 'none';
  // Credit applied TO the invoice was checked against its balance, so it
  // freezes the same things until an owner removes it (the database agrees).
  const activeIn = allocsIn.filter(a => !a.removed_at);
  const activeOut = allocsOut.filter(a => !a.removed_at);
  const allocLocked = activeIn.length > 0 || (Number(savedInv?.amount_allocated) || 0) > 0;
  const creditLocked = noteLocked || allocLocked;
  const linesLocked = locked || creditLocked;
  const credited = Number(inv.amount_credited) || 0;
  const allocated = Number(inv.amount_allocated) || 0;
  // What this invoice's own credit notes still have to use or refund.
  const creditLeft = round2(issuedNotes.reduce((s, c) => s + creditAvailable(c), 0));
  const liveInv = { ...inv, total };
  const paidSoFar = amountPaid(liveInv);
  // How the money came in, in words: card through Adyen, or marked paid by hand.
  const cards = savedInv ? cardPayments(savedInv, cardEvents) : [];
  const paidBy = paidSoFar > 0 && savedInv ? paidBySummary(savedInv, cardEvents, historyReady ? history : []) : null;
  // A balance line only when it says something: there is credit, or part has
  // been paid and some is still owed (a deposit). A plain paid invoice already
  // reads Total then Paid, and "Balance due 0.00" under that is noise.
  const showBalance = !['draft', 'void'].includes(inv.status)
    && (creditState(inv) !== 'none' || allocated > 0 || (paidSoFar > 0 && balanceDue(liveInv) > 0));
  // The banner on an unpaid invoice: this customer has credit on other
  // invoices' credit notes that could come off this one.
  const bannerNotes = allocReady && savedInv && ALLOCATABLE_STATUSES.includes(savedInv.status) && balanceDue(savedInv) > 0
    ? customerCredit : [];
  const bannerTotal = round2(bannerNotes.reduce((s, c) => s + creditAvailable(c), 0));
  const bannerFrom = bannerNotes.length === 1 ? creditNoteLabel(bannerNotes[0])
    : bannerNotes.length === 2 ? `${creditNoteLabel(bannerNotes[0])} and ${creditNoteLabel(bannerNotes[1])}`
    : `${bannerNotes.length} credit notes`;
  // Taken beyond what the invoice asks for and not on any credit note as a
  // refund (a card payment that landed after a credit, or paid twice).
  const overpaid = creditsReady ? overpaidNotOnCredit(liveInv, creditNotes) : 0;
  const mark = creditMarker(inv);
  // The amount received row: on every sent, viewed or paid invoice, with
  // Change for an owner or editor once the amount received migration answers.
  const receivedRow = !!savedInv && CREDITABLE_STATUSES.includes(savedInv.status);
  const canChangeReceived = canWrite && historyReady && receivedRow;
  // Mark paid records a payment through the same database function as Change,
  // which takes a sent or viewed invoice with something left to pay (a draft is
  // sent first). Until the lines are locked the total is the one on screen,
  // which is saved before the sheet opens.
  const canMarkPaid = !!savedInv && ALLOCATABLE_STATUSES.includes(savedInv.status)
    && balanceDue(linesLocked ? savedInv : { ...savedInv, total }) > 0;

  // Bill in stages: only before any money or credit has touched the invoice,
  // never on a recurring one (its next run would bill the full amount), and
  // never on a stage that has already been split off.
  const canStage = canWrite && !!savedInv && ['draft', 'sent', 'viewed'].includes(savedInv.status)
    && !linesLocked && !inv.recurring_id && amountPaid(savedInv) === 0 && total > 0
    && !/^Stage \d+ of \d+/.test(savedInv.notes || '');

  const notify = (msg) => { setFlash(msg); setTimeout(() => setFlash(''), 2500); };

  // Resolves to true once saved, false when the save failed. The amount
  // received and the paid status are never written here: Mark paid and Change
  // go through set_invoice_amount_received (AmountReceivedModal).
  const save = async (extra = {}) => {
    // Stop before anything is written: a priced line with no name would be
    // dropped by the insert below and the money would just disappear.
    const nameless = namelessWithValue(lines);
    if (nameless.length) {
      const which = nameless.map(({ index }) => `line ${index + 1}`).join(', ');
      alert(`Give every priced line an item name before saving (${which}). Nothing has been saved.`);
      return false;
    }
    setSaving(true);
    // Asked again at save time: a colleague may have raised a credit note, or
    // applied credit to this invoice, since this screen loaded. A draft can
    // never have either, so drafts skip it.
    let frozen = creditLocked;
    if (!frozen && creditsReady && inv.status !== 'draft') {
      const { count } = await supabase.from('credit_notes').select('id', { count: 'exact', head: true })
        .eq('invoice_id', invoiceId).eq('status', 'issued');
      frozen = (count || 0) > 0;
    }
    if (!frozen && allocReady && inv.status !== 'draft') {
      const { count } = await supabase.from('credit_allocations').select('id', { count: 'exact', head: true })
        .eq('invoice_id', invoiceId).is('removed_at', null);
      frozen = (count || 0) > 0;
    }
    const patch = {
      company_id: inv.company_id || null, location_id: inv.location_id || null, contact_id: inv.contact_id || null,
      currency: cur,
      email_to: (inv.email_to || '').trim() || null, issue_date: inv.issue_date, due_date: inv.due_date || null,
      ...(frozen ? {} : { subtotal, tax_amount: taxAmount, total }),
      terms: (inv.terms || '').trim() || null, notes: (inv.notes || '').trim() || null,
      po_number: (inv.po_number || '').trim() || null, ...extra,
    };
    let { error } = await supabase.from('invoices').update(patch).eq('id', invoiceId);
    if (!error && !frozen) {
      ({ error } = await supabase.from('invoice_line_items').delete().eq('invoice_id', invoiceId));
      const clean = savableLines(lines);
      if (!error && clean.length) {
        ({ error } = await supabase.from('invoice_line_items').insert(clean.map((l, i) => ({
          invoice_id: invoiceId, name: l.name.trim(), description: (l.description || '').trim() || null,
          qty: Number(l.qty) || 1, unit_price: Number(l.unit_price) || 0,
          tax_rate: Number(l.tax_rate) || 0, sort: i,
          // A food hall bill: the unit each line is for stays with the line.
          unit_location_id: l.unit_location_id || null,
        }))));
      }
    }
    setSaving(false);
    // The database refuses new totals or lines once a credit note is issued,
    // even when a colleague's credit landed after the check above. Its message
    // says so in plain words; the page then shows the invoice as it stands.
    if (error) { alert(error.message); load(); return false; }
    load();
    return true;
  };

  const sendInvoice = async () => {
    let to = inv.email_to || contacts.find(c => c.id === inv.contact_id)?.email || '';
    to = prompt('Send invoice to:', to);
    if (!to) return;
    if (!(await save())) return;
    setSending(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${FN}/invoice-send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify({ invoice_id: invoiceId, to: to.trim() }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Send failed');
      notify(`Sent to ${d.to}`);
      load();
    } catch (e) { alert('Send failed: ' + e.message); }
    setSending(false);
  };

  // This invoice becomes stage 1 and the later stages are new drafts. The new
  // invoices are written first, so a failure leaves this one as it was.
  const splitIntoStages = async (stages) => {
    if (!(await save())) return false;
    const { data: fresh } = await supabase.from('invoices').select('*').eq('id', invoiceId).single();
    if (!fresh || amountPaid(fresh) > 0 || !['draft', 'sent', 'viewed'].includes(fresh.status)) {
      alert('This invoice has changed (a payment may have come in). Nothing has been split.');
      load();
      return false;
    }
    const perStage = stageLines(lines, stages, m);
    const n = stages.length;
    const label = `INV-${inv.invoice_number}`;
    const made = [];
    const undo = async () => { if (made.length) await supabase.from('invoices').delete().in('id', made.map(x => x.id)); };
    for (let i = 1; i < n; i++) {
      const t = invoiceTotals(perStage[i]);
      const { data: row, error } = await supabase.from('invoices').insert({
        status: 'draft', company_id: fresh.company_id, location_id: fresh.location_id, contact_id: fresh.contact_id,
        currency: fresh.currency, email_to: fresh.email_to, po_number: fresh.po_number, terms: fresh.terms,
        issue_date: fresh.issue_date, due_date: null, created_by: profile.id,
        subtotal: round2(t.subtotal), tax_amount: round2(t.taxAmount), total: round2(t.total),
        notes: [`Stage ${i + 1} of ${n} of ${label}.`, fresh.notes].filter(Boolean).join('\n'),
      }).select('id, invoice_number').single();
      if (error || !row) { await undo(); alert(`Could not create stage ${i + 1}: ${error?.message || 'no invoice returned'}. Nothing has been split.`); return false; }
      made.push(row);
      const { error: lErr } = await supabase.from('invoice_line_items').insert(perStage[i].map((l, j) => ({ ...l, invoice_id: row.id, sort: j })));
      if (lErr) { await undo(); alert(`Could not write stage ${i + 1}: ${lErr.message}. Nothing has been split.`); return false; }
    }
    const first = invoiceTotals(perStage[0]);
    const later = made.map(x => `INV-${x.invoice_number}`).join(', ');
    let { error } = await supabase.from('invoices').update({
      subtotal: round2(first.subtotal), tax_amount: round2(first.taxAmount), total: round2(first.total),
      notes: [`Stage 1 of ${n}. Later stages: ${later}.`, fresh.notes].filter(Boolean).join('\n'),
    }).eq('id', invoiceId);
    if (!error) ({ error } = await supabase.from('invoice_line_items').delete().eq('invoice_id', invoiceId));
    if (!error) ({ error } = await supabase.from('invoice_line_items').insert(perStage[0].map((l, j) => ({ ...l, invoice_id: invoiceId, sort: j }))));
    if (error) {
      // Put the original lines back before removing the new drafts.
      await supabase.from('invoices').update({ subtotal: fresh.subtotal, tax_amount: fresh.tax_amount, total: fresh.total, notes: fresh.notes }).eq('id', invoiceId);
      await supabase.from('invoice_line_items').delete().eq('invoice_id', invoiceId);
      await supabase.from('invoice_line_items').insert(savableLines(lines).map((l, j) => ({
        invoice_id: invoiceId, name: l.name.trim(), description: (l.description || '').trim() || null,
        qty: Number(l.qty) || 1, unit_price: Number(l.unit_price) || 0, tax_rate: Number(l.tax_rate) || 0, sort: j,
      })));
      await undo();
      alert(`Could not split the invoice: ${error.message}. Nothing has been changed.`);
      load();
      return false;
    }
    load();
    notify(`Split into ${n}: ${label} is stage 1, then ${later} (drafts)`);
    return true;
  };

  const copyLink = async () => {
    await save();
    const url = `${customerBase()}/i/${inv.public_token}`;
    try { await navigator.clipboard.writeText(url); notify(canMarkPaid ? 'Pay link copied: the customer can pay by card from it' : 'Link copied'); } catch { prompt('Invoice link:', url); }
  };

  // The company billing: the invoice currency picks the UK or US company's
  // name, address, terms and footer (Settings, Regions).
  const seller = mergeSeller(settingsRow, regions, inv?.currency);
  const globalTerms = seller?.invoice_terms || '';
  // The seller and customer blocks, shared by the invoice and credit note PDFs.
  const sellerInfo = () => ({
    name: seller?.business_name, address: seller?.business_address,
    email: seller?.business_email, phone: seller?.business_phone,
    logo_url: seller?.logo_url, accent: seller?.quote_accent,
    footer: seller?.invoice_footer || null,
  });
  const billToFor = (row) => {
    const company = companies.find(c => c.id === row.company_id);
    const location = locations.find(l => l.id === row.location_id);
    const contact = contacts.find(c => c.id === row.contact_id);
    const addr = (o) => o ? [o.address, o.city, o.postcode].filter(Boolean).join(', ') : '';
    return {
      companyName: company?.name, companyAddress: addr(company),
      contactName: contact ? [contact.first_name, contact.last_name].filter(Boolean).join(' ') : '',
      contactEmail: contact?.email,
      locationName: location?.name, locationAddress: addr(location),
    };
  };

  // One-click PDF. Persists edits first (unless locked) so the file matches the
  // saved invoice, then renders client-side via the lazy-loaded generator.
  const downloadPdf = async () => {
    setPdfBusy(true);
    try {
      if (!locked && !(await save())) { setPdfBusy(false); return; }
      await downloadInvoicePdf({
        inv: { ...inv, terms: inv.terms || globalTerms }, lines,
        totals: { subtotal, tax: taxAmount, total, paid: inv.amount_paid },
        // Credit applied to this invoice, oldest first, for the
        // "Credit applied CN-1001" lines above the balance.
        allocations: activeIn.map(a => ({ credit_number: a.note_number, amount: Number(a.amount) || 0, allocated_on: a.allocated_on })),
        seller: sellerInfo(),
        billTo: billToFor(inv),
        fmt: m, taxLabel: taxLbl, dateLocale: currencyLocale(cur),
      });
      notify('PDF downloaded');
    } catch (e) { alert('PDF failed: ' + e.message); }
    setPdfBusy(false);
  };

  // Mark paid no longer assumes the balance came in: it opens the amount
  // received sheet asking how much this payment was, starting at the balance
  // due. set_invoice_amount_received adds it to the cash already received, so
  // credit notes and applied credit are never counted as cash. Unsaved edits
  // are saved first, as for a credit note: the database works from the saved
  // total. A draft has not been sent, so it cannot take a payment yet.
  const markPaid = async () => {
    if (!locked && !(await save())) return;
    const { data: fresh } = await supabase.from('invoices').select('*').eq('id', invoiceId).single();
    const basis = fresh || savedInv;
    if (basis?.status === 'paid') { alert(`INV-${inv.invoice_number} has already been paid. Use Change to correct the amount received.`); refreshCredits(); return; }
    setReceiving({ kind: 'payment', invoice: basis });
  };
  // Change: the total the customer has actually paid, with a reason.
  const openChangeReceived = async () => {
    if (!locked && !(await save())) return;
    const { data: fresh } = await supabase.from('invoices').select('*').eq('id', invoiceId).single();
    setReceiving({ kind: 'correction', invoice: fresh || savedInv });
  };
  // Historic payments that went to the POSUP bank account (migration 134).
  const togglePosup = async () => {
    const next = savedInv?.paid_into === 'posup' ? null : 'posup';
    const { error } = await supabase.from('invoices').update({ paid_into: next }).eq('id', invoiceId);
    if (error) { notify(/paid_into/.test(error.message) ? 'Run the SQL for "paid into POSUP" first.' : error.message); return; }
    setSavedInv(v => ({ ...v, paid_into: next }));
    notify(next ? 'Marked as paid into the POSUP account' : 'No longer marked as paid into POSUP');
  };

  const onReceived = (result, { kind, payment }) => {
    setReceiving(null);
    const invLbl = `INV-${inv.invoice_number}`;
    const moved = (result?.credit_moved || []).filter(c => c.refund_status === 'owed').map(c => creditNoteLabel(c.credit_number));
    notify(kind === 'payment'
      ? `${m(payment)} payment recorded${result?.status === 'paid' ? `, ${invLbl} is paid` : ''}`
      : `Amount received is now ${m(result?.amount_paid)}${moved.length ? `, credit to use on ${moved.join(' and ')}` : ''}`);
    refreshCredits();
  };
  const voidInvoice = async () => {
    // The other side of applied credit rests on this invoice (a balance it
    // settled, or credit its note handed on), so an owner removes it first.
    if (activeIn.length || activeOut.length) {
      alert(`Credit has been applied ${activeIn.length && activeOut.length ? 'to and from' : activeIn.length ? 'to' : 'from'} this invoice. An owner must remove the credit applied before the invoice can be voided.`);
      return;
    }
    // A void invoice drops out of every total but its credit notes would not,
    // so the two would disagree. The credit notes are cancelled first.
    if (issuedNotes.length) {
      alert(`This invoice has ${issuedNotes.length === 1 ? 'a credit note' : 'credit notes'} against it. An owner must cancel ${issuedNotes.length === 1 ? 'it' : 'them'} before the invoice can be voided.`);
      return;
    }
    if (!confirm('Void this invoice? The public link will stop working.')) return;
    await save({ status: 'void' });
  };
  const del = async () => {
    // Credit notes keep their invoice for the records (the database refuses
    // the delete), so say so before asking rather than after.
    if (hasCredits) {
      alert(`INV-${inv.invoice_number} has credit notes against it, so it cannot be deleted.`);
      return;
    }
    // Applied credit is kept for the records even once removed.
    if (allocsIn.length) {
      alert(`INV-${inv.invoice_number} has had credit applied to it, so it is kept for the records and cannot be deleted.`);
      return;
    }
    if (!confirm(`Delete invoice INV-${inv.invoice_number}? This cannot be undone.`)) return;
    const { error } = await supabase.from('invoices').delete().eq('id', invoiceId);
    if (error) {
      alert(error.code === '23503'
        ? `INV-${inv.invoice_number} has credit notes or other records linked to it, so it cannot be deleted.`
        : `Could not delete the invoice: ${error.message}`);
      refreshCredits();
      return;
    }
    onClose();
  };

  // ── Credit notes ──
  // The raise screen works from the invoice as SAVED. Unsaved edits are saved
  // first, as Send and PDF do, on a credited invoice too (its header can still
  // change, and the refresh after issuing would otherwise drop the edits).
  // Saving gives the lines new ids, so the invoice, its lines and what earlier
  // credit notes used are read back once the save has landed, and only then
  // does the screen open: it never starts from line ids that are gone.
  const openCredit = async () => {
    if (!locked && !(await save())) return;
    const basis = await loadCreditBasis(invoiceId);
    if (basis.error) { alert(`Could not load the invoice: ${plainError(basis.error)}`); return; }
    if (!canRaiseCredit(basis.invoice)) { alert('Nothing is left to credit on this invoice.'); refreshCredits(); return; }
    setRaising(basis);
  };
  const canCredit = canWrite && creditsReady && canRaiseCredit(savedInv);

  const onCreditIssued = (note, { emailedTo, emailError } = {}) => {
    setRaising(null);
    refreshCredits();
    const lbl = creditNoteLabel(note);
    if (emailError) alert(`${lbl} was issued, but the email did not send: ${emailError}`);
    else notify(emailedTo ? `${lbl} issued and sent to ${emailedTo}` : `${lbl} issued`);
  };

  const creditPdf = async (note) => {
    setCnBusy(`${note.id}:pdf`);
    try {
      const { data: cnLines, error } = await supabase.from('credit_note_lines').select('*').eq('credit_note_id', note.id).order('sort');
      if (error) throw error;
      const ncur = note.currency || cur;
      await creditNotePdf({
        note, lines: cnLines || [], invoice: savedInv || inv,
        // Where its credit went, oldest first, for the "Applied to invoice
        // INV-1050" rows (the public page's PDF prints the same).
        allocations: allocsOut.filter(a => a.credit_note_id === note.id && !a.removed_at)
          .map(a => ({ invoice_number: a.target_invoice_number, amount: Number(a.amount) || 0, allocated_on: a.allocated_on })),
        seller: sellerInfo(), billTo: billToFor(note),
        fmt: (v) => money(v, ncur), taxLabel: taxLabelFor(ncur), dateLocale: currencyLocale(ncur),
      });
    } catch (e) { alert('PDF failed: ' + plainError(e)); }
    setCnBusy('');
  };

  const emailCredit = async (note) => {
    const lbl = creditNoteLabel(note);
    const contactEmail = contacts.find(c => c.id === (note.contact_id || inv.contact_id))?.email;
    const to = prompt(`Email ${lbl} to:`, note.email_to || savedInv?.email_to || contactEmail || '');
    if (!to || !to.trim()) return;
    setCnBusy(`${note.id}:email`);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${FN}/credit-note-send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify({ credit_note_id: note.id, to: to.trim() }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Send failed');
      notify(`${lbl} sent to ${d.to || to.trim()}`);
      refreshCredits();
    } catch (e) { alert(`Could not send ${lbl}: ${plainError(e)}`); }
    setCnBusy('');
  };

  const cancelCredit = async (note) => {
    const lbl = creditNoteLabel(note);
    // Said before asking, by the same rules the database applies.
    const effect = cancelCreditEffect({ invoice: savedInv || inv, notes: creditNotes, noteId: note.id });
    if (effect.problem) { alert(effect.problem); return; }
    const also = [
      creditAvailable(note) > 0 ? `The credit available on it (${money(creditAvailable(note), note.currency || cur)}) is cleared.` : null,
      ...effect.refunds.map(r => shrinkText(creditNotes.find(c => c.id === r.id), r)),
      effect.reopen ? `INV-${inv.invoice_number} was paid for what was left after this credit, so it goes back to Sent with ${m(effect.balance_due)} to pay.` : null,
    ].filter(Boolean);
    const why = prompt(`Cancel ${lbl}? It keeps its number but no longer reduces the invoice.${also.length ? `\n\n${also.join('\n')}` : ''}\n\nWhy is it being cancelled?`);
    if (why == null) return;
    const len = [...why.trim()].length;
    if (len < REASON_MIN || len > REASON_MAX) { alert(`Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.`); return; }
    setCnBusy(`${note.id}:cancel`);
    const { error } = await supabase.rpc('cancel_credit_note', { p_id: note.id, p_reason: why.trim() });
    setCnBusy('');
    if (error) { alert(plainError(error)); return; }
    notify(`${lbl} cancelled`);
    refreshCredits();
  };

  // A note whose credit available shrinks when less of its invoice's
  // settlement is beyond what it asks for (cancelCreditEffect and
  // removeAllocationEffect list them as { id, refund_status, refund_due }).
  const shrinkText = (other, r) => {
    const lbl = creditNoteLabel(other);
    const left = creditAvailable({ ...other, refund_status: r.refund_status, refund_due: r.refund_due });
    return left > 0 ? `The credit available on ${lbl} drops to ${money(left, other?.currency || cur)}.` : `${lbl} has no credit left to use.`;
  };

  // ── Applied credit ──
  // From the banner: credit from this customer's other credit notes comes off
  // this invoice. Unsaved edits are saved first, as for a credit note: once
  // credit is applied the totals and lines are frozen and could not be saved.
  const openUseCredit = async () => {
    if (!locked && !(await save())) return;
    setApplying({ invoice: savedInv || inv });
  };
  const onApplied = (_row, { note, invoice, amount, settles }) => {
    setApplying(null);
    const invLbl = `INV-${invoice.invoice_number}`;
    notify(`${money(amount, note.currency || cur)} from ${creditNoteLabel(note)} applied to ${invLbl}${settles ? `, now paid` : ''}`);
    refreshCredits();
  };

  // Owner only. Read fresh (the allocation, its note, the invoice it went to
  // and that invoice's notes) so what the prompt says is what the database
  // will do, by the rules remove_credit_allocation applies.
  const removeAllocation = async (a) => {
    setCnBusy(`${a.id}:remove`);
    const [ar, nr, ir, inr] = await Promise.all([
      supabase.from('credit_allocations').select('*').eq('id', a.id).single(),
      supabase.from('credit_notes').select('*').eq('id', a.credit_note_id).single(),
      supabase.from('invoices').select('*').eq('id', a.invoice_id).single(),
      supabase.from('credit_notes').select('*').eq('invoice_id', a.invoice_id),
    ]);
    setCnBusy('');
    const loadErr = ar.error || nr.error || ir.error || inr.error;
    if (loadErr || !ar.data || !nr.data || !ir.data) { alert(`Could not load the applied credit: ${allocError(loadErr || 'Applied credit not found.')}`); refreshCredits(); return; }
    const effect = removeAllocationEffect({ allocation: ar.data, note: nr.data, invoice: ir.data, invoiceNotes: inr.data || [] });
    if (effect.problem) { alert(effect.problem); refreshCredits(); return; }
    const acur = nr.data.currency || cur;
    const am = (v) => money(v, acur);
    const noteLbl = creditNoteLabel(nr.data);
    const invLbl = `INV-${ir.data.invoice_number}`;
    const also = [
      `${noteLbl} has ${am(effect.note.credit_available)} of credit available again.`,
      // mark_credit_note_refunded holds one refund per note.
      creditUse(nr.data).refunded > 0 ? `${noteLbl} has already been refunded once, so that credit can be applied to another invoice but not refunded.` : null,
      effect.invoice.reopen
        ? `${invLbl} was paid with this credit, so it goes back to Sent with ${am(effect.invoice.balance_due)} to pay.`
        : `${invLbl} then has ${am(effect.invoice.balance_due)} to pay.`,
      ...effect.refunds.map(r => shrinkText((inr.data || []).find(c => c.id === r.id), r)),
    ].filter(Boolean);
    const why = prompt(`Remove the ${am(ar.data.amount)} of credit from ${noteLbl} applied to ${invLbl}? The record is kept, marked removed.\n\n${also.join('\n')}\n\nWhy is it being removed?`);
    if (why == null) return;
    const len = [...why.trim()].length;
    if (len < REASON_MIN || len > REASON_MAX) { alert(`Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.`); return; }
    setCnBusy(`${a.id}:remove`);
    const { error } = await supabase.rpc('remove_credit_allocation', { p_allocation_id: a.id, p_reason: why.trim() });
    setCnBusy('');
    if (error) { alert(allocError(error)); refreshCredits(); return; }
    notify(`Credit from ${noteLbl} removed from ${invLbl}`);
    refreshCredits();
  };

  const input = "w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper placeholder-dim focus:outline-none focus:border-ember disabled:opacity-60";
  const cell = "px-2 py-1.5 bg-card border border-bdr rounded-lg text-sm text-paper placeholder-dim focus:outline-none focus:border-ember disabled:opacity-60";
  const label = "text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block";

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-6 py-4 border-b border-bdr flex items-center gap-3 flex-wrap">
        <button onClick={onClose} className="text-muted hover:text-paper"><ArrowLeft size={18} /></button>
        <div className="text-xl font-bold text-paper">INV-{inv.invoice_number}</div>
        <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-lg ${INV_BADGE[st]}`}>{st}</span>
        {mark && <span className="text-[10px] font-semibold text-violet-700">{mark}</span>}
        {autopayChip(inv) && (() => { const a = autopayChip(inv); return (
          <span title={inv.autopay_error || undefined}
            className={`text-[10px] font-semibold px-2 py-0.5 rounded-lg ${a.kind === 'ok' ? 'bg-emerald-100 text-emerald-700' : a.kind === 'warn' ? 'bg-amber-100 text-amber-700' : a.kind === 'bad' ? 'bg-red-100 text-red-700' : 'bg-sky-100 text-sky-700'}`}>{a.text}</span>
        ); })()}
        {inv.viewed_at
          ? <span className="text-[10px] font-semibold text-emerald-600" title={`Customer opened the invoice ${new Date(inv.viewed_at).toLocaleString('en-GB')}`}>👁 Viewed {new Date(inv.viewed_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
          : inv.sent_at && <span className="text-[10px] text-muted">Sent {new Date(inv.sent_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · not opened yet</span>}
        {inv.recurring_id && <span className="text-[10px] text-uv flex items-center gap-1"><Repeat size={11} /> from recurring schedule</span>}
        {flash && <span className="text-xs text-emerald-600 font-semibold">✓ {flash}</span>}
        {canWrite && (
          <div className="flex gap-2 ml-auto flex-wrap">
            {!locked && <button onClick={() => save().then(ok => ok && notify('Saved'))} disabled={saving} className="btn-ghost px-4 py-2 rounded-xl text-sm disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>}
            <button onClick={copyLink} title={canMarkPaid ? 'Copies a link to this invoice. The customer opens it and pays by card. Paste it in a text or email.' : 'Copies a link to this invoice'} className="btn-ghost px-3 py-2 rounded-xl text-sm flex items-center gap-1.5"><Link2 size={14} /> {canMarkPaid ? 'Copy pay link' : 'Copy link'}</button>
            <button onClick={downloadPdf} disabled={pdfBusy} title="Download this invoice as a PDF" className="btn-ghost px-3 py-2 rounded-xl text-sm flex items-center gap-1.5 disabled:opacity-50"><FileDown size={14} /> {pdfBusy ? 'Preparing…' : 'PDF'}</button>
            {canStage && <button onClick={() => setStaging(true)} disabled={saving} title="Split this invoice into stages by percentage, each with its own pay link" className="btn-ghost px-3 py-2 rounded-xl text-sm flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"><Layers size={14} /> Bill in stages</button>}
            {canCredit && <button onClick={openCredit} disabled={saving} title="Reduce this invoice with a credit note" className="btn-ghost px-3 py-2 rounded-xl text-sm flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"><FileMinus size={14} /> Raise credit note</button>}
            {!locked && <button onClick={sendInvoice} disabled={sending} className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-1.5 disabled:opacity-50"><Send size={14} /> {sending ? 'Sending…' : inv.sent_at ? 'Resend' : 'Send'}</button>}
            {savedInv && (savedInv.status === 'paid' || Number(savedInv.amount_paid) > 0) && (
              <button onClick={togglePosup} disabled={saving} title="Where the customer's money landed. Tick when they paid into the POSUP bank account instead of ServOS."
                className={`px-3 py-2 rounded-xl text-sm flex items-center gap-1.5 whitespace-nowrap ${savedInv.paid_into === 'posup' ? 'bg-amber-100 text-amber-800 border border-amber-300 font-semibold' : 'btn-ghost'}`}>
                {savedInv.paid_into === 'posup' ? <><Check size={14} /> Paid into POSUP</> : 'Paid into POSUP?'}
              </button>
            )}
            {savedInv && Number(savedInv.amount_paid) > 0 && <CardFeeButton key={`${savedInv.id}-${savedInv.amount_paid}`} inv={savedInv} canWrite={canWrite} />}
            {canMarkPaid && <button onClick={markPaid} disabled={saving} className="px-3 py-2 rounded-xl text-sm font-semibold bg-emerald-500/15 text-emerald-700 border border-emerald-500/30 flex items-center gap-1.5 disabled:opacity-50"><Check size={14} /> Mark paid</button>}
            {!locked && <button onClick={voidInvoice} title="Void" className="btn-ghost px-3 py-2 rounded-xl text-sm flex items-center gap-1.5 text-muted"><Ban size={14} /></button>}
            {profile.role === 'owner' && <button onClick={del} title="Delete" className="px-3 py-2 text-red-600 border border-red-200 rounded-xl hover:bg-red-50"><Trash2 size={14} /></button>}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-[900px] mx-auto space-y-5">

          {/* This customer has credit on another invoice's credit note that
              could come off this unpaid invoice. */}
          {bannerTotal > 0 && (
            <div className="rounded-2xl border border-amber/40 bg-amber/10 px-4 py-3 flex items-center gap-3 flex-wrap">
              <Wallet size={18} className="text-amber-deep shrink-0" />
              <div className="flex-1 min-w-0 text-sm text-paper">
                <span className="font-semibold">{m(bannerTotal)} credit available</span> from {bannerFrom}
              </div>
              {canWrite && (
                <button onClick={openUseCredit} disabled={saving}
                  className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap disabled:opacity-50">Use credit</button>
              )}
            </div>
          )}

          {/* Customer + dates */}
          <div className="glass-card rounded-2xl p-5 grid grid-cols-2 md:grid-cols-3 gap-3">
            <div><label className={label}>Company</label>
              <SearchSelect className={input} disabled={linesLocked} value={inv.company_id || ''} onChange={e => {
                const id = e.target.value || null;
                set('company_id', id); set('location_id', null);
                // A draft follows its customer's country; a sent document never
                // changes currency behind anyone's back.
                if (id && inv.status === 'draft') {
                  const co = companies.find(x => x.id === id);
                  if (co) changeCurrency(currencyForCountry(co.country));
                }
              }}>
                <option value="">—</option>{companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</SearchSelect></div>
            <div><label className={label}>Currency</label>
              <SearchSelect className={input} disabled={inv.status !== 'draft'} value={cur} onChange={e => changeCurrency(e.target.value)}>
                <option value="GBP">GBP £ (UK — VAT)</option>
                <option value="USD">USD $ (US — sales tax)</option>
              </SearchSelect></div>
            <div><label className={label}>Location</label>
              <SearchSelect className={input} disabled={linesLocked} value={inv.location_id || ''} onChange={e => {
                const id = e.target.value || null;
                set('location_id', id);
                // Site country first, then company: a draft for the US site of
                // a UK group bills in dollars. Sent documents never move.
                if (id && inv.status === 'draft') {
                  const loc = locations.find(x => x.id === id);
                  const co = companies.find(x => x.id === inv.company_id);
                  changeCurrency(currencyForCountry(loc?.country || co?.country));
                }
              }}>
                <option value="">—</option>{locs.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</SearchSelect></div>
            <div><label className={label}>Contact</label>
              <SearchSelect className={input} disabled={locked} value={inv.contact_id || ''} onChange={e => set('contact_id', e.target.value || null)}>
                <option value="">—</option>{contacts.map(c => <option key={c.id} value={c.id}>{[c.first_name, c.last_name].filter(Boolean).join(' ') || c.email}</option>)}</SearchSelect></div>
            <div><label className={label}>Send to (email)</label><input className={input} disabled={locked} value={inv.email_to || ''} onChange={e => set('email_to', e.target.value)} placeholder="defaults to contact" /></div>
            <div><label className={label}>PO number</label><input className={input} disabled={locked} value={inv.po_number || ''} onChange={e => set('po_number', e.target.value)} placeholder="Customer purchase order ref" /></div>
            <div><label className={label}>Issue date</label><input type="date" className={input} disabled={locked} value={inv.issue_date || ''} onChange={e => set('issue_date', e.target.value)} /></div>
            <div><label className={label}>Due date</label><input type="date" className={input} disabled={locked} value={inv.due_date || ''} onChange={e => set('due_date', e.target.value)} /></div>
          </div>

          {/* Lines */}
          <div className="glass-card rounded-2xl p-5 space-y-2">
            <div className="flex items-center gap-3">
              <span className={label + ' !mb-0'}>Line items</span>
              {cur === 'USD' && inv.location_id && (
                <span className="text-[11px] text-muted">
                  {usTax ? usTaxSentence(usTax, (inv.issue_date || undefined)) : 'Sales tax: looking up the site\'s rate…'}
                  {usTax?.state && !linesLocked && <button type="button" onClick={() => setLines((prev) => prev.map((l) => ({ ...l, tax_rate: lineTax(l) })))} className="ml-2 text-ember font-semibold hover:underline">Apply to all lines</button>}
                </span>
              )}
              {!linesLocked && (
                <div className="ml-auto flex items-center gap-3">
                  {products.length > 0 ? (
                    <SearchSelect className={input + ' !w-60 !py-1.5 text-xs'} value=""
                      onChange={e => {
                        const p = products.find(x => x.id === e.target.value);
                        if (p) setLines(prev => {
                          const blank = prev.length === 1 && !(prev[0].name || '').trim();
                          const line = { _new: true, product_id: p.id, name: p.name, description: lineDescriptionFor(p, bundleRows, products, cur), qty: 1, unit_price: unitPriceFor(p, cur), tax_rate: lineTax({ product_id: p.id, category: p.category, name: p.name }) };
                          return blank ? [line] : [...prev, line];
                        });
                      }}>
                      <option value="">+ Add from products…</option>
                      {products.filter(isSellable).map(p => <option key={p.id} value={p.id}>
                        {p.name} — {listPrice(p, cur)}{(() => { const n = p.is_bundle ? bundleBuildable(bundleParts(p.id, bundleRows, products, cur), stockCounts) : stockCounts[p.id]; return n != null ? ` (${n} in stock)` : ''; })()}
                      </option>)}
                    </SearchSelect>
                  ) : (
                    <span className="text-[11px] text-dim italic">No products in the catalogue yet — add them under Inventory → Products</span>
                  )}
                  <button onClick={() => setLines(p => [...p, { _new: true, name: '', description: '', qty: 1, unit_price: 0, tax_rate: defaultTaxRateFor(cur) }])}
                    className="text-xs text-ember hover:text-ember-deep font-medium flex items-center gap-1"><Plus size={13} /> Blank line</button>
                </div>
              )}
            </div>
            {flipNote && <div className="text-[11px] text-amber-700">{flipNote}</div>}
            {noteLocked && !locked && (
              <div className="text-[11px] text-dim italic">The lines are locked because a credit note has been issued on this invoice. To reduce it further, raise another credit note.</div>
            )}
            {!noteLocked && allocLocked && !locked && (
              <div className="text-[11px] text-dim italic">The lines are locked because credit has been applied to this invoice. To change them, an owner must remove the credit applied first.</div>
            )}
            {!linesLocked && products.some(p => !isPricedIn(p, cur)) && (
              <div className="text-[11px] text-dim italic">Some products have no {currencySymbol(cur)} price yet and land at 0 to type. Set it under Products.</div>
            )}
            {lines.length === 0 && <div className="text-xs text-dim italic py-4 text-center">No line items yet. Add from products or start a blank line.</div>}
            {lines.map((l, i) => (
              <div key={l.id || `n${i}`} className="glass-inner rounded-xl p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <input className={cell + ' flex-1'} disabled={linesLocked} value={l.name} onChange={e => setLine(i, 'name', e.target.value)} placeholder="Item name — e.g. Card terminal" />
                  {!linesLocked && <button onClick={() => setLines(p => p.filter((_, j) => j !== i))} title="Remove line" className="text-red-500 hover:text-red-600 text-sm shrink-0">&times;</button>}
                </div>
                <textarea className={cell + ' w-full text-xs resize-none'} rows={Math.max(1, String(l.description || '').split('\n').length)} disabled={linesLocked} value={l.description || ''} onChange={e => setLine(i, 'description', e.target.value)} placeholder="Description (shown on the invoice)" />
                <div className="grid grid-cols-3 gap-2">
                  <div><span className="text-[9px] text-dim block">Qty</span>
                    <input type="number" className={cell + ' w-full'} disabled={linesLocked} value={l.qty} onChange={e => setLine(i, 'qty', e.target.value)} placeholder="1" /></div>
                  <div><span className="text-[9px] text-dim block">Unit {currencySymbol(cur)} (ex {taxLbl})</span>
                    <input type="number" className={cell + ' w-full'} disabled={linesLocked} value={l.unit_price} onChange={e => setLine(i, 'unit_price', e.target.value)} placeholder="0.00" /></div>
                  <div><span className="text-[9px] text-dim block">{taxLbl} %</span>
                    <input type="number" className={cell + ' w-full'} disabled={linesLocked} value={l.tax_rate ?? defaultTaxRateFor(cur)} onChange={e => setLine(i, 'tax_rate', e.target.value)} placeholder={String(defaultTaxRateFor(cur))} /></div>
                </div>
                <div className="text-right text-xs text-muted">
                  Net: <span className="text-paper font-mono font-semibold">{m((Number(l.qty) || 0) * (Number(l.unit_price) || 0))}</span>
                  <span className="mx-1.5 text-dim">·</span>
                  {taxLbl}: <span className="text-paper font-mono font-semibold">{m((Number(l.qty) || 0) * (Number(l.unit_price) || 0) * (Number(l.tax_rate) || 0) / 100)}</span>
                </div>
              </div>
            ))}
            <div className="flex justify-end pt-2 border-t border-bdr">
              <div className="w-full max-w-xs space-y-1.5 text-sm">
                <div className="flex justify-between text-muted"><span>Subtotal</span><span className="tabular-nums">{m(subtotal)}</span></div>
                <div className="flex justify-between text-muted"><span>{taxLbl} (per line)</span><span className="tabular-nums">{m(taxAmount)}</span></div>
                <div className="flex justify-between text-base font-bold text-paper pt-1.5 border-t border-bdr"><span>Total</span><span className="tabular-nums">{m(total)}</span></div>
                {/* The cash in: paid in full, a deposit, or paid before a
                    credit was cancelled, so the balance below adds up. Credit
                    applied from another invoice is not cash and is not in it;
                    an invoice settled wholly by credit has no Paid line. */}
                {receivedRow ? (
                  <div className={`flex justify-between items-center gap-2 ${paidSoFar > 0 ? 'text-emerald-600 font-semibold' : 'text-muted'}`}>
                    <span>Amount received</span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      <span className="tabular-nums">{m(paidSoFar)}</span>
                      {canChangeReceived && (
                        <>
                          <span className="text-dim font-normal" aria-hidden="true">·</span>
                          <button type="button" onClick={openChangeReceived} disabled={saving}
                            className="text-ember hover:text-ember-deep font-semibold py-1 -my-1 disabled:opacity-50">Change</button>
                        </>
                      )}
                    </span>
                  </div>
                ) : paidSoFar > 0 && <div className="flex justify-between text-emerald-600 font-semibold"><span>Paid</span><span className="tabular-nums">{m(paidSoFar)}</span></div>}
                {paidBy && <div className="text-xs text-emerald-700 text-right">Paid by: {paidBy}</div>}
                {credited > 0 && <div className="flex justify-between text-violet-700"><span>Credited</span><span className="tabular-nums">-{m(credited)}</span></div>}
                {activeIn.map(a => (
                  <div key={a.id} className="flex justify-between gap-2 text-violet-700">
                    <span className="min-w-0 truncate">Credit applied {creditNoteLabel(a.note_number)}</span>
                    <span className="tabular-nums shrink-0">-{m(a.amount)}</span>
                  </div>
                ))}
                {/* Only while the list above is not loaded yet, so the balance
                    below always has a line that explains it. */}
                {allocated > 0 && activeIn.length === 0 && <div className="flex justify-between text-violet-700"><span>Credit applied</span><span className="tabular-nums">-{m(allocated)}</span></div>}
                {showBalance && <div className="flex justify-between font-bold text-paper pt-1.5 border-t border-bdr"><span>Balance due</span><span className="tabular-nums">{m(balanceDue(liveInv))}</span></div>}
                {creditLeft > 0 && <div className="flex justify-between text-amber-deep font-semibold"><span>Credit to use</span><span className="tabular-nums">{m(creditLeft)}</span></div>}
                {overpaid > 0 && (
                  <div className="text-amber-deep">
                    <div className="flex justify-between font-semibold"><span>Overpaid</span><span className="tabular-nums">{m(overpaid)}</span></div>
                    <div className="text-[11px]">
                      {/* Remove the credit applied, raise a credit note, or refund it: whichever fits. */}
                      {overpaidAdvice({ invoice: liveInv, overpaid, canCredit: creditsReady && canRaiseCredit(savedInv) })}
                      {canChangeReceived && <> If that is not what they paid, <button type="button" onClick={openChangeReceived} disabled={saving} className="underline font-semibold disabled:opacity-50">change the amount received</button>.</>}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Each card payment, with what Adyen told us about it. */}
          {cards.length > 0 && (
            <div className="glass-card rounded-2xl p-5 space-y-2">
              <div className="flex items-center gap-3 flex-wrap">
                <span className={label + ' !mb-0'}>Card payments</span>
                <span className="text-xs text-dim font-mono">({cards.length})</span>
              </div>
              {cards.map(c => (
                <div key={c.psp} className="rounded-xl border border-bdr px-3 py-2 space-y-1">
                  <div className="flex items-center gap-x-2 gap-y-0.5 flex-wrap text-xs">
                    <span className="font-semibold text-paper">
                      {c.brand ? `${c.brand}${c.last4 ? ` ending ${c.last4}` : ''}` : 'Card'}
                    </span>
                    <span className="text-muted">through {c.provider}{c.how === 'saved' ? ', saved card taken automatically' : c.how === 'link' ? ', paid by the customer on the pay link' : ''}</span>
                    {c.at && <span className="text-muted">{fmtWhen(c.at, cur)}</span>}
                    {c.refunded && <span className="text-red-600 font-semibold">Refunded</span>}
                    {c.amount != null && <span className="ml-auto font-mono tabular-nums text-sm text-paper font-semibold whitespace-nowrap">{money(c.amount, c.currency || cur)}</span>}
                  </div>
                  <div className="text-[11px] text-dim font-mono break-all">{c.provider} reference {c.psp}</div>
                </div>
              ))}
            </div>
          )}

          {/* Every change to the amount received: Mark paid and Change. */}
          {historyReady && history.length > 0 && (
            <div className="glass-card rounded-2xl p-5 space-y-2">
              <div className="flex items-center gap-3 flex-wrap">
                <span className={label + ' !mb-0'}>Payment history</span>
                <span className="text-xs text-dim font-mono">({history.length})</span>
              </div>
              {history.map(h => (
                <div key={h.id} className="rounded-xl border border-bdr px-3 py-2 space-y-1">
                  <div className="flex items-center gap-x-2 gap-y-0.5 flex-wrap text-xs">
                    <span className="font-semibold text-paper">{h.kind === 'payment' ? 'Payment' : 'Correction'}</span>
                    <span className="text-muted">{fmtWhen(h.created_at, cur)}</span>
                    <span className="text-muted min-w-0 break-words">{h.who}</span>
                    <span className="ml-auto font-mono tabular-nums text-sm whitespace-nowrap">
                      <span className="text-dim">{m(h.from_amount)}</span> <span className="text-dim" aria-label="to">→</span> <span className="text-paper font-semibold">{m(h.to_amount)}</span>
                    </span>
                  </div>
                  {h.reason && <div className="text-xs text-muted break-words">{h.reason}</div>}
                </div>
              ))}
            </div>
          )}

          {/* Credit applied to this invoice from other invoices' credit notes.
              A settlement, not cash: Paid above stays what was received.
              Removed rows stay, struck through, with why. */}
          {allocReady && allocsIn.length > 0 && (
            <div className="glass-card rounded-2xl p-5 space-y-2">
              <div className="flex items-center gap-3 flex-wrap">
                <span className={label + ' !mb-0'}>Credit applied</span>
                <span className="text-xs text-dim font-mono">({activeIn.length})</span>
              </div>
              {allocsIn.map(a => (
                <AllocationRow key={a.id} a={a} currency={cur} isOwner={isOwner} busy={cnBusy === `${a.id}:remove`}
                  head={creditNoteLabel(a.note_number) || 'Credit note'}
                  link={a.source_invoice_number != null ? { text: `from INV-${a.source_invoice_number}`, onClick: () => onNavigate?.('invoice', a.source_invoice_id) } : null}
                  onRemove={() => removeAllocation(a)} />
              ))}
            </div>
          )}

          {/* Credit notes. Always against the saved invoice; each one is fixed
              once issued apart from its refund and cancel fields. */}
          {creditsReady && hasCredits && (
            <div className="glass-card rounded-2xl p-5 space-y-2">
              <div className="flex items-center gap-3 flex-wrap">
                <span className={label + ' !mb-0'}>Credit notes</span>
                <span className="text-xs text-dim font-mono">({creditNotes.length})</span>
                {canCredit && (
                  <button onClick={openCredit} disabled={saving} className="ml-auto text-xs text-ember hover:text-ember-deep font-medium flex items-center gap-1 disabled:opacity-50"><Plus size={13} /> Raise another</button>
                )}
              </div>
              {creditNotes.map(cn => {
                const gone = cn.status === 'cancelled';
                const ncur = cn.currency || cur;
                const nm = (v) => money(v, ncur);
                const busy = cnBusy.startsWith(`${cn.id}:`);
                const btn = 'btn-ghost px-3 py-2 rounded-xl text-xs flex items-center gap-1.5 disabled:opacity-50';
                // refund_due is all the money the note hands back: some applied
                // to invoices (used), some refunded, the rest still available.
                const use = creditUse(cn);
                const outs = allocsOut.filter(a => a.credit_note_id === cn.id);
                // Plain words ("Used on INV-1036", "£224.00 to use", "Used on
                // INV-1050"); the chip colour keys on the kind, which never
                // carries figures.
                const kind = creditNoteStatusKind(cn);
                const lbl = creditNoteStatusLabel(cn, {
                  invoiceNumber: inv.invoice_number,
                  usedOn: allocReady ? outs.map(a => ({ invoice_number: a.target_invoice_number, removed_at: a.removed_at })) : undefined,
                  money: (v) => nm(v),
                });
                const canApply = canWrite && allocReady && !gone && use.left > 0;
                const refundedText = use.refunded > 0
                  ? `${cn.refunded_at ? ` on ${fmtDay(cn.refunded_at, ncur)}` : ''}${cn.refund_method && cn.refund_method !== 'Other' ? ` by ${cn.refund_method.toLowerCase()}` : ''}${cn.refund_note ? `. ${cn.refund_note}` : ''}`
                  : '';
                return (
                  <div key={cn.id} className="glass-inner rounded-xl p-3 space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`font-mono text-sm font-semibold ${gone ? 'line-through text-dim' : 'text-paper'}`}>{creditNoteLabel(cn)}</span>
                      <span className="text-xs text-muted">{fmtDay(cn.issue_date, ncur)}</span>
                      <span className={`ml-auto font-mono tabular-nums text-sm ${gone ? 'line-through text-dim' : 'text-paper font-semibold'}`}>{nm(cn.total)}</span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`text-xs font-semibold px-2 py-1 rounded-lg break-words ${CN_BADGE[kind]}`}>{lbl}</span>
                      {canApply && (
                        <button type="button" onClick={() => setApplying({ note: cn })} disabled={busy}
                          className="btn-glass px-3 py-1.5 min-h-[34px] rounded-xl text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"><Wallet size={13} /> Apply</button>
                      )}
                    </div>
                    <div className={`text-xs break-words ${gone ? 'text-dim' : 'text-muted'}`}>{cn.reason}</div>
                    {!gone && use.left === 0 && cn.refund_status === 'allocated' && !allocReady && (
                      <div className="text-xs text-emerald-700">Used {nm(use.used)} on {outs.filter(a => !a.removed_at).length === 1 ? 'an invoice' : 'invoices'}</div>
                    )}
                    {!gone && use.left === 0 && cn.refund_status === 'refunded' && (
                      <div className="text-xs text-emerald-700">
                        {use.used > 0 ? `Used ${nm(use.used)}, refunded ${nm(use.refunded)}` : `Refunded ${nm(use.refunded)}`}{refundedText}
                      </div>
                    )}
                    {!gone && use.left > 0 && use.refunded > 0 && refundedText && (
                      <div className="text-[11px] text-dim">Refunded{refundedText}</div>
                    )}
                    {/* One refund per note: what is left after a refund (credit
                        applied and then removed) can only be applied again. */}
                    {!gone && use.left > 0 && use.refunded > 0 && (
                      <div className="text-[11px] text-muted">This note has already been refunded once, so the {nm(use.left)} left can be applied to an invoice but not refunded again.</div>
                    )}
                    {allocReady && outs.map(a => (
                      <AllocationRow key={a.id} a={a} currency={ncur} isOwner={isOwner} busy={cnBusy === `${a.id}:remove`}
                        head="Applied to"
                        link={{ text: a.target_invoice_number != null ? `INV-${a.target_invoice_number}` : 'an invoice', onClick: () => onNavigate?.('invoice', a.invoice_id) }}
                        onRemove={() => removeAllocation(a)} />
                    ))}
                    {gone && (
                      <div className="text-xs text-dim">Cancelled{cn.cancelled_at ? ` ${fmtDay(cn.cancelled_at, ncur)}` : ''}{cn.cancel_reason ? `: ${cn.cancel_reason}` : ''}</div>
                    )}
                    {cn.sent_at && <div className="text-[10px] text-dim">Emailed{cn.email_to ? ` to ${cn.email_to}` : ''} {fmtDay(cn.sent_at, ncur)}</div>}
                    <div className="flex items-center gap-2 flex-wrap">
                      <button onClick={() => creditPdf(cn)} disabled={busy} className={btn}><FileDown size={13} /> {cnBusy === `${cn.id}:pdf` ? 'Preparing…' : 'PDF'}</button>
                      {canWrite && !gone && <button onClick={() => emailCredit(cn)} disabled={busy} className={btn}><Mail size={13} /> {cnBusy === `${cn.id}:email` ? 'Sending…' : cn.sent_at ? 'Email again' : 'Email'}</button>}
                      {canWrite && !refundProblem({ note: cn }) && refunding !== cn.id && (
                        <button onClick={() => setRefunding(cn.id)} disabled={busy} className={btn + ' !text-emerald-700'}><Check size={13} /> Mark refunded</button>
                      )}
                      {/* A refund already on it can never be cancelled (the
                          database refuses), so the button is not offered. */}
                      {isOwner && !gone && cn.refund_status !== 'refunded' && use.refunded === 0 && (
                        <button onClick={() => cancelCredit(cn)} disabled={busy} className={btn + ' !text-red-600 ml-auto'}><Ban size={13} /> {cnBusy === `${cn.id}:cancel` ? 'Cancelling…' : 'Cancel'}</button>
                      )}
                    </div>
                    {refunding === cn.id && (
                      <RefundForm note={cn} currency={ncur} money={nm}
                        onCancel={() => setRefunding(null)}
                        onDone={() => { setRefunding(null); notify(`${creditNoteLabel(cn)} marked refunded`); refreshCredits(); }} />
                    )}
                  </div>
                );
              })}
              <div className="text-[11px] text-dim pt-1">
                Credit to use on another invoice appears when the customer has paid more than they now owe.{' '}
                {canChangeReceived
                  ? <button type="button" onClick={openChangeReceived} disabled={saving} className="text-ember hover:text-ember-deep hover:underline disabled:opacity-50">Correct the amount received</button>
                  : 'Correct the amount received'} if they paid more.
              </div>
            </div>
          )}

          {/* Notes + terms */}
          <div className="glass-card rounded-2xl p-5 space-y-3">
            <div><label className={label}>Notes (shown on the invoice)</label>
              <textarea className={input + ' resize-none'} rows={2} disabled={locked} value={inv.notes || ''} onChange={e => set('notes', e.target.value)} /></div>
            <div><label className={label}>Terms</label>
              <textarea className={input + ' resize-none'} rows={3} disabled={locked} value={inv.terms || ''} onChange={e => set('terms', e.target.value)}
                placeholder={globalTerms ? `Default: ${globalTerms.slice(0, 120)}…` : 'Falls back to this company\'s invoice terms in Settings, Regions'} /></div>
          </div>

        </div>
      </div>

      {raising && (
        <CreditNoteModal invoice={raising.invoice} invoiceLines={raising.lines} creditedLines={raising.creditedLines}
          contactEmail={contacts.find(c => c.id === raising.invoice.contact_id)?.email || ''}
          onClose={() => setRaising(null)} onIssued={onCreditIssued} />
      )}
      {applying && (
        <ApplyCreditModal note={applying.note || null} invoice={applying.invoice || null}
          onClose={() => setApplying(null)} onApplied={onApplied} />
      )}
      {staging && (
        <BillInStagesModal invoiceLabel={`INV-${inv.invoice_number}`} lines={lines} fmt={m}
          onClose={() => setStaging(false)} onSplit={splitIntoStages} />
      )}
      {receiving && (
        <AmountReceivedModal invoice={receiving.invoice} kind={receiving.kind}
          onClose={() => setReceiving(null)} onSaved={onReceived} />
      )}
    </div>
  );
}

// A date or timestamp as a day, in the invoice's own locale.
function fmtDay(d, currency) {
  if (!d) return '';
  const date = new Date(String(d).length <= 10 ? `${d}T00:00:00` : d);
  if (Number.isNaN(date.getTime())) return String(d);
  return date.toLocaleDateString(currencyLocale(currency), { day: 'numeric', month: 'short', year: 'numeric' });
}

// When an amount received changed: the day and the time, in the invoice's locale.
function fmtWhen(d, currency) {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return String(d);
  return date.toLocaleString(currencyLocale(currency), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// One credit_allocations row, on either side: "CN-1003 from INV-1046" on the
// invoice it went to, "Applied to INV-1050" on the note it came from. The
// date, the amount and the note typed when it was applied; Remove for the
// owner while it stands, and once removed, when and why.
function AllocationRow({ a, currency, head, link, isOwner, busy, onRemove }) {
  const gone = !!a.removed_at;
  const am = (v) => money(v, currency);
  return (
    <div className={`rounded-xl border border-bdr px-3 py-2 space-y-1 ${gone ? 'opacity-80' : ''}`}>
      <div className="flex items-center gap-2 flex-wrap text-xs">
        <span className={`font-semibold ${gone ? 'line-through text-dim' : 'text-paper'}`}>{head}</span>
        {link && (
          <button type="button" onClick={link.onClick} className={`font-mono ${gone ? 'text-dim line-through' : 'text-ember hover:text-ember-deep'} hover:underline`}>{link.text}</button>
        )}
        <span className="text-muted">{fmtDay(a.allocated_on || a.created_at, currency)}</span>
        <span className={`ml-auto font-mono tabular-nums text-sm ${gone ? 'line-through text-dim' : 'text-violet-700 font-semibold'}`}>{am(a.amount)}</span>
      </div>
      {a.note && <div className={`text-xs break-words ${gone ? 'text-dim' : 'text-muted'}`}>{a.note}</div>}
      {gone && (
        <div className="text-xs text-dim break-words">Removed {fmtDay(a.removed_at, currency)}{a.remove_reason ? `: ${a.remove_reason}` : ''}</div>
      )}
      {isOwner && !gone && (
        <div className="flex justify-end">
          <button type="button" onClick={onRemove} disabled={busy}
            className="btn-ghost px-3 py-2 rounded-xl text-xs flex items-center gap-1.5 !text-red-600 disabled:opacity-50"><Ban size={13} /> {busy ? 'Removing…' : 'Remove'}</button>
        </div>
      )}
    </div>
  );
}

// Records a refund made outside the app (a bank transfer, a refund on the card
// machine). Nothing goes to Stripe; mark_credit_note_refunded only notes it.
function RefundForm({ note, currency, money: nm, onDone, onCancel }) {
  const today = regionToday(currency);
  const [method, setMethod] = useState(REFUND_METHODS[0]);
  const [on, setOn] = useState(today);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const field = 'w-full r-field !text-[16px] sm:!text-sm';
  const lbl = 'text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-muted mb-1 block';

  const save = async () => {
    setErr('');
    if (!on) { setErr('Pick the day the refund was made.'); return; }
    if (on > today) { setErr('The refund date cannot be in the future.'); return; }
    setBusy(true);
    const { error } = await supabase.rpc('mark_credit_note_refunded', {
      p_id: note.id, p_method: method, p_note: text.trim() || null, p_refunded_on: on,
    });
    setBusy(false);
    if (error) { setErr(plainError(error)); return; }
    onDone();
  };

  return (
    <div className="rounded-xl border border-bdr p-3 space-y-2">
      <div className="text-xs text-paper font-semibold">Record the {nm(creditAvailable(note))} refund</div>
      {creditUse(note).used > 0 && (
        <div className="text-[11px] text-muted">{nm(creditUse(note).used)} of this credit has been used on invoices, so only what is left is refunded.</div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="min-w-0"><span className={lbl}>How</span>
          <SearchSelect className={field} value={method} disabled={busy} onChange={e => setMethod(e.target.value)}>
            {REFUND_METHODS.map(x => <option key={x} value={x}>{x}</option>)}
          </SearchSelect></label>
        <label className="min-w-0"><span className={lbl}>Refunded on</span>
          <input type="date" className={field} value={on} max={today} disabled={busy} onChange={e => setOn(e.target.value)} /></label>
      </div>
      <label className="block"><span className={lbl}>Note (optional)</span>
        <input className={field} value={text} maxLength={500} disabled={busy} onChange={e => setText(e.target.value)} placeholder="e.g. Bank reference" /></label>
      {err && <div className="text-xs text-red-600 font-semibold" role="alert">{err}</div>}
      <div className="flex items-center gap-2">
        <button onClick={save} disabled={busy} className="btn-glass px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-50">{busy ? 'Saving…' : 'Mark refunded'}</button>
        <button onClick={onCancel} disabled={busy} className="btn-ghost px-3 py-2 rounded-xl text-xs disabled:opacity-50">Close</button>
      </div>
    </div>
  );
}
