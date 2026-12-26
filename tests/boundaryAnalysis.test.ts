/**
 * boundaryAnalysis.test.ts
 *
 * "Analyse by boundary" without its dialog: a GeoJSON file, the preview, the
 * read of a COPC file, the terrain run and the figures of its cells. The scan
 * and the terrain runner are the ones the app uses.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { describeBoundaryPlan, heightUnit, openBoundaryAnalysis, previewBoundary, zoneNotes, type BoundaryShell } from '../src/app/boundaryWiring';
import { planImportedArea, type AreaPlan } from '../src/app/areaAnalysis';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { heldZoneSummary } from '../src/app/heldZoneSummary';
import { zoneSummaryOffer } from '../src/app/zoneSummaryRecord';
import { checkReceiptText } from '../src/app/areaReceiptCheck';
import { MAX_AREA_ESTIMATOR_POINTS } from '../src/io/copc/copcAreaReader';
import { areaRunOf } from '../src/terrain/export/areaRunFacts';
import { areaReceiptBytes, buildAreaReceipt, parseAreaReceipt } from '../src/terrain/export/areaReceipt';
import { sha256Hex } from '../src/terrain/export/sha256';
import type { AnalysedArea, AnalysedBasis } from '../src/terrain/export/analysedBasis';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import type { BoundaryPreview, BoundaryRunResult } from '../src/ui/boundaryDialog';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { analysePanelDom } from './helpers/areaPanelDom';
import { boundaryText, readBoundary, type Outline } from './helpers/boundaryGeoJson';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';
import { OFFSET, POLYGON, buildStockpileCopc, cropSelects, rawChunkDecoder } from './fixtures/copc/stockpileCopc';

vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));

const UTM = { kind: 'projected', name: 'UTM 13N', epsg: 32613, linearUnitToMetres: 1, linearUnitKnown: true, linearUnit: 'metre' };
const FILE = new File([boundaryText(POLYGON, 32613)], 'pad.geojson');
const quiet = (): void => {};

async function app(o: { ownGrid?: boolean } = {}) {
  analysePanelDom();
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource((await buildStockpileCopc()).buffer), 's.copc.laz');
  const frame = { revision: 0, facts: UTM as object };
  const crs = { crsRevision: () => frame.revision, current: () => UTM, context: () => spatialContextFrom(frame.facts as never) } as never;
  const held = { result: null as AnalyseContoursResult | null, basis: null as AnalysedBasis | null, updates: 0 };
  const resident = { positions: new Float32Array(900 * 3).map((_, i) => (i * 7919) % 30) };
  const viewer = {
    gatherTerrainPositions: () => ({ positions: resident.positions, groundIsDerived: true, residentOnly: true, sampled: false, totalPoints: 900, sourceUpAxis: 'z', withheldExcluded: true, withheldExcludedCount: 0 }),
    clouds: () => [] as string[], getCloud: () => null, layerProjectOffset: () => null, streamingCloud: cloud as unknown, streamingDecoder: rawChunkDecoder,
    measure: { getMeasurements: () => [] }, hasStreamingCloud: true,
  };
  const listeners = new Set<() => void>();
  const panel = {
    isVisible: () => true, setBusy: quiet, setStatus: quiet, setContourFrame: (f: { analysedBasis?: AnalysedBasis }) => { held.basis = f.analysedBasis ?? null; },
    resultRef: () => null, setStaleNotice: quiet, update: (r: AnalyseContoursResult) => { held.result = r; held.updates++; listeners.forEach((fn) => fn()); },
    subscribeResult: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, setDerivedLayersList: quiet, setContourLayerControls: quiet,
    element: { prepend: quiet }, currentResultForProvenance: () => held.result, currentAnalysedBasis: () => held.basis,
    flowPulseInput: () => held.result && { result: held.result, crsName: 'EPSG:32613', resolvedUnitToMetres: 1, verticalUnitToMetres: 1 },
  };
  const runner = createTerrainAnalysisRunner({ getViewer: () => viewer as never, getAnalysePanel: () => panel as never, getActiveId: () => 's', crsService: crs });
  // A 2 m grid keeps each run short; `ownGrid` keeps the app's, whose margin a receipt check holds to its cells.
  const quick = o.ownGrid ? runner : {
    ...runner,
    runArea: (a: Parameters<typeof runner.runArea>[0]) => {
      const coreParams = { ...a.coreParams, cellSizeM: 2 };
      return runner.runArea({ ...a, coreParams, receipt: { ...a.receipt!, params: coreParams } });
    },
  };
  const toasts: string[] = [];
  const reads: string[] = [];
  const s = cloud.source;
  const [node, page] = [s.readNodeChunk.bind(s), s.loadChildPage.bind(s)];
  s.readNodeChunk = (n, sig) => { reads.push(n.id); return node(n, sig); };
  s.loadChildPage = (r, sig) => { reads.push('page'); return page(r, sig); };
  const shell: BoundaryShell = { getViewer: () => viewer as never, crsService: crs, runner: () => quick, showPanel: async () => panel as never, toast: (t) => { toasts.push(t); } };
  const preview = async (file = FILE): Promise<BoundaryPreview> => {
    const p = await previewBoundary(shell, file);
    if (!('run' in p)) throw new Error(p.refusal);
    return p;
  };
  const run = async (p?: BoundaryPreview, signal = new AbortController().signal, line: (t: string) => void = quiet): Promise<BoundaryRunResult> => (p ?? await preview()).run(signal, line);
  return { cloud, viewer, runner, shell, frame, held, resident, toasts, reads, preview, run, listeners };
}

const ready = (r: BoundaryRunResult): Extract<BoundaryRunResult, { state: 'ready' }> => {
  if (r.state !== 'ready') throw new Error(`${r.state}: ${r.message}`);
  return r;
};

describe('the preview', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(quiet); });

  it('states what a run would read and reads nothing from the scan', async () => {
    const a = await app();
    const p = await a.preview();
    expect(a.reads).toEqual([]);
    expect(p.refusal).toBeNull();
    expect(p.name).toBe('North pad');
    const facts = Object.fromEntries(p.facts);
    expect(Object.keys(facts)).toEqual(['Boundary', 'Scan extent', 'Reaches past the scan', 'Coordinates', 'Grid spacing', 'Working margin', 'Left out', 'Heights', 'Estimated read']);
    expect(facts['Boundary']).toMatch(/^5 vertices in the file, 5 on the scan's grid\. E 500,840 to 500,/);
    expect(facts['Coordinates']).toContain('longitude, then latitude, on WGS 84, and projected to EPSG:32613 (UTM zone 13N)');
    expect(facts['Grid spacing']).toBe('0.25 m');
    expect(facts['Working margin']).toMatch(/^24\.25 m \(97 cells\) read round the boundary/);
    expect(facts['Left out']).toBe('Points marked Withheld, and classes 3, 4, 5, 6, 7 and 18 before ground filtering.');
    expect(facts['Heights']).toContain('states no height unit');
    expect(facts['Estimated read']).toMatch(/^\d+ nodes, [\d,]+ points, [\d,]+ KiB/);
    expect(p.figure.ring).toHaveLength(5);
    expect(p.figure.scan[0]).toBeCloseTo(a.cloud.source.metadata.header.min[0], 9);
  });

  it('says how far a boundary reaches past each side, and refuses one whose nodes hold too much', async () => {
    const a = await app();
    const { min, max } = a.cloud.source.metadata.header;
    const wide: Outline = [[min[0] - 12.5, min[1] - 3], [max[0] + 1, min[1] - 3], [max[0] + 1, max[1] - 1], [min[0] - 12.5, max[1] - 1]];
    const plan = planImportedArea(readBoundary(boundaryText(wide, 32613)), a.shell.getViewer(), a.shell.crsService) as AreaPlan;
    const ctx = a.shell.crsService.context();
    expect(Object.fromEntries(describeBoundaryPlan(plan, ctx).facts)['Reaches past the scan']).toBe('Yes: 12.5 m to the west, 1 m to the east and 3 m to the south. No other survey is read there.');
    const nodes = a.cloud.octree.nodes();
    const heavy = { ...plan, cloud: { source: a.cloud.source, octree: { isComplete: false, nodes: () => nodes.map((n) => ({ record: { ...n.record, pointCount: 100_000_000 } })) } } as never };
    const d = describeBoundaryPlan(heavy, ctx);
    expect(d.refusal).toMatch(/limit of 200,000,000 points.*Use a smaller boundary/);
    expect(Object.fromEntries(d.facts)['Estimated read']).toMatch(/^At least /);
  });

  it('warns when the nodes to read hold more points than one run takes, and not at the limit', async () => {
    const a = await app();
    const plan = planImportedArea(readBoundary(boundaryText(POLYGON, 32613)), a.shell.getViewer(), a.shell.crsService) as AreaPlan;
    const [first] = a.cloud.octree.nodes();
    const of = (pointCount: number) => describeBoundaryPlan({ ...plan, cloud: { source: a.cloud.source, octree: { isComplete: true, nodes: () => [{ record: { ...first!.record, pointCount } }] } } as never }, a.shell.crsService.context());
    expect(of(MAX_AREA_ESTIMATOR_POINTS)).toMatchObject({ refusal: null, caution: null });
    expect(of(5_520_837)).toMatchObject({ refusal: null, caution: 'One run takes at most 2,000,000 points inside the boundary and its margin. The nodes to read hold 5,520,837, so the run may be refused.' });
  });

  it('names the height unit', () => {
    const of = (o: object): string => heightUnit(spatialContextFrom({ ...UTM, ...o } as never));
    expect(of({})).toBe('m');
    expect(of({ verticalUnitToMetres: 0.3048 })).toBe('ft');
    expect(of({ verticalUnitToMetres: 1200 / 3937 })).toBe('US ft');
    expect(of({ verticalUnitToMetres: 0 })).toBe('units');
  });

  it('gives the reason a file is refused, and leaves the scan and the panel as they are', async () => {
    const a = await app();
    for (const [text, why, code] of [
      ['{', /JSON/, 'schema.unsupported'],
      [JSON.stringify({ type: 'Polygon', coordinates: [[[41.99, -104.99], [41.99, -104.98], [41.98, -104.98], [41.99, -104.99]]] }), /latitude/i, 'geometry.invalid'],
      [boundaryText([[600_000, 4_700_000], [600_100, 4_700_000], [600_100, 4_700_100]], 32613), /does not overlap/, 'extent.disjoint'],
    ] as const) {
      expect(await previewBoundary(a.shell, new File([text], 'x.geojson'))).toEqual({ refusal: expect.stringMatching(why), code });
    }
    expect(a.reads).toEqual([]);
    expect(a.held.updates).toBe(0);
  });

  it('does not open on a scan it cannot place a boundary on', async () => {
    const a = await app();
    openBoundaryAnalysis({ ...a.shell, crsService: { ...a.shell.crsService, context: () => spatialContextFrom({ ...UTM, epsg: 2991, name: 'NAD83 / Oregon' } as never) } });
    a.viewer.streamingCloud = null;
    openBoundaryAnalysis(a.shell);
    expect(a.toasts).toEqual([expect.stringMatching(/WGS 84 UTM zone.*NAD83 \/ Oregon/), expect.stringMatching(/needs an open COPC scan/)]);
  });
});

describe('a run', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(quiet); });

  it('summarises the cells whose centre is inside, and the receipt it names repeats the area', async () => {
    const a = await app({ ownGrid: true });
    const lines: string[] = [];
    const r = ready(await a.run(undefined, undefined, (t) => lines.push(t)));
    const dtm = a.held.result!.dtm;
    const run = areaRunOf(dtm)!;
    const [ox, oy, oz] = run.renderOrigin;
    // The same cells by the fixture's own polygon rule, in whole millimetres.
    const want = { selected: 0, measured: 0, interpolated: 0, missing: 0 };
    const heights: number[] = [];
    for (let row = 0; row < dtm.rows; row++) for (let col = 0; col < dtm.cols; col++) {
      const mm = (world: number, axis: 0 | 1): number => Math.round((world - OFFSET[axis]) * 1000);
      if (!cropSelects(mm(ox + dtm.originH1 + (col + 0.5) * dtm.cellSizeM, 0), mm(oy + dtm.originH2 + (row + 0.5) * dtm.cellSizeM, 1))) continue;
      const i = row * dtm.cols + col;
      want.selected++;
      if (dtm.coverage[i] === 0) { want.missing++; continue; }
      if (dtm.counts[i]! > 0) want.measured++; else want.interpolated++;
      heights.push(dtm.z[i]! + oz);
    }
    expect(want.selected).toBeGreaterThan(50);
    expect(want.selected).toBeLessThan(dtm.cols * dtm.rows);
    expect(r.summary).toMatchObject({ ...want, coverage: 'sampled', complete: true, pastSource: false, units: 'm' });
    expect(r.summary.allValid.min).toBe(heights.reduce((x, y) => Math.min(x, y)));
    expect(r.summary.allValid.max).toBe(heights.reduce((x, y) => Math.max(x, y)));
    expect(r.summary.allValid.mean).toBeCloseTo(heights.reduce((x, y) => x + y, 0) / heights.length, 9);
    expect(r.problems).toEqual([]);
    expect(lines.some((t) => /^Reading North pad from the source/.test(t))).toBe(true);

    const bytes = areaReceiptBytes(buildAreaReceipt({ run, dtm, sourceSha256: null, sourceSha256Note: 'not computed for this summary', software: `OpenLiDARViewer ${__APP_VERSION__}` }));
    expect(r.summary.receiptSha256).toBe(sha256Hex(bytes));
    const text = new TextDecoder().decode(bytes);
    expect(parseAreaReceipt(text).area.imported).toEqual(run.area.imported);
    const check = await checkReceiptText(text, a.viewer as never, new AbortController().signal);
    expect(check).toMatchObject({ kind: 'done', same: true });
  });

  it('gives the same summary whatever the display holds, and counts no point of it', async () => {
    const a = await app();
    const first = ready(await a.run());
    const before = a.held.result!.dtm;
    a.resident.positions = new Float32Array(3000 * 3).fill(12);
    const again = ready(await a.run());
    expect(again.summary).toEqual(first.summary);
    expect(a.held.result!.dtm).not.toBe(before);
    expect(a.held.result!.dtm.z).toEqual(before.z);
    expect(a.held.result!.dtm.coverage).toEqual(before.coverage);
  });

  it('a hierarchy page that cannot be read gives a partial summary that names it, and a later run a complete one', async () => {
    const a = await app();
    const p = await a.preview();
    const s = a.cloud.source;
    const orig = s.loadChildPage;
    s.loadChildPage = (ref, sig) => (ref.key.x === 1 && ref.key.y === 1 ? Promise.reject(new Error('503')) : orig(ref, sig));
    const partial = ready(await a.run(p));
    expect(partial.summary.complete).toBe(false);
    expect(partial.problems).toEqual(['hierarchy page 1-1-1-0 could not be read: 503']);
    expect(partial.notes[0]).toMatch(/not the whole boundary/);
    s.loadChildPage = orig;
    const whole = ready(await a.run(p));
    expect(whole.summary.complete).toBe(true);
    expect(whole.problems).toEqual([]);
    expect(whole.summary.gridId).not.toBe(partial.summary.gridId);
    expect(whole.summary.geometrySha256).toBe(partial.summary.geometrySha256);
  });

  it('a cancel stops the read and keeps the result before it', async () => {
    const a = await app();
    ready(await a.run());
    const shown = a.held.result;
    const stop = new AbortController();
    const s = a.cloud.source;
    const orig = s.readNodeChunk;
    s.readNodeChunk = (n, sig) => { stop.abort(); return orig(n, sig); };
    expect(await a.run(undefined, stop.signal)).toEqual({ state: 'cancelled', message: 'Analysis of North pad cancelled.' });
    expect(a.held.result).toBe(shown);
    expect(a.held.updates).toBe(1);
    // Cancelled before the read began: nothing is read.
    s.readNodeChunk = orig;
    a.reads.length = 0;
    expect(await a.run(undefined, AbortSignal.abort())).toMatchObject({ state: 'cancelled' });
    expect(a.reads.filter((x) => x !== 'page')).toEqual([]);
  });

  it('stops when the coordinate system or the scan changes, before or during the read', async () => {
    const a = await app();
    const p = await a.preview();
    a.frame.revision++;
    a.reads.length = 0;
    expect(await a.run(p)).toEqual({ state: 'stale', message: expect.stringMatching(/changed since this preview/) });
    expect(a.reads).toEqual([]);
    const s = a.cloud.source;
    const orig = s.readNodeChunk;
    s.readNodeChunk = (n, sig) => { a.frame.revision++; return orig(n, sig); };
    expect(await a.run(await a.preview())).toMatchObject({ state: 'stale', message: expect.stringMatching(/scan or its coordinate system changed/) });
    s.readNodeChunk = orig;
    const q = await a.preview();
    a.viewer.streamingCloud = null;
    expect(await a.run(q)).toMatchObject({ state: 'refused', message: expect.stringMatching(/open COPC scan/) });
    expect(a.held.updates).toBe(0);
  });

  it('a newer analysis ends it', async () => {
    const a = await app();
    const s = a.cloud.source;
    const orig = s.readNodeChunk;
    let whole: Promise<unknown> | undefined;
    s.readNodeChunk = async (n, sig) => { whole ??= a.runner.run(); await whole; return orig(n, sig); };
    expect(await a.run()).toEqual({ state: 'stale', message: 'Analysis of North pad stopped: a newer analysis was started.' });
    expect(a.held.updates).toBe(1);
  });

  it('gives no figures when the panel shows another result by then, or the result of another run', async () => {
    const a = await app();
    ready(await a.run());
    const earlier = { result: a.held.result, basis: a.held.basis };
    for (const shown of [{ result: null, basis: null }, earlier]) {
      const other = { ...a.shell, showPanel: async () => ({ currentResultForProvenance: () => shown.result, currentAnalysedBasis: () => shown.basis }) as never };
      const p = await previewBoundary(other, FILE);
      expect(await (p as BoundaryPreview).run(new AbortController().signal, quiet)).toMatchObject({ state: 'stale', message: expect.stringMatching(/panel changed before it could be summarised/) });
    }
  });

  it('holds the last complete summary until its terrain, scan or coordinate system changes', async () => {
    const a = await app();
    const r = ready(await a.run());
    const held = heldZoneSummary()!;
    expect(held).toMatchObject({ name: 'North pad', payload: r.summary, layerId: a.cloud.id, settings: { rule: 'center-included-v1', cellSize: areaRunOf(held.result.dtm)!.area.cellSize } });
    // The outline stands on the grid it was summarised on.
    const { dtm } = held.result;
    const { polygon } = areaRunOf(dtm)!.area;
    const [ox, oy] = areaRunOf(dtm)!.renderOrigin;
    held.ring.forEach(([x, y], i) => { expect(x + ox).toBeCloseTo(polygon[i]![0], 6); expect(y + oy).toBeCloseTo(polygon[i]![1], 6); });
    const offer = zoneSummaryOffer(held, 'L1');
    expect(offer.unavailable).toBeNull();
    expect(offer.record()).toMatchObject({ id: 'zone-summary-1', kind: 'zone-summary', version: 1, sourceId: 'L1', payload: r.summary, method: { id: 'olv.terrain.zone-summary', version: 1 } });
    expect(offer.lines()).toContain(`Zone ID: ${r.summary.zoneId}.`);
    a.frame.revision++;
    expect(heldZoneSummary()).toBeNull();
    a.frame.revision--;
    expect(heldZoneSummary()).toBeNull();

    ready(await a.run());
    const cloud = a.viewer.streamingCloud;
    a.viewer.streamingCloud = null;
    expect(heldZoneSummary()).toBeNull();
    a.viewer.streamingCloud = cloud;

    ready(await a.run());
    expect(a.listeners.size).toBe(1);
    a.held.result = null;
    a.listeners.forEach((fn) => fn());
    expect(a.listeners.size).toBe(0);
    expect(heldZoneSummary()).toBeNull();
  });

  it('a packaged summary says when the scan states no height unit', async () => {
    const a = await app();
    const NOTE = 'The scan does not state its height unit. Its heights are taken as m.';
    const warnings = async (facts: object): Promise<readonly string[]> => {
      a.frame.facts = facts;
      ready(await a.run());
      return zoneSummaryOffer(heldZoneSummary()!, 'L1').record().warnings;
    };
    expect(await warnings({ ...UTM, verticalUnitToMetres: undefined })).toContain(NOTE);
    expect(await warnings({ ...UTM, verticalUnitToMetres: 1 })).not.toContain(NOTE);
  });

  it('does not hold a summary of an area that could not be read whole', async () => {
    const a = await app();
    ready(await a.run());
    const s = a.cloud.source;
    const orig = s.readNodeChunk;
    let n = 0;
    s.readNodeChunk = (node, sig) => (++n === 2 ? Promise.reject(new Error('unreadable')) : orig(node, sig));
    const r = await a.run();
    expect(r.state === 'ready' && r.summary.complete).toBe(false);
    expect(heldZoneSummary()?.payload.complete ?? null).toBe(null);
  });

  it('a boundary with no point inside is refused by name', async () => {
    const a = await app();
    const { max } = a.cloud.source.metadata.header;
    const corner: Outline = [[max[0] - 0.02, max[1] - 0.02], [max[0] + 0.5, max[1] - 0.02], [max[0] + 0.5, max[1] + 0.5]];
    const r = await a.run(await a.preview(new File([boundaryText(corner, 32613)], 'c.geojson')));
    if (r.state === 'ready') expect(r.summary.pastSource).toBe(true);
    else expect(r).toMatchObject({ state: 'refused', message: expect.stringMatching(/No points to analyse inside North pad/) });
  });
});

it('the notes say what a partial or overreaching area leaves out', () => {
  const area = { complete: true, pastSource: false, cellSize: 0.25, nodesRead: 3, nodesRequired: 4 } as unknown as AnalysedArea;
  expect(zoneNotes(area)).toHaveLength(1);
  expect(zoneNotes({ ...area, complete: false, pastSource: true })).toEqual([
    expect.stringMatching(/^3 of the 4 nodes/), expect.stringMatching(/reaches past the scan/), expect.stringMatching(/^Cells are 0\.25 m wide/),
  ]);
});
