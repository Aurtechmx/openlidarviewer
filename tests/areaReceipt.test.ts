/**
 * areaReceipt.test.ts
 *
 * The area-analysis receipt: what it states, how the package binds it, that the
 * same source repeats the result from it, and that a partial read stays partial.
 * And the sensitivity runs of a drawn area: they read the same points again.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { areaCellSize, areaRunFrom, planArea, planImportedArea, readPlannedArea, rereadArea, type AreaPlan } from '../src/app/areaAnalysis';
import { areaEdgePad, areaInputDigests, receiptMarginNote, reproduceAreaReceipt } from '../src/app/areaReceiptReplay';
import { AREA_MARGIN_CELLS } from '../src/terrain/ground/areaReport';
import { readCopcArea } from '../src/io/copc/copcAreaReader';
import { checkReceiptText } from '../src/app/areaReceiptCheck';
import { chunkFailureText } from '../src/app/staleChunkReload';
import { setTerrainCoreClientFactory } from '../src/terrain/worker/computeTerrainCoreAsync';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { LocalFileRangeSource } from '../src/io/range/LocalFileRangeSource';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { computeTerrainCore, type AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { buildDemPackage } from '../src/terrain/export/demPackage';
import { runDemSensitivity } from '../src/terrain/export/demSensitivity';
import { AREA_RECEIPT_KIND, AREA_RECEIPT_VERSION, parseAreaReceipt, type AreaReceipt } from '../src/terrain/export/areaReceipt';
import { areaRereadOf } from '../src/terrain/export/areaRunFacts';
import { verifyScientificArtifactPassport } from '../src/science/scientificArtifactPassport';
import { analysisSourceDigest } from '../src/export/exportDigests';
import { sha256Hex } from '../src/terrain/export/sha256';
import { extractEntry } from './helpers/zipReader';
import { boundaryText, readBoundary } from './helpers/boundaryGeoJson';
import { POLYGON, buildStockpileCopc, rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import type { ChunkDecoder } from '../src/io/copc/copcChunkDecode';
import type { Measurement } from '../src/render/measure/types';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';

vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

const UTM = { kind: 'projected', name: 'UTM 13N', epsg: 32613, linearUnitToMetres: 1, linearUnitKnown: true, linearUnit: 'metre' };
const crs = { crsRevision: () => 0, current: () => UTM, context: () => spatialContextFrom(UTM as never) } as never;

async function analysed(opts: { spoil?: boolean; file?: boolean; hierarchyGap?: boolean; marginCells?: number; boundary?: boolean } = {}) {
  const { buffer } = await buildStockpileCopc();
  const range = opts.file ? new LocalFileRangeSource(new File([buffer], 's.copc.laz')) : new ArrayBufferRangeSource(buffer);
  const cloud = await StreamingPointCloud.open(range, 's.copc.laz');
  // A gap the open recorded in the hierarchy, as a failed page fetch leaves it.
  if (opts.hierarchyGap) cloud.octree.errors.push('hierarchy page at 4096 could not be read: offline');
  if (opts.spoil) {
    const orig = cloud.source.readNodeChunk.bind(cloud.source);
    cloud.source.readNodeChunk = (n, s) => (n.id === '2-1-1-0' ? Promise.reject(new Error('offline')) : orig(n, s));
  }
  const [ox, oy] = cloud.renderOrigin;
  const m = { id: 'm1', kind: 'area', name: 'Polygon 1', closed: true, points: POLYGON.map(([x, y]) => [x - ox, y - oy, 0]) } as unknown as Measurement;
  const viewer = { streamingCloud: cloud, streamingDecoder: rawChunkDecoder, clouds: () => [] } as never;
  const planned = (opts.boundary ? planImportedArea(readBoundary(boundaryText(POLYGON, 32613)), viewer, crs) : planArea(m, viewer, crs)) as AreaPlan;
  // A 2 m grid keeps the runs short; the smallest cell is 0.25 over the plan's unit.
  const plan: AreaPlan = { ...planned, metresPerUnit: 0.125 };
  const run = opts.marginCells === undefined
    ? areaRunFrom(plan, await readPlannedArea(plan), crs, new AbortController().signal)
    : await olderMargin(plan, opts.marginCells);
  let result: AnalyseContoursResult | null = null;
  const runner = createTerrainAnalysisRunner({
    getViewer: () => ({ gatherTerrainPositions: () => null, clouds: () => [], getCloud: () => null, layerProjectOffset: () => null, streamingCloud: cloud }) as never,
    getAnalysePanel: () => ({
      isVisible: () => true, setBusy() {}, setStatus() {}, setContourFrame() {}, resultRef: () => null, setStaleNotice() {},
      update: (r: AnalyseContoursResult) => { result = r; }, setDerivedLayersList() {}, setContourLayerControls() {},
    }) as never,
    getActiveId: () => 's', crsService: crs,
  });
  expect(await runner.runArea(run)).toBe(true);
  return { cloud, plan, run, result: result!, buffer };
}

/** A run as a version with a narrower margin made it: read, filtered and stated with that margin. */
async function olderMargin(plan: AreaPlan, marginCells: number) {
  const cell = areaCellSize(plan);
  const read = await readCopcArea({
    source: plan.cloud.source, decoder: plan.decoder, ring: plan.ring, renderOrigin: plan.cloud.renderOrigin, margin: marginCells * cell,
  });
  const run = areaRunFrom(plan, read, crs, new AbortController().signal);
  const area = { ...run.basis, marginCells, marginDistance: marginCells * cell };
  const coreParams = { ...run.coreParams, areaReport: { ...run.coreParams.areaReport!, marginCells } };
  return { ...run, coreParams, basis: area, receipt: { ...run.receipt!, area, params: coreParams } };
}

