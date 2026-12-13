/**
 * terrainClipGather.test.ts
 *
 * A terrain run with a clip box on reads only the points the clip keeps: the
 * sampler drops the rest before its stride, the runner stamps the result with
 * the clip and states it in the basis, an empty clip is refused in a sentence,
 * and a keep-inside box over a COPC stream can be read from the file as a
 * rectangle with a height range.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CLIP_KEEPS_NO_COMBINED_POINTS, CLIP_KEEPS_NO_POINTS, CLIP_KEEPS_NO_SHOWN_POINTS, CLIP_KEEPS_ONLY_WITHHELD, clipDeclineLeftLayersOut, clipDeclineReason, clipLayersLeftOut, sampleStridedTerrain, type ClipEmptyCause } from '../src/render/terrainStreamSample';
import { isWithheld } from '../src/science/withheldPolicy';
import { gatherDeclineCause } from '../src/terrain/gatherUpAxis';
import { makeClipBox, type ClipBox } from '../src/render/clip/clipBox';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { clipBoxHeights, clipBoxRing, terrainClipKey } from '../src/app/terrainClip';
import { CLIP_AREA_NAME, planClipBox, readPlannedArea, areaRunFrom, type AreaPlan } from '../src/app/areaAnalysis';
import { analysedBasisLine, isSampledBasis, areaBasisLine, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { buildAreaReceipt, parseAreaReceipt, areaReceiptBytes } from '../src/terrain/export/areaReceipt';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { buildStockpileCopc, rawChunkDecoder, OFFSET, STEP } from './fixtures/copc/stockpileCopc';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';

const on = (c: ClipBox): ClipBox => ({ ...c, enabled: true });

/** Six points on a line, x = 0..5. */
const line = (): Float32Array => Float32Array.from([0, 1, 2, 3, 4, 5].flatMap((x) => [x, 0, 0]));

