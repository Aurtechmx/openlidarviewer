/**
 * openScanAttachSequence.test.ts — the static attach, driven rather than read.
 *
 * Everything from "Preparing display" to the progress teardown used to run
 * in one task. The last natural await is `await viewer.ready`, well above those
 * writes, so both status lines were written and cleared without the browser
 * painting either and the user watched the last decode line freeze through the
 * whole GPU attach. Two `setTimeout` yields now split that task in three.
 *
 * A yield is a real task boundary, which is what makes the rest of this file
 * necessary. A Cancel click queued during the decode's tail is dispatched
 * inside the first gap, so the attach re-reads the abort signal there, and it
 * does so BEFORE hiding the empty state: hiding it on the way out of a
 * cancelled load strands the user on a blank stage, because nothing outside
 * `resetToEmptyState` puts it back. Past `addCloud` the opposite rule holds.
 * The cloud is in the scene and nothing below rolls that back, so the Cancel
 * control is retired there and no abort check follows it — honouring one would
 * abandon a half-revealed scan with no layer row to remove it by and no Close
 * in the dock.
 *
 * The suite drives the real `openScan` over fakes, so a yield that goes away, a
 * check that moves back across `hideEmptyState`, or a cancel that survives the
 * commit boundary shows up as behaviour rather than as a missing line of
 * source. The defect each test catches is named on the test.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';

import { openScan, type OpenScanDeps } from '../src/app/openScan';
import type { ReplaceRequest } from '../src/app/discardGuard';
import type { DiscardableWork } from '../src/app/closeScanGuard';
import { clearPendingSessionRestore, holdSessionWork, keepSessionForItsScan, markPendingSessionRestore, pendingSessionWaits, replaceWaitingSessions } from '../src/app/pendingSessionRestore';
import * as THREE from 'three/webgpu';
import { Viewer } from '../src/render/Viewer';
import type { Inspector } from '../src/ui/Inspector';
import type { ClipBox } from '../src/render/clip/clipBox';
import type { ViewStateBundle } from '../src/io/viewState';
import type { PointCloud } from '../src/model/PointCloud';
import type { AnalysisRow } from '../src/analysis/ModuleApi';
import type { LoadCallbacks, LoadResult } from '../src/io/loadFile';

beforeAll(() => {
  // The attach marks the body and fills the Scan Report from an idle callback.
  // Node has neither, so both are stubbed at the seam the shell reads them
  // through. Firing the idle callback immediately is a legal scheduling for it
  // and keeps the report assertion deterministic.
  (globalThis as unknown as { document: unknown }).document = {
    body: { classList: { add: () => {}, remove: () => {} } },
  };
  (globalThis as unknown as { window: unknown }).window = {
    requestIdleCallback: (cb: () => void) => { cb(); return 1; },
  };
});

/** The one report row the fake analysis modules produce. */
const REPORT_ROW: AnalysisRow = { label: 'Points', value: '1,000', status: 'info' };

/** A scan with no colour, class or intensity channel: the elevation fallback. */
function fakeCloud(): PointCloud {
  return {
    name: 'field.las',
    pointCount: 1_000,
    declaredPointCount: 4_000,
    sourceFormat: 'las',
    metadata: { crs: { name: 'UTM 14N', epsg: 32614 } },
    bounds: () => ({ min: [0, 0, 0], max: [10, 10, 2] }),
  } as unknown as PointCloud;
}

/** A minimal File stand-in: `openScan` reads `.name` and the head slice. */
function fakeFile(name = 'field.las'): File {
  return {
    name,
    slice: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }),
  } as unknown as File;
}

interface HarnessOptions {
  /** Runs with the loader's callbacks the moment the static load resolves. */
  readonly onLoaded?: (callbacks: LoadCallbacks) => void;
  /** The phone flag the window-size check answers. */
  readonly isPhone?: boolean;
  /** The device flag; omitted means the seam is absent. */
  readonly isTouchFirst?: boolean;
  /** Make the loader reject after `onLoaded` ran, as a decode failure would. */
  readonly failLoad?: boolean;
  /** Runs on every line handed to the drop zone (null is the teardown). */
  readonly onProgressLine?: (line: string | null) => void;
  /** Make the lazily imported display-profile chunk arrive a task later. */
  readonly slowDisplayProfile?: boolean;
  /** Make that chunk fail to import. */
  readonly failDisplayProfile?: boolean;
}

/** Let queued macrotasks (the attach's own yields included) drain. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * `openScan` wired to spies over a static load that SUCCEEDS, so the whole
 * attach runs. `trace` is the single ordered sequence the tests read: the
 * status lines, the cancel arming, the cloud landing in the scene, the reveal.
 */
