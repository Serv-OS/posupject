import { useEffect, useState, useRef } from 'react';
import { supabase } from '../lib/supabase';
import Sidebar, { needOk } from './Sidebar.jsx';
import MobileInbox from './crm/MobileInbox.jsx';
import { OfflineBanner } from './crm/ui.jsx';
import { useIsMobile } from '../lib/useMedia';
import { watch as watchOfflineQueue } from '../lib/offlineQueue';
import PhoneBar from './PhoneBar.jsx';
import NotificationBell from './NotificationBell.jsx';
import TimerWidget from './TimerWidget.jsx';
import WorkReminders from './WorkReminders.jsx';
import TimePanel from './crm/TimePanel.jsx';
import PaymentsPanel from './crm/PaymentsPanel.jsx';
import InvoicesPanel from './crm/InvoicesPanel.jsx';
import QuotesPanel from './crm/QuotesPanel.jsx';
import CallLogPanel from './crm/CallLogPanel.jsx';
import SalesPerformance from './crm/SalesPerformance.jsx';
import InvDashboard from './inventory/InvDashboard.jsx';
import StockView from './inventory/StockView.jsx';
import StockInView from './inventory/StockInView.jsx';
import StockOutView from './inventory/StockOutView.jsx';
import PurchasingView from './inventory/PurchasingView.jsx';
import StocktakeView from './inventory/StocktakeView.jsx';
import InvReportsView from './inventory/InvReportsView.jsx';
import InvoiceBuilder from './crm/InvoiceBuilder.jsx';
import BillsPanel from './finance/BillsPanel.jsx';
import BillBuilder from './finance/BillBuilder.jsx';
import WhatIOwePanel from './finance/WhatIOwePanel.jsx';
import LedgerPanel from './finance/LedgerPanel.jsx';
import MoneyHome from './money/MoneyHome.jsx';
import PosupAccount from './money/PosupAccount.jsx';
import PayrollPanel from './payroll/PayrollPanel.jsx';
import MyPay from './payroll/MyPay.jsx';
import MoneyTabs from './money/MoneyTabs.jsx';
import CategoriesPanel from './finance/CategoriesPanel.jsx';
import RatesPanel from './finance/RatesPanel.jsx';
import ExpensesPanel from './finance/ExpensesPanel.jsx';
import ExpenseBuilder from './finance/ExpenseBuilder.jsx';
import VatReturnPanel from './finance/VatReturnPanel.jsx';
import BankFeedPanel from './finance/BankFeedPanel.jsx';
import ReportsPanel from './crm/ReportsPanel.jsx';
import ScheduleView from './staffing/ScheduleView.jsx';
import BookingsPanel from './crm/BookingsPanel.jsx';
import TimeOffView from './staffing/TimeOffView.jsx';
import TimesheetsView from './staffing/TimesheetsView.jsx';
import HandoverView from './staffing/HandoverView.jsx';
import AskPanel from './AskPanel.jsx';
import StaffView from './staffing/StaffView.jsx';
import DepartmentsView from './staffing/DepartmentsView.jsx';
import GlobalSearch from './GlobalSearch.jsx';
import AccountPanel from './AccountPanel.jsx';
import Board from './Board.jsx';
import UsersPanel from './UsersPanel.jsx';
import FeaturesPanel from './FeaturesPanel.jsx';
import GuidesPanel from './GuidesPanel.jsx';
import ItemDetail from './ItemDetail.jsx';
import CompanyList from './crm/CompanyList.jsx';
import CompanyDetail from './crm/CompanyDetail.jsx';
import ContactList from './crm/ContactList.jsx';
import ContactDetail from './crm/ContactDetail.jsx';
import LocationList from './crm/LocationList.jsx';
import LocationDetail from './crm/LocationDetail.jsx';
import TaskList from './crm/TaskList.jsx';
import TaskDetail from './crm/TaskDetail.jsx';
import ProjectList from './crm/ProjectList.jsx';
import ProjectTemplates from './crm/ProjectTemplates.jsx';
import ProjectDetail from './crm/ProjectDetail.jsx';
import LeadBoard from './crm/LeadBoard.jsx';
import DealBoard from './crm/DealBoard.jsx';
import DealDetail from './crm/DealDetail.jsx';
import OnboardingBoard from './crm/OnboardingBoard.jsx';
import OnboardingDetail from './crm/OnboardingDetail.jsx';
import TicketList from './crm/TicketList.jsx';
import TicketDetail from './crm/TicketDetail.jsx';
import ModulesPanel from './crm/ModulesPanel.jsx';
import FeatureRequestList from './crm/FeatureRequestList.jsx';
import FeatureRequestDetail from './crm/FeatureRequestDetail.jsx';
import ReleaseList from './crm/ReleaseList.jsx';
import ReleaseDetail from './crm/ReleaseDetail.jsx';
import ReportingDashboard from './crm/ReportingDashboard.jsx';
import SettingsPanel from './crm/SettingsPanel.jsx';
import FormsList from './crm/FormsList.jsx';
import FormBuilder from './crm/FormBuilder.jsx';
import TemplatesPanel from './crm/TemplatesPanel.jsx';
import MyWork from './crm/MyWork.jsx';
import TodayPanel from './crm/TodayPanel.jsx';
import WorkBoard from './crm/WorkBoard.jsx';
import Timeline from './crm/Timeline.jsx';
import WorkCalendar from './crm/WorkCalendar.jsx';
import MobileNav from './MobileNav.jsx';
import QuickAddCommand from './crm/QuickAddCommand.jsx';
import InboxPanel from './crm/InboxPanel.jsx';
import CalendarPanel from './crm/CalendarPanel.jsx';
import ChatPanel from './crm/ChatPanel.jsx';
import DataPanel from './crm/DataPanel.jsx';
import LeadDetail from './crm/LeadDetail.jsx';
import ProductsPanel from './crm/ProductsPanel.jsx';
import QuoteBuilder from './crm/QuoteBuilder.jsx';
import { Sun, Moon, Sparkles } from 'lucide-react';

