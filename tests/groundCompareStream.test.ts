/**
 * groundCompareStream.test.ts: the ground comparison of a streamed COPC scan,
 * read from the file whatever is resident: equal to the same returns held in
 * memory, refused when any node is missing, bounded and cancellable.
 */
import { describe, expect, it, vi } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { compareSectionGround, groundCompareStale, GROUND_COMPARE_REASONS, GroundCompareRefusal } from '../src/app/profileGroundCompare';
import { watchComparison, COMPARISON_WATCH_MS } from '../src/app/groundComparisonWatch';
import { beginReturnsSection, finishReturnsSection, type ProfileReturnsPorts, type StreamedScan } from '../src/app/profileReturnsExport';
import { sectionOnDatum } from '../src/app/profileWorkbenchSection';
import { createProfileSectionSeam, type ProfileSeamLayer } from '../src/render/measure/profileSectionSeam';
import { compareGroundMethods } from '../src/terrain/ground/groundMethodComparison';
import { groundMethodRows } from '../src/render/measure/groundComparisonDisplay';
import type { ChunkDecoder } from '../src/io/copc/copcChunkDecode';
import { buildStockpileCopc, rawChunkDecoder, STEP, OFFSET, type Rec } from './fixtures/copc/stockpileCopc';

/** The stockpile with its class 1 returns labelled ground. */
const decoder: ChunkDecoder = {
  async decode(bytes, meta, signal) {
    const chunk = await rawChunkDecoder.decode(bytes, meta, signal);
    return { ...chunk, classification: chunk.classification!.map((c) => (c === 1 ? 2 : c)) };
  },
};

async function rig(opts: { decoder?: ChunkDecoder; resident?: boolean; kind?: string; statics?: number } = {}) {
  const fixture = await buildStockpileCopc();
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(fixture.buffer.slice(0)), 'stockpile.copc.laz');
  const o = cloud.renderOrigin;
  const at = (r: Rec): [number, number, number] => [r.x * STEP + OFFSET[0] - o[0], r.y * STEP + OFFSET[1] - o[1], r.z * STEP + OFFSET[2] - o[2]];
  const line = [[845, 850, 20], [880, 861, 20]].map(([x, y, z]) => [x! + OFFSET[0] - o[0], y! + OFFSET[1] - o[1], z! + OFFSET[2] - o[2]] as [number, number, number]);
  // A few returns stand for a display that holds one coarse node.
  const some = fixture.records.filter((_, i) => i % 40 === 0);
  const positions = Float32Array.from(opts.resident === false ? [1e4, 1e4, 0] : some.flatMap(at));
  const seamOf = (statics: ProfileSeamLayer[], nodes: { key: string; positions: Float32Array; channels: null }[]) => createProfileSectionSeam({
    layers: () => statics, residentNodes: () => nodes, streamingMayCombine: () => nodes.length > 0, worldUp: () => [0, 0, 1],
    streamingCoverage: () => null,
  });
  const seam = seamOf([], [{ key: '0-0-0-0', positions, channels: null }]);
  const m = { id: 'p1', kind: 'profile', points: line };
  const state = { stream: { cloud: opts.kind ? { kind: opts.kind, name: 'x' } : cloud, decoder: opts.decoder ?? decoder, statics: opts.statics ?? 0 } as StreamedScan | null };
  const portsFor = (s: ReturnType<typeof createProfileSectionSeam>, extra: object): ProfileReturnsPorts => ({
    measure: () => ({
      getMeasurements: () => [m], getSummaries: () => [], unitFrameOf: () => ({ geographic: false, verticalUnitKnown: true, verticalUnitToMetres: 1, verticalUnitInvalid: false, up: [0, 0, 1] }),
      profileCorridorOf: () => 1, sceneOrigin: o, elevationDatum: o[2], unitSystem: 'metric',
    }),
    layers: () => null, classificationEpoch: () => 0, returnReaders: () => s.returnReaders(), crs: () => null, metresPerUnit: () => 1, ...extra,
  }) as unknown as ProfileReturnsPorts;
  const ports = portsFor(seam, { streamed: () => state.stream });
  const read = (p: ProfileReturnsPorts, s: typeof seam) => {
    const before = beginReturnsSection(p, 'p1');
    const section = sectionOnDatum(s.section({ a: line[0]!, b: line[1]!, corridorWidth: 1 })!, o[2]);
    return { section, snapshot: finishReturnsSection(p, 'p1', before, '') };
  };
  const inputs = { id: 'p1', ...read(ports, seam) };
  const compare = (over: object = {}) => compareSectionGround(ports, {
    ...inputs, signal: new AbortController().signal, run: async (r) => compareGroundMethods(r), ...over,
  });

  /** The same file, held whole in memory. */
  const whole = async () => {
    const records = [...fixture.nodes.values()].flat();
    const layer = {
      id: 'l', displayName: 'stockpile.las', positions: Float32Array.from(records.flatMap(at)), bounds: null, mesh: { visible: true }, locked: false,
      compatibility: 'compatible', mounted: true, placement: null,
      channels: { classification: Uint8Array.from(records, (r) => (r.cls === 1 ? 2 : r.cls)), classificationFlags: Uint8Array.from(records, (r) => (r.withheld ? 4 : 0)) },
    };
    const s = seamOf([layer as unknown as ProfileSeamLayer], []);
    const held = { name: 'stockpile.las', pointCount: records.length, ...layer.channels, classificationProvenance: 'source', metadata: {}, loadStride: 1 };
    const p = portsFor(s, { layers: () => ({ clouds: () => ['v'], cloud: () => held, stableIdFor: () => 'l' }) });
    return compareSectionGround(p, { id: 'p1', ...read(p, s), signal: new AbortController().signal, run: async (r) => compareGroundMethods(r) });
  };
  return { compare, whole, state, stale: () => groundCompareStale(ports, inputs), inputs, cloud };
}

