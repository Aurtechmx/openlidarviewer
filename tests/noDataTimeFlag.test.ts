/**
 * A `gps_time_valid` field may declare a no-data value: the producer does not
 * know whether the point's time is valid. A stored time of 0 there is not a
 * measured time. The streamed COPC crop and the LAS load decide this the same
 * way, and a LAS 1.4 export declares `gps-time=measured` only when a written
 * zero time is flagged measured, not when it is flagged no-data. A LAS 1.2
 * export, which writes no flag, names the no-data points as a loss and
 * declares no measured time when any written zero is no-data or invalid.
 */
import { describe, expect, it } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../src/io/copc/CopcSource';
import { readStreamCrop, type StreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas } from '../src/io/loadLas';
import { parseOlvDeclaration } from '../src/io/olvDeclaration';
import { spectralLosses } from '../src/convert/spectralLoss';
import { ATTR_TIME_INVALID } from '../src/model/PointCloud';
import { countNoDataTime } from '../src/io/lasExtraBytes';
import type { PointCloud } from '../src/model/PointCloud';
import { subsetCloud } from '../src/render/clip/clipCloud';
import type { ClipBox } from '../src/render/clip/clipBox';
import { buildSyntheticCopc, type SynthNode } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';

const CORE = 36; // PDRF 7
const N = 400;
const CENTER: [number, number, number] = [500, 500, 50];
const HALF = 64;
const FIELDS = ['intensity_valid', 'rgb_valid', 'gps_time_valid'] as const;
/** The raw byte the `gps_time_valid` descriptor declares as no-data. */
const NO_DATA = 2;

interface Rec { readonly i: number; readonly x: number; readonly y: number; readonly z: number; readonly timeFlag: number }

const recs = (timeFlag: (i: number) => number): Rec[] =>
  Array.from({ length: N }, (_, i) => ({ i, x: 44_000 + i * 29, y: 44_000 + (i * 37) % 12_000, z: 4_000 + (i * 13) % 2000, timeFlag: timeFlag(i) }));

/** Three u8 descriptors; `gps_time_valid` declares raw 2 as no-data. */
function extraRecord(): Uint8Array {
  const record = new Uint8Array(192 * FIELDS.length);
  const dv = new DataView(record.buffer);
  FIELDS.forEach((nm, k) => {
    record[k * 192 + 2] = 1;
    record.set(new TextEncoder().encode(nm), k * 192 + 4);
  });
  const t = 2 * 192;
  record[t + 3] |= 1;
  dv.setBigUint64(t + 40, BigInt(NO_DATA), true);
  return record;
}

/** One core record plus the three flag bytes, time 0. */
function writeRecord(view: DataView, p: number, r: Rec): void {
  view.setInt32(p, r.x, true);
  view.setInt32(p + 4, r.y, true);
  view.setInt32(p + 8, r.z, true);
  view.setUint16(p + 12, 100 + r.i, true);
  view.setUint8(p + 14, 0x11);
  view.setUint8(p + 16, 1);
  view.setFloat64(p + 22, 0, true);
  for (let c = 0; c < 3; c++) view.setUint16(p + 30 + c * 2, 257 * (1 + (r.i % 200)), true);
  view.setUint8(p + CORE, 1);
  view.setUint8(p + CORE + 1, 1);
  view.setUint8(p + CORE + 2, r.timeFlag);
}

const keyOf = (r: Rec): string => {
  if (r.i % 5 === 0) return '0-0-0-0';
  const at = (v: number, a: number): number => Math.floor((v / 100 - (CENTER[a] - HALF)) / HALF);
  return `1-${at(r.x, 0)}-${at(r.y, 1)}-${at(r.z, 2)}`;
};

async function buildCopc(rs: readonly Rec[]): Promise<ArrayBuffer> {
  const rec = CORE + FIELDS.length;
  const groups = new Map<string, Rec[]>();
  for (const r of rs) (groups.get(keyOf(r)) ?? groups.set(keyOf(r), []).get(keyOf(r))!).push(r);
  const nodes: SynthNode[] = [...groups].map(([id, g]) => ({ key: id.split('-').map(Number) as SynthNode['key'], pointCount: g.length, byteSize: g.length * rec }));
  const { buffer } = buildSyntheticCopc({
    pointFormat: 7, pointRecordLength: rec, scale: [0.01, 0.01, 0.01], offset: [0, 0, 0], center: CENTER, halfsize: HALF,
    nodes, extraBytesVlr: extraRecord(),
  });
  const source = await CopcSource.open(new ArrayBufferRangeSource(buffer));
  const view = new DataView(buffer);
  for (const node of source.rootPage.nodes) groups.get(node.id)!.forEach((r, k) => writeRecord(view, node.byteOffset + k * rec, r));
  return buffer;
}

