/**
 * Whether an Extra Bytes field named `intensity_valid`, `rgb_valid` or
 * `gps_time_valid` is a validity flag is decided once for a streamed COPC,
 * from what the whole source shows, never from the records one crop or one
 * set of resident nodes happens to hold. A field holding 0, 1 and 7 is a
 * quality code: a crop that leaves out the 7s must still write every
 * measured intensity, colour and time and every stored code. Each crop is
 * compared record by record with the full-box export of the same file.
 *
 * The source has a root and depth-1 nodes. Records east of x = 510 m that
 * are not in the root hold code 7 in the three-state fields, so a box with
 * its east face at 490 m never reads them and one at 505 m reads their nodes
 * without keeping them.
 */
import { describe, expect, it } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { buildResidentSnapshot, streamedMetadata } from '../src/render/streaming/residentSnapshot';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../src/io/copc/CopcSource';
import type { DecodedChunk } from '../src/io/copc/copcChunkDecode';
import { readStreamCrop, type StreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { withIntensityExtraBytes } from '../src/convert/intensityExtraBytes';
import { spectralLosses, validityUnconfirmedLine } from '../src/convert/spectralLoss';
import { streamedSpectral } from '../src/io/sourceSpectral';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { ValidityEvidence } from '../src/io/lasExtraBytes';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID } from '../src/model/PointCloud';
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

interface Rec { readonly i: number; readonly x: number; readonly y: number; readonly z: number; readonly codes: readonly [number, number, number] }

/** Which fields hold three states (0, 1, 7); the others hold flags only. */
interface Kinds { readonly intensity: boolean; readonly rgb: boolean; readonly time: boolean }
const THREE: Kinds = { intensity: true, rgb: true, time: true };
const BINARY: Kinds = { intensity: false, rgb: false, time: false };
const MIXED: Kinds = { intensity: true, rgb: false, time: false };

const inRoot = (i: number): boolean => i % 5 === 0;
const x0 = (i: number): number => 44_000 + i * 29;
/** Code 7 sits only east of 510 m and outside the root. */
const sevenAt = (i: number): boolean => !inRoot(i) && x0(i) >= 51_000 && i % 3 === 0;

function records(kinds: Kinds): Rec[] {
  let s = 777;
  const rnd = (): number => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  return Array.from({ length: N }, (_, i) => {
    const flag = (k: number): number => (i % k === 3 ? 0 : 1);
    const code = (three: boolean, k: number): number => (three && sevenAt(i) ? 7 : flag(k));
    return {
      i,
      x: x0(i),
      y: 44_000 + Math.floor(rnd() * 12_000),
      z: 4_000 + Math.floor(rnd() * 2_000),
      codes: [code(kinds.intensity, 7), code(kinds.rgb, 5), code(kinds.time, 4)] as const,
    };
  });
}

const intensityOf = (r: Rec): number => 100 + r.i;
const rgbOf = (r: Rec, c: number): number => (((r.i + c) % 200) + 1) * 257;
const gpsOf = (r: Rec): number => 3e8 + r.i;

/** The node a record sits in. */
function keyOf(r: Rec): string {
  if (inRoot(r.i)) return '0-0-0-0';
  const at = (v: number, a: number): number => Math.floor((v / 100 - (CENTER[a] - HALF)) / HALF);
  return `1-${at(r.x, 0)}-${at(r.y, 1)}-${at(r.z, 2)}`;
}

async function buildCopc(recs: Rec[], rgb: (r: Rec, c: number) => number = rgbOf): Promise<ArrayBuffer> {
  const rec = CORE + FIELDS.length;
  const record = new Uint8Array(192 * FIELDS.length);
  FIELDS.forEach((nm, k) => {
    record[k * 192 + 2] = 1;
    record.set(new TextEncoder().encode(nm), k * 192 + 4);
  });
  const groups = new Map<string, Rec[]>();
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
      view.setUint16(p + 12, intensityOf(r), true);
      view.setUint8(p + 14, 0x11);
      view.setUint8(p + 16, 1);
      view.setFloat64(p + 22, gpsOf(r), true);
      for (let c = 0; c < 3; c++) view.setUint16(p + 30 + c * 2, rgb(r, c), true);
      [...r.codes, r.i % 256].forEach((v, c) => view.setUint8(p + CORE + c, v));
    });
  }
  return buffer;
}