/**
 * computeTerrainCore that builds once and hands the same surface to later
 * calls, after checking each later call passes the same points and settings.
 */
function computeOnce(): typeof computeTerrainCore {
  let first: { xyz: unknown; params: string; out: ReturnType<typeof computeTerrainCore> } | null = null;
  return (xyz, params) => {
    const key = JSON.stringify(params, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v));
    if (first === null) {
      const out = computeTerrainCore(xyz, params);
      first = { xyz: structuredClone(xyz), params: key, out };
      return out;
    }
    expect(xyz).toEqual(first.xyz);
    expect(key).toBe(first.params);
    return first.out;
  };
}

const pack = (result: AnalyseContoursResult, o: object = {}): Uint8Array => buildDemPackage(result, {
  basename: 'site', worldOrigin: { x: 0, y: 0, z: 0 }, linearUnit: 'metre', verticalUnitToMetres: 1, generationDateIso: '2026-01-01T00:00:00Z', ...o,
} as never);
const text = (zip: Uint8Array, name: string): string => new TextDecoder().decode(extractEntry(zip, name)!);

describe('the area receipt', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  it('states what was read and how, and is bound by the passport and the checksum list', async () => {
    const { run, result, cloud } = await analysed();
    const zip = pack(result, { digests: { sourceSha256: 'a'.repeat(64), sourceSha256Note: null, crsOrigin: null } });
    const bytes = extractEntry(zip, 'site-area-receipt.json')!;
    const r = parseAreaReceipt(new TextDecoder().decode(bytes));
    expect(r).toMatchObject({
      kind: 'olv.area-analysis-receipt', version: 1,
      area: { name: 'Polygon 1', ring: run.basis.polygon, bounds: run.basis.bounds },
      frame: { horizontalEpsg: 32613, renderOrigin: [...cloud.renderOrigin] },
      units: { horizontalToMetres: 1, horizontalKnown: true },
      grid: { origin: run.basis.gridOrigin, cellSize: 2, cols: result.dtm.cols, rows: result.dtm.rows },
      margin: { cells: AREA_MARGIN_CELLS, distance: AREA_MARGIN_CELLS * 2 },
      selection: { edge: 'included', withheld: 'excluded', classesExcludedBeforeGround: [3, 4, 5, 6, 7, 18] },
      source: { name: cloud.name, headFingerprint: cloud.source.sourceDigest, sha256: 'a'.repeat(64) },
      read: { status: 'complete', nodesRequired: run.basis.nodesRequired, nodesRead: run.basis.nodesRead, problems: [] },
      counts: { selected: run.basis.pointsInside, withheldExcluded: run.basis.withheldExcluded, sentToEstimator: run.basis.pointsUsed, marginPoints: run.basis.marginPoints },
    });
    // Three counts, none standing in for another.
    expect(r.counts.sentToEstimator).toBeGreaterThan(r.counts.groundEligible);
    expect(r.counts.groundEligible).toBeGreaterThan(r.counts.acceptedGround);
    expect(r.counts.acceptedGround).toBeGreaterThan(0);

    const passport = JSON.parse(text(zip, 'site-dtm.tif.olv-passport.json'));
    expect(passport.areaReceipt).toEqual({ filename: 'site-area-receipt.json', bytes: bytes.length, sha256: sha256Hex(bytes) });
    expect(text(zip, 'SHA256SUMS.txt')).toContain(`${sha256Hex(bytes)}  site-area-receipt.json`);
    expect(text(zip, 'site-README.txt')).toContain('site-area-receipt.json');
    const companionBytes = Object.fromEntries((passport.companions as { filename: string }[]).map((c) => [c.filename, extractEntry(zip, c.filename)!]));
    const verify = (receipt: Uint8Array): string => verifyScientificArtifactPassport(passport, { companionBytes: { ...companionBytes, 'site-area-receipt.json': receipt } } as never) as unknown as string;
    expect(JSON.stringify(verify(bytes))).not.toContain('CHANGED');
    expect(JSON.stringify(verify(new Uint8Array([...bytes, 32])))).toContain('ARTIFACT_CHANGED');
  });

  it('repeats the count, the support mask and the terrain from the same file', async () => {
    const { result, cloud, buffer } = await analysed();
    const receipt = parseAreaReceipt(text(pack(result), 'site-area-receipt.json'));
    const again = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'copy.copc.laz');
    // The repeat computes the terrain once. The two height comparisons below
    // re-read the same points with the same settings, so they reuse that
    // surface instead of building it twice more: the comparison against the
    // supplied heights is what they test, and three full builds pushed this
    // test past its limit under V8 coverage.
    const opts = { source: again.source, decoder: rawChunkDecoder, hierarchy: again.octree, compute: computeOnce() };
    const r = await reproduceAreaReceipt(receipt, opts);
    expect(r.checks.filter((c) => !c.same)).toEqual([]);
    expect(r.same).toBe(true);
    expect(r.dtm.sourcePointCount).toBe(result.dtm.sourcePointCount);
    const near = Float32Array.from(result.dtm.z, (z) => z + 0.0004);
    expect((await reproduceAreaReceipt(receipt, { ...opts, heights: near })).same).toBe(true);
    const off = Float32Array.from(result.dtm.z, (z) => z + 0.01);
    expect((await reproduceAreaReceipt(receipt, { ...opts, heights: off })).checks.at(-1)).toMatchObject({ name: 'terrain heights', same: false });
    expect(cloud.source.sourceDigest).toBe(again.source.sourceDigest);
  });

  it('of a boundary file states where the outline came from, and repeats from the outline it holds', async () => {
    const { plan, run, result, buffer } = await analysed({ boundary: true });
    const zip = pack(result);
    const json = text(zip, 'site-area-receipt.json');
    const receipt = parseAreaReceipt(json);
    expect(receipt.area).toMatchObject({ name: 'North pad', ring: run.basis.polygon });
    expect(receipt.area.imported).toEqual(plan.imported);
    expect(receipt.area.imported).toMatchObject({
      geometrySha256: readBoundary(boundaryText(POLYGON, 32613)).geometrySha256,
      from: 'WGS 84 longitude and latitude (OGC:CRS84)', toEpsg: 32613, fileVertices: POLYGON.length, transform: { maxDeviation: 0.01 },
    });
    // The drawn polygon's receipt has no such member, so its bytes are as before.
    expect(JSON.parse(text(pack((await analysed()).result), 'site-area-receipt.json')).area).not.toHaveProperty('imported');
    const passport = JSON.parse(text(zip, 'site-dtm.tif.olv-passport.json'));
    expect(passport.areaReceipt.sha256).toBe(sha256Hex(new TextEncoder().encode(json)));

    const again = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'copy.copc.laz');
    const from = { source: again.source, decoder: rawChunkDecoder, hierarchy: again.octree, compute: computeTerrainCore };
    const r = await reproduceAreaReceipt(receipt, from);
    expect(r.checks.filter((c) => !c.same)).toEqual([]);
    expect(r.same).toBe(true);
    // An outline changed after the run does not repeat it.
    const moved = { ...receipt, area: { ...receipt.area, ring: receipt.area.ring.map(([x, y], i): [number, number] => (i === 0 ? [x - 5, y] : [x, y])) } };
    expect((await reproduceAreaReceipt(moved, from)).same).toBe(false);
  });

  it('repeats a receipt made with a narrower margin with that margin, and says the margin differs from the one read now', async () => {
    const { result, buffer, run } = await analysed({ marginCells: 40 });
    expect(run.coreParams.ground).toBeUndefined();
    const json = text(pack(result), 'site-area-receipt.json');
    expect(parseAreaReceipt(json).margin).toMatchObject({ cells: 40, distance: 80 });
    const again = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'copy.copc.laz');
    const viewer = { streamingCloud: again, streamingDecoder: rawChunkDecoder, clouds: () => [] } as never;
    const outcome = await checkReceiptText(json, viewer, new AbortController().signal);
    expect(outcome).toMatchObject({ kind: 'done', same: true, notes: [receiptMarginNote(40)] });
    expect(receiptMarginNote(40)).toBe(
      `The receipt's margin is 40 cells, and this version reads ${AREA_MARGIN_CELLS}. The check repeated the receipt's 40 cells. `
        + `A new analysis of this area reads ${AREA_MARGIN_CELLS} cells, so cells near the polygon's edge can differ from the receipt.`,
    );
    expect(receiptMarginNote(AREA_MARGIN_CELLS)).toBeNull();
  });

  it('checks a receipt from the app against the open scan, and refuses what it cannot check', async () => {
    const { result, buffer } = await analysed();
    const json = text(pack(result), 'site-area-receipt.json');
    const again = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'copy.copc.laz');
    const viewer = { streamingCloud: again, streamingDecoder: rawChunkDecoder, clouds: () => [] } as never;
    const ok = await checkReceiptText(json, viewer, new AbortController().signal);
    expect(ok).toMatchObject({ kind: 'done', same: true, notes: [] });
    expect(ok.kind === 'done' && ok.checks.map((c) => c.name)).toEqual([
      'read status', 'nodes needed', 'nodes read', 'parts not read', 'points selected', 'Withheld points left out', 'edge tolerance', 'points in the scan file', 'area reaches past the scan',
      'points sent to the estimator', 'margin points', 'points offered to the ground filter', 'point positions', 'point classes', 'inside flags',
      'rules', 'grid', 'grid origin', 'grid extent', 'grid spacing', 'accepted ground returns', 'measured cells', 'filled cells', 'support mask', 'terrain heights',
    ]);

    const other = JSON.stringify({ ...JSON.parse(json), source: { ...JSON.parse(json).source, headFingerprint: 'olvsrc1-copc:other' } });
    expect(await checkReceiptText(other, viewer, new AbortController().signal)).toMatchObject({ kind: 'refused', message: expect.stringMatching(/not the source/) });
    const unnamed = JSON.stringify({ ...JSON.parse(json), source: { ...JSON.parse(json).source, headFingerprint: null } });
    expect(await checkReceiptText(unnamed, viewer, new AbortController().signal)).toMatchObject({ kind: 'refused', message: expect.stringMatching(/cannot be shown to be the same file/) });
    const huge = JSON.stringify({ ...JSON.parse(json), settings: { ...JSON.parse(json).settings, cellSizeM: 1e-9 } });
    expect(await checkReceiptText(huge, viewer, new AbortController().signal)).toMatchObject({ kind: 'refused', message: expect.stringMatching(/grid that cannot be repeated/) });
    expect(await checkReceiptText('{', viewer, new AbortController().signal)).toMatchObject({ kind: 'refused', message: expect.stringMatching(/not JSON/) });
    expect(await checkReceiptText(json, { streamingCloud: null, streamingDecoder: null, clouds: () => [] } as never, new AbortController().signal)).toMatchObject({ kind: 'refused' });
    const stop = new AbortController();
    stop.abort();
    expect(await checkReceiptText(json, viewer, stop.signal)).toEqual({ kind: 'cancelled' });
  });

  it('stops, rather than reporting on the open scan, when the scan it read was closed and another opened', async () => {
    const { result, buffer } = await analysed();
    const json = text(pack(result), 'site-area-receipt.json');
    const first = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'copy.copc.laz');
    const second = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'other.copc.laz');
    const viewer = { streamingCloud: first as unknown, streamingDecoder: rawChunkDecoder, clouds: () => [] };
    let decodes = 0;
    const swapping: ChunkDecoder = {
      decode: (chunk, meta, signal) => { if (++decodes === 1) viewer.streamingCloud = second; return rawChunkDecoder.decode(chunk, meta, signal); },
    };
    expect(await checkReceiptText(json, viewer as never, new AbortController().signal, swapping)).toEqual({ kind: 'stopped' });
  });

  it('shows what differs when a setting was changed, and refuses another file', async () => {
    const { result, cloud } = await analysed();
    const receipt = parseAreaReceipt(text(pack(result), 'site-area-receipt.json'));
    const opts = { source: cloud.source, decoder: rawChunkDecoder, hierarchy: cloud.octree, compute: computeTerrainCore };
    const moved: AreaReceipt = { ...receipt, area: { ...receipt.area, ring: receipt.area.ring.map(([x, y]) => [x + 3, y] as const) } };
    const r = await reproduceAreaReceipt(moved, opts);
    expect(r.same).toBe(false);
    expect(r.checks.find((c) => c.name === 'points selected')!.same).toBe(false);
    await expect(reproduceAreaReceipt({ ...receipt, source: { ...receipt.source, headFingerprint: 'olvsrc1-copc:other' } }, opts)).rejects.toThrow(/not the source/);
    expect(() => parseAreaReceipt('{"kind":"olv.area-analysis-receipt","version":2}')).toThrow(/version 2/);
    expect(() => parseAreaReceipt('{}')).toThrow(/not an area receipt/);
    expect(() => parseAreaReceipt('{"kind":"olv.area-analysis-receipt","version":1}')).toThrow(/missing fields/);
  });

  it('a check cancelled while the terrain is computed says cancelled, and the compute runs in a worker with the signal', async () => {
    const { result, buffer } = await analysed();
    const json = text(pack(result), 'site-area-receipt.json');
    const again = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'copy.copc.laz');
    const viewer = { streamingCloud: again, streamingDecoder: rawChunkDecoder, clouds: () => [] } as never;
    const signals: (AbortSignal | undefined)[] = [];
    let disposed = 0;
    // A worker that never finishes on its own and stops when its job is aborted.
    setTerrainCoreClientFactory(async () => ({
      computeCore: (_p, _n, _c, _cls, signal) => new Promise<never>((_, reject) => {
        signals.push(signal);
        signal?.addEventListener('abort', () => reject(new Error('Terrain analysis aborted')), { once: true });
      }),
      dispose: () => { disposed++; },
    }));
    try {
      const stop = new AbortController();
      const pending = checkReceiptText(json, viewer, stop.signal);
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      expect(signals[0]).toBe(stop.signal);
      stop.abort();
      expect(await pending).toEqual({ kind: 'cancelled' });
      expect(disposed).toBe(1);
    } finally {
      setTerrainCoreClientFactory(null);
    }
  });

  it('a check that fails for a reason other than a refusal logs it and shows a plain line, not the raw error', async () => {
    const { result, buffer } = await analysed();
    const json = text(pack(result), 'site-area-receipt.json');
    const again = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'copy.copc.laz');
    const viewer = { streamingCloud: again, streamingDecoder: rawChunkDecoder, clouds: () => [] } as never;
    const lazy = await import('../src/lazyChunks');
    const failWith = (err: Error) => vi.spyOn(lazy, 'loadComputeTerrainCoreAsync').mockRejectedValueOnce(err);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      failWith(new TypeError('Cannot read properties of undefined (reading \'z\')'));
      const broken = await checkReceiptText(json, viewer, new AbortController().signal);
      expect(broken).toEqual({ kind: 'failed', staleChunk: false, message: 'Receipt not checked: the check could not be run. Try again, and reload the page if it keeps failing.' });
      expect(logged).toHaveBeenCalledWith('OpenLiDARViewer: receipt check failed.', expect.any(TypeError));

      failWith(new TypeError('Failed to fetch dynamically imported module: https://h/assets/x.js'));
      const stale = await checkReceiptText(json, viewer, new AbortController().signal);
      expect(stale).toEqual({ kind: 'failed', staleChunk: true, message: chunkFailureText('The receipt check') });
      expect(JSON.stringify(stale)).not.toContain('https://h/assets');
      expect(logged).toHaveBeenCalledTimes(2);

      // A designed refusal keeps its own sentence and is not logged as a failure.
      const polar = JSON.stringify({ ...JSON.parse(json), settings: { ...JSON.parse(json).settings, isGeographic: true, latitudeDeg: 89.5 } });
      const refused = await checkReceiptText(polar, viewer, new AbortController().signal);
      expect(refused).toMatchObject({ kind: 'refused', message: expect.stringMatching(/latitude/i) });
      expect(logged).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    }
  });

  it('a file whose hierarchy is not whole passes its own receipt', async () => {
    const { result, cloud } = await analysed({ hierarchyGap: true });
    const json = text(pack(result), 'site-area-receipt.json');
    expect(parseAreaReceipt(json).read.status).toBe('partial');
    const viewer = { streamingCloud: cloud, streamingDecoder: rawChunkDecoder, clouds: () => [] } as never;
    const r = await checkReceiptText(json, viewer, new AbortController().signal);
    expect(r.kind === 'done' && r.checks.filter((c) => !c.same)).toEqual([]);
    expect(r).toMatchObject({ kind: 'done', same: true });
  });

  it('keeps a partial read partial', async () => {
    const { result } = await analysed({ spoil: true });
    const receipt = parseAreaReceipt(text(pack(result), 'site-area-receipt.json'));
    expect(receipt.read.status).toBe('partial');
    expect(receipt.read.nodesRead).toBeLessThan(receipt.read.nodesRequired);
    expect(receipt.read.problems).toEqual(['node 2-1-1-0 could not be read: offline']);
  });

  it('a local file gets its whole-file digest', async () => {
    const { result, buffer } = await analysed({ file: true });
    expect((await analysisSourceDigest(result, null)).sha256).toBe(sha256Hex(new Uint8Array(buffer)));
  });

  it('is not written for a surface that came from no area', async () => {
    const { result } = await analysed();
    const other = { ...result, dtm: { ...result.dtm } };
    expect(extractEntry(pack(other as never), 'site-area-receipt.json')).toBeNull();
  });
});

