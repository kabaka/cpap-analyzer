/**
 * Tracks the app's data router's LIVE location (`pathname`, `search` and
 * `hash`), synchronously and independent of React's render/commit timing.
 *
 * ## Why this exists
 *
 * React Router 7's `RouterProvider` unconditionally wraps the state update
 * that flows into `useLocation()` / `useSearchParams()` in
 * `React.startTransition` (this was opt-in pre-v7 via the since-removed
 * `future.v7_startTransition` flag). A `navigate()` call updates the
 * router's internal state — and the real browser URL, via
 * `history.pushState`/`replaceState` — synchronously, but the React
 * re-render that reflects the new location in `useLocation()` /
 * `useSearchParams()` is a deferred, low-priority transition. That deferral
 * can be substantial: transitions intentionally keep the previous UI
 * mounted while a `React.lazy()`-loaded destination route's chunk loads
 * ("no fallback flash" is deliberate v7 behavior), so the gap between "URL
 * changed" and "React knows the URL changed" can exceed hundreds of
 * milliseconds.
 *
 * Code that runs OUTSIDE the render cycle — e.g. a debounced effect that
 * needs to merge onto "whatever the URL currently is" — cannot safely use
 * `useLocation()`/`useSearchParams()` for that purpose: a value closed over
 * at schedule time (or even freshly read via a `setSearchParams(prev => …)`
 * functional update, which is *also* just the last React-committed
 * location under the hood) can be stale relative to the real address bar.
 *
 * The same staleness applies to the PATH and HASH, not just the query
 * string: `setSearchParams()` navigates to a bare `"?…"`, which resolves
 * against the last React-committed pathname and carries no hash at all. A
 * debounced write that fires while a `navigate('/settings#ai-insights')`
 * transition is still pending (e.g. while the lazy Settings chunk loads)
 * would therefore strip `#ai-insights` — or, worse, replace the URL with
 * the previous route's path — before the destination ever mounts and reads
 * it.
 *
 * `router.subscribe()` fires synchronously the instant the router's
 * internal state changes — i.e. right after the URL itself changes — before
 * the transitioned React re-render is even scheduled. Tracking the location
 * through it gives such code a way to read the TRUE current URL.
 *
 * ## Basename
 *
 * A data router's own `state.location.pathname` is the FULL browser path,
 * basename included (e.g. `/cpap-analyzer/settings` in production builds),
 * whereas `useLocation()` and `navigate()` work in basename-relative paths
 * (`/settings`; `navigate` re-prepends the basename itself). The pathname
 * exposed here is basename-STRIPPED — using the router's `basename` — so it
 * can be handed straight to `navigate()` without doubling the prefix.
 *
 * ## Decoupling
 *
 * This module has no import-time dependency on `src/router.tsx` (or
 * `react-router-dom`) — it only needs the narrow duck-typed shape below.
 * `src/router.tsx` registers itself by calling `registerLiveRouter(router)`
 * once, right after creating the singleton router. Keeping the dependency
 * direction this way (hooks/components → this module ← router.tsx) avoids a
 * circular import: `router.tsx` renders `RootLayout`, which calls
 * `useURLStateSync()`, which would otherwise need to import back from
 * `router.tsx`.
 *
 * In contexts where no router has registered — notably unit tests that
 * mount a hook under a plain `<MemoryRouter>` rather than the app's data
 * router — `getLiveLocation()` returns `null`. Callers MUST treat `null` as "no live source available, fall back to your prior
 * behavior" rather than as an empty location / query string.
 */

/** The location fields this module reads from the router. */
export interface LiveRouterLocationState {
  pathname: string;
  search: string;
  hash: string;
}

/** Minimal shape of the piece of the data router this module depends on. */
export interface LiveLocationSource {
  subscribe(fn: (state: { location: LiveRouterLocationState }) => void): () => void;
  state: { location: LiveRouterLocationState };
  /** The router's basename (`createBrowserRouter`'s `basename`); `/` if absent. */
  basename?: string;
}

/**
 * A snapshot of the live location. `pathname` is basename-relative (the
 * same form `useLocation()` reports and `navigate()` accepts).
 */
export type LiveLocation = Readonly<LiveRouterLocationState>;

let currentLocation: LiveLocation | null = null;
let unsubscribe: (() => void) | null = null;

/**
 * Strips `basename` from a full router pathname, mirroring react-router's
 * own (case-insensitive) `stripBasename`. Returns the input unchanged when
 * it is not under the basename (react-router would render nothing for such
 * a URL anyway, so there is no better answer).
 */
export function stripBasename(pathname: string, basename: string | undefined): string {
  if (!basename || basename === '/') return pathname;
  if (!pathname.toLowerCase().startsWith(basename.toLowerCase())) return pathname;
  const startIndex = basename.endsWith('/') ? basename.length - 1 : basename.length;
  const nextChar = pathname.charAt(startIndex);
  if (nextChar && nextChar !== '/') return pathname;
  return pathname.slice(startIndex) || '/';
}

function snapshot(location: LiveRouterLocationState, basename: string | undefined): LiveLocation {
  return {
    pathname: stripBasename(location.pathname, basename),
    search: location.search,
    hash: location.hash,
  };
}

/**
 * Registers the app's singleton data router as the source of truth for the
 * live location. Call once, right after `createBrowserRouter(...)`. Calling
 * again (e.g. hot-reload) replaces the previous registration.
 */
export function registerLiveRouter(router: LiveLocationSource): void {
  unsubscribe?.();
  currentLocation = snapshot(router.state.location, router.basename);
  unsubscribe = router.subscribe((state) => {
    currentLocation = snapshot(state.location, router.basename);
  });
}

/**
 * Returns the live location (basename-relative `pathname`, `search`,
 * `hash`), or `null` if no router has registered via
 * {@link registerLiveRouter}.
 */
export function getLiveLocation(): LiveLocation | null {
  return currentLocation;
}

/** Test-only: clears registration state between tests. */
export function __resetLiveRouterForTests(): void {
  unsubscribe?.();
  unsubscribe = null;
  currentLocation = null;
}
