import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useURLStateSync } from '@/hooks/useURLState';
import { useAppStore } from '@/stores/useAppStore';
import { formatDate, parseLocalDate } from '@/utils/formatDate';
import {
  registerLiveRouter,
  __resetLiveRouterForTests,
  type LiveLocationSource,
} from '@/utils/liveRouterLocation';

/**
 * Wrapper that renders the hook inside a MemoryRouter (so useSearchParams
 * works) while also exposing the current location's search string for
 * round-trip assertions.
 */
function makeWrapper(initialEntry: string) {
  let currentSearch = '';
  let currentPathname = '';
  let currentHash = '';
  let currentKey = '';
  function LocationProbe() {
    const location = useLocation();
    currentSearch = location.search;
    currentPathname = location.pathname;
    currentHash = location.hash;
    currentKey = location.key;
    return null;
  }
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={[initialEntry]}>
        {children}
        <LocationProbe />
      </MemoryRouter>
    );
  }
  return {
    Wrapper,
    getSearch: () => currentSearch,
    getPathname: () => currentPathname,
    getHash: () => currentHash,
    /** Changes on every navigation (including `replace`). */
    getKey: () => currentKey,
  };
}

function setStoreRange(start: Date, end: Date) {
  act(() => {
    useAppStore.getState().setDateRange({ start, end });
  });
}

/**
 * Minimal `LiveLocationSource` test double — see `LiveLocationSource` in
 * `@/utils/liveRouterLocation`. `navigateLiveTo` simulates the router's
 * `subscribe()` firing synchronously with a new location, independent of
 * any React re-render — i.e. exactly what a real data router does when
 * `navigate()` changes the address bar ahead of a deferred
 * `startTransition` re-render.
 *
 * Accepts either a bare search (`"?a=1"`, pathname defaults to `/`) or a
 * full path (`"/settings?a=1#x"`).
 */
function toLocation(path: string) {
  const url = new URL(path.startsWith('?') ? `/${path}` : path, 'http://localhost');
  return { pathname: url.pathname, search: url.search, hash: url.hash };
}

function createFakeRouter(initialPath: string, basename?: string) {
  let listener: Parameters<LiveLocationSource['subscribe']>[0] | null = null;
  const router: LiveLocationSource = {
    state: { location: toLocation(initialPath) },
    basename,
    subscribe(fn) {
      listener = fn;
      return () => {
        listener = null;
      };
    },
  };
  return {
    router,
    navigateLiveTo(path: string) {
      router.state = { location: toLocation(path) };
      listener?.(router.state);
    },
  };
}

