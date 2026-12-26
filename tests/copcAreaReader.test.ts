/**
 * copcAreaReader.test.ts
 *
 * The drawn-area read of a COPC file: the same points and grid whatever the
 * display holds, equal to an independent crop of the whole file, with every
 * unreadable part reported and hostile hierarchies refused.
 */
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { StreamingScheduler } from '../src/render/streaming/StreamingScheduler';
import { streamingBudgets } from '../src/render/streaming/streamingBudget';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { boxReachesRing, ringSelects } from '../src/model/planRing';
import { AreaRefusedError, estimateCopcArea, readCopcArea, readCopcBox, readCopcCorridor, type AreaSource } from '../src/io/copc/copcAreaReader';
import { areaEdgeTolerance, decodeRecordsInArea } from '../src/io/copc/copcAreaFilter';
import { decompressChunk } from '../src/io/copc/copcChunkDecompress';
import { decodeRecords, type ChunkDecoder } from '../src/io/copc/copcChunkDecode';
import { getLazPerf } from '../src/io/lazDecode';
import { computeTerrainCore } from '../src/terrain/contour/analyseContours';
import { AREA_MARGIN_CELLS } from '../src/terrain/ground/areaReport';
import { areaCellSize, areaRunFrom, readPlannedArea, type AreaPlan } from '../src/app/areaAnalysis';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import {
  POLYGON, buildStockpileCopc, cropSelects, cropWholeFile, rawChunkDecoder, toPositions, type StockpileFixture,
} from './fixtures/copc/stockpileCopc';

const UTM = { kind: 'projected', name: 'UTM 13N', epsg: 32613, linearUnitToMetres: 1, linearUnitKnown: true, linearUnit: 'metre' } as never;
const crs = { crsRevision: () => 0, current: () => UTM, context: () => spatialContextFrom(UTM) } as never;
const sha = (a: Float32Array | Uint8Array): string =>
  createHash('sha256').update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)).digest('hex');
const open = (f: StockpileFixture): Promise<StreamingPointCloud> =>
  StreamingPointCloud.open(new ArrayBufferRangeSource(f.buffer.slice(0)), 'stockpile.copc.laz');
const planFor = (cloud: StreamingPointCloud, decoder: ChunkDecoder = rawChunkDecoder): AreaPlan =>
  ({ cloud, decoder, name: 'Polygon 1', ring: POLYGON, metresPerUnit: 1 });

/** Views in render-local space: everything, one corner, and nothing at all. */
const VIEWS = {
  wide: [1 / 256, 0, 0, 0, 0, 1 / 256, 0, 0, 0, 0, 1 / 256, 0, 0, 0, 0, 1],
  corner: [1 / 8, 0, 0, 0, 0, 1 / 8, 0, 0, 0, 0, 1 / 64, 0, 4, 4, 0.5, 1],
  away: [1 / 8, 0, 0, 0, 0, 1 / 8, 0, 0, 0, 0, 1 / 8, 0, -200, -200, 0, 1],
} as const;
const BUDGETS = {
  small: { ...streamingBudgets('low', true), pointBudget: 900 },
  high: streamingBudgets('high', false),
};

async function drain(s: StreamingScheduler): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const st = s.stats();
    if (st.queued === 0 && st.loading === 0) return;
    await new Promise((r) => setTimeout(r, 0));
  }
}