const open = (buffer: ArrayBuffer): Promise<StreamingPointCloud> =>
  StreamingPointCloud.open(new ArrayBufferRangeSource(buffer.slice(0)), 'quality.copc.laz');

const viewerOf = (cloud: StreamingPointCloud) => ({ streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] });

/** Crop with the box's east face at `eastM` metres (west face 430 m, y 430-570 m). */
async function crop(cloud: StreamingPointCloud, eastM: number): Promise<StreamCrop> {
  const o = cloud.renderOrigin;
  const box: ClipBox = {
    box: {
      min: [430 - o[0], 430 - o[1], 30 - o[2]].map(Math.fround) as [number, number, number],
      max: [eastM - o[0], 570 - o[1], 70 - o[2]].map(Math.fround) as [number, number, number],
    },
    mode: 'keep-inside',
    enabled: true,
  };
  const out = await readStreamCrop(viewerOf(cloud), box, new AbortController().signal, () => {});
  expect('refusal' in out, 'refusal' in out ? out.refusal : '').toBe(false);
  return out as StreamCrop;
}

interface Row { readonly x: number; readonly intensity: number; readonly rgb: number[]; readonly gps: number; readonly extra: number[] }

/** Each written LAS 1.4 record, read from the bytes. */
function written(c: StreamCrop): Row[] {
  const { file } = convertCloud(c.cloud, { format: 'las14', scopeNote: c.scopeNote, pointBasis: c.pointBasis });
  expect(file).not.toBeNull();
  const bytes = file!.bytes;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = dv.getUint32(96, true);
  const len = dv.getUint16(105, true);
  const n = Number(dv.getBigUint64(247, true));
  expect(bytes[104]).toBe(7);
  return Array.from({ length: n }, (_, k) => {
    const p = start + k * len;
    return {
      x: dv.getInt32(p, true),
      intensity: dv.getUint16(p + 12, true),
      gps: dv.getFloat64(p + 22, true),
      rgb: [0, 1, 2].map((c) => dv.getUint16(p + 30 + c * 2, true)),
      extra: Array.from(bytes.subarray(p + CORE, p + len)),
    };
  });
}

const sourceRow = (r: Rec): Row => ({ x: r.x, intensity: intensityOf(r), gps: gpsOf(r), rgb: [0, 1, 2].map((c) => rgbOf(r, c)), extra: [...r.codes, r.i % 256] });

/** The crop's rows, each equal to the full-box export's row for the same record. */
function expectMatchesFullBox(part: Row[], full: Row[]): void {
  const byX = new Map(full.map((r) => [r.x, r]));
  expect(byX.size).toBe(N);
  for (const r of part) expect(r, `record at x ${r.x}`).toEqual(byX.get(r.x));
}

describe('a quality code that looks like a flag inside a COPC crop', () => {
  it('the full-box export keeps every measured value and code of a three-state source', async () => {
    const recs = records(THREE);
    const full = await crop(await open(await buildCopc(recs)), 570);
    expect(full.cloud.attributeInvalid).toBeUndefined();
    const rows = written(full);
    expect(rows.length).toBe(N);
    const byX = new Map(recs.map((r) => [r.x, r]));
    for (const r of rows) expect(r).toEqual(sourceRow(byX.get(r.x)!));
  });

  for (const [label, east] of [
    ['a crop that reads the 7s\' nodes but keeps none of the 7s', 505],
    ['a crop that never reads the nodes holding the 7s', 490],
    ['a crop that keeps some of the 7s', 540],
  ] as const) {
    it(`${label}: every intensity, colour, time and code equals the full-box export`, async () => {
      const recs = records(THREE);
      const buffer = await buildCopc(recs);
      const full = written(await crop(await open(buffer), 570));
      const part = await crop(await open(buffer), east);
      const rows = written(part);
      const kept = rows.map((r) => recs.find((s) => s.x === r.x)!);
      expect(rows.length).toBeGreaterThan(50);
      expect(rows.length).toBeLessThan(N);
      // The kept codes include 0, so a per-crop reading would have zeroed these.
      expect(kept.filter((r) => r.codes[0] === 0).length).toBeGreaterThan(5);
      expect(kept.filter((r) => r.codes[1] === 0).length).toBeGreaterThan(5);
      expect(kept.some((r) => r.codes[0] === 7)).toBe(east === 540);
      expect(part.cloud.attributeInvalid).toBeUndefined();
      expectMatchesFullBox(rows, full);
      rows.forEach((r, k) => expect(r).toEqual(sourceRow(kept[k])));
    });
  }

  it('a quality code beside a genuine flag keeps its stored codes; only the flag masks', async () => {
    const recs = records(MIXED);
    const buffer = await buildCopc(recs);
    const full = written(await crop(await open(buffer), 570));
    const part = await crop(await open(buffer), 505);
    const mask = part.cloud.attributeInvalid!;
    expect(mask).toBeDefined();
    const rows = written(part);
    const kept = rows.map((r) => recs.find((s) => s.x === r.x)!);
    expect(kept.some((r) => r.codes[0] === 7)).toBe(false);
    expect(kept.filter((r) => r.codes[0] === 0).length).toBeGreaterThan(5);
    kept.forEach((r, k) => {
      expect(mask[k] & I).toBe(0);
      expect(mask[k] & C).toBe(r.codes[1] === 0 ? C : 0);
      expect(mask[k] & T).toBe(r.codes[2] === 0 ? T : 0);
      // The intensity and its code 0 stay as stored.
      expect(rows[k].intensity).toBe(intensityOf(r));
      expect(rows[k].extra).toEqual([...r.codes, r.i % 256]);
    });
    expectMatchesFullBox(rows, full);
  });
});