function harness(opts: HarnessOptions = {}) {
  const trace: string[] = [];
  const cloud = fakeCloud();
  const result: LoadResult = { cloud, originalPointCount: 4_000, downsampled: true };
  let activeId: string | null = null;
  /** The last abort the drop zone's Cancel button was wired to. */
  let armed: (() => void) | null = null;

  const calls = {
    setLoading: vi.fn(),
    setError: vi.fn(),
    setPreload: vi.fn(),
    setProgress: vi.fn((line: string | null) => {
      trace.push(line === null ? 'progress:cleared' : `progress:${line}`);
      opts.onProgressLine?.(line);
    }),
    setCancelHandler: vi.fn((fn: (() => void) | null) => {
      if (fn) armed = fn;
      trace.push(fn === null ? 'cancel:retired' : 'cancel:armed');
    }),
    hideEmptyState: vi.fn(() => { trace.push('hideEmptyState'); }),
    showEmptyState: vi.fn(() => { trace.push('showEmptyState'); }),
    beginPreview: vi.fn(() => { trace.push('beginPreview'); }),
    appendPreview: vi.fn((_chunk?: unknown) => { trace.push('appendPreview'); }),
    disposePreview: vi.fn(() => { trace.push('disposePreview'); }),
    frameAll: vi.fn(() => { trace.push('frameAll'); }),
    closeStreaming: vi.fn(),
    addCloud: vi.fn(() => { trace.push('addCloud'); return 'cloud-1'; }),
    setActive: vi.fn((id: string) => { activeId = id; }),
    ensureStoresWired: vi.fn(),
    bookmarksClear: vi.fn(),
    annotateClear: vi.fn(),
    dockSetEmpty: vi.fn(() => { trace.push('reveal'); }),
    setReport: vi.fn(),
    runModules: vi.fn(() => [REPORT_ROW]),
    applyDisplayProfile: vi.fn(),
    revealAnalysePanel: vi.fn(),
    warn: vi.fn(),
  };

  const viewer = {
    ready: Promise.resolve(),
    hasStreamingCloud: false,
    addCloud: calls.addCloud,
    clouds: () => ['cloud-1'],
    measure: { setLayerResolver: () => {}, claimUnowned: () => {}, getMeasurements: () => [], removeMeasurement: () => null },
    annotate: { reset: calls.annotateClear, resetHistory: () => {}, getAnnotations: () => [], remove: () => {}, claimUnowned: () => {}, setLayerResolver: () => {}, setLayerPresence: () => {} },
    setCoverageGrid: () => {},
    setMode: () => {},
    frameAll: calls.frameAll,
    setColorMode: () => {},
    activeBackend: () => 'webgl',
    elevationExtent: () => ({ min: 0, max: 2 }),
    intensityExtent: () => null,
    availableImageExportModes: () => [],
    pointSize: 2,
    edlEnabled: true,
    edlStrength: 1,
    pointSizeMode: 'fixed',
    antialiasing: true,
    twoFingerTwistEnabled: false,
    splatMode: 'off',
  } as unknown as Viewer;

  const inspector = {
    setCoverageAvailable: vi.fn(),
    setEmpty: vi.fn(),
    addCloud: vi.fn(),
    setColorModes: vi.fn(),
    setDetail: vi.fn(),
    setElevationExtent: vi.fn(),
    setIntensityExtent: vi.fn(),
    setReport: calls.setReport,
    setViews: vi.fn(),
    syncRendering: vi.fn(),
  } as unknown as Inspector;

  const loadApplyDisplayProfile = async () => {
    if (opts.slowDisplayProfile || opts.failDisplayProfile) await settle();
    if (opts.failDisplayProfile) throw new Error('display-profile chunk unavailable');
    return { applyDisplayProfile: calls.applyDisplayProfile };
  };

  const deps: OpenScanDeps = {
    viewerReady: Promise.resolve(),
    getViewer: () => viewer,
    importSession: vi.fn(async () => {}),
    isLoading: () => false,
    setLoading: calls.setLoading,
    showToast: vi.fn(),
    dropZone: {
      setOpening: vi.fn(),
      setCancelHandler: calls.setCancelHandler,
      setProgress: calls.setProgress,
      setPreload: calls.setPreload,
      setError: calls.setError,
    },
    openLocalCopc: vi.fn(async () => {}),
    loadLocalSource: vi.fn(async (_file: File, callbacks: LoadCallbacks) => {
      opts.onLoaded?.(callbacks);
      if (opts.failLoad) throw new Error('decode failed');
      return result;
    }),
    renderBudget: 1_000_000,
    isPhone: () => opts.isPhone ?? false,
    startPreviewCloud: (_viewer, first) => {
      calls.beginPreview();
      calls.appendPreview(first);
      return { append: calls.appendPreview, dispose: calls.disposePreview };
    },
    ...(opts.isTouchFirst === undefined ? {} : { isTouchFirst: () => opts.isTouchFirst as boolean }),
    deviceMemoryGB: () => 8,
    stage: { hideEmptyState: calls.hideEmptyState, showEmptyState: calls.showEmptyState },
    closeStreaming: calls.closeStreaming,
    scans: {
      setActive: calls.setActive,
      get activeId(): string | null { return activeId; },
    } as unknown as OpenScanDeps['scans'],
    layerIdentity: { bindOnLoad: vi.fn(() => null), ensureStoresWired: calls.ensureStoresWired, stableIdFor: vi.fn(() => null) },
    inspector,
    exportPanel: {
      setImageExportEnabled: vi.fn(),
      setImageExportAvailability: vi.fn(),
    } as unknown as OpenScanDeps['exportPanel'],
    inspectorCards: {
      refreshProvenance: vi.fn(),
      refreshDatasetIntelligenceFromStaticCloud: vi.fn(),
    } as unknown as OpenScanDeps['inspectorCards'],
    crsCoordinator: { refreshCrsForStaticCloud: vi.fn() } as unknown as OpenScanDeps['crsCoordinator'],
    dock: {
      setBackend: vi.fn(),
      setEmpty: calls.dockSetEmpty,
      setMeasureEnabled: vi.fn(),
      setInspectEnabled: vi.fn(),
      setProbeEnabled: vi.fn(),
      setAnnotateEnabled: vi.fn(),
      setCloseEnabled: vi.fn(),
    } as unknown as OpenScanDeps['dock'],
    navBar: {
      element: { classList: { remove: () => {} } },
      setMode: vi.fn(),
      flashHelp: vi.fn(),
      flashTouchHint: vi.fn(),
      flashFirstUseHint: vi.fn(),
    } as unknown as OpenScanDeps['navBar'],
    bookmarks: { clear: calls.bookmarksClear, names: () => [] },
    layerService: { refreshCrsFlags: vi.fn() },
    setLayerVisible: vi.fn(),
    rememberSourceFile: vi.fn(),
    rememberReduced: vi.fn(),
    refreshAnnotationPanel: vi.fn(),
    setCurrentColorMode: vi.fn(),
    loadApplyDisplayProfile,
    runModules: calls.runModules as unknown as OpenScanDeps['runModules'],
    currentClassScope: vi.fn(() => ({}) as ReturnType<OpenScanDeps['currentClassScope']>),
    prewarmExportStudio: vi.fn(),
    getPendingShareState: () => null,
    clearPendingShareState: vi.fn(),
    applyShareState: vi.fn(),
    bareMode: false,
    showProjectCard: vi.fn(),
    revealAnalysePanel: calls.revealAnalysePanel,
    showInstantAnswer: vi.fn(),
    refreshClassLegend: vi.fn(),
    debug: false,
    benchmark: false,
    getDebugOverlay: () => null,
    getStreamingDeps: () => ({}) as unknown as ReturnType<OpenScanDeps["getStreamingDeps"]>,
  };

  return {
    deps,
    calls,
    trace,
    cloud,
    /** Fire the Cancel the drop zone was last given, retired or not. */
    fireCancel: (): void => { armed?.(); },
    /** Where `needle` sits in the trace, or -1. */
    at: (needle: string): number => trace.indexOf(needle),
  };
}

const UPLOADING = 'progress:Preparing display…';
const RENDERING = 'progress:Rendering…';

describe('the attach yields between its status lines', () => {
  it('lets a task queued before the attach run before the empty state is hidden', async () => {
    // The defect: with no yield, everything from "Preparing display" to the
    // teardown is one task, so nothing the browser has queued gets in until the
    // attach is over, a paint of those status lines included. A task queued as
    // the decode finishes landing after `progress:cleared` is that defect.
    const h = harness({
      onLoaded: () => { setTimeout(() => { h.trace.push('queued-task'); }, 0); },
    });

    await openScan(fakeFile(), h.deps);

    expect(h.at(UPLOADING)).toBeGreaterThan(-1);
    expect(h.at('queued-task')).toBeGreaterThan(h.at(UPLOADING));
    expect(h.at('queued-task')).toBeLessThan(h.at('hideEmptyState'));
  });

  it('yields again after "Rendering", before framing and the first colour pass', async () => {
    // Same defect on the second line: "Rendering" is written and then framing
    // and the first colour pass run synchronously, so a task queued the instant
    // the line appears must still get in ahead of the teardown.
    const h = harness({
      onProgressLine: (line) => {
        if (line === 'Rendering…') setTimeout(() => { h.trace.push('queued-after-rendering'); }, 0);
      },
    });

    await openScan(fakeFile(), h.deps);

    expect(h.at(RENDERING)).toBeGreaterThan(-1);
    expect(h.at('queued-after-rendering')).toBeGreaterThan(h.at(RENDERING));
    expect(h.at('queued-after-rendering')).toBeLessThan(h.at('progress:cleared'));
  });

  it('resets the saved work of a fresh project before that second pause', async () => {
    // A key pressed while the scan appears is handled in the pause after
    // "Rendering". The reset is done by then, or it clears the view that key saved.
    let clearsWhenTheKeyRan = -1;
    const h = harness({
      onProgressLine: (line) => {
        if (line === 'Rendering…') setTimeout(() => { clearsWhenTheKeyRan = h.calls.bookmarksClear.mock.calls.length; }, 0);
      },
    });

    await openScan(fakeFile(), h.deps);

    expect(clearsWhenTheKeyRan).toBe(1);
    expect(h.calls.bookmarksClear).toHaveBeenCalledTimes(1);
  });

  it('keeps a waiting session marked through that second pause', async () => {
    // A session save is refused while an imported session waits for its scan.
    // The pause is part of that wait: the session is applied after it.
    let waitedInThePause: boolean | null = null;
    const h = harness({
      onProgressLine: (line) => {
        if (line === 'Rendering…') setTimeout(() => { waitedInThePause = pendingSessionWaits(); }, 0);
      },
    });
    markPendingSessionRestore(fakeFile('s.olvsession'));
    try {
      await openScan(fakeFile(), h.deps);
      expect(waitedInThePause).toBe(true);
      expect(pendingSessionWaits()).toBe(false);
      expect(h.calls.bookmarksClear).not.toHaveBeenCalled();
    } finally {
      clearPendingSessionRestore();
    }
  });

  it('forwards the loader stages to the drop zone as they arrive', async () => {
    // The decode's own lines are the only feedback for the seconds before the
    // attach, so a loader stage that never reaches the drop zone reads to the
    // user as a stalled load.
    const h = harness({
      onLoaded: (callbacks) => {
        callbacks.onProgress?.({ stage: 'decoding', detail: '2.1M of 4.0M points', fraction: 0.5 });
        callbacks.onPreload?.(['LAS 1.4', '4.0M points']);
      },
    });

    await openScan(fakeFile(), h.deps);

    expect(h.calls.setProgress).toHaveBeenCalledWith('Decoding points: 2.1M of 4.0M points', 0.5);
    expect(h.calls.setPreload).toHaveBeenCalledWith(['LAS 1.4', '4.0M points']);
  });
});

