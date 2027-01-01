import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, ScrollRestoration, useLocation } from 'react-router-dom';
import { AUTH_LOST_EVENT, type Role } from './api';
import { keepScreens, registerShell } from './lib/offline';
import { startOutbox } from './lib/outbox';
import { DemoBanner } from './components/DemoBanner';
import { Layout } from './components/Layout';
import { SharingBar } from './components/Tracking';
import { PublicShell } from './components/PublicShell';
import { RouteError } from './components/RouteError';
import { btnCls, BusyLabel, ErrorStamp, isRetryable, Skeleton, Toaster } from './components/ui';
import { I18nProvider, useT } from './lib/i18n';
import { HOME_FOR, useAccount } from './lib/session';
import './index.css';

// Device marks on <html>, set before the first render (D-060, index.css).
// - html.lite: a low-end phone or a data saver. No glass on the bars, no
//   skeleton pulse, no lot-tile rise, no photo fades.
// - html[data-contrast="more"]: the Outdoor contrast switch in the account
//   sheet, remembered per device. Storage can be blocked (private windows), so
//   every read is guarded and the page renders the same without it.
(function markDevice() {
  const html = document.documentElement;
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  const lowMemory = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 2;
  const fewCores = typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 4;
  if (lowMemory || fewCores || nav.connection?.saveData) html.classList.add('lite');
  try {
    if (window.localStorage.getItem('f2m.contrast') === 'more') html.dataset.contrast = 'more';
  } catch {
    // No storage: the system's own prefers-contrast setting still applies.
  }
})();

// Route-level code splitting: each page ships as its own chunk, so a phone on
// mobile data pays only for the surface it opens (the QR library, for one,
// rides the contract/trace chunks instead of the login path).
//
// Pages load through the router's own `lazy`, not React.lazy + Suspense: the
// router fetches the next page's code BEFORE it switches, so the current page
// stays on screen until the new one is ready. With React.lazy every first
// visit to a tab flashed "Loading…" in place of the page.
const pages = {
  landing: () => import('./pages/Landing').then((m) => ({ Component: m.LandingPage })),
  notFound: () => import('./pages/NotFound').then((m) => ({ Component: m.NotFoundPage })),
  login: () => import('./pages/Login').then((m) => ({ Component: m.LoginPage })),
  publicTrace: () => import('./pages/PublicTrace').then((m) => ({ Component: m.PublicTracePage })),
  market: () => import('./pages/Marketplace').then((m) => ({ Component: m.MarketplacePage })),
  lotDetail: () => import('./pages/LotDetail').then((m) => ({ Component: m.LotDetailPage })),
  orders: () => import('./pages/Orders').then((m) => ({ Component: m.OrdersPage })),
  contracts: () => import('./pages/Contracts').then((m) => ({ Component: m.ContractsPage })),
  prices: () => import('./pages/Prices').then((m) => ({ Component: m.PricesPage })),
  impact: () => import('./pages/Impact').then((m) => ({ Component: m.ImpactPage })),
  driverJobs: () => import('./pages/DriverJobs').then((m) => ({ Component: m.DriverJobsPage })),
  farmerDashboard: () => import('./pages/FarmerDashboard').then((m) => ({ Component: m.FarmerDashboardPage })),
  group: () => import('./pages/Group').then((m) => ({ Component: m.GroupPage })),
  demandDetail: () => import('./pages/DemandDetail').then((m) => ({ Component: m.DemandDetailPage })),
  contractDetail: () => import('./pages/ContractDetail').then((m) => ({ Component: m.ContractDetailPage })),
  trace: () => import('./pages/Trace').then((m) => ({ Component: m.TracePage })),
  phone: () => import('./pages/Phone').then((m) => ({ Component: m.PhonePage })),
  demo: () => import('./pages/Demo').then((m) => ({ Component: m.DemoPage })),
  deal: () => import('./pages/Deal').then((m) => ({ Component: m.DealPage })),
  admin: () => import('./pages/Admin').then((m) => ({ Component: m.AdminPage })),
  inspector: () => import('./pages/Inspector').then((m) => ({ Component: m.InspectorPage })),
  reportPrice: () => import('./pages/ReportPrice').then((m) => ({ Component: m.ReportPricePage })),
  help: () => import('./pages/Help').then((m) => ({ Component: m.HelpPage })),
  helpCase: () => import('./pages/Help').then((m) => ({ Component: m.HelpCasePage })),
  privacy: () => import('./pages/Privacy').then((m) => ({ Component: m.PrivacyPage })),
  terms: () => import('./pages/Terms').then((m) => ({ Component: m.TermsPage })),
  demoPanel: () => import('./pages/DemoPanel').then((m) => ({ Component: m.DemoPanelPage })),
  demoStage: () => import('./pages/DemoStage').then((m) => ({ Component: m.DemoStagePage })),
};