describe('genuine flags in a COPC crop', () => {
  it('a crop that reads every node keeps the mask, and each record equals the full-box export', async () => {
    const recs = records(BINARY);
    const buffer = await buildCopc(recs);
    const full = written(await crop(await open(buffer), 570));
    const part = await crop(await open(buffer), 505);
    const mask = part.cloud.attributeInvalid!;
    expect(mask).toBeDefined();
    const rows = written(part);
    const kept = rows.map((r) => recs.find((s) => s.x === r.x)!);
    kept.forEach((r, k) => expect(mask[k]).toBe((r.codes[0] === 0 ? I : 0) | (r.codes[1] === 0 ? C : 0) | (r.codes[2] === 0 ? T : 0)));
    for (const bit of [I, C, T]) expect(mask.filter((m) => (m & bit) !== 0).length).toBeGreaterThan(5);
    expectMatchesFullBox(rows, full);
    // The flags are written as stored, and a missing intensity or colour is written as 0.
    rows.forEach((r, k) => {
      expect(r.extra).toEqual([...kept[k].codes, kept[k].i % 256]);
      expect(r.intensity).toBe(kept[k].codes[0] === 0 ? 0 : intensityOf(kept[k]));
    });
  });

  it('before the whole file is seen a crop writes the stored values and flags unchanged; after, it masks', async () => {
    const recs = records(BINARY);
    const cloud = await open(await buildCopc(recs));
    const early = await crop(cloud, 490);
    expect(cloud.validityEvidence.complete).toBe(false);
    expect(early.cloud.attributeInvalid).toBeUndefined();
    const rows = written(early);
    const byX = new Map(recs.map((r) => [r.x, r]));
    for (const r of rows) expect(r).toEqual(sourceRow(byX.get(r.x)!));
    // A full-box read on the same stream settles the fields as flags.
    const full = written(await crop(cloud, 570));
    expect(cloud.validityEvidence.complete).toBe(true);
    const late = await crop(cloud, 490);
    expect(late.cloud.attributeInvalid).toBeDefined();
    expectMatchesFullBox(written(late), full);
  });
});

