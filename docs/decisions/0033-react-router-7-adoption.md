# 0033 — Adopt React Router 7 with Synchronous Router Updates

## Status

Accepted

## Context

React Router provides the app's routing and deep-linkable URL state (see [0002](0002-react-typescript-frontend-stack.md) and [0004](0004-zustand-state-management.md)). The app was on `react-router-dom` 6.30.4.

Dependabot proposed upgrading to 7.0.0. `npm audit` on 6.30.4 reports high-severity advisories against `react-router` for versions 6.0.0–7.17.0, covering cross-site scripting / open-redirect and denial-of-service classes. 7.0.0 sits inside that range, so the proposed bump would not have closed them. 7.18.7, the latest 7.x release, is outside the range; after upgrading, `npm audit` reports no router advisories.

Packaging changes in v7: `@remix-run/router` is folded into `react-router`, and `react-router-dom` is a thin re-export of it. New transitive dependencies are `cookie` and `set-cookie-parser`. v7 requires Node >= 20; CI already runs Node 22.

None of the documented v6 → v7 migration items apply to this codebase: no `future` flags are set, and it uses no loaders, actions, fetchers, `json`/`defer`, `fallbackElement`, splat routes, or relative `../` links. `useNavigate` is only called in event handlers and effects.

One behavioural change does apply. v7's `RouterProvider` wraps router state updates in `React.startTransition` by default; in v6 this required the opt-in `future.v7_startTransition` flag, which this app never enabled. With the v7 default, a real regression was reproduced: the debounced store-to-URL sync (`src/hooks/useURLState.ts`, `setSearchParams` with `replace`) fired while the transition to the lazy `/settings#ai-insights` route was still deferred. It replaced the URL without the hash before the transition committed, so Settings mounted on the General tab. E2E `ai-insights.spec.ts:349` failed 5/24 runs on Chromium, versus 0/16 on 6.30.4. The behaviour is configurable through `RouterProvider`'s `useTransitions` prop (`false` disables the `startTransition` / `useOptimistic` wrapping).

Options considered:

- **(a) Stay on 6.x.** Rejected: leaves the high-severity advisories open.
- **(b) Adopt v7 with default transitions and harden every URL-state reader and writer.** A prior attempt did this (a live-location tracker via `router.subscribe()`, navigate-with-hash writes, a guard in Event Explorer). Rejected for this upgrade: larger change surface, behaviour changes beyond the version bump, and it still needed a follow-up fix. It can be revisited as its own decision if transition-based navigation UX is wanted later.
- **(c) Migrate off React Router.** Out of scope for a security upgrade.
- **(d) Adopt v7 and opt out of transitions.** Chosen.

## Decision

Upgrade `react-router-dom` / `react-router` to 7.18.7 and render `<RouterProvider router={router} useTransitions={false} />` in `src/App.tsx`. This preserves v6's synchronous router-update semantics, which the app was built and tested against, so the upgrade closes the advisories without changing navigation behaviour.

Because `react-router-dom` is now a re-export, `vite.config.ts` `manualChunks` also places `node_modules/react-router/` in the `vendor` chunk alongside `react-router-dom`.

## Consequences

### Positive

- The high-severity `react-router` advisories are closed.
- The app is on a maintained major version.
- No change in navigation behaviour; existing unit and E2E coverage continues to describe the app as it behaves.

### Negative

- Lazy routes still show the Suspense fallback on navigation, as on v6; the "keep the previous UI while the next route loads" benefit of transitions is not used.
- Adopting transitions later requires auditing URL-state code first. `useURLStateSync` is the known hotspot: its debounced `setSearchParams` drops the URL hash and merges onto the last committed location. This is pre-existing and harmless under synchronous updates, but breaks under deferred ones.
- Two new transitive dependencies (`cookie`, `set-cookie-parser`) enter the supply chain, though the app does not use their functionality.

### Neutral

- Node >= 20 is now required; CI already uses Node 22.
- No impact on storage, the plugin API, or any clinical computation or display.
