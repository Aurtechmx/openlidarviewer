import { describe, it, expect, vi, beforeEach } from 'vitest';

// The out-of-core LAS bridge is mocked so this suite can drive `openScan`'s
// routing against every bridge outcome without a real header peek, worker or
// OPFS. It defaults to `not-heavy` so the pre-existing static-loader tests below
// keep reaching `loadLocalSource` exactly as before; individual tests override
// `heavyResult` to return `attached`, `cancelled`, or a fail-closed heavy status.
let heavyResult: HeavyOpenResult = { status: 'not-heavy' };
vi.mock('../src/app/openLocalHeavyLas', async (importActual) => ({
  // Keep the REAL `describeHeavyRefusal` (a pure string builder `openScan` calls
  // to phrase the refusal); only the async bridge decision is stubbed.
  ...(await importActual<typeof import('../src/app/openLocalHeavyLas')>()),
  openLocalHeavyLas: vi.fn(async () => heavyResult),
}));

import {
  openScan,
  layerChipCount,
  shouldResetSavedWork,
  type OpenScanDeps,
} from '../src/app/openScan';
import type { HeavyOpenResult } from '../src/app/heavyLasTypes';
import { LoadError } from '../src/io/loadErrors';
import { LoadCancelledError } from '../src/io/loadFile';
import { COPC_DETECT_MIN_BYTES } from '../src/io/copc/copcDetect';
import type { Viewer } from '../src/render/Viewer';
import type { ClassScope } from '../src/render/class/classScope';
import { buildZip } from '../src/convert/zipStore';
import { archiveNameOf } from '../src/io/archiveSource';
import { tarOf } from './helpers/tarBuild';

// ─────────────────────────────────────────────────────────────────────────────
// The two pure decisions the extraction exposes — the only load-pipeline logic
// that can be decided without a Viewer, a canvas or the DOM.
// ─────────────────────────────────────────────────────────────────────────────

describe('layerChipCount — the file-total vs display-subset decision', () => {
  it('shows the source total when the display cloud was budget-reduced below it', () => {
    // A 100M-point file rendered at a 4M budget: the Layers chip names the file.
    expect(layerChipCount(100_000_000, 4_000_000)).toBe(100_000_000);
  });

  it('shows the display count when the load was NOT reduced (original === display)', () => {
    expect(layerChipCount(4_000_000, 4_000_000)).toBe(4_000_000);
  });

  it('shows the display count when the source total is unknown (undefined)', () => {
    // No header-declared total — the display count is the only number we have.
    expect(layerChipCount(undefined, 2_500_000)).toBe(2_500_000);
  });

  it('never shows a source total smaller than the display count', () => {
    // Defensive: a smaller "original" is not a reduction, so it must not win.
    expect(layerChipCount(1_000, 4_000)).toBe(4_000);
  });

  it('treats a zero source total as absent', () => {
    expect(layerChipCount(0, 4_000)).toBe(4_000);
  });
});

