import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { costFor } from '../../lib/catalogue';
import { ShoppingCart, Plus, X, Truck, Trash2, Send, ExternalLink, KeyRound, Copy, Eye, EyeOff } from 'lucide-react';
import { codeFor } from '../../lib/orderHardware';
import { loadRegions } from '../../lib/region';
import { supplierFor, paymentLine, greeting, payState } from '../../../supabase/functions/_shared/poText.ts';
import { parseSerials, receiveShipment, fmtCost, supplierCurrency, shipmentCurrency, shippedByProduct } from '../../lib/inventoryOps';
import { CURRENCIES, currencySymbol, taxLabelFor, defaultTaxRateFor } from '../../lib/money';
import { fmtDay } from '../../lib/day';
import SearchSelect from '../SearchSelect.jsx';

// Product cost prices are GBP list (same rule as the quote catalogue), so they
// are only prefilled into a PO / shipment / stock-in line struck in GBP.
const CATALOGUE_CCY = 'GBP';

const input = "w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper placeholder-dim focus:outline-none focus:border-ember";
const label = "text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block";
const PO_BADGE = { pending: 'bg-amber-100 text-amber-700', partial: 'bg-blue-100 text-blue-700', received: 'bg-emerald-100 text-emerald-700', cancelled: 'bg-slate-200 text-slate-500' };

