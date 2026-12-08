import { describe, it, expect, beforeEach } from 'vitest';
import {
  registerLiveRouter,
  getLiveLocation,
  stripBasename,
  __resetLiveRouterForTests,
  type LiveLocationSource,
  type LiveRouterLocationState,
} from '@/utils/liveRouterLocation';

function createFakeRouter(location: LiveRouterLocationState, basename?: string) {
  let listener: Parameters<LiveLocationSource['subscribe']>[0] | null = null;
  const router: LiveLocationSource = {
    state: { location },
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
    emit(next: LiveRouterLocationState) {
      router.state = { location: next };
      listener?.(router.state);
    },
    hasListener: () => listener !== null,
  };
}

describe('liveRouterLocation', () => {
  beforeEach(() => {
    __resetLiveRouterForTests();
  });

  it('returns null when no router is registered', () => {
    expect(getLiveLocation()).toBeNull();
  });

  it('tracks pathname, search and hash synchronously via subscribe()', () => {
    const fake = createFakeRouter({ pathname: '/', search: '?a=1', hash: '' });
    registerLiveRouter(fake.router);
    expect(getLiveLocation()).toEqual({ pathname: '/', search: '?a=1', hash: '' });

    fake.emit({ pathname: '/settings', search: '', hash: '#ai-insights' });
    expect(getLiveLocation()).toEqual({
      pathname: '/settings',
      search: '',
      hash: '#ai-insights',
    });
  });

  it("strips the router's basename so the pathname can be passed to navigate()", () => {
    const fake = createFakeRouter(
      { pathname: '/cpap-analyzer/settings', search: '', hash: '#ai-insights' },
      '/cpap-analyzer',
    );
    registerLiveRouter(fake.router);
    expect(getLiveLocation()?.pathname).toBe('/settings');

    fake.emit({ pathname: '/cpap-analyzer', search: '?x=1', hash: '' });
    expect(getLiveLocation()?.pathname).toBe('/');
  });

  it('reset unsubscribes and clears the live location', () => {
    const fake = createFakeRouter({ pathname: '/', search: '', hash: '' });
    registerLiveRouter(fake.router);
    expect(fake.hasListener()).toBe(true);

    __resetLiveRouterForTests();
    expect(fake.hasListener()).toBe(false);
    expect(getLiveLocation()).toBeNull();
  });

  describe('stripBasename', () => {
    it.each([
      ['/settings', undefined, '/settings'],
      ['/settings', '/', '/settings'],
      ['/cpap-analyzer/settings', '/cpap-analyzer', '/settings'],
      ['/cpap-analyzer/settings', '/cpap-analyzer/', '/settings'],
      ['/CPAP-Analyzer/settings', '/cpap-analyzer', '/settings'],
      ['/cpap-analyzer', '/cpap-analyzer', '/'],
      // Not under the basename (incl. a mere prefix match): unchanged.
      ['/cpap-analyzerx/settings', '/cpap-analyzer', '/cpap-analyzerx/settings'],
      ['/other', '/cpap-analyzer', '/other'],
    ])('stripBasename(%s, %s) → %s', (pathname, basename, expected) => {
      expect(stripBasename(pathname, basename)).toBe(expected);
    });
  });
});