describe('shouldResetSavedWork — fresh project vs additive open', () => {
  it('resets on the first loaded cloud', () => {
    expect(shouldResetSavedWork(1)).toBe(true);
  });

  it('resets defensively when the scene is somehow empty', () => {
    expect(shouldResetSavedWork(0)).toBe(true);
  });

  it('keeps saved work when a second cloud is added (additive open)', () => {
    expect(shouldResetSavedWork(2)).toBe(false);
    expect(shouldResetSavedWork(5)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The three-way router — session / COPC / static — the decidable dispatch.
// ─────────────────────────────────────────────────────────────────────────────

/** A minimal File stand-in: `openScan` reads only `.name` and `.slice(...).arrayBuffer()`. */
function fakeFile(name: string, head?: ArrayBuffer): File {
  return {
    name,
    slice: () => ({ arrayBuffer: async () => head ?? new ArrayBuffer(0) }),
  } as unknown as File;
}

/** A 589-byte COPC head: "LASF" magic, a "copc" info VLR at 377, record id 1 at 393. */
function copcHead(): ArrayBuffer {
  const buf = new ArrayBuffer(COPC_DETECT_MIN_BYTES);
  const u8 = new Uint8Array(buf);
  u8[0] = 0x4c; u8[1] = 0x41; u8[2] = 0x53; u8[3] = 0x46; // LASF
  u8[377] = 0x63; u8[378] = 0x6f; u8[379] = 0x70; u8[380] = 0x63; // copc
  new DataView(buf).setUint16(393, 1, true); // COPC info VLR record id
  return buf;
}

/**
 * Build an OpenScanDeps wired to spies. `loadLocalSource` rejects by default so
 * the static route stops at the loader without needing a real cloud / GPU — the
 * routing and the loading-flag lifecycle are what these tests observe. A
 * `loading` override starts the one-load-at-a-time guard closed.
 */
function makeDeps(over: { loading?: boolean; graphicsFail?: boolean } = {}) {
  let loading = over.loading ?? false;
  const calls = {
    importSession: vi.fn(async () => {}),
    isLoading: vi.fn(() => loading),
    setLoading: vi.fn((v: boolean) => { loading = v; }),
    showToast: vi.fn(),
    setOpening: vi.fn(),
    setCancelHandler: vi.fn(),
    setProgress: vi.fn(),
    setPreload: vi.fn(),
    setError: vi.fn(),
    openLocalCopc: vi.fn(async () => {}),
    loadLocalSource: vi.fn(async () => { throw new Error('loader not exercised in this test'); }),
    closeStreaming: vi.fn(),
    abandonStreamingOpen: vi.fn(),
  };

  // One stable viewer stub, not a fresh object per call: the router reads
  // `hasStreamingCloud` when the open begins and again if it fails, and those
  // two reads have to see the same object for the comparison to mean anything.
  const viewerStub = {
    hasStreamingCloud: false,
    ...(over.graphicsFail ? { ready: Promise.reject(new Error('no adapter')) } : {}),
  };
  if (over.graphicsFail) void viewerStub.ready?.catch(() => {});

  const deps: OpenScanDeps = {
    viewerReady: Promise.resolve(),
    getViewer: () => viewerStub as unknown as Viewer,
    importSession: calls.importSession,
    isLoading: calls.isLoading,
    setLoading: calls.setLoading,
    showToast: calls.showToast,
    dropZone: {
      setOpening: calls.setOpening,
      setCancelHandler: calls.setCancelHandler,
      setProgress: calls.setProgress,
      setPreload: calls.setPreload,
      setError: calls.setError,
    },
    openLocalCopc: calls.openLocalCopc,
    loadLocalSource: calls.loadLocalSource,
    renderBudget: 1_000_000,
    isPhone: () => false,
    deviceMemoryGB: () => 8,
    stage: { hideEmptyState: vi.fn(), showEmptyState: vi.fn() },
    closeStreaming: calls.closeStreaming,
    abandonStreamingOpen: calls.abandonStreamingOpen,
    scans: { setActive: vi.fn(), activeId: null } as unknown as OpenScanDeps['scans'],
    layerIdentity: { bindOnLoad: vi.fn(() => null), ensureStoresWired: vi.fn(), stableIdFor: vi.fn(() => null) },
    inspector: {} as unknown as OpenScanDeps['inspector'],
    exportPanel: { setImageExportEnabled: () => {}, setImageExportAvailability: () => {}, setStreamingMode: () => {} } as unknown as OpenScanDeps['exportPanel'],
    inspectorCards: {} as unknown as OpenScanDeps['inspectorCards'],
    crsCoordinator: {} as unknown as OpenScanDeps['crsCoordinator'],
    dock: {} as unknown as OpenScanDeps['dock'],
    navBar: {} as unknown as OpenScanDeps['navBar'],
    bookmarks: { clear: vi.fn(), names: () => [] },
    layerService: { refreshCrsFlags: vi.fn() },
    setLayerVisible: vi.fn(),
    rememberSourceFile: vi.fn(),
    rememberReduced: vi.fn(),
    refreshAnnotationPanel: vi.fn(),
    setCurrentColorMode: vi.fn(),
    loadApplyDisplayProfile: vi.fn(async () => ({ applyDisplayProfile: vi.fn() })),
    runModules: vi.fn(async () => []),
    currentClassScope: vi.fn(() => ({}) as unknown as ClassScope),
    prewarmExportStudio: vi.fn(),
    getPendingShareState: () => null,
    clearPendingShareState: vi.fn(),
    applyShareState: vi.fn(),
    bareMode: false,
    showProjectCard: vi.fn(),
    revealAnalysePanel: vi.fn(),
    showInstantAnswer: vi.fn(),
    refreshClassLegend: vi.fn(),
    debug: false,
    benchmark: false,
    getDebugOverlay: () => null,
    getStreamingDeps: () => ({}) as unknown as ReturnType<OpenScanDeps["getStreamingDeps"]>,
  };

  return { deps, calls };
}

beforeEach(() => {
  heavyResult = { status: 'not-heavy' };
});

describe('openScan — the file router', () => {
  it('routes an .olvsession to the session loader UNDER the load guard, never the cloud worker', async () => {
    const { deps, calls } = makeDeps();
    await openScan(fakeFile('survey.olvsession'), deps);
    expect(calls.importSession).toHaveBeenCalledTimes(1);
    // FIX C: the session reroute now runs UNDER the one-load-at-a-time guard.
    // An embed `load-file` is wrapped as a File whose NAME the host controls, so
    // a `x.olvsession` name reaching the session loader unthrottled could stack
    // repeated restores. It still touches no cloud loader, and it claims then
    // releases the flag around the restore.
    expect(calls.isLoading).toHaveBeenCalled();
    expect(calls.setLoading).toHaveBeenNthCalledWith(1, true);
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.openLocalCopc).not.toHaveBeenCalled();
  });

  it('shows an opening line for a session, and lets a session error stand', async () => {
    const { deps, calls } = makeDeps();
    let op = 7;
    Object.defineProperty(deps.dropZone, 'operation', { get: () => op });
    calls.importSession.mockImplementationOnce(async () => {
      expect(calls.setOpening).toHaveBeenCalledWith('Opening survey.olvsession…');
    });
    await openScan(fakeFile('survey.olvsession'), deps);
    expect(calls.setOpening).toHaveBeenCalledTimes(1);
    expect(calls.setProgress).toHaveBeenCalledWith(null);
    calls.setProgress.mockClear();
    // setError ends the operation, so the error stays on screen.
    calls.importSession.mockImplementationOnce(async () => { op = 8; });
    await openScan(fakeFile('survey.olvsession'), deps);
    expect(calls.setProgress).not.toHaveBeenCalled();
  });

  it('refuses a second .olvsession while a load is in flight (no stacking)', async () => {
    const { deps, calls } = makeDeps({ loading: true });
    await openScan(fakeFile('survey.olvsession'), deps);
    expect(calls.showToast).toHaveBeenCalledWith(expect.stringContaining('Already loading'));
    expect(calls.importSession).not.toHaveBeenCalled();
    expect(calls.setLoading).not.toHaveBeenCalled(); // guard rejects before claiming the flag
  });

  it('refuses a second load while one is in flight, without starting anything', async () => {
    const { deps, calls } = makeDeps({ loading: true });
    await openScan(fakeFile('scan.laz'), deps);
    expect(calls.showToast).toHaveBeenCalledWith(
      expect.stringContaining('Already loading'),
    );
    expect(calls.importSession).not.toHaveBeenCalled();
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.setLoading).not.toHaveBeenCalled(); // never claimed the flag
  });

  it('reports a graphics backend that cannot start in plain words, before the file is read', async () => {
    const { deps, calls } = makeDeps({ graphicsFail: true });
    await openScan(fakeFile('scan.laz'), deps);
    expect(calls.setError).toHaveBeenCalledWith(
      'This browser could not start 3D graphics. Neither WebGPU nor WebGL 2 is available. '
        + 'Turn on hardware acceleration in the browser settings, or try another browser.',
      undefined,
    );
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('Cancel ends an open that waits for a graphics backend that never answers', async () => {
    const { deps, calls } = makeDeps();
    (deps.getViewer() as unknown as { ready: Promise<void> }).ready = new Promise(() => {});
    const opening = openScan(fakeFile('scan.laz'), deps);
    await vi.waitFor(() => expect(calls.setCancelHandler).toHaveBeenCalled());
    const cancel = calls.setCancelHandler.mock.calls.map((c) => (c as unknown[])[0]).find((fn) => typeof fn === 'function') as () => void;
    cancel();
    await opening;
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
    expect(calls.setError.mock.calls.flat().join(' ')).not.toContain('3D graphics');
  });

  it('routes a COPC file to the streaming pipeline, not the static loader', async () => {
    const { deps, calls } = makeDeps();
    await openScan(fakeFile('cloud.copc.laz', copcHead()), deps);
    expect(calls.openLocalCopc).toHaveBeenCalledTimes(1);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    // The flag is claimed and released around the streaming open.
    expect(calls.setLoading).toHaveBeenNthCalledWith(1, true);
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('routes a non-COPC file to the static loader and reports a loader failure honestly', async () => {
    const { deps, calls } = makeDeps();
    await openScan(fakeFile('scan.las', new ArrayBuffer(0)), deps);
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
    expect(calls.openLocalCopc).not.toHaveBeenCalled();
    // A failed load surfaces on the drop zone and always releases the loading
    // flag in `finally`. It tidies a HALF-OPEN stream, which is the one this
    // open was attaching; a static file that never parsed opened no stream, so
    // there is nothing of its own to tidy. Closing here used to take down a
    // streaming scan that belonged to the project rather than to the
    // candidate.
    expect(calls.setError).toHaveBeenCalledTimes(1);
    expect(calls.closeStreaming).not.toHaveBeenCalled();
    expect(calls.setLoading).toHaveBeenNthCalledWith(1, true);
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('tidies the stream when the streaming open itself fails mid-flight', async () => {
    const { deps, calls } = makeDeps();
    const viewer = deps.getViewer() as unknown as { hasStreamingCloud: boolean };
    // Mid-flight means the scan reached the screen and then the open failed, so
    // the fake attaches before it rejects. A rejection that attached nothing
    // leaves nothing to tidy, which the assertion below would not distinguish.
    calls.openLocalCopc.mockImplementationOnce(async () => {
      viewer.hasStreamingCloud = true;
      throw new Error('range read failed');
    });

    await openScan(fakeFile('cloud.copc.laz', copcHead()), deps);

    expect(calls.openLocalCopc).toHaveBeenCalledTimes(1);
    expect(calls.setError).toHaveBeenCalledTimes(1);
    expect(calls.closeStreaming).toHaveBeenCalledTimes(1);
    // Closing the half-open stream hides its panel; nothing more to abandon.
    expect(calls.abandonStreamingOpen).not.toHaveBeenCalled();
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('hides the streaming panel when a COPC open fails before anything attached', async () => {
    // The COPC open shows its panel on "Loading metadata…" before the first
    // read. A failure before the attach left that panel up, with nothing
    // streaming behind it, and the only teardown also cleared the cards of a
    // static scan that was still open.
    const { deps, calls } = makeDeps();
    calls.openLocalCopc.mockImplementationOnce(async () => { throw new Error('not a COPC file'); });

    await openScan(fakeFile('cloud.copc.laz', copcHead()), deps);

    expect(calls.setError).toHaveBeenCalledTimes(1);
    expect(calls.abandonStreamingOpen).toHaveBeenCalledTimes(1);
    expect(calls.closeStreaming).not.toHaveBeenCalled();
  });

  it('hides the streaming panel when a COPC open is cancelled before anything attached', async () => {
    const { deps, calls } = makeDeps();
    calls.openLocalCopc.mockImplementationOnce(async () => { throw new LoadCancelledError(); });

    await openScan(fakeFile('cloud.copc.laz', copcHead()), deps);

    expect(calls.setError).not.toHaveBeenCalled();
    expect(calls.abandonStreamingOpen).toHaveBeenCalledTimes(1);
    expect(calls.closeStreaming).not.toHaveBeenCalled();
  });

  it('leaves a streaming scan that was already open when a later open fails', async () => {
    // The regression this guards: a flag set before the heavy bridge ran stayed
    // set when the bridge threw, so a failure on a plain file closed the scan
    // already on screen. Observing what appeared during the open cannot make
    // that mistake.
    const { deps, calls } = makeDeps();
    (deps.getViewer() as unknown as { hasStreamingCloud: boolean }).hasStreamingCloud = true;

    await openScan(fakeFile('scan.las', new ArrayBuffer(0)), deps);

    expect(calls.setError).toHaveBeenCalledTimes(1);
    expect(calls.closeStreaming).not.toHaveBeenCalled();
    // The open scene's panel describes the stream that stays.
    expect(calls.abandonStreamingOpen).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The fail-CLOSED contract for heavy LAS. The out-of-core architecture is
// fail-SAFE: a heavy file whose out-of-core index could not be built must NOT
// fall through to the whole-file loader, whose `new Uint8Array(total)` is the
// very allocation that made the file heavy. It must refuse instead. A file that
// is NOT heavy keeps falling through, so this is a fail-closed for heavy files
// only, never a blanket refusal.
// ─────────────────────────────────────────────────────────────────────────────

describe('openScan — heavy-LAS fail-closed routing', () => {
  const refusalPreflight = new LoadError(
    'memory-constraint',
    'big.las: not enough storage for the streaming index. Convert it to COPC or EPT.',
  );

  it('NEVER calls loadLocalSource for a KNOWN-HEAVY LAS when the bridge is unavailable', async () => {
    heavyResult = { status: 'unavailable', heavy: true, reason: 'OPFS or Web Workers unavailable' };
    const { deps, calls } = makeDeps();
    await openScan(fakeFile('big.las', new ArrayBuffer(0)), deps);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    // The refusal is surfaced to the user on the drop zone.
    expect(calls.setError).toHaveBeenCalledTimes(1);
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('NEVER calls loadLocalSource for a KNOWN-HEAVY LAS when the bridge refused (preflight)', async () => {
    heavyResult = { status: 'refused', heavy: true, error: refusalPreflight };
    const { deps, calls } = makeDeps();
    await openScan(fakeFile('big.las', new ArrayBuffer(0)), deps);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.setError).toHaveBeenCalledTimes(1);
  });

  it('NEVER calls loadLocalSource for a KNOWN-HEAVY LAS when the bridge build failed', async () => {
    heavyResult = { status: 'failed', heavy: true, error: new Error('index build threw') };
    const { deps, calls } = makeDeps();
    await openScan(fakeFile('big.las', new ArrayBuffer(0)), deps);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.setError).toHaveBeenCalledTimes(1);
  });

  it('STILL calls loadLocalSource for a NOT-heavy file on the same bridge statuses', async () => {
    for (const status of [
      { status: 'unavailable', heavy: false, reason: 'OPFS or Web Workers unavailable' },
      { status: 'failed', heavy: false, error: new Error('x') },
    ] as HeavyOpenResult[]) {
      heavyResult = status;
      const { deps, calls } = makeDeps();
      await openScan(fakeFile('small.las', new ArrayBuffer(0)), deps);
      // Not heavy → the whole-file loader is free to take it (it rejects here,
      // which is the loader-not-exercised stub, proving it WAS reached).
      expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
    }
  });

  it('surfaces a refusal message that names the reason and points to COPC/EPT', async () => {
    heavyResult = { status: 'refused', heavy: true, error: refusalPreflight };
    const { deps, calls } = makeDeps();
    await openScan(fakeFile('big.las', new ArrayBuffer(0)), deps);
    const message = calls.setError.mock.calls[0][0] as string;
    expect(message).toContain('storage');
    expect(message).toMatch(/COPC|EPT/);
  });

  it('surfaces a named reason for an unavailable heavy file and points to COPC/EPT', async () => {
    heavyResult = { status: 'unavailable', heavy: true, reason: 'OPFS or Web Workers unavailable' };
    const { deps, calls } = makeDeps();
    await openScan(fakeFile('big.las', new ArrayBuffer(0)), deps);
    const message = calls.setError.mock.calls[0][0] as string;
    expect(message).toMatch(/storage|browser/i);
    expect(message).toMatch(/COPC|EPT/);
  });

  it('stops on attached and cancelled without calling the whole-file loader', async () => {
    heavyResult = { status: 'cancelled' };
    const cancelled = makeDeps();
    await openScan(fakeFile('big.las', new ArrayBuffer(0)), cancelled.deps);
    expect(cancelled.calls.loadLocalSource).not.toHaveBeenCalled();
    expect(cancelled.calls.setError).not.toHaveBeenCalled();
  });
});

describe('openScan reads the file prefix once', () => {
  it('slices the file a single time before the loader, and hands the bytes on', async () => {
    // A non-COPC head: the sniff, the heavy peek and the loader's preflight
    // all consume the one 64 KiB read. The stand-in counts every slice.
    // The CRS identity's content fingerprint reuses that head and adds one
    // tail slice of at most 64 KiB; it never reads the prefix again.
    const slices: Array<[number, number]> = [];
    const head = new ArrayBuffer(65_536);
    const file = {
      name: 'plain.laz',
      size: 10_000_000,
      slice: (start = 0, end = 10_000_000) => {
        slices.push([start, end]);
        return { arrayBuffer: async () => (start === 0 ? head : new ArrayBuffer(end - start)) };
      },
    } as unknown as File;
    const { deps, calls } = makeDeps();
    await openScan(file, deps);
    expect(slices.filter(([start]) => start === 0)).toHaveLength(1);
    expect(slices.filter(([start]) => start !== 0)).toEqual([[10_000_000 - 65_536, 10_000_000]]);
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
    const options = (calls.loadLocalSource.mock.calls[0] as unknown as [File, unknown, { head?: ArrayBuffer }])[2];
    expect(options.head).toBe(head);
  });
});

describe('openScan: review packages and TIFF image layers', () => {
  const tiffHead = () => new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0]).buffer;
  const spiedFile = (name: string, head: ArrayBuffer) => {
    const slice = vi.fn(() => ({ arrayBuffer: async () => head }));
    return { file: { name, slice } as unknown as File, slice };
  };

  it('opens a review package in its panel and releases the load flag', async () => {
    const { deps, calls } = makeDeps();
    const openReviewPackage = vi.fn(async () => {});
    deps.openReviewPackage = openReviewPackage;
    const { file, slice } = spiedFile('Pier.OLVREVIEW', new ArrayBuffer(0));
    await openScan(file, deps);
    expect(openReviewPackage).toHaveBeenCalledWith(file);
    expect(slice).not.toHaveBeenCalled();
    expect(calls.setLoading.mock.calls).toEqual([[true], [false]]);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.setOpening).not.toHaveBeenCalled();
  });

  it('gives a tile index to its dialog without reading it as a scan, and releases the load flag', async () => {
    const { deps, calls } = makeDeps();
    const openTileIndex = vi.fn(async () => {});
    deps.openTileIndex = openTileIndex;
    const { file, slice } = spiedFile('Site.VPC', new ArrayBuffer(0));
    await openScan(file, deps);
    expect(openTileIndex).toHaveBeenCalledWith(file);
    expect(slice).not.toHaveBeenCalled();
    expect(calls.setLoading.mock.calls).toEqual([[true], [false]]);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.setOpening).not.toHaveBeenCalled();
  });

  it('releases the load flag when the tile index fails to open', async () => {
    const { deps, calls } = makeDeps();
    deps.openTileIndex = vi.fn(async () => { throw new Error('no chunk'); });
    await expect(openScan(fakeFile('site.vpc'), deps)).rejects.toThrow('no chunk');
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('releases the load flag when a review package fails to open', async () => {
    const { deps, calls } = makeDeps();
    deps.openReviewPackage = vi.fn(async () => { throw new Error('not a package'); });
    await expect(openScan(fakeFile('pier.olvreview'), deps)).rejects.toThrow('not a package');
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
  });

  it('opens a .tif with a TIFF signature as an image layer once the viewer is ready', async () => {
    const { deps, calls } = makeDeps();
    const order: string[] = [];
    let ready!: () => void;
    (deps as { viewerReady: Promise<void> }).viewerReady = new Promise<void>((r) => { ready = () => { order.push('ready'); r(); }; });
    const openImageLayer = vi.fn(async () => { order.push('image'); });
    deps.openImageLayer = openImageLayer;
    const { file } = spiedFile('ortho.TIFF', tiffHead());
    const done = openScan(file, deps);
    await new Promise((r) => setTimeout(r, 0));
    expect(openImageLayer).not.toHaveBeenCalled();
    ready();
    await done;
    expect(order).toEqual(['ready', 'image']);
    expect(openImageLayer).toHaveBeenCalledWith(file);
    expect(calls.setLoading.mock.calls).toEqual([[true], [false]]);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
  });

  it('releases the load flag when the image layer fails to open', async () => {
    const { deps, calls } = makeDeps();
    deps.openImageLayer = vi.fn(async () => { throw new Error('unsupported compression'); });
    await expect(openScan(fakeFile('ortho.tif', tiffHead()), deps)).rejects.toThrow('unsupported compression');
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
  });

  it('sends a .tif without a TIFF signature to the scan loader', async () => {
    const { deps, calls } = makeDeps();
    const openImageLayer = vi.fn(async () => {});
    deps.openImageLayer = openImageLayer;
    await openScan(fakeFile('notreally.tif', new Uint8Array([0x4c, 0x41, 0x53, 0x46]).buffer), deps);
    expect(openImageLayer).not.toHaveBeenCalled();
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
  });

  it('never reads the head of a non-TIFF name before the scan loader starts', async () => {
    const { deps, calls } = makeDeps();
    const openImageLayer = vi.fn(async () => {});
    deps.openImageLayer = openImageLayer;
    deps.openReviewPackage = vi.fn(async () => {});
    let readBeforeOpening = false;
    const slice = vi.fn(() => {
      if (calls.setOpening.mock.calls.length === 0) readBeforeOpening = true;
      return { arrayBuffer: async () => tiffHead() };
    });
    await openScan({ name: 'scan.laz', slice } as unknown as File, deps);
    expect(openImageLayer).not.toHaveBeenCalled();
    expect(deps.openReviewPackage).not.toHaveBeenCalled();
    expect(readBeforeOpening).toBe(false);
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
  });

  it('takes a .tif to the scan loader when no image layer opener is wired', async () => {
    const { deps, calls } = makeDeps();
    await openScan(fakeFile('ortho.tif', tiffHead()), deps);
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
  });
});

describe('openScan: a scan inside a .zip', () => {
  const lasBytes = (): Uint8Array => {
    const b = new Uint8Array(400);
    b.set([0x4c, 0x41, 0x53, 0x46]);
    return b;
  };

  it('opens the one LAS a .zip holds through the scan loader, under the inner name', async () => {
    const { deps, calls } = makeDeps();
    deps.openReviewPackage = vi.fn(async () => {});
    const las = lasBytes();
    const zip = new File([buildZip([{ name: '__MACOSX/._scan.las', bytes: new Uint8Array(4) }, { name: 'job/scan.las', bytes: las }]) as BlobPart], 'job.zip');
    await openScan(zip, deps);
    expect(deps.openReviewPackage).not.toHaveBeenCalled();
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
    const opened = (calls.loadLocalSource.mock.calls[0] as unknown as [File])[0];
    expect(opened.name).toBe('scan.las');
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(las);
    expect(archiveNameOf(opened)).toBe('job.zip');
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('refuses a .zip with no scan on the drop zone, without the scan loader', async () => {
    const { deps, calls } = makeDeps();
    const zip = new File([buildZip([{ name: 'notes.txt', bytes: new TextEncoder().encode('hi') }]) as BlobPart], 'job.zip');
    await openScan(zip, deps);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.setError).toHaveBeenCalled();
    expect(String(calls.setError.mock.calls.at(-1)?.[0])).toContain('This ZIP holds no LAS, LAZ or COPC file. It holds: notes.txt.');
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('still opens a review package in its panel, before any ZIP read', async () => {
    const { deps, calls } = makeDeps();
    const openReviewPackage = vi.fn(async () => {});
    deps.openReviewPackage = openReviewPackage;
    const pkg = new File([buildZip([{ name: 'review.json', bytes: new TextEncoder().encode('{}') }, { name: 'scan.las', bytes: lasBytes() }]) as BlobPart], 'pier.olvreview');
    await openScan(pkg, deps);
    expect(openReviewPackage).toHaveBeenCalledWith(pkg);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
  });
});

describe('openScan: a scan inside a tar archive', () => {
  const lasBytes = (): Uint8Array => {
    const b = new Uint8Array(400);
    b.set([0x4c, 0x41, 0x53, 0x46]);
    return b;
  };
  async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  it('opens the one LAS a .tar holds through the scan loader, under the inner name', async () => {
    const { deps, calls } = makeDeps();
    const las = lasBytes();
    const tar = new File([tarOf([{ name: 'job/._scan.las', data: new Uint8Array(4) }, { name: 'job/scan.las', data: las }]) as BlobPart], 'job.tar');
    await openScan(tar, deps);
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
    const opened = (calls.loadLocalSource.mock.calls[0] as unknown as [File])[0];
    expect(opened.name).toBe('scan.las');
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(las);
    expect(archiveNameOf(opened)).toBe('job.tar');
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('opens the one LAS a .tar.gz holds, with the .tar.gz recorded as its source', async () => {
    const { deps, calls } = makeDeps();
    const las = lasBytes();
    const gz = new File([await gzip(tarOf([{ name: 'scan.las', data: las }])) as BlobPart], 'job.tar.gz');
    await openScan(gz, deps);
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
    const opened = (calls.loadLocalSource.mock.calls[0] as unknown as [File])[0];
    expect(opened.name).toBe('scan.las');
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(las);
    expect(archiveNameOf(opened)).toBe('job.tar.gz');
  });

  it('opens a tar held as the scan member of a .tar or .tar.gz as that member, not the tar inside it', async () => {
    const innerTar = tarOf([{ name: 'inner.las', data: lasBytes() }]);
    const outer = tarOf([{ name: 'scan.las', data: innerTar }]);
    const opens: File[] = [];
    for (const file of [
      new File([outer as BlobPart], 'job.tar'),
      new File([await gzip(outer) as BlobPart], 'job.tar.gz'),
    ]) {
      const { deps, calls } = makeDeps();
      await openScan(file, deps);
      expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
      opens.push((calls.loadLocalSource.mock.calls[0] as unknown as [File])[0]);
    }
    for (const [i, opened] of opens.entries()) {
      expect(opened.name).toBe('scan.las');
      expect(opened.size).toBe(innerTar.length);
      expect(new Uint8Array(await opened.arrayBuffer())).toEqual(innerTar);
      expect(archiveNameOf(opened)).toBe(i === 0 ? 'job.tar' : 'job.tar.gz');
    }
  });

  it('decompresses a .las.gz once', async () => {
    const { deps, calls } = makeDeps();
    const las = lasBytes();
    const bytes = await gzip(las);
    let streams = 0;
    class CountingFile extends File {
      override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
        streams++;
        return super.stream();
      }
    }
    await openScan(new CountingFile([bytes as BlobPart], 'site.las.gz'), deps);
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
    const opened = (calls.loadLocalSource.mock.calls[0] as unknown as [File])[0];
    expect(opened.name).toBe('site.las');
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(las);
    expect(streams).toBe(1);
  });

  it('keeps only the scan from a .tar.gz: no Blob or File holding the decompressed tar is made', async () => {
    const { deps, calls } = makeDeps();
    const las = lasBytes();
    // A second member larger than the scan; it must be read past, never held.
    const imagery = new Uint8Array(256 * 1024);
    for (let i = 0; i < imagery.length; i++) imagery[i] = (i * 2654435761) >>> 24;
    const tar = tarOf([{ name: 'ortho.tif', data: imagery }, { name: 'scan.las', data: las }, { name: 'notes.txt', data: new Uint8Array(1000) }]);
    const gz = new File([await gzip(tar) as BlobPart], 'job.tar.gz');
    // Every Blob and File the open path builds is recorded by size. A File built
    // from a slice of a held tar keeps the whole tar alive, so the decompressed
    // tar must never be built as one.
    const built: number[] = [];
    const NativeBlob = globalThis.Blob;
    const NativeFile = globalThis.File;
    vi.stubGlobal('Blob', class extends NativeBlob {
      constructor(parts?: BlobPart[], opts?: BlobPropertyBag) {
        super(parts, opts);
        built.push(this.size);
      }
    });
    vi.stubGlobal('File', class extends NativeFile {
      constructor(parts: BlobPart[], name: string, opts?: FilePropertyBag) {
        super(parts, name, opts);
        built.push(this.size);
      }
    });
    try {
      await openScan(gz, deps);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.loadLocalSource).toHaveBeenCalledTimes(1);
    const opened = (calls.loadLocalSource.mock.calls[0] as unknown as [File])[0];
    expect(opened.size).toBe(las.length);
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(las);
    expect(built).toContain(las.length);
    expect(Math.max(...built)).toBeLessThan(imagery.length);
  });

  it('stops the tar header walk on Cancel and ends the open quietly', async () => {
    const { deps, calls } = makeDeps();
    let cancel: (() => void) | null = null;
    calls.setCancelHandler.mockImplementation((h: (() => void) | null) => { if (h) cancel = h; });
    const entries = [...Array.from({ length: 20 }, (_, i) => ({ name: `d${i}/`, type: '5' })), { name: 'scan.las', data: lasBytes() }];
    const bytes = tarOf(entries);
    let headerReads = 0;
    let readsAfterCancel = 0;
    let cancelled = false;
    /** The dropped tar; the user presses Cancel as the walk reads its second header. */
    class CancelOnWalk extends File {
      override slice(start?: number, end?: number, type?: string): Blob {
        if (start !== undefined && end !== undefined && end - start === 512) {
          if (cancelled) readsAfterCancel++;
          if (++headerReads === 2) {
            cancelled = true;
            cancel?.();
          }
        }
        return super.slice(start, end, type);
      }
    }
    await openScan(new CancelOnWalk([bytes as BlobPart], 'job.tar'), deps);
    expect(cancelled).toBe(true);
    expect(readsAfterCancel).toBe(0);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(calls.setError).not.toHaveBeenCalled();
    expect(calls.setProgress).toHaveBeenLastCalledWith(null);
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('refuses a tar with two scans on the drop zone, without the scan loader', async () => {
    const { deps, calls } = makeDeps();
    const tar = new File([tarOf([{ name: 'a.las', data: lasBytes() }, { name: 'b.las', data: lasBytes() }]) as BlobPart], 'job.tar');
    await openScan(tar, deps);
    expect(calls.loadLocalSource).not.toHaveBeenCalled();
    expect(String(calls.setError.mock.calls.at(-1)?.[0])).toContain('This tar archive holds 2 scans (a.las, b.las).');
    expect(calls.setLoading).toHaveBeenLastCalledWith(false);
  });
});
