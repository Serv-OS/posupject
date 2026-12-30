import { DEAL_STAGE_KEYS } from '../../lib/dealStages';
import CardMoneyTab from './CardMoneyTab';
import { useEffect, useState, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { paymentsArrFromRates } from '../../lib/paymentsArr';
import { ccyOf } from './PaymentsPanel.jsx';
import { pipelineTotals, DEFAULT_STAGE_WEIGHTS } from '../../lib/trading';

// The deal stages, in order, with the names the rest of the app uses.
// The pipeline order lives in lib/dealStages.
const DEAL_STAGE_ORDER = DEAL_STAGE_KEYS;
const DEAL_STAGE_LABELS = {
  new_lead: 'New Lead', contacted: 'Contacted', qualified: 'Qualified', demo_booked: 'Demo Booked',
  demo_done: 'Demo Done', proposal_sent: 'Proposal Sent', negotiation: 'Negotiation',
  closed_won: 'Closed Won', closed_lost: 'Closed Lost',
};
import { fmtMoney0, sumByCurrency, fmtByCurrency } from '../../lib/money';
import { oneOffValue, recurringValue, totalValue } from '../../lib/dealValue';
import { isPastDay, toDayISO } from '../../lib/day';
import SearchSelect from '../SearchSelect.jsx';

// CEO-defined targets (see project_sales_targets memory)
const MONTHLY_ARR_QUOTA = 48000;   // 48K new ARR per AE per month; a £ target (see formatCurrency)
const COMMISSION_RATE = 0.10;      // 10% of ARR
const GOAL_ACTIVITIES_DAY = 40;
const GOAL_ACTIVITIES_WEEK = 200;
const GOAL_DEMOS_SCHEDULED_WEEK = 8;
const GOAL_DEMOS_RUN_WEEK = 8;
const GOAL_ONSITE_WEEK = 50;

function startOfMonth() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); }
function startOfToday() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function startOfWeek() { const d = startOfToday(); const day = (d.getDay() + 6) % 7; d.setDate(d.getDate() - day); return d; } // Monday

// Lead funnel stages for this CRM's pipeline (see LeadBoard).
const LEAD_OPEN_STAGES = ['new_lead','attempting','mql','sql'];
// Deal stages still in play. Module level: several memos need it.
const OPEN_STAGES = DEAL_STAGE_ORDER.filter(s => s !== 'closed_won' && s !== 'closed_lost');
const LEAD_ENGAGED_STAGES = ['attempting','mql'];
const LEAD_QUALIFIED_STAGES = ['sql','deal'];
const LEAD_STALE_DAYS = 5;

