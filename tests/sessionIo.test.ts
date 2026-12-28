import { describe, it, expect, vi } from 'vitest';
import {
  importSession,
  scanFactsFromStreaming,
  scanFactsFromStatic,
  MAX_SESSION_BYTES,
  type SessionIoDeps,
  type SessionModule,
  type StaticScanCloud,
} from '../src/app/sessionIo';
import { whenSessionApplied } from '../src/app/sessionApplied';
import {
  serializeSession,
  parseSession,
  rebaseSessionGeometry,
  matchSessionToScan,
  detectSessionSpatialConflict,
} from '../src/io/session';
import type { InspectionSession, SessionScanSummary } from '../src/io/session';
import { sheetStyle, setSheetStyle } from '../src/export/sheetKit/sessionStyle';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import { CrsService, type CrsOverridePort } from '../src/geo/CrsService';
import type { Viewer } from '../src/render/Viewer';
import type { Measurement, Vec3 } from '../src/render/measure/types';

// The build version the deps advertise; sessions are stamped with the SAME
// string so the stale-export disclosure stays quiet except where a test wants it.
const CURRENT = '0.6.3';

const p = (x: number, y: number, z: number): Vec3 => [x, y, z];

// importSession only calls file.text(); a plain object is enough and avoids
// depending on a Node `File` global.
const asFile = (text: string): File => ({ text: async () => text }) as unknown as File;

const realSessionModule: SessionModule = {
  parseSession,
  rebaseSessionGeometry,
  matchSessionToScan,
  detectSessionSpatialConflict,
};

type LinearUnit = 'metre' | 'foot' | 'us-survey-foot' | 'unknown';

interface StreamingOpts {
  name: string;
  sourcePointCount: number;
  dataBounds: readonly [number, number, number, number, number, number];
  crs?: { name?: string; epsg?: number; linearUnit?: LinearUnit } | null;
}

interface StaticOpts {
  name: string;
  scanId: string;
  pointCount: number;
  bounds: { min: readonly [number, number, number]; max: readonly [number, number, number] };
  sourceFormat: string;
  crs?: { name?: string; epsg?: number; linearUnit?: LinearUnit } | null;
}

/**
 * Build a SessionIoDeps wired to spies, plus the spies themselves. A `streaming`
 * option supplies a fake streaming cloud (so `haveCloud` is true and the
 * scan-identity match runs); with none, the scene is empty.
 */
function makeDeps(
  over: {
    streaming?: StreamingOpts;
    static?: StaticOpts;
    origin?: readonly [number, number, number];
    appVersion?: string;
    activeLayerId?: string | null;
  } = {},
) {
  const loadMeasurements = vi.fn();
  const loadAnnotations = vi.fn();
  const restore = vi.fn();
  const setInspectorViews = vi.fn();
  const restoreLayerGroups = vi.fn();
  const refreshMeasurePanel = vi.fn();
  const refreshAnnotationPanel = vi.fn();
  const applyViewState = vi.fn();
  // The real service, so the CRS a restore reports is the one actually applied.
  const overrides = new Map<string, unknown>();
  const crsService = new CrsService({
    get: (k) => overrides.get(k) as never,
    set: (k, v) => void overrides.set(k, { ...v, updatedAt: 0 }),
    clear: (k) => void overrides.delete(k),
  } as CrsOverridePort);
  // With no scan open the service has no dataset to apply an override to, and returns null.
  if (over.streaming || over.static) {
    crsService.resolveForScan({ name: over.streaming?.name ?? over.static?.name ?? 'scan', detected: undefined, source: 'las-vlr' });
  }
  const setCrsOverride = vi.fn((args: Parameters<CrsService['setOverride']>[0]) => crsService.setOverride(args));
  const showToast = vi.fn();
  const setDropError = vi.fn();

  const streamingCloud = over.streaming
    ? {
        name: over.streaming.name,
        sourcePointCount: over.streaming.sourcePointCount,
        dataBounds: () => over.streaming!.dataBounds,
        crs: () => over.streaming!.crs ?? null,
      }
    : null;

  const staticCloud = over.static
    ? {
        name: over.static.name,
        pointCount: over.static.pointCount,
        bounds: () => over.static!.bounds,
        sourceFormat: over.static.sourceFormat,
        metadata: { crs: over.static.crs ?? null },
      }
    : null;

  const viewer = {
    clouds: () => (over.static ? [over.static.scanId] : ([] as string[])),
    hasStreamingCloud: over.streaming != null,
    streamingCloud,
    getCloud: (id: string) => (over.static && id === over.static.scanId ? staticCloud : undefined),
    measure: { loadMeasurements, getMeasurements: () => [] },
    annotate: { loadAnnotations, getAnnotations: () => [] },
  };

  const deps: SessionIoDeps = {
    viewerReady: Promise.resolve(),
    getViewer: () => viewer as unknown as Viewer,
    loadSession: async () => realSessionModule,
    appVersion: over.appVersion ?? CURRENT,
    getActiveScanId: () => over.static?.scanId ?? null,
    getActiveLayerId: () => over.activeLayerId ?? null,
    getActiveCloud: () => (staticCloud as unknown as import('../src/model/PointCloud').PointCloud | null),
    exportOrigin: () => over.origin ?? [0, 0, 0],
    bookmarks: { restore, names: () => ['V1'] },
    setInspectorViews,
    restoreLayerGroups,
    refreshMeasurePanel,
    refreshAnnotationPanel,
    applyViewState,
    setCrsOverride,
    showToast,
    setDropError,
  };

  return {
    deps,
    calls: {
      loadMeasurements,
      loadAnnotations,
      restore,
      setInspectorViews,
      restoreLayerGroups,
      refreshMeasurePanel,
      refreshAnnotationPanel,
      applyViewState,
      setCrsOverride,
      showToast,
      setDropError,
    },
  };
}

