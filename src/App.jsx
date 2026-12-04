import { customerHostRedirect } from './lib/customerHost';
import { useEffect, useState } from 'react';
import { supabase } from './lib/supabase';
import { loadBranding } from './lib/branding';
import Auth from './components/Auth.jsx';
import Shell from './components/Shell.jsx';
import PublicForm from './components/PublicForm.jsx';
import PublicQuote from './components/PublicQuote.jsx';
import PublicInvoice from './components/PublicInvoice.jsx';
import PublicCardSetup from './components/PublicCardSetup.jsx';
import TicketUpload from './components/TicketUpload.jsx';
import PublicCreditNote from './components/PublicCreditNote.jsx';
import CustomerPortal from './components/CustomerPortal.jsx';
import BankCallback from './components/BankCallback.jsx';
import BookingPage from './components/BookingPage.jsx';
import OnboardingPack from './components/OnboardingPack.jsx';

// On the customer address, anything that is not a customer page goes to /account.
const hostRedirect = typeof window !== 'undefined' ? customerHostRedirect(window.location.hostname, window.location.pathname) : null;
if (hostRedirect) window.location.replace(hostRedirect);

export default function App() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  // Public, no-login form route: /f/<slug> (embeddable on any website)
  const formMatch = window.location.pathname.match(/^\/f\/([^/?#]+)/);
  // Customer's onboarding pack, no login: /onboarding/<token>
  const packMatch = window.location.pathname.match(/^\/onboarding\/([^/?#]+)/);
  // Public booking page, no login: /book/<slug>
  const bookMatch = window.location.pathname.match(/^\/book\/([^/?#]+)/);
  // Public quote route: /q/<token>
  const quoteMatch = window.location.pathname.match(/^\/q\/([^/?#]+)/);
  // Public invoice route: /i/<token>
  const invoiceMatch = window.location.pathname.match(/^\/i\/([^/?#]+)/);
  // Public card set up for monthly billing: /card/<token>
  const cardMatch = window.location.pathname.match(/^\/card\/([^/?#]+)/);
  // Public credit note route: /c/<token>
  const creditMatch = window.location.pathname.match(/^\/c\/([^/?#]+)/);
  // Customer photo upload for a ticket, no login: /u/<token>
  const uploadMatch = window.location.pathname.match(/^\/u\/([^/?#]+)/);
  // Customer billing portal, email code sign in: /account
  const accountMatch = /^\/account\/?$/.test(window.location.pathname);
  // Bank-feed OAuth return: /bank/callback?ref=<reference> (authenticated user)
  const bankCb = window.location.pathname.match(/^\/bank\/callback/);

  useEffect(() => {
    loadBranding(); // apply this instance's app name + brand colours
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  if (formMatch) {
    return <PublicForm slug={decodeURIComponent(formMatch[1])} />;
  }
  if (packMatch) {
    return <OnboardingPack token={decodeURIComponent(packMatch[1])} />;
  }
  if (bookMatch) {
    return <BookingPage slug={decodeURIComponent(bookMatch[1])} />;
  }
  if (quoteMatch) {
    return <PublicQuote token={decodeURIComponent(quoteMatch[1])} />;
  }
  if (invoiceMatch) {
    return <PublicInvoice token={decodeURIComponent(invoiceMatch[1])} />;
  }
  if (cardMatch) {
    return <PublicCardSetup token={decodeURIComponent(cardMatch[1])} />;
  }
  if (creditMatch) {
    return <PublicCreditNote token={decodeURIComponent(creditMatch[1])} />;
  }
  if (uploadMatch) {
    return <TicketUpload token={decodeURIComponent(uploadMatch[1])} />;
  }
  if (accountMatch) {
    return <CustomerPortal />;
  }
  if (bankCb) {
    return <BankCallback />;
  }

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center text-muted text-sm">
        Loading…
      </div>
    );
  }

  return session ? <Shell session={session}/> : <Auth/>;
}
