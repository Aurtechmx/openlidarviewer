/**
 * The display cloud of a streamed COPC carries the `intensity_valid`,
 * `rgb_valid` and `gps_time_valid` Extra Bytes as its missing-sample mask,
 * read per node exactly as a local LAS load reads them. The source has five or
 * more nodes; the same points are also written as a plain LAS, and the two
 * masks are compared point by point through the point id each record carries
 * (point source id and a u16 `label` field). Node chunks are stored
 * uncompressed and passed through `rawChunkDecoder`, which stands in for the
 * laz-perf step only: the record decode and the mask are the app's own.
 */
import { describe, expect, it } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { buildResidentSnapshot } from '../src/render/streaming/residentSnapshot';
import { intensityRangeOf, streamingNodeColors } from '../src/render/streaming/streamingColors';
import { StreamingScheduler } from '../src/render/streaming/StreamingScheduler';
import { streamingBudgets } from '../src/render/streaming/streamingBudget';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../src/io/copc/CopcSource';
import type { ChunkDecodeMetadata, DecodedChunk } from '../src/io/copc/copcChunkDecode';
import { loadLas } from '../src/io/loadLas';
import { toCsv } from '../src/io/exporters';
import { UNSTATED_COLOUR_GREY } from '../src/render/colorModes';
import { buildColorLegend, type ColorLegendHost } from '../src/render/colorLegend';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, type PointCloud } from '../src/model/PointCloud';
import { buildSyntheticCopc, type SynthNode } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';

const I = ATTR_INTENSITY_INVALID;
const C = ATTR_COLOUR_INVALID;
const T = ATTR_TIME_INVALID;
const CORE = 36; // PDRF 7
const N = 400;
const CENTER: [number, number, number] = [500, 500, 50];
const HALF = 64;
const SCALE = 0.01;

interface Rec {
  readonly i: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Physical flags: 1 measured, 0 missing, 2 no data. */
  readonly intensity: number;
  readonly rgb: number;
  readonly time: number;
  readonly gps: number;
}

function records(noData = false): Rec[] {
  let s = 99;
  const rnd = (): number => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  return Array.from({ length: N }, (_, i) => ({
    i,
    x: 44_000 + i * 29,
    y: 44_000 + Math.floor(rnd() * 12_000),
    z: 4_000 + Math.floor(rnd() * 2_000),
    intensity: i % 9 === 3 ? 0 : noData && i % 11 === 4 ? 2 : 1,
    rgb: i % 13 === 5 ? 0 : 1,
    time: i % 17 === 7 || i === 11 ? 0 : noData && i % 7 === 2 ? 2 : 1,
    // Point 10 holds a valid GPS time of 0, point 11 an invalid one.
    gps: i === 10 || i === 11 ? 0 : 3e8 + i * 0.001,
  }));
}

interface Encoding { readonly options: number; readonly scale?: number; readonly offset?: number; readonly noData?: number; readonly raw: (f: number) => number }
const PLAIN: Encoding = { options: 0, raw: (f) => f };
const INVERSE: Encoding = { options: 8 | 16, scale: -1, offset: 1, raw: (f) => 1 - f };
/** No-data value 9; physical flag 2 in the records stands for it. */
const NO_DATA: Encoding = { options: 1, noData: 9, raw: (f) => (f === 2 ? 9 : f) };

const FIELDS = [['intensity_valid', 1], ['rgb_valid', 1], ['gps_time_valid', 1], ['label', 3]] as const;
const WIDTH = 5; // three u8 flags and a u16 label

function extraBytesRecord(enc: Encoding, withFlags: boolean): Uint8Array {
  const fields = withFlags ? FIELDS : FIELDS.slice(3);
  const out = new Uint8Array(192 * fields.length);
  fields.forEach(([name, type], k) => {
    const d = out.subarray(k * 192, (k + 1) * 192);
    const dv = new DataView(out.buffer, k * 192, 192);
    d[2] = type;
    d.set(new TextEncoder().encode(name), 4);
    if (type !== 1) return;
    d[3] = enc.options;
    if (enc.noData !== undefined) dv.setBigUint64(40, BigInt(enc.noData), true);
    if (enc.scale !== undefined) dv.setFloat64(112, enc.scale, true);
    if (enc.offset !== undefined) dv.setFloat64(136, enc.offset, true);
  });
  return out;
}

