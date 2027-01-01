/* Money home, as pure functions: what needs a person, what is just waiting,
 * and what was done without anyone. Everything is kept per currency: a dollar
 * is never added to a pound. */
import { fmtMoney } from './money.js';
import { suggestInvoice, suggestPaidInvoice, suggestMatch, invoiceBalance } from './bankRecon.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const ccy = (x) => x?.currency || 'GBP';
export const companyOf = (x) => x?.ledger_company || (ccy(x) === 'USD' ? 'US' : 'UK');
export const inCompany = (co) => (x) => co === 'all' || companyOf(x) === co;
export const day = (v) => String(v || '').slice(0, 10);

export function sumBy(rows = [], amount = (x) => x.amount) {
  const out = {};
  for (const r of rows) out[ccy(r)] = r2((out[ccy(r)] || 0) + (Number(amount(r)) || 0));
  return out;
}
/** "£12.00 and $4.00", or a zero in the currency given. */
export function moneyText(map = {}, zero = 'GBP') {
  const k = Object.keys(map).filter(c => r2(map[c]) !== 0).sort();
  return k.length ? k.map(c => signed(map[c], c)).join(' and ') : fmtMoney(0, zero);
}
export const signed = (n, c = 'GBP') => (Number(n) < 0 ? '-' + fmtMoney(-Number(n), c) : fmtMoney(n, c));

/** "10p over", "£2.00 under", or '' when exact. */
export function gapText(got, want, cur = 'GBP') {
  const d = r2(got - want);
  if (!d) return '';
  const a = Math.abs(d);
  const t = a < 1 ? `${Math.round(a * 100)}${cur === 'USD' ? 'c' : 'p'}` : fmtMoney(a, cur);
  return `${t} ${d > 0 ? 'over' : 'under'}`;
}

/* What a line can be when it is not an invoice, bill or expense. `key` is the
 * account in the books it goes to. */
export const LINE_KINDS = [
  { kind: 'investment', key: 'investment', label: 'Investment', sub: 'Money from an investor or shareholder', yes: 'Yes, investment', says: 'Looks like investment, not a sale', inOnly: true },
  { kind: 'loan', key: 'loans', label: 'Loan', sub: 'Money borrowed or paid back', yes: 'Yes, a loan', says: 'Looks like a loan' },
  { kind: 'tax', key: 'tax', label: 'Tax', sub: 'HMRC, the IRS or a US state', yes: 'Yes, tax', says: 'Looks like tax' },
  { kind: 'posup', key: 'owed_posup', label: 'POSUP', sub: 'Money moving between ServOS and POSUP', yes: 'Yes, POSUP', says: 'Looks like money moving to or from POSUP' },
  { kind: 'transfer', key: 'clearing', label: 'Between our own accounts', sub: 'Moved from one ServOS account to another', yes: 'Yes, our own money', says: 'Looks like a move between our own accounts', remember: true },
];

const near = (a, b) => Math.abs(r2(a - b)) <= 1;

/** One bank line that is not booked yet: what it looks like, and the one press that books it.
 *  ctx: { invoices (open), paid (marked paid), linked (Set of invoice ids on a bank line), bills, expenses } */
export function explainLine(t, ctx) {
  const amt = Number(t.amount), cur = ccy(t), same = (x) => ccy(x) === cur;
  // Someone's pay leaving the bank. Two people on the same pay: a person picks.
  const pays = amt < 0 && cur === 'GBP' ? (ctx.pays || []).filter(p => r2(-amt - Number(p.to_pay)) === 0 && Math.abs(Date.parse(t.booking_date) - Date.parse(p.payday)) <= 10 * 86400000) : [];
  if (pays.length === 1) return { why: 'The same amount as an approved payslip.', act: { do: 'pay', id: pays[0].slip_id, label: 'Yes, pay' } };
  if (pays.length > 1) return { why: 'More than one payslip is this amount. Match it in Payroll.', act: null };
  const open = (ctx.invoices || []).filter(same), paid = (ctx.paid || []).filter(x => same(x) && !ctx.linked?.has(x.id));
  const ai = t.ai_match;
  const inv = (i, isPaid) => {
    const want = isPaid ? r2(i.amount_paid || i.total) : invoiceBalance(i);
    const gap = gapText(amt, want, cur);
    const safe = near(amt, want) || (!isPaid && amt < want);
    return { why: `${i.company_name || 'This'} invoice ${i.invoice_number} is ${fmtMoney(want, cur)}.${gap ? ` They paid ${gap}.` : ''}`,
      act: safe ? { do: 'match', type: isPaid ? 'invoice_paid' : 'invoice', id: i.id, label: 'Match it' } : null };
  };
  const doc = (type, d) => ({ why: `${d.supplier_name || 'This'} ${type} is ${fmtMoney(d.total, cur)}.`, act: { do: 'match', type, id: d.id, label: 'Match it' } });
  const s = amt > 0 ? suggestInvoice(t, open) || suggestPaidInvoice(t, paid, ctx.linked) : suggestMatch(t, (ctx.bills || []).filter(same), (ctx.expenses || []).filter(same));
  const byId = (rows, id) => (rows || []).find(x => x.id === id);
  if (ai?.kind === 'invoice' && ai.target_id) {
    const p = byId(paid, ai.target_id), o = byId(open, ai.target_id);
    if (p || o) return inv(p || o, !!p);
  }
  if (s?.type === 'invoice') return inv(byId(open, s.id), false);
  if (s?.type === 'invoice_paid') return inv(byId(paid, s.id), true);
  if (['bill', 'expense'].includes(ai?.kind) && ai.target_id) {
    const d = byId((ai.kind === 'bill' ? ctx.bills : ctx.expenses || [])?.filter(same), ai.target_id);
    if (d && near(-amt, Number(d.total) - Number(d.amount_paid || 0))) return doc(ai.kind, d);
  }
  if (s) return doc(s.type, byId(s.type === 'bill' ? ctx.bills : ctx.expenses, s.id));
  const k = LINE_KINDS.find(x => x.kind === ai?.kind);
  if (k && !(k.inOnly && amt < 0)) return { why: k.says, act: { do: 'account', key: k.key, label: k.yes } };
  if (ai?.kind === 'new_bill' && amt < 0) return { why: 'A cost with no bill yet', act: { do: 'bill', label: 'Make the bill' } };
  if (ai?.kind === 'company_card') return { why: 'Card spend. Whose was it?', act: null };
  return { why: ai ? 'Not sure what this is' : 'Not looked at yet', act: null };
}

