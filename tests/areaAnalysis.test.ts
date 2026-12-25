/**
 * areaAnalysis.test.ts
 *
 * "Analyse this area": when it is offered and the sentence given when it is
 * not, what the runner does with the read, and that cancelling or failing
 * leaves the previous result on the panel.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { planArea, planImportedArea, areaProgressText, areaRunFrom, readPlannedArea, type AreaPlan, type ImportRefusal } from '../src/app/areaAnalysis';
import { boundaryText, lonLatOf, readBoundary, type Outline } from './helpers/boundaryGeoJson';
import { isWgs84Datum, projectBoundary } from '../src/app/importedBoundary';
import { EDGE_TEST_CEILING } from '../src/model/planEdgeIndex';
import { AREA_CORE_GONE, createTerrainAnalysisRunner, deriveCoreParams } from '../src/app/terrainAnalysisRunner';
import { RETIRED_SCAN_OWNER } from '../src/app/measurementOwnership';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { analysedBasisLine, assessmentOnBasis, isSampledBasis, readinessOnBasis, type AnalysedArea, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { contourStudioPrerequisitesFromResult } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { evaluateContourStudioLaunchState } from '../src/terrain/contourStudio/contourStudioLaunchState';
import { buildExportProvenance, provenanceJson, provenanceLines } from '../src/terrain/export/exportProvenance';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { paramsKey } from '../src/terrain/contour/terrainCoreCache';
import { bindSource } from '../src/model/sourceCredit';
import { analysisInputsOf } from '../src/io/streamedClouds';
import type { Measurement } from '../src/render/measure/types';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { POLYGON, buildStockpileCopc, rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';

const UTM = { kind: 'projected', name: 'UTM 13N', epsg: 32613, linearUnitToMetres: 1, linearUnitKnown: true, linearUnit: 'metre' };
const crsOf = (c: unknown) => ({ crsRevision: () => 0, current: () => c, context: () => spatialContextFrom(c as never) }) as never;

async function scene() {
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource((await buildStockpileCopc()).buffer), 's.copc.laz');
  const [ox, oy] = cloud.renderOrigin;
  const m = { id: 'm1', kind: 'area', name: 'Polygon 1', closed: true, points: POLYGON.map(([x, y]) => [x - ox, y - oy, 0]) } as unknown as Measurement;
  const viewer = { streamingCloud: cloud, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] } as never;
  return { cloud, m, viewer };
}

describe('where the action is offered', () => {
  it('plans a closed polygon on a lone projected COPC scan, in source coordinates', async () => {
    const { m, viewer, cloud } = await scene();
    const plan = planArea(m, viewer, crsOf(UTM)) as AreaPlan;
    expect(plan.cloud).toBe(cloud);
    expect(plan.ring.map((v) => v.map((c) => c.toFixed(3)))).toEqual(POLYGON.map((v) => v.map((c) => c.toFixed(3))));
  });

  it('says why otherwise', async () => {
    const { m, viewer } = await scene();
    const why = (mm: unknown, v: object = {}, c: unknown = UTM): string =>
      (planArea(mm as Measurement, { ...(viewer as object), ...v } as never, crsOf(c)) as { refusal: string }).refusal;
    expect(why(undefined)).toMatch(/Only an area/);
    expect(why({ ...m, kind: 'volume' })).toMatch(/Only an area/);
    expect(why({ ...m, closed: false })).toMatch(/Close the polygon/);
    expect(why(m, { streamingCloud: null })).toMatch(/open COPC/);
    expect(why(m, { streamingCloud: { kind: 'ept' } })).toMatch(/EPT is not supported/);
    expect(why(m, { clouds: () => ['a'] })).toMatch(/Another scan/);
    expect(why({ ...m, owner: { layerId: RETIRED_SCAN_OWNER, frame: 'project' } })).toMatch(/no longer open/);
    expect(why(m, {}, { ...UTM, kind: 'geographic' })).toMatch(/projected coordinate system/);
    expect(why(m, {}, null)).toMatch(/projected coordinate system/);
    expect(why(m, {}, { ...UTM, linearUnitKnown: false, linearUnit: 'unknown' })).toMatch(/length unit/);
    expect(why(m, {}, { ...UTM, epsg: 3857, name: 'WGS 84 / Pseudo-Mercator' })).toMatch(/not ground distances/);
    expect(why(m, {}, { ...UTM, epsg: 3395, name: 'WGS 84 / World Mercator' })).toMatch(/not ground distances/);
    const p = m.points;
    expect(why({ ...m, points: [p[0], p[2], p[1], p[4]] })).toMatch(/crosses itself/);
    expect(why({ ...m, points: [p[0], [p[0][0], p[0][1], 9], [p[0][0] + 1, p[0][1], 9]] })).toMatch(/cannot be used/);
  });
});

// The Layers-panel list is DOM; the layer record is what these tests read.
vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));

const panelOf = () => {
  const calls: string[] = [];
  const state: { result: AnalyseContoursResult | null; status: string; stale: string | null; frame: { analysedBasis?: AnalysedBasis; coverage?: string; streaming?: boolean } | null } = { result: null, status: '', stale: null, frame: null };
  return {
    calls, state,
    panel: {
      isVisible: () => true,
      setBusy: (b: boolean) => { calls.push(`busy ${b}`); },
      setStatus: (t: string) => { state.status = t; },
      update: (r: AnalyseContoursResult | null) => { calls.push('update'); state.result = r; state.stale = null; },
      resultRef: () => (state.result ? { result: state.result } : null),
      setStaleNotice: (t: string | null) => { state.stale = t; },
      setContourFrame: (f: never) => { state.frame = f; },
      setDerivedLayersList: () => {}, setContourLayerControls: () => {},
    } as never,
  };
};

const COARSE = { cellSizeM: 2 };
async function readyRun(signal = new AbortController().signal, spoil = false, credit = false) {
  const { cloud, m, viewer } = await scene();
  if (credit) bindSource(cloud, 'https://example.test/a', [{ requiredCredit: 'Credit for the survey', provider: 'P', survey: 'S', tile: null, period: null, source: 'https://example.test/a', terms: 'open', termsUrl: null }]);
  if (spoil) {
    const orig = cloud.source.readNodeChunk.bind(cloud.source);
    cloud.source.readNodeChunk = (n, s) => (n.id === '2-1-1-0' ? Promise.reject(new Error('offline')) : orig(n, s));
  }
  const plan = planArea(m, viewer, crsOf(UTM)) as AreaPlan;
  const read = await readPlannedArea(plan);
  const run = areaRunFrom(plan, read, crsOf(UTM), signal);
  return { cloud, run: { ...run, coreParams: { ...run.coreParams, ...COARSE } } };
}

/** What the app can change under a landed result. */
const live = { activeId: 'stream-1' as string | null, crsRevision: 0 };