describe('a Cancel dispatched inside the attach gap', () => {
  it('leaves the empty state on screen and never attaches the cloud', async () => {
    // The defect: `hideEmptyState` ran before the abort was re-read, so a
    // cancel landing in the gap hid the placeholder for a scan that never
    // arrived. Nothing outside `resetToEmptyState` puts it back, so the user
    // was left on a blank stage with no scan and no way to ask for one.
    const h = harness({
      // Queue the cancel as a task before the attach registers its own yield —
      // exactly where a click made during the decode's tail lands.
      onLoaded: () => { setTimeout(() => { h.fireCancel(); }, 0); },
    });

    await openScan(fakeFile(), h.deps);

    expect(h.calls.hideEmptyState).not.toHaveBeenCalled();
    expect(h.calls.addCloud).not.toHaveBeenCalled();
    expect(h.at('reveal')).toBe(-1);
    // A cancelled load is a quiet no-op: the line goes, no error is raised, and
    // the load flag is released for the next open.
    expect(h.calls.setError).not.toHaveBeenCalled();
    expect(h.trace.at(-1)).toBe('progress:cleared');
    expect(h.calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('ends quietly when the scan is closed in the pause after "Rendering"', async () => {
    // Close scan is live while a second scan opens. A click on it in this pause
    // takes the new cloud down with the rest, so there is nothing to reveal.
    const h = harness({
      onProgressLine: (line) => {
        if (line === 'Rendering…') setTimeout(() => { (h.deps.getViewer() as unknown as { clouds: () => string[] }).clouds = () => []; }, 0);
      },
    });

    await openScan(fakeFile(), h.deps);

    expect(h.at('addCloud')).toBeGreaterThan(-1);
    expect(h.at('reveal')).toBe(-1);
    expect(h.calls.frameAll).not.toHaveBeenCalled();
    expect(h.calls.revealAnalysePanel).not.toHaveBeenCalled();
    expect(h.calls.setError).not.toHaveBeenCalled();
    expect(h.trace.at(-1)).toBe('progress:cleared');
    expect(h.calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('retires the Cancel control once the cloud is in the scene', async () => {
    // The defect: the control stayed armed through the second yield, offering
    // an abort that would abandon a half-revealed scan.
    const h = harness();

    await openScan(fakeFile(), h.deps);

    expect(h.at('addCloud')).toBeGreaterThan(-1);
    expect(h.at('cancel:retired')).toBeGreaterThan(h.at('addCloud'));
    expect(h.at('cancel:retired')).toBeLessThan(h.at(RENDERING));
  });

  it('finishes the reveal even when the signal aborts past the commit boundary', async () => {
    // No abort check follows the commit boundary, on purpose. This fires the
    // retired handler anyway and pins that the scan still reaches the user:
    // dock revealed, Analyse panel offered, progress cleared, no error.
    const h = harness({
      onProgressLine: (line) => { if (line === 'Rendering…') h.fireCancel(); },
    });

    await openScan(fakeFile(), h.deps);

    expect(h.at('reveal')).toBeGreaterThan(h.at('addCloud'));
    expect(h.calls.revealAnalysePanel).toHaveBeenCalledWith('field.las');
    expect(h.calls.setError).not.toHaveBeenCalled();
    expect(h.trace.at(-1)).toBe('progress:cleared');
  });
});

describe('the top-centre lane after a load', () => {
  it('raises the project card only once the load toast has settled away', async () => {
    const h = harness();
    let settle!: (done: boolean) => void;
    const finish = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve; }));
    h.deps.dropZone = { ...h.deps.dropZone, finish };

    await openScan(fakeFile(), h.deps);

    expect(finish).toHaveBeenCalledTimes(1);
    expect(h.deps.showProjectCard).not.toHaveBeenCalled();
    settle(true);
    await Promise.resolve();
    expect(h.deps.showProjectCard).toHaveBeenCalledTimes(1);
  });

  it('hides the card left by the previous scan before this scan attaches', async () => {
    const h = harness();
    const order: string[] = [];
    h.deps.hideProjectCard = vi.fn(() => { order.push('hide'); });
    h.deps.dropZone = { ...h.deps.dropZone, finish: vi.fn(async () => false) };
    h.deps.showProjectCard = vi.fn(() => { order.push('show'); });

    await openScan(fakeFile(), h.deps);
    await Promise.resolve();

    expect(h.deps.hideProjectCard).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['hide']);
  });

  it('drops the card when a newer load took the toast over during the settle', async () => {
    const h = harness();
    h.deps.dropZone = { ...h.deps.dropZone, finish: vi.fn(async () => false) };

    await openScan(fakeFile(), h.deps);
    await Promise.resolve();

    expect(h.deps.showProjectCard).not.toHaveBeenCalled();
  });

  it('leaves the lane to a picking tool armed during the settle', async () => {
    const h = harness();
    let settle!: (done: boolean) => void;
    h.deps.dropZone = {
      ...h.deps.dropZone,
      finish: vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve; })),
    };

    await openScan(fakeFile(), h.deps);
    (h.deps.getViewer() as unknown as { measureMode: boolean }).measureMode = true;
    settle(true);
    await Promise.resolve();

    expect(h.deps.showProjectCard).not.toHaveBeenCalled();
  });
});