describe('a drawn area read from a COPC stockpile', () => {
  describe('camera and budget matrix', () => {
    let fixture: StockpileFixture;
    let crop: ReturnType<typeof cropWholeFile>;
    const residentSets = new Set<string>();
    const outcomes = new Set<string>();
    let compared = 0;

    beforeAll(async () => {
      fixture = await buildStockpileCopc();
      crop = cropWholeFile(fixture, AREA_MARGIN_CELLS * 250);
      expect(crop.wide.length).toBeGreaterThan(crop.used.length);
    });

    for (const [viewName, view] of Object.entries(VIEWS)) {
      for (const [budgetName, budget] of Object.entries(BUDGETS)) {
        // Each case decodes the stockpile again; under V8 coverage one takes about 40 s.
        it(`matches the whole-file crop for ${viewName} with the ${budgetName} budget`, { timeout: 120_000 }, async () => {
          const cloud = await open(fixture);
          const scheduler = new StreamingScheduler(cloud, rawChunkDecoder, { onNodeReady: () => {}, onNodeEvicted: () => {} }, budget);
          scheduler.update({ viewProjection: [...view], cameraPosition: [0, 0, 0] });
          await drain(scheduler);
          residentSets.add(cloud.octree.nodes().filter((n) => n.state === 'resident').map((n) => n.record.id).sort().join(' '));

          const read = await readPlannedArea(planFor(cloud));
          expect(read.problems).toEqual([]);
          expect(areaCellSize(planFor(cloud))).toBe(0.25);
          const run = areaRunFrom(planFor(cloud), read, crs, new AbortController().signal);
          // A 1 m cell, so the void fill of a 1 m point grid does not dominate the test.
          const coreParams = { ...run.coreParams, cellSizeM: 1 };
          const core = computeTerrainCore(read.xyz, coreParams);
          outcomes.add([
            sha(read.xyz), sha(read.classification), read.pointsInside, read.withheldExcluded,
            core.dtm.originH1, core.dtm.originH2, core.dtm.cellSizeM, core.dtm.cols, core.dtm.rows,
            sha(core.dtm.z), sha(core.dtm.coverage), sha(read.inside), core.dtm.counts.join(), sha(core.dtm.confidence),
          ].join('|'));

          const expected = toPositions(crop.wide, cloud.renderOrigin);
          expect(read.pointsInside).toBe(crop.selected.length);
          expect(read.withheldExcluded).toBe(crop.selected.length - crop.used.length);
          expect(sha(read.xyz)).toBe(sha(expected));
          expect([...read.classification]).toEqual(crop.wide.map((r) => r.cls));
          const inside = Uint8Array.from(crop.wide, (r) => (cropSelects(r.x, r.y) ? 1 : 0));
          expect(sha(read.inside)).toBe(sha(inside));
          expect(read.insideUsed).toBe(crop.used.length);
          const independent = computeTerrainCore(expected, {
            ...coreParams, classification: Uint8Array.from(crop.wide, (r) => r.cls), areaReport: { ...coreParams.areaReport!, inside },
          });
          expect(sha(core.dtm.z)).toBe(sha(independent.dtm.z));
          expect(sha(core.dtm.coverage)).toBe(sha(independent.dtm.coverage));
          compared++;
        });
      }
    }

    afterAll(() => {
      expect(compared).toBe(6);
      // The display really was different from run to run; the result was not.
      expect(residentSets.size).toBeGreaterThanOrEqual(3);
      expect(outcomes.size).toBe(1);
    });
  });

  it('holds points in the root, its children and their children, on the edge and one step off it', async () => {
    const f = await buildStockpileCopc();
    const depths = new Set<number>();
    for (const [id, recs] of f.nodes) if (recs.some((r) => cropSelects(r.x, r.y))) depths.add(Number(id[0]));
    expect([...depths].sort()).toEqual([0, 1, 2]);
    expect(cropSelects(840_000, 862_000)).toBe(true);
    expect(cropSelects(839_999, 862_000)).toBe(false);
  });

  it('reads only the pages and nodes that reach the polygon, each once', async () => {
    const f = await buildStockpileCopc();
    const cloud = await open(f);
    const reads: string[] = [];
    const s = cloud.source;
    const source: AreaSource = {
      metadata: s.metadata, cube: s.cube, rootPage: s.rootPage,
      loadChildPage: (ref, sig) => { reads.push(`page ${ref.pageOffset}`); return s.loadChildPage(ref, sig); },
      readNodeChunk: (n, sig) => { reads.push(n.id); return s.readNodeChunk(n, sig); },
    };
    const ring = [[500_833, 4_649_833], [500_836, 4_649_833], [500_836, 4_649_836]] as const;
    const read = await readCopcArea({ source, decoder: rawChunkDecoder, ring, renderOrigin: cloud.renderOrigin });
    expect(reads).toHaveLength(new Set(reads).size);
    expect(reads.filter((r) => r.startsWith('page'))).toHaveLength(1);
    expect(reads.filter((r) => !r.startsWith('page'))).toEqual(['0-0-0-0', '1-0-0-0', '2-1-1-0']);
    expect(read.complete).toBe(true);
  });

  it('a required node that cannot be read makes the result incomplete, and says which', async () => {
    const cloud = await open(await buildStockpileCopc());
    const target = cloud.octree.nodes().map((n) => n.record).find((n) => n.id === '2-1-1-0')!;
    cloud.source.readNodeChunk = ((orig) => (n, sig) =>
      n.id === target.id ? Promise.reject(new Error('network down')) : orig.call(cloud.source, n, sig))(cloud.source.readNodeChunk);
    const read = await readPlannedArea(planFor(cloud));
    expect(read.complete).toBe(false);
    expect(read.problems).toEqual([`node ${target.id} could not be read: network down`]);
    expect(read.nodesRead).toBe(read.nodesRequired - 1);
    const run = areaRunFrom(planFor(cloud), read, crs, new AbortController().signal);
    expect(run.basis.complete).toBe(false);
    expect(computeTerrainCore(read.xyz, { ...run.coreParams, cellSizeM: 1 }).dtm.coverageMode).toBe('sampled');
    // The grid is the polygon's, so the missing node leaves a hole and does not move it.
    const whole = areaRunFrom(planFor(cloud), await readCopcArea({
      source: (await open(await buildStockpileCopc())).source, decoder: rawChunkDecoder, ring: POLYGON, renderOrigin: cloud.renderOrigin,
    }), crs, new AbortController().signal);
    expect(run.coreParams.gridExtent).toEqual(whole.coreParams.gridExtent);
  });

  it('a required hierarchy page that cannot be read, or comes back short, makes the result incomplete', async () => {
    const cloud = await open(await buildStockpileCopc());
    const s = cloud.source;
    const orig = s.loadChildPage.bind(s);
    const read = (loadChildPage: AreaSource['loadChildPage']) => readCopcArea({
      source: { metadata: s.metadata, cube: s.cube, rootPage: s.rootPage, loadChildPage, readNodeChunk: s.readNodeChunk.bind(s) },
      decoder: rawChunkDecoder, ring: POLYGON, renderOrigin: cloud.renderOrigin,
    });
    const failed = await read((ref, sig) => (ref.key.x === 1 && ref.key.y === 1 ? Promise.reject(new Error('503')) : orig(ref, sig)));
    expect(failed.problems).toEqual(['hierarchy page 1-1-1-0 could not be read: 503']);
    const short = await read(async (ref, sig) => {
      const p = await orig(ref, sig);
      return { ...p, nodes: p.nodes.slice(0, -1) };
    });
    expect(short.problems.length).toBeGreaterThan(0);
    expect(short.problems.every((p) => p.endsWith('came back short'))).toBe(true);
    expect(short.complete).toBe(false);
  });

  it('reads two hierarchy pages at a time and takes them in the listed order', async () => {
    const cloud = await open(await buildStockpileCopc());
    const s = cloud.source;
    const orig = s.loadChildPage.bind(s);
    /** Pages answer one at a time, the last one asked for first. Every other page fails, or lists the one before it again. */
    const read = async (fault: 'none' | 'fails' | 'repeats', signal?: AbortSignal, onWaiting?: (signals: AbortSignal[]) => void) => {
      const waiting: Array<{ go: () => void; signal: AbortSignal }> = [];
      const asked: number[] = [];
      let most = 0;
      let ended = false;
      const run = readCopcArea({
        source: {
          metadata: s.metadata, cube: s.cube, rootPage: s.rootPage, readNodeChunk: s.readNodeChunk.bind(s),
          loadChildPage: async (ref, sig) => {
            const nth = asked.push(ref.pageOffset);
            await new Promise<void>((go, stop) => { waiting.push({ go, signal: sig! }); sig?.addEventListener('abort', () => stop(sig.reason)); });
            if (fault === 'fails' && nth % 2 === 1) throw new Error('503');
            const page = await orig(ref, sig);
            return fault === 'repeats' ? { ...page, childPages: [...page.childPages, { ...ref, pageOffset: asked[0]! }] } : page;
          },
        },
        decoder: rawChunkDecoder, ring: POLYGON, renderOrigin: cloud.renderOrigin, signal,
      }).finally(() => { ended = true; });
      run.catch(() => {});
      while (!ended) {
        await new Promise((r) => { setImmediate(r); });
        most = Math.max(most, waiting.length);
        onWaiting?.(waiting.map((w) => w.signal));
        waiting.pop()?.go();
      }
      return { result: await run, asked, most };
    };
    const listed = s.rootPage.childPages.map((ref) => ref.pageOffset);
    const sound = await read('none');
    expect(sound.most).toBe(2);
    expect(sound.asked).toEqual(listed);
    expect(sound.result).toEqual(await readCopcArea({ source: s, decoder: rawChunkDecoder, ring: POLYGON, renderOrigin: cloud.renderOrigin }));
    expect(sound.result.complete).toBe(true);
    const name = (i: number): string => { const { depth, x, y, z } = s.rootPage.childPages[i]!.key; return `${depth}-${x}-${y}-${z}`; };
    const failed = await read('fails');
    expect(failed.result.problems).toEqual(listed.flatMap((_, i) => (i % 2 === 0 ? [`hierarchy page ${name(i)} could not be read: 503`] : [])));
    const repeated = await read('repeats');
    expect(repeated.result.problems).toEqual(listed.map((_, i) => `hierarchy page ${name(i)} repeats a page already read`));
    const controller = new AbortController();
    let last: AbortSignal[] = [];
    await expect(read('none', controller.signal, (signals) => { if (signals.length === 2) { last = signals; controller.abort(); } })).rejects.toMatchObject({ name: 'AbortError' });
    expect(last.map((x) => x.aborted)).toEqual([true, true]);
  });

  it('cancels: the promise rejects with an abort and the reads in flight are aborted', async () => {
    const cloud = await open(await buildStockpileCopc());
    const s = cloud.source;
    const controller = new AbortController();
    const seen: AbortSignal[] = [];
    const source: AreaSource = {
      metadata: s.metadata, cube: s.cube, rootPage: s.rootPage, loadChildPage: s.loadChildPage.bind(s),
      readNodeChunk: (n, sig) => {
        seen.push(sig!);
        if (seen.length === 2) controller.abort();
        return s.readNodeChunk(n, sig);
      },
    };
    const run = readCopcArea({ source, decoder: rawChunkDecoder, ring: POLYGON, renderOrigin: cloud.renderOrigin, signal: controller.signal });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen.every((x) => x.aborted)).toBe(true);
  });

  it('refuses an area above the estimator or candidate ceiling and never thins it', async () => {
    const cloud = await open(await buildStockpileCopc());
    const opts = { source: cloud.source, decoder: rawChunkDecoder, ring: POLYGON, renderOrigin: cloud.renderOrigin };
    await expect(readCopcArea({ ...opts, maxPoints: 100 })).rejects.toThrow(/more than 100 points.*Nothing was thinned/s);
    let reads = 0;
    const source = { ...opts.source, metadata: cloud.source.metadata, cube: cloud.source.cube, rootPage: cloud.source.rootPage,
      loadChildPage: cloud.source.loadChildPage.bind(cloud.source), readNodeChunk: () => { reads++; return Promise.reject(new Error('read')); } } as AreaSource;
    await expect(readCopcArea({ ...opts, source, maxCandidatePoints: 100 })).rejects.toBeInstanceOf(AreaRefusedError);
    expect(reads).toBe(0);
    const within = await readCopcArea({ ...opts, maxPoints: cropWholeFile(await buildStockpileCopc()).used.length });
    expect(within.complete).toBe(true);
  });
});