describe('the sample under a clip box', () => {
  const inside = on(makeClipBox({ min: [1, -1, -1], max: [3, 1, 1] }));

  it('keeps only the points inside, or only those outside', () => {
    const a = sampleStridedTerrain([{ pos: line() }], [], 6, 100, false, { clip: inside })!;
    expect([...a.positions].filter((_, i) => i % 3 === 0)).toEqual([1, 2, 3]);
    expect(a.clip).toEqual({ kept: 3, total: 6, mode: 'keep-inside' });
    const b = sampleStridedTerrain([{ pos: line() }], [], 6, 100, false, { clip: { ...inside, mode: 'keep-outside' } })!;
    expect([...b.positions].filter((_, i) => i % 3 === 0)).toEqual([0, 4, 5]);
    expect(b.clip).toEqual({ kept: 3, total: 6, mode: 'keep-outside' });
  });

  it('tests a placed layer in the project frame, and a stream node as it is', () => {
    const placement = { sourceToProject: [10, 0, 0] } as never;
    const placed = sampleStridedTerrain([{ pos: line(), placement }], [], 6, 100, false, { clip: on(makeClipBox({ min: [12, -1, -1], max: [13, 1, 1] })) })!;
    expect([...placed.positions].filter((_, i) => i % 3 === 0)).toEqual([12, 13]);
    const node = sampleStridedTerrain([], [{ key: '0-0-0-0', pos: line() }], 6, 100, false, { clip: inside })!;
    expect(node.clip?.kept).toBe(3);
  });

  it('spends the point budget on the kept points', () => {
    const many = new Float32Array(3000);
    for (let i = 0; i < 1000; i++) many[i * 3] = i;
    // 100 of 1,000 points kept, budget 50: a stride of 2 over the kept ones,
    // where a stride over all would have left five.
    const clip = on(makeClipBox({ min: [0, -1, -1], max: [99, 1, 1] }));
    const s = sampleStridedTerrain([{ pos: many }], [], 1000, 50, false, { clip })!;
    expect(s.positions.length / 3).toBe(50);
    expect(s.sampled).toBe(true);
    expect(s.clip).toEqual({ kept: 100, total: 1000, mode: 'keep-inside' });
  });

  it('gives nothing when the clip keeps no point, and never keeps a point with no position', () => {
    expect(sampleStridedTerrain([{ pos: line() }], [], 6, 100, false, { clip: on(makeClipBox({ min: [50, 50, 50], max: [60, 60, 60] })) })).toBeNull();
    const nan = Float32Array.from([NaN, 0, 0, 9, 0, 0]);
    const out = sampleStridedTerrain([{ pos: nan }], [], 2, 100, false, { clip: { ...inside, mode: 'keep-outside' } })!;
    expect(out.clip?.kept).toBe(1);
    expect([...out.positions]).toEqual([9, 0, 0]);
  });

  /** The Withheld bit of the normalised classification-flag nibble. */
  const WITHHELD = 0x4;

  it('tells a box that keeps no point from a box whose kept points are all Withheld', () => {
    expect(isWithheld(WITHHELD)).toBe(true);
    const causes: ClipEmptyCause[] = [];
    const onClipEmpty = (c: ClipEmptyCause): void => { causes.push(c); };
    // x = 1..3 are inside; mark exactly those Withheld.
    const flags = Uint8Array.from([0, 1, 1, 1, 0, 0].map((w) => (w ? WITHHELD : 0)));
    expect(sampleStridedTerrain([{ pos: line(), flags }], [], 6, 100, false, { clip: inside, onClipEmpty })).toBeNull();
    expect(sampleStridedTerrain([{ pos: line() }], [], 6, 100, false, { clip: on(makeClipBox({ min: [50, 50, 50], max: [60, 60, 60] })), onClipEmpty })).toBeNull();
    expect(causes).toEqual(['withheld', 'clip']);
    expect(clipDeclineReason('withheld')).toBe(CLIP_KEEPS_ONLY_WITHHELD);
    expect(clipDeclineReason('clip')).toBe(CLIP_KEEPS_NO_POINTS);
    // The report drops the terrain lead from both, and they stay distinct.
    expect(CLIP_KEEPS_ONLY_WITHHELD.startsWith('Terrain analysis did not run. ')).toBe(true);
    expect(gatherDeclineCause(CLIP_KEEPS_ONLY_WITHHELD)).toMatch(/^The points the clip box keeps are marked Withheld/);
    expect(gatherDeclineCause(CLIP_KEEPS_ONLY_WITHHELD)).not.toMatch(/keeps none/);
    // The same box keeps those points when Withheld points are kept, and a
    // sample that is not empty never reports a cause.
    expect(sampleStridedTerrain([{ pos: line(), flags }], [], 6, 100, false, { clip: inside, onClipEmpty, includeWithheld: true })!.clip?.kept).toBe(3);
    expect(sampleStridedTerrain([{ pos: line(), flags }], [], 6, 100, false, { clip: { ...inside, mode: 'keep-outside' }, onClipEmpty })).not.toBeNull();
    expect(causes).toHaveLength(2);
  });

  it('reports no clip cause when no clip is on', () => {
    const onClipEmpty = vi.fn();
    const flags = new Uint8Array(6).fill(WITHHELD);
    expect(sampleStridedTerrain([{ pos: line(), flags }], [], 6, 100, false, { onClipEmpty })).toBeNull();
    expect(onClipEmpty).not.toHaveBeenCalled();
  });

  it('is unchanged with no clip or a clip that is off', () => {
    const plain = sampleStridedTerrain([{ pos: line() }], [], 6, 4, false)!;
    const off = sampleStridedTerrain([{ pos: line() }], [], 6, 4, false, { clip: { ...inside, enabled: false } })!;
    expect([...off.positions]).toEqual([...plain.positions]);
    expect(off.clip).toBeUndefined();
  });
});

