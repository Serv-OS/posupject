/* The books, as pure functions: account types, the trial balance, whether a
 * manual journal balances, and the row for a new "paid from" card or bank. */

export const TYPE_ORDER = ['asset', 'liability', 'equity', 'income', 'expense'];
export const TYPE_LABEL = { asset: 'What we have', liability: 'What we owe', equity: 'Owners', income: 'Income', expense: 'Costs' };

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Trial balance per currency: each account on its debit or credit side, totals, balanced or not. */
export function trialBalance(accounts = [], balances = []) {
  const byId = new Map(accounts.map(a => [a.id, a]));
  const cur = {};
  // One row per account: ServOS UK and ServOS US can both use the same account.
  const sums = new Map();
  for (const b of balances) {
    const k = `${b.account_id}|${b.currency}`;
    const x = sums.get(k) || { account_id: b.account_id, currency: b.currency, balance: 0 };
    x.balance = r2(x.balance + (Number(b.balance) || 0)); sums.set(k, x);
  }
  for (const b of sums.values()) {
    const a = byId.get(b.account_id); if (!a) continue;
    const v = r2(b.balance); if (!v) continue;
    (cur[b.currency] ||= []).push({ account: a, debit: v > 0 ? v : 0, credit: v < 0 ? -v : 0 });
  }
  return Object.keys(cur).sort().map(c => {
    const rows = cur[c].sort((x, y) => String(x.account.code).localeCompare(String(y.account.code)));
    const debit = r2(rows.reduce((s, r) => s + r.debit, 0));
    const credit = r2(rows.reduce((s, r) => s + r.credit, 0));
    return { currency: c, rows, debit, credit, balanced: debit === credit };
  });
}

/** Checks a manual journal before posting. Returns the clean lines to insert. */
export function journalBalanced(lines = []) {
  const clean = lines
    .map(l => ({ account_id: l.account_id, debit: r2(l.debit), credit: r2(l.credit) }))
    .filter(l => l.account_id && (l.debit || l.credit));
  const debit = r2(clean.reduce((s, l) => s + l.debit, 0));
  const credit = r2(clean.reduce((s, l) => s + l.credit, 0));
  let reason = '';
  if (clean.some(l => l.debit < 0 || l.credit < 0)) reason = 'Amounts cannot be below zero';
  else if (clean.some(l => l.debit && l.credit)) reason = 'A line is either a debit or a credit, not both';
  else if (clean.length < 2) reason = 'A journal needs at least two lines';
  else if (!debit) reason = 'Enter some amounts';
  else if (debit !== credit) reason = 'Debits and credits must be equal';
  return { ok: !reason, reason, debit, credit, lines: clean };
}

function nextCode(existing, from, to) {
  const used = new Set(existing.map(String));
  for (let c = from; c <= to; c++) if (!used.has(String(c))) return String(c);
  return null;
}

/**
 * The ledger row for a card or bank that pays bills.
 * Someone else's money (POSUP, a person) = owed back, so a liability.
 * ServOS's own card = a liability (the card bill); its own bank or cash = an asset.
 */
export function paidFromAccountRow({ name, kind = 'card', owner = 'servos', last4 = '', currency = 'GBP', active = true, code, existingCodes = [] }) {
  const theirs = owner !== 'servos';
  const type = theirs || kind === 'card' ? 'liability' : 'asset';
  const subtype = theirs ? 'intercompany' : kind === 'card' ? 'card' : kind === 'bank' ? 'bank' : 'cash';
  const range = theirs ? [2301, 2399] : kind === 'card' ? [2400, 2499] : [1200, 1299];
  return {
    code: code || nextCode(existingCodes, range[0], range[1]),
    name: String(name || '').trim(), type, subtype, owner, is_paid_from: true,
    last4: String(last4 || '').replace(/\D/g, '').slice(-4) || null, currency, active: !!active,
    sort: range[0] / 10,
  };
}
