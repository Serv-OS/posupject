import { useEffect, useState, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { BarChart3 } from 'lucide-react';
import { fmtGBP, csvExport, siteFirstLabel, MOVEMENT_SELECT } from '../../lib/inventoryOps';

const input = "px-3 py-2 bg-card border border-bdr rounded-xl text-sm text-paper focus:outline-none focus:border-ember";
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export default function InvReportsView() {
  const [serials, setSerials] = useState([]);
  const [movements, setMovements] = useState([]);
  const [orders, setOrders] = useState([]);
  const monthStart = () => { const d = new Date(); d.setDate(1); return iso(d); };
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(iso(new Date()));

  useEffect(() => {
    (async () => {
      const [s, m, o] = await Promise.all([
        supabase.from('inv_serials').select('serial, product_name, category, status, cost, customer_name, deployed_at, company_id, location_id, company:companies(name), location:locations(name), warehouse:inv_warehouses(name)').range(0, 9999),
        supabase.from('inv_movements').select(MOVEMENT_SELECT).order('occurred_at', { ascending: false }),
        supabase.from('inv_orders').select('*'),
      ]);
      setSerials(s.data || []); setMovements(m.data || []); setOrders(o.data || []);
    })();
  }, []);

  const inRange = (ts) => ts && ts.slice(0, 10) >= from && ts.slice(0, 10) <= to;
  const rangeMv = movements.filter(m => inRange(m.occurred_at));

  const summary = useMemo(() => ({
    unitsIn: rangeMv.filter(m => m.type === 'in').reduce((s, m) => s + m.qty, 0),
    unitsOut: rangeMv.filter(m => m.type === 'out').reduce((s, m) => s + m.qty, 0),
    writeoffs: rangeMv.filter(m => ['writeoff', 'rma_out'].includes(m.type)).reduce((s, m) => s + m.qty, 0),
    stockValue: serials.filter(r => r.status === 'in_stock').reduce((s, r) => s + (Number(r.cost) || 0), 0),
    deployedValue: serials.filter(r => r.status === 'deployed').reduce((s, r) => s + (Number(r.cost) || 0), 0),
    poSpend: orders.filter(o => inRange(o.created_at) && o.status !== 'cancelled').reduce((s, o) => s + Number(o.total_with_tax || 0), 0),
    taxPaid: orders.filter(o => inRange(o.created_at) && o.status !== 'cancelled').reduce((s, o) => s + Number(o.tax_amount || 0), 0),
  }), [rangeMv, serials, orders, from, to]);

  const group = (rows, key) => {
    const map = {};
    rows.forEach(r => { const k = key(r) || '—'; map[k] = (map[k] || 0) + 1; });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  };
  const byCategory = group(serials.filter(r => r.status === 'in_stock'), r => r.category);
  const byProduct = group(serials.filter(r => r.status === 'in_stock'), r => r.product_name);
  // Site and company together, site first so a cut off label still tells two
  // sites of one company apart. Kit with no site still names its company.
  const deployedByCustomer = group(serials.filter(r => r.status === 'deployed'), r => siteFirstLabel(r));
  const byWarehouse = group(serials.filter(r => r.status === 'in_stock'), r => r.warehouse?.name);

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 border-b border-bdr flex items-center gap-3 flex-wrap">
        <BarChart3 size={20} className="text-ember" />
        <div className="text-xl font-bold text-paper mr-2">Inventory Reports</div>
        <input type="date" className={input} value={from} onChange={e => setFrom(e.target.value)} />
        <span className="text-dim text-xs">to</span>
        <input type="date" className={input} value={to} onChange={e => setTo(e.target.value)} />
        <button onClick={() => csvExport(rangeMv.map(m => ({
          date: m.occurred_at, type: m.type, product: m.product_name, qty: m.qty,
          serials: m.serials.join(' '), customer: m.company?.name || m.customer_name || '', site: m.location?.name || '', supplier: m.supplier_name || '', po: m.po_number || '', notes: m.notes || '', by: m.by_name || '',
        })), `inventory-movements-${from}-${to}.csv`)} className="btn-ghost px-3 py-2 rounded-xl text-xs ml-auto">Export movements CSV</button>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-[1200px] mx-auto space-y-5">
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
            <Stat label="Units in" value={summary.unitsIn} />
            <Stat label="Units out" value={summary.unitsOut} />
            <Stat label="Write-offs / RMA" value={summary.writeoffs} />
            <Stat label="PO spend" value={fmtGBP(summary.poSpend)} />
            <Stat label="Tax paid" value={fmtGBP(summary.taxPaid)} />
            <Stat label="Stock value" value={fmtGBP(summary.stockValue)} />
            <Stat label="Deployed value" value={fmtGBP(summary.deployedValue)} />
          </div>

          <SiteReport serials={serials} />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <Bars title="Stock by category" rows={byCategory} />
            <Bars title="Stock by product" rows={byProduct} />
            <Bars title="Deployed by customer" rows={deployedByCustomer} />
            <Bars title="Holding by warehouse" rows={byWarehouse} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="glass-card rounded-2xl p-3.5">
      <div className="text-[9px] font-mono font-bold uppercase tracking-[0.12em] text-dim mb-1">{label}</div>
      <div className="text-lg font-bold text-paper tabular-nums">{value}</div>
    </div>
  );
}