export default function PurchasingView({ profile, initialTab = 'orders' }) {
  const [tab, setTab] = useState(initialTab);
  const [orders, setOrders] = useState([]);
  const [shipments, setShipments] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [creatingPO, setCreatingPO] = useState(false);
  const [arranging, setArranging] = useState(null);   // order (or null) -> shipment modal
  const [receiving, setReceiving] = useState(null);   // shipment -> receive modal
  const [editSupplier, setEditSupplier] = useState(null);
  const [sending, setSending] = useState(null);       // order -> send to supplier modal
  const [regions, setRegions] = useState([]);
  const [logins, setLogins] = useState([]);         // owner only (RLS): supplier website logins
  const canWrite = profile.role === 'owner' || profile.role === 'editor';

  useEffect(() => { load(); loadRegions().then(setRegions); }, []);
  const load = async () => {
    const [o, sh, su, p, w] = await Promise.all([
      supabase.from('inv_orders').select('*, lines:inv_order_lines(*)').order('created_at', { ascending: false }),
      supabase.from('inv_shipments').select('*, lines:inv_shipment_lines(*), warehouse:inv_warehouses(name)').order('created_at', { ascending: false }),
      supabase.from('inv_suppliers').select('*').order('name'),
      supabase.from('products').select('id, name, inv_category, default_price, cost_price, cost_price_usd, cost_tax_rate, sku, sku_us').eq('active', true).order('name'),
      supabase.from('inv_warehouses').select('*'),
    ]);
    if (profile.role === 'owner') supabase.from('inv_supplier_logins').select('*').then(r => setLogins(r.data || []));
    setOrders(o.data || []); setShipments(sh.data || []); setSuppliers(su.data || []);
    setProducts(p.data || []); setWarehouses(w.data || []);
  };

  const transit = shipments.filter(s => s.status === 'in_transit');
  const shipHistory = shipments.filter(s => s.status !== 'in_transit');

  const toOrder = orders.filter(o => !o.sent_at && o.status !== 'cancelled' && o.status !== 'received');
  const supplierOf = (o) => suppliers.find(s => s.id === o.supplier_id) || suppliers.find(s => String(s.name || '').trim().toLowerCase() === String(o.supplier_name || '').trim().toLowerCase());
  const TABS = [['to_order', `To order (${toOrder.length})`], ['orders', `Purchase Orders (${orders.length})`], ['transit', `In Transit (${transit.length})`],
    ['shiphist', 'Shipment History'], ['suppliers', `Suppliers (${suppliers.length})`]];

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 border-b border-bdr flex items-center gap-3 flex-wrap">
        <ShoppingCart size={20} className="text-ember" />
        <div className="text-xl font-bold text-paper mr-2">Purchasing</div>
        <div className="flex gap-0.5 bg-card rounded-xl p-0.5">
          {TABS.map(([k, lbl]) => (
            <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${tab === k ? 'bg-ember text-white' : 'text-muted'}`}>{lbl}</button>
          ))}
        </div>
        {canWrite && tab === 'orders' && <button onClick={() => setCreatingPO(true)} className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold ml-auto flex items-center gap-1.5"><Plus size={15} /> New PO</button>}
        {canWrite && tab === 'transit' && <button onClick={() => setArranging({})} className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold ml-auto flex items-center gap-1.5"><Truck size={15} /> Arrange shipment</button>}
        {canWrite && tab === 'suppliers' && <button onClick={() => setEditSupplier({})} className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold ml-auto flex items-center gap-1.5"><Plus size={15} /> Add supplier</button>}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-[1100px] mx-auto space-y-3">

          {tab === 'orders' && orders.map(o => {
            const received = o.lines.reduce((s, l) => s + (l.received_qty || 0), 0);
            const total = o.lines.reduce((s, l) => s + l.qty, 0);
            const shippedMap = shippedByProduct(o, shipments);
            const shipped = Object.values(shippedMap).reduce((a, b) => a + b, 0);
            const remaining = total - shipped;
            const openShipment = shipments.find(sh => sh.order_id === o.id && sh.status === 'in_transit');
            const displayStatus = (o.status !== 'cancelled' && o.status !== 'received' && remaining <= 0 && openShipment) ? 'in transit' : o.status;
            const ccy = supplierCurrency(suppliers, o); // PO has no currency column: it is the supplier's
            const cancelOrder = async () => {
              if (!confirm(`Cancel ${o.po_number}?`)) return;
              await supabase.from('inv_orders').update({ status: 'cancelled' }).eq('id', o.id);
              load();
            };
            return (
              <div key={o.id} className="glass-card rounded-2xl p-5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-bold text-paper">{o.po_number}</span>
                  <span className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded ${displayStatus === 'in transit' ? 'bg-blue-100 text-blue-700' : PO_BADGE[o.status]}`}>{displayStatus}</span>
                  <span className="text-sm text-muted">{o.supplier_name}</span>
                  <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-card border border-bdr text-muted">{o.region === 'US' ? 'US' : 'UK'}</span>
                  {o.expected_by && <span className="text-xs text-dim">· expected {fmtDay(o.expected_by, { day: 'numeric', month: 'short' })}</span>}
                  <span className="text-xs text-dim">· {shipped}/{total} shipped · {received}/{total} received</span>
                  <span className="ml-auto text-sm font-semibold text-paper tabular-nums">{fmtCost(o.total_with_tax, ccy)}</span>
                </div>
                <SentLine o={o} ccy={ccy} />
                {canWrite && o.status !== 'received' && o.status !== 'cancelled' && (
                  <div className="flex items-center gap-2 mt-2 flex-wrap">
                    {!o.sent_at && (
                      <button onClick={() => setSending(o)} className="px-3 py-1.5 rounded-xl bg-ember text-white text-xs font-semibold hover:opacity-90 flex items-center gap-1">
                        <Send size={12} /> Send to supplier</button>
                    )}
                    {o.sent_at && !o.on_account && !o.paid_at && (
                      <button onClick={async () => { await supabase.from('inv_orders').update({ paid_at: new Date().toISOString() }).eq('id', o.id); load(); }}
                        className="px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-700 border border-emerald-500/30 text-xs font-semibold hover:bg-emerald-500/25">Mark pro forma paid</button>
                    )}
                    {o.sent_at && <button onClick={() => setSending(o)} className="px-3 py-1.5 rounded-xl btn-ghost text-xs">Send again</button>}
                    {remaining > 0 && (
                      <button onClick={() => setArranging(o)} className="px-3 py-1.5 rounded-xl bg-ember/15 text-ember-deep border border-ember/25 text-xs font-semibold hover:bg-ember/25 flex items-center gap-1">
                        <Truck size={12} /> {shipped > 0 ? 'Arrange remaining' : 'Arrange / split shipment'}</button>
                    )}
                    {openShipment && (
                      <button onClick={() => setReceiving(openShipment)} className="px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-700 border border-emerald-500/30 text-xs font-semibold hover:bg-emerald-500/25">
                        Receive (full or part)</button>
                    )}
                    {shipped === 0 && <button onClick={cancelOrder} className="px-3 py-1.5 rounded-xl text-red-600 border border-red-200 text-xs font-semibold hover:bg-red-50">Cancel</button>}
                  </div>
                )}
                <div className="mt-2 text-xs text-muted space-y-0.5">
                  {o.lines.map(l => {
                    const lShipped = Math.min(shippedMap[l.product_name] || 0, l.qty);
                    const landedTotal = (l.landed_unit_cost ?? l.unit_cost ?? 0) * l.qty;
                    return (
                      <div key={l.id} className="flex items-center gap-2 flex-wrap">
                        <span className="text-paper">{l.product_name}</span><span>× {l.qty}</span>
                        <span className="text-dim">@ {fmtCost(l.unit_cost, ccy)}{l.landed_unit_cost != null && l.landed_unit_cost !== l.unit_cost ? ` (landed ${fmtCost(l.landed_unit_cost, ccy)} · ${fmtCost(landedTotal, ccy)} total)` : ''}</span>
                        <span className="ml-auto text-dim">{lShipped}/{l.qty} shipped · {l.received_qty || 0}/{l.qty} received</span>
                      </div>
                    );
                  })}
                  {o.tax_amount > 0 && <div className="text-dim">{taxLabelFor(ccy)}: {fmtCost(o.tax_amount, ccy)}{o.tax_rate ? ` (${o.tax_rate}%)` : ''}{o.tax_ref ? ` · ${o.tax_ref}` : ''} · Total inc tax: {fmtCost(o.total_with_tax, ccy)}</div>}
                </div>
              </div>
            );
          })}
          {tab === 'orders' && orders.length === 0 && <Empty>No purchase orders yet.</Empty>}

          {tab === 'to_order' && toOrder.map(o => (
            <ToOrderCard key={o.id} o={o} supplier={supplierOf(o)} products={products} login={logins.find(l => l.supplier_id === o.supplier_id && l.region === (o.region === 'US' ? 'US' : 'UK'))}
              isOwner={profile.role === 'owner'} canWrite={canWrite} ccy={supplierCurrency(suppliers, o)}
              onSend={() => setSending(o)}
              onOrdered={async () => {
                const sup = supplierFor(supplierOf(o) || {}, o.region === 'US' ? 'US' : 'UK');
                await supabase.from('inv_orders').update({ sent_at: new Date().toISOString(), sent_to: 'website', sent_by: profile.display_name || profile.email, on_account: sup.onAccount }).eq('id', o.id);
                load();
              }} />
          ))}
          {tab === 'to_order' && toOrder.length === 0 && <Empty>Nothing to order. Orders from a quote that cannot be emailed land here.</Empty>}

          {tab === 'transit' && transit.map(s => <ShipmentCard key={s.id} s={s} ccy={shipmentCurrency(s, orders, suppliers)} canWrite={canWrite} onReceive={() => setReceiving(s)} />)}
          {tab === 'transit' && transit.length === 0 && <Empty>Nothing in transit.</Empty>}

          {tab === 'shiphist' && shipHistory.map(s => <ShipmentCard key={s.id} s={s} ccy={shipmentCurrency(s, orders, suppliers)} />)}
          {tab === 'shiphist' && shipHistory.length === 0 && <Empty>No shipment history.</Empty>}

          {tab === 'suppliers' && suppliers.map(su => (
            <div key={su.id} className="glass-card rounded-2xl px-5 py-3.5 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold text-paper">{su.name}</div>
                <div className="text-xs text-muted">{[su.contact_name, su.email, su.phone].filter(Boolean).join(' · ') || 'No contact details'}</div>
                <div className="text-[11px] text-dim mt-0.5">{su.order_method === 'online' ? 'Order on their website' : 'Order by email'} · UK: {su.credit_uk ? 'credit account' : 'pay up front'} · US: {su.email_us || su.order_url_us ? (su.credit_us ? 'credit account' : 'pay up front') : 'not set up'}</div>
              </div>
              {canWrite && <button onClick={() => setEditSupplier(su)} className="btn-ghost px-3 py-1.5 rounded-xl text-xs">Edit</button>}
            </div>
          ))}
          {tab === 'suppliers' && suppliers.length === 0 && <Empty>No suppliers yet.</Empty>}
        </div>
      </div>

      {sending && <SendModal order={sending} supplier={suppliers.find(s => s.id === sending.supplier_id) || suppliers.find(s => String(s.name || '').trim().toLowerCase() === String(sending.supplier_name || '').trim().toLowerCase())} regions={regions} profile={profile} onClose={() => setSending(null)} onSaved={() => { setSending(null); load(); }} />}
      {creatingPO && <POModal orders={orders} regions={regions} products={products} suppliers={suppliers} profile={profile} onClose={() => setCreatingPO(false)} onSaved={() => { setCreatingPO(false); load(); }} />}
      {arranging && <ShipmentModal order={arranging.id ? arranging : null} suppliers={suppliers} products={products} warehouses={warehouses} allShipments={shipments} onClose={() => setArranging(null)} onSaved={() => { setArranging(null); load(); }} />}
      {receiving && <ReceiveModal shipment={receiving} warehouses={warehouses} profile={profile} onClose={() => setReceiving(null)} onSaved={() => { setReceiving(null); load(); }} />}
      {editSupplier && <SupplierModal supplier={editSupplier} isOwner={profile.role === 'owner'} logins={logins.filter(l => l.supplier_id === editSupplier.id)} onClose={() => setEditSupplier(null)} onSaved={() => { setEditSupplier(null); load(); }} />}
    </div>
  );
}