describe('what the completed attach leaves behind', () => {
  it('attaches the cloud, makes it active, and clears saved work on a fresh project', async () => {
    const h = harness();

    await openScan(fakeFile(), h.deps);

    expect(h.calls.hideEmptyState).toHaveBeenCalledTimes(1);
    expect(h.calls.setActive).toHaveBeenCalledWith('cloud-1');
    expect(h.calls.ensureStoresWired).toHaveBeenCalledTimes(1);
    // One cloud in the scene means there is nothing to preserve, so the
    // saved-work reset is the honest call. The additive side of that rule is
    // pinned in tests/additiveOpenKeepsWork.test.ts.
    expect(h.calls.bookmarksClear).toHaveBeenCalledTimes(1);
    expect(h.calls.annotateClear).toHaveBeenCalledTimes(1);
    // Nothing was streaming, so nothing gets torn down.
    expect(h.calls.closeStreaming).not.toHaveBeenCalled();
    expect(h.calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('reads the active scan and the layer count at call time, not at wiring time', async () => {
    // `ensureStoresWired` is handed accessors, not snapshots. A snapshot taken
    // during the attach would record "one layer, this id" forever, and every
    // measurement placed after the second scan opened would be stamped with the
    // first scan's ownership.
    const h = harness();

    await openScan(fakeFile(), h.deps);

    const [, getActiveId, getLayerCount] = h.calls.ensureStoresWired.mock.calls[0] as [
      unknown,
      () => string | null,
      () => number,
    ];
    expect(getActiveId()).toBe('cloud-1');
    expect(getLayerCount()).toBe(1);
    h.calls.setActive('cloud-2');
    expect(getActiveId()).toBe('cloud-2');
  });

  it('offers held session work to the scan that has just opened', async () => {
    const h = harness();
    const restoreHeldWork = vi.fn(async () => 0);
    holdSessionWork({ upAxis: 'z', projectOrigin: [0, 0, 0], layers: [], measurements: [{ id: 'm' } as never], annotations: [] });
    try {
      await openScan(fakeFile(), { ...h.deps, restoreHeldWork });
      expect(restoreHeldWork).toHaveBeenCalledWith('cloud-1');
    } finally {
      clearPendingSessionRestore();
    }
  });

  it('does not offer held work when nothing is held, or when a waiting session is applied instead', async () => {
    const h = harness();
    const restoreHeldWork = vi.fn(async () => 0);
    await openScan(fakeFile(), { ...h.deps, restoreHeldWork });
    expect(restoreHeldWork).not.toHaveBeenCalled();
    holdSessionWork({ upAxis: 'z', projectOrigin: [0, 0, 0], layers: [], measurements: [{ id: 'm' } as never], annotations: [] });
    markPendingSessionRestore(fakeFile('s.olvsession'));
    try {
      await openScan(fakeFile(), { ...h.deps, restoreHeldWork });
      expect(restoreHeldWork).not.toHaveBeenCalled();
    } finally {
      clearPendingSessionRestore();
    }
  });

  it('retires the clip box and filters when the waiting session is refused on this scan', async () => {
    // A refused match clears the measurements, annotations and views the
    // session restored. A box or filter it put in the scene goes with them.
    const h = harness();
    const retireSceneState = vi.fn();
    const viewer = h.deps.getViewer() as unknown as { measure: { reset?: () => void } };
    viewer.measure.reset = vi.fn();
    markPendingSessionRestore(fakeFile('s.olvsession'));
    try {
      await openScan(fakeFile(), { ...h.deps, retireSceneState, importSession: vi.fn(async () => false) });
      await settle();
      expect(viewer.measure.reset).toHaveBeenCalledTimes(1);
      expect(h.calls.annotateClear).toHaveBeenCalledTimes(1);
      expect(retireSceneState).toHaveBeenCalledTimes(1);
    } finally {
      clearPendingSessionRestore();
    }
  });

  it.each([[false, ['reveal', 'retire', 'show clip']], [true, ['reveal']]] as const)('leaves the clip panel and the filter ranges of the open scan on screen (session applied: %s)', async (applied, order) => {
    const h = harness();
    const steps: string[] = [];
    const extents: unknown[] = [];
    const viewer = h.deps.getViewer() as unknown as { measure: { reset?: () => void } };
    viewer.measure.reset = vi.fn();
    vi.mocked(h.deps.inspector.setElevationExtent).mockImplementation((e) => { extents.push(e); });
    markPendingSessionRestore(fakeFile('s.olvsession'));
    try {
      await openScan(fakeFile(), {
        ...h.deps, importSession: vi.fn(async () => applied),
        revealAnalysePanel: () => { steps.push('reveal'); },
        retireSceneState: () => { steps.push('retire'); h.deps.inspector.setElevationExtent(null); },
        showClipPanel: () => { steps.push('show clip'); },
      });
      await settle();
      expect(steps).toEqual(order);
      expect(extents.at(-1)).toEqual({ min: 0, max: 2 });
    } finally {
      clearPendingSessionRestore();
    }
  });

  it('keeps the clip box and the filters the user set while the waiting session was checked', async () => {
    const box = (max: number, enabled = true): ClipBox => ({ box: { min: [0, 0, 0], max: [max, 1, 1] }, mode: 'keep-inside', enabled });
    /** What is put back after the refusal: `session` was on screen when the scan opened, `user` when the check ended. */
    const refused = async (session: ViewStateBundle, user: ViewStateBundle): Promise<ViewStateBundle[]> => {
      const h = harness();
      const steps: ViewStateBundle[] = [];
      let shown = session;
      (h.deps.getViewer() as unknown as { measure: { reset?: () => void } }).measure.reset = vi.fn();
      markPendingSessionRestore(fakeFile('s.olvsession'));
      try {
        await openScan(fakeFile(), {
          ...h.deps, importSession: vi.fn(async () => { shown = user; return false; }),
          captureViewState: () => shown, retireSceneState: () => { shown = {}; }, applyViewState: (s) => { steps.push(s); },
        });
        await settle();
        return steps;
      } finally {
        clearPendingSessionRestore();
      }
    };
    expect(await refused({ clip: box(1) }, { clip: box(2), pointFilters: { elevation: [1, 2] } })).toEqual([{ clip: box(2), pointFilters: { elevation: [1, 2] } }]);
    expect(await refused({ clip: box(1) }, { clip: box(1), pointFilters: { intensity: [5, 9] } })).toEqual([{ pointFilters: { intensity: [5, 9] } }]);
    // The box of the session goes with it, turned off or not.
    expect(await refused({ clip: box(1), colorMode: 'rgb' }, { clip: box(1, false), colorMode: 'elevation' })).toEqual([]);
  });

  it('removes only the refused session\'s work, keeping what the user placed while it was checked', async () => {
    const h = harness();
    const retireSceneState = vi.fn();
    type Item = { id: string };
    const measurements: Item[] = [{ id: 'm-session' }];
    const annotations: Item[] = [{ id: 'a-session' }];
    const drop = (list: Item[]) => vi.fn((id: string) => { const k = list.findIndex((i) => i.id === id); if (k >= 0) list.splice(k, 1); return null; });
    const viewer = h.deps.getViewer() as unknown as Record<string, unknown>;
    const reset = vi.fn(() => { measurements.length = 0; });
    viewer.measure = { setLayerResolver: () => {}, claimUnowned: () => {}, reset, getMeasurements: () => measurements, removeMeasurement: drop(measurements) };
    viewer.annotate = { reset: h.calls.annotateClear, resetHistory: vi.fn(), getAnnotations: () => annotations, remove: drop(annotations), claimUnowned: () => {}, setLayerResolver: () => {}, setLayerPresence: () => {} };
    markPendingSessionRestore(fakeFile('s.olvsession'));
    const importSession = vi.fn(async () => {
      measurements.push({ id: 'm-user' });
      annotations.push({ id: 'a-user' });
      return false;
    });
    try {
      await openScan(fakeFile(), { ...h.deps, retireSceneState, importSession });
      await settle();
      expect(measurements.map((m) => m.id)).toEqual(['m-user']);
      expect(annotations.map((a) => a.id)).toEqual(['a-user']);
      expect(reset).not.toHaveBeenCalled();
      expect(retireSceneState).toHaveBeenCalledTimes(1);
    } finally {
      clearPendingSessionRestore();
    }
  });

  it('leaves the scene alone when a session imported meanwhile overtook the waiting session', async () => {
    // The newer import placed its work while the reapply ran, so the work on
    // screen is that import's, not the refused session's.
    const h = harness();
    const retireSceneState = vi.fn();
    const viewer = h.deps.getViewer() as unknown as { measure: { reset?: () => void } };
    viewer.measure.reset = vi.fn();
    markPendingSessionRestore(fakeFile('s.olvsession'));
    const importSession = vi.fn(async (_file: File, opts?: { since?: number }) => {
      expect(opts?.since).toEqual(expect.any(Number));
      replaceWaitingSessions();
      return false;
    });
    try {
      await openScan(fakeFile(), { ...h.deps, retireSceneState, importSession });
      await settle();
      expect(importSession).toHaveBeenCalledWith(expect.anything(), { reapply: true, since: expect.any(Number) });
      expect(viewer.measure.reset).not.toHaveBeenCalled();
      expect(h.calls.annotateClear).not.toHaveBeenCalled();
      expect(retireSceneState).not.toHaveBeenCalled();
    } finally {
      clearPendingSessionRestore();
    }
  });

  it('keeps the session clip box when the waiting session applies', async () => {
    const h = harness();
    const retireSceneState = vi.fn();
    markPendingSessionRestore(fakeFile('s.olvsession'));
    try {
      await openScan(fakeFile(), { ...h.deps, retireSceneState, importSession: vi.fn(async () => true) });
      await settle();
      expect(retireSceneState).not.toHaveBeenCalled();
    } finally {
      clearPendingSessionRestore();
    }
  });

  describe('a session waiting for its own scan', () => {
    const waiting = fakeFile('site.olvsession');

    it('is offered to a scan opened alone, through a plain import, and the fresh reset still runs', async () => {
      const h = harness();
      const importSession = vi.fn(async () => true);
      keepSessionForItsScan(waiting);
      try {
        await openScan(fakeFile(), { ...h.deps, importSession });
        await settle();
        expect(importSession).toHaveBeenCalledTimes(1);
        expect(importSession).toHaveBeenCalledWith(waiting, { awaiting: expect.any(Number) });
        // Nothing of it is in the scene, so the fresh project is reset as usual.
        expect(h.calls.bookmarksClear).toHaveBeenCalledTimes(1);
      } finally {
        replaceWaitingSessions();
      }
    });

    it('is offered to a scan opened beside another, and the open work is left alone', async () => {
      const h = harness();
      const viewer = h.deps.getViewer() as unknown as { clouds: () => unknown[]; measure: { reset?: () => void } };
      viewer.clouds = () => ['beside', 'cloud-1'];
      viewer.measure.reset = vi.fn();
      const importSession = vi.fn(async () => false);
      keepSessionForItsScan(waiting);
      try {
        await openScan(fakeFile(), { ...h.deps, importSession });
        await settle();
        expect(importSession).toHaveBeenCalledWith(waiting, { awaiting: expect.any(Number) });
        expect(viewer.measure.reset).not.toHaveBeenCalled();
        expect(h.calls.annotateClear).not.toHaveBeenCalled();
        expect(h.calls.bookmarksClear).not.toHaveBeenCalled();
      } finally {
        replaceWaitingSessions();
      }
    });

    it('is offered to a scan opened while an earlier offer is still checked, once that check ends', async () => {
      const h = harness();
      let finish!: (applied: boolean) => void;
      const importSession = vi.fn()
        // The first offer is still running; when it ends unapplied the import keeps the session again.
        .mockImplementationOnce((file: File) => new Promise<boolean>((resolve) => {
          finish = (applied) => { if (!applied) keepSessionForItsScan(file); resolve(applied); };
        }))
        .mockImplementation(async () => true);
      keepSessionForItsScan(waiting);
      try {
        await openScan(fakeFile('first.las'), { ...h.deps, importSession });
        await openScan(fakeFile('second.las'), { ...h.deps, importSession });
        await settle();
        expect(importSession).toHaveBeenCalledTimes(1);
        finish(false);
        await settle();
        expect(importSession).toHaveBeenCalledTimes(2);
        expect(importSession).toHaveBeenLastCalledWith(waiting, { awaiting: expect.any(Number) });
      } finally {
        replaceWaitingSessions();
      }
    });

    it('offers the held work that is left once the waiting session was applied or refused', async () => {
      for (const applied of [true, false]) {
        const h = harness();
        const restoreHeldWork = vi.fn(async () => 0);
        holdSessionWork({ upAxis: 'z', projectOrigin: [0, 0, 0], layers: [], measurements: [{ id: 'm' } as never], annotations: [] });
        keepSessionForItsScan(waiting);
        try {
          await openScan(fakeFile(), { ...h.deps, restoreHeldWork, importSession: vi.fn(async () => { expect(restoreHeldWork).not.toHaveBeenCalled(); return applied; }) });
          await settle();
          expect(restoreHeldWork).toHaveBeenCalledTimes(1);
        } finally {
          replaceWaitingSessions();
          clearPendingSessionRestore();
        }
      }
    });
  });

  it('fills the Scan Report when the main thread goes idle', async () => {
    // The report walks every point several times. Running it inline put ~3 s of
    // that on the attach long-task, blocking first paint and first input.
    const h = harness();

    await openScan(fakeFile(), h.deps);

    expect(h.calls.runModules).toHaveBeenCalledTimes(1);
    expect(h.calls.setReport).toHaveBeenCalledWith([REPORT_ROW]);
  });

  it('applies the display-profile card to the scan that is still active', async () => {
    const h = harness({ slowDisplayProfile: true });

    await openScan(fakeFile(), h.deps);
    await settle();

    expect(h.calls.applyDisplayProfile).toHaveBeenCalledWith(h.cloud, h.deps.inspector);
  });

  it('drops the display-profile card when the scan changed while its chunk loaded', async () => {
    // The card is lazily imported, so its result can arrive after the user has
    // opened something else. Applying it then describes the previous scan on
    // the panel of the current one.
    const h = harness({ slowDisplayProfile: true });

    await openScan(fakeFile(), h.deps);
    h.calls.setActive('cloud-2');
    await settle();

    expect(h.calls.applyDisplayProfile).not.toHaveBeenCalled();
  });

  it('survives a display-profile chunk that fails to load', async () => {
    // The card is additive and the enclosing try/catch is synchronous, so a
    // failed chunk import would otherwise escape as an unhandled rejection
    // while the load itself had already succeeded.
    const rejections: unknown[] = [];
    const onRejection = (err: unknown): void => { rejections.push(err); };
    process.on('unhandledRejection', onRejection);
    const h = harness({ failDisplayProfile: true });

    await openScan(fakeFile(), h.deps);
    await settle();
    await settle();
    process.off('unhandledRejection', onRejection);

    expect(rejections).toEqual([]);
    expect(h.calls.applyDisplayProfile).not.toHaveBeenCalled();
    // The scan is on screen regardless of the card.
    expect(h.at('reveal')).toBeGreaterThan(-1);
    expect(h.trace.at(-1)).toBe('progress:cleared');
  });
});

const chunk = (outIndex = 0) => ({ positions: new Float32Array([0, 0, 0, 1, 1, 1]), outIndex, expectedPoints: 4_000 });

describe('preview chunks delivered before the decode finishes', () => {
  it('starts the stand-in on the first chunk, appends the rest, then swaps the final cloud in without framing again', async () => {
    const h = harness({
      onLoaded: (callbacks) => { callbacks.onPreviewChunk?.(chunk(0)); callbacks.onPreviewChunk?.(chunk(2)); },
    });

    await openScan(fakeFile('field.laz'), h.deps);

    // The stand-in goes up on the first chunk, with the empty state gone.
    expect(h.at('hideEmptyState')).toBeGreaterThan(-1);
    expect(h.at('beginPreview')).toBeGreaterThan(h.at('hideEmptyState'));
    expect(h.calls.beginPreview).toHaveBeenCalledTimes(1);
    expect(h.calls.appendPreview).toHaveBeenCalledTimes(2);
    // The commit disposes it right after the add, and keeps the pose.
    expect(h.at('disposePreview')).toBe(h.at('addCloud') + 1);
    expect(h.calls.frameAll).not.toHaveBeenCalled();
    expect(h.calls.showEmptyState).not.toHaveBeenCalled();
    expect(h.at('reveal')).toBeGreaterThan(-1);
  });

  it('frames the final cloud as before when no chunk was shown', async () => {
    const h = harness();
    await openScan(fakeFile(), h.deps);
    expect(h.calls.beginPreview).not.toHaveBeenCalled();
    expect(h.calls.frameAll).toHaveBeenCalledTimes(1);
  });

  it('takes the stand-in down and restores the empty state when the load then fails', async () => {
    const h = harness({
      onLoaded: (callbacks) => { callbacks.onPreviewChunk?.(chunk()); },
      failLoad: true,
    });
    (h.deps.getViewer() as unknown as { clouds: () => string[] }).clouds = () => [];

    await openScan(fakeFile('field.laz'), h.deps);

    expect(h.at('beginPreview')).toBeGreaterThan(-1);
    expect(h.at('disposePreview')).toBeGreaterThan(h.at('beginPreview'));
    expect(h.at('showEmptyState')).toBeGreaterThan(h.at('disposePreview'));
    expect(h.calls.addCloud).not.toHaveBeenCalled();
    expect(h.calls.setError).toHaveBeenCalledTimes(1);
  });

  it('tells the loader how many preview points the stand-in can draw', async () => {
    const h = harness();
    await openScan(fakeFile('field.laz'), h.deps);
    const options = (h.deps.loadLocalSource as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0][2] as { previewBudget?: number };
    // The render budget here is under the preview layer's own ceiling.
    expect(options.previewBudget).toBe(1_000_000);
  });

  it('ignores a chunk that lands after Cancel', async () => {
    const h = harness({
      onLoaded: (callbacks) => { h.fireCancel(); callbacks.onPreviewChunk?.(chunk()); },
    });

    await openScan(fakeFile('field.laz'), h.deps);

    expect(h.calls.beginPreview).not.toHaveBeenCalled();
    expect(h.calls.hideEmptyState).not.toHaveBeenCalled();
  });
});

describe('the load plan reads the device, not the window', () => {
  it('a narrow window on a mouse-driven machine plans as desktop', async () => {
    const h = harness({ isPhone: true, isTouchFirst: false });
    await openScan(fakeFile(), h.deps);
    const options = (h.deps.loadLocalSource as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][2] as { isMobile?: boolean };
    expect(options.isMobile).toBe(false);
  });

  it('a phone plans as a phone', async () => {
    const h = harness({ isPhone: false, isTouchFirst: true });
    await openScan(fakeFile(), h.deps);
    const options = (h.deps.loadLocalSource as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][2] as { isMobile?: boolean };
    expect(options.isMobile).toBe(true);
  });

  it('falls back to the window check when no device signal is wired', async () => {
    const h = harness({ isPhone: true });
    await openScan(fakeFile(), h.deps);
    const options = (h.deps.loadLocalSource as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][2] as { isMobile?: boolean };
    expect(options.isMobile).toBe(true);
  });
});

describe('a failed candidate leaves an open project alone', () => {
  // The suite above fails the FIRST open, with no cloud in the scene, and
  // asserts the empty state comes back. The case a user actually loses work to
  // is the other one: a project is open, a second file is dropped, and that
  // file does not parse. Nothing may be torn down for a scan that never
  // arrived. The attach names this as its rule; nothing tested it.

  it('adds no layer and never hides the scene when the load fails', async () => {
    const h = harness({ failLoad: true });

    await openScan(fakeFile('broken.laz'), h.deps);

    expect(h.calls.addCloud).not.toHaveBeenCalled();
    expect(h.calls.hideEmptyState).not.toHaveBeenCalled();
    expect(h.calls.setError).toHaveBeenCalledTimes(1);
  });

  it('keeps the saved work of the project that is still open', async () => {
    const h = harness({ failLoad: true });

    await openScan(fakeFile('broken.laz'), h.deps);

    expect(h.calls.bookmarksClear).not.toHaveBeenCalled();
    expect(h.calls.annotateClear).not.toHaveBeenCalled();
  });

  it('does not restore the empty state over a scene that still has a cloud', async () => {
    // showEmptyState belongs to the first-open failure. Firing it here would
    // blank a stage that still holds the open project.
    const h = harness({ failLoad: true });

    await openScan(fakeFile('broken.laz'), h.deps);

    expect(h.calls.showEmptyState).not.toHaveBeenCalled();
  });

  it('leaves the loading state and retires the cancel control', async () => {
    const h = harness({ failLoad: true });

    await openScan(fakeFile('broken.laz'), h.deps);

    expect(h.calls.setLoading).toHaveBeenLastCalledWith(false);
    expect(h.trace.at(-1) === 'cancel:retired' || h.at('cancel:retired') > -1).toBe(true);
  });

  it('leaves the streaming scan it would have replaced', async () => {
    const h = harness({ failLoad: true });
    (h.deps.getViewer() as unknown as { hasStreamingCloud: boolean }).hasStreamingCloud = true;

    await openScan(fakeFile('broken.laz'), h.deps);

    expect(h.calls.closeStreaming).not.toHaveBeenCalled();
  });
});

describe('a static open keeps the stream until its cloud is in the scene', () => {
  // addCloud is where a large static open can fail late: the decode finished,
  // and then a typed-array allocation throws. The stream it
  // was about to replace, the empty state and the user's work must all still be
  // there when it does.

  const outOfMemory = (): never => { throw new RangeError('Array buffer allocation failed'); };

  /** Put a streaming scan on screen; closing it takes it out of the viewer. */
  function withStream(h: ReturnType<typeof harness>): { hasStreamingCloud: boolean } {
    const viewer = h.deps.getViewer() as unknown as {
      hasStreamingCloud: boolean;
      removeCloud: (id: string) => void;
      reconfigureForClouds: () => void;
    };
    viewer.hasStreamingCloud = true;
    viewer.removeCloud = (id) => { h.trace.push(`removeCloud:${id}`); };
    viewer.reconfigureForClouds = () => { h.trace.push('reconfigureForClouds'); };
    h.calls.closeStreaming.mockImplementation(() => {
      h.trace.push('closeStreaming');
      viewer.hasStreamingCloud = false;
    });
    return viewer;
  }

  it('keeps the stream, the scene and the saved work when the cloud cannot be added', async () => {
    const h = harness();
    const viewer = withStream(h);
    h.calls.addCloud.mockImplementation(outOfMemory);

    await openScan(fakeFile('large.las'), h.deps);

    expect(h.calls.closeStreaming).not.toHaveBeenCalled();
    expect(viewer.hasStreamingCloud).toBe(true);
    expect(h.calls.hideEmptyState).not.toHaveBeenCalled();
    expect(h.calls.setActive).not.toHaveBeenCalled();
    expect(h.calls.bookmarksClear).not.toHaveBeenCalled();
    expect(h.calls.annotateClear).not.toHaveBeenCalled();
    expect(h.calls.frameAll).not.toHaveBeenCalled();
    expect(h.at('reveal')).toBe(-1);
    expect(h.calls.setError).toHaveBeenCalledTimes(1);
    expect(h.calls.setLoading).toHaveBeenLastCalledWith(false);
  });

  it('leaves the empty state on screen when the first cloud cannot be added', async () => {
    const h = harness();
    h.calls.addCloud.mockImplementation(outOfMemory);

    await openScan(fakeFile('large.las'), h.deps);

    expect(h.calls.hideEmptyState).not.toHaveBeenCalled();
    expect(h.calls.setError).toHaveBeenCalledTimes(1);
  });

  it('adds the cloud once, closes the stream, then sizes the scene for the cloud alone', async () => {
    const h = harness();
    withStream(h);

    await openScan(fakeFile('field.las'), h.deps);

    expect(h.trace.filter((t) => /^(addCloud|removeCloud|closeStreaming|reconfigureForClouds|hideEmptyState)/.test(t))).toEqual([
      'addCloud',
      'closeStreaming',
      'reconfigureForClouds',
      'hideEmptyState',
    ]);
    expect(h.calls.setActive).toHaveBeenCalledWith('cloud-1');
    expect(h.calls.setError).not.toHaveBeenCalled();
    expect(h.at('reveal')).toBeGreaterThan(h.at('addCloud'));
  });
});

/**
 * The navigation settings `_configureForClouds` writes, read back from a Viewer
 * whose sizing methods are the real ones. Everything that needs a GPU (the mesh
 * build, the scene graph, the colour pass) is a stub, so `addCloud`,
 * `detachStreamingCloud` and `reconfigureForClouds` run as shipped.
 */
function sizingViewer(h: ReturnType<typeof harness>, withStream: boolean) {
  const v = Object.create(Viewer.prototype) as Record<string, unknown>;
  const own = (fields: Record<string, unknown>): void => {
    for (const [k, value] of Object.entries(fields)) {
      Object.defineProperty(v, k, { value, writable: true, configurable: true });
    }
  };
  const base = { ...(h.deps.getViewer() as unknown as Record<string, unknown>) };
  delete base.hasStreamingCloud;
  own(base);
  const speeds: number[] = [];
  const controls = { target: new THREE.Vector3(), update: () => {}, minDistance: 0, maxDistance: 0 };
  own({
    _clouds: new Map(),
    _nextId: 1,
    _resetGpuErrorHistory: () => {},
    _meshForCloud: () => ({ mesh: { visible: true }, material: {}, colorAttr: {} }),
    _scene: { add: () => {} },
    _organized: { register: () => {} },
    refreshProjectSharedElevation: () => {},
    _notifyColorContextChanged: () => {},
    _refreshMeasureDatum: () => {},
    _demand: { changed: () => {} },
    _worldUp: new THREE.Vector3(),
    _nav: { setWorldUp: () => {}, setBaseSpeed: (s: number) => { speeds.push(s); }, setHasCloud: () => {} },
    _camera: new THREE.PerspectiveCamera(50, 1, 0.1, 1000),
    _edlNear: { value: 0 },
    _edlFar: { value: 0 },
    _attnRef: { value: 0 },
    _controls: controls,
    _orbitClampAabb: null,
    _currentDensityPtsPerM2: null,
    _streamingHeartbeat: { stop: () => {} },
    _lastStreamingCenter: null,
    // A COPC stream 10 km across, far larger than the 10 m scan dropped over it.
    _streaming: withStream
      ? {
          scheduler: { stop: () => {} },
          renderer: { dispose: () => {} },
          cloud: { localBounds: () => [-5000, -5000, -100, 5000, 5000, 400], close: async () => {} },
        }
      : null,
    removeCloud(this: { _clouds: Map<string, unknown> }, id: string) { this._clouds.delete(id); },
  });
  const sizing = () => ({
    far: (v._camera as THREE.PerspectiveCamera).far,
    attenuation: (v._attnRef as { value: number }).value,
    walkSpeed: speeds.at(-1),
    pivot: controls.target.toArray(),
  });
  (h.calls.addCloud as unknown as { mockImplementation(fn: (c: PointCloud) => string): void })
    .mockImplementation((c) => Viewer.prototype.addCloud.call(v as unknown as Viewer, c));
  (h.deps as { getViewer: () => Viewer }).getViewer = () => v as unknown as Viewer;
  return { v, sizing };
}

describe('a static open over a stream sizes navigation for the new scan alone', () => {
  it('matches the same open with no stream, with one addCloud', async () => {
    const alone = harness();
    const a = sizingViewer(alone, false);
    await openScan(fakeFile('field.las'), alone.deps);

    const over = harness();
    const b = sizingViewer(over, true);
    let whileStreaming: ReturnType<typeof b.sizing> | null = null;
    over.calls.closeStreaming.mockImplementation(() => {
      whileStreaming = b.sizing();
      Viewer.prototype.detachStreamingCloud.call(b.v as unknown as Viewer);
    });
    await openScan(fakeFile('field.las'), over.deps);

    // The add sized everything over the stream; the open must not keep that.
    expect(whileStreaming!.far).toBeGreaterThan(a.sizing().far);
    expect(over.calls.addCloud).toHaveBeenCalledTimes(1);
    expect(over.calls.setError).not.toHaveBeenCalled();
    expect(b.sizing()).toEqual(a.sizing());
  });
});

// A static file opened over a stream with static layers beside it. Only the
// stream goes, so only its work is at risk: the question counts that work and
// Replace removes only what the question counted. Saved views stay.
describe('a static open over a stream with static layers open', () => {
  type Item = { id: string; owner?: { layerId: string; frame: 'project' | 'source-local' }; pickLayers?: string[] };
  function streamScene(h: ReturnType<typeof harness>, statics: string[]) {
    const measurements: Item[] = [];
    const annotations: Item[] = [];
    const drop = (list: Item[]) => vi.fn((id: string) => { const k = list.findIndex((i) => i.id === id); if (k >= 0) list.splice(k, 1); return null; });
    const claim = (list: Item[]) => vi.fn((layerId: string) => { for (const i of list) if (!i.owner) i.owner = { layerId, frame: 'project' }; });
    const viewer = h.deps.getViewer() as unknown as Record<string, unknown>;
    viewer.hasStreamingCloud = true;
    const added: string[] = [];
    h.calls.addCloud.mockImplementation(() => { h.trace.push('addCloud'); added.push('cloud-1'); return 'cloud-1'; });
    viewer.clouds = () => [...statics, ...added];
    viewer.measure = { setLayerResolver: () => {}, reset: vi.fn(() => { measurements.length = 0; }), getMeasurements: () => measurements, removeMeasurement: drop(measurements), claimUnowned: claim(measurements) };
    viewer.annotate = { reset: h.calls.annotateClear, resetHistory: vi.fn(), getAnnotations: () => annotations, remove: drop(annotations), claimUnowned: claim(annotations), setLayerResolver: () => {}, setLayerPresence: () => {} };
    viewer.reconfigureForClouds = vi.fn();
    // The scope is read while the question is open, before anything is removed.
    const scoped: DiscardableWork[] = [];
    const replaceGuard = vi.fn(async (req: ReplaceRequest) => {
      if (req.scope) scoped.push(req.scope({ measurements: 2, annotations: 2, views: 3, classEdits: false, results: 0 }));
      return 'replace' as const;
    });
    const deps: OpenScanDeps = {
      ...h.deps,
      replaceGuard,
      retireSceneState: vi.fn(),
      layerIdentity: { ...h.deps.layerIdentity, stableIdFor: (id: string) => (statics.includes(id) ? `stable-${id}` : null) },
    };
    return { deps, replaceGuard, scoped, measurements, annotations, viewer };
  }

  it('asks only about the stream work, and Replace keeps the static work and saved views', async () => {
    const h = harness();
    const t = streamScene(h, ['s1']);
    // Beside a static layer, a pick on the stream names the stream's record.
    t.measurements.push({ id: 'm-static', owner: { layerId: 'stable-s1', frame: 'project' } }, { id: 'm-stream', pickLayers: ['preview-1'] });
    t.annotations.push({ id: 'a-static', owner: { layerId: 'stable-s1', frame: 'project' } }, { id: 'a-stream', owner: { layerId: 'preview-1', frame: 'source-local' } });

    await openScan(fakeFile(), t.deps);

    expect(t.replaceGuard).toHaveBeenCalledTimes(1);
    expect(t.scoped).toEqual([{ measurements: 1, annotations: 1, views: 0, classEdits: false, results: 0 }]);
    // Replace removed the stream's items only; the static layer's work stands.
    expect(t.measurements.map((m) => m.id)).toEqual(['m-static']);
    expect(t.annotations.map((a) => a.id)).toEqual(['a-static']);
    expect(h.calls.bookmarksClear).not.toHaveBeenCalled();
    expect(h.calls.annotateClear).not.toHaveBeenCalled();
    expect(t.deps.retireSceneState).not.toHaveBeenCalled();
    expect(h.calls.closeStreaming).toHaveBeenCalledTimes(1);
  });

  it('over a stream alone, asks about everything and Replace clears it all', async () => {
    const h = harness();
    const t = streamScene(h, []);
    t.measurements.push({ id: 'm-stream' });

    await openScan(fakeFile(), t.deps);

    expect(t.replaceGuard.mock.calls[0]![0].scope).toBeUndefined();
    expect(t.measurements).toEqual([]);
    expect(h.calls.annotateClear).toHaveBeenCalled();
    expect(h.calls.bookmarksClear).toHaveBeenCalled();
    expect(t.deps.retireSceneState).toHaveBeenCalledTimes(1);
  });
});

// Opening a second static scan beside the first: the notes placed while the
// first was the only scan belong to it, the saved-view list keeps what is
// stored, and a new note records the scan it is placed on.
describe('a second static scan opened beside the first', () => {
  function secondScan(h: ReturnType<typeof harness>, saved: string[]) {
    const annotations: Array<{ id: string; owner?: { layerId: string; frame: 'project' } }> = [{ id: 'n-first' }];
    const viewer = h.deps.getViewer() as unknown as Record<string, unknown>;
    const added: string[] = [];
    h.calls.addCloud.mockImplementation(() => { h.trace.push('addCloud'); added.push('cloud-1'); return 'cloud-1'; });
    viewer.clouds = () => ['cloud-0', ...added];
    const setAnnotationResolver = vi.fn();
    viewer.annotate = {
      reset: h.calls.annotateClear, resetHistory: vi.fn(), getAnnotations: () => annotations, remove: vi.fn(),
      claimUnowned: vi.fn((layerId: string) => { for (const a of annotations) if (!a.owner) a.owner = { layerId, frame: 'project' }; }),
      setLayerResolver: setAnnotationResolver, setLayerPresence: vi.fn(),
    };
    const deps: OpenScanDeps = {
      ...h.deps,
      bookmarks: { clear: h.calls.bookmarksClear, names: () => [...saved] },
      layerIdentity: { ...h.deps.layerIdentity, stableIdFor: (id: string) => `stable-${id}` },
    };
    return { deps, annotations, setAnnotationResolver };
  }

  it('gives the notes placed on the first scan to that scan', async () => {
    const h = harness();
    const t = secondScan(h, []);
    await openScan(fakeFile('second.las'), t.deps);
    expect(t.annotations[0]!.owner).toEqual({ layerId: 'stable-cloud-0', frame: 'project' });
  });

  it('records the scan each new note is placed on', async () => {
    const h = harness();
    const t = secondScan(h, []);
    await openScan(fakeFile('second.las'), t.deps);
    expect(t.setAnnotationResolver).toHaveBeenCalledTimes(1);
  });

  it('keeps the stored saved views in the list', async () => {
    const h = harness();
    const t = secondScan(h, ['View 1', 'View 2']);
    await openScan(fakeFile('second.las'), t.deps);
    const setViews = (h.deps.inspector as unknown as { setViews: ReturnType<typeof vi.fn> }).setViews;
    expect(h.calls.bookmarksClear).not.toHaveBeenCalled();
    expect(setViews).toHaveBeenLastCalledWith(['View 1', 'View 2']);
  });
});

// A Cancel clicked while the replace question is still settling (the guard
// awaits a recovery snapshot or a session save after Replace is chosen) must
// stop the open: no cloud added, the stream and its work kept.
describe('a cancel while the replace question is pending', () => {
  it('stops the open without replacing the scene', async () => {
    const h = harness();
    const viewer = h.deps.getViewer() as unknown as Record<string, unknown>;
    viewer.hasStreamingCloud = true;
    viewer.clouds = () => [];
    viewer.reconfigureForClouds = vi.fn();
    const reset = vi.fn();
    viewer.measure = { setLayerResolver: () => {}, reset, getMeasurements: () => [{ id: 'm1' }], removeMeasurement: () => null, claimUnowned: () => {} };
    const replaceGuard = vi.fn(async () => { h.fireCancel(); return 'replace' as const; });
    const deps: OpenScanDeps = { ...h.deps, replaceGuard, retireSceneState: vi.fn() };
    await openScan(fakeFile('new.las'), deps);
    expect(replaceGuard).toHaveBeenCalledTimes(1);
    expect(h.calls.addCloud).not.toHaveBeenCalled();
    expect(h.calls.closeStreaming).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
    expect(h.calls.annotateClear).not.toHaveBeenCalled();
    expect(h.calls.bookmarksClear).not.toHaveBeenCalled();
    expect(deps.retireSceneState).not.toHaveBeenCalled();
  });
});
