/**
 * A validity field (`intensity_valid`, `rgb_valid`, `gps_time_valid`) that
 * holds the codes 0, 1 and 7 in its source is not a flag. A crop that keeps
 * only the 0s and 1s must not become a flag when the cropped LAS is opened
 * again: the OpenLiDARViewer declaration carries the source's meaning, the
 * reload honours it, and the next LAS 1.4 export declares it again. Every
 * generation is compared row by row with the source. Genuine flags still
 * mask, in a file this viewer wrote and in any other.
 */
import { describe, expect, it } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../src/io/copc/CopcSource';
import { readStreamCrop, type StreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { validityUnconfirmedLine } from '../src/convert/spectralLoss';
import { loadLas, loadLasFromFile } from '../src/io/loadLas';
import { olvDeclarationLine, parseOlvDeclaration } from '../src/io/olvDeclaration';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, PointCloud } from '../src/model/PointCloud';
import { subsetCloud } from '../src/render/clip/clipCloud';
import type { ClipBox } from '../src/render/clip/clipBox';
import { buildSyntheticCopc, type SynthNode } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';

const I = ATTR_INTENSITY_INVALID;
const C = ATTR_COLOUR_INVALID;
const T = ATTR_TIME_INVALID;
const CORE = 36; // PDRF 7
const N = 400;
const CENTER: [number, number, number] = [500, 500, 50];
const HALF = 64;
const FIELDS = ['intensity_valid', 'rgb_valid', 'gps_time_valid', 'label'] as const;
const ALL = ['intensity_valid', 'rgb_valid', 'gps_time_valid'];

interface Rec { readonly i: number; readonly x: number; readonly y: number; readonly z: number; readonly codes: readonly [number, number, number] }

const inRoot = (i: number): boolean => i % 5 === 0;
const x0 = (i: number): number => 44_000 + i * 29;
/** Code 7 sits only east of 510 m and outside the root. */
const sevenAt = (i: number): boolean => !inRoot(i) && x0(i) >= 51_000 && i % 3 === 0;

function records(three: boolean): Rec[] {
  let s = 4242;
  const rnd = (): number => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  return Array.from({ length: N }, (_, i) => {
    const code = (k: number): number => (three && sevenAt(i) ? 7 : i % k === 3 ? 0 : 1);
    return {
      i,
      x: x0(i),
      y: 44_000 + Math.floor(rnd() * 12_000),
      z: 4_000 + Math.floor(rnd() * 2_000),
      codes: [code(7), code(5), code(4)] as const,
    };
  });
}

const intensityOf = (r: Rec): number => 100 + r.i;
const rgbOf = (r: Rec, c: number): number => (((r.i + c) % 200) + 1) * 257;
const gpsOf = (r: Rec): number => 3e8 + r.i;

function extraRecord(): Uint8Array {
  const record = new Uint8Array(192 * FIELDS.length);
  FIELDS.forEach((nm, k) => {
    record[k * 192 + 2] = 1;
    record.set(new TextEncoder().encode(nm), k * 192 + 4);
  });
  return record;
}

function keyOf(r: Rec): string {
  if (inRoot(r.i)) return '0-0-0-0';
  const at = (v: number, a: number): number => Math.floor((v / 100 - (CENTER[a] - HALF)) / HALF);
  return `1-${at(r.x, 0)}-${at(r.y, 1)}-${at(r.z, 2)}`;
}