function runnerFor(cloud: StreamingPointCloud, panel: never, gather: ReturnType<typeof vi.fn> = vi.fn(() => null), viewerExtra: object = {}) {
  const onResult = vi.fn();
  const runner = createTerrainAnalysisRunner({
    getViewer: () => ({
      gatherTerrainPositions: gather, clouds: () => [], getCloud: () => null, layerProjectOffset: () => null,
      streamingCloud: cloud, terrainGatherDecline: 'display gather', ...viewerExtra,
    }) as never,
    getAnalysePanel: () => panel, getActiveId: () => live.activeId,
    crsService: { ...(crsOf(UTM) as object), crsRevision: () => live.crsRevision } as never, onResult,
    getScanFacts: () => ({ kind: 'streaming', coverage: 'resident-only', crs: UTM, pointCount: cloud.sourcePointCount, hasRgb: false, hasIntensity: true,
      hasGpsTime: true, hasReturnNumber: true, hasPointSourceId: true, classification: 'none', groundClassified: false, hasBuildingClass: false }) as never,
  });
  return { runner, gather, onResult };
}

describe('the run', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  beforeEach(() => { Object.assign(live, { activeId: 'stream-1', crsRevision: 0 }); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

  it('lands on the panel with its basis, without a display gather, and an interval pick and an export keep it', async () => {
    const { cloud, run } = await readyRun();
    const { panel, state, calls } = panelOf();
    const { runner, gather, onResult } = runnerFor(cloud, panel);
    expect(await runner.runArea(run)).toBe(true);
    expect(gather).not.toHaveBeenCalled();
    expect(state.status).toContain(`Read from the source inside Polygon 1: ${run.basis.pointsInside.toLocaleString('en-US')} points, ${run.basis.pointsUsed.toLocaleString('en-US')} used`);
    expect(state.frame?.analysedBasis?.area).toBe(run.basis);
    expect(state.frame?.coverage).toBe('sampled');
    expect(state.frame?.streaming).toBe(false);
    expect(state.result?.drawnArea).toBe(true);
    expect(state.result?.dtm.coverageMode).toBe('full');
    expect(state.result?.dtm.originH1).toBeCloseTo(run.basis.gridOrigin[0] - cloud.renderOrigin[0], 4);
    expect(analysisInputsOf(state.result!)).toEqual({ files: [], streamed: true });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(calls).not.toContain('busy true'); // the previous result's cards stay up while it runs

    const dtm = state.result!.dtm;
    await runner.run(1);
    expect(gather).not.toHaveBeenCalled();
    expect(state.result!.dtm).toBe(dtm);
    expect(state.result!.drawnArea).toBe(true);
    expect(state.status).toContain('Read from the source inside Polygon 1');
    const exported = await runner.buildResultForExport({ intervalM: 0.5, shapeStyle: 'crisp' });
    expect(exported.dtm).toBe(dtm);
    expect(exported.drawnArea).toBe(true);
    expect(gather).not.toHaveBeenCalled();
    // A whole-scan run is still the Run button's.
    await runner.run();
    expect(gather).toHaveBeenCalledTimes(1);
  });

  it('a line of sight does not call a complete read a sample, and withholds clear from an incomplete one', async () => {
    const { readSightline } = await import('../src/app/profileSightline');
    const { traceVisibility } = await import('../src/terrain/profileVisibility');
    for (const complete of [true, false]) {
      const { cloud, run } = await readyRun();
      const { panel, state } = panelOf();
      const read = complete ? run : { ...run, basis: { ...run.basis, complete: false } };
      expect(await runnerFor(cloud, panel).runner.runArea(read)).toBe(true);
      const { dtm } = state.result!;
      const at = (f: number): [number, number, number] => [dtm.originH1 + dtm.cols * dtm.cellSizeM * f, dtm.originH2 + dtm.rows * dtm.cellSizeM * 0.5, 0];
      const answer = await readSightline(
        { profile: () => ({ a: at(0.45), b: at(0.55), corridorWidth: 1 }), terrain: () => ({ result: state.result!, basis: state.frame!.analysedBasis }), crs: () => ({ ...UTM, isGeographic: false, verticalUnitToMetres: 1 }), heightDatum: () => 0 } as never,
        'p', { observerOffsetM: 200, targetOffsetM: 200, observerSurface: 'top', targetSurface: 'top', obstruction: 'top' }, new AbortController().signal, (r) => Promise.resolve(traceVisibility(r)),
      );
      if (!answer || 'refusal' in answer) throw new Error(answer?.refusal ?? 'cancelled');
      expect(answer.sightline.limit).toBe(complete ? null : 'part of the drawn area could not be read from the file');
      expect(answer.sightline.trace.status).toBe(complete ? 'clear' : 'unknown');
    }
  });

  it('an incomplete read says so on screen, in the warnings and in the basis', async () => {
    const { cloud, run } = await readyRun(undefined, true);
    const { panel, state } = panelOf();
    expect(await runnerFor(cloud, panel).runner.runArea(run)).toBe(true);
    const want = /Incomplete area read: \d+ of \d+ nodes read \(node 2-1-1-0 could not be read: offline\)/;
    expect(state.status).toMatch(want);
    expect(state.result!.warnings.join('\n')).toMatch(want);
    expect(analysedBasisLine(state.frame!.analysedBasis)).toMatch(want);
    expect(state.result!.dtm.coverageMode).toBe('sampled');
  });

  it('cancelling leaves the previous result', async () => {
    const first = await readyRun();
    const { panel, state, calls } = panelOf();
    const { runner } = runnerFor(first.cloud, panel);
    await runner.runArea(first.run);
    const before = { ...state };
    const controller = new AbortController();
    const second = await readyRun(controller.signal);
    const pending = runner.runArea(second.run);
    controller.abort();
    expect(await pending).toBe(false);
    expect(state).toEqual(before);
    expect(calls.filter((c) => c === 'update')).toHaveLength(1);
    // And its core is still the one an export is built from.
    expect((await runner.buildResultForExport({ intervalM: 1, shapeStyle: 'crisp' })).dtm).toBe(before.result!.dtm);
  });
});

/** The display's own points, which must never stand in for the area's. */
const displayGather = () => vi.fn(() => {
  const positions = new Float32Array(30 * 30 * 3);
  for (let i = 0; i < 900; i++) positions.set([i % 30, Math.floor(i / 30), Math.sin(i)], i * 3);
  return { positions, groundIsDerived: true, residentOnly: true, sampled: false, totalPoints: 900, sourceUpAxis: 'z', withheldExcluded: true, withheldExcludedCount: 0 };
});

describe('once the area core is gone', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  beforeEach(() => { Object.assign(live, { activeId: 'stream-1', crsRevision: 0 }); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

  type Runner = ReturnType<typeof runnerFor>['runner'];
  const CHANGES: ReadonlyArray<readonly [string, (r: Runner, s: ReturnType<typeof panelOf>['state']) => void]> = [
    ['clearing the terrain cache', (r) => r.abortAndClearCache()],
    ['a CRS change', () => { live.crsRevision = 1; }],
    ['a layer switch', () => { live.activeId = 'scan-2'; }],
    ['a closed scan, with another opened', (r, s) => { r.abortAndClearCache(); s.result = null; live.activeId = 'stream-2'; }],
  ];
  for (const [what, change] of CHANGES) {
    it(`${what}: an interval pick and an export refuse, and only a whole-scan run moves on`, async () => {
      const { cloud, run } = await readyRun();
      const { panel, state, calls } = panelOf();
      const { runner, gather } = runnerFor(cloud, panel, displayGather());
      expect(await runner.runArea(run)).toBe(true);
      change(runner, state);
      const before = { result: state.result, status: state.status, frame: state.frame };
      const updates = calls.length;

      await runner.run(1);
      expect(gather).not.toHaveBeenCalled();
      expect(calls.length).toBe(updates);
      expect(state.result).toBe(before.result);
      expect(state.frame).toBe(before.frame);
      if (before.result) {
        expect(state.stale).toBe(AREA_CORE_GONE);
        expect(state.status).toBe(before.status);
      } else expect(state.status).toBe(AREA_CORE_GONE);

      state.stale = null;
      state.status = before.status;
      await expect(runner.buildResultForExport({ intervalM: 0.5, shapeStyle: 'crisp' })).rejects.toThrow(AREA_CORE_GONE);
      await expect(runner.buildResultAtInterval(0.5)).rejects.toThrow(AREA_CORE_GONE);
      expect(gather).not.toHaveBeenCalled();
      expect(state.result).toBe(before.result);
      expect(before.result ? state.stale : state.status).toBe(AREA_CORE_GONE);

      // The Run button is a deliberate whole-scan run, and the next pick follows it.
      await runner.run();
      expect(gather).toHaveBeenCalledTimes(1);
      expect(state.result?.drawnArea).toBeUndefined();
      await runner.run(1);
      expect(gather).toHaveBeenCalledTimes(2);
    });
  }

  for (const [what, change] of CHANGES) {
    for (const path of ['interval pick', 'export'] as const) {
      it(`${what} while an ${path} is under way refuses too`, async () => {
        const { cloud, run } = await readyRun();
        const { panel, state } = panelOf();
        const { runner, gather } = runnerFor(cloud, panel, displayGather());
        await runner.runArea(run);
        const result = state.result;
        const pending = path === 'export' ? runner.buildResultForExport({ intervalM: 0.5, shapeStyle: 'crisp' }) : runner.run(1);
        change(runner, state);
        if (path === 'export') await expect(pending).rejects.toThrow(AREA_CORE_GONE);
        else await pending;
        expect(gather).not.toHaveBeenCalled();
        expect(state.result === result || state.result === null).toBe(true);
        expect(state.stale ?? state.status).toBe(AREA_CORE_GONE);
      });
    }
  }

  it('a class edit on a scan the area did not read: an interval pick and an export go ahead on the area', async () => {
    const { cloud, run } = await readyRun();
    const { panel, state } = panelOf();
    const { runner, gather } = runnerFor(cloud, panel, displayGather());
    expect(await runner.runArea(run)).toBe(true);
    const dtm = state.result!.dtm;
    runner.abortAndClearCache({ keepResult: true, editedScan: 'scan-2' });

    await runner.run(1);
    expect(gather).not.toHaveBeenCalled();
    expect(state.stale ?? null).toBeNull();
    expect(state.result!.dtm).toBe(dtm);
    expect(state.result!.drawnArea).toBe(true);
    const exported = await runner.buildResultForExport({ intervalM: 0.5, shapeStyle: 'crisp' });
    expect(exported.dtm).toBe(dtm);
    expect(exported.drawnArea).toBe(true);
    expect(gather).not.toHaveBeenCalled();
  });

  it('a whole-scan run that does not land leaves the area protected', async () => {
    const { cloud, run } = await readyRun();
    const { panel, state } = panelOf();
    const { runner, gather } = runnerFor(cloud, panel); // gathers nothing
    await runner.runArea(run);
    runner.abortAndClearCache();
    await runner.run();
    expect(gather).toHaveBeenCalledTimes(1);
    await runner.run(1);
    expect(gather).toHaveBeenCalledTimes(1);
    expect(state.stale).toBe(AREA_CORE_GONE);
  });
});

describe('a contour layer drawn from an area', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  it('records sampled coverage although the grid is full', async () => {
    Object.assign(live, { activeId: 'stream-1', crsRevision: 0 });
    const { cloud, run } = await readyRun();
    const { panel, state } = panelOf();
    const { runner } = runnerFor(cloud, panel, undefined, {
      getCloud: () => ({ sourceFormat: 'las', sourceOrigin: [0, 0, 0], bounds: () => ({ min: [0, 0, 0], max: [9, 9, 9] }) }),
      streamingCloud: null,
      derivedLayerHost: () => ({ add: () => {}, remove: () => {}, requestFrame: () => {} }),
    });
    await runner.runArea(run);
    expect(state.result?.dtm.coverageMode).toBe('full');
    await vi.waitFor(() => expect(runner.getContourLayers()?.layerFor('stream-1')).toBeTruthy(), { timeout: 20_000 });
    expect(runner.getContourLayers()!.layerFor('stream-1')!.coverage).toBe('sampled');
  });
});

describe('the basis every export prints', () => {
  const area: AnalysedArea = {
    name: 'Polygon 1', polygon: POLYGON, pointsInside: 12_345, pointsUsed: 12_300, withheldExcluded: 45, excludedClasses: [3, 7],
    edgeTolerance: 0.0005, gridOrigin: [0, 0], cellSize: 0.25, nodesRequired: 4, nodesRead: 4, marginPoints: 700, marginCells: 40, marginDistance: 10, source: { name: 's.copc.laz', digest: null, pointCount: 99_000 }, bounds: [0, 0, 9, 9], pastSource: false, complete: true, problems: [],
  };
  const basis: AnalysedBasis = { analysedPointCount: 12_300, declaredPointCount: 12_300, coverage: 'full', loadStride: null, area };

  it('states the points inside and the points used apart, and claims no whole dataset', () => {
    expect(analysedBasisLine(basis)).toBe('Read from the source inside Polygon 1: 12,345 points, 12,300 used, 45 Withheld left out; '
      + 'points on the polygon edge included; classes 3, 7 excluded before ground filtering; 700 points in a 40-cell margin used for ground filtering and gap filling, not reported; whole-dataset support not claimed');
    expect(analysedBasisLine({ ...basis, area: { ...area, pastSource: true } })).toMatch(/Polygon 1 reaches past this scan; only this COPC file was read/);
    expect(isSampledBasis(basis)).toBe(true);
    expect(readinessOnBasis('Ready', '', basis, 'full')).toEqual({ tier: 'Preview', reason: expect.stringMatching(/Only the drawn area/) });
    expect(assessmentOnBasis({ exportReadiness: 'Ready', exportReason: '' }, basis, 'full')).toMatchObject({ deliverableNote: expect.stringMatching(/^drawn area only/) });
  });

  it('Contour Studio caps it as a drawn area, not as a sample', () => {
    const result = { cellStatusTally: { total: 10, empty: 0, measured: 10, interpolated: 0, lowConfidence: 0, edgeRisk: 0 }, quality: { readiness: 'ready' }, gate: { recommendedM: 1 } } as never;
    const st = evaluateContourStudioLaunchState(contourStudioPrerequisitesFromResult(result, {
      streaming: false, coverage: 'sampled', analysedBasis: basis, crsProjected: true, verticalUnitsKnown: true, precision: null,
    } as never));
    expect(st.status).toBe('exploratory');
    expect((st as unknown as { reasons: string[] }).reasons).toEqual([expect.stringMatching(/Only the drawn area was read/)]);
  });
});

describe('the report and the exports', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  it('carry the basis, the polygon, the grid and an incomplete read', async () => {
    const { cloud, run } = await readyRun(undefined, true);
    const { panel, state } = panelOf();
    await runnerFor(cloud, panel).runner.runArea(run);
    const analysedBasis = state.frame!.analysedBasis!;
    const opts = { generatedAt: new Date(0), basename: 's', analysedBasis } as never;
    const provenance = buildExportProvenance(state.result!, opts);
    expect(provenance.analysedBasisLine).toContain('Incomplete area read');
    expect(provenanceLines(provenance).join('\n')).toContain('Read from the source inside Polygon 1');
    const json = JSON.parse(JSON.stringify(provenanceJson(provenance))) as { analysedBasis: AnalysedBasis };
    expect(json.analysedBasis.area?.polygon).toEqual(run.basis.polygon);
    expect(json.analysedBasis.area?.gridOrigin).toEqual(run.basis.gridOrigin);
    expect(json.analysedBasis.area?.excludedClasses).toEqual([3, 4, 5, 6, 7, 18]);
    expect(json.analysedBasis.area?.complete).toBe(false);
    expect(json.analysedBasis.area?.source).toEqual({ name: cloud.name, digest: cloud.source.sourceDigest, pointCount: cloud.sourcePointCount });
    expect(cloud.source.sourceDigest).toMatch(/^olvsrc1-copc:/);
    expect(json.analysedBasis.area?.bounds).toEqual(run.basis.bounds);
    expect(json.analysedBasis.area?.marginPoints).toBeGreaterThan(0);
    expect(json.analysedBasis.area?.pastSource).toBe(false);
    expect((json.analysedBasis.area as unknown as Record<string, unknown>).cellSize).toBe(run.basis.cellSize);
    expect(JSON.stringify(buildTerrainReportContent(state.result!, opts))).toContain('Incomplete area read');
  });
});