describe('the streamed display of a quality code', () => {
  async function decode(cloud: StreamingPointCloud, id: string): Promise<DecodedChunk> {
    const { record } = [...cloud.octree.nodes()].find((n) => n.record.id === id)!;
    const chunk = await rawChunkDecoder.decode(await cloud.readNodeChunk(record), cloud.decodeMeta(record));
    cloud.noteDecodedValidity(record, chunk);
    return chunk;
  }

  it('once one node shows a 7 the field masks no node decoded later, and no snapshot', async () => {
    const recs = records(THREE);
    const cloud = await open(await buildCopc(recs));
    const ids = [...cloud.octree.nodes()].map((n) => n.record.id);
    const westId = ids.find((id) => id.startsWith('1-0-'))!;
    const sevenId = keyOf(recs.find((r) => sevenAt(r.i))!);
    expect(westId && sevenId).toBeTruthy();
    // Before any 7 is seen, a west node shows a display mask.
    const before = await decode(cloud, westId);
    expect(before.attributeInvalid).toBeDefined();
    expect(before.attributeInvalid!.some((m) => (m & I) !== 0)).toBe(true);
    // A snapshot for export takes nothing from an unsettled field.
    const unsettled = buildResidentSnapshot([before], { source: cloud, origin: cloud.renderOrigin, name: cloud.name, sourceFormat: 'laz', validityEvidence: cloud.validityEvidence });
    expect(unsettled!.attributeInvalid).toBeUndefined();
    expect(Array.from(unsettled!.intensity!)).toEqual(Array.from(before.intensity!));
    const seven = await decode(cloud, sevenId);
    expect(seven.validityNotFlag! & I).toBe(I);
    expect(cloud.validityEvidence.notFlag & (I | C | T)).toBe(I | C | T);
    // The same west node decoded again carries no mask for any of the fields.
    const after = await decode(cloud, westId);
    expect(after.attributeInvalid).toBeUndefined();
    // With the node that held the 7 evicted, the snapshot still masks nothing.
    const all = await Promise.all(ids.filter((id) => id !== sevenId).map((id) => decode(cloud, id)));
    const snap = buildResidentSnapshot([before, ...all], { source: cloud, origin: cloud.renderOrigin, name: cloud.name, sourceFormat: 'laz', validityEvidence: cloud.validityEvidence });
    expect(snap!.attributeInvalid).toBeUndefined();
  });

  it('a genuine flag masks the snapshot once every node has been decoded', async () => {
    const recs = records(BINARY);
    const cloud = await open(await buildCopc(recs));
    const ids = [...cloud.octree.nodes()].map((n) => n.record.id);
    const chunks: DecodedChunk[] = [];
    for (const id of ids.slice(0, -1)) chunks.push(await decode(cloud, id));
    const opts = { source: cloud, origin: cloud.renderOrigin, name: cloud.name, sourceFormat: 'laz' as const, validityEvidence: cloud.validityEvidence };
    expect(buildResidentSnapshot(chunks, opts)!.attributeInvalid).toBeUndefined();
    await decode(cloud, ids[ids.length - 1]);
    // Settled: the snapshot masks by the flags even with the last node evicted.
    const s = buildResidentSnapshot(chunks, opts)!;
    expect(s.attributeInvalid).toBeDefined();
    let k = 0;
    for (const c of chunks) for (let i = 0; i < c.pointCount; i++) expect(s.attributeInvalid![k++]).toBe(c.attributeInvalid?.[i] ?? 0);
  });
});

describe('the evidence ledger', () => {
  it('counts each node once, keeps not-a-flag bits, and settles only when the whole source is seen', () => {
    const ev = new ValidityEvidence(10);
    expect(ev.settled(7)).toBe(0);
    expect(ev.noteNode('a', 6, 0)).toBe(0);
    expect(ev.noteNode('a', 6, 0)).toBe(0);
    expect(ev.complete).toBe(false);
    expect(ev.noteNode('b', 4, 2)).toBe(2);
    expect(ev.noteNode('c', 0, 2)).toBe(0);
    expect(ev.complete).toBe(true);
    expect(ev.settled(7)).toBe(5);
  });
});

describe('writing an existing validity field from the mask', () => {
  it('a field the mask was not read from keeps its stored codes', () => {
    const n = 6;
    const record = new Uint8Array(192 * 2);
    ['intensity_valid', 'rgb_valid'].forEach((nm, k) => {
      record[k * 192 + 2] = 1;
      record.set(new TextEncoder().encode(nm), k * 192 + 4);
    });
    // Intensity codes 0 and 1 the mask does not mark; RGB flags it does.
    const extraBytes = Uint8Array.from([0, 1, 1, 0, 0, 1, 1, 1, 0, 1, 1, 1]);
    const attributeInvalid = Uint8Array.from([0, C, 0, 0, 0, 0]);
    const g = {
      count: n,
      intensity: new Uint16Array(n).fill(300),
      colors: new Uint8Array(n * 3).fill(9),
      extraBytes,
      extraBytesRecord: record,
      attributeInvalid,
    } as unknown as GlobalPoints;
    const out = withIntensityExtraBytes(g);
    expect(Array.from(out.points.extraBytes!)).toEqual(Array.from(extraBytes));
    // A new missing colour is still written into the field it was read from.
    const marked = withIntensityExtraBytes({ ...g, attributeInvalid: Uint8Array.from([0, C, C, 0, 0, 0]) } as GlobalPoints);
    expect(Array.from(marked.points.extraBytes!)).toEqual([0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1]);
  });
});