async function buildCopc(recs: Rec[]): Promise<ArrayBuffer> {
  const rec = CORE + FIELDS.length;
  const groups = new Map<string, Rec[]>();
  for (const r of recs) (groups.get(keyOf(r)) ?? groups.set(keyOf(r), []).get(keyOf(r))!).push(r);
  const nodes: SynthNode[] = [...groups].map(([id, g]) => ({ key: id.split('-').map(Number) as SynthNode['key'], pointCount: g.length, byteSize: g.length * rec }));
  const { buffer } = buildSyntheticCopc({
    pointFormat: 7, pointRecordLength: rec, scale: [0.01, 0.01, 0.01], offset: [0, 0, 0], center: CENTER, halfsize: HALF,
    nodes, extraBytesVlr: extraRecord(),
  });
  const source = await CopcSource.open(new ArrayBufferRangeSource(buffer));
  const view = new DataView(buffer);
  for (const node of source.rootPage.nodes) {
    groups.get(node.id)!.forEach((r, k) => {
      const p = node.byteOffset + k * rec;
      view.setInt32(p, r.x, true);
      view.setInt32(p + 4, r.y, true);
      view.setInt32(p + 8, r.z, true);
      view.setUint16(p + 12, intensityOf(r), true);
      view.setUint8(p + 14, 0x11);
      view.setUint8(p + 16, 1);
      view.setFloat64(p + 22, gpsOf(r), true);
      for (let c = 0; c < 3; c++) view.setUint16(p + 30 + c * 2, rgbOf(r, c), true);
      [...r.codes, r.i % 256].forEach((v, c) => view.setUint8(p + CORE + c, v));
    });
  }
  return buffer;
}

const openCopc = (buffer: ArrayBuffer): Promise<StreamingPointCloud> =>
  StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'quality.copc.laz');

/** Crop with the box's east face at `eastM` metres (west face 430 m, y 430-570 m). */
async function streamCrop(cloud: StreamingPointCloud, eastM: number): Promise<StreamCrop> {
  const o = cloud.renderOrigin;
  const box: ClipBox = {
    box: {
      min: [430 - o[0], 430 - o[1], 30 - o[2]].map(Math.fround) as [number, number, number],
      max: [eastM - o[0], 570 - o[1], 70 - o[2]].map(Math.fround) as [number, number, number],
    },
    mode: 'keep-inside',
    enabled: true,
  };
  const viewer = { streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] };
  const out = await readStreamCrop(viewer, box, new AbortController().signal, () => {});
  expect('refusal' in out, 'refusal' in out ? out.refusal : '').toBe(false);
  return out as StreamCrop;
}

/** An ordinary LAS 1.4 source with the same records and fields, written by another program. */
function ordinaryLas(recs: Rec[]): ArrayBuffer {
  const n = recs.length;
  const positions = new Float32Array(n * 3);
  const extraBytes = new Uint8Array(n * FIELDS.length);
  const colors = new Uint8Array(n * 3);
  const rgb16 = new Uint16Array(n * 3);
  recs.forEach((r, k) => {
    positions.set([r.x / 100 - 440, r.y / 100 - 440, r.z / 100 - 40], k * 3);
    extraBytes.set([...r.codes, r.i % 256], k * FIELDS.length);
    for (let c = 0; c < 3; c++) { rgb16[k * 3 + c] = rgbOf(r, c); colors[k * 3 + c] = rgbOf(r, c) >> 8; }
  });
  const cloud = new PointCloud({
    positions,
    intensity: Uint16Array.from(recs, intensityOf),
    classification: new Uint8Array(n).fill(1),
    returnNumber: new Uint8Array(n).fill(1),
    returnCount: new Uint8Array(n).fill(1),
    gpsTime: Float64Array.from(recs, gpsOf),
    colors,
    rgb16,
    extraBytes,
    extraBytesRecord: extraRecord(),
    origin: [440, 440, 40],
    sourceFormat: 'las',
    name: 'ordinary',
    metadata: { pointFormat: 7, sourceQuantisation: { scale: [0.01, 0.01, 0.01], offset: [0, 0, 0] } },
  });
  return otherWriter(write(cloud));
}

/** The file as another program would have written it: same bytes, another System Identifier. */
function otherWriter(bytes: Uint8Array): ArrayBuffer {
  const out = bytes.slice();
  out.fill(0, 26, 58);
  out.set(new TextEncoder().encode('OtherSurveySoftware'), 26);
  return out.buffer;
}

function write(cloud: PointCloud, opts: { scopeNote?: string; pointBasis?: string } = {}): Uint8Array {
  const out = convertCloud(cloud, { format: 'las14', ...opts });
  expect(out.file, JSON.stringify(out.report.log)).not.toBeNull();
  return out.file!.bytes;
}