describe('the source credit of an area result', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  it('is the one of the scan the area was read from', async () => {
    const { cloud, run } = await readyRun(undefined, false, true);
    const { panel, state } = panelOf();
    await runnerFor(cloud, panel).runner.runArea(run);
    // The scan may be closed by then: the record travels with the result, not with its name.
    const p = buildExportProvenance(state.result!, { generatedAt: new Date(0), basename: 'renamed', analysedBasis: state.frame!.analysedBasis } as never);
    expect(p.sourceCredit).toContain('Credit for the survey');
    expect(p.analysedBasisLine).toContain('inside Polygon 1');
  });
});

describe('settings', () => {
  it('the fixed grid extent is part of the core key, and the progress line counts nodes and points', () => {
    const p = { cellSizeM: 1 };
    const key = paramsKey({ ...p, gridExtent: { minH1: 0, minH2: 0, maxH1: 1, maxH2: 1 } });
    expect(key).not.toBe(paramsKey(p));
    expect(key).not.toBe(paramsKey({ ...p, gridExtent: { minH1: 0, minH2: 0, maxH1: 2, maxH2: 1 } }));
    expect(areaProgressText('Polygon 1', { phase: 'points', done: 2, total: 5, inside: 1234 })).toBe('Reading Polygon 1 from the source: 2 of 5 nodes, 1,234 points inside.');
  });

  it('takes every frame fact from the same derivation the whole-scan analysis uses', async () => {
    const { run } = await readyRun();
    const foot = { ...UTM, linearUnit: 'us-survey-foot', linearUnitToMetres: 0.3048006096 };
    const { cloud, m, viewer } = await scene();
    const plan = planArea(m, viewer, crsOf(foot)) as AreaPlan;
    const read = await readPlannedArea(plan);
    const footRun = areaRunFrom(plan, read, crsOf(foot), new AbortController().signal);
    const { cellSizeM: _c, gridExtent: _g, excludeClasses: _e, sampled: _s, areaReport: _a, ...rest } = footRun.coreParams;
    const { cellSizeM: _d, ...whole } = deriveCoreParams(read.xyz, read.classification, crsOf(foot), read.xyz.length / 3, false, undefined, { withheldExcluded: true, withheldExcludedCount: read.withheldExcluded });
    expect(rest).toEqual(whole);
    expect(rest.horizontalUnitToMetres).toBeCloseTo(0.3048006096, 9);
    expect(footRun.coreParams.cellSizeM).toBeCloseTo(0.25 / 0.3048006096, 9);
    expect(run.basis.cellSize).toBe(0.25);
    expect(cloud.kind).toBe('copc');
  });
});