describe('an edge-test ceiling', () => {
  /** The fixture's polygon with every edge cut in 200, slightly waved so no two pieces are in line. */
  const FINE = POLYGON.flatMap(([ax, ay], k) => {
    const [bx, by] = POLYGON[(k + 1) % POLYGON.length]!;
    return Array.from({ length: 200 }, (_, i) => {
      const t = i / 200, w = i % 2 === 0 ? 0 : 0.0301;
      return [ax + t * (bx - ax) - w * Math.sign(by - ay), ay + t * (by - ay) + w * Math.sign(bx - ax)] as const;
    });
  });

  it('gives the same points through the index as with every edge tested', { timeout: 60_000 }, async () => {
    const f = await buildStockpileCopc();
    const cloud = await open(f);
    for (const ring of [FINE, [...FINE].reverse(), POLYGON]) {
      for (const margin of [0, 6]) {
        const seen: boolean[] = [];
        const decoder: ChunkDecoder = { decode: (c, m, s) => { seen.push(m.area!.indexed !== undefined); return rawChunkDecoder.decode(c, m, s); } };
        const opts = { source: cloud.source, decoder, ring, margin, renderOrigin: cloud.renderOrigin };
        const full = await readCopcArea(opts);
        // Every edge for every point would be over this; the index is well under it.
        const looked = await readCopcArea({ ...opts, edgeTestCeiling: f.records.length * ring.length / 3 });
        expect(new Set(seen.slice(0, seen.length / 2))).toEqual(new Set([false]));
        expect(new Set(seen.slice(seen.length / 2))).toEqual(new Set([true]));
        expect(looked).toEqual(full);
        expect(looked.pointsInside).toBeGreaterThan(1000);
        // Under the ceiling every edge is tested, as without one.
        expect(await readCopcArea({ ...opts, edgeTestCeiling: 1e12 })).toEqual(full);
      }
    }
  });

  it('refuses when even the index passes it, and says to use a smaller boundary', async () => {
    const cloud = await open(await buildStockpileCopc());
    const run = readCopcArea({
      source: cloud.source, decoder: rawChunkDecoder, ring: FINE, margin: 6, renderOrigin: cloud.renderOrigin, edgeTestCeiling: 50, smallerHint: 'Use a smaller boundary.',
    });
    await expect(run).rejects.toBeInstanceOf(AreaRefusedError);
    await expect(run).rejects.toThrow(/1,000 edges takes more than 50 edge tests.*Use a smaller boundary/s);
  });

  it('states what a read will take before it, from the nodes alone', async () => {
    const cloud = await open(await buildStockpileCopc());
    const nodes = cloud.octree.nodes().map((n) => n.record);
    const estimate = estimateCopcArea({ source: cloud.source, ring: POLYGON, margin: 6, nodes });
    const read = await readCopcArea({ source: cloud.source, decoder: rawChunkDecoder, ring: POLYGON, margin: 6, renderOrigin: cloud.renderOrigin });
    expect(estimate.nodes).toBe(read.nodesRequired);
    expect(estimate.edgeTolerance).toBe(read.edgeTolerance);
    expect(estimate.points).toBeGreaterThanOrEqual(read.pointsInside);
    expect(estimate.refusal).toBeNull();
    const huge = nodes.map((n) => ({ ...n, pointCount: 100_000_000 }));
    expect(estimateCopcArea({ source: cloud.source, ring: POLYGON, nodes: huge, smallerHint: 'Use a smaller boundary.' }).refusal).toMatch(/above the limit of 200,000,000 points or 2,048 MiB. Use a smaller boundary/);
    const heavy = nodes.map((n) => ({ ...n, byteSize: 1024 ** 3 }));
    expect(estimateCopcArea({ source: cloud.source, ring: POLYGON, nodes: heavy }).refusal).toMatch(/MiB.*Draw a smaller area/);
  });
});

