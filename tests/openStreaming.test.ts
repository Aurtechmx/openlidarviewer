import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { primeDevFlags, resetDevFlagsForTest } from '../src/perf/devFlags';
import {
  isEptUrl,
  isAbortError,
  linkAbortSignals,
  handleRemoteEpt,
  openStreamingCopc,
  shouldTidyFailedStreamingOpen,
  shouldDropCandidateOnPostCommitCancel,
  activateCommittedStreamingCloud,
  type OpenStreamingDeps,
} from '../src/app/openStreaming';
import { RETIRED_SCAN_OWNER } from '../src/app/measurementOwnership';
import { sceneIsWhole } from '../src/app/sceneWhole';
import type { Viewer } from '../src/render/Viewer';
import type { RangeSource } from '../src/io/range/RangeSource';
import { RangeReadError } from '../src/io/range/RangeSource';
import { EptTimeoutError } from '../src/io/ept/eptTransport';
import { LoadCancelledError } from '../src/io/loadFile';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { streamedAnnotationGeoref } from '../src/render/annotate/pickGeoref';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { installFakeDom, uninstallFakeDom, type FakeEl } from './support/measurePanelDom';

const SRC_ROOT = join(import.meta.dirname, '..');

// ─────────────────────────────────────────────────────────────────────────────
// The pure decisions the extraction exposes — the only remote-open logic that
// can be decided without a Viewer, the network or the DOM.
// ─────────────────────────────────────────────────────────────────────────────

describe('isEptUrl — the COPC-vs-EPT routing predicate', () => {
  it('routes a plain ept.json entry point to EPT', () => {
    expect(isEptUrl('https://example.com/data/ept.json')).toBe(true);
  });

  it('routes an ept.json carrying an auth query or fragment to EPT', () => {
    // A signed dataset appends `?token=…`; a fragment can trail the path.
    expect(isEptUrl('https://example.com/data/ept.json?token=abc')).toBe(true);
    expect(isEptUrl('https://example.com/data/ept.json#frag')).toBe(true);
  });

  it('is case-insensitive on the filename', () => {
    expect(isEptUrl('https://example.com/EPT.JSON')).toBe(true);
  });

  it('routes a COPC file (and anything not ending in ept.json) to COPC', () => {
    expect(isEptUrl('https://example.com/data/scan.copc.laz')).toBe(false);
    // A path that merely contains the string but does not end in it stays COPC.
    expect(isEptUrl('https://example.com/ept.json.bak')).toBe(false);
  });

  it('falls back to a raw-string test when the URL will not parse, never throwing', () => {
    // `new URL('ept.json')` throws (no base); the raw fallback still routes it.
    expect(isEptUrl('ept.json')).toBe(true);
    expect(isEptUrl('%%% not a url %%%')).toBe(false);
  });
});