// Once a signed-in person's account is known and the browser is idle, fetch
// the code for the pages that role actually uses, so the first tap on a tab
// switches without waiting. Never on a data saver or a 2G connection, and
// never for a visitor (public pages do not render RequireAuth).
const WARM_FOR: Record<Role, Array<keyof typeof pages>> = {
  buyer: ['market', 'lotDetail', 'orders', 'contracts', 'prices', 'deal'],
  farmer: ['farmerDashboard', 'prices', 'deal'],
  driver: ['driverJobs', 'deal'],
};
let warmed = false;
function warmFor(role: Role) {
  if (warmed) return;
  warmed = true;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || /2g/.test(conn?.effectiveType ?? '')) return;
  const run = () => WARM_FOR[role].forEach((name) => void pages[name]().catch(() => undefined));
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 2000);
}

const queryClient = new QueryClient({
  defaultOptions: {
    // A 403 or 404 will not change on a second try: show the dead end at once.
    queries: { retry: (count, err) => isRetryable(err) && count < 1, refetchOnWindowFocus: true },
    // A mutation made offline fails at once with the connection message; it is
    // never paused and replayed later. Money and consent are never queued.
    mutations: { networkMode: 'always' },
  },
});

keepScreens(queryClient);
startOutbox(queryClient);
// The dev server must not be cached, so the shell worker is for built copies only.
if (import.meta.env.PROD) registerShell();

// An API call came back 401 (the login expired or was revoked elsewhere):
// check the account again. RequireAuth then sends the person to
// /login?next=… with no page reload, so nothing typed elsewhere is lost.
window.addEventListener(AUTH_LOST_EVENT, () => {
  void queryClient.invalidateQueries({ queryKey: ['account'] });
});

/**
 * One signed-in person per browser (D-047): a Supabase login linked to one
 * F2M role. With a role named, only that role passes and anyone else goes to
 * their own home; with none, any signed-in role passes.
 * Waiting on the account matters: the session check is async, and deciding
 * before it lands would bounce a signed-in person to /login on every refresh.
 * "Could not check" (no signal, a server fault) is not "signed out": it shows
 * a retry and never the login form.
 */
function RequireAuth({ role }: { role?: Role }) {
  const { loading, account, error, refetch, fetching } = useAccount();
  const { pathname, search } = useLocation();
  useEffect(() => {
    if (account) warmFor(account.role);
  }, [account]);
  if (loading) return <PageLoading />;
  if (error) return <AccountUnreachable onRetry={refetch} retrying={fetching} />;
  if (!account) return <Navigate to={`/login?next=${encodeURIComponent(pathname + search)}`} replace />;
  if (role && account.role !== role) return <Navigate to={HOME_FOR[account.role]} replace />;
  return <Outlet />;
}