describe('the margin round a drawn area', { timeout: 60_000 }, () => {
  it('changes no point inside, and only the inside is counted', async () => {
    const cloud = await open(await buildStockpileCopc());
    const opts = { source: cloud.source, decoder: rawChunkDecoder, ring: POLYGON, renderOrigin: cloud.renderOrigin };
    const bare = await readCopcArea(opts);
    const wide = await readCopcArea({ ...opts, margin: 10 });
    expect(wide.pointsInside).toBe(bare.pointsInside);
    expect(wide.insideUsed).toBe(bare.insideUsed);
    expect(wide.withheldExcluded).toBe(bare.withheldExcluded);
    expect(bare.inside.every((v) => v === 1)).toBe(true);
    const picked: number[] = [];
    wide.inside.forEach((v, i) => { if (v) picked.push(...wide.xyz.subarray(i * 3, i * 3 + 3)); });
    expect(sha(Float32Array.from(picked))).toBe(sha(bare.xyz));
    expect(wide.xyz.length).toBeGreaterThan(bare.xyz.length);
    await expect(readCopcArea({ ...opts, margin: -1 })).rejects.toThrow(RangeError);
  });

  it('a node only the margin needs is required too', async () => {
    const cloud = await open(await buildStockpileCopc());
    const opts = { source: cloud.source, decoder: rawChunkDecoder, renderOrigin: cloud.renderOrigin };
    const ring = [[500_833, 4_649_833], [500_836, 4_649_833], [500_836, 4_649_836]] as const;
    const bare = await readCopcArea({ ...opts, ring });
    const wide = await readCopcArea({ ...opts, ring, margin: 40 });
    expect(wide.nodesRequired).toBeGreaterThan(bare.nodesRequired);
    expect(wide.pointsInside).toBe(bare.pointsInside);
    const orig = cloud.source.readNodeChunk.bind(cloud.source);
    cloud.source.readNodeChunk = (n, sig) => (n.id === '2-2-2-0' ? Promise.reject(new Error('offline')) : orig(n, sig));
    expect((await readCopcArea({ ...opts, ring })).complete).toBe(true);
    expect((await readCopcArea({ ...opts, ring, margin: 40 })).problems).toEqual(['node 2-2-2-0 could not be read: offline']);
  });

  /** A 1 m cell run of a square area; a wider run is the same points read further out. */
  async function square(x0: number, x1: number, marginCells: number) {
    const cloud = await open(await buildStockpileCopc());
    const ring = ([[x0, x0], [x1, x0], [x1, x1], [x0, x1]] as const).map(([x, y]) => [500_000 + x, 4_649_000 + y] as const);
    const read = await readCopcArea({ source: cloud.source, decoder: rawChunkDecoder, ring, renderOrigin: cloud.renderOrigin, margin: marginCells });
    const run = areaRunFrom({ ...planFor(cloud), ring }, read, crs, new AbortController().signal);
    const core = computeTerrainCore(read.xyz, { ...run.coreParams, cellSizeM: 1, areaReport: { ...run.coreParams.areaReport!, marginCells } });
    return { read, run, core };
  }

  it('an area smaller than its margin still reports only itself', async () => {
    const { read, run, core } = await square(880, 886, 30);
    expect(read.complete).toBe(true);
    expect(read.xyz.length / 3).toBeGreaterThan(20 * read.insideUsed);
    expect(core.dtm.cols).toBeLessThanOrEqual(8);
    expect(core.dtm.rows).toBeLessThanOrEqual(8);
    expect(core.dtm.originH1).toBe(run.coreParams.gridExtent!.minH1);
    expect(core.dtm.analyzedPointCount).toBeLessThanOrEqual(read.insideUsed);
    expect(core.cellStatusTally.measured).toBeGreaterThan(0);
    expect(core.surface.obstructionBasis.pointsRead).toBe(read.insideUsed);
  });

  it('gives the edge the heights a wider run gives it, which a read without a margin does not', async () => {
    // The stockpile flank crosses this area's edge, so the opening there needs points beyond it.
    const want = await square(845, 869, AREA_MARGIN_CELLS + 15);
    const got = await square(845, 869, AREA_MARGIN_CELLS);
    const bare = await square(845, 869, 0);
    expect(got.core.dtm.cols).toBe(want.core.dtm.cols);
    expect(sha(got.core.dtm.z)).toBe(sha(want.core.dtm.z));
    expect(sha(got.core.dtm.coverage)).toBe(sha(want.core.dtm.coverage));
    expect(sha(bare.core.dtm.z)).not.toBe(sha(want.core.dtm.z));
    // Slopes on the edge read real neighbours.
    const edge = (c: typeof got): number => c.core.surface.relief.synthesised.reduce((a, b) => a + b, 0);
    expect(edge(got)).toBeLessThan(edge(bare));
  });

  it('leaves a cell the polygon does not reach empty, and keeps every cell it does', async () => {
    const cloud = await open(await buildStockpileCopc());
    const read = await readPlannedArea(planFor(cloud));
    const run = areaRunFrom(planFor(cloud), read, crs, new AbortController().signal);
    const { dtm } = computeTerrainCore(read.xyz, { ...run.coreParams, cellSizeM: 1 });
    const ring = run.coreParams.areaReport!.ring;
    let outside = 0;
    for (let i = 0; i < dtm.z.length; i++) {
      const x = dtm.originH1 + (i % dtm.cols);
      const y = dtm.originH2 + Math.floor(i / dtm.cols);
      if (boxReachesRing(ring, [x, y, x + 1, y + 1], 0.01)) {
        expect(dtm.coverage[i], `${i}`).toBeGreaterThan(0);
      } else if (!boxReachesRing(ring, [x, y, x + 1, y + 1], 0.02)) {
        outside++;
        expect([dtm.coverage[i], dtm.counts[i], Number.isNaN(dtm.z[i])]).toEqual([0, 0, true]);
      }
    }
    expect(outside).toBeGreaterThan(100);
  });
});

