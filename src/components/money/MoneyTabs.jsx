// One menu item, a few screens: the tabs sit above the screen that was always
// there, and each tab keeps its own address so old links and pins still work.
export const MONEY_TABS = [
  [['bills', 'Bills'], ['expenses', 'Staff expenses'], ['what_i_owe', 'What we owe']],
  [['finance_reports', 'Summary'], ['finance_vat', 'VAT'], ['ledger', 'The books', 'bank']],
  [['finance_categories', 'Categories'], ['finance_rates', 'Tax rates']],
];
export default function MoneyTabs({ view, onGo, allow = () => true, children }) {
  const tabs = (MONEY_TABS.find(g => g.some(([k]) => k === view)) || []).filter(([, , need]) => !need || allow(need));
  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="px-4 lg:px-6 pt-3 flex gap-1 overflow-x-auto shrink-0 border-b border-bdr" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={view === k} onClick={() => onGo(k)}
            className={`px-3.5 py-2.5 text-[15px] whitespace-nowrap border-b-2 -mb-px transition ${view === k ? 'border-ember text-paper font-semibold' : 'border-transparent text-muted hover:text-paper'}`}>{l}</button>
        ))}
      </div>
      <div className="flex-1 min-h-0">{children}</div>
    </div>
  );
}