function AccountUnreachable({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) {
  const { t } = useT();
  return (
    <div className="min-h-screen bg-[var(--bg-grouped)]">
      <div aria-hidden className="h-16 lg:h-[72px]" />
      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-8">
        <ErrorStamp message={t('web.account.unreachable', 'We could not check your account. Your connection may be weak.')} />
        <div>
          {/* aria-disabled, not disabled: focus stays on the button while it checks. */}
          <button
            type="button"
            className={btnCls}
            aria-disabled={retrying || undefined}
            aria-busy={retrying || undefined}
            onClick={() => {
              if (!retrying) onRetry();
            }}
          >
            <BusyLabel busy={retrying} label={t('web.common.retry', 'Retry')} busyLabel={t('web.common.retrying', 'Retrying…')} />
          </button>
        </div>
        <Skeleton lines={4} />
      </main>
    </div>
  );
}

/**
 * Shown only for the very first page of a visit, while its code or the
 * account arrives: the header's height and a few shimmering lines, and only
 * after 150ms, so a fast load never flashes it.
 */
function PageLoading() {
  const { t } = useT();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setShown(true), 150);
    return () => window.clearTimeout(id);
  }, []);
  return (
    <div className="min-h-screen bg-[var(--bg-grouped)]">
      <div aria-hidden className="h-16 lg:h-[72px]" />
      <main id="main" tabIndex={-1} aria-busy="true" className="mx-auto w-full max-w-[1400px] px-4 py-8 sm:px-6">
        {shown && <Skeleton lines={4} label={t('web.common.loading', 'Loading')} />}
      </main>
    </div>
  );
}

/**
 * /prices and /privacy are open to everyone: a signed-in person sees it in their own shell
 * with the tab bar, a visitor sees it in the public shell. No redirect either way.
 */
function OpenToAll() {
  const { loading, account } = useAccount();
  useEffect(() => {
    if (account) warmFor(account.role);
  }, [account]);
  if (loading) return <PageLoading />;
  return account ? <Layout /> : <PublicShell />;
}

/** The hosted site's address: search engines are pointed at it, whichever copy is open. */
const SITE = 'https://farm-2-market.vercel.app';

// Root: scroll restoration for every page. A new page opens at the top; Back
// and Forward return to where you were.
// (The chunk-reload guard is a timestamp RouteError keeps; nothing here clears it.)
function Root() {
  // index.html names the home page as canonical. Every route is served from
  // that one file, so once the app runs the link follows the page being read
  // (its path, no query), or /prices would claim to be a copy of the home page.
  const { pathname } = useLocation();
  useEffect(() => {
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', `${SITE}${pathname}`);
  }, [pathname]);
  return (
    <>
      <ScrollRestoration />
      {/* Demo mode only (DEMO_MODE): "Simulation" on every page, above everything, never closed. */}
      <DemoBanner />
      <Outlet />
      {/* On every page, so location is never shared without a Stop in sight. */}
      <SharingBar />
    </>
  );
}