describe('parents and children', () => {
  it('counts every stored record once: a polygon over the whole file reads exactly the file', async () => {
    const f = await buildStockpileCopc();
    const cloud = await open(f);
    const ring = [[500_800, 4_649_800], [500_928, 4_649_800], [500_928, 4_649_928], [500_800, 4_649_928]] as const;
    const read = await readCopcArea({ source: cloud.source, decoder: rawChunkDecoder, ring, renderOrigin: cloud.renderOrigin });
    expect(read.complete).toBe(true);
    expect(read.pointsInside).toBe(f.records.length);
    expect(read.pointsInside).toBe(cloud.sourcePointCount);
    expect(read.nodesRead).toBe(f.nodes.size);
  });

  it('a location held by a parent and its child gives its two records, once each', async () => {
    const f = await buildStockpileCopc();
    // The edge points are written over grid points, so some places are stored at two depths.
    const at = new Map<string, Set<number>>();
    for (const [id, recs] of f.nodes) for (const r of recs) {
      const k = `${r.x},${r.y}`;
      (at.get(k) ?? at.set(k, new Set()).get(k)!).add(Number(id[0]));
    }
    const [x, y] = [...at].find(([k, d]) => d.size > 1 && cropSelects(Number(k.split(',')[0]), Number(k.split(',')[1])))![0].split(',').map(Number);
    const stored = [...f.nodes.values()].flat().filter((r) => r.x === x && r.y === y).length;
    const cloud = await open(f);
    const [cx, cy] = [500_000 + x / 1000, 4_649_000 + y / 1000];
    const ring = [[cx - 0.0001, cy - 0.0001], [cx + 0.0001, cy - 0.0001], [cx, cy + 0.0001]] as const;
    const read = await readCopcArea({ source: cloud.source, decoder: rawChunkDecoder, ring, renderOrigin: cloud.renderOrigin });
    expect(stored).toBeGreaterThan(1);
    expect(read.pointsInside).toBe(stored);
  });
});