function sessionJson(
  over: Partial<Omit<InspectionSession, 'app' | 'kind' | 'version'>> = {},
): string {
  const measurements: Measurement[] = [
    { id: 'a', kind: 'distance', name: 'D1', points: [p(0, 0, 0), p(1, 0, 0)] },
  ];
  return serializeSession({
    upAxis: 'z',
    origin: [0, 0, 0],
    unitSystem: 'metric',
    views: [{ name: 'V1', camera: { position: p(1, 2, 3), target: p(4, 5, 6), mode: 'orbit' } }],
    measurements,
    annotations: [],
    software: CURRENT,
    ...over,
  });
}

const summary = (over: Partial<SessionScanSummary> = {}): SessionScanSummary => ({
  fileName: 'loaded.laz',
  sourcePoints: 1000,
  width: 10,
  depth: 10,
  height: 3,
  ...over,
});

describe('scanFactsFromStreaming: pure cloud→fingerprint adapter', () => {
  it('derives extent spans from dataBounds and copies name / points / CRS', () => {
    const facts = scanFactsFromStreaming({
      name: 'scan.laz',
      sourcePointCount: 1000,
      dataBounds: () => [0, 0, 0, 10, 20, 3],
      crs: () => ({ name: 'UTM 13N', epsg: 32613 }),
    });
    expect(facts).toEqual({
      fileName: 'scan.laz',
      sourcePoints: 1000,
      width: 10,
      depth: 20,
      height: 3,
      crs: 'UTM 13N',
      epsg: 32613,
    });
  });

  it('leaves crs / epsg undefined when the source declares no CRS', () => {
    const facts = scanFactsFromStreaming({
      name: 'x',
      sourcePointCount: 5,
      dataBounds: () => [1, 2, 3, 4, 6, 9],
      crs: () => null,
    });
    expect(facts).toMatchObject({ width: 3, depth: 4, height: 6 });
    expect(facts.crs).toBeUndefined();
    expect(facts.epsg).toBeUndefined();
  });
});

describe('scanFactsFromStatic: pure cloud→fingerprint adapter', () => {
  it('derives extent spans from bounds and reads CRS from header metadata', () => {
    const facts = scanFactsFromStatic({
      name: 'a.las',
      pointCount: 42,
      bounds: () => ({ min: [0, 0, 0], max: [5, 7, 2] }),
      metadata: { crs: { name: 'NAD83', epsg: 26913 } },
    });
    expect(facts).toEqual({
      fileName: 'a.las',
      sourcePoints: 42,
      width: 5,
      depth: 7,
      height: 2,
      crs: 'NAD83',
      epsg: 26913,
    });
  });

  it('leaves crs / epsg undefined when metadata is absent', () => {
    const facts = scanFactsFromStatic({
      name: 'a',
      pointCount: 1,
      bounds: () => ({ min: [0, 0, 0], max: [1, 1, 1] }),
    });
    expect(facts.crs).toBeUndefined();
    expect(facts.epsg).toBeUndefined();
  });

  // Identity must be SOURCE-stable: the same file loaded at a different point
  // budget / decode stride on another device has to fingerprint identically.
  // `pointCount` (and the `bounds()` taken over the held sample) are the
  // device-variant fields; `declaredPointCount` is the header's own total and
  // survives stride / voxel downsample. These two fixtures are the SAME source
  // file and differ ONLY in the display-sampled fields.
  const HEADER_COUNT = 1_000_000;
  const denseLoad: StaticScanCloud = {
    name: 'survey.las',
    pointCount: 500_000, // ~stride 2 under a desktop budget
    declaredPointCount: HEADER_COUNT,
    decodedPointCount: 500_000,
    // more points held → the sampled AABB reaches closer to the true extremes
    bounds: () => ({ min: [0, 0, 0], max: [99.8, 49.9, 12.4] }),
  };
  const sparseLoad: StaticScanCloud = {
    name: 'survey.las',
    pointCount: 100_000, // ~stride 10 under a mobile budget
    declaredPointCount: HEADER_COUNT,
    decodedPointCount: 100_000,
    // fewer points held → the sampled extremes fall short of the true extent
    bounds: () => ({ min: [0, 0, 0], max: [99.1, 49.4, 12.1] }),
  };

  it('fingerprints the same source identically across load stride / point budget', () => {
    const dense = scanFactsFromStatic(denseLoad);
    const sparse = scanFactsFromStatic(sparseLoad);
    // Source truth from the header, not the held sample — so it does NOT move
    // with the device budget. (Matches the streaming sibling's sourcePointCount.)
    expect(dense.sourcePoints).toBe(HEADER_COUNT);
    expect(sparse.sourcePoints).toBe(HEADER_COUNT);
    expect(dense.sourcePoints).toBe(sparse.sourcePoints);
  });

  it('prefers the pre-downsample decode count when the header count is absent', () => {
    // A format that carries no declared header total (e.g. PLY) still exposes
    // what the decoder read before voxel downsample — better than the reduced
    // held count. Ladder: declaredPointCount ?? decodedPointCount ?? pointCount.
    const facts = scanFactsFromStatic({
      name: 'mesh.ply',
      pointCount: 40_000, // held after voxel downsample
      decodedPointCount: 90_000, // survived the downsample
      bounds: () => ({ min: [0, 0, 0], max: [1, 1, 1] }),
    });
    expect(facts.sourcePoints).toBe(90_000);
  });

  it('falls back to the held point count when no source count is known, without throwing', () => {
    const facts = scanFactsFromStatic({
      name: 'bare',
      pointCount: 7,
      bounds: () => ({ min: [0, 0, 0], max: [1, 1, 1] }),
    });
    expect(facts.sourcePoints).toBe(7);
  });

  it('leaves width/depth/height on the DECIMATED bounds: a documented residual', () => {
    // A source/header extent is NOT reachable here: the LAS/LAZ header min/max
    // are read at load but consumed for the origin and never persisted onto the
    // cloud, and adding that plumbing across every loader is out of scope. So
    // extents still track the display sample and legitimately differ across
    // devices — pinned here so a future exact-match fingerprint compares extents
    // with a tolerance (as matchSessionToScan does), never equality, while the
    // count stays source-stable.
    const dense = scanFactsFromStatic(denseLoad);
    const sparse = scanFactsFromStatic(sparseLoad);
    expect(dense.width).not.toBe(sparse.width);
    expect(dense.depth).not.toBe(sparse.depth);
    expect(dense.height).not.toBe(sparse.height);
    // ...even though the count is identical for the two loads.
    expect(dense.sourcePoints).toBe(sparse.sourcePoints);
  });
});