describe('the data basis of an area run', () => {
  it('is the area when every node was read, and a sample when some were not', async () => {
    const { dataBasisOf } = await import('../src/terrain/export/analysedBasis');
    const { sourceInterpretationOf } = await import('../src/science/sourceInterpretation');
    const of = (complete: boolean) => sourceInterpretationOf(null, dataBasisOf({ coverage: 'sampled', area: { complete } } as never)).dataBasis;
    expect(of(true)).toBe('area');
    expect(of(false)).toBe('sampled');
    expect(dataBasisOf({ coverage: 'full' } as never)).toBe('full');
  });
});

describe('a boundary from a file', () => {
  /** The stockpile moved so the polygon's first corner is 500,000 m east and 0 m north in zone 12N. */
  const AT: [number, number, number] = [499_160, -840, 0];
  const ZONE_12N = { ...UTM, name: 'UTM 12N', epsg: 32612, horizontalDatum: 'WGS 84' };
  const moved: Outline = POLYGON.map(([x, y]) => [x - 500_000 + AT[0], y - 4_649_000 + AT[1]] as const);

  async function equator() {
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource((await buildStockpileCopc(AT)).buffer), 'equator.copc.laz');
    const reads: string[] = [];
    const s = cloud.source;
    const [node, page] = [s.readNodeChunk.bind(s), s.loadChildPage.bind(s)];
    s.readNodeChunk = (n, sig) => { reads.push(n.id); return node(n, sig); };
    s.loadChildPage = (r, sig) => { reads.push(`page ${r.pageOffset}`); return page(r, sig); };
    const viewer = { streamingCloud: cloud, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] };
    return { cloud, viewer, reads };
  }
  const plan = (text: string, viewer: object, c: unknown = ZONE_12N) => planImportedArea(readBoundary(text), viewer as never, crsOf(c));

  it('places 0 N, 111 W at 500,000 m east and 0 m north, without the render origin', async () => {
    const { cloud, viewer } = await equator();
    expect(cloud.renderOrigin[0]).not.toBe(0);
    const text = boundaryText(moved, 32612);
    expect(lonLatOf(moved, 32612)[0]).toEqual([expect.closeTo(-111, 9), expect.closeTo(0, 9)]);
    const p = plan(text, viewer) as AreaPlan;
    expect(p.ring).toHaveLength(moved.length);
    p.ring.forEach(([x, y], i) => {
      expect(Math.hypot(x - moved[i]![0], y - moved[i]![1])).toBeLessThan(1e-6);
    });
    expect(p).toMatchObject({ name: 'North pad', smallerHint: 'Use a smaller boundary.', edgeTestCeiling: EDGE_TEST_CEILING, imported: { toEpsg: 32612, fileVertices: 5, transform: { version: 1 } } });
    expect(p.heightRange).toBeUndefined();
  });

  it('reads the same points as the outline given on the grid, and records the file it came from', async () => {
    const { cloud, viewer } = await equator();
    const p = plan(boundaryText(moved, 32612), viewer) as AreaPlan;
    const imported = await readPlannedArea(p);
    const direct = await readPlannedArea({ cloud, decoder: rawChunkDecoder, name: 'direct', ring: moved, metresPerUnit: 1 });
    expect(imported.pointsInside).toBeGreaterThan(1000);
    expect(imported.xyz).toEqual(direct.xyz);
    expect(imported.classification).toEqual(direct.classification);
    expect(imported.inside).toEqual(direct.inside);
    const run = areaRunFrom(p, imported, crsOf(ZONE_12N), new AbortController().signal);
    expect(run.basis.imported).toBe(p.imported);
    expect(run.basis.polygon).toBe(p.ring);
  });

  it('refuses with a stable code and reads nothing from the scan', async () => {
    const { viewer, reads } = await equator();
    const text = boundaryText(moved, 32612);
    const why = (t: string, v: object = {}, c: unknown = ZONE_12N): ImportRefusal => {
      const r = plan(t, { ...viewer, ...v }, c);
      if (!('refusal' in r)) throw new Error('was planned');
      return r;
    };
    const lonLat = lonLatOf(moved, 32612);
    const polygon = (ring: number[][]): string => JSON.stringify({ type: 'Polygon', coordinates: [[...ring, ring[0]]] });
    expect(why(text, {}, { ...ZONE_12N, epsg: 32613 })).toMatchObject({ code: 'frame.unsupported', refusal: expect.stringMatching(/zone 12N.*zone 13N/) });
    expect(why(text, {}, { ...ZONE_12N, epsg: 32712 }).refusal).toMatch(/zone 12N.*zone 12S/);
    expect(why(text, {}, { ...ZONE_12N, epsg: 26912, name: 'NAD83 / UTM 12N' })).toMatchObject({ code: 'frame.unsupported', refusal: expect.stringMatching(/WGS 84 UTM zone.*NAD83/) });
    expect(why(text, {}, { ...ZONE_12N, horizontalDatum: 'WGS 72' }).refusal).toMatch(/datum WGS 72/);
    expect(why(text, {}, { ...ZONE_12N, epsg: undefined }).code).toBe('frame.unsupported');
    expect(why(text, {}, { ...ZONE_12N, kind: 'geographic' }).code).toBe('frame.unsupported');
    expect(why(text, {}, { ...ZONE_12N, verticalAxisDown: true }).code).toBe('vertical.unverified');
    expect(why(text, { streamingCloud: null })).toMatchObject({ code: 'source.unsupported', refusal: expect.stringMatching(/open COPC/) });
    expect(why(text, { streamingCloud: { kind: 'ept' } }).refusal).toMatch(/EPT is not supported/);
    expect(why(text, { clouds: () => ['a'] }).refusal).toMatch(/Another scan/);
    // A bow tie, named by its edges.
    expect(why(polygon([lonLat[0]!, lonLat[2]!, lonLat[1]!, lonLat[4]!]))).toMatchObject({
      code: 'geometry.invalid', refusal: expect.stringMatching(/The polygon crosses or touches itself: the edge from vertex 1 to vertex 2 meets the edge from vertex 3 to vertex 4/),
    });
    expect(why(polygon([[-111, 0], [-110.9995, 0.0005], [-110.999, 0.001]])).refusal).toMatch(/collapses to a line/);
    expect(why(polygon([[-111, 1], [-110.999, 1], [-110.999, 1.001]]))).toMatchObject({ code: 'extent.disjoint', refusal: expect.stringMatching(/does not overlap this scan.*N 110,5\d\d to 110,6\d\d.*the scan covers E 499,960 to 500,088/) });
    // Too many vertices once its edges follow the grid.
    expect(why(polygon([[-113.9, 0], [-108.1, 0], [-108.1, 5], [-113.9, 5]])).code).toBe('budget.exceeded');
    expect(reads).toEqual([]);
  });

  it('takes a boundary round the whole scan, and one that only reaches into it', async () => {
    const { viewer } = await equator();
    const box = (x: number, y: number, w: number): Outline => [[x, y], [x + w, y], [x + w, y + w], [x, y + w]];
    expect(plan(boundaryText(box(499_000, 0, 3000), 32612), viewer)).toHaveProperty('ring');
    expect(plan(boundaryText(box(500_080, 10, 500), 32612), viewer)).toHaveProperty('ring');
    expect(plan(boundaryText(box(500_100, 10, 500), 32612), viewer)).toHaveProperty('refusal');
  });

  it('reads the datum name as WGS 84 in the spellings files use', () => {
    for (const name of [undefined, 'WGS 84', 'WGS_1984', 'WGS84', 'World Geodetic System 1984 ensemble', 'World_Geodetic_System_1984']) expect(isWgs84Datum(name), String(name)).toBe(true);
    for (const name of ['WGS 72', 'NAD83', 'ETRS89', 'WGS 842', '']) expect(isWgs84Datum(name), name).toBe(false);
  });

  it('checks the outline again on the grid', () => {
    // Two parallels 1 cm apart: apart in latitude, and still apart once their middles are bent together.
    const b = readBoundary(JSON.stringify({ type: 'Polygon', coordinates: [[[-111, 60], [-110.9, 60], [-110.9, 60.0001], [-111, 60.0001], [-111, 60]]] }));
    const p = projectBoundary(b, 32612);
    expect('ring' in p && p.ring.length).toBeGreaterThan(20);
    expect(projectBoundary(b, 3857)).toMatchObject({ code: 'frame.unsupported' });
  });
});
