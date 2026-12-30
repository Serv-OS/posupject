import { supabase } from './supabase';
import { fmtMoney } from './money';

// Inventory operations — ports the AIO Inventory business rules onto Postgres.
// Current state lives on inv_serials; every change also writes an inv_movements
// ledger row (the audit trail the old app derived everything from).

export const INV_CATEGORIES = [
  'Cash Drawer', 'Payment Terminal', 'Customer-Facing Display', 'POS Terminal',
  'Kitchen Display System', 'Kitchen Printer', 'Receipt/Label Printer', 'Monitor Stand',
  'Monitor Mount', 'Ceiling Mount', 'Wi-Fi Access Point', 'Gateway/Router', 'Mobile Router',
  'LTE Failover', 'PoE Switch', 'Card Reader', 'Menu Board', 'Tablet', 'Tableside AI Device',
  'MPOS', 'Kiosk', 'Kiosk Stand', 'Kiosk Mount', 'Other',
];

export const CONDITIONS = [
  ['', 'Good'], ['needs-testing', 'Needs testing'], ['pass', 'Tested — pass'],
  ['fail', 'Tested — fail'], ['fail-tl', 'Fail — total loss'],
];

export const norm = (s) => String(s || '').trim().toUpperCase();
export const parseSerials = (text) => [...new Set(String(text || '')
  .split(/[\n,;\t ]+/).map(norm).filter(Boolean))];