describe('importSession: malformed / wrong-shape input routes to the drop zone', () => {
  it('reports invalid JSON without touching the scene', async () => {
    const { deps, calls } = makeDeps();
    await importSession(asFile('not json{'), {}, deps);
    expect(calls.setDropError).toHaveBeenCalledWith('This file is not valid JSON.');
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
  });

  it('rejects a file that is not an OpenLiDARViewer session', async () => {
    const { deps, calls } = makeDeps();
    await importSession(asFile(JSON.stringify({ app: 'Other', kind: 'x', version: 7 })), {}, deps);
    expect(calls.setDropError).toHaveBeenCalledWith('This file is not an OpenLiDARViewer session.');
  });

  it('rejects an unsupported session version', async () => {
    const { deps, calls } = makeDeps();
    await importSession(
      asFile(JSON.stringify({ app: 'OpenLiDARViewer', kind: 'measurement-session', version: 999 })),
      {},
      deps,
    );
    expect(calls.setDropError).toHaveBeenCalledWith('Unsupported session version: 999.');
  });
});

describe('importSession: restore with no cloud loaded', () => {
  it('applies the verbatim geometry and tells the user to drop the source scan', async () => {
    const { deps, calls } = makeDeps();
    await importSession(
      asFile(sessionJson({ scanSummary: summary({ fileName: 'survey.las' }) })),
      {},
      deps,
    );
    expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
    expect(calls.loadMeasurements.mock.calls[0][0]).toHaveLength(1);
    expect(calls.loadAnnotations).toHaveBeenCalledWith([]);
    expect(calls.restore).toHaveBeenCalledTimes(1);
    expect(calls.setInspectorViews).toHaveBeenCalledWith(['V1']);
    expect(calls.applyViewState).toHaveBeenCalledTimes(1);
    const msg = calls.showToast.mock.calls.at(-1)?.[0] as string;
    expect(msg).toContain('survey.las');
    expect(msg).toContain('drop');
  });

  it('hands a session\'s layer groups to the Layers panel', async () => {
    const { deps, calls } = makeDeps();
    const layerGroups = [{ id: 'g1', name: 'Flight 1', memberIds: ['layer-a'] }];
    await importSession(asFile(sessionJson({ layerGroups })), {}, deps);
    expect(calls.restoreLayerGroups).toHaveBeenCalledWith(layerGroups);
  });

  it('leaves the panel alone for a session that carries no groups', async () => {
    const { deps, calls } = makeDeps();
    await importSession(asFile(sessionJson()), {}, deps);
    expect(calls.restoreLayerGroups).not.toHaveBeenCalled();
  });

  it('shows the sheet style a session carries, and keeps it for a session without one', async () => {
    const { deps } = makeDeps();
    setSheetStyle('light');
    await importSession(asFile(sessionJson({ sheetStyle: 'dark' })), {}, deps);
    expect(sheetStyle()).toBe('dark');
    await importSession(asFile(sessionJson()), {}, deps);
    expect(sheetStyle()).toBe('dark');
    setSheetStyle('light');
  });

  it('summarises the restored item count when the session names no scan', async () => {
    const { deps, calls } = makeDeps();
    await importSession(asFile(sessionJson()), {}, deps);
    // 1 measurement + 0 annotations + 1 view = 2 items.
    expect(calls.showToast).toHaveBeenCalledWith(expect.stringContaining('Session restored: 2 items'));
  });

  it('names a measurement the reader could not restore', async () => {
    const { deps, calls } = makeDeps();
    const doc = JSON.parse(sessionJson()) as { measurements: unknown[] };
    doc.measurements.push({ id: 'bad', kind: 'area', name: 'Yard', closed: true, points: [[0, 0, 0], [10, 0, 0], [null, 10, 0], [0, 10, 0]] });
    await importSession(asFile(JSON.stringify(doc)), {}, deps);
    expect(calls.loadMeasurements.mock.calls[0][0]).toHaveLength(1);
    expect(calls.showToast).toHaveBeenCalledWith(expect.stringContaining('Measurement “Yard” was not restored: one of its points is not three numbers.'));
  });

  it('discloses a stale producing version', async () => {
    const { deps, calls } = makeDeps({ appVersion: '0.7.0' });
    await importSession(asFile(sessionJson({ software: '0.6.0' })), {}, deps);
    expect(calls.showToast).toHaveBeenCalledWith(expect.stringContaining('generated by v0.6.0'));
  });
});

