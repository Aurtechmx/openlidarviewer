/**
 * copcCropHeaderDeclarations.test.ts
 *
 * A full-resolution crop of a streamed COPC keeps what the source header
 * declares: the GPS time convention and the synthetic-return declaration
 * (LAS Global Encoding bits 0 and 3) and the source scale and offset. The
 * output bytes are read directly: the Global Encoding word, the header scale
 * and offset, and each record's stored X, Y and Z integers. A whole-extent
 * crop and a western subset are both checked, on a 0.0001 grid and a 0.001
 * grid, beside the native LAS control.
 */
import { describe, expect, it } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../src/io/copc/CopcSource';
import { parseCopcMetadata } from '../src/io/copc/copcHeader';
import { readStreamCrop, type StreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas } from '../src/io/loadLas';
import { parseLasHeaderFields } from '../src/io/lasHeader';
import type { ClipBox } from '../src/render/clip/clipBox';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { wktForEpsg } from '../src/io/epsgWkt';
import { streamedMetadata } from '../src/render/streaming/residentSnapshot';

const REC = 30; // PDRF 6
const N = 400;

interface Grid {
  readonly scale: [number, number, number];
  readonly offset: [number, number, number];
  readonly center: [number, number, number];
}

const FINE: Grid = { scale: [0.0001, 0.0001, 0.0001], offset: [600_000, 850_000, 0], center: [637_306, 851_204, 495] };
const MILLI: Grid = { scale: [0.001, 0.001, 0.001], offset: [600_000, 850_000, 0], center: [637_306, 851_204, 495] };
const HALF = 64;
const WKT = wktForEpsg(32610)!;

interface Rec { readonly x: number; readonly y: number; readonly z: number; readonly i: number }

/** Records spread over 100 m by 100 m by 20 m, on integers that are not multiples of ten. */
function records(g: Grid): Rec[] {
  const out: Rec[] = [];
  let s = 12345;
  const rnd = (): number => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  for (let i = 0; i < N; i++) {
    const at = (axis: number, span: number): number => {
      const world = g.center[axis] - span / 2 + rnd() * span;
      const n = Math.round((world - g.offset[axis]) / g.scale[axis]);
      return n % 10 === 0 ? n + 3 : n;
    };
    out.push({ x: at(0, 100), y: at(1, 100), z: at(2, 20), i });
  }
  return out;
}

const gps = (i: number): number => 245_370.417 + i * 11.0337;

/** One root node of raw PDRF 6 records with the given Global Encoding. */
function buildCopc(g: Grid, globalEncoding: number, recs: Rec[]): ArrayBuffer {
  const { buffer } = buildSyntheticCopc({
    pointFormat: 6, pointRecordLength: REC, scale: g.scale, offset: g.offset, center: g.center, halfsize: HALF,
    globalEncoding, wkt: WKT,
    nodes: [{ key: [0, 0, 0, 0], pointCount: recs.length, byteSize: recs.length * REC }],
  });
  const head = parseCopcMetadata(buffer);
  const pointStart = new DataView(buffer).getUint32(96, true);
  expect(head.header.pointCount).toBe(recs.length);
  const view = new DataView(buffer);
  recs.forEach((r, k) => {
    const p = pointStart + k * REC;
    view.setInt32(p, r.x, true);
    view.setInt32(p + 4, r.y, true);
    view.setInt32(p + 8, r.z, true);
    view.setUint16(p + 12, (r.i * 97) % 65536, true);
    view.setUint8(p + 14, (1 + (r.i % 2)) | (2 << 4));
    view.setUint8(p + 16, [1, 2, 6][r.i % 3]);
    view.setUint16(p + 20, 7, true);
    view.setFloat64(p + 22, gps(r.i), true);
  });
  return buffer;
}

/** A native LAS 1.4 PDRF 6 file with the same records, header, WKT and Global Encoding. */
function buildLas(g: Grid, globalEncoding: number, recs: Rec[]): ArrayBuffer {
  const headerSize = 375;
  const wkt = new TextEncoder().encode(`${WKT}\0`);
  const pointStartOut = headerSize + 54 + wkt.length;
  const buffer = new ArrayBuffer(pointStartOut + recs.length * REC);
  const v = new DataView(buffer);
  const ascii = (at: number, t: string): void => t.split('').forEach((c, k) => v.setUint8(at + k, c.charCodeAt(0)));
  ascii(headerSize + 2, 'LASF_Projection');
  v.setUint16(headerSize + 18, 2112, true);
  v.setUint16(headerSize + 20, wkt.length, true);
  new Uint8Array(buffer, headerSize + 54).set(wkt);
  'LASF'.split('').forEach((c, k) => v.setUint8(k, c.charCodeAt(0)));
  v.setUint16(6, globalEncoding, true);
  v.setUint8(24, 1);
  v.setUint8(25, 4);
  v.setUint16(94, headerSize, true);
  v.setUint32(96, pointStartOut, true);
  v.setUint32(100, 1, true);
  v.setUint8(104, 6);
  v.setUint16(105, REC, true);
  for (let a = 0; a < 3; a++) {
    v.setFloat64(131 + a * 8, g.scale[a], true);
    v.setFloat64(155 + a * 8, g.offset[a], true);
    const vals = recs.map((r) => [r.x, r.y, r.z][a] * g.scale[a] + g.offset[a]);
    v.setFloat64(179 + a * 16, Math.max(...vals), true);
    v.setFloat64(187 + a * 16, Math.min(...vals), true);
  }
  v.setBigUint64(247, BigInt(recs.length), true);
  v.setBigUint64(255, BigInt(recs.length), true);
  const src = new Uint8Array(buildCopc(g, globalEncoding, recs));
  const pointStart = new DataView(src.buffer).getUint32(96, true);
  new Uint8Array(buffer, pointStartOut).set(src.subarray(pointStart, pointStart + recs.length * REC));
  return buffer;
}

