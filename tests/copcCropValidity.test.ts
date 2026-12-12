/**
 * A full-resolution crop of a streamed COPC keeps each point's
 * `intensity_valid`, `rgb_valid` and `gps_time_valid` flag with its own
 * point. The source has five nodes; the crop keeps part of them. The written
 * LAS 1.4 records are read directly and matched to their source records by
 * the stored X integer.
 */
import { describe, expect, it } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../src/io/copc/CopcSource';
import { readStreamCrop, type StreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas } from '../src/io/loadLas';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID } from '../src/model/PointCloud';
import type { ClipBox } from '../src/render/clip/clipBox';
import { buildSyntheticCopc, type SynthNode } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';

const CORE = 36; // PDRF 7
const N = 400;
const CENTER: [number, number, number] = [500, 500, 50];
const HALF = 64;

interface Src {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly i: number;
  readonly intensity: number;
  readonly rgb: number;
  readonly time: number;
  readonly gps: number;
  readonly label: number;
}

function records(): Src[] {
  let s = 4242;
  const rnd = (): number => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  return Array.from({ length: N }, (_, i) => ({
    x: 44_000 + i * 29,
    y: 44_000 + Math.floor(rnd() * 12_000),
    z: 4_000 + Math.floor(rnd() * 2_000),
    i,
    intensity: i % 7 === 3 ? 0 : 1,
    rgb: i % 5 === 1 ? 0 : 1,
    time: i % 4 === 2 ? 0 : 1,
    // Point 0 holds a valid GPS time of 0; the invalid ones hold 0 as well.
    gps: i === 0 || i % 4 === 2 ? 0 : 1000 + i,
    label: (i * 37) % 256,
  }));
}

interface Encoding { readonly options: number; readonly scale: number; readonly offset: number; readonly raw: (f: number) => number }
const PLAIN: Encoding = { options: 0, scale: 1, offset: 0, raw: (f) => f };
const INVERSE: Encoding = { options: 8 | 16, scale: -1, offset: 1, raw: (f) => 1 - f };

function descriptor(name: string, enc: Encoding): Uint8Array {
  const d = new Uint8Array(192);
  const dv = new DataView(d.buffer);
  d[2] = 1;
  d[3] = enc.options;
  d.set(new TextEncoder().encode(name), 4);
  if (enc.options & 8) dv.setFloat64(112, enc.scale, true);
  if (enc.options & 16) dv.setFloat64(136, enc.offset, true);
  return d;
}

const FIELDS = ['intensity_valid', 'rgb_valid', 'gps_time_valid', 'label'] as const;

/** Root plus depth-1 nodes; every fifth record in the root, the rest by octant. */
async function buildCopc(recs: Src[], enc: Encoding, withFlags = true): Promise<ArrayBuffer> {
  const names = withFlags ? FIELDS : (['label'] as const);
  const rec = CORE + names.length;
  const record = new Uint8Array(192 * names.length);
  names.forEach((nm, k) => record.set(descriptor(nm, nm === 'label' ? PLAIN : enc), k * 192));
  const keyOf = (r: Src): string => {
    if (r.i % 5 === 0) return '0-0-0-0';
    const at = (v: number, a: number) => Math.floor((v / 100 - (CENTER[a] - HALF)) / HALF);
    return `1-${at(r.x, 0)}-${at(r.y, 1)}-${at(r.z, 2)}`;
  };
  const groups = new Map<string, Src[]>();
  for (const r of recs) (groups.get(keyOf(r)) ?? groups.set(keyOf(r), []).get(keyOf(r))!).push(r);
  expect(groups.size).toBeGreaterThanOrEqual(5);
  const nodes: SynthNode[] = [...groups].map(([id, g]) => ({ key: id.split('-').map(Number) as SynthNode['key'], pointCount: g.length, byteSize: g.length * rec }));
  const { buffer } = buildSyntheticCopc({
    pointFormat: 7, pointRecordLength: rec, scale: [0.01, 0.01, 0.01], offset: [0, 0, 0], center: CENTER, halfsize: HALF,
    nodes, extraBytesVlr: record,
  });
  const source = await CopcSource.open(new ArrayBufferRangeSource(buffer));
  const view = new DataView(buffer);
  for (const node of source.rootPage.nodes) {
    groups.get(node.id)!.forEach((r, k) => {
      const p = node.byteOffset + k * rec;
      view.setInt32(p, r.x, true);
      view.setInt32(p + 4, r.y, true);
      view.setInt32(p + 8, r.z, true);
      view.setUint16(p + 12, 100 + r.i, true);
      view.setUint8(p + 14, 0x11);
      view.setUint8(p + 16, 1);
      view.setFloat64(p + 22, r.gps, true);
      for (let c = 0; c < 3; c++) view.setUint16(p + 30 + c * 2, ((r.i + c) % 200) * 257, true);
      const vals = withFlags ? [enc.raw(r.intensity), enc.raw(r.rgb), enc.raw(r.time), r.label] : [r.label];
      vals.forEach((v, c) => view.setUint8(p + CORE + c, v));
    });
  }
  return buffer;
}

const viewerOf = (cloud: StreamingPointCloud) => ({ streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] });