/** Write one PDRF 7 record with its Extra Bytes at `p`. */
function writeRecord(view: DataView, p: number, r: Rec, flags: readonly number[] | null): void {
  view.setInt32(p, r.x, true);
  view.setInt32(p + 4, r.y, true);
  view.setInt32(p + 8, r.z, true);
  // Stored intensities under a missing flag are garbage: far above the rest.
  view.setUint16(p + 12, r.intensity === 0 ? 60_000 : 100 + r.i, true);
  view.setUint8(p + 14, 0x11);
  view.setUint8(p + 16, 2);
  view.setUint16(p + 20, r.i, true); // point source id = point id
  view.setFloat64(p + 22, r.gps, true);
  for (let c = 0; c < 3; c++) view.setUint16(p + 30 + c * 2, ((r.i + c) % 200) * 257, true);
  let at = p + CORE;
  for (const f of flags ?? []) view.setUint8(at++, f);
  view.setUint16(at, r.i, true); // label
}

interface Options { readonly enc?: Encoding; readonly withFlags?: boolean; readonly noData?: boolean; readonly notFlagAt?: number; readonly notFlagTimeAt?: number }

function rawFlags(r: Rec, enc: Encoding, notFlagAt?: number, notFlagTimeAt?: number): number[] {
  return [enc.raw(r.intensity), r.i === notFlagAt ? 7 : enc.raw(r.rgb), r.i === notFlagTimeAt ? 7 : enc.raw(r.time)];
}

/** The COPC (root plus depth-1 nodes, every eighth record in the root) and the same records as a plain LAS 1.4. */
async function buildFixture(opts: Options = {}): Promise<{ copc: ArrayBuffer; las: ArrayBuffer; recs: Rec[] }> {
  const enc = opts.enc ?? PLAIN;
  const withFlags = opts.withFlags ?? true;
  const recs = records(opts.noData);
  const record = extraBytesRecord(enc, withFlags);
  const len = CORE + (withFlags ? WIDTH : 2);
  const flagsOf = (r: Rec): number[] | null => (withFlags ? rawFlags(r, enc, opts.notFlagAt, opts.notFlagTimeAt) : null);
  const keyOf = (r: Rec): string => {
    if (r.i % 8 === 0) return '0-0-0-0';
    const at = (v: number, a: number): number => Math.floor((v * SCALE - (CENTER[a] - HALF)) / HALF);
    return `1-${at(r.x, 0)}-${at(r.y, 1)}-${at(r.z, 2)}`;
  };
  const groups = new Map<string, Rec[]>();
  for (const r of recs) (groups.get(keyOf(r)) ?? groups.set(keyOf(r), []).get(keyOf(r))!).push(r);
  expect(groups.size).toBeGreaterThanOrEqual(5);
  const nodes: SynthNode[] = [...groups].map(([id, g]) => ({ key: id.split('-').map(Number) as SynthNode['key'], pointCount: g.length, byteSize: g.length * len }));
  const { buffer: copc } = buildSyntheticCopc({
    pointFormat: 7, pointRecordLength: len, scale: [SCALE, SCALE, SCALE], offset: [0, 0, 0], center: CENTER, halfsize: HALF,
    nodes, extraBytesVlr: record,
  });
  const source = await CopcSource.open(new ArrayBufferRangeSource(copc));
  const cv = new DataView(copc);
  for (const node of source.rootPage.nodes) {
    groups.get(node.id)!.forEach((r, k) => writeRecord(cv, node.byteOffset + k * len, r, flagsOf(r)));
  }

  // Plain LAS 1.4, records in point-id order.
  const vlr = record.length;
  const start = 375 + 54 + vlr;
  const las = new ArrayBuffer(start + N * len);
  const v = new DataView(las);
  const ascii = (at: number, t: string): void => t.split('').forEach((ch, k) => v.setUint8(at + k, ch.charCodeAt(0)));
  ascii(0, 'LASF');
  v.setUint8(24, 1);
  v.setUint8(25, 4);
  v.setUint16(94, 375, true);
  v.setUint32(96, start, true);
  v.setUint32(100, 1, true);
  v.setUint8(104, 7);
  v.setUint16(105, len, true);
  for (let a = 0; a < 3; a++) v.setFloat64(131 + a * 8, SCALE, true);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const r of recs) [r.x, r.y, r.z].forEach((c, a) => { lo[a] = Math.min(lo[a], c * SCALE); hi[a] = Math.max(hi[a], c * SCALE); });
  for (let a = 0; a < 3; a++) {
    v.setFloat64(179 + a * 16, hi[a], true);
    v.setFloat64(187 + a * 16, lo[a], true);
  }
  v.setBigUint64(247, BigInt(N), true);
  v.setBigUint64(255, BigInt(N), true);
  ascii(375 + 2, 'LASF_Spec');
  v.setUint16(375 + 18, 4, true);
  v.setUint16(375 + 20, vlr, true);
  new Uint8Array(las).set(record, 375 + 54);
  recs.forEach((r, k) => writeRecord(v, start + k * len, r, flagsOf(r)));
  return { copc, las, recs };
}