/** The written file's bytes as text, to find a provenance line. */
const fileText = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes);
const ALL = ['intensity_valid', 'rgb_valid', 'gps_time_valid'];

describe('an export says when validity flags are not yet confirmed', () => {
  it('a partial crop before the whole file is read names each field in its provenance; a settled crop does not', async () => {
    const cloud = await open(await buildCopc(records(BINARY)));
    const early = await crop(cloud, 490);
    expect(early.cloud.metadata?.spectral?.validityUnconfirmed).toEqual(ALL);
    const text = fileText(convertCloud(early.cloud, { format: 'las14', scopeNote: early.scopeNote, pointBasis: early.pointBasis }).file!.bytes);
    for (const f of ALL) expect(text).toContain(validityUnconfirmedLine(f, true));
    expect(validityUnconfirmedLine('rgb_valid', true)).toBe('rgb_valid: flags not yet confirmed across the whole file; values written as stored, missing-sample flags not applied, field kept as stored');
    expect(validityUnconfirmedLine('rgb_valid', true)).not.toMatch(/\u2014/);
    await crop(cloud, 570);
    const late = await crop(cloud, 490);
    expect(late.cloud.metadata?.spectral?.validityUnconfirmed).toBeUndefined();
    expect(fileText(convertCloud(late.cloud, { format: 'las14' }).file!.bytes)).not.toContain('not yet confirmed');
  });

  it('a field shown not to be a flag is not named, even before the whole file is read', async () => {
    const cloud = await open(await buildCopc(records(MIXED)));
    // The 7s' nodes are read but not kept, so intensity is settled as not a flag.
    const c = await crop(cloud, 505);
    expect(c.cloud.metadata?.spectral?.validityUnconfirmed).toBeUndefined();
    const partial = await crop(await open(await buildCopc(records(MIXED))), 490);
    expect(partial.cloud.metadata?.spectral?.validityUnconfirmed).toEqual(ALL);
  });

  it('a display-sample export of a partly streamed file names each field in its provenance', async () => {
    const cloud = await open(await buildCopc(records(BINARY)));
    const ids = [...cloud.octree.nodes()].map((n) => n.record.id);
    const chunks: DecodedChunk[] = [];
    for (const id of ids.slice(0, -1)) {
      const { record } = [...cloud.octree.nodes()].find((n) => n.record.id === id)!;
      const chunk = await rawChunkDecoder.decode(await cloud.readNodeChunk(record), cloud.decodeMeta(record));
      cloud.noteDecodedValidity(record, chunk);
      chunks.push(chunk);
    }
    const snap = () => buildResidentSnapshot(chunks, {
      source: cloud, origin: cloud.renderOrigin, name: cloud.name, sourceFormat: 'laz',
      validityEvidence: cloud.validityEvidence, ...streamedMetadata(cloud, null),
    })!;
    const s = snap();
    expect(s.attributeInvalid).toBeUndefined();
    expect(s.metadata?.spectral?.validityUnconfirmed).toEqual(ALL);
    const out = convertCloud(s, { format: 'las14', allowSpectralLoss: true });
    expect(out.file, JSON.stringify(out.report.log)).not.toBeNull();
    const text = fileText(out.file!.bytes);
    for (const f of ALL) expect(text).toContain(validityUnconfirmedLine(f, false));
    expect(text).not.toContain('field kept as stored');
    // Once every node is read the flags apply and nothing is named.
    const last = [...cloud.octree.nodes()].find((n) => n.record.id === ids[ids.length - 1])!.record;
    cloud.noteDecodedValidity(last, await rawChunkDecoder.decode(await cloud.readNodeChunk(last), cloud.decodeMeta(last)));
    const settled = snap();
    expect(settled.attributeInvalid).toBeDefined();
    expect(settled.metadata?.spectral?.validityUnconfirmed).toBeUndefined();
  });
});

