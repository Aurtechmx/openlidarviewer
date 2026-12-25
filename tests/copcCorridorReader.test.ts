/**
 * copcCorridorReader.test.ts: the returns of one profile corridor read from a
 * COPC file, compared with a plain scan of every record the file holds.
 */
import { describe, expect, it } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { AreaRefusedError, readCopcCorridor } from '../src/io/copc/copcAreaReader';
import type { ChunkDecoder } from '../src/io/copc/copcChunkDecode';
import { buildStockpileCopc, OFFSET, rawChunkDecoder, STEP, stockpileRecords, type Rec } from './fixtures/copc/stockpileCopc';

const HALF_WIDTH = 1.5;
const A = [845_000, 850_000] as const;
const B = [880_000, 861_000] as const;

/** The stockpile with records on the line, past both ends, repeated in place, and Withheld on both sides of the edge. */
function scene(): Rec[] {
  const dir = [B[0] - A[0], B[1] - A[1]], len = Math.hypot(dir[0]!, dir[1]!);
  const u = [dir[0]! / len, dir[1]! / len];
  const at = (along: number, off: number, withheld = false): Rec => ({
    x: Math.round(A[0] + u[0]! * along - u[1]! * off), y: Math.round(A[1] + u[1]! * along + u[0]! * off), z: 25_000, cls: 2, withheld,
  });
  const extra: Rec[] = [];
  for (let k = 0; k < 7; k++) {
    // One place, seven times: consecutive records land in different depths.
    extra.push(at(10_000, 300));
    extra.push(at(12_000, 200, true), at(12_000, 4_000, true));
    extra.push(at(-1_000, 0), at(-1_490, 0), at(-1_510, 0), at(-1_200, 1_200));
    extra.push(at(len + 1_000, 0), at(len + 1_510, 0), at(len + 1_200, -1_200), at(-1_000, 100, true));
  }
  return [...stockpileRecords(), ...extra];
}

const f32 = (i: number, axis: 0 | 1 | 2, o: readonly number[]): number => Math.fround(i * STEP + OFFSET[axis] - o[axis]!);

/** Plan distance to the segment, straight from the endpoints. */
function near(x: number, y: number, a: readonly number[], b: readonly number[]): number {
  const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!;
  const t = Math.min(1, Math.max(0, ((x - a[0]!) * dx + (y - a[1]!) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - a[0]! - t * dx, y - a[1]! - t * dy);
}

async function open(records = scene(), decoder: ChunkDecoder = rawChunkDecoder) {
  const fixture = await buildStockpileCopc(OFFSET, undefined, records);
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(fixture.buffer.slice(0)), 's.copc.laz');
  const o = cloud.renderOrigin;
  const local = (p: readonly [number, number]): [number, number] => [p[0] * STEP + OFFSET[0] - o[0], p[1] * STEP + OFFSET[1] - o[1]];
  const a = local(A), b = local(B);
  const accepts = (x: number, y: number): boolean => near(x, y, a, b) <= HALF_WIDTH;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const w = HALF_WIDTH + 1e-4;
  const ring = [[-w, -w], [len + w, -w], [len + w, w], [-w, w]].map(([s, t]) => [
    a[0] + u[0]! * s! - u[1]! * t! + o[0], a[1] + u[1]! * s! + u[0]! * t! + o[1],
  ] as [number, number]);
  const read = (over: object = {}) => readCopcCorridor({
    source: cloud.source, decoder, ring, accepts, renderOrigin: o, maxKept: 1_000_000, ...over,
  });
  /** Every record of the file, tested one by one, by node. */
  const scan = new Map([...fixture.nodes].map(([id, recs]) => [id, recs.filter((r) => accepts(f32(r.x, 0, o), f32(r.y, 1, o)))]));
  return { cloud, read, scan, o, fixture };
}

describe('the returns of one corridor read from a COPC file', () => {
  it('keeps the records a full scan keeps, node by node and in order', async () => {
    const { read, scan, o, fixture } = await open();
    const got = await read();
    expect(got.problems).toEqual([]);
    expect(got.complete).toBe(true);
    const all = [...scan.values()].flat();
    expect(got.inCorridor).toBe(all.length);
    expect(got.withheld).toBe(all.filter((r) => r.withheld).length);
    expect(got.withheld).toBeGreaterThanOrEqual(14);
    expect(got.kept).toBe(got.inCorridor - got.withheld);
    // Withheld records outside the corridor are in no count.
    expect(fixture.records.filter((r) => r.withheld).length).toBeGreaterThan(got.withheld);
    for (const { id, chunk } of got.nodes) {
      const want = scan.get(id)!.filter((r) => !r.withheld);
      expect([...chunk.positions]).toEqual(want.flatMap((r) => [f32(r.x, 0, o), f32(r.y, 1, o), f32(r.z, 2, o)]));
      expect([...chunk.classification!]).toEqual(want.map((r) => r.cls));
      expect(chunk.returnNumber).toHaveLength(want.length);
    }
    expect(got.nodes.map((n) => n.id).sort()).toEqual([...scan].filter(([, r]) => r.some((x) => !x.withheld)).map(([id]) => id).sort());
    // Records at one place stay seven records, held at more than one depth.
    const depths = new Set(got.nodes.map((n) => n.id[0]));
    expect(depths.size).toBe(3);
  });

  it('states the nodes it read and the records it tested', async () => {
    const { read, fixture } = await open();
    const costs: object[] = [];
    const got = await read({ onCost: (c: object) => costs.push(c) });
    expect(got.nodesRead).toBe(got.nodesRequired);
    expect(got.nodesRead).toBeLessThanOrEqual(fixture.nodes.size);
    expect(got.tested).toBeGreaterThan(got.inCorridor);
    expect(costs).toEqual([{ nodes: got.nodesRequired, points: got.tested, bytes: got.tested * 30 }]);
  });

  it('refuses over the limits before a node is read, and over the held count while reading', async () => {
    const { read, cloud } = await open();
    let fetched = 0;
    const s = cloud.source;
    const source = {
      metadata: s.metadata, cube: s.cube, rootPage: s.rootPage, loadChildPage: s.loadChildPage.bind(s),
      readNodeChunk: (...args: Parameters<typeof s.readNodeChunk>) => { fetched++; return s.readNodeChunk(...args); },
    };
    await expect(read({ source, maxCandidatePoints: 10 })).rejects.toThrow(AreaRefusedError);
    expect(fetched).toBe(0);
    await expect(read({ source, maxKept: 10 })).rejects.toThrow(/more than 10 returns/);
  });

  it('names an unreadable node as a problem and stops when cancelled', async () => {
    let n = 0;
    const broken = await open(scene(), { decode: (b, meta, sig) => (++n === 3 ? Promise.reject(new Error('HTTP 503')) : rawChunkDecoder.decode(b, meta, sig)) });
    const got = await broken.read();
    expect(got.complete).toBe(false);
    expect(got.problems[0]).toMatch(/could not be read: HTTP 503/);
    const stop = new AbortController();
    const slow = await open(scene(), { decode: (b, meta, sig) => { stop.abort(); return rawChunkDecoder.decode(b, meta, sig); } });
    await expect(slow.read({ signal: stop.signal })).rejects.toThrow();
  });
});