/** Each node decoded through the streaming source's own decode metadata. */
async function decodeNodes(copc: ArrayBuffer): Promise<{ cloud: StreamingPointCloud; chunks: Map<string, DecodedChunk> }> {
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(copc.slice(0)), 'validity.copc.laz');
  const chunks = new Map<string, DecodedChunk>();
  for (const { record } of cloud.octree.nodes()) {
    const bytes = await cloud.readNodeChunk(record);
    chunks.set(record.id, await rawChunkDecoder.decode(bytes, cloud.decodeMeta(record)));
  }
  return { cloud, chunks };
}

function snapshot(cloud: StreamingPointCloud, chunks: readonly DecodedChunk[]): PointCloud {
  const s = buildResidentSnapshot(chunks, { source: cloud, origin: cloud.renderOrigin, name: cloud.name, sourceFormat: 'laz' });
  expect(s).not.toBeNull();
  return s!;
}

/** The display cloud's mask by point id. */
function maskById(s: PointCloud): Map<number, number> {
  const out = new Map<number, number>();
  for (let k = 0; k < s.pointCount; k++) out.set(s.pointSourceId![k], s.attributeInvalid?.[k] ?? 0);
  return out;
}

async function localMask(las: ArrayBuffer): Promise<Uint8Array | undefined> {
  const local = await loadLas(las.slice(0), 'las', 'validity-plain.las', 1);
  expect(local.pointCount).toBe(N);
  return local.attributeInvalid;
}

function expected(r: Rec): number {
  return (r.intensity === 0 ? I : 0) | (r.rgb === 0 ? C : 0) | (r.time === 0 ? T : 0);
}