/** The file opened as the full-resolution export decodes it (`convert/decodeFull.ts`). */
const reopen = (bytes: Uint8Array | ArrayBuffer): Promise<PointCloud> =>
  loadLas(bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes.slice().buffer, 'las', 'crop.las', 1, undefined, true);

interface Row { readonly key: number; readonly intensity: number; readonly rgb: number[]; readonly gps: number; readonly extra: number[] }

/** Each LAS 1.4 PDRF 7 record, keyed by its easting in centimetres. */
function rows(bytes: Uint8Array): Row[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = dv.getUint32(96, true);
  const len = dv.getUint16(105, true);
  const n = Number(dv.getBigUint64(247, true));
  const scale = dv.getFloat64(131, true);
  const offset = dv.getFloat64(155, true);
  expect(bytes[104]).toBe(7);
  expect(len).toBe(CORE + FIELDS.length);
  return Array.from({ length: n }, (_, k) => {
    const p = start + k * len;
    return {
      key: Math.round((dv.getInt32(p, true) * scale + offset) * 100),
      intensity: dv.getUint16(p + 12, true),
      gps: dv.getFloat64(p + 22, true),
      rgb: [0, 1, 2].map((c) => dv.getUint16(p + 30 + c * 2, true)),
      extra: Array.from(bytes.subarray(p + CORE, p + len)),
    };
  });
}

const sourceRow = (r: Rec): Row => ({ key: r.x, intensity: intensityOf(r), gps: gpsOf(r), rgb: [0, 1, 2].map((c) => rgbOf(r, c)), extra: [...r.codes, r.i % 256] });

/** Every row equal to the source row with the same easting; returns the source records kept. */
function expectSourceRows(bytes: Uint8Array, recs: Rec[]): Rec[] {
  const byKey = new Map(recs.map((r) => [r.x, r]));
  return rows(bytes).map((row) => {
    const r = byKey.get(row.key)!;
    expect(r, `row at ${row.key}`).toBeDefined();
    expect(row, `row at ${row.key}`).toEqual(sourceRow(r));
    return r;
  });
}

/** A genuine flag row: measured values as stored, a missing intensity or colour written as 0, the flags kept. */
function expectFlagRows(bytes: Uint8Array, recs: Rec[]): Rec[] {
  const byKey = new Map(recs.map((r) => [r.x, r]));
  return rows(bytes).map((row) => {
    const r = byKey.get(row.key)!;
    expect(row.extra).toEqual([...r.codes, r.i % 256]);
    expect(row.intensity).toBe(r.codes[0] === 0 ? 0 : intensityOf(r));
    if (r.codes[1] !== 0) expect(row.rgb).toEqual([0, 1, 2].map((c) => rgbOf(r, c)));
    expect(row.gps).toBe(gpsOf(r));
    return r;
  });
}

const zeros = (kept: Rec[], field: number): number => kept.filter((r) => r.codes[field] === 0).length;

describe('the declaration keys for validity field meaning', () => {
  it('are written after the other keys and read back; unknown names are dropped', () => {
    const line = olvDeclarationLine({ gpsTimeMeasured: true, validityNotFlag: ['rgb_valid', 'intensity_valid'], validityUnconfirmed: ['gps_time_valid', 'rgb_valid', 'other'] });
    expect(line).toBe('OpenLiDARViewer declaration v1: gps-time=measured; validity-not-flag=intensity_valid,rgb_valid; validity-unconfirmed=gps_time_valid');
    expect(parseOlvDeclaration(line!)).toEqual({ gpsTimeMeasured: true, validityNotFlag: ['intensity_valid', 'rgb_valid'], validityUnconfirmed: ['gps_time_valid'] });
    expect(parseOlvDeclaration('OpenLiDARViewer declaration v1: validity-not-flag=label,x')).toBeNull();
    expect(olvDeclarationLine({ validityNotFlag: [] })).toBeNull();
  });
});