describe('which layers a clip box keeps', () => {
  const keep = (min: [number, number, number], max: [number, number, number]): ClipBox => ({ box: { min, max }, mode: 'keep-inside', enabled: true });
  it('lists the layers it keeps any point of, without carrying them into a copy or a record', () => {
    const a = { name: 'a' }, b = { name: 'b' };
    const pa = new Float32Array([0, 0, 0, 1, 1, 1]), pb = new Float32Array([50, 50, 50]);
    const s = sampleStridedTerrain([{ pos: pa, source: a }, { pos: pb, source: b }], [], 3, 10, false, { clip: keep([-1, -1, -1], [2, 2, 2]) })!;
    expect(s.clip!.keptSources).toEqual([a]);
    expect(JSON.stringify(s.clip)).not.toContain('name');
    expect({ ...s.clip }).not.toHaveProperty('keptSources');
  });
  it('names the shown, unlocked layers when hidden or locked layers were not read', () => {
    expect(clipDeclineReason('clip', 'hidden-or-locked')).toBe(CLIP_KEEPS_NO_SHOWN_POINTS);
    expect(clipDeclineReason('clip')).toBe(CLIP_KEEPS_NO_POINTS);
    expect(clipDeclineReason('withheld', 'hidden-or-locked')).toBe(CLIP_KEEPS_ONLY_WITHHELD);
    expect(clipDeclineReason('withheld', 'not-combined')).toBe(CLIP_KEEPS_ONLY_WITHHELD);
  });
  it('keeps "loaded" in both reasons: the viewer may hold a sample of the file', () => {
    expect(CLIP_KEEPS_NO_SHOWN_POINTS).toMatch(/keeps none of the loaded points of the shown, unlocked layers/);
    expect(CLIP_KEEPS_NO_COMBINED_POINTS).toMatch(/keeps none of the loaded points analysis reads/);
  });
  it('says a shown layer is not combined, without asking to show or unlock, when no layer is hidden or locked', () => {
    expect(clipDeclineReason('clip', 'not-combined')).toBe(CLIP_KEEPS_NO_COMBINED_POINTS);
    expect(CLIP_KEEPS_NO_COMBINED_POINTS).toMatch(/not combined/);
    expect(CLIP_KEEPS_NO_COMBINED_POINTS).not.toMatch(/show and unlock|hidden|locked/);
    expect(clipDeclineLeftLayersOut(CLIP_KEEPS_NO_COMBINED_POINTS)).toBe(true);
    expect(clipDeclineLeftLayersOut(CLIP_KEEPS_NO_SHOWN_POINTS)).toBe(true);
    expect(clipDeclineLeftLayersOut(CLIP_KEEPS_NO_POINTS)).toBe(false);
  });
  it('picks the cause from the layers: hidden or locked first, then a shown layer or stream not read', () => {
    const shown = { mesh: { visible: true } }, hidden = { mesh: { visible: false } }, locked = { mesh: { visible: true }, locked: true };
    // Two georeferenced scans read, a third shown layer with no CRS left out.
    expect(clipLayersLeftOut([shown, shown, shown], 2, false)).toBe('not-combined');
    // One static scan read beside a stream that does not join.
    expect(clipLayersLeftOut([shown], 1, true)).toBe('not-combined');
    expect(clipLayersLeftOut([shown, hidden], 1, false)).toBe('hidden-or-locked');
    expect(clipLayersLeftOut([shown, locked], 1, false)).toBe('hidden-or-locked');
    expect(clipLayersLeftOut([shown, shown], 2, false)).toBe('none');
  });
  it('says a shown layer is not combined when one is left out beside a hidden or locked layer', () => {
    const shown = { mesh: { visible: true } }, hidden = { mesh: { visible: false } }, locked = { mesh: { visible: true }, locked: true };
    // Two shown layers, one read; the other is not combined. The hidden one is not the only layer left out.
    expect(clipLayersLeftOut([shown, shown, hidden], 1, false)).toBe('not-combined');
    expect(clipLayersLeftOut([shown, locked], 1, true)).toBe('not-combined');
    // Every shown, unlocked layer read: only the hidden or locked layer was left out.
    expect(clipLayersLeftOut([shown, shown, hidden], 2, false)).toBe('hidden-or-locked');
  });
});

describe('the basis of a clipped run', () => {
  it('states the clip, and counts as a sample', () => {
    const b: AnalysedBasis = { analysedPointCount: 300, declaredPointCount: 1000, coverage: 'full', loadStride: null, clip: { kept: 300, total: 1000, mode: 'keep-inside' } };
    expect(analysedBasisLine(b)).toBe('300 of 1,000 points (analysis subsample of the fully loaded scan); limited to the clip box: 300 of 1,000 loaded points kept, inside the box; whole-dataset support not claimed');
    expect(isSampledBasis(b)).toBe(true);
    const r: AnalysedBasis = { ...b, coverage: 'resident-only', residentPointCount: 800, clip: { kept: 400, total: 800, mode: 'keep-outside' } };
    expect(analysedBasisLine(r)).toMatch(/resident streaming set, 800 resident\); limited to the clip box: 400 of 800 loaded points kept, outside the box; whole-dataset/);
  });
});