// Placeholder serials for non-serialised goods (same trick as the old app)
export const nsSerial = () => `NS-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

// Throws if any serial already exists anywhere in the system (old app blocked
// duplicates in stock holding AND active shipments; with one serials table we
// simply block any live serial — written-off ones may be re-received).
export async function assertSerialsNew(serials) {
  const real = serials.filter(s => !s.startsWith('NS-'));
  if (!real.length) return;
  const { data } = await supabase.from('inv_serials').select('serial, status').in('serial', real);
  const live = (data || []).filter(r => r.status !== 'written_off');
  if (live.length) {
    throw new Error(`Already in the system: ${live.map(r => `${r.serial} (${r.status.replace('_', ' ')})`).join(', ')}`);
  }
}

async function ledger(row) {
  // The unit has already moved by the time this runs, so a failed audit line
  // is reported, not thrown: throwing would tell the user the move failed.
  const { error } = await supabase.from('inv_movements').insert(row);
  if (error) console.error('inv_movements: audit line not written', error.message, row);
}

// One ledger line per product, the shape every movement already uses. `keyOf`
// splits a product further when the units on one line would otherwise carry
// different facts (a move keeping each unit's own ref, from different places).
async function ledgerByProduct(rows, base, keyOf = (r) => r.product_name) {
  const groups = new Map();
  (rows || []).forEach(r => {
    const k = keyOf(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  });
  for (const rs of groups.values()) {
    const extra = typeof base === 'function' ? base(rs) : base;
    await ledger({ product_name: rs[0].product_name, serials: rs.map(r => r.serial), qty: rs.length, ...extra });
  }
}

// ── Where a unit is ─────────────────────────────────────────────────────────
// Read off a row that embeds company:companies(name) and location:locations(name).
// The company and the site are two facts; showing one in place of the other
// hid every unit that had a company but no site.
export const companyLabel = (r) => r?.company?.name || r?.customer_name || '';
export const siteLabel = (r) => r?.location?.name || '';
export const whereLabel = (r) => [companyLabel(r), siteLabel(r)].filter(Boolean).join(' · ') || '—';
// Site first, for short labels that get cut off (two sites of one company
// would otherwise both read as the company name).
export const siteFirstLabel = (r) => siteLabel(r) ? [siteLabel(r), companyLabel(r)].filter(Boolean).join(' · ') : (companyLabel(r) || '—');

// A movement line: where it sent the kit (company and site), else the
// supplier or warehouse it names. Needs the same two embeds as a unit row.
export const movementWhere = (m) => [m?.company?.name || m?.customer_name, m?.location?.name].filter(Boolean).join(' · ')
  || m?.supplier_name || m?.warehouse_name || '';
export const moveTypeLabel = (t) => (t === 'transfer' ? 'moved' : String(t || '').replace('_', ' '));
export const MOVEMENT_SELECT = '*, company:companies(name), location:locations(name)';

// Kit that is out with a customer, as opposed to kit in our hands.
export const MOVABLE = ['deployed', 'staged'];

export const sitesOf = (locations, companyId) => (locations || []).filter(l => l.company_id === companyId);

/** A company with sites, but no site picked: the kit will only show on the company. */
export const missingSite = (locations, companyId, locationId) =>
  !!companyId && !locationId && sitesOf(locations, companyId).length > 0;

/**
 * Who a unit goes to. A site belongs to one company, so picking a site decides
 * the company: the two can never disagree, and kit booked to a site always
 * shows on that company too. Free text is only for a customer not in the CRM.
 * `site` is the locations row for locationId ({ id, company_id }) or null.
 */
export function targetFor(site, { companyId, locationId, customerName } = {}) {
  if (locationId) {
    if (!site) throw new Error('That site no longer exists. Pick it again.');
    return { company_id: site.company_id || companyId || null, location_id: site.id, customer_name: null };
  }
  if (companyId) return { company_id: companyId, location_id: null, customer_name: null };
  const name = String(customerName || '').trim();
  if (!name) throw new Error('Pick a site or a customer (or enter a name).');
  return { company_id: null, location_id: null, customer_name: name };
}

async function resolveTarget(input) {
  let site = null;
  if (input.locationId) {
    const { data, error } = await supabase.from('locations').select('id, company_id').eq('id', input.locationId).maybeSingle();
    if (error) throw error;
    site = data;
  }
  return targetFor(site, input);
}

const uniqueSerials = (serials) => [...new Set((serials || []).map(norm).filter(Boolean))];

// The update is conditional on where the unit is, so two clicks (or two
// people) racing for the same unit can only move it once. Anything the update
// did not touch was taken first, or this login cannot change stock (RLS
// returns no rows and no error). The error says what DID happen, and carries
// the rows that changed so the screen can refresh.
const PAST = { dispatch: 'Dispatched', stage: 'Staged', move: 'Moved', recall: 'Recalled', 'write off': 'Wrote off' };
export function notMoved(list, moved, verb, alsoDone = []) {
  const done = new Set([...(moved || []).map(m => m.serial), ...alsoDone]);
  const lost = list.filter(s => !done.has(s));
  if (!lost.length) return null;
  const changed = list.length - lost.length;
  const head = changed > 0 ? `${PAST[verb] || 'Done'} ${changed} of ${list.length}. ` : '';
  const err = new Error(`${head}Could not ${verb} ${lost.join(', ')}: someone else moved ${lost.length === 1 ? 'it' : 'them'} first, or your login cannot change stock.`);
  err.moved = moved || [];
  return err;
}

// .eq for a value, .is for null: PostgREST never matches null with eq.
const sameAs = (q, col, v) => (v == null ? q.is(col, null) : q.eq(col, v));
const placeKey = (r) => [r.company_id || '', r.location_id || '', r.customer_name || ''].join('|');

// ── Stock In: receive units straight into a warehouse ───────────────────────
// products: [{ product_id, product_name, category, serials[], condition, used, unit_cost, po_number, supplier_name }]
export async function stockIn({ warehouse, products, byName, actorId, supplierName }) {
  if (!warehouse) throw new Error('Warehouse is required.');
  if (!products?.length) throw new Error('Add at least one product.');
  const all = products.flatMap(p => p.serials);
  if (all.length !== new Set(all).size) throw new Error('Duplicate serials within this receipt.');
  await assertSerialsNew(all);

  for (const p of products) {
    if (!p.product_name) throw new Error('Each line needs a product.');
    if (!p.serials?.length) throw new Error(`"${p.product_name}": add serials or use the no-serials toggle.`);
    const used = !!p.used || p.condition === 'fail' || p.condition === 'fail-tl';
    const rows = p.serials.map(s => ({
      serial: norm(s), product_id: p.product_id || null, product_name: p.product_name,
      category: p.category || null, status: 'in_stock', warehouse_id: warehouse,
      used, condition: p.condition || '', cost: p.unit_cost ?? null,
      po_number: p.po_number || null, supplier_name: supplierName || p.supplier_name || null,
    }));
    const { error } = await supabase.from('inv_serials').insert(rows);
    if (error) throw error;
    await ledger({
      type: 'in', product_name: p.product_name, category: p.category || null,
      serials: p.serials, qty: p.serials.length, supplier_name: supplierName || null,
      po_number: p.po_number || null, condition: p.condition || '', by_name: byName || null, actor_id: actorId,
    });
  }
}

// ── Stock Out: dispatch serials to a customer (CRM company/location) ────────
// `from` is the status the units must be in: 'in_stock' for a dispatch,
// 'staged' when confirming kit staged earlier. Confirming used to flip staged
// units back to in_stock first, which let a double click dispatch everything
// twice (16 Oct: six Barnsley units, two 'out' lines each).
export async function stockOut({ serials, companyId, locationId, customerName, ref, byName, actorId, from = ['in_stock'] }) {
  const list = uniqueSerials(serials);
  if (!list.length) throw new Error('Add at least one serial.');
  const target = await resolveTarget({ companyId, locationId, customerName });
  const { data: rows, error: readErr } = await supabase.from('inv_serials').select('serial, product_name, status').in('serial', list);
  if (readErr) throw readErr;
  const found = new Map((rows || []).map(r => [r.serial, r]));
  const missing = list.filter(s => !found.has(s));
  if (missing.length) throw new Error('Not in the system: ' + missing.join(', '));
  const wrong = [...found.values()].filter(r => !from.includes(r.status));
  if (wrong.length) {
    const what = from.includes('staged') && !from.includes('in_stock') ? 'Not staged' : 'Not in stock';
    throw new Error(`${what}: ` + wrong.map(r => `${r.serial} (${r.status.replace('_', ' ')})`).join(', '));
  }

  const { data: moved, error } = await supabase.from('inv_serials').update({
    status: 'deployed', ...target, deployed_at: new Date().toISOString(), dispatch_ref: ref || null, warehouse_id: null,
  }).in('serial', list).in('status', from).select('serial, product_name');
  if (error) throw error;

  // Only what this call actually moved gets a ledger line.
  await ledgerByProduct(moved, {
    type: 'out', ...target, ref: ref || null, by_name: byName || null, actor_id: actorId || null,
  });
  const lost = notMoved(list, moved, 'dispatch');
  if (lost) throw lost;
  return moved;
}

// ── Stage: hold in-stock units against a customer for a later install ───────
export async function stageUnits({ serials, companyId, locationId, customerName, ref }) {
  const list = uniqueSerials(serials);
  if (!list.length) throw new Error('Enter at least one serial number.');
  const target = await resolveTarget({ companyId, locationId, customerName });
  const { data: moved, error } = await supabase.from('inv_serials').update({
    status: 'staged', ...target, dispatch_ref: ref || null,
  }).in('serial', list).eq('status', 'in_stock').select('serial');
  if (error) throw error;
  const lost = notMoved(list, moved, 'stage');
  if (lost) throw lost;
  return moved;
}

// ── Move: kit already out with a customer goes to another company or site ──
// Fixes a wrong customer without the recall, restock, dispatch dance, and
// keeps the install date. 'transfer' lines record where each unit came from.
// `ref` undefined keeps each unit's own reference; a string replaces it
// (blank clears it).
// `expected` is where the caller last saw each unit ({ [serial]: { company_id,
// location_id } }). A unit someone else has moved since is left alone and
// reported, rather than taken off the site it was just put on.
export async function moveUnits({ serials, companyId, locationId, customerName, ref, byName, actorId, expected }) {
  const list = uniqueSerials(serials);
  if (!list.length) throw new Error('Pick at least one unit to move.');
  const target = await resolveTarget({ companyId, locationId, customerName });
  const { data: rows, error: readErr } = await supabase.from('inv_serials')
    .select('serial, product_name, category, status, company_id, location_id, customer_name, dispatch_ref, company:companies(name), location:locations(name)')
    .in('serial', list);
  if (readErr) throw readErr;
  // Snapshot where each unit is now, as plain values, before anything changes.
  const found = new Map((rows || []).map(r => [r.serial, {
    serial: r.serial, product_name: r.product_name, category: r.category, status: r.status,
    company_id: r.company_id || null, location_id: r.location_id || null, customer_name: r.customer_name || null,
    dispatch_ref: r.dispatch_ref || null, from: whereLabel(r),
  }]));
  const missing = list.filter(s => !found.has(s));
  if (missing.length) throw new Error('Not in the system: ' + missing.join(', '));
  const inHand = [...found.values()].filter(r => !MOVABLE.includes(r.status));
  if (inHand.length) {
    throw new Error('Only kit that is out with a customer can be moved: ' + inHand.map(r => `${r.serial} (${r.status.replace('_', ' ')})`).join(', '));
  }

  const patch = { ...target };
  if (ref !== undefined) patch.dispatch_ref = String(ref ?? '').trim() || null;

  // Moved by someone else since the caller looked: not ours to move.
  const stale = new Set(list.filter(s => {
    const e = expected?.[s];
    const r = found.get(s);
    return e && ((e.company_id || null) !== r.company_id || (e.location_id || null) !== r.location_id);
  }));
  // Already exactly where they are going: nothing to change, nothing to record.
  const already = list.filter(s => {
    const r = found.get(s);
    return !stale.has(s) && placeKey(r) === placeKey(target)
      && (patch.dispatch_ref === undefined || r.dispatch_ref === patch.dispatch_ref);
  });
  const todo = list.filter(s => !stale.has(s) && !already.includes(s));

  // One update per place the units are coming from, each conditional on the
  // unit still being there, so a move that lost a race changes nothing.
  const byPlace = new Map();
  todo.forEach(s => {
    const r = found.get(s);
    const k = placeKey(r);
    if (!byPlace.has(k)) byPlace.set(k, { r, serials: [] });
    byPlace.get(k).serials.push(s);
  });
  const moved = [];
  for (const { r, serials: ss } of byPlace.values()) {
    let q = supabase.from('inv_serials').update(patch).in('serial', ss).in('status', MOVABLE);
    q = sameAs(q, 'company_id', r.company_id);
    q = sameAs(q, 'location_id', r.location_id);
    q = sameAs(q, 'customer_name', r.customer_name);
    const { data, error } = await q.select('serial, product_name');
    if (error) {
      const err = notMoved(list, moved, 'move', already) || error;
      err.message = `${err.message} (${error.message})`;
      throw err;
    }
    moved.push(...(data || []));
  }

  // A line per product, place it came from, and kept ref, so every serial on
  // a line really shares the line's ref and its "Moved from".
  const keptRef = patch.dispatch_ref === undefined;
  await ledgerByProduct(moved.map(m => found.get(m.serial) || m), (rs) => ({
    type: 'transfer', category: rs[0].category || null,
    company_id: target.company_id, location_id: target.location_id, customer_name: target.customer_name,
    ref: keptRef ? (rs[0].dispatch_ref || null) : patch.dispatch_ref,
    by_name: byName || null, actor_id: actorId || null,
    notes: `Moved from ${rs[0].from || '—'}`,
  }), (r) => [r.product_name, r.from, keptRef ? (r.dispatch_ref || '') : ''].join('|'));
  const lost = notMoved(list, moved, 'move', already);
  if (lost) throw lost;
  return moved;
}

// ── Recall a deployed serial back for servicing ──────────────────────────────
export async function recallToServicing({ serial, warehouse, condition, byName, actorId }) {
  const s = norm(serial);
  const { data: row } = await supabase.from('inv_serials').select('*').eq('serial', s).maybeSingle();
  if (!row) throw new Error('Serial not found.');
  if (row.status !== 'deployed') throw new Error(`${s} is not deployed (status: ${row.status}).`);
  const { data: moved, error } = await supabase.from('inv_serials').update({
    status: 'servicing', warehouse_id: warehouse || null, condition: condition || 'needs-testing',
  }).eq('serial', s).eq('status', 'deployed').select('serial');
  if (error) throw error;
  const lost = notMoved([s], moved, 'recall');
  if (lost) throw lost;
  await ledger({
    type: 'recall', product_name: row.product_name, serials: [s], qty: 1,
    company_id: row.company_id, location_id: row.location_id, customer_name: row.customer_name,
    condition: condition || 'needs-testing', by_name: byName || null, actor_id: actorId,
  });
}

// Servicing outcome: back to stock, or flag as RMA / total loss
export async function resolveServicing({ serial, outcome, warehouse, testedBy, notes }) {
  const s = norm(serial);
  const { data: row } = await supabase.from('inv_serials').select('*').eq('serial', s).maybeSingle();
  if (!row) throw new Error('Serial not found.');
  const patch = { tested_by: testedBy || null, tested_at: new Date().toISOString(), test_notes: notes || null };
  if (outcome === 'pass') Object.assign(patch, { status: 'in_stock', condition: 'pass', warehouse_id: warehouse || row.warehouse_id });
  else if (outcome === 'rma') Object.assign(patch, { status: 'rma', condition: 'fail' });
  else if (outcome === 'total_loss') Object.assign(patch, { status: 'total_loss', condition: 'fail-tl' });
  else throw new Error('Unknown outcome.');
  // Only from the state it was read in: a second tap, or a second person, must
  // not resolve a unit that has already moved on.
  const { data: moved, error } = await supabase.from('inv_serials').update(patch).eq('serial', s).eq('status', row.status).select('serial');
  if (error) throw error;
  const lost = notMoved([s], moved, 'move');
  if (lost) throw lost;
}

// Dispatch an RMA/TL unit back to the supplier (leaves the building)
export async function dispatchRmaTl({ serial, type, ref, byName, actorId }) {
  const s = norm(serial);
  const { data: row } = await supabase.from('inv_serials').select('*').eq('serial', s).maybeSingle();
  if (!row) throw new Error('Serial not found.');
  if (!['rma', 'total_loss'].includes(row.status)) throw new Error(`${s} is not waiting to go back to the supplier (status: ${row.status.replace('_', ' ')}).`);
  const { data: moved, error } = await supabase.from('inv_serials').update({ status: 'written_off', rma_type: type })
    .eq('serial', s).in('status', ['rma', 'total_loss']).select('serial');
  if (error) throw error;
  const lost = notMoved([s], moved, 'write off');
  if (lost) throw lost;
  await ledger({
    type: 'rma_out', product_name: row.product_name, serials: [s], qty: 1,
    supplier_name: row.supplier_name, ref: ref || null, condition: row.condition,
    by_name: byName || null, actor_id: actorId, notes: type === 'tl' ? 'Total loss' : 'RMA return',
  });
}

// ── Shipments: receive (full or partial) into stock ─────────────────────────
// receipts: [{ line_id, serials[], qty }] — serials replace NS- placeholders
export async function receiveShipment({ shipmentId, receipts, warehouse, byName, actorId }) {
  const { data: shipment } = await supabase.from('inv_shipments').select('*, lines:inv_shipment_lines(*)').eq('id', shipmentId).single();
  if (!shipment) throw new Error('Shipment not found.');
  if (shipment.status !== 'in_transit') throw new Error('Shipment is not in transit.');
  const wh = warehouse || shipment.warehouse_id;
  if (!wh) throw new Error('Warehouse is required.');

  let allReceived = true;
  for (const line of shipment.lines) {
    const rec = receipts.find(r => r.line_id === line.id);
    const already = line.received_qty || 0;
    const remaining = line.qty - already;
    if (!rec || remaining <= 0) { if (remaining > 0) allReceived = false; continue; }
    let serials = (rec.serials || []).map(norm).filter(Boolean);
    const qty = serials.length || Math.min(Number(rec.qty) || 0, remaining);
    if (qty <= 0) { allReceived = false; continue; }
    if (!serials.length) serials = Array.from({ length: qty }, nsSerial);
    if (serials.length > remaining) throw new Error(`"${line.product_name}": receiving ${serials.length} but only ${remaining} outstanding.`);
    await assertSerialsNew(serials);

    const rows = serials.map(s => ({
      serial: s, product_id: line.product_id, product_name: line.product_name, category: line.category,
      status: 'in_stock', warehouse_id: wh, cost: line.unit_cost ?? null,
      po_number: shipment.po_number || null, supplier_name: shipment.supplier_name || null,
      shipment_id: shipment.id, order_id: shipment.order_id,
    }));
    const { error } = await supabase.from('inv_serials').insert(rows);
    if (error) throw error;
    await supabase.from('inv_shipment_lines').update({ received_qty: already + serials.length }).eq('id', line.id);
    if (already + serials.length < line.qty) allReceived = false;
    await ledger({
      type: 'in', product_name: line.product_name, category: line.category, serials, qty: serials.length,
      supplier_name: shipment.supplier_name, po_number: shipment.po_number, by_name: byName || null, actor_id: actorId,
      notes: `Shipment receive${serials.length < line.qty - already ? ' (partial)' : ''}`,
    });
  }

  await supabase.from('inv_shipments').update(
    allReceived ? { status: 'received', received_at: new Date().toISOString(), received_by: byName || null } : {}
  ).eq('id', shipmentId);

  // roll PO status forward
  if (shipment.order_id) {
    const { data: lines } = await supabase.from('inv_order_lines').select('qty, received_qty').eq('order_id', shipment.order_id);
    // received counts come from serials linked to the order
    const { count } = await supabase.from('inv_serials').select('id', { count: 'exact', head: true }).eq('order_id', shipment.order_id);
    const ordered = (lines || []).reduce((s, l) => s + l.qty, 0);
    const status = (count || 0) >= ordered ? 'received' : (count || 0) > 0 ? 'partial' : 'pending';
    await supabase.from('inv_orders').update({ status }).eq('id', shipment.order_id);
  }
}

// ── Threshold helpers ────────────────────────────────────────────────────────
export function thresholdFor(thresholds, products, productName, warehouseId) {
  const t = thresholds.find(x => x.product_name === productName && x.warehouse_id === warehouseId);
  if (t) return t.threshold;
  const p = products.find(x => x.name === productName);
  return p?.default_threshold ?? 3;
}

// GBP-only legacy formatter. Kept for surfaces that have no supplier context;
// anything that can name its supplier should use fmtCost + supplierCurrency.
export const fmtGBP = (n) => n == null ? '—' : '£' + Number(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ── Currency of inventory money ─────────────────────────────────────────────
// inv_orders / inv_shipments / inv_serials carry no currency column. The only
// stored fact about which currency a PO, shipment or landed cost was struck in
// is the supplier's default_currency (inv_suppliers, migration 059), so every
// inventory figure follows its supplier. GBP and USD are never converted.
export const fmtCost = (n, ccy = 'GBP') => n == null ? '—' : fmtMoney(n, ccy);

// `ref` is a row with supplier_id / supplier_name, or a plain supplier name.
// Matched by id first, then by name (datalists store free text), else GBP.
export function supplierCurrency(suppliers, ref) {
  // A PO saved from 0.81.0 on stores its own currency (a US order is USD).
  if (ref && typeof ref === 'object' && (ref.currency === 'USD' || ref.currency === 'GBP')) return ref.currency;
  const id = typeof ref === 'object' && ref ? ref.supplier_id : null;
  const name = String((typeof ref === 'string' ? ref : ref?.supplier_name) || '').trim().toLowerCase();
  const s = (suppliers || []).find(x => id && x.id === id)
    || (name && (suppliers || []).find(x => String(x.name || '').trim().toLowerCase() === name));
  return s?.default_currency === 'USD' ? 'USD' : 'GBP';
}

// A shipment inherits its PO's currency; a standalone one follows its supplier.
export function shipmentCurrency(shipment, orders, suppliers) {
  const order = shipment?.order_id ? (orders || []).find(o => o.id === shipment.order_id) : null;
  return supplierCurrency(suppliers, order || shipment);
}

export const csvExport = (rows, filename) => {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const csv = [keys.join(','), ...rows.map(r => keys.map(k => `"${String(r[k] ?? '').replace(/"/g, '""')}"`).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = filename;
  a.click();
};