export default function ReportingDashboard({ profile, onNavigate }) {
  const [allDeals, setDeals] = useState([]);
  const [allOnboardings, setOnboardings] = useState([]);
  const [allTickets, setTickets] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [allCompanies, setCompanies] = useState([]);
  const [allLocations, setLocations] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [locationModules, setLocationModules] = useState([]);
  const [modules, setModules] = useState([]);
  const [featureRequests, setFeatureRequests] = useState([]);
  const [stageHistory, setStageHistory] = useState([]);
  const [members, setMembers] = useState([]);
  const [activities, setActivities] = useState([]);
  const [loading, setLoading] = useState(true);
  const [allTrading, setTrading] = useState([]);
  const [pipeOwner, setPipeOwner] = useState('all');
  const [pipeWindow, setPipeWindow] = useState('all');
  const [weights, setWeights] = useState(DEFAULT_STAGE_WEIGHTS);
  const [allProcAccounts, setProcAccounts] = useState([]);
  const [cardQuotes, setCardQuotes] = useState([]);
  const [tab, setTab] = useState('leads');
  const [allLeads, setLeads] = useState([]);
  const [leadDays, setLeadDays] = useState(30);

  useEffect(() => { load(); }, []);

  const load = async () => {
    setLoading(true);
    const results = await Promise.all([
      supabase.from('deals').select('*'),
      supabase.from('onboardings').select('*'),
      supabase.from('tickets').select('*'),
      supabase.from('tasks').select('*'),
      supabase.from('companies').select('*'),
      supabase.from('locations').select('*'),
      supabase.from('contacts').select('*'),
      supabase.from('location_modules').select('*'),
      supabase.from('modules').select('*').order('sort_order'),
      supabase.from('feature_requests').select('*'),
      supabase.from('stage_history').select('*').order('changed_at', { ascending: false }).limit(2000),
      supabase.from('profiles').select('id, email, display_name'),
      supabase.from('crm_activities').select('actor_id, type, occurred_at').gte('occurred_at', startOfMonth().toISOString()),
      supabase.from('leads').select('*'),
      supabase.from('deal_trading').select('*'),
      supabase.from('deal_stage_weights').select('stage, probability'),
      supabase.from('processing_accounts').select('id, label, status, company_id, region_code'),
      supabase.from('processing_rates').select('*'),
      // The quotes are the only record of which DEAL a card is being sold on.
      // A card can now cover a group of companies, so its owner and the deal
      // selling it are routinely different companies.
      supabase.from('quotes').select('id, deal_id, processing_account_id'),
    ]);
    setDeals(results[0].data || []);
    setTrading(results[14]?.data || []);
    if (results[15]?.data?.length) {
      setWeights(Object.fromEntries(results[15].data.map(w => [w.stage, Number(w.probability)])));
    }
    setOnboardings(results[1].data || []);
    setTickets(results[2].data || []);
    setTasks(results[3].data || []);
    setCompanies(results[4].data || []);
    setLocations(results[5].data || []);
    setContacts(results[6].data || []);
    setLocationModules(results[7].data || []);
    setModules(results[8].data || []);
    setFeatureRequests(results[9].data || []);
    setStageHistory(results[10].data || []);
    setMembers(results[11].data || []);
    setActivities(results[12].data || []);
    setLeads(results[13].data || []);
    // Rate cards with their rows: card margin is real recurring money whether or
    // not a deal has been raised for it.
    {
      const accs = results[16]?.data || [], rows = results[17]?.data || [];
      setProcAccounts(accs.map(x => ({ ...x, rates: rows.filter(r => r.account_id === x.id) })));
      setCardQuotes(results[18]?.data || []);
    }
    setLoading(false);
  };

  const ownerName = (id) => { const m = members.find(u => u.id === id); return m ? (m.display_name || m.email.split('@')[0]) : ''; };

  const exportCSV = (headers, rows, filename) => {
    const csv = [headers.join(','), ...rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  };

  // Lead metrics — period-scoped funnel, sources, owners, stale detection
  // Payments ARR that reporting can actually use.
  //
  // A rate card belongs to a CUSTOMER and usually covers several of their deals,
  // so adding it to each deal would multiply it. It is attributed to one deal —
  // the furthest along, ignoring lost ones — and a figure typed on the deal
  // always wins over the card. Every total below then just reads payments_arr.
  // Which deal each card's margin belongs to.
  //
  // This used to key on the CARD's company, which was only ever safe while a
  // card could not leave it. One card now covers a whole group — Coffee Boy is
  // six sites across three companies — so the card's owner and the deal selling
  // it are routinely different, and keying on company counted the same card on
  // two deals AND reported it as belonging to none.
  //
  // The quotes are the ground truth: a quote names both the card and the deal.
  // Fall back to the card owner's own deals only when no quote carries it yet.
  // WHICH REGION each row belongs to, decided once and used by every tab.
  //
  // The UK and US books are different money and we hold no exchange rate, so
  // they are never added together. "What we make" and "Sales" already totalled
  // per currency; Pipeline, Volume and the per-deal rows did not, and printed a
  // £40,000 UK pipeline plus a $50,000 US one as "£90,000". Rather than chase
  // every sum, the whole dashboard is scoped to a region up front: UK, US, or
  // both — and on "both" anything that is money is rendered per currency.
  //
  // A deal's region is its currency. Everything else follows its site first,
  // then its company; a company with no country is the UK, which is what it
  // always silently was.
  const [region, setRegion] = useState(() => {
    try { return localStorage.getItem('servos_report_region') || 'all'; } catch { return 'all'; }
  });
  useEffect(() => { try { localStorage.setItem('servos_report_region', region); } catch {} }, [region]);
  const scope = useMemo(() => {
    const coRegion = new Map(allCompanies.map(c => [c.id, c.country === 'US' ? 'US' : 'UK']));
    const locRegion = new Map(allLocations.map(l => [l.id, l.country === 'US' ? 'US' : l.country ? 'UK' : (coRegion.get(l.company_id) || 'UK')]));
    const ofCompany = (id) => coRegion.get(id) || 'UK';
    const ofPlace = (row) => (row.location_id && locRegion.get(row.location_id)) || ofCompany(row.company_id);
    const ofDeal = (d) => (d.currency === 'USD' ? 'US' : d.currency === 'GBP' ? 'UK' : ofCompany(d.company_id));
    const dealRegion = new Map(allDeals.map(d => [d.id, ofDeal(d)]));
    const keep = (r) => region === 'all' || r === region;
    return {
      ofDeal, ofPlace, ofCompany,
      rawDeals: allDeals.filter(d => keep(ofDeal(d))),
      leads: allLeads.filter(l => keep(l.deal_id && dealRegion.has(l.deal_id) ? dealRegion.get(l.deal_id) : ofPlace(l))),
      onboardings: allOnboardings.filter(o => keep(o.deal_id && dealRegion.has(o.deal_id) ? dealRegion.get(o.deal_id) : ofPlace(o))),
      tickets: allTickets.filter(t => keep(ofPlace(t))),
      companies: allCompanies.filter(c => keep(ofCompany(c.id))),
      locations: allLocations.filter(l => keep(locRegion.get(l.id))),
      procAccounts: allProcAccounts.filter(a => keep(a.region_code === 'US' ? 'US' : 'UK')),
      trading: allTrading.filter(t => keep(dealRegion.get(t.deal_id) || ofCompany(t.company_id))),
      counts: { UK: allDeals.filter(d => ofDeal(d) === 'UK').length, US: allDeals.filter(d => ofDeal(d) === 'US').length },
    };
  }, [region, allDeals, allLeads, allOnboardings, allTickets, allCompanies, allLocations, allProcAccounts, allTrading]);
  const { rawDeals, leads, onboardings, tickets, companies, locations, procAccounts, trading } = scope;
  // Currency of whatever is on screen: one when a region is picked, else both.
  const ccyOfDeal = (d) => (d.currency === 'USD' ? 'USD' : 'GBP');
  // A zero has no currency of its own, so it takes the region on screen: "$0"
  // on the US view, not a pound sign that has no business being there.
  const zeroCcy = region === 'US' ? 'USD' : 'GBP';

  const cardAttribution = useMemo(() => {
    const byId = new Map(rawDeals.map(d => [d.id, d]));
    const dealsOfCard = new Map();
    for (const q of cardQuotes) {
      if (!q.processing_account_id || !q.deal_id) continue;
      if (!dealsOfCard.has(q.processing_account_id)) dealsOfCard.set(q.processing_account_id, new Set());
      dealsOfCard.get(q.processing_account_id).add(q.deal_id);
    }
    const rank = (d) => DEAL_STAGE_ORDER.indexOf(d.stage);
    const alive = (d) => d && d.stage !== 'closed_lost';
    const typed = (d) => Number(d.payments_arr || 0) > 0;
    const carries = new Map();      // deal id -> card margin carried
    const placed = new Set();       // card ids whose margin is counted somewhere
    for (const acc of procAccounts) {
      const arr = paymentsArrFromRates(acc.rates).arr;
      if (!(arr > 0)) continue;
      const attached = [...(dealsOfCard.get(acc.id) || [])].map(id => byId.get(id)).filter(alive);
      // A figure already on one of its own deals wins: that is what was sold.
      if (attached.some(typed)) { placed.add(acc.id); continue; }
      // No quote names it yet, so fall back to the owner's own unclaimed deals.
      const pool = attached.length ? attached : rawDeals.filter(d => d.company_id === acc.company_id && alive(d) && !typed(d));
      if (!pool.length) continue;   // genuinely not on any deal
      const best = pool.reduce((a, b) => (rank(b) > rank(a) ? b : a));
      carries.set(best.id, (carries.get(best.id) || 0) + arr);
      placed.add(acc.id);
    }
    return { carries, placed };
  }, [rawDeals, procAccounts, cardQuotes]);

  const deals = useMemo(() => {
    const { carries } = cardAttribution;
    if (!carries.size) return rawDeals;
    return rawDeals.map(d => (carries.has(d.id) ? { ...d, payments_arr: carries.get(d.id), payments_from_card: true } : d));
  }, [rawDeals, cardAttribution]);

  const leadMetrics = useMemo(() => {
    const now = Date.now();
    const cut = now - leadDays * 86400000;
    const inP = (ts) => ts && new Date(ts).getTime() >= cut;
    const isQualified = (l, qIds) => LEAD_QUALIFIED_STAGES.includes(l.stage) || qIds.has(l.id);

    const newLeads = leads.filter(l => inP(l.created_at));
    const leadHist = stageHistory.filter(h => h.object_type === 'lead' && inP(h.changed_at));
    const movedTo = (stages) => { const ids = new Set(); leadHist.forEach(h => { if (stages.includes(h.to_stage)) ids.add(h.object_id); }); return ids; };
    const engagedIds = movedTo(LEAD_ENGAGED_STAGES);
    const qualifiedIds = movedTo(LEAD_QUALIFIED_STAGES);
    const disqualifiedIds = movedTo(['disqualified']);

    // How long from lead creation to qualification (for quals that happened in period)
    const qDays = [];
    leadHist.forEach(h => {
      if (!LEAD_QUALIFIED_STAGES.includes(h.to_stage)) return;
      const l = leads.find(x => x.id === h.object_id);
      if (l?.created_at) qDays.push((new Date(h.changed_at) - new Date(l.created_at)) / 86400000);
    });
    const avgToQualify = qDays.length ? qDays.reduce((a, b) => a + b, 0) / qDays.length : null;

    // Stale = still open but untouched for LEAD_STALE_DAYS+
    const staleLeads = leads
      .filter(l => LEAD_OPEN_STAGES.includes(l.stage) && (now - new Date(l.updated_at || l.created_at).getTime()) > LEAD_STALE_DAYS * 86400000)
      .map(l => ({ ...l, staleDays: Math.floor((now - new Date(l.updated_at || l.created_at).getTime()) / 86400000) }))
      .sort((a, b) => b.staleDays - a.staleDays);

    const bySource = {};
    newLeads.forEach(l => {
      const s = (l.source || 'unknown').toLowerCase();
      bySource[s] = bySource[s] || { count: 0, qualified: 0 };
      bySource[s].count++;
      if (isQualified(l, qualifiedIds)) bySource[s].qualified++;
    });

    const byOwner = {};
    const own = (id) => ownerName(id) || 'Unassigned';
    newLeads.forEach(l => {
      byOwner[own(l.owner_id)] = byOwner[own(l.owner_id)] || { count: 0, qualified: 0, stale: 0 };
      byOwner[own(l.owner_id)].count++;
      if (isQualified(l, qualifiedIds)) byOwner[own(l.owner_id)].qualified++;
    });
    staleLeads.forEach(l => {
      byOwner[own(l.owner_id)] = byOwner[own(l.owner_id)] || { count: 0, qualified: 0, stale: 0 };
      byOwner[own(l.owner_id)].stale++;
    });

    // New leads per week, last 8 weeks
    const weeks = [];
    for (let i = 7; i >= 0; i--) {
      const start = startOfWeek().getTime() - i * 7 * 86400000;
      const end = start + 7 * 86400000;
      weeks.push({
        label: new Date(start).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
        n: leads.filter(l => { const t = new Date(l.created_at).getTime(); return t >= start && t < end; }).length,
      });
    }

    const qualifiedNew = newLeads.filter(l => isQualified(l, qualifiedIds)).length;
    return {
      newCount: newLeads.length, engaged: engagedIds.size, qualified: qualifiedIds.size,
      disqualified: disqualifiedIds.size,
      conv: newLeads.length ? Math.round((qualifiedNew / newLeads.length) * 100) : 0,
      avgToQualify, staleLeads, openCount: leads.filter(l => LEAD_OPEN_STAGES.includes(l.stage)).length,
      bySource, byOwner, weeks,
    };
  }, [leads, stageHistory, leadDays, members]);

  // Sales metrics
  const [dealDays, setDealDays] = useState(90);

  const salesMetrics = useMemo(() => {
    // ── Deal analytics ──────────────────────────────────────────────────────
    // Close rate is measured on DEALS, never leads. A big share of what gets
    // signed here never had a lead at all — deals are passed in to close — so
    // any funnel that starts at leads simply doesn't see them.
    //
    // Value model: one-off = hardware + services (falling back to the deal's
    // headline value when those aren't broken out, which is how the passed-in
    // one-time deals are recorded); recurring = SaaS ARR + payments ARR.
    // Value rules live in lib/dealValue.js and are pinned by tests — reporting
    // must never re-invent what a deal is worth.
    const oneOff = oneOffValue;
    const recurring = recurringValue;
    const totalOf = totalValue;
    // Never updated_at: editing an old deal must not move it into this month.
    const closedAt = (d) => new Date(d.closed_at || d.created_at);

    const cutoff = dealDays === 0 ? null : new Date(Date.now() - dealDays * 86400000);
    const inRange = (d) => !cutoff || closedAt(d) >= cutoff;

    const pipeline = deals.filter(d => !['closed_won','closed_lost'].includes(d.stage));
    const wonAll = deals.filter(d => d.stage === 'closed_won');
    const won = wonAll.filter(inRange);
    const lost = deals.filter(d => d.stage === 'closed_lost').filter(inRange);
    const closed = [...won, ...lost];

    // Deals carry a currency (GBP default) — every value that sums deals is
    // partitioned per currency and rendered side-by-side, never blended.
    const ccyOf = (d) => (d.currency === 'USD' ? 'USD' : 'GBP');
    const pipelineValue = sumByCurrency(pipeline, totalOf, ccyOf);
    const wonValue = sumByCurrency(won, totalOf, ccyOf);
    const wonOneOff = sumByCurrency(won, oneOff, ccyOf);
    const wonRecurring = sumByCurrency(won, recurring, ccyOf);
    const winRate = closed.length ? Math.round((won.length / closed.length) * 100) : 0;
    const wonCountBy = { GBP: won.filter(d => ccyOf(d) === 'GBP').length, USD: won.filter(d => ccyOf(d) === 'USD').length };
    const avgDeal = {
      GBP: wonCountBy.GBP ? (wonValue.GBP || 0) / wonCountBy.GBP : 0,
      USD: wonCountBy.USD ? (wonValue.USD || 0) / wonCountBy.USD : 0,
    };
    const daysToClose = won
      .filter(d => d.closed_at && d.created_at)
      .map(d => (new Date(d.closed_at) - new Date(d.created_at)) / 86400000);
    const avgDays = daysToClose.length ? Math.round(daysToClose.reduce((a, b) => a + b, 0) / daysToClose.length) : null;

    // How the deal arrived: a deal a lead points at came through the funnel;
    // everything else was passed in directly. Detected from the data, so nobody
    // has to remember to tag anything.
    const leadDealIds = new Set(leads.map(l => l.deal_id).filter(Boolean));
    const channelOf = (d) => leadDealIds.has(d.id) ? 'From leads' : 'Passed in / direct';
    const byChannel = {};
    closed.forEach(d => {
      const c = byChannel[channelOf(d)] || (byChannel[channelOf(d)] = { won: 0, lost: 0, value: { GBP: 0, USD: 0 } });
      if (d.stage === 'closed_won') { c.won += 1; c.value[ccyOf(d)] += totalOf(d); } else c.lost += 1;
    });
    pipeline.forEach(d => {
      const c = byChannel[channelOf(d)] || (byChannel[channelOf(d)] = { won: 0, lost: 0, value: 0 });
      c.open = (c.open || 0) + 1;
    });

    // Monthly won trend, last 12 months — count and value.
    const months = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i);
      months.push({ key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
        label: d.toLocaleDateString('en-GB', { month: 'short' }), count: 0, value: { GBP: 0, USD: 0 } });
    }
    const byKey = Object.fromEntries(months.map(m => [m.key, m]));
    wonAll.forEach(d => {
      const c = closedAt(d);
      const k = `${c.getFullYear()}-${String(c.getMonth() + 1).padStart(2, '0')}`;
      if (byKey[k]) { byKey[k].count += 1; byKey[k].value[ccyOf(d)] += totalOf(d); }
    });

    // Lost reasons — why deals die, ranked.
    const lostReasons = {};
    lost.forEach(d => { const r = (d.lost_reason || 'No reason recorded').trim(); lostReasons[r] = (lostReasons[r] || 0) + 1; });

    // By owner: closed performance, not just deal counts.
    const byOwner = {};
    closed.forEach(d => {
      const n = ownerName(d.owner_id) || 'Unassigned';
      const o = byOwner[n] || (byOwner[n] = { won: 0, lost: 0, value: { GBP: 0, USD: 0 } });
      if (d.stage === 'closed_won') { o.won += 1; o.value[ccyOf(d)] += totalOf(d); } else o.lost += 1;
    });

    // By source label, for the deals that carry one.
    const bySource = {};
    closed.forEach(d => {
      const src = (d.source || 'not set').trim();
      const o = bySource[src] || (bySource[src] = { won: 0, lost: 0, value: { GBP: 0, USD: 0 } });
      if (d.stage === 'closed_won') { o.won += 1; o.value[ccyOf(d)] += totalOf(d); } else o.lost += 1;
    });

    // Pipeline by stage with value, so open coverage is visible next to closed.
    const byStage = {};
    pipeline.forEach(d => {
      const o = byStage[d.stage] || (byStage[d.stage] = { count: 0, value: { GBP: 0, USD: 0 } });
      o.count += 1; o.value[ccyOf(d)] += totalOf(d);
    });

    return {
      total: deals.length, pipeline: pipeline.length, pipelineValue,
      won: won.length, wonValue, wonOneOff, wonRecurring, lost: lost.length,
      winRate, avgDeal, avgDays, byChannel, months, lostReasons, byOwner, bySource, byStage,
      totalOf, channelOf,
    };
  }, [deals, leads, members, dealDays]);

  // Quota, commission & activity goals per AE (this month / this week)
  const quotaMetrics = useMemo(() => {
    const monthStart = startOfMonth().getTime();
    const weekStart = startOfWeek().getTime();
    const todayStart = startOfToday().getTime();
    const dealArr = (d) => (d.saas_arr || 0) + (d.payments_arr || 0);

    // AEs = members who own at least one deal
    const aeIds = [...new Set(deals.map(d => d.owner_id).filter(Boolean))];
    const aes = members.filter(m => aeIds.includes(m.id));
    const list = (aes.length ? aes : members);

    const rows = list.map(m => {
      const wonThisMonth = deals.filter(d =>
        d.owner_id === m.id && d.stage === 'closed_won' && d.closed_at && new Date(d.closed_at).getTime() >= monthStart);
      // ARR and commission are per-currency. The quota is a £ target, so the
      // attainment bar counts £ ARR only — USD shows beside it, no invented FX.
      const arrClosed = sumByCurrency(wonThisMonth, dealArr);
      const attainment = MONTHLY_ARR_QUOTA ? (arrClosed.GBP || 0) / MONTHLY_ARR_QUOTA : 0;
      const commission = { GBP: (arrClosed.GBP || 0) * COMMISSION_RATE, USD: (arrClosed.USD || 0) * COMMISSION_RATE };

      const myActs = activities.filter(a => a.actor_id === m.id);
      const actsToday = myActs.filter(a => new Date(a.occurred_at).getTime() >= todayStart).length;
      const actsWeek = myActs.filter(a => new Date(a.occurred_at).getTime() >= weekStart).length;
      const onsiteWeek = myActs.filter(a => a.type === 'meeting' && new Date(a.occurred_at).getTime() >= weekStart).length;

      const myHist = stageHistory.filter(h => h.object_type === 'deal' && h.changed_by === m.id && h.changed_at && new Date(h.changed_at).getTime() >= weekStart);
      // Demo is one stage now: moving into it is a demo booked, moving on from it
      // (anything but Lost) is a demo run. The old keys still count for older history.
      const demosScheduled = myHist.filter(h => h.to_stage === 'demo' || h.to_stage === 'demo_booked').length;
      const demosRun = myHist.filter(h => (h.from_stage === 'demo' && h.to_stage !== 'closed_lost') || h.to_stage === 'demo_done').length;

      return { id: m.id, name: ownerName(m.id), arrClosed, attainment, commission, wonCount: wonThisMonth.length, actsToday, actsWeek, onsiteWeek, demosScheduled, demosRun };
    }).sort((a, b) => ((b.arrClosed.GBP || 0) - (a.arrClosed.GBP || 0)) || ((b.arrClosed.USD || 0) - (a.arrClosed.USD || 0)));

    const addSums = (a, b) => ({ GBP: (a.GBP || 0) + (b.GBP || 0), USD: (a.USD || 0) + (b.USD || 0) });
    const teamArr = rows.reduce((s, r) => addSums(s, r.arrClosed), {});
    const teamCommission = rows.reduce((s, r) => addSums(s, r.commission), {});
    const teamQuota = MONTHLY_ARR_QUOTA * rows.length;
    return { rows, teamArr, teamCommission, teamQuota };
  }, [deals, members, activities, stageHistory]);

  // Onboarding metrics
  const obMetrics = useMemo(() => {
    // Board order (OnboardingBoard.STAGES), so the report reads like the board
    // instead of whatever order the rows happened to arrive in.
    const ORDER = ['kickoff','hardware_ordered','hardware_shipped','on_hold','account_menu_config','staff_training','go_live_scheduled','live','handover_to_support'];
    const LABELS = { kickoff:'Kickoff', hardware_ordered:'HW ordered', hardware_shipped:'HW shipped', on_hold:'On hold', account_menu_config:'Config', staff_training:'Training', go_live_scheduled:'Go-live scheduled', live:'Live', handover_to_support:'Handover to support' };
    const byStage = {};
    onboardings.forEach(o => { byStage[o.stage] = (byStage[o.stage] || 0) + 1; });
    const ordered = [...ORDER.filter(k => byStage[k]), ...Object.keys(byStage).filter(k => !ORDER.includes(k))]
      .map(k => [LABELS[k] || k.replace(/_/g, ' '), byStage[k]]);
    // A venue at Handover has GONE live — onboarding is finished and support
    // owns it. Counting only stage==='live' pushed every handed-over venue
    // back into "In progress", so finished jobs read as unfinished.
    const live = onboardings.filter(o => ['live', 'handover_to_support'].includes(o.stage)).length;
    const onHold = onboardings.filter(o => o.stage === 'on_hold').length;
    return { total: onboardings.length, live, onHold, inProgress: onboardings.length - live - onHold, byStage: ordered };
  }, [onboardings]);

  // Support metrics
  const ticketMetrics = useMemo(() => {
    const open = tickets.filter(t => !['resolved','closed'].includes(t.stage));
    const escalated = tickets.filter(t => t.stage === 'escalated');
    const byType = {};
    tickets.forEach(t => { byType[t.ticket_type || 'other'] = (byType[t.ticket_type || 'other'] || 0) + 1; });
    return { total: tickets.length, open: open.length, escalated: escalated.length, resolved: tickets.filter(t => t.stage === 'resolved').length, byType };
  }, [tickets]);

  // Task metrics
  const taskMetrics = useMemo(() => {
    const overdue = tasks.filter(t => t.status !== 'done' && isPastDay(t.due_date));
    const blocked = tasks.filter(t => t.status === 'blocked');
    return { total: tasks.length, done: tasks.filter(t => t.status === 'done').length, overdue: overdue.length, blocked: blocked.length };
  }, [tasks]);

  // Module metrics
  const moduleMetrics = useMemo(() => {
    return modules.map(m => ({
      name: m.name,
      total: locationModules.filter(lm => lm.module_id === m.id).length,
      live: locationModules.filter(lm => lm.module_id === m.id && lm.status === 'live').length,
    }));
  }, [modules, locationModules]);


  // ── Pipeline ──────────────────────────────────────────────────────────────
  // The Sales tab answers "what did we close". This answers "what is in play":
  // every open deal, what stage it sits at, what it is made of, and what it is
  // worth weighted by the stage's own probability. Money rules come from
  // lib/dealValue so this never re-invents what a deal is worth.
  const pipelineMetrics = useMemo(() => {
    const lastMoved = {};
    for (const h of stageHistory || []) {
      if (h.object_type !== 'deal') continue;
      if (!lastMoved[h.object_id] || new Date(h.changed_at) > new Date(lastMoved[h.object_id])) lastMoved[h.object_id] = h.changed_at;
    }
    const cutoff = pipeWindow === 'all' ? null : (() => {
      const d = new Date(); d.setDate(d.getDate() + Number(pipeWindow)); return toDayISO(d);
    })();
    const open = deals.filter(d => OPEN_STAGES.includes(d.stage))
      .filter(d => pipeOwner === 'all' || (pipeOwner === 'none' ? !d.owner_id : d.owner_id === pipeOwner))
      // A window filters on the close date the rep committed to. Deals with no
      // date are always shown: they are the ones that need a date, not hiding.
      .filter(d => !cutoff || !d.expected_close_date || d.expected_close_date <= cutoff);

    // Bucketed by currency. A pound and a dollar are different money, so each
    // field is { GBP, USD } and the renderer prints "£40,000 + $50,000" rather
    // than a single number that is neither.
    const zero = () => ({ oneOff: 0, recurring: 0, total: 0, hardware: 0, services: 0, saas: 0, payments: 0, weighted: 0 });
    const money = (list) => list.reduce((acc, d) => {
      const b = acc[ccyOfDeal(d)];
      b.oneOff += oneOffValue(d); b.recurring += recurringValue(d); b.total += totalValue(d);
      b.hardware += Number(d.hardware_value || 0); b.services += Number(d.services_value || 0);
      b.saas += Number(d.saas_arr || 0); b.payments += Number(d.payments_arr || 0);
      b.weighted += totalValue(d) * (weights[d.stage] ?? 0);
      return acc;
    }, { GBP: zero(), USD: zero() });

    const all = money(open);
    const byStage = OPEN_STAGES.map(stage => {
      const list = open.filter(d => d.stage === stage);
      return { stage, label: DEAL_STAGE_LABELS[stage] || stage, count: list.length, prob: weights[stage] ?? 0, ...money(list) };
    });
    const today = toDayISO();
    const rows = open.map(d => ({
      d,
      company: companies.find(c => c.id === d.company_id)?.name || '',
      oneOff: oneOffValue(d), recurring: recurringValue(d), total: totalValue(d),
      weighted: totalValue(d) * (weights[d.stage] ?? 0),
      late: !!d.expected_close_date && d.expected_close_date < today,
      undated: !d.expected_close_date,
      idleDays: Math.floor((Date.now() - new Date(lastMoved[d.id] || d.updated_at || d.created_at)) / 86400000),
    })).sort((a, b) => (a.d.expected_close_date || '9999').localeCompare(b.d.expected_close_date || '9999') || b.total - a.total);

    return { open, all, byStage, rows, noDate: rows.filter(r => r.undated).length, late: rows.filter(r => r.late).length };
  }, [deals, companies, stageHistory, weights, pipeOwner, pipeWindow]);

  // What the business actually earns, gathered from every source that holds a
  // number, so it does not have to be added up by hand across four screens.
  const money = useMemo(() => {
    const ccyOfDeal = (d) => (d.currency === 'USD' ? 'USD' : 'GBP');
    // A card's currency is the region it was PRICED in. Reading it off the
    // company's country disagreed with every other screen, which uses
    // region_code, the moment anyone set the Costs dropdown by hand.
    const won = deals.filter(d => d.stage === 'closed_won');
    const open = deals.filter(d => OPEN_STAGES.includes(d.stage));
    const sum = (list, f) => list.reduce((t, d) => t + Number(f(d) || 0), 0);
    const card = procAccounts.map(x => ({ ...x, calc: paymentsArrFromRates(x.rates), ccy: ccyOf(x) }));
    // Rate-card margin nobody has put on a deal yet: real money the pipeline
    // misses. Decided by the same attribution the pipeline used, so a card
    // counted on another company's deal can no longer also be called missing.
    const unclaimed = card.filter(x => x.calc.priced && !cardAttribution.placed.has(x.id));
    // Never blend currencies: a pound and a dollar are different money, and we
    // hold no FX rate. Each currency is totalled and shown on its own.
    const used = [...new Set([...deals.map(ccyOfDeal), ...card.filter(x => x.calc.priced).map(x => x.ccy)])];
    // Nothing priced yet still needs a block to say so, in the on-screen currency.
    const per = (used.length ? used : [zeroCcy]).map(ccy => {
      const w = won.filter(d => ccyOfDeal(d) === ccy), o = open.filter(d => ccyOfDeal(d) === ccy);
      const cards = card.filter(x => x.ccy === ccy && x.calc.priced);
      const mine = unclaimed.filter(x => x.ccy === ccy);
      return {
        ccy,
        wonCount: w.length, openCount: o.length,
        wonSaas: sum(w, d => d.saas_arr), wonPayments: sum(w, d => d.payments_arr),
        wonOneOff: sum(w, d => oneOffValue(d)), // same figure as Sales (1 Dec 2026)
        openSaas: sum(o, d => d.saas_arr), openPayments: sum(o, d => d.payments_arr),
        openOneOff: sum(o, d => oneOffValue(d)),
        wonRecurring: sum(w, d => d.saas_arr) + sum(w, d => d.payments_arr),
        openRecurring: sum(o, d => d.saas_arr) + sum(o, d => d.payments_arr),
        weightedRecurring: o.reduce((t, d) => t + (Number(d.saas_arr || 0) + Number(d.payments_arr || 0)) * (weights[d.stage] ?? 0), 0),
        cardArr: cards.reduce((t, x) => t + x.calc.arr, 0), cardAccounts: cards.length,
        unclaimedArr: mine.reduce((t, x) => t + x.calc.arr, 0), unclaimed: mine,
      };
    }).filter(x => x.wonRecurring || x.openRecurring || x.wonOneOff || x.openOneOff || x.cardArr || x.ccy === zeroCcy);
    return { per };
  }, [deals, procAccounts, weights, cardAttribution, zeroCcy]);

  // Pounds only — used by Quota, whose target is one company-wide £ figure by
  // design (there is no currency column to follow). Money that can be either
  // currency goes through byCcy / fmtMoney0.
  const formatCurrency = (v) => fmtMoney0(v, 'GBP');
  // A pipeline field across both buckets, as "£x + $y" or a lone figure; a
  // zero takes zeroCcy so the US view never shows a stray "£0".
  const sums = (gbp, usd) => (!gbp && !usd ? fmtMoney0(0, zeroCcy) : fmtByCurrency({ GBP: gbp, USD: usd }, 0));
  const both = (m, k) => sums(m.GBP?.[k] || 0, m.USD?.[k] || 0);
  // The same for a { GBP, USD } total from sumByCurrency.
  const byCcy = (v) => sums(v?.GBP || 0, v?.USD || 0);
  // Two currencies are two figures, one per line. As a single string,
  // "£81,309 + $19,712" wrapped in every tile with the "+" left hanging and
  // spilled out of every narrow column. A zero takes zeroCcy.
  const moneyParts = (gbp, usd) => {
    const out = [];
    if (gbp) out.push(fmtMoney0(gbp, 'GBP'));
    if (usd) out.push(fmtMoney0(usd, 'USD'));
    return out.length ? out : [fmtMoney0(0, zeroCcy)];
  };
  const partsOf = (m, k) => moneyParts(m.GBP?.[k] || 0, m.USD?.[k] || 0);
  const partsCcy = (v) => moneyParts(v?.GBP || 0, v?.USD || 0);
  // A figure that follows other text: one currency stays on the line as before,
  // two drop onto their own lines underneath, so a UK-only view is unchanged.
  const moneyAfter = (v, cls = '') => {
    const parts = partsCcy(v);
    return parts.length > 1
      ? <span className={`block ${cls}`}><MoneyLines parts={parts} /></span>
      : <> · <span className={cls}>{parts[0]}</span></>;
  };

  const label = "text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim";
  const tabBtn = (t, lbl) => (
    <button onClick={() => setTab(t)}
      className={`px-3 py-1.5 text-xs font-medium rounded transition ${tab === t ? 'bg-card text-paper' : 'text-muted hover:text-paper'}`}>{lbl}</button>
  );

  if (loading) return <div className="h-full flex items-center justify-center text-dim text-sm">Loading reports...</div>;

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 py-4 border-b border-bdr flex items-center gap-4 flex-wrap">
        <div>
          <div className="text-lg font-bold text-paper">Reporting</div>
          <div className="text-[10px] text-dim font-mono uppercase tracking-[0.18em]">Cross-system dashboards</div>
        </div>
        {/* The UK and US books are different money. Pick one and every tab is that
            region alone; pick both and anything that is money shows per currency. */}
        <div className="ml-auto flex items-center gap-1 p-1 rounded-xl bg-card border border-bdr">
          {[['UK', `United Kingdom · £`], ['US', `United States · $`], ['all', 'Both']].map(([k, lbl]) => (
            <button key={k} onClick={() => setRegion(k)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition ${region === k ? 'bg-paper text-card' : 'text-muted hover:text-paper'}`}>
              {lbl}{k !== 'all' && <span className="ml-1.5 font-mono text-[10px] opacity-70">{scope.counts[k]}</span>}
            </button>
          ))}
        </div>
        {region === 'all' && <div className="w-full text-[11px] text-dim -mt-1">Showing both regions. Money is totalled per currency and never converted, so pounds and dollars show as two figures, one under the other.</div>}
      </div>

      <div className="px-6 py-2 border-b border-bdr flex gap-1 overflow-x-auto">
        {tabBtn('money', 'What we make')}
        {tabBtn('cards', 'Card processing')}
        {tabBtn('leads', 'Leads')}
        {tabBtn('pipeline', 'Pipeline')}
        {tabBtn('sales', 'Sales')}
        {tabBtn('quota', 'Quota & Commission')}
        {tabBtn('onboarding', 'Onboarding')}
        {tabBtn('support', 'Support')}
        {tabBtn('tasks', 'Tasks')}
        {tabBtn('modules', 'Modules')}
        {tabBtn('customers', 'Customers')}
        {tabBtn('volume', 'Venue takings')}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-5xl space-y-6">

          {tab === 'leads' && (
            <>
              <div className="flex items-center gap-1">
                {[7, 30, 90].map(d => (
                  <button key={d} onClick={() => setLeadDays(d)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-xl transition ${leadDays === d ? 'bg-ember text-white' : 'bg-card text-muted hover:text-paper'}`}>
                    {d} days
                  </button>
                ))}
                <span className="ml-auto text-[10px] text-dim">Stale = open lead untouched {LEAD_STALE_DAYS}+ days</span>
              </div>

              <div className="grid grid-cols-4 gap-3">
                <MetricCard label="New leads" value={leadMetrics.newCount} />
                <MetricCard label="Working (Att/MQL)" value={leadMetrics.engaged} color="text-orange-600" />
                <MetricCard label="Qualified (SQL+)" value={leadMetrics.qualified} color="text-emerald-600" />
                <MetricCard label="Disqualified" value={leadMetrics.disqualified} color="text-red-600" />
              </div>
              <div className="grid grid-cols-4 gap-3">
                <MetricCard label="Conversion" value={`${leadMetrics.conv}%`} sub="new → qualified" />
                <MetricCard label="Avg days to qualify" value={leadMetrics.avgToQualify != null ? leadMetrics.avgToQualify.toFixed(1) : '--'} />
                <MetricCard label="Open leads" value={leadMetrics.openCount} />
                <MetricCard label="Stale now" value={leadMetrics.staleLeads.length} color={leadMetrics.staleLeads.length ? 'text-red-600' : 'text-emerald-600'} />
              </div>

              <div className="glass-card rounded-2xl p-4">
                <div className={label + ' mb-3'}>New leads per week</div>
                <div className="flex items-end gap-2 h-28">
                  {leadMetrics.weeks.map((w, i) => (
                    <div key={i} className="flex-1 flex flex-col items-center gap-1">
                      <span className="text-[10px] font-mono text-muted">{w.n || ''}</span>
                      <div className="w-full bg-ember/80 rounded-t" style={{ height: `${Math.round((w.n / Math.max(1, ...leadMetrics.weeks.map(w => w.n))) * 88)}px` }} />
                      <span className="text-[9px] text-dim whitespace-nowrap">{w.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="glass-card rounded-2xl p-4">
                  <div className={label + ' mb-3'}>Leads by source ({leadDays}d)</div>
                  {Object.entries(leadMetrics.bySource).sort((a, b) => b[1].count - a[1].count).map(([s, d]) => (
                    <div key={s} className="flex items-center gap-3 py-1.5">
                      <span className="text-xs text-paper w-28 truncate">{s}</span>
                      <div className="flex-1 h-2 bg-ink rounded-full overflow-hidden">
                        <div className="h-full bg-ember rounded-full" style={{ width: `${Math.round((d.count / Math.max(1, leadMetrics.newCount)) * 100)}%` }} />
                      </div>
                      <span className="text-xs font-mono text-ember w-8 text-right">{d.count}</span>
                      <span className="text-[10px] font-mono text-emerald-600 w-14 text-right">{d.count ? Math.round((d.qualified / d.count) * 100) : 0}% qual</span>
                    </div>
                  ))}
                  {Object.keys(leadMetrics.bySource).length === 0 && <div className="text-xs text-dim italic py-2">No new leads in this period.</div>}
                </div>
                <div className="glass-card rounded-2xl p-4">
                  <div className={label + ' mb-3'}>Leads by owner ({leadDays}d)</div>
                  <div className="flex text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim pb-1">
                    <span className="flex-1">Owner</span><span className="w-10 text-right">New</span><span className="w-10 text-right">Qual</span><span className="w-10 text-right">Stale</span>
                  </div>
                  {Object.entries(leadMetrics.byOwner).sort((a, b) => b[1].count - a[1].count).map(([n, d]) => (
                    <div key={n} className="flex py-1 text-xs border-t border-bdr">
                      <span className="flex-1 text-paper truncate">{n}</span>
                      <span className="w-10 text-right font-mono text-paper">{d.count}</span>
                      <span className="w-10 text-right font-mono text-emerald-600">{d.qualified}</span>
                      <span className={`w-10 text-right font-mono ${d.stale ? 'text-red-600' : 'text-dim'}`}>{d.stale}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="glass-card rounded-2xl overflow-hidden">
                <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
                  <div className={label}>Stale leads: need a touch</div>
                  <span className="ml-auto text-[10px] text-dim">{leadMetrics.staleLeads.length} open leads untouched {LEAD_STALE_DAYS}+ days</span>
                </div>
                <div className="p-2">
                  {leadMetrics.staleLeads.slice(0, 12).map(l => (
                    <div key={l.id} className="flex items-center gap-3 px-2 py-1.5 border-b border-bdr last:border-b-0 text-xs">
                      <span className="flex-1 text-paper truncate">{l.name}</span>
                      <span className="text-muted w-24 truncate">{ownerName(l.owner_id) || 'Unassigned'}</span>
                      <span className="text-muted w-20 capitalize">{(l.stage || '').replace(/_/g, ' ')}</span>
                      <span className="text-red-600 font-mono w-12 text-right">{l.staleDays}d</span>
                    </div>
                  ))}
                  {leadMetrics.staleLeads.length === 0 && <div className="text-xs text-dim italic py-3 text-center">Nothing stale: every lead is being worked. 🎉</div>}
                </div>
              </div>

              <button onClick={() => exportCSV(
                ['Name', 'Stage', 'Source', 'Owner', 'Created', 'Last touched', 'Days since touch'],
                leads.map(l => [l.name, l.stage, l.source, ownerName(l.owner_id), l.created_at, l.updated_at, Math.floor((Date.now() - new Date(l.updated_at || l.created_at).getTime()) / 86400000)]),
                'leads-export.csv'
              )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export leads CSV</button>
            </>
          )}


          {tab === 'money' && (
            <div className="space-y-6">
              {money.per.map(m => {
                const fmt = (v) => fmtMoney0(v, m.ccy);   // symbol and locale both follow the block's currency
                return (
                  <div key={m.ccy} className="space-y-4">
                    {money.per.length > 1 && (
                      <div className="flex items-baseline gap-2">
                        <span className="text-sm font-bold text-paper">{m.ccy === 'USD' ? 'United States' : 'United Kingdom'}</span>
                        <span className="text-[11px] text-dim">{m.ccy} · shown on its own, never converted</span>
                      </div>
                    )}
                    <div className="grid grid-cols-4 gap-4">
                      <MetricCard label="Recurring, won" value={fmt(m.wonRecurring)} sub={`${m.wonCount} closed deal${m.wonCount === 1 ? '' : 's'}`} color="text-emerald-600" />
                      <MetricCard label="Recurring, in play" value={fmt(m.openRecurring)} sub={`${fmt(m.weightedRecurring)} weighted`} />
                      <MetricCard label="Card margin on the books" value={fmt(m.cardArr)} sub={`${m.cardAccounts} priced rate card${m.cardAccounts === 1 ? '' : 's'}`} color="text-amber-600" />
                      <MetricCard label="One-off in play" value={fmt(m.openOneOff)} sub={`${fmt(m.wonOneOff)} already won`} />
                    </div>

                    {m.unclaimedArr > 0 && (
                      <div className="glass-card rounded-2xl p-4 border" style={{ borderColor: 'rgb(var(--c-amber) / .35)', background: 'rgb(var(--c-amber) / .06)' }}>
                        <div className="flex items-baseline gap-3 flex-wrap">
                          <span className="text-sm font-bold" style={{ color: 'rgb(var(--c-amber-deep))' }}>{fmt(m.unclaimedArr)} of card margin is not counted on any deal</span>
                          <span className="text-xs text-muted">{m.unclaimed.map(x => x.label || companies.find(c => c.id === x.company_id)?.name || 'Rate card').join(', ')}</span>
                        </div>
                        <div className="text-[11px] text-dim mt-1">
                          These rate cards are priced, so we know what they earn. One rate card usually covers several deals for the same customer,
                          so it is counted once here per customer rather than added to every deal. To put it on a specific deal, open that deal and
                          use “Payments ARR from the rate card”, or mark its quote won.
                        </div>
                      </div>
                    )}

                    <div className="glass-card rounded-2xl p-5">
                      <div className="text-[9px] font-mono uppercase tracking-[0.18em] text-dim mb-3">Where it comes from</div>
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-[10px] font-mono uppercase tracking-[0.18em] text-dim">
                            <th className="text-left font-medium pb-2">What we sell</th>
                            <th className="text-right font-medium pb-2">Signed</th>
                            <th className="text-right font-medium pb-2">Still open</th>
                            <th className="text-right font-medium pb-2">Counted</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[
                            ['Software subscriptions', m.wonSaas, m.openSaas, 'per year'],
                            ['Card processing profit (from deals)', m.wonPayments, m.openPayments, 'per year'],
                            ['Card processing profit (from card rates)', null, m.cardArr, 'per year'],
                            ['Hardware and set up', m.wonOneOff, m.openOneOff, 'once'],
                          ].map(([l, w, o, kind]) => (
                            <tr key={l} className="border-t border-bdr">
                              <td className="py-2 text-paper">{l}</td>
                              <td className="py-2 text-right font-mono text-paper">{w == null ? '' : fmt(w)}</td>
                              <td className="py-2 text-right font-mono text-muted">{fmt(o)}</td>
                              <td className="py-2 text-right text-[11px] text-dim">{kind}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <div className="text-[11px] text-dim mt-3">
                        These are <b>estimates from deals</b>, not money received: see <b>Card processing</b> for real card figures from Adyen.
                        Software and card processing are shown as a year's worth. Card processing margin is what the site pays us for card payments
                        less what they cost us. The two card lines are two ways of estimating the same thing, so never add them together.
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {tab === 'pipeline' && (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <SearchSelect value={pipeOwner} onChange={e => setPipeOwner(e.target.value)}
                  className="px-3 py-1.5 text-xs bg-card border border-bdr rounded-xl text-paper">
                  <option value="all">Everyone</option>
                  {members.map(m => <option key={m.id} value={m.id}>{ownerName(m.id)}</option>)}
                  <option value="none">Unassigned</option>
                </SearchSelect>
                {[['30', 'Closing in 30 days'], ['90', 'Closing in 90 days'], ['all', 'All open']].map(([k, l]) => (
                  <button key={k} onClick={() => setPipeWindow(k)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-xl transition ${pipeWindow === k ? 'bg-ember text-white' : 'bg-card text-muted hover:text-paper'}`}>{l}</button>
                ))}
                <span className="ml-auto text-[10px] text-dim">Weighted uses each stage&rsquo;s own probability</span>
              </div>

              <div className="grid grid-cols-4 gap-3">
                <MetricCard label="Open deals" value={pipelineMetrics.open.length} sub={`${pipelineMetrics.late} past their close date`} color={pipelineMetrics.late ? 'text-red-600' : 'text-paper'} />
                <MetricCard label="Pipeline value" money={partsOf(pipelineMetrics.all, 'total')} sub="one-off + ARR" />
                <MetricCard label="Weighted" money={partsOf(pipelineMetrics.all, 'weighted')} sub="by stage probability" color="text-emerald-600" />
                <MetricCard label="Recurring in play" money={partsOf(pipelineMetrics.all, 'recurring')} sub="SaaS + payments ARR" />
              </div>

              <div className="glass-card rounded-2xl p-4">
                <div className={label + ' mb-3'}>What the pipeline is made of</div>
                <div className="grid grid-cols-4 gap-3">
                  {[['Hardware', 'hardware'], ['Services', 'services'], ['SaaS ARR', 'saas'], ['Payments ARR', 'payments']].map(([l, k]) => (
                    // Every cell has the same shape, so the four bars sit on one line
                    // whatever the figures: the value takes the spare height.
                    <div key={l} className="flex flex-col">
                      <div className="text-[10px] text-dim uppercase tracking-wide">{l}</div>
                      <div className="flex-1 text-lg font-bold text-paper tabular-nums leading-tight mt-0.5">
                        <MoneyLines parts={partsOf(pipelineMetrics.all, k)} />
                      </div>
                      <div className="mt-2">
                        <ShareBars part={{ GBP: pipelineMetrics.all.GBP[k], USD: pipelineMetrics.all.USD[k] }} whole={{ GBP: pipelineMetrics.all.GBP.total, USD: pipelineMetrics.all.USD.total }} />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="text-[10px] text-dim mt-3">
                  Hardware and services are one-off. SaaS and payments are annual recurring, counted once at their yearly rate.
                  {/* Was a caption inside the Payments cell, which pushed its bar below the other three. */}
                  {deals.some(d => d.payments_from_card) && ' Payments ARR includes rate cards, counted once per customer.'}
                </div>
              </div>

              <div className="glass-card rounded-2xl overflow-hidden">
                <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
                  <div className={label}>By stage</div>
                  <span className="ml-auto text-[10px] text-dim">count · value · weighted</span>
                </div>
                {pipelineMetrics.byStage.map(s => (
                  <div key={s.stage} className="px-4 py-2.5 border-b border-bdr last:border-b-0 flex items-center gap-3 text-sm">
                    <span className="w-32 shrink-0 text-paper truncate">{s.label}</span>
                    <span className="w-8 shrink-0 text-right font-mono text-xs text-muted">{s.count}</span>
                    <div className="flex-1">
                      <ShareBars part={{ GBP: s.GBP.total, USD: s.USD.total }} whole={{ GBP: pipelineMetrics.all.GBP.total, USD: pipelineMetrics.all.USD.total }} className="h-[6px]" />
                    </div>
                    <span className="w-10 shrink-0 text-right font-mono text-[10px] text-dim">{Math.round(s.prob * 100)}%</span>
                    <span className="w-24 shrink-0 text-right tabular-nums text-paper leading-tight"><MoneyLines parts={partsOf(s, 'total')} /></span>
                    <span className="w-24 shrink-0 text-right tabular-nums text-emerald-600 leading-tight"><MoneyLines parts={partsOf(s, 'weighted')} /></span>
                  </div>
                ))}
                {pipelineMetrics.open.length === 0 && <div className="px-4 py-8 text-center text-dim text-sm italic">Nothing open in this view.</div>}
              </div>

              <div className="glass-card rounded-2xl overflow-hidden">
                <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
                  <div className={label}>Every open deal</div>
                  <span className="text-xs text-dim font-mono">({pipelineMetrics.rows.length})</span>
                  {pipelineMetrics.noDate > 0 && <span className="ml-auto text-[10px] text-amber-600">{pipelineMetrics.noDate} with no close date</span>}
                </div>
                <div className="px-4 py-2 border-b border-bdr grid grid-cols-[minmax(0,2fr)_110px_88px_88px_92px_84px_60px] gap-2 text-[9px] font-mono font-bold uppercase tracking-[0.18em] text-dim">
                  <div>Deal</div><div>Stage</div><div className="text-right">One-off</div><div className="text-right">ARR</div>
                  <div className="text-right">Close</div><div>Owner</div><div className="text-right">Idle</div>
                </div>
                {pipelineMetrics.rows.map(r => (
                  <div key={r.d.id} onClick={() => onNavigate?.('deal', r.d.id)}
                    className="px-4 py-2.5 border-b border-bdr last:border-b-0 grid grid-cols-[minmax(0,2fr)_110px_88px_88px_92px_84px_60px] gap-2 items-center text-sm hover:bg-card/50 cursor-pointer">
                    <div className="min-w-0">
                      <div className="text-paper truncate">{r.company || r.d.name}</div>
                      {r.company && <div className="text-[11px] text-dim truncate">{r.d.name}</div>}
                    </div>
                    <div className="text-xs text-muted truncate">{DEAL_STAGE_LABELS[r.d.stage] || r.d.stage}</div>
                    <div className="text-right tabular-nums text-xs text-paper">{r.oneOff ? fmtMoney0(r.oneOff, ccyOfDeal(r.d)) : '—'}</div>
                    <div className="text-right tabular-nums text-xs text-paper">{r.recurring ? fmtMoney0(r.recurring, ccyOfDeal(r.d)) : '—'}</div>
                    <div className={`text-right text-xs tabular-nums ${r.late ? 'text-red-600 font-semibold' : r.undated ? 'text-amber-600' : 'text-muted'}`}>
                      {r.undated ? 'no date' : new Date(r.d.expected_close_date + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                    </div>
                    <div className="text-xs text-muted truncate">{ownerName(r.d.owner_id) || 'Unassigned'}</div>
                    <div className={`text-right text-xs font-mono ${r.idleDays >= 30 ? 'text-red-600' : r.idleDays >= 14 ? 'text-amber-600' : 'text-dim'}`}>{r.idleDays}d</div>
                  </div>
                ))}
                {pipelineMetrics.rows.length === 0 && <div className="px-4 py-8 text-center text-dim text-sm italic">Nothing open in this view.</div>}
              </div>

              <button onClick={() => exportCSV(
                ['Deal', 'Company', 'Currency', 'Stage', 'Probability', 'Hardware', 'Services', 'SaaS ARR', 'Payments ARR', 'One-off', 'Recurring ARR', 'Total', 'Weighted', 'Expected close', 'Owner', 'Days idle'],
                // Currency travels with each row: a spreadsheet that sums this column
                // across regions is the user's choice, not a number we handed them.
                pipelineMetrics.rows.map(r => [r.d.name, r.company, ccyOfDeal(r.d), DEAL_STAGE_LABELS[r.d.stage] || r.d.stage, weights[r.d.stage] ?? 0,
                  r.d.hardware_value || 0, r.d.services_value || 0, r.d.saas_arr || 0, r.d.payments_arr || 0,
                  r.oneOff, r.recurring, r.total, Math.round(r.weighted), r.d.expected_close_date || '', ownerName(r.d.owner_id) || 'Unassigned', r.idleDays]),
                'pipeline-export.csv'
              )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export pipeline CSV</button>
            </>
          )}

          {tab === 'sales' && (
            <>
              {/* Range: close rate means nothing without a window */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {[[30,'30 days'],[90,'90 days'],[365,'12 months'],[0,'All time']].map(([d, l]) => (
                  <button key={d} onClick={() => setDealDays(d)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg transition ${dealDays === d ? 'bg-ember text-white' : 'bg-card text-muted hover:text-paper'}`}>{l}</button>
                ))}
                <span className="text-[10px] text-dim ml-auto">Closed deals in this window · pipeline is always current</span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <MetricCard label="Won" value={salesMetrics.won} sub={<MoneyLines parts={partsCcy(salesMetrics.wonValue)} />} color="text-emerald-600" />
                <MetricCard label="Close rate" value={`${salesMetrics.winRate}%`} sub={`${salesMetrics.won} won · ${salesMetrics.lost} lost`} />
                <MetricCard label="One-off revenue" money={partsCcy(salesMetrics.wonOneOff)} sub={'\u00A0'}
                  color={(salesMetrics.wonOneOff.GBP || salesMetrics.wonOneOff.USD) ? 'text-emerald-600' : 'text-dim'} />
                <MetricCard label="Recurring (ARR)" money={partsCcy(salesMetrics.wonRecurring)} sub={'\u00A0'}
                  color={(salesMetrics.wonRecurring.GBP || salesMetrics.wonRecurring.USD) ? 'text-ember' : 'text-dim'} />
                <MetricCard label="Avg deal" money={partsCcy(salesMetrics.avgDeal)} sub={'\u00A0'} />
                {/* "0" here looked like a bug. Under a day is a real answer for
                    passed-in deals logged the day they sign — say it in words. */}
                <MetricCard
                  label="Avg time to close"
                  value={salesMetrics.avgDays == null ? '—' : salesMetrics.avgDays < 1 ? 'Same day' : `${salesMetrics.avgDays}d`}
                  sub={salesMetrics.avgDays == null ? 'needs closed dates' : '\u00A0'} />
              </div>

              {/* Monthly won trend — the shape of the year at a glance */}
              <div className="glass-card rounded-2xl p-4">
                <div className={label + ' mb-3'}>Won by month (12 months)</div>
                <div className="flex items-end gap-1.5">
                  {(() => {
                    // Bars scale by the larger single-currency figure — a visual
                    // yardstick only, never a cross-currency sum.
                    const magOf = (v) => Math.max(v.GBP || 0, v.USD || 0);
                    const max = Math.max(1, ...salesMetrics.months.map(m => magOf(m.value)));
                    return salesMetrics.months.map(m => (
                      <div key={m.key} className="flex-1 min-w-0 flex flex-col items-center justify-end" title={`${m.label}: ${m.count} won, ${byCcy(m.value)}`}>
                        {magOf(m.value) > 0 && <div className="text-[9px] font-mono text-emerald-600 leading-tight text-center"><MoneyLines parts={partsCcy(m.value)} /></div>}
                        {m.count > 0 && <div className="text-[9px] font-mono text-dim">{m.count} won</div>}
                        <div className="w-full flex items-end justify-center border-b border-bdr" style={{ height: 96 }}>
                          <div className={`w-3/4 rounded-t ${magOf(m.value) > 0 ? 'bg-emerald-500/70' : 'bg-card'}`}
                            style={{ height: `${magOf(m.value) > 0 ? Math.max(6, Math.round((magOf(m.value) / max) * 92)) : 2}px` }} />
                        </div>
                        <div className="text-[9px] font-mono text-dim mt-1">{m.label}</div>
                      </div>
                    ));
                  })()}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                {/* THE question: how do deals arrive, and how well does each close */}
                <div className="glass-card rounded-2xl p-4">
                  <div className={label + ' mb-1'}>How deals arrive</div>
                  <div className="text-[10px] text-dim mb-3">Detected from the data: a deal a lead points at came through the funnel; the rest were passed in to close.</div>
                  {Object.entries(salesMetrics.byChannel).map(([k, v]) => {
                    const closed = v.won + v.lost;
                    const rate = closed ? Math.round((v.won / closed) * 100) : null;
                    return (
                      <div key={k} className="py-2 border-b border-bdr last:border-0">
                        <div className="flex justify-between text-xs">
                          <span className="text-paper font-medium">{k}</span>
                          <span className="text-emerald-600 font-mono text-right leading-tight"><MoneyLines parts={partsCcy(v.value)} /></span>
                        </div>
                        <div className="flex justify-between text-[11px] text-muted mt-0.5">
                          <span>{v.won} won · {v.lost} lost{v.open ? ` · ${v.open} open` : ''}</span>
                          <span className="font-mono">{rate == null ? '—' : `${rate}% close`}</span>
                        </div>
                      </div>
                    );
                  })}
                  {Object.keys(salesMetrics.byChannel).length === 0 && <div className="text-xs text-dim italic py-2">No closed deals in this window.</div>}
                </div>

                <div className="glass-card rounded-2xl p-4">
                  <div className={label + ' mb-3'}>By owner (closed in window)</div>
                  {Object.entries(salesMetrics.byOwner).sort((a, b) => ((b[1].value.GBP || 0) - (a[1].value.GBP || 0)) || ((b[1].value.USD || 0) - (a[1].value.USD || 0))).map(([k, v]) => {
                    const closed = v.won + v.lost;
                    return (
                      <div key={k} className="flex justify-between py-1.5 text-xs border-b border-bdr last:border-0">
                        <span className="text-paper">{k}</span>
                        <span className="text-muted text-right leading-tight">{v.won}/{closed} won{moneyAfter(v.value, 'text-emerald-600 font-mono')}</span>
                      </div>
                    );
                  })}
                  {Object.keys(salesMetrics.byOwner).length === 0 && <div className="text-xs text-dim italic py-2">No closed deals in this window.</div>}
                </div>

                <div className="glass-card rounded-2xl p-4">
                  <div className={label + ' mb-3'}>By source</div>
                  {Object.entries(salesMetrics.bySource).sort((a, b) => (b[1].won + b[1].lost) - (a[1].won + a[1].lost)).map(([k, v]) => {
                    const closed = v.won + v.lost;
                    const rate = closed ? Math.round((v.won / closed) * 100) : 0;
                    return (
                      <div key={k} className="flex justify-between py-1.5 text-xs border-b border-bdr last:border-0">
                        <span className="text-paper">{k}</span>
                        <span className="text-muted font-mono text-right leading-tight">{rate}%{moneyAfter(v.value)}</span>
                      </div>
                    );
                  })}
                </div>

                <div className="glass-card rounded-2xl p-4">
                  <div className={label + ' mb-3'}>Why deals were lost</div>
                  {Object.entries(salesMetrics.lostReasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                    <div key={k} className="flex justify-between py-1.5 text-xs border-b border-bdr last:border-0">
                      <span className="text-paper">{k}</span><span className="text-red-600 font-mono">{v}</span>
                    </div>
                  ))}
                  {Object.keys(salesMetrics.lostReasons).length === 0 && <div className="text-xs text-dim italic py-2">Nothing lost in this window.</div>}
                </div>
              </div>

              {/* Open pipeline, valued — what's coming, next to what closed */}
              <div className="glass-card rounded-2xl p-4">
                <div className={label + ' mb-3'}>Open deals: {salesMetrics.pipeline} · {byCcy(salesMetrics.pipelineValue)}</div>
                {Object.entries(salesMetrics.byStage).map(([k, v]) => (
                  <div key={k} className="flex justify-between py-1 text-xs">
                    <span className="text-paper">{k.replace(/_/g, ' ')}</span>
                    <span className="text-muted font-mono text-right leading-tight">{v.count}{moneyAfter(v.value)}</span>
                  </div>
                ))}
              </div>

              <button onClick={() => exportCSV(
                ['Name','Company','Stage','Channel','Source','Currency','One-off','Recurring ARR','Total','Owner','Created','Closed'],
                deals.map(d => [d.name, companies.find(c => c.id === d.company_id)?.name, d.stage,
                  salesMetrics.channelOf(d), d.source, d.currency || 'GBP',
                  oneOffValue(d), recurringValue(d),
                  totalValue(d), ownerName(d.owner_id), d.created_at, d.closed_at]),
                'deals-export.csv'
              )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export deals CSV</button>
            </>
          )}

          {tab === 'quota' && (
            <>
              <div className="grid grid-cols-4 gap-3">
                <MetricCard label="Team ARR (this month)" money={partsCcy(quotaMetrics.teamArr)} color="text-emerald-600" />
                <MetricCard label="Team Quota" value={formatCurrency(quotaMetrics.teamQuota)} />
                <MetricCard label="Attainment" value={`${quotaMetrics.teamQuota ? Math.round(((quotaMetrics.teamArr.GBP || 0) / quotaMetrics.teamQuota) * 100) : 0}%`} />
                <MetricCard label="Commission (10%)" money={partsCcy(quotaMetrics.teamCommission)} color="text-ember" />
              </div>

              <div className="glass-card rounded-2xl overflow-hidden">
                <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
                  <div className={label}>Per rep: quota and commission (this month)</div>
                  <div className="ml-auto text-[10px] text-dim">Target {formatCurrency(MONTHLY_ARR_QUOTA)} ARR / mo · 10% commission</div>
                </div>
                <div className="p-2">
                  <table className="w-full">
                    <thead>
                      <tr className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim">
                        <th className="px-3 py-2 text-left">Rep</th>
                        <th className="px-3 py-2 text-right">Won</th>
                        <th className="px-3 py-2 text-right">ARR closed</th>
                        <th className="px-3 py-2 text-left">Attainment</th>
                        <th className="px-3 py-2 text-right">Commission</th>
                      </tr>
                    </thead>
                    <tbody>
                      {quotaMetrics.rows.map(r => (
                        <tr key={r.id} className="border-t border-bdr">
                          <td className="px-3 py-2 text-sm text-paper">{r.name}</td>
                          <td className="px-3 py-2 text-xs text-muted text-right">{r.wonCount}</td>
                          <td className="px-3 py-2 text-sm text-emerald-600 font-mono text-right leading-tight"><MoneyLines parts={partsCcy(r.arrClosed)} /></td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-2">
                              <div className="flex-1 h-2 bg-ink rounded-full overflow-hidden min-w-[60px]">
                                <div className={`h-full rounded-full ${r.attainment >= 1 ? 'bg-emerald-500' : 'bg-ember'}`} style={{ width: `${Math.min(100, Math.round(r.attainment * 100))}%` }} />
                              </div>
                              <span className={`text-xs font-mono w-10 text-right ${r.attainment >= 1 ? 'text-emerald-600 font-bold' : 'text-muted'}`}>{Math.round(r.attainment * 100)}%</span>
                            </div>
                          </td>
                          <td className="px-3 py-2 text-sm text-ember font-mono text-right leading-tight"><MoneyLines parts={partsCcy(r.commission).map((x, i, a) => (i === a.length - 1 && r.attainment >= 1 ? `${x} ✓` : x))} /></td>
                        </tr>
                      ))}
                      {quotaMetrics.rows.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-dim text-sm">No sales reps with deals yet.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="glass-card rounded-2xl overflow-hidden">
                <div className="px-4 py-3 border-b border-bdr flex items-center gap-2">
                  <div className={label}>Activity goals</div>
                  <div className="ml-auto text-[10px] text-dim">{GOAL_ACTIVITIES_DAY}/day · {GOAL_ACTIVITIES_WEEK}/wk · {GOAL_DEMOS_SCHEDULED_WEEK} demos booked · {GOAL_DEMOS_RUN_WEEK} run · {GOAL_ONSITE_WEEK} onsite</div>
                </div>
                <div className="p-2">
                  <table className="w-full">
                    <thead>
                      <tr className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-dim">
                        <th className="px-3 py-2 text-left">Rep</th>
                        <th className="px-3 py-2 text-center">Today</th>
                        <th className="px-3 py-2 text-center">This week</th>
                        <th className="px-3 py-2 text-center">Demos booked</th>
                        <th className="px-3 py-2 text-center">Demos run</th>
                        <th className="px-3 py-2 text-center">Onsite</th>
                      </tr>
                    </thead>
                    <tbody>
                      {quotaMetrics.rows.map(r => (
                        <tr key={r.id} className="border-t border-bdr">
                          <td className="px-3 py-2 text-sm text-paper">{r.name}</td>
                          <GoalCell value={r.actsToday} goal={GOAL_ACTIVITIES_DAY} />
                          <GoalCell value={r.actsWeek} goal={GOAL_ACTIVITIES_WEEK} />
                          <GoalCell value={r.demosScheduled} goal={GOAL_DEMOS_SCHEDULED_WEEK} />
                          <GoalCell value={r.demosRun} goal={GOAL_DEMOS_RUN_WEEK} />
                          <GoalCell value={r.onsiteWeek} goal={GOAL_ONSITE_WEEK} />
                        </tr>
                      ))}
                      {quotaMetrics.rows.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-dim text-sm">No activity yet.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>

              <button onClick={() => exportCSV(
                ['Rep','Won','Currency','ARR closed','Quota','Attainment %','Commission','Activities (wk)','Demos booked (wk)','Demos run (wk)','Onsite (wk)'],
                quotaMetrics.rows.flatMap(r => {
                  const base = [r.name, r.wonCount, 'GBP', r.arrClosed.GBP || 0, MONTHLY_ARR_QUOTA, Math.round(r.attainment*100), Math.round(r.commission.GBP || 0), r.actsWeek, r.demosScheduled, r.demosRun, r.onsiteWeek];
                  return (r.arrClosed.USD || 0) > 0
                    ? [base, [r.name, '', 'USD', r.arrClosed.USD, '', '', Math.round(r.commission.USD || 0), '', '', '', '']]
                    : [base];
                }),
                'quota-commission.csv'
              )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export quota CSV</button>
            </>
          )}

          {tab === 'onboarding' && (
            <>
              <div className="grid grid-cols-4 gap-3">
                <MetricCard label="Total" value={obMetrics.total} />
                <MetricCard label="Live (incl. handed over)" value={obMetrics.live} color="text-emerald-600" />
                <MetricCard label="In Progress" value={obMetrics.inProgress} color="text-orange-600" />
                <MetricCard label="On Hold" value={obMetrics.onHold} color="text-amber-600" />
              </div>
              <div className="glass-card rounded-2xl p-4">
                <div className={label + ' mb-3'}>By Stage (board order)</div>
                {obMetrics.byStage.map(([k, v]) => (
                  <div key={k} className="flex justify-between py-1 text-xs"><span className="text-paper">{k}</span><span className="text-ember font-mono">{v}</span></div>
                ))}
              </div>
              <button onClick={() => exportCSV(
                ['Company','Stage','Owner','Created'],
                onboardings.map(o => [companies.find(c=>c.id===o.company_id)?.name, o.stage, ownerName(o.owner_id), o.created_at]),
                'onboardings-export.csv'
              )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export onboardings CSV</button>
            </>
          )}

          {tab === 'support' && (
            <>
              <div className="grid grid-cols-4 gap-3">
                <MetricCard label="Open" value={ticketMetrics.open} />
                <MetricCard label="Escalated" value={ticketMetrics.escalated} color="text-red-600" />
                <MetricCard label="Resolved" value={ticketMetrics.resolved} color="text-emerald-600" />
                <MetricCard label="Total" value={ticketMetrics.total} />
              </div>
              <div className="glass-card rounded-2xl p-4">
                <div className={label + ' mb-3'}>By Type</div>
                {Object.entries(ticketMetrics.byType).map(([k, v]) => (
                  <div key={k} className="flex justify-between py-1 text-xs"><span className="text-paper">{k}</span><span className="text-ember font-mono">{v}</span></div>
                ))}
              </div>
              <button onClick={() => exportCSV(
                ['Subject','Company','Priority','Type','Stage','Owner','Created'],
                tickets.map(t => [t.subject, companies.find(c=>c.id===t.company_id)?.name, t.priority, t.ticket_type, t.stage, ownerName(t.owner_id), t.created_at]),
                'tickets-export.csv'
              )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export tickets CSV</button>
            </>
          )}

          {tab === 'tasks' && (
            <>
              <div className="grid grid-cols-4 gap-3">
                <MetricCard label="Total" value={taskMetrics.total} />
                <MetricCard label="Done" value={taskMetrics.done} color="text-emerald-600" />
                <MetricCard label="Overdue" value={taskMetrics.overdue} color="text-red-600" />
                <MetricCard label="Blocked" value={taskMetrics.blocked} color="text-orange-600" />
              </div>
              <button onClick={() => exportCSV(
                ['Title','Status','Priority','Assignee','Due Date','Project','Created'],
                tasks.map(t => [t.title, t.status, t.priority, ownerName(t.owner_id), t.due_date, t.project_id, t.created_at]),
                'tasks-export.csv'
              )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export tasks CSV</button>
            </>
          )}

          {tab === 'modules' && (
            <>
              <div className="glass-card rounded-2xl p-4">
                <div className={label + ' mb-3'}>Module Attach Rate</div>
                {moduleMetrics.map(m => (
                  <div key={m.name} className="flex items-center gap-3 py-1.5">
                    <span className="text-xs text-paper w-48 truncate">{m.name}</span>
                    <div className="flex-1 h-2 bg-ink rounded-full overflow-hidden">
                      <div className="h-full bg-ember rounded-full" style={{ width: `${locations.length ? (m.live / locations.length) * 100 : 0}%` }} />
                    </div>
                    <span className="text-xs text-ember font-mono w-16 text-right">{m.live}/{locations.length}</span>
                  </div>
                ))}
              </div>
              <button onClick={() => exportCSV(
                ['Module','Total Enabled','Live','Attach Rate'],
                moduleMetrics.map(m => [m.name, m.total, m.live, locations.length ? `${Math.round((m.live/locations.length)*100)}%` : '0%']),
                'modules-export.csv'
              )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export modules CSV</button>
            </>
          )}

          {tab === 'cards' && <CardMoneyTab />}

          {tab === 'volume' && (() => {
            // Volume running through the system: what the venues themselves take,
            // not what we bill them. Best case and likely case sit side by side
            // on purpose — a raw pipeline total flatters early-stage deals, and a
            // weighted one alone hides how much is genuinely in play.
            // Venue turnover is in the venue's currency, which is the deal's, and
            // the deal_trading view carries deals.currency on every row, so each
            // row answers for itself. Total each currency on its own: pipelineTotals
            // is per list, so it is called once per currency and the two are shown
            // side by side, never added.
            const ccyOfTrading = ccyOfDeal;
            const tGBP = pipelineTotals(trading.filter(d => ccyOfTrading(d) === 'GBP'), weights);
            const tUSD = pipelineTotals(trading.filter(d => ccyOfTrading(d) === 'USD'), weights);
            const t = { wonCount: tGBP.wonCount + tUSD.wonCount, openCount: tGBP.openCount + tUSD.openCount,
              wonTransactions: (tGBP.wonTransactions || 0) + (tUSD.wonTransactions || 0), openTransactions: (tGBP.openTransactions || 0) + (tUSD.openTransactions || 0) };
            const pair = (k, mult = 1) => moneyParts((tGBP[k] || 0) * mult, (tUSD[k] || 0) * mult);
            const openTotal = { GBP: tGBP.openRevenue || 0, USD: tUSD.openRevenue || 0 };
            // Stages are ordered by the larger single-currency figure: a sort key
            // only, never a cross-currency sum.
            const byStage = Object.entries(
              trading.filter(d => d.stage !== 'closed_won' && d.stage !== 'closed_lost')
                .reduce((acc, d) => {
                  const k = d.stage || 'unknown';
                  const c = ccyOfTrading(d);
                  acc[k] = acc[k] || { n: 0, rev: { GBP: 0, USD: 0 }, weighted: { GBP: 0, USD: 0 } };
                  acc[k].n += 1;
                  acc[k].rev[c] += Number(d.est_monthly_revenue) || 0;
                  acc[k].weighted[c] += (Number(d.est_monthly_revenue) || 0) * (weights[k] ?? 0);
                  return acc;
                }, {}),
            ).sort((a, b) => Math.max(b[1].rev.GBP, b[1].rev.USD) - Math.max(a[1].rev.GBP, a[1].rev.USD));
            const missing = trading.filter(d => !d.est_monthly_revenue && d.stage !== 'closed_lost');
            const won = trading.filter(d => d.stage === 'closed_won' && d.est_monthly_revenue)
              .sort((a, b) => Number(b.est_monthly_revenue) - Number(a.est_monthly_revenue));

            // Say how many deals each figure is really made of: a deal with no
            // takings figure is counted as a deal but adds nothing, which read as
            // "1 deal won, $0" (Peter, 1 Dec 2026).
            const hasFig = (d) => Number(d.est_monthly_revenue) > 0;
            const wonAll = trading.filter(d => d.stage === 'closed_won');
            const openAll = trading.filter(d => d.stage !== 'closed_won' && d.stage !== 'closed_lost');
            const ofDeals = (list, word) => {
              const n = list.filter(hasFig).length;
              return n === list.length ? `from ${n} ${word} deal${n === 1 ? '' : 's'}` : `from ${n} of ${list.length} ${word} deals (${list.length - n} have no figures yet)`;
            };
            return (
              <div className="space-y-4">
                <div className="text-sm text-muted">What our venues take through their tills each month. This is <b className="text-paper">their</b> money, not ours: it shows how much card volume ServOS will carry.</div>
                <div className="grid grid-cols-4 gap-4">
                  <Stat label="Won venues: takings a month" money={pair('wonRevenue')}
                    sub={<>{ofDeals(wonAll, 'won')}<MoneyLines parts={pair('wonRevenue', 12).map(x => `${x} a year`)} /></>} tone="emerald" />
                  <Stat label="Open deals: takings if all win" money={pair('openRevenue')} sub={ofDeals(openAll, 'open')} />
                  <Stat label="Open deals: likely takings" money={pair('weightedRevenue')} sub="each deal counted by its chance of winning" tone="amber" />
                  <Stat label="Won venues: sales a month" value={(t.wonTransactions || 0).toLocaleString('en-GB')}
                    sub={`plus ${(t.openTransactions || 0).toLocaleString('en-GB')} a month from open deals`} />
                </div>

                <div className="glass-card rounded-2xl overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-bdr flex items-center gap-2">
                    <h3 className="text-[13px] font-bold text-paper">Open deals by stage (venue takings a month)</h3>
                  </div>
                  <div className="divide-y divide-bdr">
                    {byStage.length === 0 && <div className="p-6 text-center text-dim text-sm italic">No open deals with figures.</div>}
                    {byStage.map(([stage, v]) => (
                      <div key={stage} className="px-5 py-3 flex items-center gap-4">
                        <div className="w-44 shrink-0 text-sm text-paper capitalize">{stage.replace(/_/g, ' ')}</div>
                        <div className="text-xs text-dim w-16 shrink-0">{v.n} deal{v.n === 1 ? '' : 's'}</div>
                        <div className="text-[10px] text-dim w-12 shrink-0 tabular-nums">{Math.round((weights[stage] ?? 0) * 100)}%</div>
                        <div className="flex-1">
                          <ShareBars part={v.rev} whole={openTotal} className="h-2" fill="bg-ember/60" trackClass="bg-card" />
                        </div>
                        <div className="w-28 text-right text-sm text-paper tabular-nums shrink-0 leading-tight"><MoneyLines parts={moneyParts(v.rev.GBP, v.rev.USD)} /></div>
                        <div className="w-28 text-right text-sm text-muted tabular-nums shrink-0 leading-tight"><MoneyLines parts={moneyParts(v.weighted.GBP, v.weighted.USD)} /></div>
                      </div>
                    ))}
                  </div>
                  <div className="px-5 py-2 border-t border-bdr flex justify-end gap-4 text-[10px] font-mono uppercase tracking-wider text-dim">
                    <span className="w-28 text-right">if all win</span><span className="w-28 text-right">likely</span>
                  </div>
                </div>

                {missing.length > 0 && (
                  <div className="glass-card rounded-2xl overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-bdr flex items-center gap-2">
                      <h3 className="text-[13px] font-bold text-paper">No figures yet</h3>
                      <span className="text-xs text-dim font-mono">({missing.length})</span>
                      <span className="ml-auto text-[11px] text-dim">add their expected takings on the deal so they count in the totals above</span>
                    </div>
                    <div className="divide-y divide-bdr max-h-64 overflow-y-auto">
                      {missing.map(d => (
                        <div key={d.deal_id} className="px-5 py-2.5 flex items-center gap-3 text-xs">
                          <span className="flex-1 min-w-0 truncate text-paper">{d.name}</span>
                          <span className="text-dim capitalize shrink-0">{(d.stage || '').replace(/_/g, ' ')}</span>
                          <span className="text-dim shrink-0 w-20 text-right">{d.site_count} site{d.site_count === 1 ? '' : 's'}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {won.length > 0 && (
                  <div className="glass-card rounded-2xl overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-bdr flex items-center gap-2">
                      <h3 className="text-[13px] font-bold text-paper">Won venues: takings a month</h3>
                      <span className="text-xs text-dim font-mono">({won.length})</span>
                    </div>
                    <div className="divide-y divide-bdr max-h-80 overflow-y-auto">
                      {won.map(d => (
                        <div key={d.deal_id} className="px-5 py-2.5 flex items-center gap-3 text-xs">
                          <span className="flex-1 min-w-0 truncate text-paper">{d.name}</span>
                          <span className="text-dim shrink-0">{d.site_count} site{d.site_count === 1 ? '' : 's'}</span>
                          <span className="text-muted tabular-nums shrink-0 w-24 text-right">
                            {d.est_avg_transaction ? fmtMoney0(d.est_avg_transaction, ccyOfTrading(d)).replace(/\d[\d,]*$/, Number(d.est_avg_transaction).toFixed(2)) + ' avg' : ''}
                          </span>
                          <span className="text-paper font-semibold tabular-nums shrink-0 w-28 text-right">{fmtMoney0(d.est_monthly_revenue, ccyOfTrading(d))}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {tab === 'customers' && (
            <>
              <div className="grid grid-cols-4 gap-3">
                <MetricCard label="Companies" value={companies.length} />
                <MetricCard label="Locations" value={locations.length} />
                <MetricCard label="Live" value={locations.filter(l => l.status === 'live').length} color="text-emerald-600" />
                <MetricCard label="Contacts" value={contacts.length} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="glass-card rounded-2xl p-4">
                  <div className={label + ' mb-3'}>Locations by Status</div>
                  {['prospect','onboarding','live','churned'].map(s => (
                    <div key={s} className="flex justify-between py-1 text-xs">
                      <span className="text-paper">{s}</span>
                      <span className="text-ember font-mono">{locations.filter(l => l.status === s).length}</span>
                    </div>
                  ))}
                </div>
                <div className="glass-card rounded-2xl p-4">
                  <div className={label + ' mb-3'}>Feature Requests</div>
                  {['new','under_review','planned','in_progress','shipped','declined'].map(s => {
                    const count = featureRequests.filter(f => f.status === s).length;
                    return count > 0 ? (
                      <div key={s} className="flex justify-between py-1 text-xs">
                        <span className="text-paper">{s.replace(/_/g,' ')}</span>
                        <span className="text-ember font-mono">{count}</span>
                      </div>
                    ) : null;
                  })}
                </div>
              </div>
              <div className="flex gap-2">
                <button onClick={() => exportCSV(
                  ['Name','Domain','City','Industry','Locations','Owner','Created'],
                  companies.map(c => [c.name, c.domain, c.city, c.industry, locations.filter(l=>l.company_id===c.id).length, ownerName(c.owner_id), c.created_at]),
                  'companies-export.csv'
                )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export companies CSV</button>
                <button onClick={() => exportCSV(
                  ['Name','Email','Phone','Job Title','Source','Created'],
                  contacts.map(c => [[c.first_name,c.last_name].filter(Boolean).join(' '), c.email, c.phone, c.job_title, c.source, c.created_at]),
                  'contacts-export.csv'
                )} className="px-3 py-1.5 text-xs text-muted border border-bdr rounded hover:text-paper">Export contacts CSV</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function GoalCell({ value, goal }) {
  const met = value >= goal;
  return (
    <td className="px-3 py-2 text-center">
      <span className={`text-xs font-mono ${met ? 'text-emerald-600 font-bold' : value > 0 ? 'text-paper' : 'text-dim'}`}>
        {value}<span className="text-dim">/{goal}</span>
      </span>
    </td>
  );
}

/**
 * How much of the whole a part is, shown as a bar, INSIDE each currency. A share
 * of pounds and dollars added together means nothing, and the old rule answered
 * that by drawing no bar at all whenever both were present, so in the Both view
 * every bar sat empty. Now each currency with a total gets its own thin bar.
 */
function ShareBars({ part, whole, className = 'h-[5px]', fill = 'bg-ember', trackClass }) {
  const ccys = ['GBP', 'USD'].filter(c => Number(whole?.[c]) > 0);
  const track = (cls) => (trackClass
    ? { className: `${cls} rounded-full overflow-hidden ${trackClass}` }
    : { className: `${cls} rounded-full overflow-hidden`, style: { background: 'var(--ink-line)' } });
  if (!ccys.length) return <div {...track(className)} />;
  const two = ccys.length > 1;
  return (
    <div className={two ? 'flex flex-col gap-[2px]' : ''}>
      {ccys.map(c => (
        <div key={c} {...track(two ? 'h-[3px]' : className)} title={two ? c : undefined}>
          <div className={`h-full ${fill}`} style={{ width: `${Math.round(Math.min(1, Math.max(0, (Number(part?.[c]) || 0) / Number(whole[c]))) * 100)}%` }} />
        </div>
      ))}
    </div>
  );
}

/** Money that can be in two currencies: one complete figure per line, never "£x + $y". */
function MoneyLines({ parts }) {
  return <span className="block">{parts.map((p, i) => <span key={i} className="block whitespace-nowrap">{p}</span>)}</span>;
}

function MetricCard({ label, value, money, sub, color = 'text-paper' }) {
  // Two currencies stack, a size down, so both figures sit whole inside the tile.
  const two = Array.isArray(money) && money.length > 1;
  return (
    <div className="glass-card rounded-2xl p-5 text-center">
      <div className={`${two ? 'text-2xl leading-tight' : 'text-3xl'} font-bold font-mono ${color}`}>{money ? <MoneyLines parts={money} /> : value}</div>
      <div className="text-[9px] font-mono uppercase tracking-[0.18em] text-dim mt-1.5">{label}</div>
      {sub && <div className="text-xs text-ember mt-1">{sub}</div>}
    </div>
  );
}

function Stat({ label, value, money, sub, tone }) {
  const color = tone === 'emerald' ? 'text-emerald-600'
    : tone === 'amber' ? 'text-amber-600'
    : tone === 'red' ? 'text-red-600' : 'text-paper';
  return (
    <div className="glass-card rounded-2xl p-4">
      <div className="text-[10px] font-mono font-bold uppercase tracking-[0.14em] text-dim mb-1">{label}</div>
      <div className={`${Array.isArray(money) && money.length > 1 ? 'text-xl leading-tight' : 'text-2xl'} font-bold tabular-nums ${color}`}>{money ? <MoneyLines parts={money} /> : value}</div>
      {sub && <div className="text-[11px] text-dim mt-0.5">{sub}</div>}
    </div>
  );
}