describe('the streamed COPC display cloud carries the validity mask', () => {
  for (const [label, enc, noData] of [['plain bytes', PLAIN, false], ['scale -1, offset +1', INVERSE, false], ['no-data value', NO_DATA, true]] as const) {
    it(`${label}: the mask equals the plain LAS mask for every point id`, async () => {
      const { copc, las, recs } = await buildFixture({ enc, noData });
      const local = await localMask(las);
      expect(local).toBeDefined();
      const { cloud, chunks } = await decodeNodes(copc);
      const s = snapshot(cloud, [...chunks.values()]);
      expect(s.pointCount).toBe(N);
      expect(s.attributeInvalid).toBeDefined();
      const byId = maskById(s);
      for (const r of recs) {
        expect(byId.get(r.i), `point ${r.i}`).toBe(local![r.i]);
        expect(byId.get(r.i), `point ${r.i}`).toBe(expected(r));
      }
      // Every kind of missing sample is present, a no-data flag marks nothing,
      // and a valid GPS time of 0 stays valid.
      for (const bit of [I, C, T]) expect([...byId.values()].filter((m) => (m & bit) !== 0).length).toBeGreaterThan(5);
      expect(byId.get(10)! & T).toBe(0);
      expect(byId.get(11)! & T).toBe(T);
      if (noData) expect(recs.some((r) => r.intensity === 2)).toBe(true);
    });
  }

  it('each node carries its own mask; an evicted node drops out and the rest stay aligned', async () => {
    const { copc, recs } = await buildFixture();
    const { cloud, chunks } = await decodeNodes(copc);
    expect(chunks.size).toBeGreaterThanOrEqual(5);
    for (const c of chunks.values()) expect(c.attributeInvalid?.length).toBe(c.pointCount);
    // Root evicted and the remaining nodes resident in another order.
    const rest = [...chunks].filter(([id]) => id !== '0-0-0-0').map(([, c]) => c).reverse();
    const s = snapshot(cloud, rest);
    expect(s.pointCount).toBe(N - N / 8);
    const byId = maskById(s);
    for (const r of recs) {
      if (r.i % 8 === 0) expect(byId.has(r.i)).toBe(false);
      else expect(byId.get(r.i), `point ${r.i}`).toBe(expected(r));
    }
  });

  it('a file with no validity fields gives no mask on the nodes or the display cloud', async () => {
    const { copc, las } = await buildFixture({ withFlags: false });
    expect(await localMask(las)).toBeUndefined();
    const { cloud, chunks } = await decodeNodes(copc);
    for (const c of chunks.values()) expect(c.attributeInvalid).toBeUndefined();
    expect(snapshot(cloud, [...chunks.values()]).attributeInvalid).toBeUndefined();
  });

  it('a validity field holding a value that is not a flag is ignored, as a LAS load ignores it', async () => {
    const { copc, las, recs } = await buildFixture({ notFlagAt: 41 });
    const local = await localMask(las);
    const { cloud, chunks } = await decodeNodes(copc);
    const byId = maskById(snapshot(cloud, [...chunks.values()]));
    for (const r of recs) {
      expect(byId.get(r.i)! & C).toBe(0);
      expect(byId.get(r.i), `point ${r.i}`).toBe(local![r.i]);
    }
  });
});

describe('screen exports and display reads of a streamed COPC honour the mask', () => {
  it('a CSV of the display cloud blanks intensity exactly at the missing points', async () => {
    const { copc, recs } = await buildFixture();
    const { cloud, chunks } = await decodeNodes(copc);
    const lines = toCsv(snapshot(cloud, [...chunks.values()])).trim().split('\n');
    const head = lines[0].split(',');
    const xAt = head.indexOf('x');
    const intensityAt = head.indexOf('intensity');
    expect(intensityAt).toBeGreaterThan(0);
    expect(lines.length - 1).toBe(N);
    const seen = new Set<number>();
    for (const line of lines.slice(1)) {
      const cells = line.split(',');
      const id = Math.round((Number(cells[xAt]) / SCALE - 44_000) / 29);
      seen.add(id);
      const r = recs[id];
      if (r.intensity === 0) expect(cells[intensityAt], `point ${id}`).toBe('');
      else expect(cells[intensityAt], `point ${id}`).toBe(String(100 + id));
    }
    expect(seen.size).toBe(N);
  });

  it('the intensity range and the intensity colours leave the missing points out', async () => {
    const { copc } = await buildFixture();
    const { chunks } = await decodeNodes(copc);
    const root = chunks.get('0-0-0-0')!;
    const missing = [...root.attributeInvalid!].map((m, k) => ((m & I) !== 0 ? k : -1)).filter((k) => k >= 0);
    expect(missing.length).toBeGreaterThan(0);
    // The stored garbage (60000) would own the window if it were read.
    expect(intensityRangeOf(root)!.max).toBeLessThan(1000);
    const ranges = { minZ: 0, maxZ: 1, minIntensity: 100, maxIntensity: 500, minGpsTime: 0, maxGpsTime: 1, minReturnNumber: 1, maxReturnNumber: 1 };
    const colours = streamingNodeColors('intensity', root, ranges);
    for (const k of missing) expect([...colours.subarray(k * 3, k * 3 + 3)]).toEqual([UNSTATED_COLOUR_GREY, UNSTATED_COLOUR_GREY, UNSTATED_COLOUR_GREY]);
    const rgb = streamingNodeColors('rgb', root, ranges);
    [...root.attributeInvalid!].forEach((m, k) => {
      if ((m & C) !== 0) expect(rgb[k * 3]).toBe(UNSTATED_COLOUR_GREY);
    });
  });

  it('the intensity filter extent over the resident nodes leaves the missing points out', async () => {
    const { copc } = await buildFixture();
    const { chunks } = await decodeNodes(copc);
    const buffers = [...chunks.values()].map((d) => (d.attributeInvalid ? { intensity: d.intensity!, invalid: d.attributeInvalid } : d.intensity!));
    const legend = buildColorLegend({
      activeColorMode: () => 'intensity',
      firstStaticCloud: () => null,
      visibleStaticClouds: () => [],
      streaming: () => ({}) as ReturnType<ColorLegendHost['streaming']>,
      heightPercentileTrim: () => 0,
      projectSharedElevationRange: () => null,
      elevationUnitLabel: () => 'm',
      worldUpIsZ: () => true,
      residentIntensityBuffers: () => buffers,
    });
    // Point 399 is missing (399 % 9 === 3), so the top is point 398; the
    // stored 60000 under each missing flag never reaches the extent.
    expect(legend.intensityExtent()).toEqual({ min: 100, max: 498, sample: true });
  });
});