describe('importSession: scan-identity gate against a loaded cloud', () => {
  const loadedStreaming: StreamingOpts = {
    name: 'loaded.laz',
    sourcePointCount: 1000,
    dataBounds: [0, 0, 0, 10, 10, 3],
  };

  it('refuses a session captured over a different scan (extents conflict)', async () => {
    const { deps, calls } = makeDeps({ streaming: loadedStreaming });
    await importSession(
      asFile(sessionJson({ scanSummary: summary({ width: 100, depth: 100 }) })),
      {},
      deps,
    );
    expect(calls.showToast).toHaveBeenCalledWith(expect.stringContaining('different scan'));
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
  });

  it('names the scan to load in plain sentences, without a dash', async () => {
    const { deps, calls } = makeDeps({ streaming: loadedStreaming });
    await importSession(
      asFile(sessionJson({ scanSummary: summary({ fileName: 'survey.las', width: 100, depth: 100 }) })),
      {},
      deps,
    );
    const said = calls.showToast.mock.calls.map((c) => String(c[0])).find((t) => t.includes('different scan'));
    expect(said).toMatch(/^This session was captured over a different scan \(.+\), so it was not applied\. It will be applied when “survey\.las” opens\.$/);
    expect(said).not.toContain('—');
  });

  it('applies a strong match and discloses a geometry realignment', async () => {
    // Extents match (strong verdict); the export origin differs from the
    // session origin, so the rebase shifts geometry and the toast says so.
    const { deps, calls } = makeDeps({ streaming: loadedStreaming, origin: [10, 0, 0] });
    await importSession(
      asFile(sessionJson({ origin: [0, 0, 0], scanSummary: summary() })),
      {},
      deps,
    );
    expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
    expect(calls.showToast).toHaveBeenCalledWith(expect.stringContaining('realigned'));
  });

  it('stamps the resolved layer owner on restored work the file left unowned (#22)', async () => {
    // The session matches the loaded scan, so the active layer owns its work.
    // Its measurement carries no owner in the file; the import resolves the
    // active layer's proven identity and stamps it, so multi-layer session
    // ownership is correct without the file having to have declared it.
    const { deps, calls } = makeDeps({ streaming: loadedStreaming, activeLayerId: 'layer-x' });
    await importSession(asFile(sessionJson({ scanSummary: summary() })), {}, deps);
    expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
    const applied = calls.loadMeasurements.mock.calls[0][0] as Measurement[];
    expect(applied[0]).toMatchObject({ id: 'a', owner: expect.objectContaining({ layerId: 'layer-x' }) });
  });

  it('leaves restored work unattributed when the active layer has no proven identity (#22, fail closed)', async () => {
    // No proven identity for the active layer → no owner is invented. A wrong
    // owner would misattribute saved work; a missing one leaves it as-is.
    const { deps, calls } = makeDeps({ streaming: loadedStreaming, activeLayerId: null });
    await importSession(asFile(sessionJson({ scanSummary: summary() })), {}, deps);
    expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
    const applied = calls.loadMeasurements.mock.calls[0][0] as Measurement[];
    expect(applied[0].owner).toBeUndefined();
  });

  it('holds a partial match behind an "Apply anyway" confirmation, then applies on skip', async () => {
    // Extents match tightly but the point count moved → partial, not strong.
    const partialStreaming: StreamingOpts = { ...loadedStreaming, sourcePointCount: 2000 };
    const { deps, calls } = makeDeps({ streaming: partialStreaming });
    const file = asFile(sessionJson({ scanSummary: summary({ sourcePoints: 1000 }) }));

    await importSession(file, {}, deps);
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
    const confirm = calls.showToast.mock.calls.find((c) => c[1]?.label === 'Apply anyway');
    expect(confirm).toBeTruthy();

    // The confirmation re-runs the same restore with the check skipped, and
    // whoever asked for the first one is told once the work is in the scene.
    const told = vi.fn(() => expect(calls.loadMeasurements).toHaveBeenCalledTimes(1));
    whenSessionApplied(file, told);
    await importSession(file, { skipScanConfirm: true }, deps);
    expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledTimes(1);
    expect(calls.showToast).toHaveBeenCalledWith(
      expect.stringContaining('Applied despite an unverified scan match'),
    );
  });
});