describe('a three-state COPC cropped, reopened and exported again', () => {
  it('a crop that keeps only codes 0 and 1: every generation equals the source row by row', async () => {
    const recs = records(true);
    const first = await streamCrop(await openCopc(await buildCopc(recs)), 505);
    expect(first.cloud.metadata?.spectral?.validityNotFlag).toEqual(ALL);
    const gen1 = write(first.cloud, { scopeNote: first.scopeNote, pointBasis: first.pointBasis });
    const kept = expectSourceRows(gen1, recs);
    expect(kept.length).toBeGreaterThan(50);
    expect(kept.some((r) => r.codes.includes(7))).toBe(false);
    for (const f of [0, 1, 2]) expect(zeros(kept, f)).toBeGreaterThan(5);

    const second = await reopen(gen1);
    expect(second.attributeInvalid).toBeUndefined();
    expect(second.metadata?.spectral?.validityNotFlag).toEqual(ALL);
    const gen2 = write(second);
    expect(expectSourceRows(gen2, recs).length).toBe(kept.length);

    const third = await reopen(gen2);
    expect(third.attributeInvalid).toBeUndefined();
    expect(expectSourceRows(write(third), recs).length).toBe(kept.length);
  });

  it('the whole box: both generations equal the source', async () => {
    const recs = records(true);
    const whole = await streamCrop(await openCopc(await buildCopc(recs)), 570);
    const gen1 = write(whole.cloud);
    expect(expectSourceRows(gen1, recs).length).toBe(N);
    const again = await reopen(gen1);
    expect(again.attributeInvalid).toBeUndefined();
    expect(expectSourceRows(write(again), recs).length).toBe(N);
  });
});

describe('an ordinary three-state LAS cropped, reopened and exported again', () => {
  it('every generation equals the source row by row', async () => {
    const recs = records(true);
    const source = await reopen(ordinaryLas(recs));
    expect(source.attributeInvalid).toBeUndefined();
    expect(source.metadata?.spectral?.validityNotFlag).toEqual(ALL);
    // Keep the records west of 505 m: codes 0 and 1 only.
    const keep = Uint32Array.from(recs.map((r, k) => (r.x < 50_500 ? k : -1)).filter((k) => k >= 0));
    const gen1 = write(subsetCloud(source, keep));
    const kept = expectSourceRows(gen1, recs);
    expect(kept.length).toBe(keep.length);
    expect(kept.some((r) => r.codes.includes(7))).toBe(false);
    for (const f of [0, 1, 2]) expect(zeros(kept, f)).toBeGreaterThan(5);

    const second = await reopen(gen1);
    expect(second.attributeInvalid).toBeUndefined();
    const gen2 = write(second);
    expect(expectSourceRows(gen2, recs).length).toBe(kept.length);
    const third = await reopen(gen2);
    expect(third.attributeInvalid).toBeUndefined();
    expect(expectSourceRows(write(third), recs).length).toBe(kept.length);
  });

  it('the whole file: both generations equal the source', async () => {
    const recs = records(true);
    const gen1 = write(await reopen(ordinaryLas(recs)));
    expect(expectSourceRows(gen1, recs).length).toBe(N);
    expect(expectSourceRows(write(await reopen(gen1)), recs).length).toBe(N);
  });
});