describe('a time field shown not to be a flag after nodes were drawn', () => {
  const AT = 41;
  /** Streams the file; the node holding point 41 is delivered only on `release`. */
  async function stream() {
    const { copc } = await buildFixture({ notFlagTimeAt: AT });
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(copc), 'validity.copc.laz');
    const shown = new Map<string, DecodedChunk>();
    let release = (): void => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const scheduler = new StreamingScheduler(cloud, {
      decode: async (bytes, meta) => {
        const chunk = await rawChunkDecoder.decode(bytes, meta as ChunkDecodeMetadata);
        if (chunk.pointSourceId!.includes(AT)) await gate;
        return chunk;
      },
    }, {
      onNodeReady: (node, d) => shown.set(node.record.id, d),
      onNodeEvicted: (node) => shown.delete(node.record.id),
    }, streamingBudgets('balanced', false));
    const s = 1 / 1000;
    const tick = async (n = 8): Promise<void> => {
      for (let i = 0; i < n; i++) {
        scheduler.update({ viewProjection: [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1], cameraPosition: [0, 0, 0] });
        await new Promise((r) => setTimeout(r, 0));
      }
    };
    const bits = (): number => [...shown.values()].reduce((all, c) => [...(c.attributeInvalid ?? [])].reduce((a, b) => a | b, all), 0);
    await tick();
    const total = [...cloud.octree.nodes()].length;
    expect(shown.size).toBe(total - 1);
    expect(bits()).toBe(I | C | T);
    return { cloud, scheduler, shown, release, tick, bits, total };
  }

  it('stops hiding times and keeps the other two masks', async () => {
    const t = await stream();
    t.release();
    await t.tick();
    expect(t.shown.size).toBe(t.total);
    expect(t.bits()).toBe(I | C);
  });

  it('leaves the drawn nodes in place while paused and corrects them on resume', async () => {
    const t = await stream();
    const before = [...t.shown.keys()];
    t.scheduler.pause();
    t.release();
    await t.tick(3);
    expect([...t.shown.keys()]).toEqual(expect.arrayContaining(before));
    t.scheduler.resume();
    await t.tick();
    expect(t.shown.size).toBe(t.total);
    expect(t.bits()).toBe(I | C);
  });

  it('corrects the drawn nodes when an export of a box is what showed it', async () => {
    const t = await stream();
    // The crop export adds every node it reads to the stream's own record.
    t.cloud.validityEvidence.noteNode('2-0-0-0', 0, T);
    await t.tick();
    expect(t.shown.size).toBe(t.total - 1);
    expect(t.bits()).toBe(I | C);
    t.release();
    await t.tick();
    expect(t.shown.size).toBe(t.total);
    expect(t.bits()).toBe(I | C);
  });
});