describe('importSession: per-scan spatial-metadata guard', () => {
  // A resolved CRS the session carries; the serializer/parser round-trips it and
  // the restore tries to re-apply it as the author's override.
  const resolvedCrs = (over: Partial<ResolvedCrs> = {}): ResolvedCrs => ({
    kind: 'projected',
    name: 'NAD83 / UTM 13N',
    epsg: 32613,
    linearUnit: 'metre',
    linearUnitToMetres: 1,
    source: 'las-vlr',
    confidence: 'high',
    userConfirmed: true,
    ...over,
  });

  // Extents match SCAN_A so the scan-identity gate returns a STRONG verdict and
  // the restore reaches the spatial-metadata block. The summary carries NO epsg,
  // so the identity gate can't conflict on CRS — that is precisely the hole this
  // guard closes: a scan whose CRS declaration exists but wasn't in the summary.
  const strongStreaming = (crs?: { epsg?: number; linearUnit?: LinearUnit }): StreamingOpts => ({
    name: 'loaded.laz',
    sourcePointCount: 1000,
    dataBounds: [0, 0, 0, 10, 10, 3],
    crs: crs ?? null,
  });
  const strongSummary = () => summary({ width: 10, depth: 10, height: 3, sourcePoints: 1000 });

  it('REFUSES the whole restore when the file declares a DIFFERENT EPSG (no geometry under the wrong frame)', async () => {
    const { deps, calls } = makeDeps({ streaming: strongStreaming({ epsg: 32614 }) });
    await importSession(
      asFile(sessionJson({ crs: resolvedCrs({ epsg: 32613 }), scanSummary: strongSummary() })),
      {},
      deps,
    );
    // FIX A: a hard spatial conflict is validated in the preflight now, BEFORE
    // any mutation, so nothing is attached (measurements included) — it is not
    // restored-then-disclosed. The scan-identity gate saw a strong extents match
    // (the summary carried no EPSG); the resolved CRS-code divergence is the
    // conflict, and it refuses rather than realigning geometry onto the wrong
    // frame — the same stance the identity gate takes on a differing summary EPSG.
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    const warn = calls.showToast.mock.calls.map((c) => c[0] as string).find((m) => /conflicts with this scan/.test(m));
    expect(warn).toBeTruthy();
    expect(warn).toMatch(/EPSG:32613/);
    expect(warn).toMatch(/EPSG:32614/);
  });

  it('applies a confirmed user-override session CRS that AGREES with the file, without a toast', async () => {
    const { deps, calls } = makeDeps({ streaming: strongStreaming({ epsg: 32613 }) });
    await importSession(
      asFile(sessionJson({ crs: resolvedCrs({ epsg: 32613, source: 'user-override' }), scanSummary: strongSummary() })),
      {},
      deps,
    );
    expect(calls.setCrsOverride).toHaveBeenCalledTimes(1);
    expect(calls.setCrsOverride.mock.calls[0][0].override).toMatchObject({ epsg: 32613 });
    expect(calls.showToast.mock.calls.every((c) => !/coordinate system/.test(c[0] as string))).toBe(true);
    expect(calls.showToast.mock.calls.every((c) => !/conflicts with this scan/.test(c[0] as string))).toBe(true);
  });

  it('restores a LOCAL session CRS as a persisted local override (C4)', async () => {
    // The file has no declared CRS; the author pinned "Local coordinates". The
    // old `epsg != null` gate dropped this, so the local choice never
    // round-tripped. It must now restore as { epsg: null, kind: 'local' }.
    const { deps, calls } = makeDeps({ streaming: strongStreaming() });
    await importSession(
      asFile(sessionJson({
        crs: resolvedCrs({ kind: 'local', epsg: undefined, linearUnit: 'unknown', name: 'Local coordinates (no CRS)', source: 'user-override' }),
        scanSummary: strongSummary(),
      })),
      {},
      deps,
    );
    expect(calls.setCrsOverride).toHaveBeenCalledTimes(1);
    expect(calls.setCrsOverride.mock.calls[0][0].override).toMatchObject({ epsg: null, kind: 'local' });
  });

  it('keeps the file’s CRS when the session declares none: no override, no conflict', async () => {
    const { deps, calls } = makeDeps({ streaming: strongStreaming({ epsg: 32613 }) });
    await importSession(asFile(sessionJson({ scanSummary: strongSummary() })), {}, deps);
    expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    expect(calls.showToast.mock.calls.every((c) => !/conflicts with this scan/.test(c[0] as string))).toBe(true);
  });

  it('REFUSES the restore on a UNIT mismatch even when the EPSG agrees', async () => {
    const { deps, calls } = makeDeps({ streaming: strongStreaming({ epsg: 32613, linearUnit: 'metre' }) });
    await importSession(
      asFile(sessionJson({ crs: resolvedCrs({ epsg: 32613, linearUnit: 'foot', linearUnitToMetres: 0.3048 }), scanSummary: strongSummary() })),
      {},
      deps,
    );
    // A metre-vs-foot unit divergence silently rescales every distance, and the
    // rebase only translates (never rescales), so the geometry can't be made
    // right — FIX A refuses before attaching it.
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    const warn = calls.showToast.mock.calls.map((c) => c[0] as string).find((m) => /conflicts with this scan/.test(m));
    expect(warn).toMatch(/linear unit/);
    expect(warn).toMatch(/foot/);
  });

  it('REFUSES a Z-up session dropped onto a Y-up scan: no measurements under the wrong frame', async () => {
    // The headline FIX A case. A Y-up mesh format (GLB) is loaded; the session
    // was captured Z-up. Extents match so the identity gate returns strong, so
    // the OLD code rebased and attached the measurements, then fired a toast that
    // under-disclosed (the geometry was already applied). A Z-up→Y-up frame needs
    // a ROTATION to line up, but the rebase only ever translates — so every
    // attached measurement lands silently wrong. FIX A validates the axis in the
    // preflight and refuses the whole restore before any state is touched.
    const { deps, calls } = makeDeps({
      static: {
        name: 'loaded.glb',
        scanId: 'scan-1',
        pointCount: 1000,
        bounds: { min: [0, 0, 0], max: [10, 10, 3] },
        sourceFormat: 'glb',
      },
    });
    await importSession(
      asFile(sessionJson({ upAxis: 'z', scanSummary: { ...strongSummary(), fileName: 'loaded.glb' } })),
      {},
      deps,
    );
    // Nothing spatial is attached — not measurements, not annotations, not views.
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
    expect(calls.loadAnnotations).not.toHaveBeenCalled();
    expect(calls.applyViewState).not.toHaveBeenCalled();
    const warn = calls.showToast.mock.calls.map((c) => c[0] as string).find((m) => /conflicts with this scan/.test(m));
    expect(warn).toBeTruthy();
    expect(warn).toMatch(/up-axis/);
    expect(warn).toMatch(/Y-up/);
    expect(warn).toContain('), so it was not applied. ');
    expect(warn).not.toContain('—');
  });

  it('a fully matching session (axis, unit, CRS agree) restores everything', async () => {
    // The clean-restore path FIX A must leave byte-for-byte intact: no conflict,
    // so the preflight falls through and every piece of state is committed and
    // the CRS override round-trips, exactly as before.
    const { deps, calls } = makeDeps({ streaming: strongStreaming({ epsg: 32613, linearUnit: 'metre' }) });
    await importSession(
      asFile(sessionJson({ upAxis: 'z', crs: resolvedCrs({ epsg: 32613, linearUnit: 'metre' }), scanSummary: strongSummary() })),
      {},
      deps,
    );
    expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
    expect(calls.loadAnnotations).toHaveBeenCalledTimes(1);
    expect(calls.restore).toHaveBeenCalledTimes(1);
    expect(calls.applyViewState).toHaveBeenCalledTimes(1);
    // The session's CRS is the file's own (not a confirmed user choice): nothing to restore.
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    expect(calls.showToast.mock.calls.every((c) => !/conflicts with this scan/.test(c[0] as string))).toBe(true);
  });

  it('restores cleanly when the file’s axis AGREES with the session', async () => {
    // A Z-up survey format (LAS); session Z-up — no axis conflict.
    const { deps, calls } = makeDeps({
      static: {
        name: 'loaded.las',
        scanId: 'scan-1',
        pointCount: 1000,
        bounds: { min: [0, 0, 0], max: [10, 10, 3] },
        sourceFormat: 'las',
      },
    });
    await importSession(asFile(sessionJson({ upAxis: 'z', scanSummary: { ...strongSummary(), fileName: 'loaded.las' } })), {}, deps);
    expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
    expect(calls.showToast.mock.calls.every((c) => !/conflicts with this scan/.test(c[0] as string))).toBe(true);
  });
});