describe('sensitivity of a drawn area', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  it('reads the same points once more, runs the members and writes the two-band raster', async () => {
    const { result, cloud } = await analysed();
    const reads = vi.spyOn(cloud.source, 'readNodeChunk');
    const seen: number[] = [];
    const grids = await runDemSensitivity(result.dtm, (k) => seen.push(k));
    expect(seen).toEqual([0, 1, 2, 3]);
    expect(grids).toHaveLength(4);
    expect(reads.mock.calls.length).toBe(new Set(reads.mock.calls.map((c) => c[0].id)).size);
    expect(extractEntry(pack(result, { sensitivityGrids: grids }), 'site_sensitivity.tif')).not.toBeNull();
    // Member 2 is the canonical configuration, so it repeats the surface exactly.
    expect([...grids[2].z]).toEqual([...result.dtm.z]);
  });

  it('leaves the way to read its points again with the surface, for a review package', async () => {
    const { result, run } = await analysed();
    const points = await areaRereadOf(result.dtm)!();
    expect(areaInputDigests(points)).toEqual(run.receipt!.inputs);
    expect(areaRereadOf({ ...result.dtm })).toBeUndefined();
  });

  it('refuses a source that changed', async () => {
    const { plan, run, cloud } = await analysed();
    const inputs = run.receipt!.inputs;
    expect((await rereadArea(plan, inputs)).xyz.length).toBeGreaterThan(0);
    const orig = cloud.source.rereadDigest.bind(cloud.source);
    cloud.source.rereadDigest = async () => 'olvsrc1-copc:other';
    await expect(rereadArea(plan, inputs)).rejects.toThrow(/no longer gives the points/);
    cloud.source.rereadDigest = orig;
    await expect(rereadArea(plan, { ...inputs, classes: 'x' })).rejects.toThrow(/no longer gives the points/);
  });

  it('a cancel reaches the read and the run', async () => {
    const { result, cloud } = await analysed();
    const controller = new AbortController();
    const orig = cloud.source.readNodeChunk.bind(cloud.source);
    let stopped = false;
    cloud.source.readNodeChunk = (n, s) => { s?.addEventListener('abort', () => { stopped = true; }); controller.abort(); return orig(n, s); };
    await expect(runDemSensitivity(result.dtm, () => {}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(stopped).toBe(true));
  });
});