// Views laid out to the Projects & Tasks spec at every width; opts them out of the old mobile CSS hacks.
const WORK_VIEWS = new Set(['today', 'tasks', 'task_detail', 'projects', 'project_detail', 'work', 'work_board', 'work_timeline', 'work_calendar', 'people', 'project_templates', 'money_home', 'posup_account']);

// The URL reflects the current view so refresh, the browser back button and
// "open in new tab" all land on the right page. Scheme: #<view> for a
// list/section, #<view>/<id> for a record detail. Empty hash → the default view.
function parseHash() {
  const raw = (window.location.hash || '').replace(/^#\/?/, '');
  if (!raw) return { view: 'contacts', detailId: null };
  const slash = raw.indexOf('/');
  if (slash === -1) return { view: raw, detailId: null };
  return { view: raw.slice(0, slash), detailId: raw.slice(slash + 1) || null };
}

export default function Shell({ session }) {
  const [profile, setProfile]   = useState(null);
  const [projects, setProjects] = useState([]);
  const [activeProject, setActiveProject] = useState(null);
  const [view, setView]         = useState(() => parseHash().view);
  const isMobile = useIsMobile();
  // Writes made without signal send themselves when it returns (screen 18).
  useEffect(() => watchOfflineQueue(supabase), []);
  const [openItem, setOpenItem] = useState(null);
  const [detailId, setDetailId] = useState(() => parseHash().detailId);
  const firstUrlSync = useRef(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [leadPrefill, setLeadPrefill] = useState(null);
  const [theme, setTheme] = useState(() => localStorage.getItem('servos-crm-theme') || 'light');

  useEffect(() => {
    document.body.classList.toggle('dark', theme === 'dark');
    // Native popups take their scheme from the ROOT, not the body, so without
    // this every select dropdown rendered light on a dark page.
    document.documentElement.style.colorScheme = theme === 'dark' ? 'dark' : 'light';
    localStorage.setItem('servos-crm-theme', theme);
  }, [theme]);

  // Keep the URL in step with the active view/record. The first sync replaces
  // (no phantom history entry on load); later navigations push so Back works.
  // Where each screen was opened from, so Back on a task returns to the
  // project (or parent task) it was opened from, not always the Tasks list
  // (Peter, 24 Nov 2026). Mirrors the browser history this effect pushes.
  const navStack = useRef([]);
  const fromPop = useRef(false);
  useEffect(() => {
    const here = { view, detailId };
    const st = navStack.current;
    const at = fromPop.current ? st.findIndex(e => e.view === view && e.detailId === detailId) : -1;
    if (at !== -1) navStack.current = st.slice(0, at + 1);
    else { const top = st[st.length - 1]; if (!top || top.view !== view || top.detailId !== detailId) st.push(here); }
    fromPop.current = false;
  }, [view, detailId]);
  const prevScreen = () => { const st = navStack.current; return st.length > 1 ? st[st.length - 2] : null; };
  const goBack = (fallback) => { if (prevScreen()) window.history.back(); else setView(fallback); };

  useEffect(() => {
    const target = detailId ? `#${view}/${detailId}` : `#${view}`;
    if (window.location.hash === target) { firstUrlSync.current = false; return; }
    if (firstUrlSync.current) window.history.replaceState(null, '', target);
    else window.history.pushState(null, '', target);
    firstUrlSync.current = false;
  }, [view, detailId]);

  // Follow browser back/forward (and manual hash edits) back into app state.
  // pushState/replaceState don't fire hashchange, so this only runs on real
  // navigation → no feedback loop with the effect above.
  useEffect(() => {
    const onHash = () => { fromPop.current = true; const p = parseHash(); setView(p.view); setDetailId(p.detailId); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Start a lead from a record (company/location/contact detail "Create lead")
  const startLead = (prefill) => { setLeadPrefill(prefill); setView('leads'); };

  const [profileErr, setProfileErr] = useState(null);
  const refreshProfile = async () => {
    // This used to ignore its own error, so any failure — most often a stale
    // auth token after a long-lived tab — left "Loading profile..." on screen
    // forever with no way out short of clearing localStorage by hand. Failures
    // now say what happened and offer the exit; an expired session signs
    // itself out to the login screen.
    const { data, error } = await supabase.from('profiles').select('*').eq('id', session.user.id).single();
    if (data) { setProfile(data); setProfileErr(null); return; }
    const msg = error?.message || 'No profile found for this login.';
    if (/JWT|token|expired|invalid/i.test(msg)) {
      try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* already dead */ }
      window.location.reload();
      return;
    }
    setProfileErr(msg);
  };

  useEffect(() => {
    refreshProfile();
  }, [session.user.id]);

  useEffect(() => {
    load();
    const ch = supabase.channel('backlog_projects')
      .on('postgres_changes', { event:'*', schema:'public', table:'backlog_projects' }, load)
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, []);

  const load = async () => {
    const { data } = await supabase.from('backlog_projects').select('*').eq('archived', false).order('created_at');
    setProjects(data || []);
    if (!activeProject && data?.length) setActiveProject(data[0]);
  };

  const signOut = async () => {
    try {
      await supabase.auth.signOut({ scope: 'global' });
    } catch {
      await supabase.auth.signOut({ scope: 'local' });
    }
  };

  // Navigate to a CRM record detail view
  const navigateTo = (type, id) => {
    if (type === 'company') { setView('company_detail'); setDetailId(id); }
    else if (type === 'contact') { setView('contact_detail'); setDetailId(id); }
    else if (type === 'location') { setView('location_detail'); setDetailId(id); }
    else if (type === 'deal') { setView('deal_detail'); setDetailId(id); }
    else if (type === 'onboarding') { setView('onboarding_detail'); setDetailId(id); }
    else if (type === 'ticket') { setView('ticket_detail'); setDetailId(id); }
    else if (type === 'feature_request') { setView('feature_request_detail'); setDetailId(id); }
    else if (type === 'project') { setView('project_detail'); setDetailId(id); }
    else if (type === 'task') { setView('task_detail'); setDetailId(id); }
    else if (type === 'lead') { if (id) { setView('lead_detail'); setDetailId(id); } else setView('leads'); }
    else if (type === 'quote') { setView('quote_detail'); setDetailId(id); }
    else if (type === 'processing') { setView('processing'); }
    else if (type === 'inv_to_order') { setView('inv_to_order'); }
    else if (type === 'invoice') { setView('invoice_detail'); setDetailId(id); }
    else if (type === 'bill') { setView('bill_detail'); setDetailId(id); }
    else if (type === 'expense') { setView('expense_detail'); setDetailId(id); }
    else if (type === 'account') { setView('account'); }
    else if (type === 'my_pay' || type === 'payroll') { setView(type); setDetailId(null); }
    else if (type === 'inbox') { setView('inbox'); }
    else if (type === 'calendar') { setView('calendar'); }
    else if (type === 'booking') { setView('bookings'); }
    else if (type === 'chat') { setView('chat'); }
    // List shortcuts (used by My Work "View all")
    else if (type === 'ticket_list') { setView('tickets'); }
    else if (type === 'task_list') { setView('tasks'); }
    else if (type === 'deal_list') { setView('deals'); }
    else if (type === 'lead_list') { setView('leads'); }
  };

  // Deep link from a notification email or chat message: ?open=<type>:<id>
  // performs exactly the navigation the in-app bell would (NotificationBell
  // calls onNavigate(entity_type, link_id) — the emails now carry that same
  // pair in the URL). Runs once the profile is loaded, then strips the param
  // so refresh and bookmarks behave normally. A malformed link just lands on
  // the dashboard, as before.
  useEffect(() => {
    if (!profile) return;
    try {
      const q = new URLSearchParams(window.location.search);
      const target = q.get('open');
      if (!target) return;
      const [type, id] = target.split(':');
      if (type) navigateTo(type, id || null);
      q.delete('open');
      const rest = q.toString();
      window.history.replaceState({}, '', window.location.pathname + (rest ? `?${rest}` : ''));
    } catch { /* bad link — default view */ }
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!profile) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-sm">
        {profileErr ? (
          <>
            <div className="text-red-600 max-w-md text-center">Couldn't load your profile: {profileErr}</div>
            <button
              onClick={async () => { try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* stale */ } localStorage.clear(); window.location.reload(); }}
              className="px-4 py-2 rounded-xl border border-bdr text-paper hover:bg-card">
              Sign out and try again
            </button>
          </>
        ) : <div className="text-muted">Loading profile...</div>}
      </div>
    );
  }

  // Scope follows what you are looking at, so the same question means
  // something different on a ticket than on the dashboard.
  const askScope = (() => {
    if (view === 'ticket_detail' && detailId) return { type: 'ticket', id: detailId };
    if (view === 'company_detail' && detailId) return { type: 'company', id: detailId };
    if (view === 'tickets' || view === 'inbox') return { type: 'support' };
    return { type: 'overview' };
  })();

  // The tabs above the Money screens that share a menu item.
  const money = (screen) => <MoneyTabs view={view} onGo={setView} allow={(need) => needOk(profile, need)}>{screen}</MoneyTabs>;

  const renderMain = () => {
    switch (view) {
      case 'work':
      case 'work_board':
        return <WorkBoard profile={profile} onNavigate={(k, id) => (id ? navigateTo(k, id) : setView(k))} initialTab="board" />;
      case 'people':
        return <WorkBoard profile={profile} onNavigate={(k, id) => (id ? navigateTo(k, id) : setView(k))} initialTab="people" />;
      case 'work_timeline':
        return <Timeline profile={profile} onNavigate={(k, id) => (id ? navigateTo(k, id) : setView(k))} />;
      case 'work_calendar':
        return <WorkCalendar profile={profile} onNavigate={(k, id) => (id ? navigateTo(k, id) : setView(k))} />;
      case 'today':
        return <TodayPanel profile={profile} onNavigate={navigateTo} />;
      // Kept reachable on purpose while the redesign settles: if Today has a
      // bad day, the old screen is one nav click away rather than a revert.
      case 'mywork':
        return <MyWork profile={profile} onNavigate={navigateTo} />;
      case 'inbox':
        if (isMobile) return <MobileInbox profile={profile} onNavigate={navigateTo} />;
        return <InboxPanel profile={profile} onNavigate={navigateTo} />;
      case 'calendar':
        return <CalendarPanel profile={profile} onNavigate={navigateTo} />;
      case 'chat':
        return <ChatPanel profile={profile} onNavigate={navigateTo} />;
      case 'users':
        return <UsersPanel profile={profile} />;
      case 'features':
        return activeProject ? <FeaturesPanel project={activeProject} profile={profile} /> : null;
      case 'guides':
        return activeProject ? <GuidesPanel project={activeProject} profile={profile} /> : null;
      case 'companies':
        return <CompanyList profile={profile} onSelect={(id) => navigateTo('company', id)} />;
      case 'company_detail':
        return <CompanyDetail companyId={detailId} profile={profile}
          onClose={() => setView('companies')} onNavigate={navigateTo} onCreateLead={startLead} />;
      case 'contacts':
        return <ContactList profile={profile} onSelect={(id) => navigateTo('contact', id)} />;
      case 'contact_detail':
        return <ContactDetail contactId={detailId} profile={profile}
          onClose={() => setView('contacts')} onNavigate={navigateTo} onCreateLead={startLead} />;
      case 'locations':
        return <LocationList profile={profile} onSelect={(id) => navigateTo('location', id)} onNavigate={navigateTo} />;
      case 'location_detail':
        return <LocationDetail locationId={detailId} profile={profile}
          onClose={() => setView('locations')} onNavigate={navigateTo} onCreateLead={startLead} />;
      case 'leads':
        return <LeadBoard profile={profile} onNavigate={navigateTo} prefill={leadPrefill} onPrefillConsumed={() => setLeadPrefill(null)} />;
      case 'lead_detail':
        return <LeadDetail leadId={detailId} profile={profile} onClose={() => setView('leads')} onNavigate={navigateTo} />;
      case 'deals':
        return <DealBoard profile={profile} onSelectDeal={(id) => { setView('deal_detail'); setDetailId(id); }} onNavigate={navigateTo} />;
      case 'deal_detail':
        return <DealDetail dealId={detailId} profile={profile} onClose={() => setView('deals')} onNavigate={navigateTo} />;
      case 'onboarding':
        return <OnboardingBoard profile={profile} onSelectOnboarding={(id) => { setView('onboarding_detail'); setDetailId(id); }} onNavigate={navigateTo} />;
      case 'onboarding_detail':
        return <OnboardingDetail onboardingId={detailId} profile={profile} onClose={() => setView('onboarding')} onNavigate={navigateTo} />;
      case 'tickets':
        return <TicketList profile={profile} onSelect={(id) => { setView('ticket_detail'); setDetailId(id); }} onNavigate={navigateTo} />;
      case 'ticket_detail':
        return <TicketDetail key={detailId} ticketId={detailId} profile={profile} onClose={() => setView('tickets')} onNavigate={navigateTo} />;
      case 'modules':
        return <ModulesPanel profile={profile} />;
      case 'feature_requests':
        return <FeatureRequestList profile={profile} onSelect={(id) => { setView('feature_request_detail'); setDetailId(id); }} />;
      case 'feature_request_detail':
        return <FeatureRequestDetail requestId={detailId} profile={profile} onClose={() => setView('feature_requests')} onNavigate={navigateTo} />;
      case 'releases':
        return <ReleaseList profile={profile} onSelect={(id) => { setView('release_detail'); setDetailId(id); }} />;
      case 'release_detail':
        return <ReleaseDetail releaseId={detailId} profile={profile} onClose={() => setView('releases')} />;
      case 'reporting':
        return <ReportingDashboard profile={profile} onNavigate={navigateTo} />;
      case 'sales_performance':
        return <SalesPerformance profile={profile} onNavigate={navigateTo} />;
      case 'inv_dashboard':
        return <InvDashboard profile={profile} onNavigate={(t, id) => t === 'view' ? setView(id) : navigateTo(t, id)} />;
      case 'inv_stock':
        return <StockView profile={profile} onNavigate={navigateTo} />;
      case 'inv_in':
        return <StockInView profile={profile} />;
      case 'inv_out':
        return <StockOutView profile={profile} onNavigate={navigateTo} />;
      case 'inv_purchasing':
      case 'inv_orders':
        return <PurchasingView profile={profile} initialTab="orders" />;
      case 'inv_shipments':
        return <PurchasingView profile={profile} initialTab="transit" />;
      case 'inv_to_order':
        return <PurchasingView profile={profile} initialTab="to_order" />;
      case 'inv_suppliers':
        return <PurchasingView profile={profile} initialTab="suppliers" />;
      case 'inv_stocktake':
        return <StocktakeView profile={profile} />;
      case 'inv_reports':
        return <InvReportsView />;
      case 'data':
        return <DataPanel profile={profile} />;
      case 'products':
        return <ProductsPanel profile={profile} />;
      case 'quote_detail':
        return <QuoteBuilder quoteId={detailId} profile={profile} onClose={() => setView('quotes')} onNavigate={navigateTo} />;
      case 'settings':
        return <SettingsPanel profile={profile} />;
      case 'account':
        return <AccountPanel profile={profile} onSaved={refreshProfile} />;
      case 'my_pay':
        return <div className="h-full overflow-y-auto"><div className="max-w-[760px] mx-auto px-4 lg:px-8 py-6 lg:py-8 pb-28 lg:pb-10"><MyPay profile={profile} /></div></div>;
      case 'time':
        return <TimePanel profile={profile} onNavigate={navigateTo} />;
      case 'processing':
        return <PaymentsPanel profile={profile} onNavigate={navigateTo} />;
      case 'quotes':
        return <QuotesPanel profile={profile} onNavigate={navigateTo} />;
      case 'calls':
        return <CallLogPanel profile={profile} onNavigate={navigateTo} />;
      case 'invoices':
        return <InvoicesPanel profile={profile} onNavigate={navigateTo} />;
      case 'invoice_detail':
        return <InvoiceBuilder invoiceId={detailId} profile={profile} onClose={() => setView('invoices')} onNavigate={navigateTo} />;
      case 'money_home':
        return <MoneyHome profile={profile} onNavigate={navigateTo} onGo={setView} />;
      case 'posup_account':
        return needOk(profile, 'bank') ? <PosupAccount onNavigate={navigateTo} /> : <MoneyHome profile={profile} onNavigate={navigateTo} onGo={setView} />;
      case 'payroll':
        return needOk(profile, 'pay') ? <PayrollPanel profile={profile} onGo={setView} onNavigate={navigateTo} /> : <MoneyHome profile={profile} onNavigate={navigateTo} onGo={setView} />;
      case 'bills':
        return money(<BillsPanel profile={profile} onNavigate={navigateTo} />);
      case 'bill_detail':
        return <BillBuilder billId={detailId} profile={profile} onClose={() => setView('bills')} onNavigate={navigateTo} />;
      case 'ledger':
        return money(<LedgerPanel profile={profile} onNavigate={navigateTo} />);
      case 'what_i_owe':
        return money(<WhatIOwePanel profile={profile} onNavigate={navigateTo} />);
      case 'finance_categories':
        return money(<CategoriesPanel profile={profile} />);
      case 'finance_rates':
        return money(<RatesPanel profile={profile} />);
      case 'expenses':
        return money(<ExpensesPanel profile={profile} onNavigate={navigateTo} />);
      case 'expense_detail':
        return <ExpenseBuilder expenseId={detailId} profile={profile} onClose={() => setView('expenses')} onNavigate={navigateTo} />;
      case 'finance_vat':
        return money(<VatReturnPanel profile={profile} />);
      case 'bank_feed':
        return <BankFeedPanel profile={profile} onNavigate={navigateTo} />;
      case 'finance_reports':
        return money(<ReportsPanel profile={profile} onNavigate={navigateTo} />);
      case 'bookings':
        return <BookingsPanel profile={profile} />;
      case 'schedule':
        return <ScheduleView profile={profile} />;
      case 'handover':
        return <HandoverView profile={profile} onNavigate={navigateTo} />;
      case 'timesheets':
        return <TimesheetsView profile={profile} />;
      case 'timeoff':
        return <TimeOffView profile={profile} />;
      case 'staff':
        return <StaffView profile={profile} onOpenUsers={() => setView('users')} />;
      case 'departments':
        return <DepartmentsView profile={profile} />;
      case 'templates':
        return <TemplatesPanel profile={profile} />;
      case 'forms':
        return <FormsList profile={profile} onSelect={(id) => { setView('form_detail'); setDetailId(id); }} />;
      case 'form_detail':
        return <FormBuilder formId={detailId} profile={profile} onClose={() => setView('forms')} onNavigate={navigateTo} />;
      case 'tasks':
        return <TaskList profile={profile} onSelect={(id) => { setView('task_detail'); setDetailId(id); }} onNavigate={(k, id) => (id ? navigateTo(k, id) : setView(k))} />;
      case 'task_detail':
        return <TaskDetail key={detailId} taskId={detailId} profile={profile} backTo={prevScreen()} onClose={() => goBack('tasks')} onNavigate={navigateTo} />;
      case 'projects':
        return <ProjectList profile={profile} onSelect={(id) => { setView('project_detail'); setDetailId(id); }} onNavigate={(k, id) => (id ? navigateTo(k, id) : setView(k))} />;
      case 'project_templates':
        return <ProjectTemplates profile={profile} />;
      case 'project_detail':
        return <ProjectDetail key={detailId} projectId={detailId} profile={profile}
          backTo={prevScreen()}
          onClose={() => goBack('projects')}
          onSelectTask={(id) => { setView('task_detail'); setDetailId(id); }}
          onNavigate={navigateTo} />;
      case 'board':
      default:
        return activeProject
          ? <Board project={activeProject} profile={profile} onOpenItem={setOpenItem} />
          : <div className="h-full flex items-center justify-center text-muted text-sm">No projects yet. Create one from the sidebar.</div>;
    }
  };

  // Wrap setView so picking a nav item closes the mobile drawer
  const setViewMobile = (v) => { setView(v); setSidebarOpen(false); };

  return (
    <div className="h-full flex">
      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/40 z-30 lg:hidden" onClick={() => setSidebarOpen(false)} />
      )}
      {/* Sidebar: off-canvas drawer on mobile, static on desktop */}
      <div className={`fixed inset-y-0 left-0 z-40 flex shrink-0 transition-transform duration-200 lg:static lg:z-auto lg:translate-x-0 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <Sidebar
          profile={profile}
          projects={projects}
          activeProject={activeProject}
          setActiveProject={(p) => { setActiveProject(p); setViewMobile('board'); }}
          view={view}
          setView={setViewMobile}
          onSignOut={signOut}
          onRefresh={load}
          theme={theme}
          onNavigate={navigateTo}
        />
      </div>
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
      <div className="relative z-30 flex flex-wrap lg:flex-nowrap items-stretch border-b border-bdr">
        <button onClick={() => setSidebarOpen(true)}
          className="order-1 lg:hidden px-4 glass flex items-center text-paper text-xl shrink-0" title="Menu">{'☰'}</button>
        <div className="order-3 lg:order-1 w-full lg:w-auto lg:flex-1 min-w-0 border-t lg:border-t-0 border-bdr">
          <PhoneBar profile={profile} onNavigate={navigateTo} />
        </div>
        <div className="order-2 lg:order-2 flex-1 lg:flex-none flex items-center justify-end gap-2 px-3 glass">
          <TimerWidget profile={profile} onNavigate={navigateTo} />
          <GlobalSearch onNavigate={navigateTo} />
          <button onClick={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}
            className="w-9 h-9 rounded-xl flex items-center justify-center text-muted hover:text-paper hover:bg-card transition shrink-0"
            title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <button onClick={() => setAskOpen(true)} title="Ask about what you're looking at"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-ember/15 text-ember-deep border border-ember/25 hover:bg-ember/25 transition text-xs font-semibold">
            <Sparkles size={14} /> <span className="hidden sm:inline">Ask</span>
          </button>
          <NotificationBell profile={profile} onNavigate={navigateTo} />
        </div>
      </div>
      {/* Above <main>, not inside it: on a phone the page fills main's full height, so a bar
          inside main pushed the bottom of the page (the ticket reply box) out of reach (0.78.5). */}
      <WorkReminders profile={profile} view={view} detailId={detailId} />
      <main className={`flex-1 min-w-0 overflow-hidden lg:flex lg:flex-col ${WORK_VIEWS.has(view) ? 'work' : ''}`}>
        {/* The offline banner sits above the page and pushes it down (18); the Inbox draws its own. */}
        {isMobile && view !== 'inbox' && <OfflineBanner onView={() => setView('inbox')} />}
        <div className="contents lg:block lg:flex-1 lg:min-h-0">{renderMain()}</div>
      </main>
      </div>
      <AskPanel open={askOpen} onClose={() => setAskOpen(false)} scope={askScope} />
      {openItem && (
        <ItemDetail
          itemId={openItem}
          profile={profile}
          onClose={() => setOpenItem(null)}
        />
      )}
      <QuickAddCommand profile={profile} onNavigate={(k, id) => (id ? navigateTo(k, id) : setView(k))} context={view === 'project_detail' ? { projectId: detailId } : null} />
      <MobileNav profile={profile} view={view} onGo={(k) => { setDetailId(null); setView(k); }} />

    </div>
  );
}