/** A fake viewer whose gather the test controls, with a clip that can move. */
function harness(gather: () => unknown, decline: string | null = null) {
  const state = { clip: on(makeClipBox({ min: [0, 0, -10], max: [20, 20, 10] })) as ClipBox | null };
  const statuses: string[] = [];
  const update = vi.fn();
  const setContourFrame = vi.fn();
  const panel = {
    isVisible: () => true, setBusy: vi.fn(), setStatus: (t: string) => { statuses.push(t); }, update, setContourFrame,
    setDatasetStory: vi.fn(), levelOriginZ: () => undefined, resultRef: () => null, setStaleNotice: vi.fn(),
  };
  const viewer = {
    gatherTerrainPositions: vi.fn(gather), terrainGatherDecline: decline, clouds: () => ['scan-a'], getCloud: () => null,
    layerProjectOffset: () => null, streamingCloud: null, getClip: () => state.clip,
  };
  const UTM = { kind: 'projected', name: 'UTM 13N', epsg: 32613, linearUnitToMetres: 1, linearUnitKnown: true, linearUnit: 'metre' };
  const runner = createTerrainAnalysisRunner({
    getViewer: () => viewer as never,
    getAnalysePanel: () => panel as never,
    getActiveId: () => 'scan-a',
    crsService: { crsRevision: () => 0, current: () => UTM, context: () => spatialContextFrom(UTM as never) } as never,
    getScanFacts: () => ({ kind: 'static', coverage: 'full', crs: UTM, pointCount: 1000, hasRgb: false, hasIntensity: true, hasGpsTime: true,
      hasReturnNumber: true, hasPointSourceId: true, classification: 'none', groundClassified: false, hasBuildingClass: false }) as never,
  });
  return { runner, state, statuses, update, setContourFrame };
}

const clippedGather = () => {
  const positions = new Float32Array(20 * 20 * 3);
  for (let i = 0; i < 400; i++) positions.set([i % 20, Math.floor(i / 20), Math.sin(i)], i * 3);
  return { positions, groundIsDerived: true, residentOnly: false, sampled: false, totalPoints: 1000, sourceUpAxis: 'z', verticalAxisHint: 'z',
    withheldExcluded: true, withheldExcludedCount: 0, clip: { kept: 400, total: 1000, mode: 'keep-inside' } };
};

describe('a terrain run with a clip box on', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

  it('refuses in a sentence when the clip keeps no point', async () => {
    const h = harness(() => null, CLIP_KEEPS_NO_POINTS);
    await h.runner.run();
    expect(h.statuses.at(-1)).toBe(CLIP_KEEPS_NO_POINTS);
    expect(CLIP_KEEPS_NO_POINTS).toMatch(/clip box keeps none of the loaded points/);
    expect(CLIP_KEEPS_NO_POINTS.startsWith('Terrain analysis did not run. The clip box')).toBe(true);
    expect(h.update).not.toHaveBeenCalled();
  });

  it('says the kept points are Withheld when that is why the clip gather is empty', async () => {
    const h = harness(() => null, CLIP_KEEPS_ONLY_WITHHELD);
    await h.runner.run();
    expect(h.statuses.at(-1)).toBe(CLIP_KEEPS_ONLY_WITHHELD);
    expect(h.update).not.toHaveBeenCalled();
  });

  it('stamps the result with the clip it ran under and states the clip in the basis and the status', async () => {
    const h = harness(clippedGather);
    await h.runner.run();
    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.update.mock.calls[0][1]).toMatchObject({ targetId: 'scan-a', crsRevision: 0, clipKey: terrainClipKey(h.state.clip) });
    const basis = h.setContourFrame.mock.calls.at(-1)![0].analysedBasis as AnalysedBasis;
    expect(basis.clip).toEqual({ kept: 400, total: 1000, mode: 'keep-inside' });
    expect(analysedBasisLine(basis)).toMatch(/limited to the clip box: 400 of 1,000 loaded points kept, inside the box/);
    expect(h.statuses.at(-1)).toMatch(/Terrain analysis limited to the clip box: 400 of 1,000 loaded points kept, inside the box\./);
    expect(h.runner.clipKey()).toBe(terrainClipKey(h.state.clip));
  });

  it('drops a run whose clip changes before it lands', async () => {
    const h = harness(clippedGather);
    const pending = h.runner.run();
    h.state.clip = null;
    await pending;
    expect(h.update).not.toHaveBeenCalled();
    expect(h.runner.clipKey()).toBe('');
  });
});