describe('a hostile or inconsistent hierarchy', () => {
  async function base() {
    const cloud = await open(await buildStockpileCopc());
    const s = cloud.source;
    return { cloud, s, loadChildPage: s.loadChildPage.bind(s), readNodeChunk: s.readNodeChunk.bind(s) };
  }
  const run = (cloud: StreamingPointCloud, source: AreaSource, decoder: ChunkDecoder = rawChunkDecoder) =>
    readCopcArea({ source, decoder, ring: POLYGON, renderOrigin: cloud.renderOrigin });

  it('a page cycle ends and is reported', async () => {
    const { cloud, s, loadChildPage, readNodeChunk } = await base();
    const r = await run(cloud, { metadata: s.metadata, cube: s.cube, rootPage: s.rootPage, readNodeChunk,
      loadChildPage: async (ref, sig) => ({ ...await loadChildPage(ref, sig), childPages: [ref] }) });
    expect(r.complete).toBe(false);
    expect(r.problems.some((p) => p.includes('repeats a page already read'))).toBe(true);
  });

  it('endless fresh pages stop at the page limit', { timeout: 60_000 }, async () => {
    const { cloud, s, readNodeChunk } = await base();
    let at = 1_000_000;
    const r = await run(cloud, { metadata: s.metadata, cube: s.cube, rootPage: s.rootPage, readNodeChunk,
      loadChildPage: async (ref) => ({ nodes: [], emptyKeys: [], errors: [], childPages: [{ key: ref.key, pageOffset: at += 32, pageSize: 32 }] }) });
    expect(r.pagesRead).toBeLessThanOrEqual(4096);
    expect(r.problems.some((p) => p.includes('the rest was not read'))).toBe(true);
  });

  it('a node listed twice, two nodes over the same bytes, and a node outside its page are reported and read once', async () => {
    const { cloud, s, loadChildPage, readNodeChunk } = await base();
    const root = s.rootPage.nodes[0];
    const sound = await run(cloud, s);
    for (const [extra, want] of [
      [root, 'listed more than once'],
      [{ ...root, id: '1-0-0-1', key: { depth: 1, x: 0, y: 0, z: 1 } }, 'name the same bytes'],
    ] as const) {
      const r = await run(cloud, { metadata: s.metadata, cube: s.cube, loadChildPage, readNodeChunk,
        rootPage: { ...s.rootPage, nodes: [root, extra] } });
      expect(r.problems.some((p) => p.includes(want))).toBe(true);
      expect(r.pointsInside).toBe(sound.pointsInside);
    }
    const stray = await run(cloud, { metadata: s.metadata, cube: s.cube, rootPage: s.rootPage, readNodeChunk,
      loadChildPage: async (ref, sig) => { const p = await loadChildPage(ref, sig); return { ...p, nodes: [...p.nodes, root] }; } });
    expect(stray.problems.some((p) => p.includes('not beneath it'))).toBe(true);
    expect(stray.pointsInside).toBe(sound.pointsInside);
  });

  it('two nodes whose byte ranges overlap in part are reported by the area, box and corridor reads', async () => {
    const { cloud, s, loadChildPage, readNodeChunk } = await base();
    const root = s.rootPage.nodes[0];
    const read = (shift: number) => {
      const second = { ...root, id: '1-0-0-1', key: { depth: 1, x: 0, y: 0, z: 1 }, byteOffset: root.byteOffset + shift };
      const source = { metadata: s.metadata, cube: s.cube, loadChildPage, readNodeChunk, rootPage: { ...s.rootPage, nodes: [root, second], childPages: [] } };
      const common = { source, decoder: rawChunkDecoder, renderOrigin: cloud.renderOrigin, maxKept: 1e6 };
      const { center: c, halfsize: h } = s.cube;
      const [ox, oy, oz] = cloud.renderOrigin;
      return Promise.all([
        run(cloud, source),
        readCopcBox({ ...common, box: { min: [c[0] - h - ox, c[1] - h - oy, c[2] - h - oz], max: [c[0] + h - ox, c[1] + h - oy, c[2] + h - oz] } }),
        readCopcCorridor({ ...common, ring: POLYGON, accepts: () => true }),
      ]);
    };
    const said = 'nodes 0-0-0-0 and 1-0-0-1 state overlapping byte ranges';
    for (const r of await read(30)) {
      expect(r.problems).toContain(said);
      expect(r.complete).toBe(false);
    }
    // Control: the ranges touch.
    for (const r of await read(root.byteSize)) expect(r.problems).not.toContain(said);
  });

  it('a count that disagrees, and points outside their node, are reported', async () => {
    const { cloud, s } = await base();
    const liar: ChunkDecoder = { decode: async (c, m, sig) => {
      const d = await rawChunkDecoder.decode(c, m, sig);
      return { ...d, area: { ...d.area!, tested: d.area!.tested - 1, outsideNode: 2 } };
    } };
    const r = await run(cloud, s, liar);
    expect(r.problems.some((p) => p.includes('where the hierarchy states'))).toBe(true);
    expect(r.problems.some((p) => p.includes('outside its own box'))).toBe(true);
  });

  it('a decoder that ignores the polygon is never trusted', async () => {
    const { cloud, s } = await base();
    const r = await run(cloud, s, { decode: (c, m) => rawChunkDecoder.decode(c, { ...m, area: undefined }) });
    expect(r.pointsInside).toBe(0);
    expect(r.complete).toBe(false);
  });

  it('a hierarchy the open found incomplete marks the area incomplete', async () => {
    const { cloud } = await base();
    (cloud.octree.errors as string[]).push('a page was lost');
    const r = await readPlannedArea(planFor(cloud));
    expect(r.complete).toBe(false);
    expect(r.problems.at(-1)).toContain('a page was lost');
  });
});