describe('a drawn area with a very long outline', () => {
  it('sizes the grid and the edge band of a 100,000-vertex polygon', () => {
    const [x0, y0, side, per] = [500_000, 4_000_000, 100, 25_000];
    const ring: [number, number][] = [];
    for (let i = 0; i < per; i++) ring.push([x0 + (side * i) / per, y0]);
    for (let i = 0; i < per; i++) ring.push([x0 + side, y0 + (side * i) / per]);
    for (let i = 0; i < per; i++) ring.push([x0 + side - (side * i) / per, y0 + side]);
    for (let i = 0; i < per; i++) ring.push([x0, y0 + side - (side * i) / per]);
    expect(ring).toHaveLength(100_000);
    const square: [number, number][] = [[x0, y0], [x0 + side, y0], [x0 + side, y0 + side], [x0, y0 + side]];
    const plan = (r: [number, number][]) => ({ ring: r, metresPerUnit: 1 }) as unknown as AreaPlan;
    expect(areaCellSize(plan(ring))).toBe(areaCellSize(plan(square)));
    const origin = [x0 + 10, y0 + 20, 0];
    expect(areaEdgePad(0.01, ring, origin)).toBe(areaEdgePad(0.01, square, origin));
  });
});

/** The least a receipt holds to be read, on a 1 by 1 area. */
const SMALL_RECEIPT = {
  kind: AREA_RECEIPT_KIND, version: AREA_RECEIPT_VERSION, area: { ring: [[0, 0], [1, 0], [1, 1]], bounds: [0, 0, 1, 1], reachesPastSource: false }, frame: { renderOrigin: [0, 0, 0] },
  units: { horizontalToMetres: 1, verticalToMetres: 1 }, margin: { cells: 40, distance: 40 }, grid: { origin: [0, 0], cellSize: 1, cols: 82, rows: 82 },
  selection: { edgeTolerance: 0.001, classesExcludedBeforeGround: [] }, source: { pointCount: 1, headFingerprint: null, sha256: null }, read: { status: 'complete', nodesRequired: 1, nodesRead: 1, problems: [] },
  counts: { selected: 1, withheldExcluded: 0, sentToEstimator: 1, marginPoints: 0, groundEligible: 1, acceptedGround: 1 }, inputs: { xyz: 'a', classes: 'd', inside: 'e' },
  result: { heights: 'b', supportMask: 'c', measuredCells: 1, filledCells: 0, heightTolerance: 0.001 },
};