describe('a display-sample export of a streamed scan names the Extra Bytes it does not write', () => {
  /** Every node decoded, so the evidence is settled, and the snapshot an export of the display writes. */
  async function displaySnapshot(kinds: Kinds) {
    const cloud = await open(await buildCopc(records(kinds)));
    const chunks: DecodedChunk[] = [];
    for (const { record } of cloud.octree.nodes()) {
      const chunk = await rawChunkDecoder.decode(await cloud.readNodeChunk(record), cloud.decodeMeta(record));
      cloud.noteDecodedValidity(record, chunk);
      chunks.push(chunk);
    }
    const s = buildResidentSnapshot(chunks, {
      source: cloud, origin: cloud.renderOrigin, name: cloud.name, sourceFormat: 'laz',
      validityEvidence: cloud.validityEvidence, ...streamedMetadata(cloud, null),
    })!;
    return { cloud, s };
  }
  const refusal = (out: ReturnType<typeof convertCloud>): string => JSON.stringify(out.report.log);
  const NAMED = '4 extra bytes per point (LASF_Spec record 4: intensity_valid, rgb_valid, gps_time_valid, label)';

  it('the source facts carry the Extra Bytes width, names and the fields settled as flags', async () => {
    const { s } = await displaySnapshot(BINARY);
    expect(s.extraBytes).toBeUndefined();
    expect(s.metadata?.spectral).toMatchObject({ extraBytes: 4, extraBytesFields: [...FIELDS], extraBytesFromFlags: ALL });
  });

  it('LAS 1.4 is refused naming the field it loses; the reduced copy records it', async () => {
    const { s } = await displaySnapshot(BINARY);
    const refused = convertCloud(s, { format: 'las14' });
    expect(refused.file).toBeNull();
    const why = `${NAMED} are not written as stored: label is not written, and intensity_valid, rgb_valid and gps_time_valid are written from the missing-sample flags when a written point is marked missing`;
    expect(refusal(refused)).toContain(why);
    const out = convertCloud(s, { format: 'las14', allowSpectralLoss: true });
    expect(out.file).not.toBeNull();
    expect(fileText(out.file!.bytes)).toContain(why);
  });

  it('a quality code is not written again from flags, so every field is named as not written', async () => {
    const { s } = await displaySnapshot(THREE);
    expect(s.metadata?.spectral?.extraBytesFromFlags).toBeUndefined();
    expect(refusal(convertCloud(s, { format: 'las14' }))).toContain(`${NAMED} are not written.`);
  });

  it.each(['las', 'xyz'] as const)('%s names every field as not written', async (format) => {
    const { s } = await displaySnapshot(BINARY);
    const out = convertCloud(s, { format });
    expect(out.file).toBeNull();
    expect(refusal(out)).toContain(`${NAMED} are not written`);
    expect(refusal(out)).not.toContain('not written as stored');
  });

  it('LAS 1.2 keeps the stored time of a point whose time is flagged invalid, and says so', async () => {
    const recs = records(BINARY);
    const c = await crop(await open(await buildCopc(recs)), 570);
    const out = convertCloud(c.cloud, { format: 'las', allowSpectralLoss: true, scopeNote: c.scopeNote, pointBasis: c.pointBasis });
    expect(out.file, refusal(out)).not.toBeNull();
    const bad = recs.filter((r) => r.codes[2] === 0).length;
    expect(bad).toBeGreaterThan(5);
    const text = fileText(out.file!.bytes);
    expect(text).toContain(`${bad} points with no valid GPS time are written with the time value they hold, which LAS 1.2 cannot mark as invalid`);
    expect(text).not.toContain('written with GPS time 0');
    const bytes = out.file!.bytes;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const start = dv.getUint32(96, true);
    const len = dv.getUint16(105, true);
    const byX = new Map(recs.map((r) => [r.x, r]));
    for (let k = 0; k < dv.getUint32(107, true); k++) {
      const p = start + k * len;
      expect(dv.getFloat64(p + 20, true)).toBe(gpsOf(byX.get(dv.getInt32(p, true))!));
    }
  });

  it('a full-resolution crop names the same fields as the display facts', async () => {
    const c = await crop(await open(await buildCopc(records(BINARY))), 505);
    expect(c.cloud.metadata?.spectral?.extraBytesFields).toEqual([...FIELDS]);
    expect(refusal(convertCloud(c.cloud, { format: 'xyz' }))).toContain(`${NAMED} are not written`);
  });
});