describe('the polygon rule', () => {
  it('agrees with the exact-integer rule on every record of the fixture, and keeps the edge at large coordinates', async () => {
    const f = await buildStockpileCopc();
    const tol = areaEdgeTolerance([0.001, 0.001], 50);
    // Relative to an origin near the area, as the reader takes it.
    const ring = Float64Array.from(POLYGON.flatMap(([x, y]) => [x - 500_865, y - 4_649_864]));
    for (const r of f.records) {
      const x = r.x * 0.001 + (500_000 - 500_865);
      const y = r.y * 0.001 + (4_649_000 - 4_649_864);
      expect(ringSelects(ring, x, y, tol), `${r.x},${r.y}`).toBe(cropSelects(r.x, r.y));
    }
  });

  it('a box inside, around, crossing and away from the polygon', () => {
    const ring = Float64Array.from([0, 0, 10, 0, 10, 10, 0, 10]);
    expect(boxReachesRing(ring, [4, 4, 5, 5], 0.001)).toBe(true);
    expect(boxReachesRing(ring, [-5, -5, 15, 15], 0.001)).toBe(true);
    expect(boxReachesRing(ring, [-5, 4, 15, 5], 0.001)).toBe(true);
    expect(boxReachesRing(ring, [10, 4, 15, 5], 0.001)).toBe(true);
    expect(boxReachesRing(ring, [11, 4, 15, 5], 0.001)).toBe(false);
    // Inside the bounding box of a concave outline, outside the outline.
    expect(boxReachesRing(Float64Array.from([0, 0, 10, 0, 10, 10, 9, 10, 9, 1, 0, 1]), [1, 4, 5, 8], 0.001)).toBe(false);
  });
});