// ── Serial admin (ports setProductCost / renameSerial / deleteSerial) ────────
// Set cost on EVERY serial of a product (in stock and deployed), like the old app
export async function setProductCost(productName, cost) {
  await supabase.from('inv_serials').update({ cost }).eq('product_name', productName);
}

export async function renameSerial(oldSerial, newSerial) {
  const o = norm(oldSerial), n = norm(newSerial);
  if (!n) throw new Error('New serial required.');
  await assertSerialsNew([n]);
  const { error } = await supabase.from('inv_serials').update({ serial: n }).eq('serial', o);
  if (error) throw error;
  // keep the ledger consistent so lookup by the new serial shows full history
  const { data: mvs } = await supabase.from('inv_movements').select('id, serials').contains('serials', [o]);
  for (const m of (mvs || [])) {
    await supabase.from('inv_movements').update({ serials: m.serials.map(s => s === o ? n : s) }).eq('id', m.id);
  }
}

export async function deleteSerial(serial) {
  const s = norm(serial);
  const { error } = await supabase.from('inv_serials').delete().eq('serial', s);
  if (error) throw error;
  // ledger rows are kept for audit
}

// Shipped quantity per product for an order (any shipment status) — drives
// remaining/split logic on POs
export function shippedByProduct(order, shipments) {
  const map = {};
  shipments.filter(sh => sh.order_id === order.id && sh.status !== 'cancelled').forEach(sh => {
    (sh.lines || []).forEach(l => { map[l.product_name] = (map[l.product_name] || 0) + l.qty; });
  });
  return map;
}