/** Marked paid, but no bank line, no card payout, and not paid into POSUP. */
export function paidNotSeen({ paid = [], linked = new Set(), payoutIds = new Set(), starts = {}, today }) {
  const rows = paid.filter(i => !linked.has(i.id) && !payoutIds.has(i.id) && i.paid_into !== 'posup'
    && day(i.paid_at || i.issue_date) >= (starts[companyOf(i)] || '') && r2(i.amount_paid || i.total) > 0);
  const old = new Date(new Date(today + 'T12:00:00Z').getTime() - 10 * 86400000).toISOString().slice(0, 10);
  return { late: rows.filter(i => day(i.paid_at || i.issue_date) < old), fresh: rows.filter(i => day(i.paid_at || i.issue_date) >= old) };
}

/** "QRTZ Bakery 4, Bagelbox 3" */
export function namesCount(rows = [], name = (x) => x.payee) {
  const m = new Map();
  for (const r of rows) { const n = tidyName(name(r)); m.set(n, (m.get(n) || 0) + 1); }
  const list = [...m].sort((a, b) => b[1] - a[1]);
  return list.slice(0, 3).map(([n, c]) => (c > 1 ? `${n} ${c}` : n)).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
}
/** Bank names shout: "QRTZ BAKERY LTD" reads better as "QRTZ Bakery". */
export function tidyName(s) {
  // "THE X TRUST - Sam X Friends Round": the second half is the readable one.
  const [a, ...rest] = String(s || 'Payment').split(' - ');
  const b = rest.join(' - ').trim();
  const t = (b && a === a.toUpperCase() && b !== b.toUpperCase() ? b : String(s || 'Payment')).replace(/\b(LTD|LIMITED|PLC|LLC|INC)\b\.?/gi, '').replace(/\s{2,}/g, ' ').trim() || 'Payment';
  if (t !== t.toUpperCase()) return t;
  return t.split(' ').map((w, i) => (i && /^(OF|THE|AND|FOR)$/.test(w) ? w.toLowerCase() : w.length <= 4 && !/[AEIOU]/.test(w.slice(1, -1)) ? w : w[0] + w.slice(1).toLowerCase())).join(' ');
}

/** What the system booked by itself, grouped: customer payments, bills, your rules. */
export function doneGroups(done = []) {
  const auto = done.filter(t => t.booked_by === 'ai' || t.booked_by === 'rule');
  const g = (rows, one, many) => (rows.length ? [{ title: `${rows.length} ${rows.length === 1 ? one : many}`, sub: namesCount(rows), money: sumBy(rows, t => Math.abs(t.amount)), last: rows.map(t => day(t.booking_date)).sort().pop() }] : []);
  return [
    ...g(auto.filter(t => t.booked_by === 'ai' && t.matched_type === 'invoice'), 'customer payment matched', 'customer payments matched'),
    ...g(auto.filter(t => t.booked_by === 'ai' && t.matched_type === 'bill'), 'bill payment matched', 'bill payments matched'),
    ...g(auto.filter(t => t.booked_by === 'rule'), 'line booked by your rules', 'lines booked by your rules'),
  ];
}

/** Each ServOS bank: what the bank says, what the books say. */
export function bankTiles({ bankAccounts = [], accounts = [], balances = [] }) {
  return bankAccounts.filter(b => b.active && b.balance != null).map(b => {
    const a = accounts.find(x => x.bank_account_id === b.id && (x.owner || 'servos') === 'servos');
    if (!a) return null;
    const books = r2(balances.filter(x => x.account_id === a.id).reduce((s, x) => s + Number(x.balance), 0));
    // A card's balance is what is owed on it, so it is not money in the bank.
    return { id: b.id, name: a.name, currency: ccy(a), card: a.subtype === 'card', bank: r2(b.balance), books, agrees: a.subtype === 'card' || books === r2(b.balance) };
  }).filter(Boolean);
}

/** What POSUP has put into ServOS, less what it holds or has had back. Plus = ServOS owes POSUP. */
export function posupNet(accounts = [], balances = []) {
  const ids = new Set(accounts.filter(a => a.owner === 'posup' || a.system_key === 'owed_posup').map(a => a.id));
  const out = {};
  for (const b of balances) if (ids.has(b.account_id)) out[b.currency] = r2((out[b.currency] || 0) - Number(b.balance));
  return out;
}
export const posupAccountIds = (accounts = []) => accounts.filter(a => a.owner === 'posup' || a.system_key === 'owed_posup').map(a => a.id);