describe('genuine flags still mask', () => {
  const maskOf = (r: Rec): number => (r.codes[0] === 0 ? I : 0) | (r.codes[1] === 0 ? C : 0) | (r.codes[2] === 0 ? T : 0);

  it('an ordinary LAS of 0/1 flags, cropped and reopened: the mask applies each generation', async () => {
    const recs = records(false);
    const source = await reopen(ordinaryLas(recs));
    expect(source.metadata?.spectral?.validityNotFlag).toBeUndefined();
    expect(source.attributeInvalid).toBeDefined();
    recs.forEach((r, k) => expect(source.attributeInvalid![k]).toBe(maskOf(r)));
    const keep = Uint32Array.from(recs.map((r, k) => (r.x < 50_500 ? k : -1)).filter((k) => k >= 0));
    const gen1 = write(subsetCloud(source, keep));
    const kept = expectFlagRows(gen1, recs);
    for (const f of [0, 1, 2]) expect(zeros(kept, f)).toBeGreaterThan(5);
    expect(parseOlvDeclaration(new TextDecoder('latin1').decode(gen1))?.validityNotFlag).toBeUndefined();
    const second = await reopen(gen1);
    kept.forEach((r, k) => expect(second.attributeInvalid![k]).toBe(maskOf(r)));
    expectFlagRows(write(second), recs);
  });

  it('a COPC of flags read whole, then cropped: the reload masks as the crop did', async () => {
    const recs = records(false);
    const cloud = await openCopc(await buildCopc(recs));
    await streamCrop(cloud, 570);
    const part = await streamCrop(cloud, 505);
    expect(part.cloud.attributeInvalid).toBeDefined();
    const gen1 = write(part.cloud);
    const kept = expectFlagRows(gen1, recs);
    const again = await reopen(gen1);
    kept.forEach((r, k) => expect(again.attributeInvalid![k]).toBe(maskOf(r)));
    expectFlagRows(write(again), recs);
  });

  it('a file from another program masks by its 0/1 fields even if it carries the declaration text', async () => {
    const recs = records(true);
    const first = await streamCrop(await openCopc(await buildCopc(recs)), 505);
    const gen1 = write(first.cloud);
    expect(new TextDecoder('latin1').decode(gen1)).toContain('validity-not-flag=intensity_valid,rgb_valid,gps_time_valid');
    const foreign = await reopen(otherWriter(gen1));
    expect(foreign.attributeInvalid).toBeDefined();
    const kept = rows(gen1).map((row) => recs.find((r) => r.x === row.key)!);
    kept.forEach((r, k) => expect(foreign.attributeInvalid![k]).toBe(maskOf(r)));
  });

  it('a file this viewer wrote without the key masks by its 0/1 fields', async () => {
    const recs = records(true);
    const first = await streamCrop(await openCopc(await buildCopc(recs)), 505);
    const bytes = write(first.cloud);
    const text = new TextDecoder('latin1').decode(bytes);
    const at = text.indexOf('validity-not-flag=');
    expect(at).toBeGreaterThan(0);
    // Rename the key in place: same length, unknown to the reader.
    const patched = bytes.slice();
    patched.set(new TextEncoder().encode('validity-not-flax='), at);
    const reopened = await reopen(patched);
    expect(reopened.attributeInvalid).toBeDefined();
    expect(reopened.metadata?.spectral?.validityNotFlag).toBeUndefined();
  });
});

describe('a field not settled for the source', () => {
  it('a partial crop declares it unconfirmed; the reload masks nothing and says so again', async () => {
    const recs = records(false);
    const early = await streamCrop(await openCopc(await buildCopc(recs)), 490);
    expect(early.cloud.metadata?.spectral?.validityUnconfirmed).toEqual(ALL);
    const gen1 = write(early.cloud, { scopeNote: early.scopeNote, pointBasis: early.pointBasis });
    expect(new TextDecoder('latin1').decode(gen1)).toContain('validity-unconfirmed=intensity_valid,rgb_valid,gps_time_valid');
    const kept = expectSourceRows(gen1, recs);
    for (const f of [0, 1, 2]) expect(zeros(kept, f)).toBeGreaterThan(5);

    const again = await reopen(gen1);
    expect(again.attributeInvalid).toBeUndefined();
    expect(again.metadata?.spectral?.validityUnconfirmed).toEqual(ALL);
    expect(again.metadata?.spectral?.validityNotFlag).toBeUndefined();
    // The file declares the fields unconfirmed, so a sampled load does not mark them as the sample's alone.
    const sampled = await loadLasFromFile(new File([gen1.slice().buffer as ArrayBuffer], 'gen1.las'), 'gen1.las', 4);
    expect(sampled.decodedPointCount).toBeLessThan(sampled.declaredPointCount ?? 0);
    expect(sampled.metadata?.spectral?.validityUnconfirmed).toEqual(ALL);
    expect(sampled.metadata?.spectral?.validityUnconfirmedBySample).toBeUndefined();
    const gen2 = write(again);
    const text = new TextDecoder('latin1').decode(gen2);
    for (const f of ALL) expect(text).toContain(validityUnconfirmedLine(f, true));
    expect(text).toContain('validity-unconfirmed=intensity_valid,rgb_valid,gps_time_valid');
    expectSourceRows(gen2, recs);
  });
});