const router = createBrowserRouter([
  {
    element: <Root />,
    errorElement: <RouteError standalone />,
    HydrateFallback: PageLoading,
    children: [
      // The public front door (D-048); a signed-in person sees "Open your desk".
      { path: '/', lazy: pages.landing },
      { path: '/login', lazy: pages.login },
      // Old per-role login links stay alive (deploying live, no dead links).
      { path: '/driver/login', element: <Navigate to="/login" replace /> },
      { path: '/farmer/login', element: <Navigate to="/login" replace /> },
      { path: '/auth', element: <Navigate to="/login" replace /> },
      // The QR destination, public by design (D-033), no auth wrapper.
      { path: '/t/:lotId', lazy: pages.publicTrace },
      // The handset simulator has no web login: a phone identifies itself by
      // the number it dials from, exactly as it does on a real shortcode.
      { path: '/phone', lazy: pages.phone },
      // The booth poster: QR codes to the Demo phone, printable on one A4 sheet. Public, no login.
      { path: '/demo', lazy: pages.demo },
      // The reviewer's desk. Its own shell and its own sign-in check: a reviewer has no
      // buyer, farmer or driver profile, and the server decides (403) who may use it.
      { path: '/admin', lazy: pages.admin, errorElement: <RouteError standalone /> },
      // The independent inspector's jobs. Same idea: no profile needed, the server decides.
      { path: '/inspector', lazy: pages.inspector, errorElement: <RouteError standalone /> },
      // The presenter's controls (docs/DEMO.md): demo mode only, behind the presenter key; no login.
      { path: '/demo/panel', lazy: pages.demoPanel, errorElement: <RouteError standalone /> },
      // The stage view for a projector (docs/DEMO.md): the farmer's phone beside the buyer's pages. Same key.
      { path: '/demo/stage', lazy: pages.demoStage, errorElement: <RouteError standalone /> },
      // A price reporter's page, same idea: no profile needed, the server decides who may report.
      { path: '/report-price', lazy: pages.reportPrice, errorElement: <RouteError standalone /> },
      // The privacy notice is readable before signing up.
      {
        path: '/privacy',
        element: <OpenToAll />,
        errorElement: <RouteError standalone />,
        children: [{ errorElement: <RouteError />, children: [{ index: true, lazy: pages.privacy }] }],
      },
      {
        path: '/terms',
        element: <OpenToAll />,
        errorElement: <RouteError standalone />,
        children: [{ errorElement: <RouteError />, children: [{ index: true, lazy: pages.terms }] }],
      },
      // Prices belongs to no single role, and to visitors too.
      {
        path: '/prices',
        element: <OpenToAll />,
        errorElement: <RouteError standalone />,
        children: [{ errorElement: <RouteError />, children: [{ index: true, lazy: pages.prices }] }],
      },
      // F2M's impact on one screen, for judges and visitors: aggregates only, no login.
      {
        path: '/impact',
        element: <OpenToAll />,
        errorElement: <RouteError standalone />,
        children: [{ errorElement: <RouteError />, children: [{ index: true, lazy: pages.impact }] }],
      },
      {
        // One signed-in shell for every role, so moving between tabs keeps the
        // same header and its sliding tab highlight.
        element: <RequireAuth />,
        children: [
          {
            element: <Layout />,
            errorElement: <RouteError standalone />,
            children: [
              {
                // A page that crashes shows the error page under the header,
                // so the way to every other tab stays on screen.
                errorElement: <RouteError />,
                children: [
                  {
                    element: <RequireAuth role="buyer" />,
                    children: [
                      { path: '/market', lazy: pages.market },
                      { path: '/orders', lazy: pages.orders },
                      { path: '/contracts', lazy: pages.contracts },
                      { path: '/demands/:id', lazy: pages.demandDetail },
                      { path: '/contracts/:id', lazy: pages.contractDetail },
                      { path: '/lots/:id', lazy: pages.lotDetail },
                      { path: '/lots/:id/trace', lazy: pages.trace },
                      // M26 consolidation: old URLs stay alive (deploying live, no dead links).
                      { path: '/demands', element: <Navigate to="/orders" replace /> },
                      { path: '/engine', element: <Navigate to="/orders" replace /> },
                      { path: '/consolidate', element: <Navigate to="/market?mode=pool" replace /> },
                      { path: '/traceability', element: <Navigate to="/contracts" replace /> },
                    ],
                  },
                  {
                    element: <RequireAuth role="farmer" />,
                    children: [
                      { path: '/farmer/dashboard', lazy: pages.farmerDashboard },
                      { path: '/groups/:id', lazy: pages.group },
                    ],
                  },
                  {
                    element: <RequireAuth role="driver" />,
                    children: [{ path: '/driver/jobs', lazy: pages.driverJobs }],
                  },
                  // One sale, one page, whoever you are in it: the server decides who may see it.
                  { path: '/deals/:id', lazy: pages.deal },
                  // Report a problem and follow it, for every role.
                  { path: '/help', lazy: pages.help },
                  { path: '/help/:id', lazy: pages.helpCase },
                ],
              },
            ],
          },
        ],
      },
      // A mistyped or stale link lands somewhere friendly, not on a blank page.
      { path: '*', lazy: pages.notFound },
    ],
  },
]);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <RouterProvider router={router} />
        <Toaster />
      </I18nProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