describe('the clip box read from the file', () => {
  const UTM = { kind: 'projected', name: 'UTM 13N', epsg: 32613, linearUnitToMetres: 1, linearUnitKnown: true, linearUnit: 'metre' };
  const crs = { crsRevision: () => 0, current: () => UTM, context: () => spatialContextFrom(UTM as never) } as never;

  it('is a rectangle in plan and a height range, both in source coordinates', () => {
    const clip = on(makeClipBox({ min: [1, 2, 3], max: [4, 5, 6] }));
    expect(clipBoxRing(clip, [100, 200, 300])).toEqual([[101, 202], [104, 202], [104, 205], [101, 205]]);
    expect(clipBoxHeights(clip, [100, 200, 300])).toEqual([303, 306]);
  });

  it('says why it cannot be read', async () => {
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource((await buildStockpileCopc()).buffer), 's.copc.laz');
    const box = on(makeClipBox({ min: [0, 0, 0], max: [1, 1, 1] }));
    const why = (v: object): string => (planClipBox({ streamingCloud: cloud, streamingDecoder: rawChunkDecoder, clouds: () => [], getClip: () => box, ...v } as never, crs) as { refusal: string }).refusal;
    expect(why({ getClip: () => null })).toMatch(/Turn the clip box on/);
    expect(why({ getClip: () => ({ ...box, mode: 'keep-outside' }) })).toMatch(/keeps the inside/);
    expect(why({ getClip: () => on(makeClipBox({ min: [0, 0, 0], max: [0, 1, 1] })) })).toMatch(/no area in plan/);
    expect(why({ streamingCloud: null })).toMatch(/open COPC/);
    expect(why({ clouds: () => ['a'] })).toMatch(/Another scan/);
  });

  it('reads every point inside the box and its height range, and the receipt repeats it', async () => {
    const fixture = await buildStockpileCopc();
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(fixture.buffer), 's.copc.laz');
    const [ox, oy, oz] = cloud.renderOrigin;
    // Bounds off the record grid, so no record sits on a face.
    const lo = [850.5, 852.5, 25.0005], hi = [880.5, 878.5, 28.0005];
    const src = (v: number[]) => [v[0] + OFFSET[0], v[1] + OFFSET[1], v[2] + OFFSET[2]];
    const [sl, sh] = [src(lo), src(hi)];
    const clip = on(makeClipBox({ min: [sl[0] - ox, sl[1] - oy, sl[2] - oz], max: [sh[0] - ox, sh[1] - oy, sh[2] - oz] }));
    const plan = planClipBox({ streamingCloud: cloud, streamingDecoder: rawChunkDecoder, clouds: () => [], getClip: () => clip } as never, crs) as AreaPlan;
    expect(plan.name).toBe(CLIP_AREA_NAME);
    expect(plan.clipKey).toBe(terrainClipKey(clip));
    expect(plan.heightRange![0]).toBeCloseTo(sl[2], 6);
    const read = await readPlannedArea(plan);
    expect(read.problems).toEqual([]);
    const within = (r: { x: number; y: number; z: number }) =>
      r.x * STEP > lo[0] && r.x * STEP < hi[0] && r.y * STEP > lo[1] && r.y * STEP < hi[1] && r.z * STEP > lo[2] && r.z * STEP < hi[2];
    const expected = fixture.records.filter(within);
    expect(expected.length).toBeGreaterThan(20);
    // Fewer than the plan rectangle alone selects: the height range is applied.
    expect(fixture.records.filter((r) => r.x * STEP > lo[0] && r.x * STEP < hi[0] && r.y * STEP > lo[1] && r.y * STEP < hi[1]).length).toBeGreaterThan(expected.length);
    expect(read.pointsInside).toBe(expected.length);
    expect(read.withheldExcluded).toBe(expected.filter((r) => r.withheld).length);
    expect(read.insideUsed).toBe(expected.filter((r) => !r.withheld).length);
    for (let i = 0; i < read.xyz.length / 3; i++) {
      const z = read.xyz[i * 3 + 2];
      expect(z).toBeGreaterThanOrEqual(clip.box.min[2] - 1e-4);
      expect(z).toBeLessThanOrEqual(clip.box.max[2] + 1e-4);
    }
    const run = areaRunFrom(plan, read, crs, new AbortController().signal);
    expect(run.clipKey).toBe(plan.clipKey);
    expect(run.basis.heightRange).toEqual(plan.heightRange);
    expect(areaBasisLine(run.basis)).toMatch(/^Read from the source inside the clip box between heights 25\.001 and 28\.001: /);
    expect(areaBasisLine(run.basis)).toContain('points on the box edge included');
    const receipt = buildAreaReceipt({ run: run.receipt!, dtm: { cols: 1, rows: 1, sourcePointCount: 0, z: new Float32Array(1), coverage: new Uint8Array(1) } as never, sourceSha256: null, sourceSha256Note: 'n', software: 't' });
    expect(parseAreaReceipt(new TextDecoder().decode(areaReceiptBytes(receipt))).area.heightRange).toEqual(plan.heightRange);
  });
});
