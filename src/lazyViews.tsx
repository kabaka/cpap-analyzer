/**
 * Lazy-loaded route views.
 *
 * Kept in a module that exports only components so React Fast Refresh can
 * hot-swap them; `router.tsx` (which exports the router object) imports them.
 * The DEV-only FidelityHarness is deliberately NOT declared here: its lazy
 * import stays inside the `import.meta.env.DEV` guard in `router.tsx` so it is
 * tree-shaken from production builds.
 *
 * @module lazyViews
 */
import { lazy } from 'react';

export const Dashboard = lazy(() => import('@/views/Dashboard/Dashboard'));
export const SessionList = lazy(() => import('@/views/Sessions/SessionList'));
export const SessionDetail = lazy(() => import('@/views/Sessions/SessionDetail'));
// Keyed wrapper around SignalViewer — forces a remount per `:sessionId` so
// per-session state does not leak between sessions. See KeyedSignalViewer.
export const SignalViewer = lazy(() => import('@/views/Sessions/KeyedSignalViewer'));
export const SessionComparison = lazy(() => import('@/views/Sessions/SessionComparison'));
export const Trends = lazy(() => import('@/views/Trends/Trends'));
export const ExploreHub = lazy(() => import('@/views/Explore/ExploreHub'));
export const Correlations = lazy(() => import('@/views/Explore/Correlations'));
export const EventExplorer = lazy(() => import('@/views/Explore/EventExplorer/EventExplorer'));
export const PressureOptimization = lazy(() => import('@/views/Explore/PressureOptimization'));
export const Breathing = lazy(() => import('@/views/Explore/Breathing/Breathing'));
export const Configurations = lazy(() => import('@/views/Explore/Configurations/Configurations'));
export const Reports = lazy(() => import('@/views/Reports/Reports'));
export const DataManagement = lazy(() => import('@/views/DataManagement/DataManagement'));
export const ImportWizard = lazy(() => import('@/views/DataManagement/ImportWizard'));
export const Settings = lazy(() => import('@/views/Settings/Settings'));
export const HelpHome = lazy(() => import('@/views/Help/HelpHome'));
export const HelpArticle = lazy(() => import('@/views/Help/HelpArticle'));
export const KeyboardShortcutsPage = lazy(() => import('@/views/Help/KeyboardShortcutsPage'));