interface Out {
  readonly globalEncoding: number;
  readonly scale: number[];
  readonly offset: number[];
  readonly triplets: [number, number, number][];
  readonly gps: number[];
  readonly returns: number[];
  readonly text: string;
}

function readOut(bytes: Uint8Array): Out {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const h = parseLasHeaderFields(buf);
  const v = new DataView(buf);
  const triplets: [number, number, number][] = [];
  const times: number[] = [];
  const returns: number[] = [];
  const gpsAt = h.pointFormat >= 6 ? 22 : 20;
  for (let k = 0; k < Number(h.pointCount); k++) {
    const p = h.offsetToPointData + k * h.pointDataRecordLength;
    triplets.push([v.getInt32(p, true), v.getInt32(p + 4, true), v.getInt32(p + 8, true)]);
    times.push(v.getFloat64(p + gpsAt, true));
    returns.push(v.getUint8(p + 14));
  }
  return {
    globalEncoding: v.getUint16(6, true),
    scale: [0, 1, 2].map((a) => v.getFloat64(131 + a * 8, true)),
    offset: [0, 1, 2].map((a) => v.getFloat64(155 + a * 8, true)),
    triplets, gps: times, returns,
    text: new TextDecoder('latin1').decode(bytes),
  };
}

async function openStream(buffer: ArrayBuffer): Promise<StreamingPointCloud> {
  return StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'declared.copc.laz');
}

const viewerOf = (cloud: StreamingPointCloud) => ({ streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] });

/** A keep-inside box over the whole data extent, or its western part only. */
function boxFor(g: Grid, recs: Rec[], origin: readonly number[], west: boolean): ClipBox {
  const world = (r: Rec, a: number): number => [r.x, r.y, r.z][a] * g.scale[a] + g.offset[a];
  const min = [0, 1, 2].map((a) => Math.min(...recs.map((r) => world(r, a))) - origin[a] - 0.5);
  const max = [0, 1, 2].map((a) => Math.max(...recs.map((r) => world(r, a))) - origin[a] + 0.5);
  if (west) max[0] = g.center[0] - origin[0];
  return { box: { min: min.map(Math.fround) as [number, number, number], max: max.map(Math.fround) as [number, number, number] }, mode: 'keep-inside', enabled: true };
}

/** The records the box keeps, by the box rule restated on the Float32 local positions. */
function inside(g: Grid, recs: Rec[], origin: readonly number[], box: ClipBox['box']): Rec[] {
  return recs.filter((r) => [r.x, r.y, r.z].every((n, a) => {
    const p = Math.fround(n * g.scale[a] + g.offset[a] - origin[a]);
    return p >= box.min[a] && p <= box.max[a];
  }));
}

async function crop(g: Grid, encoding: number, west: boolean): Promise<{ crop: StreamCrop; want: Rec[] }> {
  const recs = records(g);
  const cloud = await openStream(buildCopc(g, encoding, recs));
  const box = boxFor(g, recs, cloud.renderOrigin, west);
  const out = await readStreamCrop(viewerOf(cloud), box, new AbortController().signal, () => {});
  expect('refusal' in out, 'refusal' in out ? out.refusal : '').toBe(false);
  const want = inside(g, recs, cloud.renderOrigin, box.box);
  return { crop: out as StreamCrop, want };
}

function convert(c: StreamCrop, format: 'las' | 'las14') {
  const r = convertCloud(c.cloud, { format, scopeNote: c.scopeNote, pointBasis: c.pointBasis });
  expect(r.file, r.report.log.map((l) => l.message).join('\n')).not.toBeNull();
  return { r, out: readOut(r.file!.bytes) };
}

describe('COPC header Global Encoding', () => {
  it('is read into the header model', async () => {
    const recs = records(MILLI).slice(0, 4);
    const cases: [number, 'week' | 'adjusted-standard', boolean][] = [[16, 'week', false], [17, 'adjusted-standard', false], [24, 'week', true], [25, 'adjusted-standard', true]];
    for (const [enc, time, synthetic] of cases) {
      const h = parseCopcMetadata(buildCopc(MILLI, enc, recs)).header;
      expect(h.gpsTimeType).toBe(time);
      expect(h.syntheticReturnNumbers).toBe(synthetic);
    }
    const source = await CopcSource.open(new ArrayBufferRangeSource(buildCopc(MILLI, 24, recs)));
    expect(source.metadata.header.gpsTimeType).toBe('week');
    expect(source.metadata.header.syntheticReturnNumbers).toBe(true);
  });
});

