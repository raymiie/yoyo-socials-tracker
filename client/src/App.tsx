import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { useCallback, useEffect, useState } from 'react';
import { getAuthToken, logout as apiLogout, setAuthToken } from './api';
import { Payment } from './types';
import DebtPage from './components/DebtPage';
import ErrorBoundary from './components/ErrorBoundary';
import LoginPage from './components/LoginPage';
import OwedSummary from './components/OwedSummary';
import SocialForm from './components/SocialForm';
import SocialList from './components/SocialList';
import { SOCIALS_QUERY_KEY, useDashboard } from './hooks/useSocials';

type Route = 'dashboard' | 'debt' | 'login';

function parseRoute(pathname: string): Route {
  if (pathname === '/debt' || pathname === '/debt/') return 'debt';
  return 'dashboard';
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 5 * 1000, refetchOnWindowFocus: false },
  },
});

const App: React.FC = () => {
  const [currentRoute, setCurrentRoute] = useState<Route>(parseRoute(window.location.pathname));
  const [isAuthenticated, setIsAuthenticated] = useState(Boolean(getAuthToken()));

  const dashboard = useDashboard();

  useEffect(() => {
    const onPopState = () => {
      setCurrentRoute(parseRoute(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Clear a stale token: it has expired, or the server's signing key changed.
  useEffect(() => {
    if (!isAuthenticated) return;
    if (!dashboard.socialsQuery.isError) return;
    const err = dashboard.socialsQuery.error;
    const isAuthError =
      err instanceof Error &&
      (err.message.includes('401') ||
        err.message.toLowerCase().includes('unauthori') ||
        err.message.toLowerCase().includes('authentication required') ||
        err.message.toLowerCase().includes('invalid token'));
    if (!isAuthError) return;

    console.warn('Stale token detected — clearing and redirecting to login');
    setAuthToken(null);
    setIsAuthenticated(false);
    window.history.pushState({}, '', '/');
  }, [isAuthenticated, dashboard.socialsQuery.isError, dashboard.socialsQuery.error]);

  const handleLogin = useCallback((token: string) => {
    setAuthToken(token);
    // drop the 401 from loading socials before sign-in, or the stale-token check below logs straight back out
    void queryClient.resetQueries({ queryKey: SOCIALS_QUERY_KEY });
    setIsAuthenticated(true);
    setCurrentRoute('dashboard');
    window.history.pushState({}, '', '/');
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await apiLogout();
    } catch {
      // Ignore logout errors (token may be expired or body parser rejects empty body)
    }
    setAuthToken(null);
    setIsAuthenticated(false);
    setCurrentRoute('login');
    window.history.pushState({}, '', '/');
  }, []);

  const navigate = useCallback((route: Route, path: string) => {
    window.history.pushState({}, '', path);
    setCurrentRoute(route);
  }, []);

  if (!isAuthenticated) {
    return <LoginPage onLogin={handleLogin} />;
  }

  const navLink = (route: Route, label: string, path: string) => (
    <button
      type="button"
      onClick={() => navigate(route, path)}
      className={currentRoute === route ? 'primary' : ''}
    >
      {label}
    </button>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
          <div>
            <h1>Badminton Social Tracker</h1>
            <p className="app-subtitle">
              Track who owes you for sessions, split costs by formula, or set a fixed price to see
              potential profit.
            </p>
          </div>
          <nav className="app-nav">
            {navLink('dashboard', 'Dashboard', '/')}
            {navLink('debt', 'Debts', '/debt')}
            <button type="button" onClick={handleLogout} style={{ marginLeft: '0.5rem' }}>
              Logout
            </button>
          </nav>
        </div>
      </header>

      {dashboard.togglePaidMutation.isError ||
        dashboard.deletePaymentMutation.isError ||
        dashboard.deleteSocialMutation.isError ||
        dashboard.createSocialMutation.isError ||
        dashboard.socialsQuery.isError ? (
        <div className="error-banner">
          {dashboard.socialsQuery.error instanceof Error && dashboard.socialsQuery.error.message
            ? dashboard.socialsQuery.error.message
            : dashboard.togglePaidMutation.error instanceof Error &&
                dashboard.togglePaidMutation.error.message
              ? dashboard.togglePaidMutation.error.message
              : dashboard.deletePaymentMutation.error instanceof Error &&
                  dashboard.deletePaymentMutation.error.message
                ? dashboard.deletePaymentMutation.error.message
                : dashboard.deleteSocialMutation.error instanceof Error &&
                    dashboard.deleteSocialMutation.error.message
                  ? dashboard.deleteSocialMutation.error.message
                  : dashboard.createSocialMutation.error instanceof Error &&
                      dashboard.createSocialMutation.error.message
                    ? dashboard.createSocialMutation.error.message
                    : 'An error occurred'}
        </div>
      ) : null}

      {currentRoute === 'debt' ? (
        <DebtPage socials={dashboard.socials} onTogglePaid={dashboard.togglePaid} />
      ) : (
        <>
          <OwedSummary socials={dashboard.socials} onTogglePaid={dashboard.togglePaid} />

          <div className="main-grid">
            <SocialForm onCreateSocial={dashboard.createSocial} />
            <div>
              <SocialList
                socials={dashboard.socials}
                onTogglePaid={dashboard.togglePaid}
                onDeletePayment={dashboard.deletePayment}
                onDeleteSocial={dashboard.deleteSocial}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
};

const Root: React.FC = () => (
  <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </ErrorBoundary>
);

export default Root;