/** The same records as a plain LAS 1.4 file from another producer. */
function buildLas(rs: readonly Rec[]): ArrayBuffer {
  const len = CORE + FIELDS.length;
  const vlr = 192 * FIELDS.length;
  const start = 375 + 54 + vlr;
  const buffer = new ArrayBuffer(start + rs.length * len);
  const v = new DataView(buffer);
  const ascii = (at: number, t: string): void => t.split('').forEach((ch, k) => v.setUint8(at + k, ch.charCodeAt(0)));
  ascii(0, 'LASF');
  ascii(26, 'Producer');
  v.setUint8(24, 1);
  v.setUint8(25, 4);
  v.setUint16(94, 375, true);
  v.setUint32(96, start, true);
  v.setUint32(100, 1, true);
  v.setUint8(104, 7);
  v.setUint16(105, len, true);
  for (let a = 0; a < 3; a++) v.setFloat64(131 + a * 8, 0.01, true);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const r of rs) [r.x, r.y, r.z].forEach((c, a) => { lo[a] = Math.min(lo[a], c / 100); hi[a] = Math.max(hi[a], c / 100); });
  for (let a = 0; a < 3; a++) {
    v.setFloat64(179 + a * 16, hi[a], true);
    v.setFloat64(187 + a * 16, lo[a], true);
  }
  v.setBigUint64(247, BigInt(rs.length), true);
  v.setBigUint64(255, BigInt(rs.length), true);
  ascii(375 + 2, 'LASF_Spec');
  v.setUint16(375 + 18, 4, true);
  v.setUint16(375 + 20, vlr, true);
  new Uint8Array(buffer).set(extraRecord(), 375 + 54);
  rs.forEach((r, k) => writeRecord(v, start + k * len, r));
  return buffer;
}

async function cropAll(buffer: ArrayBuffer): Promise<StreamCrop> {
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'flags.copc.laz');
  const o = cloud.renderOrigin;
  const box: ClipBox = {
    box: {
      min: [430 - o[0], 430 - o[1], 30 - o[2]].map(Math.fround) as [number, number, number],
      max: [570 - o[0], 570 - o[1], 70 - o[2]].map(Math.fround) as [number, number, number],
    },
    mode: 'keep-inside',
    enabled: true,
  };
  const viewer = { streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] };
  const out = await readStreamCrop(viewer, box, new AbortController().signal, () => {});
  expect('refusal' in out, 'refusal' in out ? out.refusal : '').toBe(false);
  return out as StreamCrop;
}

function las14(cloud: PointCloud): Uint8Array {
  const out = convertCloud(cloud, { format: 'las14' });
  expect(out.file, JSON.stringify(out.report.log)).not.toBeNull();
  return out.file!.bytes;
}

const timeDeclared = (bytes: Uint8Array): boolean => {
  const line = /OpenLiDARViewer declaration v1:[^\n\0]*/.exec(new TextDecoder().decode(bytes));
  return line !== null && parseOlvDeclaration(line[0])?.gpsTimeMeasured === true;
};

const reopen = (bytes: Uint8Array): Promise<PointCloud> => loadLas(bytes.slice().buffer as ArrayBuffer, 'las', 'crop.las', 1, undefined, true);
const openLas = (buffer: ArrayBuffer): Promise<PointCloud> => loadLas(buffer.slice(0), 'las', 'flags.las', 1, undefined, true);

describe('a streamed crop whose zero times are flagged no-data', () => {
  it('holds no measured time, declares none, and agrees with the LAS load', async () => {
    const rs = recs(() => NO_DATA);
    const crop = await cropAll(await buildCopc(rs));
    expect(crop.cloud.pointCount).toBe(N);
    expect(crop.cloud.metadata?.spectral?.pointTime).toBeUndefined();
    const bytes = las14(crop.cloud);
    expect(timeDeclared(bytes)).toBe(false);
    expect((await reopen(bytes)).metadata?.spectral?.pointTime).toBeUndefined();
    expect((await openLas(buildLas(rs))).metadata?.spectral?.pointTime).toBeUndefined();
  });

  it('control: zero times flagged measured are a time in both paths', async () => {
    const rs = recs((i) => (i % 2 === 0 ? 1 : NO_DATA));
    const crop = await cropAll(await buildCopc(rs));
    expect(crop.cloud.metadata?.spectral?.pointTime).toBe(true);
    const bytes = las14(crop.cloud);
    expect(timeDeclared(bytes)).toBe(true);
    expect((await reopen(bytes)).metadata?.spectral?.pointTime).toBe(true);
    expect((await openLas(buildLas(rs))).metadata?.spectral?.pointTime).toBe(true);
  });
});