const Empty = ({ children }) => <div className="glass-card rounded-2xl p-8 text-center text-dim text-sm italic">{children}</div>;

function ShipmentCard({ s, ccy = 'GBP', canWrite, onReceive }) {
  const units = s.lines.reduce((n, l) => n + l.qty, 0);
  const recd = s.lines.reduce((n, l) => n + (l.received_qty || 0), 0);
  return (
    <div className="glass-card rounded-2xl p-5">
      <div className="flex items-center gap-2 flex-wrap">
        <Truck size={15} className="text-ember" />
        <span className="text-sm font-semibold text-paper">{s.supplier_name || 'Shipment'}</span>
        <span className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded ${s.status === 'in_transit' ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>{s.status.replace('_', ' ')}</span>
        {s.po_number && <span className="text-xs text-dim">· {s.po_number}</span>}
        {s.eta && s.status === 'in_transit' && <span className="text-xs text-dim">· ETA {fmtDay(s.eta, { day: 'numeric', month: 'short' })}</span>}
        <span className="text-xs text-dim">· {recd}/{units} received → {s.warehouse?.name || '—'}</span>
        {canWrite && s.status === 'in_transit' && <button onClick={onReceive} className="ml-auto px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-700 border border-emerald-500/30 text-xs font-semibold hover:bg-emerald-500/25">Receive</button>}
      </div>
      <div className="mt-2 text-xs text-muted space-y-0.5">
        {s.lines.map(l => <div key={l.id}>{l.product_name} × {l.qty}{l.unit_cost != null ? ` @ ${fmtCost(l.unit_cost, ccy)} landed` : ''}</div>)}
      </div>
    </div>
  );
}

// ── New PO (ports the tax-split landed cost calc) ────────────────────────────
function POModal({ orders, regions, products, suppliers, profile, onClose, onSaved }) {
  const [supplierName, setSupplierName] = useState('');
  // Which of our companies is buying. A US order is struck in USD; a UK order
  // in the supplier's currency (some UK suppliers bill in USD).
  const [region, setRegion] = useState('UK');
  // Delivery address: the last one this company used, else its own address.
  const lastDeliverTo = (code) => (orders || []).find(o => o.region === code && o.deliver_to)?.deliver_to
    || (regions || []).find(r => r.code === code)?.business_address || '';
  const [deliverTo, setDeliverTo] = useState(() => lastDeliverTo('UK'));
  const pickRegion = (code) => { setRegion(code); setDeliverTo(lastDeliverTo(code)); };
  const [expectedBy, setExpectedBy] = useState('');
  const [taxAmount, setTaxAmount] = useState('');
  const [taxRef, setTaxRef] = useState('');
  const [rows, setRows] = useState([{ product_id: '', product_name: '', category: '', qty: 1, unit_cost: '', tax_rate: '' }]);
  const [saving, setSaving] = useState(false);
  // Currency is decided up front from the supplier (the PO row stores none) and
  // threads into every label, placeholder and total below.
  const ccy = region === 'US' ? 'USD' : supplierCurrency(suppliers, supplierName);
  const sym = currencySymbol(ccy);
  const taxLabel = taxLabelFor(ccy);
  const set = (i, k, v) => setRows(p => p.map((r, x) => x === i ? { ...r, [k]: v } : r));
  // A product's cost_tax_rate is its UK purchase VAT rate, so it only seeds a GBP
  // line; a USD line starts at the US default (0) for the buyer to set.
  const pick = (i, id) => { const p = products.find(x => x.id === id); setRows(prev => prev.map((r, x) => x === i ? { ...r, product_id: id, product_name: p?.name || '', category: p?.inv_category || '', unit_cost: r.unit_cost || (costFor(p, ccy) ?? '') || '', tax_rate: (r.tax_rate !== '' && r.tax_rate != null) ? r.tax_rate : (ccy === CATALOGUE_CCY ? (p?.cost_tax_rate ?? 20) : defaultTaxRateFor(ccy)) } : r)); };
  // Products can be picked before the supplier is typed. If the currency then
  // leaves GBP, drop any catalogue prefill still in place so a GBP list price
  // (or its VAT rate) never sits under a $ label. Typed values are kept.
  useEffect(() => {
    // The product now carries a cost in each currency, so a prefill swaps to
    // the new currency's cost (or clears, if there is none) instead of only
    // ever being dropped. The tax rate is UK purchase VAT and stays GBP-only.
    const other = ccy === 'USD' ? 'GBP' : 'USD';
    setRows(prev => prev.map(r => {
      const p = products.find(x => x.id === r.product_id);
      if (!p) return r;
      const prevCost = costFor(p, other);
      const costIsPrefill = prevCost != null && String(r.unit_cost) === String(prevCost);
      const rateIsPrefill = ccy !== CATALOGUE_CCY && String(r.tax_rate) === String(p.cost_tax_rate ?? 20);
      return { ...r, unit_cost: costIsPrefill ? (costFor(p, ccy) ?? '') : r.unit_cost, tax_rate: rateIsPrefill ? defaultTaxRateFor(ccy) : r.tax_rate };
    }));
  }, [ccy, products]);

  const subtotal = rows.reduce((s, r) => s + (Number(r.unit_cost) || 0) * (Number(r.qty) || 0), 0);
  // Tax is auto-computed per line from each product's purchase tax rate; a typed
  // "Tax amount" overrides (e.g. to match a supplier invoice to the penny).
  const lineTax = rows.reduce((s, r) => s + (Number(r.unit_cost) || 0) * (Number(r.qty) || 0) * (Number(r.tax_rate) || 0) / 100, 0);
  const resolvedTax = taxAmount !== '' ? Number(taxAmount) : lineTax;

  const save = async () => {
    setSaving(true);
    try {
      const lines = rows.filter(r => r.product_name && Number(r.qty) > 0);
      if (!supplierName.trim()) throw new Error('Supplier is required.');
      if (!lines.length) throw new Error('Add at least one line.');
      const poNumber = `PO-${new Date().getFullYear()}-${String(Date.now()).slice(-5)}`;
      // Per-line tax from each product's rate → landed unit cost. If a total tax
      // was typed to match a supplier invoice, split it proportionally instead.
      const manualOverride = taxAmount !== '';
      const withTax = lines.map(r => {
        const lineValue = (Number(r.unit_cost) || 0) * Number(r.qty);
        const taxShare = manualOverride
          ? (subtotal > 0 ? (lineValue / subtotal) * resolvedTax : 0)
          : lineValue * (Number(r.tax_rate) || 0) / 100;
        const taxPerUnit = Number(r.qty) > 0 ? taxShare / Number(r.qty) : 0;
        return { ...r, taxShare, taxPerUnit, landed: (Number(r.unit_cost) || 0) + taxPerUnit };
      });
      const blendedRate = subtotal > 0 ? +((resolvedTax / subtotal) * 100).toFixed(2) : null;
      const { data: order, error } = await supabase.from('inv_orders').insert({
        po_number: poNumber, supplier_name: supplierName.trim(),
        region, currency: ccy, deliver_to: deliverTo.trim() || null,
        supplier_id: suppliers.find(s => s.name === supplierName.trim())?.id || null,
        expected_by: expectedBy || null, status: 'pending',
        subtotal: +subtotal.toFixed(2), tax_rate: blendedRate,
        tax_amount: +resolvedTax.toFixed(2), tax_ref: taxRef || null,
        total_with_tax: +(subtotal + resolvedTax).toFixed(2), created_by: profile.id,
      }).select().single();
      if (error) throw error;
      await supabase.from('inv_order_lines').insert(withTax.map((r, i) => ({
        order_id: order.id, product_id: r.product_id || null, product_name: r.product_name, category: r.category || null,
        qty: Number(r.qty), unit_cost: r.unit_cost === '' ? null : Number(r.unit_cost),
        tax_share: +r.taxShare.toFixed(4), tax_per_unit: +r.taxPerUnit.toFixed(4),
        landed_unit_cost: +r.landed.toFixed(4), sort: i,
      })));
      onSaved();
    } catch (e) { alert(e.message); }
    setSaving(false);
  };

  return (
    <Modal title="New purchase order" onClose={onClose} wide>
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          <div><label className={label}>Buying company</label>
            <SearchSelect className={input} value={region} onChange={e => pickRegion(e.target.value)}>
              {['UK', 'US'].map(c => <option key={c} value={c}>{c} · {(regions || []).find(r => r.code === c)?.business_name || (c === 'US' ? 'ServOS App Inc' : 'ServOS UK')}</option>)}
            </SearchSelect></div>
          <div className="col-span-2"><label className={label}>Deliver to</label>
            <textarea className={input + ' resize-none'} rows={2} value={deliverTo} onChange={e => setDeliverTo(e.target.value)} placeholder="Delivery address the supplier ships to" /></div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div><label className={label}>Supplier</label>
            <input className={input} list="po-suppliers" value={supplierName} onChange={e => setSupplierName(e.target.value)} />
            <datalist id="po-suppliers">{suppliers.map(s => <option key={s.id} value={s.name} />)}</datalist></div>
          <div><label className={label}>Expected by</label><input type="date" className={input} value={expectedBy} onChange={e => setExpectedBy(e.target.value)} /></div>
          <div><label className={label}>Tax ref</label><input className={input} value={taxRef} onChange={e => setTaxRef(e.target.value)} placeholder={`${taxLabel} invoice #`} /></div>
        </div>
        {ccy !== CATALOGUE_CCY && <div className="text-[11px] text-dim">This supplier buys in {ccy}: enter costs in {sym}. A product's {sym} cost is prefilled where it has one.</div>}
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_64px_84px_64px_32px] gap-2 items-end">
            <div><label className={label}>Product</label>
              <SearchSelect className={input} value={r.product_id} onChange={e => pick(i, e.target.value)}>
                <option value="">Select…</option>{products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </SearchSelect></div>
            <div><label className={label}>Qty</label><input type="number" min="1" className={input} value={r.qty} onChange={e => set(i, 'qty', e.target.value)} /></div>
            <div><label className={label}>Unit {sym}</label><input className={input} value={r.unit_cost} onChange={e => set(i, 'unit_cost', e.target.value)} /></div>
            <div><label className={label}>{taxLabel} %</label><input className={input} value={r.tax_rate ?? ''} onChange={e => set(i, 'tax_rate', e.target.value)} placeholder={String(defaultTaxRateFor(ccy))} /></div>
            <button onClick={() => setRows(p => p.filter((_, x) => x !== i))} className="text-dim hover:text-red-600 pb-2"><Trash2 size={15} /></button>
          </div>
        ))}
        <button onClick={() => setRows(p => [...p, { product_id: '', product_name: '', category: '', qty: 1, unit_cost: '', tax_rate: '' }])}
          className="text-xs text-ember hover:text-ember-deep font-medium">+ Add line</button>
        <div><label className={label}>Override total {taxLabel} {sym} (optional)</label>
          <input className={input + ' max-w-xs'} value={taxAmount} onChange={e => setTaxAmount(e.target.value)} placeholder={`auto-calculated from each line's ${taxLabel}`} /></div>
        <div className="text-sm text-muted">Subtotal <b className="text-paper">{fmtCost(subtotal, ccy)}</b> · {taxLabel} <b className="text-paper">{fmtCost(resolvedTax, ccy)}</b> · Total <b className="text-paper">{fmtCost(subtotal + resolvedTax, ccy)}</b>
          <div className="text-[11px] text-dim mt-0.5">{taxLabel} is calculated per line from each line's rate{ccy === CATALOGUE_CCY ? " (seeded from the product's purchase VAT rate)" : ''}. Override above to match a supplier invoice. Landed unit cost locks onto received serials.</div></div>
        <div className="flex gap-2"><button onClick={save} disabled={saving} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50">Create PO</button>
          <button onClick={onClose} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button></div>
      </div>
    </Modal>
  );
}