describe('useURLStateSync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Reset relevant store slices to a known default.
    useAppStore.setState({
      dateRange: { start: new Date(2025, 0, 1), end: new Date(2025, 0, 31) },
      selectedSessionId: null,
    });
    __resetLiveRouterForTests();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    __resetLiveRouterForTests();
  });

  describe('hydrate from URL → store', () => {
    it('reads start/end/session params on mount and writes them to the store', () => {
      const { Wrapper } = makeWrapper('/?start=2025-03-10&end=2025-03-20&session=abc');
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      const { dateRange, selectedSessionId } = useAppStore.getState();
      expect(formatDate(dateRange.start)).toBe('2025-03-10');
      expect(formatDate(dateRange.end)).toBe('2025-03-20');
      expect(selectedSessionId).toBe('abc');
    });

    it('hydrates dates as LOCAL midnight (no UTC off-by-one shift)', () => {
      const { Wrapper } = makeWrapper('/?start=2025-03-10&end=2025-03-20');
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      const { dateRange } = useAppStore.getState();
      // parseLocalDate constructs local midnight; the local calendar day must
      // match the URL exactly regardless of the host timezone offset.
      expect(dateRange.start).toEqual(parseLocalDate('2025-03-10'));
      expect(dateRange.start.getHours()).toBe(0);
      expect(dateRange.start.getDate()).toBe(10);
    });

    it('ignores malformed date params and leaves the store range untouched', () => {
      const original = useAppStore.getState().dateRange;
      const { Wrapper } = makeWrapper('/?start=not-a-date&end=2025-13-99');
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      expect(useAppStore.getState().dateRange).toBe(original);
    });
  });

  describe('store → URL round-trip stability', () => {
    it('serializes a store date range to the URL and re-hydrates to the SAME range', () => {
      const { Wrapper, getSearch } = makeWrapper('/');
      const { unmount } = renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      const start = new Date(2025, 6, 4); // local July 4 2025
      const end = new Date(2025, 6, 14); // local July 14 2025
      setStoreRange(start, end);

      // Flush the 300ms debounce that writes to the URL.
      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = new URLSearchParams(getSearch());
      expect(search.get('start')).toBe('2025-07-04');
      expect(search.get('end')).toBe('2025-07-14');

      unmount();

      // Re-hydrate a fresh hook from the serialized URL.
      useAppStore.setState({
        dateRange: { start: new Date(2025, 0, 1), end: new Date(2025, 0, 2) },
      });
      const { Wrapper: Wrapper2 } = makeWrapper(`/?${search.toString()}`);
      renderHook(() => useURLStateSync(), { wrapper: Wrapper2 });

      const rehydrated = useAppStore.getState().dateRange;
      // The local calendar day must round-trip identically.
      expect(formatDate(rehydrated.start)).toBe('2025-07-04');
      expect(formatDate(rehydrated.end)).toBe('2025-07-14');
      expect(rehydrated.start.getDate()).toBe(4);
      expect(rehydrated.end.getDate()).toBe(14);
    });

    it('round-trips stably for a date near a month boundary (simulated non-UTC offset)', () => {
      // A user east/west of UTC: a local date like the 1st of a month is the
      // classic case where toISOString() would have shifted to the previous or
      // next day. Using the shared formatDate/parseLocalDate must avoid that.
      const { Wrapper, getSearch } = makeWrapper('/');
      const { unmount } = renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      const start = new Date(2025, 2, 1); // local March 1 2025
      const end = new Date(2025, 2, 31); // local March 31 2025
      setStoreRange(start, end);
      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = getSearch();
      expect(search).toContain('start=2025-03-01');
      expect(search).toContain('end=2025-03-31');
      unmount();

      const { Wrapper: Wrapper2 } = makeWrapper(`/${search}`);
      renderHook(() => useURLStateSync(), { wrapper: Wrapper2 });

      const rehydrated = useAppStore.getState().dateRange;
      expect(formatDate(rehydrated.start)).toBe('2025-03-01');
      expect(formatDate(rehydrated.end)).toBe('2025-03-31');
    });
  });

  describe('unknown-param preservation (deep-link IA regression guard)', () => {
    /**
     * The IA introduced view-state-in-URL patterns owned by individual views
     * — e.g. `/explore/correlations?tab=cross-source` for the inner tab, or
     * `/explore/events?types=Hypopnea&dur=30-` for Event Explorer filters.
     * useURLStateSync only owns start/end/session and MUST NOT clobber any
     * other query param when it writes its three keys. A previous regression
     * built a fresh URLSearchParams with only the three owned keys, silently
     * wiping every other param ~300 ms after mount on every route mount and
     * on every date-range change.
     */

    it('preserves an unrelated `tab` param across a date-range write', () => {
      const { Wrapper, getSearch } = makeWrapper(
        '/?start=2025-05-05&end=2025-05-15&tab=cross-source',
      );
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      // A genuine post-hydration store change flushes the debounce.
      setStoreRange(new Date(2025, 7, 1), new Date(2025, 7, 10));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = new URLSearchParams(getSearch());
      expect(search.get('start')).toBe('2025-08-01');
      expect(search.get('end')).toBe('2025-08-10');
      // The view-owned `tab` param must survive — this is the regression.
      expect(search.get('tab')).toBe('cross-source');
    });

    it('preserves multiple unrelated params (Event Explorer-style filters)', () => {
      const { Wrapper, getSearch } = makeWrapper(
        '/?start=2025-05-05&end=2025-05-15&types=Hypopnea&dur=30-',
      );
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      setStoreRange(new Date(2025, 7, 1), new Date(2025, 7, 10));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = new URLSearchParams(getSearch());
      expect(search.get('types')).toBe('Hypopnea');
      expect(search.get('dur')).toBe('30-');
      expect(search.get('start')).toBe('2025-08-01');
    });

    it('clearing the store session removes `session=…` but keeps unrelated params', () => {
      const { Wrapper, getSearch } = makeWrapper(
        '/?start=2025-05-05&end=2025-05-15&session=abc&tab=cross-source',
      );
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      // Confirm hydration picked up the session before we clear it.
      expect(useAppStore.getState().selectedSessionId).toBe('abc');

      act(() => {
        useAppStore.getState().setSelectedSession(null);
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = new URLSearchParams(getSearch());
      // session is removed when the store clears it.
      expect(search.get('session')).toBeNull();
      // The view-owned `tab` param must survive the session clear.
      expect(search.get('tab')).toBe('cross-source');
      // start/end remain as serialized from the store.
      expect(search.get('start')).toBe('2025-05-05');
      expect(search.get('end')).toBe('2025-05-15');
    });
  });

  describe('isHydrating guard', () => {
    it('does not echo the hydrated range straight back to the URL on mount', () => {
      // URL carries a range; on mount the hook hydrates the store from it. The
      // isHydrating guard must suppress the store→URL effect that the hydration
      // writes would otherwise trigger, so no replace() fires before any real
      // user change. We assert the search string is unchanged after the debounce
      // window elapses with no further store mutation.
      const { Wrapper, getSearch } = makeWrapper('/?start=2025-05-05&end=2025-05-15');
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      const before = getSearch();
      act(() => {
        vi.advanceTimersByTime(500);
      });
      const after = getSearch();

      expect(after).toBe(before);
      expect(after).toContain('start=2025-05-05');
      expect(after).toContain('end=2025-05-15');
    });

    it('DOES sync to the URL after a genuine post-hydration store change', () => {
      const { Wrapper, getSearch } = makeWrapper('/?start=2025-05-05&end=2025-05-15');
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      setStoreRange(new Date(2025, 7, 1), new Date(2025, 7, 10));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = getSearch();
      expect(search).toContain('start=2025-08-01');
      expect(search).toContain('end=2025-08-10');
    });
  });

  describe('stale-closure race (react-router 7 startTransition regression)', () => {
    /**
     * React Router 7's `RouterProvider` defers `useLocation()`/
     * `useSearchParams()` behind `React.startTransition`, while the real
     * `location.search` (and the router's own internal state) updates
     * synchronously. If a navigation lands INSIDE the 300ms debounce window
     * — after `syncToURL`'s timer is scheduled but before it fires — the
     * React-committed `prev` seen by `setSearchParams(prev => …)` can be
     * stale relative to the true current URL. `getLiveSearch()` (backed by
     * `registerLiveRouter`/`router.subscribe()`) exists specifically to give
     * the debounced write a non-stale merge base. These tests exercise that
     * path directly via a `LiveLocationSource` test double, since a real
     * `MemoryRouter` in jsdom doesn't reproduce the startTransition deferral.
     */

    it('merges the debounced write onto the LIVE router search, not the stale React-committed one', () => {
      const initialSearch = '?start=2025-05-05&end=2025-05-15&tab=cross-source';
      const { router: fakeRouter, navigateLiveTo } = createFakeRouter(initialSearch);
      registerLiveRouter(fakeRouter);

      const { Wrapper, getSearch } = makeWrapper(initialSearch.replace('?', '/?'));
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      // A genuine post-mount store change schedules the 300ms debounce.
      setStoreRange(new Date(2025, 7, 1), new Date(2025, 7, 10));

      // Simulate a navigation landing INSIDE the debounce window: the real
      // URL (and the router's internal state) changes — e.g. the user
      // drilled into a different tab — but this has NOT yet flushed to a
      // React re-render, so the MemoryRouter-backed `prev` the updater sees
      // would still report `tab=cross-source` and would be missing `pinned`.
      navigateLiveTo('?start=2025-05-05&end=2025-05-15&tab=correlations&pinned=abc');

      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = new URLSearchParams(getSearch());
      // start/end reflect the debounced store change.
      expect(search.get('start')).toBe('2025-08-01');
      expect(search.get('end')).toBe('2025-08-10');
      // The live navigation's params are preserved/merged onto — NOT
      // clobbered back to the stale `tab=cross-source`, and `pinned` (which
      // a `prev`-only merge would never have seen) is not dropped.
      expect(search.get('tab')).toBe('correlations');
      expect(search.get('pinned')).toBe('abc');
    });

    it('falls back to the React-committed `prev` when no live router is registered', () => {
      // No `registerLiveRouter` call in this test (and `__resetLiveRouterForTests`
      // ran in `beforeEach`), so `getLiveSearch()` returns null — exactly the
      // state a hook mounted under a bare `<MemoryRouter>` (e.g. every other
      // test in this file) is in. The merge must still work using `prev`.
      const { Wrapper, getSearch } = makeWrapper(
        '/?start=2025-05-05&end=2025-05-15&tab=cross-source',
      );
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      setStoreRange(new Date(2025, 7, 1), new Date(2025, 7, 10));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = new URLSearchParams(getSearch());
      expect(search.get('start')).toBe('2025-08-01');
      expect(search.get('end')).toBe('2025-08-10');
      expect(search.get('tab')).toBe('cross-source');
    });

    it('does NOT clobber a live navigation when the debounce fires with no live router changes pending', () => {
      // Sanity check on the opposite direction: when the live search hasn't
      // changed since registration, using it as the merge base must produce
      // the exact same result as the pre-fix `prev`-only merge would have.
      const initialSearch = '?start=2025-05-05&end=2025-05-15&tab=cross-source';
      const { router: fakeRouter } = createFakeRouter(initialSearch);
      registerLiveRouter(fakeRouter);

      const { Wrapper, getSearch } = makeWrapper(initialSearch.replace('?', '/?'));
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      setStoreRange(new Date(2025, 7, 1), new Date(2025, 7, 10));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = new URLSearchParams(getSearch());
      expect(search.get('start')).toBe('2025-08-01');
      expect(search.get('end')).toBe('2025-08-10');
      expect(search.get('tab')).toBe('cross-source');
    });
  });

  describe('live pathname/hash preservation (react-router 7 deep-link regression)', () => {
    /**
     * `setSearchParams()` navigates to a bare `"?…"`, which resolves against
     * the React-committed pathname and carries no hash. When the debounced
     * write lands while a navigation such as `/settings#ai-insights` is
     * still a pending transition (e.g. a lazy route chunk loading), that
     * dropped the hash before Settings mounted — breaking the deep link.
     * The write must instead target the router's LIVE pathname + hash.
     */

    it('preserves the live hash across a sync', () => {
      const initial = '/settings?start=2025-05-05&end=2025-05-15#ai-insights';
      const { router: fakeRouter } = createFakeRouter(initial);
      registerLiveRouter(fakeRouter);

      const { Wrapper, getSearch, getPathname, getHash } = makeWrapper(initial);
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      setStoreRange(new Date(2025, 7, 1), new Date(2025, 7, 10));
      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = new URLSearchParams(getSearch());
      expect(search.get('start')).toBe('2025-08-01');
      expect(search.get('end')).toBe('2025-08-10');
      expect(getPathname()).toBe('/settings');
      expect(getHash()).toBe('#ai-insights');
    });

    it('writes to the LIVE pathname + hash, not the stale React-committed location', () => {
      const initial = '/?start=2025-05-05&end=2025-05-15';
      const { router: fakeRouter, navigateLiveTo } = createFakeRouter(initial);
      registerLiveRouter(fakeRouter);

      // React (the MemoryRouter) still believes we're on `/`.
      const { Wrapper, getSearch, getPathname, getHash } = makeWrapper(initial);
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });

      setStoreRange(new Date(2025, 7, 1), new Date(2025, 7, 10));
      // The user clicked "Finish setup in Settings": the router (and real
      // URL) moved, but the transitioned React re-render hasn't committed.
      navigateLiveTo('/settings#ai-insights');

      act(() => {
        vi.advanceTimersByTime(300);
      });

      const search = new URLSearchParams(getSearch());
      expect(getPathname()).toBe('/settings');
      expect(getHash()).toBe('#ai-insights');
      expect(search.get('start')).toBe('2025-08-01');
      expect(search.get('end')).toBe('2025-08-10');
    });

    it('does not navigate when the merged search already equals the live search', () => {
      const initial = '/settings?start=2025-08-01&end=2025-08-10#ai-insights';
      const { router: fakeRouter } = createFakeRouter(initial);
      registerLiveRouter(fakeRouter);

      const { Wrapper, getKey, getSearch, getHash } = makeWrapper(initial);
      renderHook(() => useURLStateSync(), { wrapper: Wrapper });
      // Hydration set the store from the URL; a post-mount store change to
      // a DIFFERENT range then back schedules the debounce with a final
      // value identical to the live URL.
      setStoreRange(new Date(2025, 7, 2), new Date(2025, 7, 10));
      setStoreRange(new Date(2025, 7, 1), new Date(2025, 7, 10));
      const keyBefore = getKey();

      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(getKey()).toBe(keyBefore);
      expect(getSearch()).toBe('?start=2025-08-01&end=2025-08-10');
      expect(getHash()).toBe('#ai-insights');
    });
  });
});