async function cropWest(buffer: ArrayBuffer): Promise<StreamCrop> {
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'validity.copc.laz');
  const o = cloud.renderOrigin;
  const box: ClipBox = {
    box: {
      min: [430 - o[0], 430 - o[1], 30 - o[2]].map(Math.fround) as [number, number, number],
      max: [500 - o[0], 570 - o[1], 70 - o[2]].map(Math.fround) as [number, number, number],
    },
    mode: 'keep-inside',
    enabled: true,
  };
  const out = await readStreamCrop(viewerOf(cloud), box, new AbortController().signal, () => {});
  expect('refusal' in out, 'refusal' in out ? out.refusal : '').toBe(false);
  return out as StreamCrop;
}

/** Each written record's X integer and its Extra Bytes, read from the bytes. */
function readOut(bytes: Uint8Array): { x: number; extra: number[] }[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = dv.getUint32(96, true);
  const len = dv.getUint16(105, true);
  const n = Number(dv.getBigUint64(247, true));
  expect(bytes[104]).toBe(7);
  return Array.from({ length: n }, (_, k) => {
    const p = start + k * len;
    return { x: dv.getInt32(p, true), extra: Array.from(bytes.subarray(p + CORE, p + len)) };
  });
}

describe('a COPC crop keeps the per-point validity flags', () => {
  for (const [label, enc] of [['plain bytes', PLAIN], ['scale -1, offset +1', INVERSE]] as const) {
    it(`${label}: the written flags equal the source flags point by point`, async () => {
      const recs = records();
      const crop = await cropWest(await buildCopc(recs, enc));
      const byX = new Map(recs.map((r) => [r.x, r]));
      const { file } = convertCloud(crop.cloud, { format: 'las14', scopeNote: crop.scopeNote, pointBasis: crop.pointBasis });
      expect(file).not.toBeNull();
      const out = readOut(file!.bytes);
      expect(out.length).toBeGreaterThan(50);
      expect(out.length).toBeLessThan(N);
      const kept = out.map((o) => byX.get(o.x)!);
      // The crop keeps invalid samples of every kind, from more than one node.
      expect(kept.filter((r) => r.intensity === 0).length).toBeGreaterThan(5);
      expect(kept.filter((r) => r.rgb === 0).length).toBeGreaterThan(5);
      expect(kept.filter((r) => r.time === 0).length).toBeGreaterThan(5);
      expect(kept.some((r) => r.i === 0)).toBe(true);
      out.forEach((o, k) => {
        const r = kept[k];
        expect(o.extra).toEqual([enc.raw(r.intensity), enc.raw(r.rgb), enc.raw(r.time), r.label]);
      });
      // Reopened, each point carries its own mask.
      const back = await loadLas(file!.bytes.slice().buffer as ArrayBuffer, 'las', 'crop.las', 1, undefined, true);
      expect(back.pointCount).toBe(out.length);
      const want = kept.map((r) => (r.intensity ? 0 : ATTR_INTENSITY_INVALID) | (r.rgb ? 0 : ATTR_COLOUR_INVALID) | (r.time ? 0 : ATTR_TIME_INVALID));
      expect(Array.from(back.attributeInvalid!)).toEqual(want);
      // Point 0's GPS time of 0 stays valid.
      const zero = kept.findIndex((r) => r.i === 0);
      expect(back.gpsTime![zero]).toBe(0);
      expect(back.attributeInvalid![zero] & ATTR_TIME_INVALID).toBe(0);
    });
  }

  it('the crop cloud mask matches the source flags before writing', async () => {
    const recs = records();
    const crop = await cropWest(await buildCopc(recs, PLAIN));
    const mask = crop.cloud.attributeInvalid!;
    expect(mask.length).toBe(crop.cloud.pointCount);
    const counts = [ATTR_INTENSITY_INVALID, ATTR_COLOUR_INVALID, ATTR_TIME_INVALID].map((b) => mask.filter((m) => (m & b) !== 0).length);
    expect(counts.every((c) => c > 5)).toBe(true);
  });

  it('a stored GPS time of 0 that the settled flags mark measured is named as time', async () => {
    const recs = records().map((r) => ({ ...r, gps: 0 }));
    const crop = await cropWest(await buildCopc(recs, PLAIN));
    expect(crop.cloud.metadata?.spectral?.pointTime).toBe(true);
    const none = await cropWest(await buildCopc(recs, PLAIN, false));
    expect([...none.cloud.gpsTime!].filter((t) => t !== 0).length, JSON.stringify(none.cloud.metadata?.spectral)).toBe(0);
    expect(none.cloud.metadata?.spectral?.pointTime).toBeFalsy();
  });

  it('a source with no validity fields gives no mask, and other Extra Bytes are kept', async () => {
    const recs = records();
    const crop = await cropWest(await buildCopc(recs, PLAIN, false));
    expect(crop.cloud.attributeInvalid).toBeUndefined();
    const byX = new Map(recs.map((r) => [r.x, r]));
    const out = readOut(convertCloud(crop.cloud, { format: 'las14' }).file!.bytes);
    out.forEach((o) => expect(o.extra).toEqual([byX.get(o.x)!.label]));
  });
});