describe('a LAS clip of zero-time points', () => {
  const rs = recs((i) => (i % 2 === 0 ? 1 : NO_DATA));
  const pick = (pc: PointCloud, odd: boolean): PointCloud =>
    subsetCloud(pc, Uint32Array.from({ length: pc.pointCount / 2 }, (_, k) => 2 * k + (odd ? 1 : 0)));

  it('declares no measured time where every kept point is flagged no-data', async () => {
    const pc = await openLas(buildLas(rs));
    expect(pc.metadata?.spectral?.pointTime).toBe(true);
    expect(timeDeclared(las14(pick(pc, true)))).toBe(false);
  });

  it('control: declares the time where kept points are flagged measured', async () => {
    const pc = await openLas(buildLas(rs));
    const bytes = las14(pick(pc, false));
    expect(timeDeclared(bytes)).toBe(true);
    expect((await reopen(bytes)).metadata?.spectral?.pointTime).toBe(true);
  });
});

/** A LAS 1.2 write keeps neither gps_time_valid nor the mask. */
function las12(cloud: PointCloud, allowSpectralLoss = true): ReturnType<typeof convertCloud> {
  return convertCloud(cloud, { format: 'las', allowSpectralLoss });
}

describe('a LAS 1.2 export of zero times, some flagged no-data', () => {
  const rs = recs((i) => (i % 2 === 0 ? 1 : NO_DATA));
  const UNKNOWN = /200 points whose GPS time the source flags as not known \(gps_time_valid no-data\) are written with the stored time, which LAS 1.2 cannot mark/;

  it('is refused without the reduced-copy opt-in, and the refusal names the points', async () => {
    const out = las12(await openLas(buildLas(rs)), false);
    expect(out.file).toBeNull();
    expect(JSON.stringify(out.report.log)).toMatch(UNKNOWN);
  });

  it('names the points in the report and declares no measured time', async () => {
    const out = las12(await openLas(buildLas(rs)));
    expect(out.file, JSON.stringify(out.report.log)).not.toBeNull();
    expect((out.report.events ?? []).map((e) => e.message).join(' ')).toMatch(UNKNOWN);
    expect(timeDeclared(out.file!.bytes)).toBe(false);
  });

  it('reopened, clipped to the former no-data points and written as LAS 1.4, declares no measured time', async () => {
    const re = await reopen(las12(await openLas(buildLas(rs))).file!.bytes);
    expect(re.metadata?.spectral?.pointTime).toBeUndefined();
    const odd = subsetCloud(re, Uint32Array.from({ length: re.pointCount / 2 }, (_, k) => 2 * k + 1));
    expect(timeDeclared(las14(odd))).toBe(false);
  });

  it('a streamed crop written as LAS 1.2 declares no measured time either', async () => {
    const out = las12((await cropAll(await buildCopc(rs))).cloud);
    expect(out.file, JSON.stringify(out.report.log)).not.toBeNull();
    expect((out.report.events ?? []).map((e) => e.message).join(' ')).toMatch(UNKNOWN);
    expect(timeDeclared(out.file!.bytes)).toBe(false);
  });

  it('zero times flagged invalid beside measured ones: LAS 1.2 declares no measured time', async () => {
    const out = las12(await openLas(buildLas(recs((i) => (i % 2 === 0 ? 1 : 0)))));
    expect(out.file, JSON.stringify(out.report.log)).not.toBeNull();
    expect(timeDeclared(out.file!.bytes)).toBe(false);
  });

  it('control: every zero time flagged measured is still declared in LAS 1.2', async () => {
    const out = las12(await openLas(buildLas(recs(() => 1))));
    expect(out.file, JSON.stringify(out.report.log)).not.toBeNull();
    expect((out.report.events ?? []).map((e) => e.message).join(' ')).not.toMatch(/flags as not known/);
    expect(timeDeclared(out.file!.bytes)).toBe(true);
    expect((await reopen(out.file!.bytes)).metadata?.spectral?.pointTime).toBe(true);
  });

  it('control: LAS 1.4 keeps the flags, so the measured zeros are declared and nothing is reported lost', async () => {
    const out = convertCloud(await openLas(buildLas(rs)), { format: 'las14' });
    expect(out.file, JSON.stringify(out.report.log)).not.toBeNull();
    expect(JSON.stringify(out.report)).not.toMatch(/flags as not known/);
    expect(timeDeclared(out.file!.bytes)).toBe(true);
  });
});

describe('the count of no-data times the Export panel lists', () => {
  it('counts flagged no-data points the mask leaves valid, and only for LAS 1.2 targets', async () => {
    const pc = await openLas(buildLas(recs((i) => (i % 2 === 0 ? 1 : NO_DATA))));
    const k = countNoDataTime(pc, pc.pointCount, ATTR_TIME_INVALID, false);
    expect(k).toBe(N / 2);
    expect(countNoDataTime(pc, pc.pointCount, ATTR_TIME_INVALID, true)).toBe(0);
    expect(spectralLosses({ timeUnknown: k }, {}, 'las').join(' ')).toMatch(/200 points whose GPS time the source flags as not known/);
    expect(spectralLosses({ timeUnknown: k }, {}, 'las14')).toEqual([]);
    expect(spectralLosses({ timeUnknown: 1 }, {}, 'laz').join(' ')).toMatch(/1 point whose GPS time the source flags as not known \(gps_time_valid no-data\) is written/);
  });
});