// ── Arrange shipment (from a PO or standalone) ───────────────────────────────
function ShipmentModal({ order, suppliers, products, warehouses, allShipments, onClose, onSaved }) {
  const [supplierName, setSupplierName] = useState(order?.supplier_name || '');
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id || '');
  const [eta, setEta] = useState('');
  const [freight, setFreight] = useState('');
  const shippedMap = order ? shippedByProduct(order, allShipments || []) : {};
  const [rows, setRows] = useState(order
    ? order.lines.map(l => ({ product_id: l.product_id, product_name: l.product_name, category: l.category, max: l.qty - Math.min(shippedMap[l.product_name] || 0, l.qty), qty: l.qty - Math.min(shippedMap[l.product_name] || 0, l.qty), unit_cost: l.landed_unit_cost ?? l.unit_cost ?? '' })).filter(r => r.max > 0)
    : [{ product_id: '', product_name: '', category: '', qty: 1, unit_cost: '' }]);
  const [saving, setSaving] = useState(false);
  // A PO shipment is in the PO's currency; a standalone one follows the supplier typed.
  const sym = currencySymbol(supplierCurrency(suppliers, order || supplierName));
  const set = (i, k, v) => setRows(p => p.map((r, x) => x === i ? { ...r, [k]: v } : r));
  const pick = (i, id) => { const p = products.find(x => x.id === id); setRows(prev => prev.map((r, x) => x === i ? { ...r, product_id: id, product_name: p?.name || '', category: p?.inv_category || '' } : r)); };

  const save = async () => {
    setSaving(true);
    try {
      const lines = rows.filter(r => r.product_name && Number(r.qty) > 0);
      if (!lines.length) throw new Error('Add at least one line.');
      const totalUnits = lines.reduce((s, r) => s + Number(r.qty), 0);
      const freightPerUnit = totalUnits > 0 && freight !== '' ? Number(freight) / totalUnits : 0;
      const { data: sh, error } = await supabase.from('inv_shipments').insert({
        order_id: order?.id || null, po_number: order?.po_number || null,
        supplier_name: supplierName || null, warehouse_id: warehouseId || null,
        eta: eta || null, freight_cost: freight === '' ? 0 : Number(freight), status: 'in_transit',
      }).select().single();
      if (error) throw error;
      await supabase.from('inv_shipment_lines').insert(lines.map(r => ({
        shipment_id: sh.id, product_id: r.product_id || null, product_name: r.product_name, category: r.category || null,
        qty: Number(r.qty), unit_cost: r.unit_cost === '' ? null : +(Number(r.unit_cost) + freightPerUnit).toFixed(4),
      })));
      // Split shipment: if this doesn't cover everything outstanding, the PO is partial
      if (order) {
        const orderedTotal = order.lines.reduce((s, l) => s + l.qty, 0);
        const alreadyShipped = Object.values(shippedMap).reduce((a, b) => a + b, 0);
        const nowShipping = lines.reduce((s, r) => s + Number(r.qty), 0);
        if (alreadyShipped + nowShipping < orderedTotal) {
          await supabase.from('inv_orders').update({ status: 'partial' }).eq('id', order.id);
        }
      }
      onSaved();
    } catch (e) { alert(e.message); }
    setSaving(false);
  };

  return (
    <Modal title={order ? `Arrange shipment — ${order.po_number}` : 'Arrange shipment'} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div><label className={label}>Supplier</label>
            <input className={input} list="ship-suppliers" value={supplierName} onChange={e => setSupplierName(e.target.value)} />
            <datalist id="ship-suppliers">{suppliers.map(s => <option key={s.id} value={s.name} />)}</datalist></div>
          <div><label className={label}>To warehouse</label>
            <SearchSelect className={input} value={warehouseId} onChange={e => setWarehouseId(e.target.value)}>
              {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
            </SearchSelect></div>
          <div><label className={label}>ETA</label><input type="date" className={input} value={eta} onChange={e => setEta(e.target.value)} /></div>
          <div><label className={label}>Freight {sym} (split/unit)</label><input className={input} value={freight} onChange={e => setFreight(e.target.value)} placeholder="0" /></div>
        </div>
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_90px_110px_32px] gap-2 items-end">
            <div><label className={label}>Product</label>
              {order ? <input className={input} value={r.product_name} disabled />
                : <SearchSelect className={input} value={r.product_id} onChange={e => pick(i, e.target.value)}>
                  <option value="">Select…</option>{products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </SearchSelect>}</div>
            <div><label className={label}>Qty{order && r.max != null ? ` (max ${r.max})` : ''}</label><input type="number" min="1" max={order ? r.max : undefined} className={input} value={r.qty} onChange={e => set(i, 'qty', e.target.value)} /></div>
            <div><label className={label}>Unit {sym}</label><input className={input} value={r.unit_cost} onChange={e => set(i, 'unit_cost', e.target.value)} /></div>
            {!order && <button onClick={() => setRows(p => p.filter((_, x) => x !== i))} className="text-dim hover:text-red-600 pb-2"><Trash2 size={15} /></button>}
          </div>
        ))}
        {!order && <button onClick={() => setRows(p => [...p, { product_id: '', product_name: '', category: '', qty: 1, unit_cost: '' }])}
          className="text-xs text-ember hover:text-ember-deep font-medium">+ Add line</button>}
        <div className="flex gap-2"><button onClick={save} disabled={saving} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50">Create shipment</button>
          <button onClick={onClose} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button></div>
      </div>
    </Modal>
  );
}