describe('importSession: whole-file byte ceiling (OOM hardening)', () => {
  it('rejects an over-size session file before reading or mutating anything', async () => {
    const { deps, calls } = makeDeps();
    const text = vi.fn(async () => sessionJson());
    const overSize = { size: MAX_SESSION_BYTES + 1, text } as unknown as File;
    await importSession(overSize, {}, deps);
    expect(calls.setDropError).toHaveBeenCalledWith(expect.stringContaining('too large'));
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
    // Rejected on size alone — the file's bytes are never even read.
    expect(text).not.toHaveBeenCalled();
  });

  it('caps a session at 64 MiB and says so, a few times the size of a 20,000-measurement session', async () => {
    expect(MAX_SESSION_BYTES).toBe(64 * 1024 * 1024);
    const { deps, calls } = makeDeps();
    const overSize = { size: 65 * 1024 * 1024, text: vi.fn(async () => '') } as unknown as File;
    await importSession(overSize, {}, deps);
    expect(calls.setDropError).toHaveBeenCalledWith(expect.stringMatching(/too large \(65 MiB; limit 64 MiB\)/));
  });

  it('reads a file just under the ceiling (a 20,000-measurement session is about 7 MB)', async () => {
    const { deps, calls } = makeDeps();
    const okFile = { size: 8 * 1024 * 1024, text: async () => sessionJson() } as unknown as File;
    await importSession(okFile, {}, deps);
    expect(calls.setDropError).not.toHaveBeenCalled();
  });

  it('reads a file whose size is under the ceiling (regression guard)', async () => {
    const { deps, calls } = makeDeps();
    const okFile = { size: 1024, text: async () => sessionJson() } as unknown as File;
    await importSession(okFile, {}, deps);
    expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
    expect(calls.setDropError).not.toHaveBeenCalled();
  });
});