function Bars({ title, rows }) {
  const max = Math.max(1, ...rows.map(([, n]) => n));
  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-5 py-3 border-b border-bdr"><h3 className="text-[13px] font-bold text-paper">{title}</h3></div>
      <div className="p-4 space-y-1.5">
        {rows.slice(0, 12).map(([name, n]) => (
          <div key={name} className="flex items-center gap-2 text-xs">
            <span className="w-40 text-muted truncate" title={name}>{name}</span>
            <div className="flex-1 h-3.5 rounded bg-card overflow-hidden">
              <div className="h-full rounded bg-ember/60" style={{ width: `${(n / max) * 100}%` }} />
            </div>
            <span className="w-8 text-right tabular-nums text-paper">{n}</span>
          </div>
        ))}
        {rows.length === 0 && <div className="text-sm text-dim italic text-center py-4">No data.</div>}
      </div>
    </div>
  );
}

// What is at each customer site, from the inventory (Peter, 3 Dec 2026: "a
// report so I can look at a location and see what's deployed"). Counts only
// units booked out to the site in inventory: Deployed = installed there,
// Staged = set aside for the site but still in our warehouse.
const STATUS_LABEL = { deployed: 'Deployed', staged: 'Staged (in warehouse)', servicing: 'Being serviced' };
function SiteReport({ serials }) {
  const [locs, setLocs] = useState([]);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [showEmpty, setShowEmpty] = useState(false);
  useEffect(() => {
    (async () => {
      const all = [];
      for (let from = 0; ; from += 1000) { // PostgREST gives at most 1000 rows a call
        const { data, error } = await supabase.from('locations').select('id, name, company:companies(name)').order('name').range(from, from + 999);
        if (error) break;
        all.push(...(data || []));
        if ((data || []).length < 1000) break;
      }
      setLocs(all);
    })();
  }, []);

  const sites = useMemo(() => {
    const map = {};
    const add = (key, name, company) => (map[key] = map[key] || { key, name, company, units: [] });
    for (const l of locs) add(l.id, l.name, l.company?.name || '');
    for (const r of serials) {
      if (!['deployed', 'staged', 'servicing'].includes(r.status) || (!r.location_id && !r.company_id && !r.customer_name)) continue;
      const key = r.location_id || `co:${r.company_id || r.customer_name}`;
      const s = map[key] || add(key, r.location?.name || '(no site set)', r.company?.name || r.customer_name || '');
      s.units.push(r);
    }
    return Object.values(map).map((s) => {
      const byProduct = {};
      for (const u of s.units) {
        const p = byProduct[u.product_name] || (byProduct[u.product_name] = { deployed: 0, staged: 0, servicing: 0 });
        p[u.status] = (p[u.status] || 0) + 1;
      }
      return { ...s, byProduct, deployed: s.units.filter((u) => u.status === 'deployed').length, staged: s.units.filter((u) => u.status === 'staged').length };
    }).sort((a, b) => (b.units.length - a.units.length) || a.name.localeCompare(b.name));
  }, [locs, serials]);

  const shown = sites.filter((s) => (showEmpty || s.units.length) && (!q || `${s.name} ${s.company}`.toLowerCase().includes(q.toLowerCase())));
  const exportCsv = () => csvExport(sites.flatMap((s) => s.units.map((u) => ({
    company: s.company, site: s.name, product: u.product_name, serial: u.serial, status: u.status,
    installed: u.deployed_at ? u.deployed_at.slice(0, 10) : '', warehouse: u.status === 'staged' ? (u.warehouse?.name || '') : '',
  }))), 'kit-by-site.csv');

  return (
    <div className="glass-card rounded-2xl overflow-hidden">
      <div className="px-5 py-3 border-b border-bdr flex flex-wrap items-center gap-3">
        <h3 className="text-[13px] font-bold text-paper mr-auto">Kit by site</h3>
        <input className={input + ' !py-1.5 w-56'} placeholder="Find a site or company" value={q} onChange={(e) => { setQ(e.target.value); if (e.target.value) setShowEmpty(true); }} />
        <label className="text-xs text-muted flex items-center gap-1.5"><input type="checkbox" checked={showEmpty} onChange={(e) => setShowEmpty(e.target.checked)} />Show sites with nothing booked</label>
        <button onClick={exportCsv} className="btn-ghost px-3 py-1.5 rounded-xl text-xs">Export CSV</button>
      </div>
      <div className="px-5 py-2 text-[11px] text-dim border-b border-bdr">
        From the inventory only: a unit shows here once it is booked out to the site (Stock Out). Deployed = installed at the site. Staged = set aside for the site, still in our warehouse.
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-[10px] font-mono uppercase tracking-wider text-dim border-b border-bdr">
            <th className="text-left px-5 py-2">Site</th><th className="text-left px-2 py-2">Company</th>
            <th className="text-right px-2 py-2">Deployed</th><th className="text-right px-2 py-2">Staged</th><th className="text-left px-3 py-2">What</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => (
            <SiteRow key={s.key} s={s} open={open === s.key} onToggle={() => setOpen(open === s.key ? null : s.key)} />
          ))}
          {!shown.length && <tr><td colSpan={5} className="text-center text-dim italic py-6">{q ? 'No site matches.' : 'Nothing booked out to any site.'}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function SiteRow({ s, open, onToggle }) {
  const summary = Object.entries(s.byProduct).map(([p, c]) => `${c.deployed + c.staged + c.servicing} ${p}`).join(', ');
  return (
    <>
      <tr onClick={onToggle} className={`border-b border-bdr/60 cursor-pointer hover:bg-card/60 ${open ? 'bg-card/60' : ''}`}>
        <td className="px-5 py-2 text-paper font-semibold">{s.name}</td>
        <td className="px-2 py-2 text-muted">{s.company}</td>
        <td className="px-2 py-2 text-right tabular-nums text-paper">{s.deployed || <span className="text-dim">0</span>}</td>
        <td className="px-2 py-2 text-right tabular-nums text-muted">{s.staged || <span className="text-dim">0</span>}</td>
        <td className="px-3 py-2 text-muted truncate max-w-[420px]" title={summary}>{summary || <span className="text-dim">Nothing booked out to this site</span>}</td>
      </tr>
      {open && (
        <tr className="border-b border-bdr bg-card/40">
          <td colSpan={5} className="px-5 py-3">
            {s.units.length ? (
              <table className="w-full text-[11px]">
                <thead><tr className="text-dim text-left"><th className="py-1">Product</th><th>Serial</th><th>Status</th><th>Installed</th></tr></thead>
                <tbody>
                  {[...s.units].sort((a, b) => a.product_name.localeCompare(b.product_name)).map((u) => (
                    <tr key={u.serial} className="border-t border-bdr/40">
                      <td className="py-1 text-paper">{u.product_name}</td>
                      <td className="font-mono text-muted">{u.serial}</td>
                      <td className="text-muted">{STATUS_LABEL[u.status] || u.status}{u.status === 'staged' && u.warehouse?.name ? `, ${u.warehouse.name}` : ''}</td>
                      <td className="text-muted">{u.deployed_at ? new Date(u.deployed_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <div className="text-xs text-dim">Nothing is booked out to this site in inventory. If kit is there, book it out with Stock Out so it shows here.</div>}
          </td>
        </tr>
      )}
    </>
  );
}
