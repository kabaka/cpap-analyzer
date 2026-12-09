import { createBrowserRouter, Navigate } from 'react-router-dom';
import { lazy, type ReactElement } from 'react';
import RootLayout from '@/components/layouts/RootLayout';
import { SuspenseWrapper } from '@/components/SuspenseWrapper';
import {
  Dashboard,
  SessionList,
  SessionDetail,
  SignalViewer,
  SessionComparison,
  Trends,
  ExploreHub,
  Correlations,
  EventExplorer,
  PressureOptimization,
  Breathing,
  Configurations,
  Reports,
  DataManagement,
  ImportWizard,
  Settings,
  HelpHome,
  HelpArticle,
  KeyboardShortcutsPage,
} from '@/lazyViews';

// Remove trailing slash for React Router's basename format
const basename = import.meta.env.BASE_URL.replace(/\/+$/, '') || '/';

// DEV/TEST-ONLY route list, spread into the route tree only in development. The
// `lazy(() => import(...))` for the WebGL fidelity-gate harness (ADR 0019, Stage
// 3) lives INSIDE the `import.meta.env.DEV` guard so the bundler drops BOTH the
// route AND the dynamic-import chunk from production builds — the harness is
// never present in `npm run build` output (verified: no FidelityHarness chunk
// and no `__fidelity__` route string in dist/).
function buildDevOnlyRoutes(): { path: string; element: ReactElement }[] {
  if (!import.meta.env.DEV) return [];
  const FidelityHarness = lazy(() => import('@/views/_dev/FidelityHarness'));
  return [
    {
      path: '__fidelity__',
      element: (
        <SuspenseWrapper>
          <FidelityHarness />
        </SuspenseWrapper>
      ),
    },
  ];
}

const devOnlyRoutes = buildDevOnlyRoutes();

export const router = createBrowserRouter(
  [
    {
      path: '/',
      element: <RootLayout />,
      children: [
        {
          index: true,
          element: (
            <SuspenseWrapper>
              <Dashboard />
            </SuspenseWrapper>
          ),
        },
        {
          path: 'sessions',
          children: [
            {
              index: true,
              element: (
                <SuspenseWrapper>
                  <SessionList />
                </SuspenseWrapper>
              ),
            },
            {
              path: ':sessionId',
              element: (
                <SuspenseWrapper>
                  <SessionDetail />
                </SuspenseWrapper>
              ),
              children: [
                {
                  path: 'signals',
                  element: (
                    <SuspenseWrapper>
                      <SignalViewer />
                    </SuspenseWrapper>
                  ),
                },
              ],
            },
            {
              path: 'compare',
              element: (
                <SuspenseWrapper>
                  <SessionComparison />
                </SuspenseWrapper>
              ),
            },
          ],
        },
        {
          path: 'trends',
          element: (
            <SuspenseWrapper>
              <Trends />
            </SuspenseWrapper>
          ),
        },
        {
          path: 'explore',
          children: [
            {
              index: true,
              element: (
                <SuspenseWrapper>
                  <ExploreHub />
                </SuspenseWrapper>
              ),
            },
            {
              path: 'events',
              element: (
                <SuspenseWrapper>
                  <EventExplorer />
                </SuspenseWrapper>
              ),
            },
            {
              path: 'correlations',
              element: (
                <SuspenseWrapper>
                  <Correlations />
                </SuspenseWrapper>
              ),
            },
            {
              path: 'pressure',
              element: (
                <SuspenseWrapper>
                  <PressureOptimization />
                </SuspenseWrapper>
              ),
            },
            {
              path: 'breathing',
              element: (
                <SuspenseWrapper>
                  <Breathing />
                </SuspenseWrapper>
              ),
            },
            {
              path: 'configs',
              element: (
                <SuspenseWrapper>
                  <Configurations />
                </SuspenseWrapper>
              ),
            },
          ],
        },
        // Legacy redirects: the old "Analysis" routes were reorganized into the
        // "Explore" hub. Preserve existing bookmarks and deep links. `replace`
        // avoids polluting browser history with the deprecated path.
        {
          path: 'analysis',
          children: [
            { index: true, element: <Navigate to="/explore" replace /> },
            { path: 'statistical', element: <Navigate to="/explore/correlations" replace /> },
            {
              path: 'integrations',
              element: <Navigate to="/explore/correlations?tab=cross-source" replace />,
            },
            { path: 'events', element: <Navigate to="/explore/events" replace /> },
            { path: 'pressure', element: <Navigate to="/explore/pressure" replace /> },
          ],
        },
        {
          path: 'reports',
          element: (
            <SuspenseWrapper>
              <Reports />
            </SuspenseWrapper>
          ),
        },
        {
          path: 'data',
          children: [
            {
              index: true,
              element: (
                <SuspenseWrapper>
                  <DataManagement />
                </SuspenseWrapper>
              ),
            },
            {
              path: 'import',
              element: (
                <SuspenseWrapper>
                  <ImportWizard />
                </SuspenseWrapper>
              ),
            },
          ],
        },
        {
          path: 'settings',
          element: (
            <SuspenseWrapper>
              <Settings />
            </SuspenseWrapper>
          ),
        },
        {
          path: 'help',
          children: [
            {
              index: true,
              element: (
                <SuspenseWrapper>
                  <HelpHome />
                </SuspenseWrapper>
              ),
            },
            {
              path: 'keyboard-shortcuts',
              element: (
                <SuspenseWrapper>
                  <KeyboardShortcutsPage />
                </SuspenseWrapper>
              ),
            },
            {
              path: ':topic',
              element: (
                <SuspenseWrapper>
                  <HelpArticle />
                </SuspenseWrapper>
              ),
            },
          ],
        },
        ...devOnlyRoutes,
      ],
    },
  ],
  { basename },
);
