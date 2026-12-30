// Order hardware from a quote: one purchase order per supplier, for the UK or
// US company (the quote's currency). Email suppliers get their order at once;
// website suppliers land on Purchasing > To order with their login and codes.
import { useEffect, useMemo, useState } from 'react';
import { X, Send, Globe, AlertTriangle, Package } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { loadRegions } from '../../lib/region';
import { fmtMoney } from '../../lib/money';
import { groupForOrder, regionOfQuote, quoteAddress, poTotals } from '../../lib/orderHardware';
import { supplierFor, paymentLine } from '../../../supabase/functions/_shared/poText.ts';

const input = "w-full px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper placeholder-dim focus:outline-none focus:border-ember";
const label = "text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim mb-1 block";

export default function OrderHardwareModal({ quote, profile, onClose, onDone }) {
  const region = regionOfQuote(quote);
  const ccy = region === 'US' ? 'USD' : 'GBP';
  const [data, setData] = useState(null);
  const [regions, setRegions] = useState([]);
  const [qtys, setQtys] = useState({});          // `${supplierId}:${productId}` -> qty
  const [where, setWhere] = useState('ours');    // 'ours' | 'quote'
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState(null);

  useEffect(() => {
    (async () => {
      const [l, p, s, prev, loc, co, regs, lastPo] = await Promise.all([
        supabase.from('quote_line_items').select('product_id, name, qty, billing_type').eq('quote_id', quote.id),
        supabase.from('products').select('id, name, inv_category, track_inventory, supplier_id, supplier_id_us, sku, sku_us, cost_price, cost_price_usd, cost_tax_rate'),
        supabase.from('inv_suppliers').select('*'),
        supabase.from('inv_orders').select('po_number, supplier_name, status, sent_at').eq('quote_id', quote.id),
        quote.location_id ? supabase.from('locations').select('name, address, city, postcode').eq('id', quote.location_id).maybeSingle() : Promise.resolve({ data: null }),
        quote.company_id ? supabase.from('companies').select('name, address, city, postcode').eq('id', quote.company_id).maybeSingle() : Promise.resolve({ data: null }),
        loadRegions(),
        supabase.from('inv_orders').select('deliver_to').eq('region', region).not('deliver_to', 'is', null).order('created_at', { ascending: false }).limit(1),
      ]);
      const ours = lastPo.data?.[0]?.deliver_to || (regs || []).find(r => r.code === region)?.business_address || '';
      const theirs = quoteAddress(loc.data, co.data);
      setRegions(regs || []);
      setData({ lines: l.data || [], products: p.data || [], suppliers: s.data || [], previous: (prev.data || []).filter(o => o.status !== 'cancelled'), ours, theirs });
      setAddress(ours);
    })();
  }, [quote.id]);

  const plan = useMemo(() => data ? groupForOrder({ lines: data.lines, products: data.products, suppliers: data.suppliers, region }) : null, [data, region]);
  const buyer = regions.find(r => r.code === region);
  const qtyOf = (g, l) => qtys[`${g.supplier.id}:${l.product_id}`] ?? l.qty;

  const pickWhere = (w) => { setWhere(w); setAddress(w === 'quote' ? data.theirs : data.ours); };

  const orderAll = async () => {
    if (!address.trim()) { alert('Add a delivery address first.'); return; }
    setBusy(true);
    const out = [];
    for (const g of plan.groups) {
      const lines = g.lines.map(l => ({ ...l, qty: Number(qtyOf(g, l)) || 0 })).filter(l => l.qty > 0);
      if (!lines.length) continue;
      const sup = supplierFor(g.supplier, region);
      const t = poTotals(lines);
      const poNumber = `PO-${new Date().getFullYear()}-${String(Date.now()).slice(-5)}${out.length}`;
      const { data: order, error } = await supabase.from('inv_orders').insert({
        po_number: poNumber, supplier_id: g.supplier.id, supplier_name: g.supplier.name,
        region, currency: ccy, deliver_to: address.trim(), quote_id: quote.id, status: 'pending',
        subtotal: t.subtotal, tax_amount: t.tax, total_with_tax: t.total,
        tax_rate: t.subtotal > 0 ? +((t.tax / t.subtotal) * 100).toFixed(2) : null,
        notes: `From quote #${quote.quote_number}`, created_by: profile.id,
      }).select().single();
      if (error) { out.push({ supplier: g.supplier.name, ok: false, msg: error.message.includes('column') ? 'Run SQL 149 first' : error.message }); continue; }
      await supabase.from('inv_order_lines').insert(lines.map((l, i) => {
        const taxPerUnit = (Number(l.unit_cost) || 0) * (Number(l.tax_rate) || 0) / 100;
        return {
          order_id: order.id, product_id: l.product_id, product_name: l.product_name, category: l.category, qty: l.qty,
          unit_cost: l.unit_cost, tax_share: +(taxPerUnit * l.qty).toFixed(4), tax_per_unit: +taxPerUnit.toFixed(4),
          landed_unit_cost: l.unit_cost == null ? null : +((Number(l.unit_cost) || 0) + taxPerUnit).toFixed(4), sort: i,
        };
      }));
      if (sup.method === 'email' && sup.email) {
        const { data: r, error: e } = await supabase.functions.invoke('po-send', { body: { order_id: order.id, to: sup.email, cc: profile.email || '' } });
        let msg = r?.error;
        if (e && !msg) { try { msg = (await e.context.json()).error; } catch { msg = e.message; } }
        out.push(msg ? { supplier: g.supplier.name, po: poNumber, ok: false, msg: `PO made but not sent: ${msg}. It is on the To order list.` }
          : { supplier: g.supplier.name, po: poNumber, ok: true, msg: `Emailed to ${sup.email}` });
      } else {
        out.push({ supplier: g.supplier.name, po: poNumber, ok: true, msg: sup.method === 'online' ? 'On the To order list: order on their website' : 'On the To order list: no order email saved' });
      }
    }
    setResults(out);
    setBusy(false);
  };

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="glass-card rounded-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-bdr flex items-center justify-between sticky top-0 glass-card z-10">
          <div className="text-base font-bold text-paper flex items-center gap-2"><Package size={17} className="text-ember" /> Order hardware · Quote #{quote.quote_number} · {region} company</div>
          <button onClick={onClose} className="text-muted hover:text-paper"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-4">
          {!plan && <div className="text-sm text-dim">Loading…</div>}

          {results && (
            <div className="space-y-2">
              {results.map((r, i) => (
                <div key={i} className={`rounded-xl px-3 py-2 text-sm border ${r.ok ? 'border-emerald-200 bg-emerald-50/60 text-emerald-800' : 'border-red-200 bg-red-50/60 text-red-700'}`}>
                  <b>{r.supplier}</b>{r.po ? ` · ${r.po}` : ''}: {r.msg}
                </div>
              ))}
              <div className="flex gap-2 pt-1">
                <button onClick={() => onDone('to_order')} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold">Open To order list</button>
                <button onClick={() => onDone(null)} className="btn-ghost px-4 py-2 rounded-xl text-sm">Close</button>
              </div>
            </div>
          )}

          {plan && !results && (<>
            {data.previous.length > 0 && (
              <div className="rounded-xl px-3 py-2 text-xs border border-amber-300 bg-amber-50/60 text-amber-800 flex gap-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>Hardware already ordered for this quote: {data.previous.map(o => `${o.po_number} (${o.supplier_name})`).join(', ')}. Ordering again makes new orders.</span>
              </div>
            )}

            <div>
              <label className={label}>Deliver to</label>
              <div className="flex gap-1 bg-card rounded-xl p-0.5 w-fit mb-2">
                {[['ours', `Our address (${region})`], ['quote', 'Address on the quote']].map(([k, l]) => (
                  <button key={k} onClick={() => pickWhere(k)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${where === k ? 'bg-ember text-white' : 'text-muted'}`}>{l}</button>
                ))}
              </div>
              <textarea className={input + ' resize-none'} rows={3} value={address} onChange={e => setAddress(e.target.value)} placeholder={where === 'quote' ? 'The quote has no site or company address: type it here' : 'Delivery address'} />
            </div>

            {plan.groups.length === 0 && plan.missing.length === 0 && <div className="text-sm text-dim">No hardware on this quote. Only one off products that track stock are ordered.</div>}

            {plan.groups.map(g => {
              const sup = supplierFor(g.supplier, region);
              const emailed = sup.method === 'email' && sup.email;
              const t = poTotals(g.lines.map(l => ({ ...l, qty: Number(qtyOf(g, l)) || 0 })));
              return (
                <div key={g.supplier.id} className="rounded-2xl border border-bdr p-4">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-paper">{g.supplier.name}</span>
                    <span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded flex items-center gap-1 ${emailed ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                      {emailed ? <><Send size={10} /> Emails to {sup.email}</> : <><Globe size={10} /> {sup.method === 'online' ? 'To order list: their website' : 'To order list: no order email'}</>}
                    </span>
                    <span className="ml-auto text-sm font-semibold text-paper tabular-nums">{fmtMoney(t.total, ccy)}</span>
                  </div>
                  <div className="mt-2 space-y-1">
                    {g.lines.map(l => (
                      <div key={l.product_id} className="flex items-center gap-2 text-sm">
                        <input type="number" min="0" className="w-16 px-2 py-1 bg-card border border-bdr rounded-lg text-sm text-paper" value={qtyOf(g, l)}
                          onChange={e => setQtys(q => ({ ...q, [`${g.supplier.id}:${l.product_id}`]: e.target.value }))} />
                        <span className="text-paper">{l.product_name}</span>
                        <span className="text-xs text-dim font-mono">{l.code || (l.link ? 'link' : 'no code')}</span>
                        <span className="ml-auto text-xs text-muted tabular-nums">{l.unit_cost == null ? 'no cost price' : `${fmtMoney(l.unit_cost, ccy)} each`}</span>
                      </div>
                    ))}
                  </div>
                  <div className="text-[11px] text-dim mt-2">{paymentLine(sup, buyer?.business_email || 'support@serv-os.app')}</div>
                </div>
              );
            })}

            {plan.missing.length > 0 && (
              <div className="rounded-2xl border border-red-200 bg-red-50/50 p-4 text-sm text-red-700">
                <div className="font-semibold flex items-center gap-1.5"><AlertTriangle size={14} /> No {region} supplier set, not ordered</div>
                {plan.missing.map(m => <div key={m.name} className="text-xs mt-1">{m.name} × {m.qty}</div>)}
                <div className="text-[11px] mt-1.5">Set the {region} supplier on the product, then order again.</div>
              </div>
            )}

            {plan.groups.length > 0 && (
              <div className="flex gap-2">
                <button onClick={orderAll} disabled={busy} className="btn-glass px-5 py-2 rounded-xl text-sm font-semibold disabled:opacity-50 flex items-center gap-1.5">
                  <Send size={14} /> {busy ? 'Ordering…' : `Order all (${plan.groups.length} supplier${plan.groups.length === 1 ? '' : 's'})`}</button>
                <button onClick={onClose} className="btn-ghost px-4 py-2 rounded-xl text-sm">Cancel</button>
              </div>
            )}
          </>)}
        </div>
      </div>
    </div>
  );
}