describe('an edited area receipt', () => {
  const base = SMALL_RECEIPT;
  const parse = (settings: object, grid: object = base.grid) => () => parseAreaReceipt(JSON.stringify({ ...base, grid, settings }));
  it('refuses a cell size or extent that would build an unbounded grid', () => {
    const extent = { minH1: 0, minH2: 0, maxH1: 1, maxH2: 1 };
    expect(parse({ cellSizeM: 1, gridExtent: extent })).not.toThrow();
    expect(parse({ cellSizeM: 1e-6, gridExtent: extent })).toThrow(/cannot be repeated/);
    expect(parse({ cellSizeM: 0, gridExtent: extent })).toThrow(/cannot be repeated/);
    expect(parse({ cellSizeM: 1, gridExtent: { ...extent, maxH1: 1e9 } })).toThrow(/cannot be repeated/);
    expect(parse({ cellSizeM: 1, gridExtent: { ...extent, maxH2: 'x' } })).toThrow(/cannot be repeated/);
    expect(parse({ cellSizeM: 1, gridExtent: extent }, { ...base.grid, cols: 1e5, rows: 1e5 })).toThrow(/cannot be repeated/);
  });
});

describe('the settings of an edited area receipt', () => {
  const extent = { minH1: 0, minH2: 0, maxH1: 1, maxH2: 1 };
  const base = SMALL_RECEIPT;
  const parse = (settings: object) => () => parseAreaReceipt(JSON.stringify({ ...base, settings: { cellSizeM: 1, gridExtent: extent, ...settings } }));
  it('accepts every setting a run writes, with its own type', () => {
    expect(parse({
      ground: { maxWindowCells: 18, slope: 0.15, elevationThresholdM: 0.5, scalingFactorM: 1.25, maxElevationThresholdM: 2, floorPercentile: 5, openingMode: 'object-mask', structuringElement: 'diamond' },
      crs: 'EPSG:32613', horizontalEpsg: 32613, verticalEpsg: null, isGeographic: false, latitudeDeg: null, verticalUnitToMetres: 1,
      verticalScaleKnown: true, horizontalScaleKnown: true, horizontalUnitToMetres: 1, verticalDatum: null, verticalAxis: 'z',
    })).not.toThrow();
  });
  it('refuses a setting of the wrong type, or one this build does not know, before anything is read', () => {
    expect(parse({ latitudeDeg: 'north' })).toThrow(/latitudeDeg/);
    expect(parse({ isGeographic: 1 })).toThrow(/isGeographic/);
    expect(parse({ verticalAxis: 'x' })).toThrow(/verticalAxis/);
    expect(parse({ horizontalEpsg: 1.5 })).toThrow(/horizontalEpsg/);
    expect(parse({ ground: { slope: 'steep' } })).toThrow(/ground\.slope/);
    expect(parse({ ground: { openingMode: 'other' } })).toThrow(/ground\.openingMode/);
    expect(parse({ ground: [] })).toThrow(/ground/);
    expect(parse({ ground: { unknown: 1 } })).toThrow(/ground\.unknown/);
    expect(parse({ somethingNew: 1 })).toThrow(/somethingNew/);
    expect(parse({ somethingNew: 1 })).toThrow(/^This area receipt has a setting that cannot be repeated/);
  });
});