describe('a display-sample export before the whole file is read', () => {
  /** Every node but the last decoded, so no validity field is settled. */
  async function partialSnapshot() {
    const cloud = await open(await buildCopc(records(BINARY)));
    const nodes = [...cloud.octree.nodes()];
    const chunks: DecodedChunk[] = [];
    for (const { record } of nodes.slice(0, -1)) {
      const chunk = await rawChunkDecoder.decode(await cloud.readNodeChunk(record), cloud.decodeMeta(record));
      cloud.noteDecodedValidity(record, chunk);
      chunks.push(chunk);
    }
    return buildResidentSnapshot(chunks, {
      source: cloud, origin: cloud.renderOrigin, name: cloud.name, sourceFormat: 'laz',
      validityEvidence: cloud.validityEvidence, ...streamedMetadata(cloud, null),
    })!;
  }
  const NAMED = '4 extra bytes per point (LASF_Spec record 4: intensity_valid, rgb_valid, gps_time_valid, label) are not written';

  it('the source facts name the Extra Bytes and the unconfirmed fields, none written from flags', async () => {
    const s = await partialSnapshot();
    expect(s.extraBytes).toBeUndefined();
    expect(s.metadata?.spectral).toMatchObject({ extraBytes: 4, extraBytesFields: [...FIELDS], validityUnconfirmed: ALL });
    expect(s.metadata?.spectral?.extraBytesFromFlags).toBeUndefined();
  });

  it.each(['las14', 'xyz'] as const)('the %s record says each unconfirmed field is not written, never written as stored', async (format) => {
    const s = await partialSnapshot();
    const out = convertCloud(s, { format, allowSpectralLoss: true });
    expect(out.file, JSON.stringify(out.report.log)).not.toBeNull();
    const text = fileText(out.file!.bytes);
    expect(text).toContain(NAMED);
    for (const f of ALL) {
      expect(text).toContain(validityUnconfirmedLine(f, false));
      expect(text).toContain(`${f}: flags not yet confirmed across the whole file; field not written, missing-sample flags not applied`);
    }
    expect(text).not.toContain('written as stored');
    expect(text).not.toContain('field kept as stored');
  });
});

describe('the full-resolution caption names an RGB loss no surer than the stream knows it', () => {
  /** What the reduced-copy caption lists for a stream crop to XYZ (the panel reads again from the file). */
  const caption = (cloud: StreamingPointCloud): string[] =>
    spectralLosses(streamedSpectral(cloud), { rgb16: true, nir: true, extraBytes: true, sourceIntensity: true }, 'xyz');
  const refusalOf = (c: StreamCrop): string => JSON.stringify(convertCloud(c.cloud, { format: 'xyz' }).report.log);
  const SAYS_LESS = 'RGB stored with more than 8 bits of detail is reduced to 8 bits';
  const EB = '4 extra bytes per point (LASF_Spec record 4: intensity_valid, rgb_valid, gps_time_valid, label) are not written';

  it.each([
    ['8-bit values', (r: Rec, c: number) => ((r.i + c) % 200) + 1],
    // Values above 255, which a decoded node shows, yet 8-bit colours restore them.
    ['8-bit values scaled by 257', rgbOf],
  ] as const)('with %s, the caption does not claim 16-bit RGB and the refusal names no RGB loss', async (_, rgb) => {
    const cloud = await open(await buildCopc(records(BINARY), rgb));
    const { record } = [...cloud.octree.nodes()][0];
    cloud.noteDecodedRgbDepth((await rawChunkDecoder.decode(await cloud.readNodeChunk(record), cloud.decodeMeta(record))).rgbEightBit);
    const losses = caption(cloud);
    expect(losses).toContain(SAYS_LESS);
    expect(losses.join('; ')).not.toContain('16-bit RGB');
    const refusal = refusalOf(await crop(cloud, 570));
    expect(refusal).toContain(EB);
    expect(refusal).not.toMatch(/RGB/);
  });

  it('with 16-bit detail, the refusal names the loss the caption allowed for', async () => {
    const cloud = await open(await buildCopc(records(BINARY), (r, c) => 1000 + r.i * 7 + c));
    expect(caption(cloud)).toContain(SAYS_LESS);
    expect(refusalOf(await crop(cloud, 570))).toContain('16-bit RGB is reduced to 8 bits');
  });
});