describe('importSession: persisted user CRS override round-trip (FIX 2)', () => {
  const baseCrs = (over: Partial<ResolvedCrs> = {}): ResolvedCrs => ({
    kind: 'projected', name: 'NAD83 / UTM 13N', epsg: 32613,
    linearUnit: 'metre', linearUnitToMetres: 1,
    source: 'las-vlr', confidence: 'high', userConfirmed: true,
    ...over,
  });
  const userOverride = (over: Partial<ResolvedCrs> = {}): ResolvedCrs =>
    baseCrs({ source: 'user-override', userConfirmed: true, ...over });
  // A loaded streaming scan whose extents match strongSummary() → STRONG identity.
  const loaded = (crs?: { epsg?: number; linearUnit?: LinearUnit }): StreamingOpts => ({
    name: 'loaded.laz', sourcePointCount: 1000, dataBounds: [0, 0, 0, 10, 10, 3], crs: crs ?? null,
  });
  const strongSummary = () => summary({ width: 10, depth: 10, height: 3, sourcePoints: 1000 });
  const noConflict = (calls: { showToast: { mock: { calls: unknown[][] } } }) =>
    calls.showToast.mock.calls.every((c) => !/conflicts with this scan/.test(c[0] as string));

  it('Test 1: a confirmed user override on a strong same-scan match restores B over the file A', async () => {
    const { deps, calls } = makeDeps({ streaming: loaded({ epsg: 32614 }) });
    await importSession(asFile(sessionJson({ crs: userOverride({ epsg: 32613 }), scanSummary: strongSummary() })), {}, deps);
    expect(calls.setCrsOverride).toHaveBeenCalledTimes(1);
    expect(calls.setCrsOverride.mock.calls[0][0].override).toMatchObject({ epsg: 32613, kind: 'projected' });
    expect(calls.loadMeasurements).toHaveBeenCalled();
    expect(noConflict(calls)).toBe(true);
  });

  it('Test 2: a CRS difference without an explicit confirmed override keeps the hard refusal', async () => {
    const { deps, calls } = makeDeps({ streaming: loaded({ epsg: 32614 }) });
    await importSession(asFile(sessionJson({ crs: userOverride({ epsg: 32613, userConfirmed: false }), scanSummary: strongSummary() })), {}, deps);
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
    expect(noConflict(calls)).toBe(false);
  });

  it('Test 3: a persisted override never bypasses scan identity (different scan refused)', async () => {
    const { deps, calls } = makeDeps({ streaming: loaded({ epsg: 32614 }) });
    await importSession(asFile(sessionJson({ crs: userOverride({ epsg: 32613 }), scanSummary: summary({ width: 500, depth: 500, height: 200, sourcePoints: 9_000_000 }) })), {}, deps);
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
  });

  it('Test 4: a partial match with Apply anyway does not gain the strong-override exception', async () => {
    const { deps, calls } = makeDeps({ streaming: { ...loaded({ epsg: 32614 }), sourcePointCount: 2000 } });
    await importSession(asFile(sessionJson({ crs: userOverride({ epsg: 32613 }), scanSummary: strongSummary() })), { skipScanConfirm: true }, deps);
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
  });

  it('Test 5: an up-axis conflict still refuses even with a valid persisted override', async () => {
    // A Y-up mesh format (glb); the session claims Z-up — a real axis conflict a
    // CRS picker can never resolve. Streaming carries no declared axis, so this
    // case needs a static, format-typed scan.
    const { deps, calls } = makeDeps({
      static: { name: 'loaded.glb', scanId: 'scan-1', pointCount: 1000, bounds: { min: [0, 0, 0], max: [10, 10, 3] }, sourceFormat: 'glb', crs: { epsg: 32614 } },
    });
    await importSession(asFile(sessionJson({ upAxis: 'z', crs: userOverride({ epsg: 32613 }), scanSummary: { ...strongSummary(), fileName: 'loaded.glb' } })), {}, deps);
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    expect(noConflict(calls)).toBe(false);
  });

  it('Test 6: a horizontal-unit difference that belongs to the override restores', async () => {
    const { deps, calls } = makeDeps({ streaming: loaded({ epsg: 32614, linearUnit: 'metre' }) });
    await importSession(asFile(sessionJson({ crs: userOverride({ epsg: 2225, linearUnit: 'us-survey-foot', name: 'State Plane (ft)' }), scanSummary: strongSummary() })), {}, deps);
    expect(calls.setCrsOverride).toHaveBeenCalledTimes(1);
    expect(calls.setCrsOverride.mock.calls[0][0].override).toMatchObject({ epsg: 2225 });
  });

  it('Test 7: a persisted Local override restores without resurrecting the source CRS', async () => {
    const { deps, calls } = makeDeps({ streaming: loaded({ epsg: 32614 }) });
    await importSession(asFile(sessionJson({ crs: userOverride({ kind: 'local', epsg: undefined, linearUnit: 'unknown', name: 'Local coordinates (no CRS)' }), scanSummary: strongSummary() })), {}, deps);
    expect(calls.setCrsOverride).toHaveBeenCalledTimes(1);
    expect(calls.setCrsOverride.mock.calls[0][0].override).toMatchObject({ epsg: null, kind: 'local' });
  });

  it('Test 8: streaming restore supplies the source detected CRS to setCrsOverride, not undefined', async () => {
    const { deps, calls } = makeDeps({ streaming: loaded({ epsg: 32614 }) });
    await importSession(asFile(sessionJson({ crs: userOverride({ epsg: 32613 }), scanSummary: strongSummary() })), {}, deps);
    expect(calls.setCrsOverride).toHaveBeenCalledTimes(1);
    const detected = calls.setCrsOverride.mock.calls[0][0].detected as { epsg?: number } | undefined;
    expect(detected).toBeDefined();
    expect(detected?.epsg).toBe(32614);
  });

  it('Test 9: a confirmed override whose EPSG is out of range is not restored', async () => {
    const { deps, calls } = makeDeps({ streaming: loaded() });
    await importSession(asFile(sessionJson({ crs: userOverride({ epsg: 163684 }), scanSummary: strongSummary() })), {}, deps);
    expect(calls.loadMeasurements).toHaveBeenCalled();
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
  });

  describe('a CRS the session names but the user did not confirm', () => {
    const foot = (over: Partial<ResolvedCrs> = {}): ResolvedCrs =>
      baseCrs({ epsg: 2225, name: 'NAD83 / California zone 1 (ftUS)', linearUnit: 'us-survey-foot', linearUnitToMetres: 0.3048006096012192, ...over });

    it('does not apply a file-derived CRS (source las-vlr) to a scan that declares none', async () => {
      const { deps, calls } = makeDeps({ streaming: loaded() });
      await importSession(asFile(sessionJson({ crs: foot({ source: 'las-vlr', userConfirmed: true }), scanSummary: strongSummary() })), {}, deps);
      expect(calls.loadMeasurements).toHaveBeenCalled();
      expect(calls.setCrsOverride).not.toHaveBeenCalled();
    });

    it('does not apply a user-override record the author never confirmed', async () => {
      const { deps, calls } = makeDeps({ streaming: loaded() });
      await importSession(asFile(sessionJson({ crs: foot({ source: 'user-override', userConfirmed: false }), scanSummary: strongSummary() })), {}, deps);
      expect(calls.setCrsOverride).not.toHaveBeenCalled();
    });

    it('applies a confirmed override for this session only and names the CRS and unit in a toast', async () => {
      const { deps, calls } = makeDeps({ streaming: loaded() });
      calls.setCrsOverride.mockReturnValueOnce(foot({ source: 'user-override' }));
      await importSession(asFile(sessionJson({ crs: foot({ source: 'user-override', userConfirmed: true }), scanSummary: strongSummary() })), {}, deps);
      expect(calls.setCrsOverride).toHaveBeenCalledTimes(1);
      const arg = calls.setCrsOverride.mock.calls[0][0];
      expect(arg.override).toMatchObject({ epsg: 2225, kind: 'projected' });
      expect(arg.persist).toBe(false);
      const toast = calls.showToast.mock.calls.map((c) => c[0] as string).find((m) => /coordinate system/.test(m));
      expect(toast).toContain('NAD83 / California zone 1 (ftUS)');
      expect(toast).toContain('US survey feet');
    });

    it('names the CRS the service applied, not the one the file claims', async () => {
      const { deps, calls } = makeDeps({ streaming: loaded() });
      // The file claims US survey feet; the service resolved metres.
      calls.setCrsOverride.mockReturnValueOnce(baseCrs({ epsg: 2225, name: 'EPSG:2225', source: 'user-override' }));
      await importSession(asFile(sessionJson({ crs: foot({ source: 'user-override', userConfirmed: true }), scanSummary: strongSummary() })), {}, deps);
      const toast = calls.showToast.mock.calls.map((c) => c[0] as string).find((m) => /coordinate system/.test(m));
      expect(toast).toContain('EPSG:2225 (metres)');
      expect(toast).not.toContain('US survey feet');
    });

    it('says nothing about a coordinate system when the service applied none', async () => {
      const { deps, calls } = makeDeps({ streaming: loaded() });
      calls.setCrsOverride.mockReturnValueOnce(null);
      await importSession(asFile(sessionJson({ crs: foot({ source: 'user-override', userConfirmed: true }), scanSummary: strongSummary() })), {}, deps);
      expect(calls.showToast.mock.calls.every((c) => !/coordinate system/.test(c[0] as string))).toBe(true);
    });

    it('caps a long CRS name in the notice', async () => {
      const { deps, calls } = makeDeps({ streaming: loaded() });
      calls.setCrsOverride.mockReturnValueOnce(foot({ source: 'user-override', name: 'N'.repeat(5000) }));
      await importSession(asFile(sessionJson({ crs: foot({ source: 'user-override', userConfirmed: true }), scanSummary: strongSummary() })), {}, deps);
      const toast = calls.showToast.mock.calls.map((c) => c[0] as string).find((m) => /coordinate system/.test(m))!;
      expect(toast.length).toBeLessThan(600);
    });

    it('discloses a local choice over a file that declares a unit but no EPSG', async () => {
      const { deps, calls } = makeDeps({ streaming: loaded({ linearUnit: 'foot' }) });
      await importSession(asFile(sessionJson({
        crs: userOverride({ kind: 'local', epsg: undefined, linearUnit: 'unknown', name: 'Local coordinates (no CRS)' }),
        scanSummary: strongSummary(),
      })), {}, deps);
      const toast = calls.showToast.mock.calls.map((c) => c[0] as string).find((m) => /coordinate system/.test(m));
      expect(toast).toMatch(/Local coordinates \(no CRS\) \(no EPSG code; linear unit not declared\)/);
    });

    it('keeps the override on this device only when the user chooses Keep', async () => {
      const { deps, calls } = makeDeps({ streaming: loaded() });
      await importSession(asFile(sessionJson({ crs: foot({ source: 'user-override', userConfirmed: true }), scanSummary: strongSummary() })), {}, deps);
      const keep = calls.showToast.mock.calls.find((c) => /coordinate system/.test(c[0] as string))?.[1] as { label: string; onClick: () => void };
      expect(keep.label).toBe('Keep');
      expect(calls.setCrsOverride).toHaveBeenCalledTimes(1);
      keep.onClick();
      expect(calls.setCrsOverride).toHaveBeenCalledTimes(2);
      expect(calls.setCrsOverride.mock.calls[1][0].persist).toBe(true);
    });
  });

  // A CRS a catalogue entry supplied is catalogue metadata, not the user's choice.
  const catalogueCrs = (over: Partial<ResolvedCrs> = {}): ResolvedCrs =>
    baseCrs({ epsg: 26913, name: 'NAD83 / UTM zone 13N', source: 'catalog-tile', assertedBy: 'Planetary Computer STAC', confidence: 'medium', userConfirmed: false, ...over });

  it('Test 9: a catalogue-sourced session CRS that differs from the file is refused like any other', async () => {
    const { deps, calls } = makeDeps({ streaming: loaded({ epsg: 6342 }) });
    await importSession(asFile(sessionJson({ crs: catalogueCrs(), scanSummary: strongSummary() })), {}, deps);
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
    expect(noConflict(calls)).toBe(false);
  });

  it('Test 10: a catalogue-sourced session CRS is not restored as a user override', async () => {
    const { deps, calls } = makeDeps({ streaming: loaded() });
    await importSession(asFile(sessionJson({ crs: catalogueCrs(), scanSummary: strongSummary() })), {}, deps);
    expect(calls.loadMeasurements).toHaveBeenCalled();
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    expect(noConflict(calls)).toBe(true);
  });
});

