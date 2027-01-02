// Harness only: Money with made up data, shaped like the live books. Rows are
// booked in memory so the buttons can be tried.
import { useEffect, useState } from 'react';
import { TABLES, supabase } from './stub.js';
import Sidebar, { needOk } from '../components/Sidebar.jsx';
import MobileNav from '../components/MobileNav.jsx';
import MoneyHome from '../components/money/MoneyHome.jsx';
import PosupAccount from '../components/money/PosupAccount.jsx';
import MoneyTabs from '../components/money/MoneyTabs.jsx';
import BankFeedPanel from '../components/finance/BankFeedPanel.jsx';
import BillsPanel from '../components/finance/BillsPanel.jsx';
import LedgerPanel from '../components/finance/LedgerPanel.jsx';
import WhatIOwePanel from '../components/finance/WhatIOwePanel.jsx';
import ExpensesPanel from '../components/finance/ExpensesPanel.jsx';
import VatReturnPanel from '../components/finance/VatReturnPanel.jsx';
import CategoriesPanel from '../components/finance/CategoriesPanel.jsx';
import { seedPayroll } from './payroll.js';
import { seedStarters } from './starters.js';
import PayrollPanel from '../components/payroll/PayrollPanel.jsx';
import MyPay from '../components/payroll/MyPay.jsx';
import TimeOffView from '../components/staffing/TimeOffView.jsx';
import RatesPanel from '../components/finance/RatesPanel.jsx';

