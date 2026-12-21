import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { OPFSService, OPFSError, type ChannelInput } from '@/services/storage/OPFSService';
import { MAX_SESSION_SECONDS } from '@/parsers/resmed/assembleChannels';

// ---------------------------------------------------------------------------
// In-memory OPFS mock
//
// The global test setup (src/test/setup.ts) stubs
// `navigator.storage.getDirectory` with a `vi.fn()` that resolves to an empty
// object — enough for feature detection but NOT for real directory/file I/O.
// These tests need a working OPFS, so we install a self-contained in-memory
// implementation of the subset of the File System Access API that
// OPFSService exercises:
//
//   navigator.storage.getDirectory()
//   FileSystemDirectoryHandle.getDirectoryHandle / getFileHandle / removeEntry
//   FileSystemDirectoryHandle.values()  (async iterator)
//   FileSystemFileHandle.createWritable / getFile
//   writable.write / close, file.text / arrayBuffer
//
// removeEntry throws a DOMException('NotFoundError') for missing entries so the
// service's `isNotFoundError` branch and "may not exist" guards behave like a
// real browser.
// ---------------------------------------------------------------------------

class MockFile {
  constructor(private readonly bytes: Uint8Array) {}

  async arrayBuffer(): Promise<ArrayBuffer> {
    // Return a standalone copy so callers can't mutate stored bytes.
    return this.bytes.slice().buffer;
  }

  async text(): Promise<string> {
    return new TextDecoder().decode(this.bytes);
  }
}

class MockWritable {
  private chunks: Uint8Array[] = [];

  constructor(private readonly onClose: (bytes: Uint8Array) => void) {}

  async write(data: ArrayBuffer | ArrayBufferView | string): Promise<void> {
    if (typeof data === 'string') {
      this.chunks.push(new TextEncoder().encode(data));
    } else if (data instanceof ArrayBuffer) {
      this.chunks.push(new Uint8Array(data.slice(0)));
    } else {
      const view = data as ArrayBufferView;
      this.chunks.push(
        new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)),
      );
    }
  }

  async close(): Promise<void> {
    const total = this.chunks.reduce((sum, c) => sum + c.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    this.onClose(merged);
  }
}

class MockFileHandle {
  readonly kind = 'file' as const;
  bytes: Uint8Array = new Uint8Array(0);

  constructor(readonly name: string) {}

  async createWritable(): Promise<MockWritable> {
    return new MockWritable((bytes) => {
      this.bytes = bytes;
    });
  }

  async getFile(): Promise<MockFile> {
    return new MockFile(this.bytes);
  }
}

function notFound(name: string): DOMException {
  return new DOMException(`"${name}" not found`, 'NotFoundError');
}

class MockDirectoryHandle {
  readonly kind = 'directory' as const;
  private dirs = new Map<string, MockDirectoryHandle>();
  private files = new Map<string, MockFileHandle>();

  constructor(readonly name: string) {}

  async getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<MockDirectoryHandle> {
    const existing = this.dirs.get(name);
    if (existing) return existing;
    if (!options?.create) throw notFound(name);
    const handle = new MockDirectoryHandle(name);
    this.dirs.set(name, handle);
    return handle;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<MockFileHandle> {
    const existing = this.files.get(name);
    if (existing) return existing;
    if (!options?.create) throw notFound(name);
    const handle = new MockFileHandle(name);
    this.files.set(name, handle);
    return handle;
  }

  async removeEntry(name: string): Promise<void> {
    if (this.dirs.delete(name) || this.files.delete(name)) return;
    throw notFound(name);
  }

  async *values(): AsyncIterableIterator<MockDirectoryHandle | MockFileHandle> {
    for (const dir of this.dirs.values()) yield dir;
    for (const file of this.files.values()) yield file;
  }

  // Test-only introspection helpers.
  hasDir(name: string): boolean {
    return this.dirs.has(name);
  }

  childDir(name: string): MockDirectoryHandle | undefined {
    return this.dirs.get(name);
  }

  dirSize(): number {
    return this.dirs.size;
  }

  fileSize(): number {
    return this.files.size;
  }
}

/** Install a fresh in-memory OPFS and return the spy plus the root for asserting. */
function installOPFS(): {
  getDirectory: ReturnType<typeof vi.fn>;
  root: MockDirectoryHandle;
} {
  const root = new MockDirectoryHandle('');
  const getDirectory = vi.fn(async () => root as unknown as FileSystemDirectoryHandle);
  Object.defineProperty(navigator, 'storage', {
    value: { getDirectory },
    configurable: true,
    writable: true,
  });
  return { getDirectory, root };
}

function makeChannel(overrides: Partial<ChannelInput> = {}): ChannelInput {
  return {
    name: 'Flow',
    sampleRate: 25,
    unit: 'L/min',
    physicalMin: -60,
    physicalMax: 60,
    data: new Float32Array([1, 2, 3, 4, 5]),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OPFSService', () => {
  let originalStorageDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
  });