describe('the resident sample of a streamed COPC', () => {
  it('carries the header declarations', async () => {
    const recs = records(MILLI).slice(0, 4);
    for (const enc of [16, 17, 24, 25]) {
      const cloud = await openStream(buildCopc(MILLI, enc, recs));
      const meta = streamedMetadata(cloud, null).metadata;
      expect(meta?.gpsTimeType).toBe(enc & 1 ? 'adjusted-standard' : 'week');
      expect(meta?.syntheticReturnNumbers === true).toBe((enc & 8) !== 0);
    }
    expect(streamedMetadata({ kind: 'ept', metadata: { header: { gpsTimeType: 'week' } } }, null)).toEqual({});
  });
});

describe('a COPC crop written as LAS 1.4 keeps the source Global Encoding', () => {
  for (const enc of [16, 17, 24, 25]) {
    for (const west of [false, true]) {
      it(`${enc} in, ${enc} out, ${west ? 'western subset' : 'whole extent'}`, async () => {
        const { crop: c, want } = await crop(MILLI, enc, west);
        expect(c.cloud.metadata?.gpsTimeType).toBe(enc & 1 ? 'adjusted-standard' : 'week');
        expect(c.cloud.metadata?.syntheticReturnNumbers === true).toBe((enc & 8) !== 0);
        const { out } = convert(c, 'las14');
        expect(out.globalEncoding).toBe(enc);
        expect(out.gps).toEqual(want.map((r) => gps(r.i)));
        expect(out.returns).toEqual(want.map((r) => (1 + (r.i % 2)) | (2 << 4)));
        if (west) expect(want.length).toBeLessThan(N);
        else expect(want.length).toBe(N);
      });
    }
  }

  it('matches the native LAS control for the same header', async () => {
    for (const enc of [16, 17, 24, 25]) {
      const recs = records(MILLI);
      const native = await loadLas(buildLas(MILLI, enc, recs), 'las', 'n.las', 1, undefined, true);
      const fromNative = readOut(convertCloud(native, { format: 'las14' }).file!.bytes);
      const { out } = convert((await crop(MILLI, enc, false)).crop, 'las14');
      expect(out.globalEncoding).toBe(fromNative.globalEncoding);
      expect(out.globalEncoding).toBe(enc);
    }
  });
});

describe('a COPC crop written as LAS 1.2', () => {
  it('discloses a synthetic-return declaration it cannot keep, only for the source that made it', async () => {
    const set = convert((await crop(MILLI, 24, true)).crop, 'las');
    const clear = convert((await crop(MILLI, 16, true)).crop, 'las');
    expect(set.out.globalEncoding & 0x08).toBe(0);
    expect(set.out.globalEncoding & 0x01).toBe(0);
    expect(set.out.text).toContain('Conversion event synthetic-returns-dropped');
    expect((set.r.report.events ?? []).map((e) => e.id)).toContain('synthetic-returns-dropped');
    expect((clear.r.report.events ?? []).map((e) => e.id)).not.toContain('synthetic-returns-dropped');
    expect(set.out.triplets).toEqual(clear.out.triplets);
  });

  it('keeps Adjusted Standard GPS Time declared', async () => {
    const { out } = convert((await crop(MILLI, 17, false)).crop, 'las');
    expect(out.globalEncoding & 0x01).toBe(1);
  });
});

describe('a COPC crop keeps the source coordinate grid', () => {
  for (const [label, g] of [['0.0001', FINE], ['0.001', MILLI]] as const) {
    for (const west of [false, true]) {
      it(`${label} grid, ${west ? 'western subset' : 'whole extent'}: every X, Y and Z integer equals the source's`, async () => {
        const { crop: c, want } = await crop(g, 17, west);
        expect(c.cloud.metadata?.sourceQuantisation).toEqual({ scale: g.scale, offset: g.offset });
        const { r, out } = convert(c, 'las14');
        expect(out.scale).toEqual(g.scale);
        expect(out.offset).toEqual(g.offset);
        expect(out.triplets).toEqual(want.map((rec) => [rec.x, rec.y, rec.z]));
        expect(r.report.log.some((l) => l.message.startsWith('Scale/offset: kept from source') && l.message.includes('equals the source'))).toBe(true);
        // The native LAS control on the same grid keeps the same integers.
        const native = await loadLas(buildLas(g, 17, records(g)), 'las', 'n.las', 1, undefined, true);
        const fromNative = readOut(convertCloud(native, { format: 'las14' }).file!.bytes);
        expect(fromNative.triplets).toEqual(records(g).map((rec) => [rec.x, rec.y, rec.z]));
      });
    }
  }
});