describe('importSession: a committed restore survives a disclosure that cannot load', () => {
  // The manifest disclosure is explicitly allowed to be absent: an absent,
  // legacy or tampered manifest still restores every measurement. It is loaded
  // from a lazy chunk AFTER the restore has been committed, so a chunk that
  // will not load rejected into the outer catch and reported "Could not import
  // the session" over a session that was already in place.

  it('restores the session and reports no error when the chunk rejects', async () => {
    const mod = await import('../src/lazyChunks');
    const spy = vi
      .spyOn(mod, 'loadVerifySessionManifest')
      .mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'));
    try {
      const { deps, calls } = makeDeps();
      const file = { size: 1024, text: async () => sessionJson() } as unknown as File;

      await importSession(file, {}, deps);

      expect(calls.loadMeasurements).toHaveBeenCalledTimes(1);
      expect(calls.setDropError).not.toHaveBeenCalled();
      expect(calls.showToast).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('importSession: a scan opened into an empty scene mid-import', () => {
  it('matches the session against that scan instead of attaching it verbatim', async () => {
    const mod = await import('../src/lazyChunks');
    const { deps, calls } = makeDeps();
    // The scene starts empty; a scan unrelated to the session (far larger
    // extents) opens while the ownership chunk is loading.
    const scanB = {
      name: 'other.laz',
      pointCount: 1000,
      bounds: () => ({ min: [0, 0, 0] as const, max: [500, 500, 50] as const }),
      sourceFormat: 'laz',
      metadata: { crs: null },
    };
    let opened = false;
    const viewer = deps.getViewer() as unknown as Record<string, unknown>;
    viewer.clouds = () => (opened ? ['b'] : []);
    viewer.getCloud = (id: string) => (opened && id === 'b' ? scanB : undefined);
    deps.getActiveScanId = () => (opened ? 'b' : null);
    deps.getActiveCloud = () => (opened ? scanB : null) as unknown as ReturnType<SessionIoDeps['getActiveCloud']>;
    const real = mod.loadSessionOwnership;
    const spy = vi.spyOn(mod, 'loadSessionOwnership').mockImplementationOnce(async () => {
      const m = await real();
      opened = true;
      return m;
    });
    try {
      await importSession(asFile(sessionJson({ scanSummary: summary() })), {}, deps);
    } finally {
      spy.mockRestore();
    }
    expect(calls.loadMeasurements).not.toHaveBeenCalled();
    expect(calls.setCrsOverride).not.toHaveBeenCalled();
    expect(calls.showToast).toHaveBeenCalledWith(expect.stringContaining('different scan'));
  });
});