  afterEach(() => {
    if (originalStorageDescriptor) {
      Object.defineProperty(navigator, 'storage', originalStorageDescriptor);
    }
    vi.restoreAllMocks();
  });

  // -----------------------------------------------------------------------
  // Feature detection: isUsable() probes getDirectory(), not just presence
  // -----------------------------------------------------------------------

  describe('isUsable()', () => {
    it('returns false when navigator.storage.getDirectory is missing', async () => {
      Object.defineProperty(navigator, 'storage', {
        value: {},
        configurable: true,
        writable: true,
      });

      expect(OPFSService.isSupported()).toBe(false);
      await expect(OPFSService.isUsable()).resolves.toBe(false);
    });

    it('returns false when getDirectory exists but rejects', async () => {
      const getDirectory = vi.fn().mockRejectedValue(new DOMException('blocked', 'UnknownError'));
      Object.defineProperty(navigator, 'storage', {
        value: { getDirectory },
        configurable: true,
        writable: true,
      });

      // Presence-only detection would wrongly report this as supported.
      expect(OPFSService.isSupported()).toBe(true);
      await expect(OPFSService.isUsable()).resolves.toBe(false);
      expect(getDirectory).toHaveBeenCalledTimes(1);
    });

    it('returns true when getDirectory resolves', async () => {
      const { getDirectory } = installOPFS();

      await expect(OPFSService.isUsable()).resolves.toBe(true);
      expect(getDirectory).toHaveBeenCalledTimes(1);
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 1 + 2: self-initializing deletion on a fresh instance
  // -----------------------------------------------------------------------

  describe('self-initializing deletion (the reported bug)', () => {
    it('deleteAll() succeeds on a freshly constructed service without calling initialize()', async () => {
      installOPFS();
      const service = new OPFSService();

      // The bug: this threw OPFSError('OPFS_NOT_INITIALIZED').
      await expect(service.deleteAll()).resolves.toBeUndefined();
    });

    it('deleteAll() does not throw OPFS_NOT_INITIALIZED on a fresh instance', async () => {
      installOPFS();
      const service = new OPFSService();

      let caught: unknown;
      try {
        await service.deleteAll();
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeUndefined();
      // Belt-and-suspenders: if it ever regresses, ensure it's not the old code.
      if (caught instanceof OPFSError) {
        expect(caught.code).not.toBe('OPFS_NOT_INITIALIZED');
      }
    });

    it('deleteSessionData() succeeds on a fresh, un-initialized instance', async () => {
      installOPFS();
      const service = new OPFSService();

      await expect(service.deleteSessionData('session-xyz')).resolves.toBeUndefined();
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 3: idempotent initialize()
  // -----------------------------------------------------------------------

  describe('idempotent initialize()', () => {
    it('calling initialize() twice does not throw', async () => {
      installOPFS();
      const service = new OPFSService();

      await service.initialize();
      await expect(service.initialize()).resolves.toBeUndefined();
    });

    it('does not re-resolve the OPFS root on a second initialize()', async () => {
      const { getDirectory } = installOPFS();
      const service = new OPFSService();

      await service.initialize();
      await service.initialize();

      // The root handle is cached after the first successful init.
      expect(getDirectory).toHaveBeenCalledTimes(1);
    });

    it('keeps a stable root: later self-initializing calls do not re-fetch the root', async () => {
      const { getDirectory } = installOPFS();
      const service = new OPFSService();

      await service.initialize();
      await service.listSessions();
      await service.deleteSessionData('nope');

      expect(getDirectory).toHaveBeenCalledTimes(1);
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 4: concurrent initialize()
  // -----------------------------------------------------------------------

  describe('concurrent initialize()', () => {
    it('two concurrent initialize() calls share a single directory setup', async () => {
      const { getDirectory } = installOPFS();
      const service = new OPFSService();

      await Promise.all([service.initialize(), service.initialize()]);

      // The in-flight initPromise is shared, so getDirectory runs once.
      expect(getDirectory).toHaveBeenCalledTimes(1);
    });

    it('concurrent self-initializing method calls do not race to create the root twice', async () => {
      const { getDirectory, root } = installOPFS();
      const service = new OPFSService();

      await Promise.all([
        service.listSessions(),
        service.deleteAll(),
        service.deleteSessionData('a'),
      ]);

      expect(getDirectory).toHaveBeenCalledTimes(1);
      // Exactly one app root directory, with the standard subtree.
      expect(root.dirSize()).toBe(1);
      const appRoot = root.childDir('cpap-analyzer');
      expect(appRoot).toBeDefined();
      expect(appRoot?.hasDir('signals')).toBe(true);
      expect(appRoot?.hasDir('cache')).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 5: retry after a failed initialize()
  // -----------------------------------------------------------------------

  describe('retry after failure', () => {
    it('a failed initialize() clears the cached promise so a later call can succeed', async () => {
      const root = new MockDirectoryHandle('');
      const getDirectory = vi
        .fn()
        .mockRejectedValueOnce(new Error('transient OPFS failure'))
        .mockResolvedValue(root as unknown as FileSystemDirectoryHandle);
      Object.defineProperty(navigator, 'storage', {
        value: { getDirectory },
        configurable: true,
        writable: true,
      });

      const service = new OPFSService();

      // First attempt fails and surfaces a structured init error.
      await expect(service.initialize()).rejects.toMatchObject({
        name: 'OPFSError',
        code: 'OPFS_INIT_FAILED',
      });

      // Second attempt retries from scratch and succeeds.
      await expect(service.initialize()).resolves.toBeUndefined();
      expect(getDirectory).toHaveBeenCalledTimes(2);
      expect(root.childDir('cpap-analyzer')).toBeDefined();
    });

    it('a self-initializing method retries after an earlier init failure', async () => {
      const root = new MockDirectoryHandle('');
      const getDirectory = vi
        .fn()
        .mockRejectedValueOnce(new Error('transient OPFS failure'))
        .mockResolvedValue(root as unknown as FileSystemDirectoryHandle);
      Object.defineProperty(navigator, 'storage', {
        value: { getDirectory },
        configurable: true,
        writable: true,
      });

      const service = new OPFSService();

      // deleteAll wraps the init failure as OPFS_DELETE_FAILED on first try.
      await expect(service.deleteAll()).rejects.toBeInstanceOf(OPFSError);

      // A subsequent call retries the underlying init and succeeds.
      await expect(service.deleteAll()).resolves.toBeUndefined();
      expect(getDirectory).toHaveBeenCalledTimes(2);
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 6: deleteAll clears/recreates signals and downsampled dirs
  // -----------------------------------------------------------------------

  describe('deleteAll() clears and recreates storage directories', () => {
    it('removes existing session + cache content and leaves empty signals/downsampled dirs', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();

      // Seed signal data and a downsampled cache entry.
      await service.writeSession('session-1', 0, 1000, [makeChannel()]);
      await service.writeDownsampledCache('flow-lod0', new Float32Array([9, 8, 7]));

      expect(await service.listSessions()).toContain('session-1');
      expect(await service.readDownsampledCache('flow-lod0')).not.toBeNull();

      await service.deleteAll();

      // Signals directory is recreated empty.
      expect(await service.listSessions()).toEqual([]);
      // Downsampled cache entry is gone (directory recreated empty).
      expect(await service.readDownsampledCache('flow-lod0')).toBeNull();
    });

    it('recreates the cache/downsampled subdirectory after deletion', async () => {
      const { root } = installOPFS();
      const service = new OPFSService();

      await service.deleteAll();

      const appRoot = root.childDir('cpap-analyzer');
      expect(appRoot?.hasDir('signals')).toBe(true);
      const cacheDir = appRoot?.childDir('cache');
      expect(cacheDir?.hasDir('downsampled')).toBe(true);
    });

    it('removeEntry is invoked for both signals and cache directories', async () => {
      const { root } = installOPFS();
      const service = new OPFSService();
      await service.initialize();

      const appRoot = root.childDir('cpap-analyzer');
      expect(appRoot).toBeDefined();
      const removeSpy = vi.spyOn(
        appRoot as unknown as { removeEntry: MockDirectoryHandle['removeEntry'] },
        'removeEntry',
      );

      await service.deleteAll();

      const removed = removeSpy.mock.calls.map((call) => call[0]);
      expect(removed).toContain('signals');
      expect(removed).toContain('cache');
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 7: happy-path write/read round-trip (contract still intact)
  // -----------------------------------------------------------------------

  describe('write/read round-trip after explicit initialize()', () => {
    it('round-trips a single-channel session through writeSession + readChannel', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();

      const data = new Float32Array([10, 20, 30, 40, 50]);
      const manifest = await service.writeSession('round-trip', 0, 200, [
        makeChannel({ name: 'Flow', sampleRate: 25, data }),
      ]);

      expect(manifest.sessionId).toBe('round-trip');
      expect(manifest.channels).toHaveLength(1);
      expect(manifest.channels[0]?.name).toBe('Flow');

      const readBack = await service.readChannel('round-trip', 'Flow');
      expect(Array.from(readBack)).toEqual(Array.from(data));

      const readManifest = await service.readManifest('round-trip');
      expect(readManifest.sessionId).toBe('round-trip');
      expect(await service.listSessions()).toEqual(['round-trip']);
    });

    it('round-trips a downsampled cache entry', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();

      const values = new Float32Array([0.5, 1.5, 2.5]);
      await service.writeDownsampledCache('lod-key', values);

      const cached = await service.readDownsampledCache('lod-key');
      expect(cached).not.toBeNull();
      expect(Array.from(cached as Float32Array)).toEqual(Array.from(values));
    });
  });

  // -----------------------------------------------------------------------
  // Multi-segment truncation regression
  //
  // When a channel is window-aligned upstream (one series spanning the whole
  // [startTime, endTime] window — as assembleChannels now produces), the last
  // non-empty chunk MUST reach endTime. The pre-fix bug handed the chunker a
  // segment-only channel that started at the LONG segment's origin, so the data
  // ran out ~55 min before the true end and the last chunks were empty.
  // -----------------------------------------------------------------------

  describe('window-aligned channel reaches endTime (multi-segment regression)', () => {
    it('the last non-empty chunk extends to endTime for a full-window channel', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();

      // A 20-minute window at 1 Hz → 1200 samples spanning the WHOLE window.
      // Chunks are 5 min (300 s) → 4 chunks, all full.
      const startTime = 1_000_000;
      const windowSeconds = 20 * 60;
      const endTime = startTime + windowSeconds * 1000;
      const sampleRate = 1;
      const data = new Float32Array(windowSeconds * sampleRate);
      for (let i = 0; i < data.length; i++) data[i] = i; // distinct values

      const manifest = await service.writeSession('multi-seg', startTime, endTime, [
        makeChannel({ name: 'Flow', sampleRate, data }),
      ]);

      // Every chunk has samples (none empty) — no truncation.
      for (const chunk of manifest.chunks) {
        expect(chunk.samples['Flow'] ?? 0).toBeGreaterThan(0);
      }

      // The LAST chunk's endTime equals the session endTime.
      const lastChunk = manifest.chunks[manifest.chunks.length - 1];
      expect(lastChunk?.endTime).toBe(endTime);
      // And it carries real samples right up to the end.
      expect(lastChunk?.samples['Flow'] ?? 0).toBeGreaterThan(0);

      // Read back the whole channel: all window samples present and ordered.
      const readBack = await service.readChannel('multi-seg', 'Flow');
      expect(readBack.length).toBe(data.length);
      expect(readBack[readBack.length - 1]).toBe(data[data.length - 1]);
    });

    it('warns when a channel materially underspans the declared window', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      // 20-minute window but the channel only carries 5 minutes of data — the
      // exact misalignment the dev-time guard exists to surface.
      const startTime = 0;
      const endTime = 20 * 60 * 1000;
      const shortData = new Float32Array(5 * 60); // 5 min @ 1 Hz
      await service.writeSession('short', startTime, endTime, [
        makeChannel({ name: 'Flow', sampleRate: 1, data: shortData }),
      ]);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('truncated');
    });

    it('does not warn for a window-aligned channel', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const startTime = 0;
      const endTime = 20 * 60 * 1000;
      const fullData = new Float32Array(20 * 60); // 20 min @ 1 Hz
      await service.writeSession('full', startTime, endTime, [
        makeChannel({ name: 'Flow', sampleRate: 1, data: fullData }),
      ]);

      expect(warn).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // DoS guard: session-window bound on writeSession
  //
  // The chunk loop creates one file per `ceil(window / 300s)` chunk. The window
  // is segment-header-derived and chainable across segments, so a crafted import
  // can declare an arbitrarily long window — even when the assembled channels
  // are tiny/empty. writeSession must reject any non-finite, non-positive, or
  // over-bound window BEFORE the loop, so it never spawns a flood of chunk-file
  // operations. The bound is the same MAX_SESSION_SECONDS the assembler uses
  // (imported here so the test pins the shared constant).
  // -----------------------------------------------------------------------

  describe('session-window DoS guard', () => {
    /** Count every getFileHandle(create) attempt across all directory handles. */
    function spyOnFileCreates(): { count: () => number } {
      let creates = 0;
      const original = MockDirectoryHandle.prototype.getFileHandle;
      vi.spyOn(MockDirectoryHandle.prototype, 'getFileHandle').mockImplementation(async function (
        this: MockDirectoryHandle,
        name: string,
        options?: { create?: boolean },
      ) {
        if (options?.create) creates += 1;
        return original.call(this, name, options) as Promise<MockFileHandle>;
      });
      return { count: () => creates };
    }

    it('throws OPFSError for a window longer than MAX_SESSION_SECONDS and writes no chunk files', async () => {
      const { root } = installOPFS();
      const service = new OPFSService();
      await service.initialize();
      const probe = spyOnFileCreates();

      // Window = MAX + 1 hour. Naively → ceil((MAX+3600)/300) ≈ 600+ chunk files.
      const startTime = 1_000_000;
      const overBoundSeconds = MAX_SESSION_SECONDS + 3600;
      const endTime = startTime + overBoundSeconds * 1000;

      await expect(
        service.writeSession('dos-overbound', startTime, endTime, [makeChannel()]),
      ).rejects.toBeInstanceOf(OPFSError);

      // The guard fires before the chunk loop: no chunk files are created.
      // (The session directory itself may be created; assert NO chunk-*.bin /
      // manifest writes happened.)
      const sessionDir = root
        .childDir('cpap-analyzer')
        ?.childDir('signals')
        ?.childDir('dos-overbound');
      expect(sessionDir?.fileSize() ?? 0).toBe(0);
      // And far fewer than the ~600 file creates a successful over-bound write
      // would have attempted.
      expect(probe.count()).toBeLessThan(5);
    });

    it('error context is PHI-free (sessionId + numbers only, no wall-clock timestamps)', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();

      const startTime = 1_700_000_000_000; // a real-looking epoch ms
      const endTime = startTime + (MAX_SESSION_SECONDS + 3600) * 1000;

      let caught: OPFSError | undefined;
      try {
        await service.writeSession('dos-phi', startTime, endTime, [makeChannel()]);
      } catch (err) {
        caught = err as OPFSError;
      }

      expect(caught).toBeInstanceOf(OPFSError);
      expect(caught?.code).toBe('OPFS_WRITE_FAILED');
      const ctx = caught?.context ?? {};
      expect(ctx).toHaveProperty('sessionId', 'dos-phi');
      expect(ctx).toHaveProperty('durationSeconds');
      expect(ctx).toHaveProperty('maxSessionSeconds', MAX_SESSION_SECONDS);
      // No raw start/end epoch timestamps leaked into the context.
      expect(ctx).not.toHaveProperty('startTime');
      expect(ctx).not.toHaveProperty('endTime');
      expect(JSON.stringify(ctx)).not.toContain(String(startTime));
      expect(JSON.stringify(ctx)).not.toContain(String(endTime));
    });

    it('throws OPFSError for a non-finite window (NaN endTime) without writing chunks', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();
      const probe = spyOnFileCreates();

      await expect(
        service.writeSession('dos-nan', 0, Number.NaN, [makeChannel()]),
      ).rejects.toBeInstanceOf(OPFSError);

      expect(probe.count()).toBeLessThan(5);
    });

    it('throws OPFSError for a negative-duration window (endTime < startTime)', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();
      const probe = spyOnFileCreates();

      await expect(
        service.writeSession('dos-negative', 5_000_000, 1_000_000, [makeChannel()]),
      ).rejects.toBeInstanceOf(OPFSError);

      expect(probe.count()).toBeLessThan(5);
    });

    it('writes normally for a legitimate ~9-hour night (within bound)', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();

      // ~9.13 h night at 25 Hz (matching the real June 13 recording duration).
      const startTime = 1_700_000_000_000;
      const nightSeconds = Math.round(9.13 * 3600);
      const endTime = startTime + nightSeconds * 1000;
      const sampleRate = 25;
      const data = new Float32Array(nightSeconds * sampleRate);

      const manifest = await service.writeSession('legit-night', startTime, endTime, [
        makeChannel({ name: 'Flow', sampleRate, data }),
      ]);

      expect(manifest.sessionId).toBe('legit-night');
      expect(manifest.durationSeconds).toBe(nightSeconds);
      // Within bound → real chunks written.
      expect(manifest.chunks.length).toBe(Math.ceil(nightSeconds / 300));
      expect(manifest.chunks.length).toBeGreaterThan(0);
    });

    it('accepts a window exactly at MAX_SESSION_SECONDS (boundary is inclusive)', async () => {
      installOPFS();
      const service = new OPFSService();
      await service.initialize();

      const startTime = 0;
      const endTime = MAX_SESSION_SECONDS * 1000;
      // Tiny channel — we only care that the boundary does not throw.
      const data = new Float32Array([1, 2, 3]);

      const manifest = await service.writeSession('boundary', startTime, endTime, [
        makeChannel({ name: 'Flow', sampleRate: 1, data }),
      ]);
      expect(manifest.durationSeconds).toBe(MAX_SESSION_SECONDS);
    });
  });

  // -----------------------------------------------------------------------
  // Parallel, bounded-concurrency chunk writes (Change A)
  //
  // Chunk files are written with bounded concurrency (≤ 8 in flight), but the
  // manifest is ALWAYS written last — only after every chunk write resolves —
  // and a failing chunk write must still reject the whole writeSession so the
  // caller's IDB-then-OPFS compensation fires. These tests instrument the OPFS
  // mock to observe concurrency, write ordering, and the failure path.
  // -----------------------------------------------------------------------

  describe('parallel bounded-concurrency chunk writes', () => {
    /**
     * Install an instrumented in-memory OPFS that records, per file name, when
     * its writable is opened and when it closes. A barrier delays each chunk's
     * close to a later microtask/timer turn so that overlapping writes are
     * actually observable, and an optional `failFile` makes one chunk's write
     * reject.
     */
    function installInstrumentedOPFS(opts: { delayMs?: number; failFile?: string } = {}): {
      events: Array<{ file: string; phase: 'open' | 'close' }>;
      concurrency: { peak: number };
      writeOrder: string[];
    } {
      const events: Array<{ file: string; phase: 'open' | 'close' }> = [];
      const concurrency = { peak: 0 };
      const writeOrder: string[] = [];
      let openWritables = 0;

      class InstrWritable {
        private chunks: Uint8Array[] = [];
        constructor(
          private readonly fileName: string,
          private readonly onClose: (bytes: Uint8Array) => void,
        ) {
          events.push({ file: fileName, phase: 'open' });
          openWritables++;
          concurrency.peak = Math.max(concurrency.peak, openWritables);
        }
        async write(data: ArrayBuffer | ArrayBufferView | string): Promise<void> {
          if (opts.failFile && this.fileName === opts.failFile) {
            throw new Error(`synthetic write failure for ${this.fileName}`);
          }
          if (typeof data === 'string') {
            this.chunks.push(new TextEncoder().encode(data));
          } else if (data instanceof ArrayBuffer) {
            this.chunks.push(new Uint8Array(data.slice(0)));
          } else {
            const v = data as ArrayBufferView;
            this.chunks.push(
              new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)),
            );
          }
        }
        async close(): Promise<void> {
          // Yield so concurrent opens stack up before any close runs.
          await new Promise((r) => setTimeout(r, opts.delayMs ?? 2));
          const total = this.chunks.reduce((s, c) => s + c.byteLength, 0);
          const merged = new Uint8Array(total);
          let off = 0;
          for (const c of this.chunks) {
            merged.set(c, off);
            off += c.byteLength;
          }
          this.onClose(merged);
          openWritables--;
          events.push({ file: this.fileName, phase: 'close' });
          writeOrder.push(this.fileName);
        }
      }

      class InstrFileHandle {
        readonly kind = 'file' as const;
        bytes: Uint8Array = new Uint8Array(0);
        constructor(readonly name: string) {}
        async createWritable(): Promise<InstrWritable> {
          return new InstrWritable(this.name, (b) => {
            this.bytes = b;
          });
        }
        async getFile(): Promise<MockFile> {
          return new MockFile(this.bytes);
        }
      }

      class InstrDirHandle {
        readonly kind = 'directory' as const;
        private dirs = new Map<string, InstrDirHandle>();
        private files = new Map<string, InstrFileHandle>();
        constructor(readonly name: string) {}
        async getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<InstrDirHandle> {
          const e = this.dirs.get(name);
          if (e) return e;
          if (!o?.create) throw notFound(name);
          const h = new InstrDirHandle(name);
          this.dirs.set(name, h);
          return h;
        }
        async getFileHandle(name: string, o?: { create?: boolean }): Promise<InstrFileHandle> {
          const e = this.files.get(name);
          if (e) return e;
          if (!o?.create) throw notFound(name);
          const h = new InstrFileHandle(name);
          this.files.set(name, h);
          return h;
        }
        async removeEntry(name: string): Promise<void> {
          if (this.dirs.delete(name) || this.files.delete(name)) return;
          throw notFound(name);
        }
        async *values(): AsyncIterableIterator<InstrDirHandle | InstrFileHandle> {
          for (const d of this.dirs.values()) yield d;
          for (const f of this.files.values()) yield f;
        }
      }

      const root = new InstrDirHandle('');
      Object.defineProperty(navigator, 'storage', {
        value: { getDirectory: vi.fn(async () => root as unknown as FileSystemDirectoryHandle) },
        configurable: true,
        writable: true,
      });

      return { events, concurrency, writeOrder };
    }

    /** A multi-chunk session: 1 Hz over 50 minutes → 10 chunks (5 min each). */
    function manyChunkChannel(): { startTime: number; endTime: number; channel: ChannelInput } {
      const startTime = 1_000_000;
      const seconds = 50 * 60;
      const endTime = startTime + seconds * 1000;
      const data = new Float32Array(seconds); // 1 Hz
      for (let i = 0; i < data.length; i++) data[i] = i;
      return { startTime, endTime, channel: makeChannel({ name: 'Flow', sampleRate: 1, data }) };
    }

    it('writes all chunks and the manifest LAST, with bounded concurrency', async () => {
      const { events, concurrency, writeOrder } = installInstrumentedOPFS({ delayMs: 3 });
      const service = new OPFSService();
      await service.initialize();

      const { startTime, endTime, channel } = manyChunkChannel();
      const manifest = await service.writeSession('parallel-1', startTime, endTime, [channel]);

      // 10 chunks declared in the manifest, in ascending index order.
      expect(manifest.chunks).toHaveLength(10);
      manifest.chunks.forEach((c, i) => expect(c.index).toBe(i));

      // Concurrency was real (more than one writable open at once) but BOUNDED
      // at or below the configured cap of 8.
      expect(concurrency.peak).toBeGreaterThan(1);
      expect(concurrency.peak).toBeLessThanOrEqual(8);

      // The manifest is the FINAL file written — every chunk closed before it.
      const lastClosed = writeOrder[writeOrder.length - 1];
      expect(lastClosed).toBe('manifest.json');
      const manifestClosePos = events.findIndex(
        (e) => e.file === 'manifest.json' && e.phase === 'close',
      );
      const lastChunkClosePos = Math.max(
        ...events
          .map((e, i) => (e.file.endsWith('.bin') && e.phase === 'close' ? i : -1))
          .filter((i) => i >= 0),
      );
      expect(manifestClosePos).toBeGreaterThan(lastChunkClosePos);
    });

    it('caps in-flight writables at the concurrency bound for a large session', async () => {
      const { concurrency } = installInstrumentedOPFS({ delayMs: 1 });
      const service = new OPFSService();
      await service.initialize();

      // 5 Hz over 4 hours → 48 chunks; far more than the cap of 8.
      const startTime = 0;
      const seconds = 4 * 60 * 60;
      const endTime = seconds * 1000;
      const data = new Float32Array(seconds * 5);
      const manifest = await service.writeSession('parallel-big', startTime, endTime, [
        makeChannel({ name: 'Flow', sampleRate: 5, data }),
      ]);

      expect(manifest.chunks.length).toBe(48);
      // Never more than 8 writables open simultaneously.
      expect(concurrency.peak).toBeLessThanOrEqual(8);
      // And the parallelism was actually exercised (multiple in flight).
      expect(concurrency.peak).toBeGreaterThan(1);
    });

    it('rejects the whole writeSession when any chunk write fails', async () => {
      installInstrumentedOPFS({ delayMs: 1, failFile: 'chunk-003.bin' });
      const service = new OPFSService();
      await service.initialize();

      const { startTime, endTime, channel } = manyChunkChannel();

      await expect(
        service.writeSession('parallel-fail', startTime, endTime, [channel]),
      ).rejects.toBeInstanceOf(OPFSError);
    });

    it('writes the single chunk and manifest for a one-chunk session', async () => {
      const { writeOrder } = installInstrumentedOPFS({ delayMs: 1 });
      const service = new OPFSService();
      await service.initialize();

      const data = new Float32Array([1, 2, 3, 4, 5]);
      const manifest = await service.writeSession('parallel-tiny', 0, 200, [
        makeChannel({ name: 'Flow', sampleRate: 25, data }),
      ]);

      expect(manifest.chunks).toHaveLength(1);
      expect(writeOrder).toEqual(['chunk-000.bin', 'manifest.json']);
    });
  });
});