describe('the ground comparison of a streamed COPC scan', () => {
  it('reads every return around the line and agrees with the whole file in memory', { timeout: 60_000 }, async () => {
    const r = await rig();
    const told: string[] = [];
    const c = (await r.compare({ onProgress: (t: string) => told.push(t) }))!;
    const w = (await r.whole())!;
    expect(c.returns).toBe(w.returns);
    expect([c.publisherReturns, c.cellSize, c.margin, c.withheldExcluded]).toEqual([w.publisherReturns, w.cellSize, w.margin, w.withheldExcluded]);
    expect(Math.abs(c.olvReturns - w.olvReturns)).toBeLessThanOrEqual(2);
    expect(c.chainage.length).toBe(w.chainage.length);
    expect(c.publisher.some(Number.isFinite)).toBe(true);
    c.publisher.forEach((h, i) => (Number.isFinite(w.publisher[i]!) ? expect(h).toBeCloseTo(w.publisher[i]!, 2) : expect(h).toBeNaN()));
    expect(groundMethodRows(c)[2]!.value).toMatch(/every return read from the COPC file, (\d+) of \1 nodes/);
    expect(told[0]).toMatch(/^(Finding|Reading) the returns/);
    expect(r.stale()).toBeNull();
  });

  it('fetches each node of the file once for the two reads', { timeout: 60_000 }, async () => {
    const r = await rig();
    const fetched: string[] = [];
    const real = r.cloud.source.readNodeChunk.bind(r.cloud.source);
    vi.spyOn(r.cloud.source, 'readNodeChunk').mockImplementation((node, signal) => { fetched.push(node.id); return real(node, signal); });
    expect((await r.compare())!.returns).toBeGreaterThan(1000);
    expect(fetched.length).toBeGreaterThan(1);
    expect(new Set(fetched).size).toBe(fetched.length);
  });

  it('needs nothing resident on the line', { timeout: 60_000 }, async () => {
    const r = await rig({ resident: false });
    expect(r.inputs.section.points.count).toBe(0);
    expect((await r.compare())!.returns).toBeGreaterThan(1000);
  });

  it('refuses when one node cannot be read, with the reason', { timeout: 60_000 }, async () => {
    let n = 0;
    const r = await rig({ decoder: { decode: (b, meta, s) => (++n === 6 ? Promise.reject(new Error('HTTP 503')) : decoder.decode(b, meta, s)) } });
    await expect(r.compare()).rejects.toThrow(/not every return around this line could be read from the file \(node .* could not be read: HTTP 503\)\.$/);
  });

  it('refuses when the list of nodes is not whole, with the cause and what settles it', { timeout: 60_000 }, async () => {
    const r = await rig();
    const gap = vi.spyOn(r.cloud.octree, 'indexGap');
    const said = async (cause: 'loading' | 'unread' | 'fault'): Promise<string> => {
      gap.mockReturnValue({ cause, error: 'reason.' });
      return r.compare().then(() => '', (e: Error) => e.message);
    };
    expect(await said('loading')).toMatch(/the file \(the list of nodes in this file is still loading\)\. Try again when it has finished\.$/);
    expect(await said('unread')).toMatch(/could not be loaded: reason\)\. Use Retry missing tiles in the streaming panel, then try again\.$/);
    expect(await said('fault')).toMatch(/contradicts itself: reason\)\.$/);
  });

  it('is bounded, cancellable, and says when the file has no ground here', { timeout: 60_000 }, async () => {
    const r = await rig();
    await expect(r.compare({ maxReturns: 50 })).rejects.toThrow(GROUND_COMPARE_REASONS.long);
    const stop = new AbortController();
    const c = await rig({ decoder: { decode: (b, meta, s) => { stop.abort(); return decoder.decode(b, meta, s); } } });
    await expect(c.compare({ signal: stop.signal })).resolves.toBeNull();
    const bare = await rig({ decoder: rawChunkDecoder });
    await expect(bare.compare()).rejects.toThrow(GROUND_COMPARE_REASONS.noGroundHere);
  });

  it.each([['ept', 'ept'], ['tiles', 'tiles'], ['3dtiles', 'mesh']] as const)('%s says what to open instead', async (kind, why) => {
    const r = await rig({ kind });
    const failure = await r.compare().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GroundCompareRefusal);
    expect((failure as Error).message).toBe(GROUND_COMPARE_REASONS[why]);
    expect((failure as Error).message).toMatch(/Open (a|the) COPC/);
  });

  it('refuses beside another scan, and after the stream is replaced', async () => {
    await expect((await rig({ statics: 1 })).compare()).rejects.toThrow(GROUND_COMPARE_REASONS.beside);
    const r = await rig();
    r.state.stream = { ...r.state.stream!, cloud: { ...r.cloud, kind: 'copc', name: 'other' } };
    expect(r.stale()).toBe(GROUND_COMPARE_REASONS.closed);
    r.state.stream = null;
    expect(r.stale()).toBe(GROUND_COMPARE_REASONS.closed);
  });
});

describe('the watch on a drawn comparison', () => {
  it('drops it once when an input changes, and not after it is stopped', () => {
    vi.useFakeTimers();
    let why: string | null = null;
    const dropped: string[] = [];
    const w = watchComparison(() => why, (t) => dropped.push(t));
    vi.advanceTimersByTime(COMPARISON_WATCH_MS * 3);
    expect(dropped).toEqual([]);
    why = 'changed';
    vi.advanceTimersByTime(COMPARISON_WATCH_MS * 3);
    expect(dropped).toEqual(['changed']);
    expect(w.check()).toBe(false);
    const stopped = watchComparison(() => 'changed', (t) => dropped.push(t));
    stopped.stop();
    vi.advanceTimersByTime(COMPARISON_WATCH_MS * 3);
    expect(dropped).toHaveLength(1);
    vi.useRealTimers();
  });
});