// ── Receive shipment (full or partial, serial capture) ───────────────────────
function ReceiveModal({ shipment, warehouses, profile, onClose, onSaved }) {
  const [warehouseId, setWarehouseId] = useState(shipment.warehouse_id || warehouses[0]?.id || '');
  const [entries, setEntries] = useState(shipment.lines.map(l => ({ line_id: l.id, serialText: '', qty: '' })));
  const [saving, setSaving] = useState(false);
  const set = (i, k, v) => setEntries(p => p.map((e, x) => x === i ? { ...e, [k]: v } : e));

  const save = async () => {
    setSaving(true);
    try {
      const receipts = entries.map(e => ({ line_id: e.line_id, serials: parseSerials(e.serialText), qty: e.qty === '' ? 0 : Number(e.qty) }))
        .filter(e => e.serials.length || e.qty > 0);
      if (!receipts.length) throw new Error('Enter serials (or quantities) to receive.');
      await receiveShipment({ shipmentId: shipment.id, receipts, warehouse: warehouseId, byName: profile.display_name || profile.email, actorId: profile.id });
      onSaved();
    } catch (e) { alert(e.message); }
    setSaving(false);
  };

  return (
    <Modal title={`Receive — ${shipment.supplier_name || 'shipment'}${shipment.po_number ? ` (${shipment.po_number})` : ''}`} onClose={onClose} wide>
      <div className="space-y-4">
        <div><label className={label}>Into warehouse</label>
          <SearchSelect className={input + ' !w-60'} value={warehouseId} onChange={e => setWarehouseId(e.target.value)}>
            {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </SearchSelect></div>
        {shipment.lines.map((l, i) => {
          const remaining = l.qty - (l.received_qty || 0);
          if (remaining <= 0) return <div key={l.id} className="text-xs text-emerald-600">✓ {l.product_name} fully received</div>;
          return (
            <div key={l.id} className="glass-inner rounded-xl p-3 space-y-2">
              <div className="text-sm text-paper font-medium">{l.product_name} <span className="text-dim font-normal">— {remaining} outstanding</span></div>
              <textarea className={input + ' font-mono resize-none'} rows={2} value={entries[i].serialText}
                onChange={e => set(i, 'serialText', e.target.value)} placeholder="Scan/paste serials for this line… (leave blank for non-serialised)" />
              <div className="flex items-center gap-2 text-xs text-muted">
                or receive <input type="number" min="0" max={remaining} className="w-20 px-2 py-1 bg-card border border-bdr rounded-lg text-sm text-paper" value={entries[i].qty} onChange={e => set(i, 'qty', e.target.value)} /> units without serials
              </div>
            </div>
          );
        })}
        <div className="text-[11px] text-dim">Receive everything or just part — the shipment stays in transit until all units arrive. Landed unit costs lock onto each serial.</div>
        <div className="flex gap-2"><button onClick={save} disabled={saving} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50">Receive</button>
          <button onClick={onClose} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button></div>
      </div>
    </Modal>
  );
}

function SupplierModal({ supplier, isOwner, logins = [], onClose, onSaved }) {
  // default_currency is the ONLY stored currency for a UK PO from this supplier
  // (a US PO is always USD), and this form is the only place it is set.
  const [f, setF] = useState({
    name: supplier.name || '', contact_name: supplier.contact_name || '', email: supplier.email || '', phone: supplier.phone || '', notes: supplier.notes || '', default_currency: supplier.default_currency || 'GBP',
    order_method: supplier.order_method || 'email', order_url: supplier.order_url || '', order_url_us: supplier.order_url_us || '',
    email_us: supplier.email_us || '', contact_name_us: supplier.contact_name_us || '',
    credit_uk: !!supplier.credit_uk, credit_us: !!supplier.credit_us,
    account_no_uk: supplier.account_no_uk || '', account_no_us: supplier.account_no_us || '',
    terms_days_uk: supplier.terms_days_uk ?? '', terms_days_us: supplier.terms_days_us ?? '',
  });
  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  // Website logins per country: owners only (separate table, owner-only RLS).
  const loginOf = (code) => logins.find(l => l.region === code) || {};
  const [lg, setLg] = useState({
    UK: { username: loginOf('UK').username || '', password: loginOf('UK').password || '' },
    US: { username: loginOf('US').username || '', password: loginOf('US').password || '' },
  });
  const setLogin = (code, k, v) => setLg(p => ({ ...p, [code]: { ...p[code], [k]: v } }));
  const save = async () => {
    if (!f.name.trim()) { alert('Name required'); return; }
    const row = { ...f, terms_days_uk: f.terms_days_uk === '' ? null : Number(f.terms_days_uk), terms_days_us: f.terms_days_us === '' ? null : Number(f.terms_days_us) };
    const { data: savedRow, error } = supplier.id
      ? await supabase.from('inv_suppliers').update(row).eq('id', supplier.id).select().single()
      : await supabase.from('inv_suppliers').insert(row).select().single();
    if (error) { alert(error.message.includes('column') ? 'Run SQL 148 first, then save again.' : error.message); return; }
    if (isOwner && savedRow?.id) {
      for (const code of ['UK', 'US']) {
        const { username, password } = lg[code];
        const had = loginOf(code).id;
        if (!had && !username.trim() && !password) continue;
        const { error: le } = await supabase.from('inv_supplier_logins').upsert(
          { supplier_id: savedRow.id, region: code, username: username.trim() || null, password: password || null, updated_at: new Date().toISOString() },
          { onConflict: 'supplier_id,region' });
        if (le) { alert(le.message.includes('inv_supplier_logins') ? 'Supplier saved. Run SQL 149 to save logins.' : le.message); return; }
      }
    }
    onSaved();
  };
  const Company = ({ code }) => {
    const us = code === 'US';
    const k = (uk, usKey) => (us ? usKey : uk);
    const credit = f[k('credit_uk', 'credit_us')];
    return (
      <div className="rounded-xl border border-bdr p-3 space-y-2">
        <div className="text-xs font-bold text-paper">{us ? 'US company orders' : 'UK company orders'}</div>
        <div className="grid grid-cols-2 gap-2">
          <div><label className={label}>Contact</label><input className={input} value={f[k('contact_name', 'contact_name_us')]} onChange={e => set(k('contact_name', 'contact_name_us'), e.target.value)} placeholder="Ruby" /></div>
          <div><label className={label}>Order email</label><input className={input} value={f[k('email', 'email_us')]} onChange={e => set(k('email', 'email_us'), e.target.value)} placeholder="orders@supplier.com" /></div>
        </div>
        {f.order_method === 'online' && <div><label className={label}>Order website</label><input className={input} value={f[k('order_url', 'order_url_us')]} onChange={e => set(k('order_url', 'order_url_us'), e.target.value)} placeholder="https://" /></div>}
        <div className="flex gap-1 bg-card rounded-xl p-0.5 w-fit">
          {[[true, 'Credit account'], [false, 'Pay up front']].map(([v, l]) => (
            <button key={l} type="button" onClick={() => set(k('credit_uk', 'credit_us'), v)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${credit === v ? 'bg-ember text-white' : 'text-muted'}`}>{l}</button>
          ))}
        </div>
        {credit ? (
          <div className="grid grid-cols-2 gap-2">
            <div><label className={label}>Our account number</label><input className={input} value={f[k('account_no_uk', 'account_no_us')]} onChange={e => set(k('account_no_uk', 'account_no_us'), e.target.value)} /></div>
            <div><label className={label}>Terms (days)</label><input type="number" min="0" className={input} value={f[k('terms_days_uk', 'terms_days_us')]} onChange={e => set(k('terms_days_uk', 'terms_days_us'), e.target.value)} placeholder="30" /></div>
          </div>
        ) : <div className="text-[11px] text-dim">The order asks them for a pro forma invoice, paid before dispatch.</div>}
        {isOwner && (
          <div className="grid grid-cols-2 gap-2">
            <div><label className={label}>Website login</label><input className={input} autoComplete="off" value={lg[code].username} onChange={e => setLogin(code, 'username', e.target.value)} placeholder="Username or email" /></div>
            <div><label className={label}>Password</label><input type="password" autoComplete="new-password" className={input} value={lg[code].password} onChange={e => setLogin(code, 'password', e.target.value)} /></div>
          </div>
        )}
      </div>
    );
  };
  return (
    <Modal title={supplier.id ? 'Edit supplier' : 'Add supplier'} onClose={onClose} wide>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div><label className={label}>Name</label><input className={input} value={f.name} onChange={e => set('name', e.target.value)} autoFocus /></div>
          <div><label className={label}>Phone</label><input className={input} value={f.phone} onChange={e => set('phone', e.target.value)} /></div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className={label}>How we order</label>
            <SearchSelect className={input} value={f.order_method} onChange={e => set('order_method', e.target.value)}>
              <option value="email">Email the order to them</option>
              <option value="online">On their website</option>
            </SearchSelect></div>
          <div><label className={label}>UK orders buy in</label>
            <SearchSelect className={input} value={f.default_currency} onChange={e => set('default_currency', e.target.value)}>
              {CURRENCIES.map(c => <option key={c} value={c}>{c} ({currencySymbol(c)})</option>)}
            </SearchSelect></div>
        </div>
        {Company({ code: 'UK' })}
        {Company({ code: 'US' })}
        <div className="text-[11px] text-dim">US orders are always in USD.</div>
        <div><label className={label}>Notes</label><textarea className={input + ' resize-none'} rows={2} value={f.notes} onChange={e => set('notes', e.target.value)} /></div>
        <div className="flex gap-2"><button onClick={save} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold">Save</button>
          <button onClick={onClose} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button></div>
      </div>
    </Modal>
  );
}

// A PO still to be placed: where to order, the login for that country, the
// codes and quantities, then Mark ordered (or Send by email when they take email).
function ToOrderCard({ o, supplier, products, login, isOwner, canWrite, ccy, onSend, onOrdered }) {
  const region = o.region === 'US' ? 'US' : 'UK';
  const sup = supplierFor(supplier || {}, region);
  const [show, setShow] = useState(false);
  const copy = (t) => navigator.clipboard?.writeText(t || '');
  return (
    <div className="glass-card rounded-2xl p-5">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-semibold text-paper">{o.supplier_name}</span>
        <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-card border border-bdr text-muted">{region}</span>
        <span className="font-mono text-xs text-dim">{o.po_number}</span>
        {o.notes && <span className="text-xs text-dim">· {o.notes}</span>}
        <span className="ml-auto text-sm font-semibold text-paper tabular-nums">{fmtCost(o.total_with_tax, ccy)}</span>
      </div>
      <div className="mt-2 flex items-center gap-2 flex-wrap text-xs">
        {sup.url && <a href={sup.url} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-xl border border-bdr hover:bg-card font-semibold flex items-center gap-1"><ExternalLink size={12} /> Open {o.supplier_name} {region}</a>}
        {isOwner && login && (login.username || login.password) && (
          <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-card border border-bdr">
            <KeyRound size={12} className="text-ember" />
            <span className="text-paper">{login.username}</span>
            {login.username && <button onClick={() => copy(login.username)} title="Copy username" className="text-dim hover:text-paper"><Copy size={11} /></button>}
            {login.password && <>
              <span className="font-mono text-paper">{show ? login.password : '••••••••'}</span>
              <button onClick={() => setShow(v => !v)} title={show ? 'Hide' : 'Show'} className="text-dim hover:text-paper">{show ? <EyeOff size={11} /> : <Eye size={11} />}</button>
              <button onClick={() => copy(login.password)} title="Copy password" className="text-dim hover:text-paper"><Copy size={11} /></button>
            </>}
          </span>
        )}
        {isOwner && !login && <span className="text-dim">No {region} login saved on this supplier</span>}
        {!sup.onAccount && <span className="text-amber-700">Pay up front</span>}
        {sup.onAccount && sup.accountNo && <span className="text-dim">Account {sup.accountNo}</span>}
      </div>
      <div className="mt-2 text-xs space-y-1">
        {(o.lines || []).map(l => {
          const p = products.find(x => x.id === l.product_id);
          const { code, link } = codeFor(p, region);
          return (
            <div key={l.id} className="flex items-center gap-2">
              <span className="text-paper font-semibold">{l.qty} ×</span>
              <span className="text-paper">{l.product_name}</span>
              {code && <><span className="font-mono text-dim">{code}</span><button onClick={() => copy(code)} title="Copy code" className="text-dim hover:text-paper"><Copy size={11} /></button></>}
              {link && <a href={link} target="_blank" rel="noreferrer" className="text-ember hover:text-ember-deep flex items-center gap-0.5">product page <ExternalLink size={10} /></a>}
              {!code && !link && <span className="text-dim">no {region} code</span>}
            </div>
          );
        })}
      </div>
      {o.deliver_to && <div className="mt-2 text-xs text-muted whitespace-pre-line"><b className="text-paper">Deliver to:</b> {o.deliver_to}</div>}
      {canWrite && (
        <div className="flex gap-2 mt-3">
          {sup.email && <button onClick={onSend} className="px-3 py-1.5 rounded-xl bg-ember text-white text-xs font-semibold flex items-center gap-1"><Send size={12} /> Send by email</button>}
          <button onClick={onOrdered} className="px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-700 border border-emerald-500/30 text-xs font-semibold hover:bg-emerald-500/25">Mark ordered</button>
        </div>
      )}
    </div>
  );
}

// What happened when the PO went to the supplier, and where the money stands.
function SentLine({ o, ccy }) {
  if (!o.sent_at) return null;
  const st = payState(o);
  const when = new Date(o.sent_at).toLocaleString(ccy === 'USD' ? 'en-US' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const badge = { on_account: ['On account', 'bg-slate-100 text-slate-600'], awaiting_pro_forma: ['Awaiting pro forma', 'bg-amber-100 text-amber-700'], paid: ['Paid up front', 'bg-emerald-100 text-emerald-700'] }[st];
  return (
    <div className="mt-1.5 text-xs text-muted flex items-center gap-2 flex-wrap">
      <Send size={11} className="text-emerald-600" />
      <span>{o.sent_to === 'website' ? 'Ordered on their website' : `Sent to ${o.sent_to}`} · {when}{o.sent_by ? ` by ${o.sent_by}` : ''}</span>
      {badge && <span className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded ${badge[1]}`}>{badge[0]}</span>}
    </div>
  );
}

// Send the PO to the supplier: email (with the PO as a PDF) or their website.
function SendModal({ order, supplier, regions, profile, onClose, onSaved }) {
  const region = order.region === 'US' ? 'US' : 'UK';
  const sup = supplierFor(supplier || {}, region);
  const buyer = (regions || []).find(r => r.code === region);
  const [to, setTo] = useState(sup.email);
  const [cc, setCc] = useState(profile.email || '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const ccy = supplierCurrency(supplier ? [supplier] : [], order);
  const send = async () => {
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('po-send', { body: { order_id: order.id, to, cc, note } });
      if (error || data?.error) {
        let msg = data?.error;
        try { msg = msg || (await error.context.json()).error; } catch { /* keep */ }
        throw new Error(msg || error?.message || 'Send failed');
      }
      onSaved();
    } catch (e) { alert(e.message); }
    setBusy(false);
  };
  const markOrdered = async () => {
    setBusy(true);
    await supabase.from('inv_orders').update({ sent_at: new Date().toISOString(), sent_to: 'website', sent_by: profile.display_name || profile.email, on_account: sup.onAccount }).eq('id', order.id);
    setBusy(false); onSaved();
  };
  if (!supplier) return (
    <Modal title={`Send ${order.po_number}`} onClose={onClose}>
      <div className="text-sm text-muted">{order.supplier_name} is not in your supplier list. Add it on the Suppliers tab with its order email, then send.</div>
    </Modal>
  );
  if (sup.method === 'online') return (
    <Modal title={`Order ${order.po_number} on ${supplier.name}'s website`} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <div className="text-muted">{supplier.name} takes orders on their website. Place it there, then mark it ordered here.</div>
        {sup.url ? <a href={sup.url} target="_blank" rel="noreferrer" className="btn-glass px-4 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5"><ExternalLink size={14} /> Open {supplier.name}</a>
          : <div className="text-dim text-xs">No website saved for the {region} company. Add it on the supplier.</div>}
        <div className="flex gap-2"><button onClick={markOrdered} disabled={busy} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50">Mark as ordered</button>
          <button onClick={onClose} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button></div>
      </div>
    </Modal>
  );
  return (
    <Modal title={`Send ${order.po_number} to ${supplier.name}`} onClose={onClose} wide>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div><label className={label}>To</label><input className={input} value={to} onChange={e => setTo(e.target.value)} placeholder="Order email" /></div>
          <div><label className={label}>Cc</label><input className={input} value={cc} onChange={e => setCc(e.target.value)} /></div>
        </div>
        <div><label className={label}>Note (optional)</label><textarea className={input + ' resize-none'} rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Anything extra for this order" /></div>
        <div className="rounded-xl border border-bdr p-3 text-xs text-muted space-y-1.5 bg-card">
          <div className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim">What they get, with the PO as a PDF</div>
          <div>{greeting(sup, supplier.name)}</div>
          <div>Please find our purchase order <b>{order.po_number}</b> below and attached.</div>
          {note && <div className="whitespace-pre-wrap">{note}</div>}
          {(order.lines || []).map(l => <div key={l.id} className="pl-2">{l.product_name} × {l.qty}{l.unit_cost != null ? ` @ ${fmtCost(l.unit_cost, ccy)}` : ''}</div>)}
          <div>Total: <b>{fmtCost(order.total_with_tax, ccy)}</b></div>
          <div><b>Deliver to:</b> {order.deliver_to || buyer?.business_address || <span className="text-red-600">no delivery address on this order</span>}</div>
          <div className={sup.onAccount ? '' : 'text-amber-700'}>{paymentLine(sup, buyer?.business_email || 'support@serv-os.app')}</div>
          <div>From {buyer?.business_name || (region === 'US' ? 'ServOS App Inc' : 'ServOS UK')}, sent from support@serv-os.app. Replies land in Support.</div>
        </div>
        <div className="flex gap-2"><button onClick={send} disabled={busy || !to.trim()} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50 flex items-center gap-1.5"><Send size={14} /> {busy ? 'Sending…' : 'Send order'}</button>
          <button onClick={onClose} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button></div>
      </div>
    </Modal>
  );
}

function Modal({ title, children, onClose, wide }) {
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className={`glass-card rounded-2xl w-full ${wide ? 'max-w-2xl' : 'max-w-md'} max-h-[90vh] overflow-y-auto`} onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-bdr flex items-center justify-between sticky top-0 glass-card z-10">
          <div className="text-base font-bold text-paper">{title}</div>
          <button onClick={onClose} className="text-muted hover:text-paper"><X size={18} /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}