const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const acc = (id, code, name, type, x = {}) => ({ id, code, name, type, owner: 'servos', active: true, ...x });
export function seedMoney() {
  const inv = (n, name, total, status, x = {}) => ({ id: 'mi' + n, invoice_number: n, company: { name }, company_id: 'mc' + n, total, subtotal: total, tax_amount: 0, currency: 'GBP', status, issue_date: day(-20), due_date: day(5), amount_paid: status === 'paid' ? total : 0, amount_credited: 0, amount_allocated: 0, paid_at: status === 'paid' ? day(-9) : null, stripe_paid_sessions: [], paid_into: null, ...x });
  const line = (id, a, amount, payee, description, ai_match, x = {}) => ({ id, account_id: a, dedup_key: id, status: 'booked', booking_date: day(-8), amount, currency: a === 'mbB' ? 'USD' : 'GBP', payee, description, reconciled: false, matched_type: null, matched_id: null, auto_off: false, ai_match: ai_match && { v: 2, confidence: 0.9, reason: '', ...ai_match }, ...x });
  const auto = (n, amount, payee, doc) => line('ma' + n, 'mbM', amount, payee, 'INV-' + doc, null, { reconciled: true, matched_type: 'invoice', matched_id: 'mi' + doc, booked_by: 'ai', booked_why: `The reference says INV-${doc} and the amount is exact` });
  Object.assign(TABLES, {
    ledger_companies: [{ code: 'UK', name: 'ServOS UK', books_start: day(-31), sort: 1 }, { code: 'US', name: 'ServOS US', books_start: day(-31), sort: 2 }],
    support_regions: [{ code: 'UK', tax_number: null }, { code: 'US', tax_number: null }], ledger_errors: [], card_payout_items: [], card_payouts: [], bank_match_rules: [],
    bank_connections: [{ id: 'k1', institution_id: 'monzo', institution_name: 'Monzo Business', status: 'LN', last_synced_at: new Date().toISOString() }, { id: 'k2', institution_id: 'brex', institution_name: 'Brex', status: 'LN', last_synced_at: new Date().toISOString() }],
    bank_accounts: [{ id: 'mbM', connection_id: 'k1', gc_account_id: 'acc_1', name: 'Monzo Business', currency: 'GBP', balance: 4120.5, active: true }, { id: 'mbB', connection_id: 'k2', gc_account_id: 'brex:1', name: 'Brex Primary checking', currency: 'USD', balance: 15250, active: true }],
    ledger_accounts: [acc('owe', '1100', 'Customers owe us', 'asset', { system_key: 'receivable' }), acc('clr', '1150', 'Waiting for the bank', 'asset', { system_key: 'clearing' }), acc('sus', '1190', 'Bank lines to explain', 'asset', { system_key: 'bank_unexplained' }),
      acc('mz', '1200', 'Monzo ServOS', 'asset', { subtype: 'bank', is_paid_from: true, bank_account_id: 'mbM', currency: 'GBP' }), acc('bx', '1201', 'Brex Primary checking', 'asset', { subtype: 'bank', is_paid_from: true, bank_account_id: 'mbB', currency: 'USD' }),
      acc('ap', '2100', 'Bills to pay', 'liability', { system_key: 'payable' }), acc('vo', '2202', 'VAT on sales', 'liability', { system_key: 'vat_output' }), acc('tax', '2215', 'Other tax paid', 'liability', { system_key: 'tax' }),
      acc('hold', '2300', 'Owed to POSUP', 'liability', { system_key: 'owed_posup' }), acc('cot', '2302', 'POSUP Capital on Tap', 'liability', { owner: 'posup', is_paid_from: true, last4: '0000', currency: 'GBP', subtype: 'intercompany' }),
      acc('loan', '2500', 'Loans', 'liability', { system_key: 'loans' }), acc('invst', '3010', 'Investment received', 'equity', { system_key: 'investment' }), acc('sal', '4000', 'Sales', 'income', { system_key: 'sales' }), acc('eq', '6110', 'Equipment', 'expense'), acc('sw', '6010', 'Software', 'expense')],
    ledger_balances: [['owe', 'GBP', 754.2, 'UK'], ['mz', 'GBP', 4120.5, 'UK'], ['bx', 'USD', 15250, 'US'], ['cot', 'USD', -1240.5, 'US'], ['cot', 'GBP', -180, 'UK'], ['vo', 'GBP', -906.6, 'UK'], ['sus', 'USD', -15000, 'US'], ['eq', 'USD', 1240.5, 'US'], ['sw', 'GBP', 180, 'UK']].map(([account_id, currency, balance, company]) => ({ account_id, currency, balance, company })),
    invoices: [inv(2001, 'Harbour Foods', 251.4, 'sent'), inv(2002, 'Mill Lane Coffee', 251.4, 'viewed'), inv(2003, 'Mill Lane Coffee', 251.4, 'sent'), inv(1025, 'Harbour Foods', 251.4, 'paid'), inv(1013, 'Oak Grill', 940.2, 'paid', { paid_at: day(-16), stripe_paid_sessions: ['PSP'] }), inv(1041, 'Oak Grill', 178.8, 'paid', { paid_at: day(0), stripe_paid_sessions: ['PSP2'] }), ...[1, 2, 3].map(n => inv(1100 + n, 'Mill Lane Coffee', 251.4, 'paid'))],
    bills: [{ id: 'b1', bill_number: 1002, supplier: { name: 'Northwind Kiosks' }, total: 1240.5, amount_paid: 1240.5, currency: 'USD', status: 'paid', issue_date: day(-1), paid_at: day(-1), paid_from_id: 'cot', cost_context: 'ongoing' }, { id: 'b2', bill_number: 1003, supplier: { name: 'Scanner Supply Co' }, total: 212.4, amount_paid: 0, currency: 'GBP', status: 'to_pay', issue_date: day(-24), due_date: day(7), cost_context: 'ongoing' }],
    bank_transactions: [
      line('l1', 'mbB', 15000, 'THE SAMPLE FAMILY TRUST - Friends and Family Round', null, { kind: 'investment' }, { booking_date: day(-3) }),
      line('l2', 'mbM', 251.5, 'HARBOUR FOODS LIMITED', '1007', { kind: 'invoice', target_id: 'mi1025', confidence: 0.6 }),
      line('l3', 'mbM', -46.2, 'RAILWAY TICKETS LTD', 'Card', { kind: 'none', confidence: 0.2 }, { booking_date: day(-2) }),
      line('l0', 'mbB', 92.5, 'OLD LINE', null, null, { booking_date: day(-120) }),
      auto(1, 251.4, 'MILL LANE COFFEE LTD', 1101), auto(2, 251.4, 'MILL LANE COFFEE LTD', 1102), auto(3, 251.4, 'MILL LANE COFFEE LTD', 1103)],
    journals: [{ id: 'mj1', number: 41, company: 'US', date: day(-1), memo: 'Northwind Kiosks #1002', source_type: 'bill', source_id: 'b1', currency: 'USD', lines: [{ id: 'x1', account_id: 'eq', debit: 1240.5, credit: 0, sort: 1 }, { id: 'x2', account_id: 'ap', debit: 0, credit: 1240.5, sort: 2 }] }],
  });
  const mailRow = (id, status, data, plan, x = {}) => ({ id, message_id: id, part: 0, status, checked: true, from_email: 'billing@' + id + '.test', subject: 'Invoice', received_at: day(-2) + 'T09:00:00Z', supplier_id: null, bill_id: null, file_path: 'bill/' + id + '.pdf', mime_type: 'application/pdf', why: (plan?.reasons || []).slice(0, 2).join('. '), data: { kind: 'invoice', currency: 'USD', tax: 0, lines: [], ...data }, plan, ...x });
  TABLES.expense_categories = TABLES.expense_categories?.length ? TABLES.expense_categories : [{ id: 'ec1', code: 'software', label: 'Software & subscriptions', active: true, sort: 1 }, { id: 'ec2', code: 'equipment', label: 'Equipment', active: true, sort: 2 }];
  TABLES.bill_inbox_settings = [{ id: 1, on_now: !/mailoff/.test(window.location.search), email: 'you@example.test', last_ok_at: new Date().toISOString(), last_error: null }];
  TABLES.bill_inbox = [
    mailRow('cloudhost', 'waiting', { supplier: 'Cloud Hosting Inc', number: 'CH-00013', bill_to: 'ServOS', issue_date: day(-3), total: 204.38, net: 204.38, paid: true, paid_on: day(-3), card_last4: '7777', lines: [{ name: 'Pro plan', qty: 1, amount: 25 }, { name: 'Compute hours', qty: 2, amount: 179.38 }] }, { do: 'bill', reasons: ['New supplier', 'UK or US?', 'Which card ends 7777?'], bill: { ledger_company: 'US', category: 'software' }, pay: { account_id: null } }),
    mailRow('parts', 'waiting', { kind: 'receipt', supplier: 'Scanner Supply Co', currency: 'GBP', total: 212.4, paid_amount: 212.4, paid: true, paid_on: day(-1), card_last4: '8888' }, { do: 'pay', bill_id: 'b2', pay: { account_id: null }, reasons: [] }, { why: 'Which card ends 8888?', file_path: null }),
    mailRow('order', 'held', { kind: 'order', supplier: 'Northwind Kiosks', number: 'SO-44', total: 640 }, { do: 'hold' }),
    mailRow('done1', 'booked', { supplier: 'Email Sender Co', total: 20 }, {}, { done_by: 'ai', done_at: day(-1), bill_id: 'b1' }), mailRow('done2', 'booked', { supplier: 'Email Sender Co', total: 20 }, {}, { done_by: 'ai', done_at: day(-4), bill_id: 'b1' })];
  const inv0 = supabase.functions.invoke;
  supabase.functions.invoke = async (name, o) => {
    if (name !== 'bill-inbox') return inv0(name, o);
    const b = o.body, r = TABLES.bill_inbox.find(x => x.id === b.id); window.__sent = b;
    if (b.action === 'check') return { data: { ok: true, kept: 0, left: 0 }, error: null };
    if (/^turn/.test(b.action)) { TABLES.bill_inbox_settings[0].on_now = b.action === 'turn_on'; return { data: { ok: true }, error: null }; }
    Object.assign(r, b.action === 'undo' ? { status: 'waiting', bill_id: null } : { status: b.action === 'skip' ? 'skipped' : 'booked', done_by: 'person' });
    return { data: { ok: true, bill_number: 1010 }, error: null };
  };
  const j = (number, date, memo, currency, company, source_type = 'bill_payment') => ({ id: 'pj' + number, number, date, memo, source_type, source_id: 'b1', currency, company });
  TABLES.journal_lines = [{ id: 'p1', account_id: 'cot', debit: 0, credit: 1240.5, journal: j(42, day(-1), 'Paid: Northwind Kiosks #1002', 'USD', 'US') }, { id: 'p2', account_id: 'cot', debit: 0, credit: 240, journal: j(12, day(-25), 'Paid: Cloud Hosting #1001', 'GBP', 'UK') }, { id: 'p3', account_id: 'hold', debit: 60, credit: 0, journal: j(13, day(-20), 'Paid: INV-1019 Oak Grill', 'GBP', 'UK', 'invoice_payment') }];
  const old = supabase.rpc;
  supabase.rpc = (name, a) => {
    const t = TABLES.bank_transactions.find(x => x.id === a?.p_txn);
    if (name === 'book_line_to_account' && t) { Object.assign(t, { reconciled: true, matched_type: 'account', ledger_account_id: a.p_account, booked_by: 'person' }); return Promise.resolve({ data: null, error: null }); }
    if (name === 'undo_bank_line' && t) { Object.assign(t, { reconciled: false, matched_type: null, matched_id: null, booked_by: null, auto_off: true }); return Promise.resolve({ data: null, error: null }); }
    return old(name, a);
  };
  seedPayroll(day); seedStarters();
}
export default function MoneyPreview({ profile }) {
  const [view, setView] = useState('money_home');
  useEffect(() => { window.__go = setView; }, []);
  const nav = () => {};
  const tabs = (x) => <MoneyTabs view={view} onGo={setView} allow={(n) => needOk(profile, n)}>{x}</MoneyTabs>;
  const S = { payroll: () => <PayrollPanel profile={profile} onGo={setView} onNavigate={(k) => setView(k)} />, mypay: () => <div className="p-6 max-w-[720px]"><MyPay profile={{ ...profile, id: 'u-james' }} /></div>, starter: () => <div className="p-6 max-w-[720px]"><MyPay profile={{ ...profile, id: 'u-peter' }} /></div>, timeoff: () => <TimeOffView profile={profile} />, money_home: () => <MoneyHome profile={profile} onNavigate={nav} onGo={setView} />, posup_account: () => <PosupAccount onNavigate={nav} />, bank_feed: () => <BankFeedPanel profile={profile} onNavigate={nav} />,
    bills: () => tabs(<BillsPanel profile={profile} onNavigate={nav} />), what_i_owe: () => tabs(<WhatIOwePanel profile={profile} onNavigate={nav} />), expenses: () => tabs(<ExpensesPanel profile={profile} onNavigate={nav} />), ledger: () => tabs(<LedgerPanel profile={profile} onNavigate={nav} />),
    finance_vat: () => tabs(<VatReturnPanel profile={profile} />), finance_reports: () => tabs(<div />), finance_categories: () => tabs(<CategoriesPanel profile={profile} />), finance_rates: () => tabs(<RatesPanel profile={profile} />) };
  return (
    <div className="flex h-screen" style={{ background: 'var(--scene-bg)' }}>
      <div className="hidden lg:block h-full"><Sidebar profile={profile} projects={[]} view={view} setView={setView} onNavigate={nav} /></div>
      <main className={`flex-1 min-w-0 h-full overflow-hidden ${["money_home", "posup_account", "payroll"].includes(view) ? "work" : ""}`}>{(S[view] || (() => <div className="p-10">{view}</div>))()}</main>
      <MobileNav profile={profile} view={view} onGo={setView} />
    </div>
  );
}