describe('isAbortError — the user-cancel classifier both remote handlers surface through', () => {
  it('recognises the platform AbortError (a fetch aborted by the linked signal)', () => {
    expect(isAbortError({ name: 'AbortError' })).toBe(true);
  });

  it("recognises HttpRangeSource's typed RangeReadError with code 'aborted'", () => {
    expect(isAbortError({ name: 'RangeReadError', code: 'aborted' })).toBe(true);
  });

  it('does NOT treat a non-abort RangeReadError as a cancel', () => {
    expect(isAbortError({ name: 'RangeReadError', code: 'timeout' })).toBe(false);
  });

  it('does NOT treat an ordinary error, or a non-object, as a cancel', () => {
    expect(isAbortError(new Error('boom'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
  });

  // Regression: the three streaming outcomes must classify distinctly against the
  // ACTUAL error types each layer throws, not just hand-built shapes.
  it('treats the octree user-cancel throw (a DOMException AbortError) as a cancel', () => {
    expect(isAbortError(new DOMException('Hierarchy load aborted', 'AbortError'))).toBe(true);
  });

  it('does NOT treat an internal EPT timeout (EptTimeoutError) as a cancel', () => {
    expect(isAbortError(new EptTimeoutError('EPT request timed out after 20000 ms for https://x/ept.json'))).toBe(false);
  });

  it('does NOT treat a COPC RangeReadError timeout as a cancel, but does treat its aborted', () => {
    expect(isAbortError(new RangeReadError('timeout', 'timed out'))).toBe(false);
    expect(isAbortError(new RangeReadError('aborted', 'Range read aborted'))).toBe(true);
  });

  it('does NOT treat a transport / HTTP failure as a cancel', () => {
    expect(isAbortError(new RangeReadError('transport', 'could not reach host'))).toBe(false);
    expect(isAbortError(new Error('EPT hierarchy fetch failed (500 Err) for https://x'))).toBe(false);
  });
});

describe('linkAbortSignals — composing an outer Cancel with a load controller', () => {
  it('is a no-op when there is no outer signal', () => {
    const controller = new AbortController();
    const unlink = linkAbortSignals(undefined, controller);
    expect(controller.signal.aborted).toBe(false);
    expect(() => unlink()).not.toThrow();
  });

  it('aborts the controller immediately when the outer signal is already aborted', () => {
    const outer = AbortSignal.abort();
    const controller = new AbortController();
    linkAbortSignals(outer, controller);
    expect(controller.signal.aborted).toBe(true);
  });

  it('aborts the controller when the outer signal fires later, and stops after unlink', () => {
    const outer = new AbortController();
    const controller = new AbortController();
    const unlink = linkAbortSignals(outer.signal, controller);
    expect(controller.signal.aborted).toBe(false);
    outer.abort();
    expect(controller.signal.aborted).toBe(true);

    // After unlink, a fresh controller no longer tracks the (already-fired)
    // outer — the listener was detached.
    const later = new AbortController();
    const unlink2 = linkAbortSignals(new AbortController().signal, later);
    unlink();
    unlink2();
    expect(later.signal.aborted).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// handleRemoteEpt — the guarded remote-open decisions, driven through fakes:
// the one-load-at-a-time guard, the pure URL-validation gate, and the honest
// error surfacing when the pipeline throws.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build an OpenStreamingDeps wired to spies. Only the members these guarded
 * paths reach need real behaviour; the streaming-attach collaborators are cast
 * stubs because no test here gets past the validation / chunk-load gate. A
 * `validate` override drives the pure URL gate; `loadEptRejects` simulates the
 * EPT chunk failing to load so the catch's error surfacing runs.
 */
function makeDeps(
  over: { loading?: boolean; validate?: { ok: boolean; reason?: string }; loadEptRejects?: boolean } = {},
) {
  let loading = over.loading ?? false;
  const validateRemoteEptUrl = vi.fn((url: string) => over.validate ?? { ok: true, url });
  const describeRemoteEptError = vi.fn((_err: unknown, _url: string) => 'classified EPT error');
  const calls = {
    isLoading: vi.fn(() => loading),
    setLoading: vi.fn((v: boolean) => { loading = v; }),
    showToast: vi.fn(),
    setError: vi.fn(),
    setOpening: vi.fn(),
    setCancelHandler: vi.fn(),
    setProgress: vi.fn(),
    prewarmForUrl: vi.fn(),
    getViewer: vi.fn(() => ({}) as unknown as Viewer),
    closeStreaming: vi.fn(),
    abandonStreamingOpen: vi.fn(),
    validateRemoteEptUrl,
    describeRemoteEptError,
    loadEpt: vi.fn(async () => {
      if (over.loadEptRejects) throw new Error('EPT chunk failed to load');
      return { validateRemoteEptUrl, describeRemoteEptError };
    }),
  };

  const stub = <K extends keyof OpenStreamingDeps>(): OpenStreamingDeps[K] =>
    vi.fn() as unknown as OpenStreamingDeps[K];

  const deps: OpenStreamingDeps = {
    loadStreamingPointCloud: stub<'loadStreamingPointCloud'>(),
    loadCopcWorkerClient: stub<'loadCopcWorkerClient'>(),
    loadStreamingColors: stub<'loadStreamingColors'>(),
    loadEptLaszipWorkerClient: stub<'loadEptLaszipWorkerClient'>(),
    loadEpt: calls.loadEpt as unknown as OpenStreamingDeps['loadEpt'],
    loadDiagnostics: stub<'loadDiagnostics'>(),
    viewerReady: Promise.resolve(),
    getViewer: calls.getViewer,
    isLoading: calls.isLoading,
    setLoading: calls.setLoading,
    getStreamingBenchmark: () => null,
    setStreamingBenchmark: vi.fn(),
    setCoarseStableFired: vi.fn(),
    getCopcDecoder: () => null,
    setCopcDecoder: vi.fn(),
    getEptLaszipDecoder: () => null,
    setEptLaszipDecoder: vi.fn(),
    getStreamingQuality: () => 'balanced',
    setLastStreamingReportCloud: vi.fn(),
    debug: false,
    benchmark: false,
    showToast: calls.showToast,
    dropZone: {
      setError: calls.setError,
      setOpening: calls.setOpening,
      setCancelHandler: calls.setCancelHandler,
      setProgress: calls.setProgress,
    },
    stage: { hideEmptyState: vi.fn() },
    inspector: {} as unknown as OpenStreamingDeps['inspector'],
    exportPanel: { setImageExportEnabled: () => {}, setImageExportAvailability: () => {}, setStreamingMode: () => {} } as unknown as OpenStreamingDeps['exportPanel'],
    streamingPanel: { setSourceUrl: vi.fn() } as unknown as OpenStreamingDeps['streamingPanel'],
    classLegendPanel: {} as unknown as OpenStreamingDeps['classLegendPanel'],
    inspectorCards: {} as unknown as OpenStreamingDeps['inspectorCards'],
    crsCoordinator: {} as unknown as OpenStreamingDeps['crsCoordinator'],
    bookmarks: { clear: vi.fn() },
    isPhone: () => false,
    closeStreaming: calls.closeStreaming,
    abandonStreamingOpen: calls.abandonStreamingOpen,
    clearOpenStaticLayers: vi.fn(),
    resetStreamState: vi.fn(),
    startStreamingStatusPolling: vi.fn(),
    revealStreamingChrome: vi.fn(),
    revealAnalysePanel: vi.fn(),
    prewarmExportStudio: vi.fn(),
    prewarmForUrl: calls.prewarmForUrl,
    refreshViewsUI: vi.fn(),
    hideReclassifyUi: vi.fn(),
    syncInspectClassScope: vi.fn(),
    runStreamingModules: vi.fn(() => []),
  };

  return { deps, calls };
}

// ─────────────────────────────────────────────────────────────────────────────
// Transactional streaming replacement — the ownership decisions (blocker #4).
// The current valid scene must survive any failed or cancelled replacement.
// ─────────────────────────────────────────────────────────────────────────────

describe('shouldTidyFailedStreamingOpen — a failed open never blanks a valid scene', () => {
  it('keeps a committed candidate (it is now the valid scene)', () => {
    expect(shouldTidyFailedStreamingOpen(true, false)).toBe(false);
    expect(shouldTidyFailedStreamingOpen(true, true)).toBe(false);
  });

  it('keeps a prior streaming scene when the candidate failed before commit (blocker #4A)', () => {
    // streaming A on screen, candidate B throws during build → A is intact
    // (attach is transactional), so the failure handler must NOT close it.
    expect(shouldTidyFailedStreamingOpen(false, true)).toBe(false);
  });

  it('tidies up only a first / static-replacing open that never committed', () => {
    // No prior streaming scene and nothing committed: a half-built candidate is
    // the only streaming residue, so closing it is correct and blanks nothing.
    expect(shouldTidyFailedStreamingOpen(false, false)).toBe(true);
  });
});

describe('shouldDropCandidateOnPostCommitCancel — a post-commit cancel never blanks the viewer', () => {
  it('drops the fresh stream back to still-present static layers', () => {
    expect(shouldDropCandidateOnPostCommitCancel(true, true)).toBe(true);
  });

  it('keeps a streaming→streaming candidate (the old scene is already gone)', () => {
    // No static layers to fall back to: dropping the committed candidate would
    // blank the viewer, so the late cancel keeps it.
    expect(shouldDropCandidateOnPostCommitCancel(false, true)).toBe(false);
  });

  it('does nothing when there was no cancel', () => {
    expect(shouldDropCandidateOnPostCommitCancel(true, false)).toBe(false);
    expect(shouldDropCandidateOnPostCommitCancel(false, false)).toBe(false);
  });
});

describe('handleRemoteEpt — the guarded remote-open decisions', () => {
  it('refuses a second open while one is in flight, without claiming the flag', async () => {
    const { deps, calls } = makeDeps({ loading: true });
    await handleRemoteEpt('https://example.com/ept.json', undefined, deps).catch(() => {});
    expect(calls.showToast).toHaveBeenCalledWith(expect.stringContaining('Already loading'));
    // Never even loaded the EPT chunk, and never claimed the load flag.
    expect(calls.loadEpt).not.toHaveBeenCalled();
    expect(calls.setLoading).not.toHaveBeenCalled();
  });

  it('surfaces a validation failure on the drop zone and never touches the viewer', async () => {
    const { deps, calls } = makeDeps({ validate: { ok: false, reason: 'That is not an http(s) URL.' } });
    // A failed open rejects with the message it showed, so the Stage's URL field can show it inline too.
    await expect(handleRemoteEpt('ftp://nope/ept.json', undefined, deps)).rejects.toThrow();
    // The pure gate ran and its reason reached the user, with the ept.json hint.
    expect(calls.validateRemoteEptUrl).toHaveBeenCalledTimes(1);
    expect(calls.setError).toHaveBeenCalledWith(
      expect.stringContaining('That is not an http(s) URL.'),
    );
    expect(calls.setError.mock.calls[0][0]).toContain('ept.json');
    // Gated before any viewer / attach work.
    expect(calls.getViewer).not.toHaveBeenCalled();
    expect(calls.closeStreaming).not.toHaveBeenCalled();
    // The flag was claimed synchronously and always released in `finally`.
    expect(calls.setLoading).toHaveBeenNthCalledWith(1, true);
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('claims the flag and proceeds past the guard for a valid, unclaimed open', async () => {
    const { deps, calls } = makeDeps({ validate: { ok: true }, loadEptRejects: true });
    await handleRemoteEpt('https://example.com/ept.json', undefined, deps).catch(() => {});
    // Valid URL ⇒ the guard let it through: the flag is claimed and the EPT
    // chunk pre-warm + load both fire.
    expect(calls.setLoading).toHaveBeenNthCalledWith(1, true);
    expect(calls.prewarmForUrl).toHaveBeenCalledTimes(1);
    expect(calls.loadEpt).toHaveBeenCalledTimes(1);
  });

  it('surfaces a chunk-load failure honestly, tidies up, and releases the flag', async () => {
    // The EPT chunk itself fails to load, so `eptUrlMod` never arrives and the
    // catch falls back to the generic classifier — the honest error path.
    const { deps, calls } = makeDeps({ validate: { ok: true }, loadEptRejects: true });
    await handleRemoteEpt('https://example.com/ept.json', undefined, deps).catch(() => {});
    expect(calls.setError).toHaveBeenCalledTimes(1);
    // A failed open that attached nothing leaves no scan to close: the
    // streaming panel it showed is hidden, and the cards of a static scan
    // that was open stay as they were.
    expect(calls.abandonStreamingOpen).toHaveBeenCalledTimes(1);
    expect(calls.closeStreaming).not.toHaveBeenCalled();
    // And the one-load flag is always released.
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('a manifest that stalls past the internal timeout surfaces as a timeout, not a silent cancel', async () => {
    vi.useFakeTimers();
    // A fetch that never answers on its own; it rejects only when its signal
    // aborts (a server that accepts the connection but then hangs).
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        new Promise<Response>((_resolve, reject) => {
          const sig = init?.signal;
          sig?.addEventListener(
            'abort',
            () => reject(sig.reason ?? new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { deps, calls } = makeDeps({ validate: { ok: true } });
      // The manifest path destructures these off the lazy EPT module before it
      // fetches; expose them, including the typed timeout the fix now throws.
      (calls.loadEpt as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        validateRemoteEptUrl: calls.validateRemoteEptUrl,
        describeRemoteEptError: calls.describeRemoteEptError,
        parseEptMetadata: vi.fn(),
        EptStreamingPointCloud: vi.fn(),
        EptChunkDecoder: vi.fn(),
        EptTimeoutError,
        eptUrlSearch: vi.fn(() => ''),
        createEptTransport: vi.fn(),
      });
      // The open rethrows the classified message so the Stage URL field can show
      // it inline; the rejection is observed before the timer fires.
      const rejection = expect(
        handleRemoteEpt('https://example.com/ept.json', undefined, deps),
      ).rejects.toThrow('classified EPT error');
      // Fire the internal 20 s manifest deadline while the fetch is still hanging.
      await vi.advanceTimersByTimeAsync(20_000);
      await rejection;
      // The stall was surfaced as an error, NOT swallowed as a cancel...
      expect(calls.setError).toHaveBeenCalled();
      // ...and classified as a timeout: the error handed to the describer carries
      // code 'timeout', so isAbortError never read it as a user cancel.
      const errArg = calls.describeRemoteEptError.mock.calls.at(-1)?.[0];
      expect(errArg).toBeInstanceOf(EptTimeoutError);
      expect((errArg as { code?: string }).code).toBe('timeout');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('handleRemoteEpt: a Cancel stops the open before the manifest request', () => {
  // The manifest request takes its own timeout controller, linked to the load's.
  // A listener added to a signal that has already aborted never runs, so a
  // Cancel that landed before the link (or during the chunk import, or while the
  // Viewer loaded) used to reach `fetch` with a live signal and wait out the
  // 20 s manifest timer.

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => { resolve = res; });
    return { promise, resolve };
  }

  /** The lazy EPT module, complete enough to reach the manifest request. */
  const eptModule = (calls: ReturnType<typeof makeDeps>['calls']) => ({
    validateRemoteEptUrl: calls.validateRemoteEptUrl,
    describeRemoteEptError: calls.describeRemoteEptError,
    parseEptMetadata: vi.fn(),
    EptStreamingPointCloud: vi.fn(),
    EptChunkDecoder: vi.fn(),
    EptTimeoutError,
    eptUrlSearch: vi.fn(() => ''),
    createEptTransport: vi.fn(),
  });

  /** A fetch that records whether its signal was live, then rejects as aborted. */
  function recordingFetch() {
    const requests: Array<{ aborted: boolean }> = [];
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      requests.push({ aborted: init?.signal?.aborted ?? false });
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    });
    vi.stubGlobal('fetch', fetchMock);
    return requests;
  }

  /** A cancelled open is quiet: no error, no "Opening" line, no teardown, flag released. */
  function expectQuietCancel(calls: ReturnType<typeof makeDeps>['calls']): void {
    expect(calls.setError).not.toHaveBeenCalled();
    expect(calls.setOpening).not.toHaveBeenCalled();
    expect(calls.closeStreaming).not.toHaveBeenCalled();
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  }

  it('sends no request when the Cancel fired before the open began', async () => {
    const requests = recordingFetch();
    try {
      const { deps, calls } = makeDeps({ validate: { ok: true } });
      calls.loadEpt.mockResolvedValueOnce(eptModule(calls) as never);
      const outer = new AbortController();
      outer.abort();

      await handleRemoteEpt('https://example.com/ept.json', outer.signal, deps);

      expect(requests).toEqual([]);
      expectQuietCancel(calls);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends no request when Cancel lands while the EPT chunk is loading', async () => {
    const requests = recordingFetch();
    try {
      const { deps, calls } = makeDeps({ validate: { ok: true } });
      const chunk = deferred<ReturnType<typeof eptModule>>();
      calls.loadEpt.mockReturnValueOnce(chunk.promise as never);
      const outer = new AbortController();

      const open = handleRemoteEpt('https://example.com/ept.json', outer.signal, deps);
      outer.abort();
      chunk.resolve(eptModule(calls));
      await open;

      expect(requests).toEqual([]);
      expect(calls.validateRemoteEptUrl).not.toHaveBeenCalled();
      expectQuietCancel(calls);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends no request when Cancel lands while the Viewer is loading', async () => {
    const requests = recordingFetch();
    try {
      const { deps: base, calls } = makeDeps({ validate: { ok: true } });
      calls.loadEpt.mockResolvedValueOnce(eptModule(calls) as never);
      const viewer = deferred<void>();
      const deps: OpenStreamingDeps = { ...base, viewerReady: viewer.promise };
      const outer = new AbortController();

      const open = handleRemoteEpt('https://example.com/ept.json', outer.signal, deps);
      // Let the chunk import settle so the open is parked on the Viewer.
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(calls.validateRemoteEptUrl).toHaveBeenCalledTimes(1);
      outer.abort();
      viewer.resolve();
      await open;

      expect(requests).toEqual([]);
      expect(calls.getViewer).not.toHaveBeenCalled();
      expectQuietCancel(calls);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// openStreamingCopc — transactional replacement (gate F4). A COPC candidate
// that clears the range probe but fails to PARSE (StreamingPointCloud.open
// rejects) must not tear the current scene down: the prior-scan teardown is
// deferred to attachStreamingCloud's own build-then-detach, which never runs
// when the open rejects. This is the seam that keeps a range-capable host
// serving a malformed COPC from blanking the scene the user still has.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build an OpenStreamingDeps for the COPC open path, wired far enough to run
 * `openStreamingCopc` end to end. `openRejects` makes `StreamingPointCloud.open`
 * reject (a malformed COPC that passed the range probe); the spies let the tests
 * assert whether the exclusive-scene teardown (clear static layers + attach the
 * replacement) ran — and it must run ONLY once the candidate has opened.
 */
function makeCopcDeps(over: { openRejects?: boolean; attachRejects?: boolean; priorStreamingCloud?: boolean; staticLayers?: number } = {}) {
  // A structurally-complete streaming cloud so the post-open panel/inspector
  // wiring runs without a stray undefined-access aborting the flow early.
  const cloud = {
    kind: 'copc' as const,
    name: 'scan.copc.laz',
    sourcePointCount: 1000,
    // What is on the GPU at attach — a bounded subset, never the source total.
    residentPointCount: 40,
    metadata: {
      header: { min: [0, 0, 0], max: [10, 10, 5], pointDataRecordFormat: 6 },
      info: { spacing: 0.05 },
    },
    maxDepth: () => 4,
    octree: { nodes: () => [] as unknown[] },
    crs: () => null,
  };
  const openSpy = vi.fn(async () => {
    if (over.openRejects) throw new Error('malformed COPC hierarchy');
    return cloud;
  });
  const attachStreamingCloud = vi.fn(async () => {
    if (over.attachRejects) throw new Error('GPU mesh build failed');
  });
  const viewer = {
    ready: Promise.resolve(),
    hasStreamingCloud: over.priorStreamingCloud ?? true,
    // Static layers present before the open — drives `replacingStatic`. Default
    // 0 so the streaming→streaming cases below exercise the no-fallback path.
    clouds: () => Array.from({ length: over.staticLayers ?? 0 }, () => ({})),
    attachStreamingCloud,
    setMode: vi.fn(),
    frameAll: vi.fn(),
    measure: { reset: vi.fn(), claimUnowned: vi.fn() },
    annotate: { clear: vi.fn(), reset: vi.fn(), resetHistory: vi.fn(), claimUnowned: vi.fn() },
    availableImageExportModes: () => [],
  } as unknown as Viewer;

  const calls = {
    openSpy,
    attachStreamingCloud,
    closeStreaming: vi.fn(),
    clearOpenStaticLayers: vi.fn(),
    resetStreamState: vi.fn(),
    // Post-commit activation spies (blockers #2/#3): a failed open must never fire these.
    hideEmptyState: vi.fn(),
    refreshProvenance: vi.fn(),
    refreshCrs: vi.fn(),
  };

  const stub = <K extends keyof OpenStreamingDeps>(): OpenStreamingDeps[K] =>
    vi.fn() as unknown as OpenStreamingDeps[K];

  const deps: OpenStreamingDeps = {
    loadStreamingPointCloud: vi.fn(async () => ({
      StreamingPointCloud: { open: openSpy },
    })) as unknown as OpenStreamingDeps['loadStreamingPointCloud'],
    loadCopcWorkerClient: vi.fn(async () => ({
      CopcWorkerClient: class {},
    })) as unknown as OpenStreamingDeps['loadCopcWorkerClient'],
    loadStreamingColors: vi.fn(async () => ({
      availableStreamingModes: () => [],
      defaultStreamingMode: () => 'rgb',
    })) as unknown as OpenStreamingDeps['loadStreamingColors'],
    loadEptLaszipWorkerClient: stub<'loadEptLaszipWorkerClient'>(),
    loadEpt: stub<'loadEpt'>(),
    loadDiagnostics: stub<'loadDiagnostics'>(),
    viewerReady: Promise.resolve(),
    getViewer: () => viewer,
    isLoading: () => false,
    setLoading: vi.fn(),
    getStreamingBenchmark: () => null,
    setStreamingBenchmark: vi.fn(),
    setCoarseStableFired: vi.fn(),
    getCopcDecoder: () => null,
    setCopcDecoder: vi.fn(),
    getEptLaszipDecoder: () => null,
    setEptLaszipDecoder: vi.fn(),
    getStreamingQuality: () => 'balanced',
    setLastStreamingReportCloud: vi.fn(),
    debug: false,
    benchmark: false,
    showToast: vi.fn(),
    dropZone: {
      setError: vi.fn(),
      setOpening: vi.fn(),
      setCancelHandler: vi.fn(),
      setProgress: vi.fn(),
    },
    stage: { hideEmptyState: calls.hideEmptyState },
    inspector: {
      element: { classList: { remove: vi.fn() } },
      setStreamingMode: vi.fn(),
      setDetail: vi.fn(),
      setStreamingDetail: vi.fn(),
      setReport: vi.fn(),
    } as unknown as OpenStreamingDeps['inspector'],
    exportPanel: {
      setImageExportEnabled: vi.fn(),
      setImageExportAvailability: vi.fn(),
      setStreamingMode: vi.fn(),
    } as unknown as OpenStreamingDeps['exportPanel'],
    streamingPanel: {
      setPhase: vi.fn(),
      show: vi.fn(),
      setColorModes: vi.fn(),
      setQuality: vi.fn(),
      setSummary: vi.fn(),
      setSourceUrl: vi.fn(),
    } as unknown as OpenStreamingDeps['streamingPanel'],
    classLegendPanel: {
      setClasses: vi.fn(),
      hide: vi.fn(),
      getVisibility: () => ({ isFiltered: () => false }),
    } as unknown as OpenStreamingDeps['classLegendPanel'],
    inspectorCards: {
      refreshProvenanceFromStreaming: calls.refreshProvenance,
      refreshDatasetIntelligenceFromStreamingCloud: vi.fn(),
    } as unknown as OpenStreamingDeps['inspectorCards'],
    crsCoordinator: {
      refreshCrsForStreamingCloud: calls.refreshCrs,
    } as unknown as OpenStreamingDeps['crsCoordinator'],
    bookmarks: { clear: vi.fn() },
    isPhone: () => false,
    closeStreaming: calls.closeStreaming,
    clearOpenStaticLayers: calls.clearOpenStaticLayers,
    resetStreamState: vi.fn(),
    startStreamingStatusPolling: vi.fn(),
    revealStreamingChrome: vi.fn(),
    revealAnalysePanel: vi.fn(),
    prewarmExportStudio: vi.fn(),
    prewarmForUrl: vi.fn(),
    refreshViewsUI: vi.fn(),
    hideReclassifyUi: vi.fn(),
    syncInspectClassScope: vi.fn(),
    runStreamingModules: vi.fn(() => []),
  };

  return { deps, calls };
}

describe('openStreamingCopc — transactional replacement (gate F4)', () => {
  it('leaves the prior streaming scene intact when the candidate fails to open', async () => {
    const { deps, calls } = makeCopcDeps({ openRejects: true, priorStreamingCloud: true });
    await expect(
      openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, deps),
    ).rejects.toThrow(/malformed COPC/i);

    // The open was reached (so we're past the range probe) …
    expect(calls.openSpy).toHaveBeenCalledTimes(1);
    // … but it REJECTED, and the prior scene's teardown is deferred to
    // attachStreamingCloud — which never ran. So nothing was torn down: no
    // detach of the streaming cloud, no clearing of static layers.
    expect(calls.attachStreamingCloud).not.toHaveBeenCalled();
    expect(calls.closeStreaming).not.toHaveBeenCalled();
    expect(calls.clearOpenStaticLayers).not.toHaveBeenCalled();
  });

  it('tears down (attaches the replacement, clears static layers) only once the candidate opens', async () => {
    const { deps, calls } = makeCopcDeps({ openRejects: false, priorStreamingCloud: true });
    await openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, deps);

    // A candidate that DOES open reaches the exclusive-scene teardown: static
    // layers cleared and the replacement attached (attach's own detach retires
    // the prior streaming cloud) — the "after the candidate opened" ordering.
    expect(calls.openSpy).toHaveBeenCalledTimes(1);
    expect(calls.clearOpenStaticLayers).toHaveBeenCalledTimes(1);
    expect(calls.attachStreamingCloud).toHaveBeenCalledTimes(1);
  });

  it('Cancel on the replace question leaves the current scene and its work untouched', async () => {
    const { deps, calls } = makeCopcDeps({ priorStreamingCloud: false, staticLayers: 1 });
    const replaceGuard = vi.fn(async () => 'cancel' as const);
    await expect(
      openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, { ...deps, replaceGuard }),
    ).rejects.toThrow(/cancel/i);
    expect(replaceGuard).toHaveBeenCalledWith({ kind: 'scan', name: 'scan.copc.laz' });
    expect(calls.attachStreamingCloud).not.toHaveBeenCalled();
    expect(calls.clearOpenStaticLayers).not.toHaveBeenCalled();
    expect(deps.bookmarks.clear).not.toHaveBeenCalled();
  });

  it('Replace clears the old work only after the new scan has committed', async () => {
    const { deps, calls } = makeCopcDeps({ priorStreamingCloud: false, staticLayers: 1 });
    const order: string[] = [];
    calls.attachStreamingCloud.mockImplementation(async () => { order.push('attach'); });
    (deps.bookmarks.clear as ReturnType<typeof vi.fn>).mockImplementation(() => { order.push('clearWork'); });
    await openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, { ...deps, replaceGuard: async () => 'replace' });
    expect(order[0]).toBe('attach');
    expect(order).toContain('clearWork');
    expect(deps.refreshViewsUI).toHaveBeenCalled();
  });

  it('preserves the static scene when the ATTACH itself fails (pass-7 A)', async () => {
    // The candidate opens, but attachStreamingCloud throws (e.g. GPU mesh build).
    // Because the static-layer clear is deferred until AFTER a successful attach,
    // a failed attach must leave the static scene intact — not a blank viewer.
    const { deps, calls } = makeCopcDeps({ attachRejects: true, priorStreamingCloud: true });
    await expect(
      openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, deps),
    ).rejects.toThrow(/GPU mesh build failed/);
    expect(calls.attachStreamingCloud).toHaveBeenCalledTimes(1);
    // The attach threw BEFORE the clear ran, so the static layers survive.
    expect(calls.clearOpenStaticLayers).not.toHaveBeenCalled();
  });

  it('hands the load-cancel signal to attachStreamingCloud so it can gate its own commit (#4C)', async () => {
    const { deps, calls } = makeCopcDeps({ priorStreamingCloud: true });
    const signal = new AbortController().signal;
    await openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', signal, deps);
    expect(calls.attachStreamingCloud).toHaveBeenCalledTimes(1);
    // The 6th positional argument is the AbortSignal — the seam the pre-commit
    // gate reads to keep the previous scene on a streaming→streaming cancel.
    expect((calls.attachStreamingCloud.mock.calls[0] as unknown[])[5]).toBe(signal);
  });

  it('a cancel before the candidate opens tears nothing down (early guard)', async () => {
    const { deps, calls } = makeCopcDeps({ priorStreamingCloud: true, staticLayers: 2 });
    const ac = new AbortController();
    ac.abort();
    await expect(
      openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', ac.signal, deps),
    ).rejects.toThrow();
    // Cancelled before the exclusive-scene teardown: no attach, no close, no clear.
    expect(calls.attachStreamingCloud).not.toHaveBeenCalled();
    expect(calls.closeStreaming).not.toHaveBeenCalled();
    expect(calls.clearOpenStaticLayers).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Post-commit application-metadata activation (blockers #2 and #3). A candidate's
// CRS / provenance / usage must become authoritative ONLY after the scene commits.
// ─────────────────────────────────────────────────────────────────────────────

describe('activateCommittedStreamingCloud — the shared publish seam', () => {
  it('publishes empty-state, provenance and CRS for a committed cloud', () => {
    const { deps, calls } = makeCopcDeps();
    activateCommittedStreamingCloud(
      { kind: 'ept', name: 'site.ept', sourcePointCount: 9, crs: () => null },
      deps,
    );
    expect(calls.hideEmptyState).toHaveBeenCalledTimes(1);
    expect(calls.refreshProvenance).toHaveBeenCalledTimes(1);
    // This is how EPT reaches CrsService at all (blocker #2).
    expect(calls.refreshCrs).toHaveBeenCalledTimes(1);
  });

  it('resets the streaming panel controls for the committed cloud', () => {
    // A stream replacing a stream never passes through hide(), so the old
    // scan's pause state and full-cloud grade stood on the new scan's panel.
    const { deps } = makeCopcDeps();
    const resetStreamingUiForScan = vi.fn();
    activateCommittedStreamingCloud(
      { kind: 'copc', name: 'next.copc.laz', sourcePointCount: 9, crs: () => null },
      { ...deps, resetStreamingUiForScan },
    );
    expect(resetStreamingUiForScan).toHaveBeenCalledTimes(1);
  });
});

describe('openStreamingCopc — metadata is published only AFTER commit (blocker #3)', () => {
  it('a successful open publishes CRS + provenance exactly once', async () => {
    const { deps, calls } = makeCopcDeps({ priorStreamingCloud: true });
    await openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, deps);
    expect(calls.attachStreamingCloud).toHaveBeenCalledTimes(1);
    expect(calls.refreshCrs).toHaveBeenCalledTimes(1);
    expect(calls.refreshProvenance).toHaveBeenCalledTimes(1);
  });

  it('an ATTACH failure never publishes the candidate CRS or provenance', async () => {
    // Streaming A active; candidate B fails to attach. B's CRS/provenance must NOT
    // become authoritative — that was the silent visible-A / CRS-B corruption.
    const { deps, calls } = makeCopcDeps({ attachRejects: true, priorStreamingCloud: true });
    await expect(
      openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, deps),
    ).rejects.toThrow(/GPU mesh build failed/);
    expect(calls.refreshCrs).not.toHaveBeenCalled();
    expect(calls.refreshProvenance).not.toHaveBeenCalled();
    expect(calls.hideEmptyState).not.toHaveBeenCalled();
  });

  it('an OPEN failure (before attach) never publishes candidate metadata', async () => {
    const { deps, calls } = makeCopcDeps({ openRejects: true, priorStreamingCloud: true });
    await expect(
      openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, deps),
    ).rejects.toThrow(/malformed COPC/i);
    expect(calls.refreshCrs).not.toHaveBeenCalled();
    expect(calls.refreshProvenance).not.toHaveBeenCalled();
  });
});

describe('openStreamingCopc — the Detail readout states residency, not the source twice', () => {
  it('publishes the resident set and the source total as separate figures', async () => {
    const { deps } = makeCopcDeps();
    await openStreamingCopc(
      { kind: () => 'local-file' } as unknown as RangeSource,
      'scan.copc.laz',
      new AbortController().signal,
      deps,
    );
    const inspector = deps.inspector as unknown as {
      setStreamingDetail: ReturnType<typeof vi.fn>;
      setDetail: ReturnType<typeof vi.fn>;
    };
    expect(inspector.setStreamingDetail).toHaveBeenCalledWith({
      residentPointCount: 40,
      sourcePointCount: 1000,
      sourcePointCountKnown: true,
    });
    // The static "shown / total" seam means a fully held cloud; a streaming
    // source must not reach it at all.
    expect(inspector.setDetail).not.toHaveBeenCalled();
  });
});

describe('no streaming open path passes a source total as both figures', () => {
  it('leaves the positional setDetail seam to the static open', () => {
    // The EPT, out-of-core and tileset opens publish through the same helper.
    // A source read is what catches a regression at a site whose full open is
    // not exercised here.
    for (const file of [
      'src/app/openStreaming.ts',
      'src/app/heavyLasExecutor.ts',
      'src/app/openTilesetLayer.ts',
    ]) {
      const text = readFileSync(join(SRC_ROOT, file), 'utf8');
      expect(text, file).not.toMatch(/\binspector\.setDetail\(/);
    }
  });
});

describe('handleRemoteEpt: a committed open resets the classification surfaces', () => {
  // A COPC open empties and hides the legend, hides Edit classes and clears the
  // class-scope stamp. The EPT open skipped that, so the legend and the
  // reclassify panel of the scan open before it stayed on screen.
  it('empties the legend, hides it and hides Edit classes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    try {
      const { deps, calls } = makeCopcDeps({ priorStreamingCloud: true });
      const cloud = {
        kind: 'ept' as const,
        name: 'site',
        dataType: 'binary',
        sourcePointCount: 10,
        availableColorModes: () => [],
        defaultColorMode: () => 'elevation',
        maxDepth: () => 1,
        octree: { nodes: () => [] as unknown[] },
        crs: () => null,
      };
      const loadEpt = vi.fn(async () => ({
        validateRemoteEptUrl: (url: string) => ({ ok: true, url }),
        describeRemoteEptError: () => 'EPT error',
        parseEptMetadata: () => ({
          isEpt: true,
          metadata: { bounds: { conforming: [0, 0, 0, 1, 1, 1] }, dataType: 'binary', schema: [], span: 128 },
        }),
        EptStreamingPointCloud: { open: async () => cloud },
        EptChunkDecoder: class {},
        EptTimeoutError,
        eptUrlSearch: () => '',
        createEptTransport: () => ({}),
      }));
      const open: OpenStreamingDeps = { ...deps, loadEpt: loadEpt as unknown as OpenStreamingDeps['loadEpt'] };

      await handleRemoteEpt('https://example.com/ept.json', undefined, open);

      expect(calls.attachStreamingCloud).toHaveBeenCalledTimes(1);
      expect(open.dropZone.setError).not.toHaveBeenCalled();
      expect(open.classLegendPanel.setClasses).toHaveBeenCalledWith(new Map());
      expect(open.classLegendPanel.hide).toHaveBeenCalled();
      expect(open.hideReclassifyUi).toHaveBeenCalled();
      expect(open.syncInspectClassScope).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('handleRemoteEpt: the code of the binary decode worker', () => {
  const route = {};

  async function open(flags: string, dataType: 'binary' | 'laszip', cancelDuringLoad = false) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    primeDevFlags(flags);
    const outer = new AbortController();
    const { deps, calls } = makeCopcDeps({ priorStreamingCloud: true });
    const cloud = {
      kind: 'ept' as const, name: 'site', dataType, sourcePointCount: 10,
      availableColorModes: () => [], defaultColorMode: () => 'elevation', maxDepth: () => 1,
      octree: { nodes: () => [] as unknown[] }, crs: () => null,
    };
    const loadEptBinaryRoute = vi.fn(async () => {
      if (cancelDuringLoad) outer.abort();
      return { openEptBinaryRoute: () => route };
    });
    const EptChunkDecoder = vi.fn(function decoder() {});
    try {
      await handleRemoteEpt('https://example.com/ept.json', outer.signal, {
        ...deps,
        getEptLaszipDecoder: () => ({}) as never,
        loadEpt: (async () => ({
          validateRemoteEptUrl: (url: string) => ({ ok: true, url }),
          describeRemoteEptError: () => 'EPT error',
          parseEptMetadata: () => ({
            isEpt: true,
            metadata: { bounds: { conforming: [0, 0, 0, 1, 1, 1] }, dataType, schema: [], span: 128 },
          }),
          EptStreamingPointCloud: { open: async () => cloud },
          EptChunkDecoder, EptTimeoutError, loadEptBinaryRoute,
          eptUrlSearch: () => '', createEptTransport: () => ({}),
        })) as unknown as OpenStreamingDeps['loadEpt'],
      });
    } finally {
      vi.unstubAllGlobals();
      resetDevFlagsForTest();
    }
    return { calls, loadEptBinaryRoute, routeOf: () => (EptChunkDecoder.mock.calls as unknown[][])[0]?.[2] };
  }

  it('is not requested by a default open', async () => {
    const o = await open('', 'binary');
    expect(o.calls.attachStreamingCloud).toHaveBeenCalledTimes(1);
    expect(o.loadEptBinaryRoute).not.toHaveBeenCalled();
    expect(o.routeOf()).toBeNull();
  });

  it('is requested once under the flag, for a binary dataset only', async () => {
    const binary = await open('?eptBinaryWorker=on', 'binary');
    expect(binary.loadEptBinaryRoute).toHaveBeenCalledTimes(1);
    expect(binary.routeOf()).toBe(route);
    const laszip = await open('?eptBinaryWorker=on', 'laszip');
    expect(laszip.loadEptBinaryRoute).not.toHaveBeenCalled();
    expect(laszip.routeOf()).toBeNull();
  });

  it('a cancel while it loads attaches nothing', async () => {
    const o = await open('?eptBinaryWorker=on', 'binary', true);
    expect(o.loadEptBinaryRoute).toHaveBeenCalledTimes(1);
    expect(o.calls.attachStreamingCloud).not.toHaveBeenCalled();
  });
});

describe('a streamed open leaves the scene as it is while it reads', () => {
  it('says so while a COPC file is read, and not while it attaches', async () => {
    const { deps, calls } = makeCopcDeps({ priorStreamingCloud: true });
    const whole: Array<[string, boolean]> = [];
    const open = calls.openSpy.getMockImplementation()!;
    calls.openSpy.mockImplementation(async () => { whole.push(['read', sceneIsWhole()]); return open(); });
    calls.attachStreamingCloud.mockImplementation(async () => { whole.push(['attach', sceneIsWhole()]); });
    await openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, deps);
    expect(whole).toEqual([['read', true], ['attach', false]]);
  });

  it('takes that back when the read of a COPC file fails', async () => {
    const { deps } = makeCopcDeps({ openRejects: true, priorStreamingCloud: true });
    await openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal, deps).catch(() => {});
    expect(sceneIsWhole()).toBe(false);
  });

  it('says so while the manifest and the first tiles of an EPT dataset arrive, and not while it attaches', async () => {
    const whole: Array<[string, boolean]> = [];
    const manifest = new ReadableStream<Uint8Array>({
      pull(c) { whole.push(['body', sceneIsWhole()]); c.enqueue(new TextEncoder().encode('{}')); c.close(); },
    }, { highWaterMark: 0 });
    vi.stubGlobal('fetch', vi.fn(async () => { whole.push(['request', sceneIsWhole()]); return new Response(manifest); }));
    const { deps, calls } = makeCopcDeps({ priorStreamingCloud: true });
    calls.attachStreamingCloud.mockImplementation(async () => { whole.push(['attach', sceneIsWhole()]); });
    const cloud = {
      kind: 'ept' as const, name: 'site', dataType: 'binary', sourcePointCount: 10,
      availableColorModes: () => [], defaultColorMode: () => 'elevation', maxDepth: () => 1,
      octree: { nodes: () => [] as unknown[] }, crs: () => null,
    };
    try {
      await handleRemoteEpt('https://example.com/ept.json', undefined, {
        ...deps,
        loadEpt: (async () => ({
          validateRemoteEptUrl: (url: string) => ({ ok: true, url }),
          describeRemoteEptError: () => 'EPT error',
          parseEptMetadata: () => ({ isEpt: true, metadata: { bounds: { conforming: [0, 0, 0, 1, 1, 1] }, dataType: 'binary', schema: [], span: 128 } }),
          EptStreamingPointCloud: { open: async () => { whole.push(['tiles', sceneIsWhole()]); return cloud; } },
          EptChunkDecoder: class {}, EptTimeoutError, eptUrlSearch: () => '', createEptTransport: () => ({}),
        })) as unknown as OpenStreamingDeps['loadEpt'],
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(whole).toEqual([['request', true], ['body', true], ['tiles', true], ['attach', false]]);
  });
});

describe('a COPC with no readable data never reaches the open scene', () => {
  const damaged = () => buildSyntheticCopc({ corrupt: 'bad-hierarchy-entry' }).buffer;
  const signal = () => new AbortController().signal;

  /** Deps that open with the real COPC reader. */
  function realDeps(over: { priorStreamingCloud: boolean; staticLayers: number }) {
    const { deps, calls } = makeCopcDeps(over);
    const replaceGuard = vi.fn(async () => 'none' as const);
    return {
      calls, replaceGuard,
      deps: { ...deps, replaceGuard, loadStreamingPointCloud: (async () => ({ StreamingPointCloud })) as unknown as OpenStreamingDeps['loadStreamingPointCloud'] },
    };
  }

  /** Nothing the user has open was asked about, replaced or relabelled. */
  function expectSceneUntouched({ deps, calls, replaceGuard }: ReturnType<typeof realDeps>): void {
    expect(replaceGuard).not.toHaveBeenCalled();
    expect(calls.attachStreamingCloud).not.toHaveBeenCalled();
    expect(calls.closeStreaming).not.toHaveBeenCalled();
    expect(calls.clearOpenStaticLayers).not.toHaveBeenCalled();
    expect(calls.hideEmptyState).not.toHaveBeenCalled();
    expect(calls.refreshCrs).not.toHaveBeenCalled();
    expect(calls.refreshProvenance).not.toHaveBeenCalled();
    expect(deps.bookmarks.clear).not.toHaveBeenCalled();
    expect(deps.setLastStreamingReportCloud).not.toHaveBeenCalled();
    expect(deps.setCopcDecoder).not.toHaveBeenCalled();
    expect(deps.setStreamingBenchmark).not.toHaveBeenCalled();
    const panel = deps.streamingPanel as unknown as Record<string, ReturnType<typeof vi.fn>>;
    for (const call of ['setSourceUrl', 'setSummary', 'setColorModes', 'setQuality']) expect(panel[call], call).not.toHaveBeenCalled();
  }

  it.each([
    ['a loaded scan', { priorStreamingCloud: false, staticLayers: 1 }],
    ['a streamed scan', { priorStreamingCloud: true, staticLayers: 0 }],
  ])('over %s', async (_label, prior) => {
    const open = realDeps(prior);
    await expect(openStreamingCopc(new ArrayBufferRangeSource(damaged()), 'bad.copc.laz', signal(), open.deps))
      .rejects.toThrow(/bad\.copc\.laz declares 100 points.*damaged or incomplete/);
    expectSceneUntouched(open);
  });

  it('leaves the panel of an open stream as it was, and shows it when no stream is open', async () => {
    for (const priorStreamingCloud of [true, false]) {
      const { deps } = realDeps({ priorStreamingCloud, staticLayers: 0 });
      await openStreamingCopc(new ArrayBufferRangeSource(damaged()), 'bad.copc.laz', signal(), deps).catch(() => {});
      expect(deps.streamingPanel.setPhase).toHaveBeenCalledTimes(priorStreamingCloud ? 0 : 1);
      expect(deps.streamingPanel.show).toHaveBeenCalledTimes(priorStreamingCloud ? 0 : 1);
    }
  });

  it('leaves the benchmark of an open stream in place, and sets a new one once a file is attached', async () => {
    const benchmark = { recordNetworkBytes: vi.fn() };
    const instrumented = (deps: OpenStreamingDeps): OpenStreamingDeps => ({
      ...deps,
      benchmark: true,
      loadDiagnostics: (async () => ({
        StreamingBenchmark: function StreamingBenchmark() { return benchmark; },
        InstrumentedRangeSource: function InstrumentedRangeSource(inner: RangeSource, onBytes: (n: number) => void) {
          return Object.assign(Object.create(inner) as RangeSource, {
            readRange: async (at: number, n: number, s?: AbortSignal) => { onBytes(n); return inner.readRange(at, n, s); },
          });
        },
      })) as unknown as OpenStreamingDeps['loadDiagnostics'],
    });
    const refused = realDeps({ priorStreamingCloud: true, staticLayers: 0 });
    await openStreamingCopc(new ArrayBufferRangeSource(damaged()), 'bad.copc.laz', signal(), instrumented(refused.deps)).catch(() => {});
    expect(benchmark.recordNetworkBytes).toHaveBeenCalled();
    expectSceneUntouched(refused);

    const opened = realDeps({ priorStreamingCloud: true, staticLayers: 0 });
    await openStreamingCopc(new ArrayBufferRangeSource(buildSyntheticCopc().buffer), 'good.copc.laz', signal(), instrumented(opened.deps));
    expect((opened.calls.attachStreamingCloud.mock.calls[0] as unknown[])[4]).toBe(benchmark);
    expect(opened.deps.setStreamingBenchmark).toHaveBeenCalledWith(benchmark);
  });

  it('a readable file still replaces the scene (control)', async () => {
    const { deps, calls, replaceGuard } = realDeps({ priorStreamingCloud: false, staticLayers: 1 });
    await openStreamingCopc(new ArrayBufferRangeSource(buildSyntheticCopc().buffer), 'good.copc.laz', signal(), deps);
    expect(replaceGuard).toHaveBeenCalledTimes(1);
    expect(calls.attachStreamingCloud).toHaveBeenCalledTimes(1);
    expect(calls.clearOpenStaticLayers).toHaveBeenCalledTimes(1);
  });

  it('a cancel while the file is read is a cancel, whatever the read threw', async () => {
    const cancel = new AbortController();
    const range = new ArrayBufferRangeSource(damaged());
    const read = range.readRange.bind(range);
    range.readRange = async (at, n, s) => { cancel.abort(); return read(at, n, s); };
    const open = realDeps({ priorStreamingCloud: true, staticLayers: 0 });
    await expect(openStreamingCopc(range, 'bad.copc.laz', cancel.signal, open.deps)).rejects.toBeInstanceOf(LoadCancelledError);
    expectSceneUntouched(open);
  });
});

describe('a candidate that is not attached is closed', () => {
  const run = async (over: Parameters<typeof makeCopcDeps>[0], outcome: 'none' | 'cancel') => {
    const { deps, calls } = makeCopcDeps(over);
    const close = vi.fn(async () => {});
    const inner = calls.openSpy.getMockImplementation()!;
    calls.openSpy.mockImplementation(async () => Object.assign((await inner())!, { close }));
    await openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, 'scan.copc.laz', new AbortController().signal,
      { ...deps, replaceGuard: async () => outcome }).catch(() => {});
    return close.mock.calls.length;
  };

  it('once, when the replace question is cancelled or the attach fails', async () => {
    expect(await run({}, 'cancel')).toBe(1);
    expect(await run({ attachRejects: true }, 'none')).toBe(1);
  });

  it('never, once it is on screen', async () => {
    expect(await run({}, 'none')).toBe(0);
  });
});

describe('handleRemoteEpt: a refused dataset leaves the open stream as it was', () => {
  async function openEpt(over: { rejects?: boolean; cancelReplace?: boolean; priorStreamingCloud: boolean }) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    const { deps, calls } = makeCopcDeps({ priorStreamingCloud: over.priorStreamingCloud });
    const close = vi.fn(async () => {});
    const cloud = { kind: 'ept' as const, name: 'site', dataType: 'binary', close };
    try {
      await handleRemoteEpt('https://example.com/ept.json', undefined, {
        ...deps,
        replaceGuard: async () => (over.cancelReplace ? 'cancel' : 'none'),
        loadEpt: (async () => ({
          validateRemoteEptUrl: (url: string) => ({ ok: true, url }),
          describeRemoteEptError: (err: Error) => err.message,
          parseEptMetadata: () => ({ isEpt: true, metadata: { bounds: { conforming: [0, 0, 0, 1, 1, 1] }, dataType: 'binary', schema: [], span: 128 } }),
          EptStreamingPointCloud: { open: async () => { if (over.rejects) throw new Error('no tile'); return cloud; } },
          EptChunkDecoder: class {}, EptTimeoutError, eptUrlSearch: () => '', createEptTransport: () => ({}),
        })) as unknown as OpenStreamingDeps['loadEpt'],
      }).catch(() => {});
    } finally {
      vi.unstubAllGlobals();
    }
    return { deps, calls, close };
  }

  it('does not write on its panel, and shows the panel when no stream is open', async () => {
    const over = await openEpt({ rejects: true, priorStreamingCloud: true });
    expect(over.deps.dropZone.setError).toHaveBeenCalledWith('no tile');
    expect(over.deps.streamingPanel.setPhase).not.toHaveBeenCalled();
    expect(over.deps.streamingPanel.setSourceUrl).not.toHaveBeenCalled();
    expect(over.calls.attachStreamingCloud).not.toHaveBeenCalled();
    const first = await openEpt({ rejects: true, priorStreamingCloud: false });
    expect(first.deps.streamingPanel.show).toHaveBeenCalledTimes(1);
  });

  it('closes the dataset when the replace question is cancelled', async () => {
    const { calls, close } = await openEpt({ cancelReplace: true, priorStreamingCloud: true });
    expect(calls.attachStreamingCloud).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('openStreamingCopc: the note card open on the scan that is replaced', () => {
  beforeAll(() => {
    installFakeDom({ ns: true, textarea: true, noResizeObserver: true });
    const g = globalThis as unknown as Record<string, unknown>;
    (g.document as Record<string, unknown>).querySelector = () => null;
    g.window = { innerWidth: 1280, innerHeight: 800 };
  });
  afterAll(() => {
    uninstallFakeDom();
    delete (globalThis as { window?: unknown }).window;
  });

  type V3 = [number, number, number];
  const AT = { x: 12.5, y: -3.25, z: 4 };
  const SITE: V3 = [500000, 4100000, 200];
  const NEXT: V3 = [612000, 3950000, 40];

  /** The real annotation tool over the COPC open. `answer` is that of the replace question, when one is asked. */
  async function page(answer: 'none' | 'replace' = 'none') {
    const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
    const annotate = new AnnotationController();
    await annotate.ensureEditor();
    const { deps, calls } = makeCopcDeps();
    const base = (await calls.openSpy())!;
    let stream: { name: string; renderOrigin: V3 } | null = null;
    let whileItOpens = (): void => {};
    const viewer = {
      ...deps.getViewer(), annotate, clouds: () => [], getCloud: () => undefined,
      measure: { reset: vi.fn(), claimUnowned: vi.fn(), getMeasurements: () => [], removeMeasurement: vi.fn() },
      get streamingCloud() { return stream; },
      get hasStreamingCloud() { return stream !== null; },
      attachStreamingCloud: async (s: unknown) => { whileItOpens(); stream = s as typeof stream; },
    } as unknown as Viewer;
    const card = annotate.editorElement as unknown as FakeEl;
    return {
      annotate,
      /** Open a COPC over the scan on screen. `run` runs after the question and before the new scan is attached. */
      open: async (name: string, renderOrigin: V3, run = (): void => {}): Promise<void> => {
        whileItOpens = run;
        calls.openSpy.mockResolvedValueOnce({ ...base, name, renderOrigin } as never);
        await openStreamingCopc({ kind: () => 'local-file' } as unknown as RangeSource, name, new AbortController().signal,
          { ...deps, getViewer: () => viewer, replaceGuard: async () => answer });
      },
      pick: (): void => annotate.beginDraft(AT, 0, 0, undefined, streamedAnnotationGeoref(AT, stream)),
      type: (text: string): void => {
        const title = card.querySelectorAll('.olv-anno-editor-title')[0]!;
        title.value = text;
        title.dispatchEvent({ type: 'input' });
      },
      save: (): void => card.querySelectorAll('.olv-anno-editor-save')[0]!.click(),
      hint: (): string => (annotate.hint as unknown as FakeEl).textContent,
    };
  }
  const NOT_SAVED = 'The scan this point was picked on was closed, so the annotation was not saved';

  it('saves no note on the second COPC for a point picked on the first', async () => {
    const p = await page();
    await p.open('site.copc.laz', SITE);
    p.pick();
    await p.open('next.copc.laz', NEXT);
    p.save();
    expect(p.annotate.getAnnotations()).toEqual([]);
    expect(p.hint()).toContain(NOT_SAVED);
  });

  it('saves a note picked on the COPC that is open', async () => {
    const p = await page();
    await p.open('site.copc.laz', SITE);
    await p.open('next.copc.laz', NEXT);
    p.pick();
    p.save();
    expect(p.annotate.getAnnotations()).toHaveLength(1);
    expect(p.annotate.getAnnotations()[0]).toMatchObject({ layerId: 'next.copc.laz', localPosition: AT, worldPosition: { x: 612012.5, y: 3949996.75, z: 44 } });
  });

  it('keeps the card with what was typed in it after the question, and says why it is not saved', async () => {
    const p = await page('replace');
    await p.open('site.copc.laz', SITE);
    p.pick();
    p.save();
    await p.open('next.copc.laz', NEXT, () => { p.pick(); p.type('Crack in the kerb'); });
    expect(p.annotate.getAnnotations()).toEqual([]);
    expect(p.annotate.hasUnsavedEdit).toBe(true);
    p.save();
    expect(p.annotate.getAnnotations()).toEqual([]);
    expect(p.hint()).toContain(NOT_SAVED);
  });

  it('a note that Undo brings back after the swap belongs to the replaced scan', async () => {
    const p = await page();
    await p.open('site.copc.laz', SITE);
    p.pick();
    p.save();
    p.annotate.remove(p.annotate.getAnnotations()[0]!.id);
    await p.open('next.copc.laz', NEXT);
    p.annotate.undo();
    expect(p.annotate.getAnnotations().map((n) => [n.layerId, n.owner?.layerId])).toEqual([['site.copc.laz', RETIRED_SCAN_OWNER]]);
  });

  it('a note kept from the replaced scan belongs to that scan after an edit', async () => {
    const p = await page();
    await p.open('site.copc.laz', SITE);
    await p.open('next.copc.laz', NEXT, () => { p.pick(); p.save(); });
    const note = p.annotate.getAnnotations()[0]!;
    p.annotate.beginEdit(note.id, 0, 0);
    p.type('Crack in the kerb');
    p.save();
    const { updatedAt: _updated, ...rest } = note;
    expect(p.annotate.getAnnotations()).toHaveLength(1);
    expect(p.annotate.getAnnotations()[0]).toMatchObject({ ...rest, title: 'Crack in the kerb', owner: { layerId: RETIRED_SCAN_OWNER } });
  });

  it('closes a card whose text the question named', async () => {
    const p = await page('replace');
    await p.open('site.copc.laz', SITE);
    p.pick();
    p.type('Crack in the kerb');
    await p.open('next.copc.laz', NEXT);
    expect(p.annotate.isEditing).toBe(false);
  });
});