describe('real LAZ chunks', () => {
  it('matches a crop of the uncompressed LAS the committed COPC was made from', async () => {
    const b = readFileSync(new URL('./fixtures/copc/terrain-access-utm.copc.laz', import.meta.url));
    const cloud = await StreamingPointCloud.open(
      new ArrayBufferRangeSource(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer), 'utm.copc.laz');
    const laz = await getLazPerf();
    const decoder: ChunkDecoder = { decode: async (chunk, meta) => {
      const raw = decompressChunk(laz, chunk, meta);
      return meta.area ? decodeRecordsInArea(raw, meta, meta.area) : decodeRecords(raw, meta);
    } };
    const las = readFileSync(new URL('./fixtures/terrain-access-utm.las', import.meta.url));
    const start = las.readUInt32LE(96);
    const len = las.readUInt16LE(105);
    const count = las.readUInt32LE(107) || Number(las.readBigUInt64LE(247));
    const [sx, sy, sz, ox, oy, oz] = [131, 139, 147, 155, 163, 171].map((o) => las.readDoubleLE(o));
    const pts = Array.from({ length: count }, (_, i) => {
      const p = start + i * len;
      return [las.readInt32LE(p) * sx + ox, las.readInt32LE(p + 4) * sy + oy, las.readInt32LE(p + 8) * sz + oz];
    });
    const { min, max } = cloud.metadata.header;
    // An axis-aligned box on stored coordinates, so points lie exactly on its edges.
    const xs = [...new Set(pts.map((p) => p[0]))].sort((a, c) => a - c);
    const ys = [...new Set(pts.map((p) => p[1]))].sort((a, c) => a - c);
    const [x0, x1, y0, y1] = [xs[5], xs[20], ys[7], ys[18]];
    expect(x0).toBeGreaterThan(min[0]);
    expect(x1).toBeLessThan(max[0]);
    const want = pts.filter((p) => p[0] >= x0 - 1e-6 && p[0] <= x1 + 1e-6 && p[1] >= y0 - 1e-6 && p[1] <= y1 + 1e-6);
    expect(want.some((p) => p[0] === x0)).toBe(true);
    const read = await readCopcArea({ source: cloud.source, decoder, ring: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], renderOrigin: cloud.renderOrigin });
    expect(read.problems).toEqual([]);
    expect(read.pointsInside).toBe(want.length);
    const [rx, ry, rz] = cloud.renderOrigin;
    const zAt = new Map(want.map((p) => [`${p[0] - rx},${p[1] - ry}`, p[2] - rz]));
    expect(zAt.size).toBe(want.length);
    for (let i = 0; i < read.xyz.length; i += 3) {
      const z = zAt.get(`${read.xyz[i]},${read.xyz[i + 1]}`);
      // The COPC was written on a centimetre Z step, the LAS on a finer one.
      expect(Math.abs(z! - read.xyz[i + 2])).toBeLessThan(0.0051);
    }
  });
});
