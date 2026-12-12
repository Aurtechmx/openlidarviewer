/**
 * streamCropExport.test.ts
 *
 * The full-resolution export of a streamed COPC scan cropped to the clip box:
 * every record inside the box (plan rectangle and height range, faces
 * included) is read from the file with every attribute, written through the
 * LAS 1.4 writer and read back unchanged, with the scope line, the credit and
 * the Extra Bytes ranges of the kept records. Every refusal says why.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../src/io/copc/CopcSource';
import { AreaRefusedError, inLocalBox, readCopcBox } from '../src/io/copc/copcAreaReader';
import {
  STREAM_CROP_COPC_ONLY, STREAM_CROP_NEEDS_CLIP, STREAM_CROP_NEEDS_INSIDE, STREAM_CROP_SCAN_CHANGED,
  readStreamCrop, streamCropCeiling, type StreamCrop,
} from '../src/app/streamCropExport';
import { EMPTY_CLIP_EXPORT_REFUSAL } from '../src/app/pointExportRequest';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas } from '../src/io/loadLas';
import { loadXyz } from '../src/io/loadXyz';
import { toCsv } from '../src/io/exporters';
import { parseLasHeaderFields } from '../src/io/lasHeader';
import { bindSource, sourceCreditsOf, type SourceCredit } from '../src/model/sourceCredit';
import type { ClipBox } from '../src/render/clip/clipBox';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';

const SCALE = 0.01;
const OFFSET: [number, number, number] = [500_000, 4_649_000, 0];
const CENTER: [number, number, number] = [500_050, 4_649_050, 50];
const HALF = 64;
const REC = 40; // PDRF 8 (38 bytes) and one uint16 Extra Bytes field

interface Rec {
  readonly x: number; readonly y: number; readonly z: number; // stored integers
  readonly i: number;
}

/** A 26 x 26 grid every 4 m, heights 10 to 70 m, split over the root and eight depth-1 nodes. */
function records(): Rec[] {
  const out: Rec[] = [];
  for (let gx = 0; gx <= 25; gx++) {
    for (let gy = 0; gy <= 25; gy++) {
      const i = out.length;
      out.push({ x: gx * 400, y: gy * 400, z: 1000 + ((gx * 37 + gy * 11) % 61) * 100, i });
    }
  }
  return out;
}

const nodeKey = (r: Rec): string => {
  if (r.i % 3 === 0) return '0-0-0-0';
  const side = HALF;
  const k = (v: number, axis: number): number => Math.floor((v * SCALE + OFFSET[axis] - (CENTER[axis] - HALF)) / side);
  return `1-${k(r.x, 0)}-${k(r.y, 1)}-${k(r.z, 2)}`;
};

/** One Extra Bytes descriptor: uint16 "height_above", min 0 and max 999 declared. */
function extraBytesVlr(): Uint8Array {
  const d = new Uint8Array(192);
  const v = new DataView(d.buffer);
  v.setUint8(2, 3);
  v.setUint8(3, 2 | 4);
  'height_above'.split('').forEach((c, k) => { d[4 + k] = c.charCodeAt(0); });
  v.setBigUint64(64, 0n, true);
  v.setBigUint64(88, 999n, true);
  return d;
}

const attrs = (i: number) => ({
  intensity: (i * 97) % 65536,
  returnNumber: 1 + (i % 2),
  returnCount: 2,
  flags: i % 11 === 0 ? 0x04 : 0, // Withheld on some
  channel: i % 4,
  direction: i % 2,
  edge: (i >> 1) % 2,
  cls: [1, 2, 6][i % 3],
  user: i % 251,
  angle: ((i % 200) - 100) * 10, // 0.006 degree units
  psid: 1000 + (i % 7),
  gps: 1e5 + i * 0.25,
  rgb: [(i * 101) % 65536, (i * 211) % 65536, (i * 307) % 65536],
  nir: (i * 59) % 65536,
  extra: (i * 3) % 1000,
});

interface Fixture { readonly buffer: ArrayBuffer; readonly nodes: Map<string, Rec[]> }

async function buildFixture(): Promise<Fixture> {
  const nodes = new Map<string, Rec[]>();
  for (const r of records()) {
    const id = nodeKey(r);
    (nodes.get(id) ?? nodes.set(id, []).get(id)!).push(r);
  }
  const { buffer } = buildSyntheticCopc({
    pointFormat: 8, pointRecordLength: REC, scale: [SCALE, SCALE, SCALE], offset: OFFSET, center: CENTER, halfsize: HALF,
    extraBytesVlr: extraBytesVlr(),
    nodes: [...nodes.entries()].map(([id, rs]) => ({ key: id.split('-').map(Number) as [number, number, number, number], pointCount: rs.length, byteSize: rs.length * REC })),
  });
  const source = await CopcSource.open(new ArrayBufferRangeSource(buffer));
  const view = new DataView(buffer);
  for (const node of source.rootPage.nodes) {
    nodes.get(node.id)!.forEach((r, k) => {
      const p = node.byteOffset + k * REC;
      const a = attrs(r.i);
      view.setInt32(p, r.x, true);
      view.setInt32(p + 4, r.y, true);
      view.setInt32(p + 8, r.z, true);
      view.setUint16(p + 12, a.intensity, true);
      view.setUint8(p + 14, a.returnNumber | (a.returnCount << 4));
      view.setUint8(p + 15, a.flags | (a.channel << 4) | (a.direction << 6) | (a.edge << 7));
      view.setUint8(p + 16, a.cls);
      view.setUint8(p + 17, a.user);
      view.setInt16(p + 18, a.angle, true);
      view.setUint16(p + 20, a.psid, true);
      view.setFloat64(p + 22, a.gps, true);
      view.setUint16(p + 30, a.rgb[0], true);
      view.setUint16(p + 32, a.rgb[1], true);
      view.setUint16(p + 34, a.rgb[2], true);
      view.setUint16(p + 36, a.nir, true);
      view.setUint16(p + 38, a.extra, true);
    });
  }
  return { buffer, nodes };
}

const keyOrder = (a: string, b: string): number => {
  const p = a.split('-').map(Number), q = b.split('-').map(Number);
  return p[0] - q[0] || p[1] - q[1] || p[2] - q[2] || p[3] - q[3];
};

const local = (v: number, axis: number, origin: readonly number[]): number => Math.fround(v * SCALE + OFFSET[axis] - origin[axis]);

/** The records the box keeps, by the box rule stated here, in the reader's node order. */
function expectedInside(f: Fixture, box: ClipBox['box'], origin: readonly number[]): Rec[] {
  return [...f.nodes.keys()].sort(keyOrder).flatMap((id) => f.nodes.get(id)!.filter((r) => {
    const p = [local(r.x, 0, origin), local(r.y, 1, origin), local(r.z, 2, origin)];
    return p.every((v, k) => v >= box.min[k] && v <= box.max[k]);
  }));
}

const clip = (min: [number, number, number], max: [number, number, number], mode: ClipBox['mode'] = 'keep-inside', enabled = true): ClipBox =>
  ({ box: { min, max }, mode, enabled });

const CREDIT: SourceCredit = {
  requiredCredit: 'Test survey data.', provider: 'Test provider', survey: 'Test survey', tile: null, period: '2024',
  source: 'https://data.olv.example/tile.copc.laz', terms: 'CC BY 4.0', termsUrl: null,
};

describe('a streamed COPC cropped to the clip box', () => {
  let fixture: Fixture;
  let cloud: StreamingPointCloud;
  const viewer = () => ({ streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] });
  const progress: string[] = [];
  const read = (c: ClipBox | null, v: ReturnType<typeof viewer> = viewer(), signal = new AbortController().signal) =>
    readStreamCrop(v, c, signal, (t) => progress.push(t));

  beforeAll(async () => {
    fixture = await buildFixture();
    cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(fixture.buffer.slice(0)), 'crop.copc.laz');
    bindSource(cloud, CREDIT.source, [CREDIT]);
  });

  // In render-local metres: x from 8 to 40 m into the grid (faces on grid lines), y 0 to 60 m, heights 20 to 50 m.
  const BOX = (): ClipBox => {
    const o = cloud.renderOrigin;
    const at = (m: number, axis: number): number => Math.fround(m + OFFSET[axis] - o[axis]);
    return clip([at(8, 0), at(0, 1), at(20, 2)], [at(40, 0), at(60, 1), at(50, 2)]);
  };

  it('keeps exactly the records inside the plan rectangle and height range, faces included', async () => {
    const box = BOX();
    const out = await read(box) as StreamCrop;
    expect('refusal' in out).toBe(false);
    const want = expectedInside(fixture, box.box, cloud.renderOrigin);
    expect(want.length).toBeGreaterThan(20);
    expect(want.length).toBeLessThan(676);
    // Points on the x faces are in: the grid has columns at exactly 8 m and 40 m.
    expect(want.some((r) => r.x === 800) && want.some((r) => r.x === 4000)).toBe(true);
    expect(out.cloud.pointCount).toBe(want.length);
    const pos = out.cloud.positions;
    want.forEach((r, k) => {
      expect([pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]]).toEqual([0, 1, 2].map((a) => local([r.x, r.y, r.z][a], a, cloud.renderOrigin)));
      expect(inLocalBox(box.box, pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2])).toBe(true);
    });
    expect(out.scopeNote).toBe(`Clipped: ${want.length.toLocaleString('en-US')} of 676 points`);
    expect(out.pointBasis).toBe('Point basis: full file (676 points)');
    expect(progress.some((t) => t.startsWith('Reading crop.copc.laz inside the clip box'))).toBe(true);
    // The withheld records are kept, flagged: the file carries them as the source does.
    expect(want.some((r) => attrs(r.i).flags === 0x04)).toBe(true);
  });

  it('states the file\'s declared count as the source in LAS and XYZ, and the next CSV keeps it', async () => {
    const box = BOX();
    const out = await read(box) as StreamCrop;
    const kept = out.cloud.pointCount;
    expect(kept).toBeLessThan(676);
    const opts = { scopeNote: out.scopeNote, pointBasis: out.pointBasis, scopeBasis: out.scopeBasis };
    const bytesOf = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
    const csvCounts = (csv: string): Record<string, string> => {
      const [head, first] = csv.split('\n');
      const names = head!.split(',');
      const fields = first!.split(',');
      return Object.fromEntries(['source_points', 'read_points', 'sample_points', 'kept_points', 'point_kind'].map((k) => [k, fields[names.indexOf(k)]!]));
    };
    const want = { source_points: '676', read_points: '', sample_points: String(kept), kept_points: String(kept), point_kind: 'source-records' };

    const las = convertCloud(out.cloud, { format: 'las14', ...opts }).file!.bytes;
    const text = new TextDecoder('latin1').decode(las);
    expect(text).toContain(`sel-source=676; sel-sample=${kept}; sel-kept=${kept}; sel-kind=source-records; sel-text=`);
    expect(text).not.toContain('sel-read=');
    const fromLas = await loadLas(bytesOf(las), 'las', 'crop.las');
    expect(fromLas.metadata?.inheritedSelection).toMatchObject({ sourcePoints: 676, readPoints: null, samplePoints: kept, keptPoints: kept });
    expect(csvCounts(toCsv(fromLas))).toEqual(want);

    const xyz = convertCloud(out.cloud, { format: 'xyz', allowSpectralLoss: true, ...opts }).file!.bytes;
    expect(new TextDecoder().decode(xyz)).toContain(`# OpenLiDARViewer selection v1: source=676; sample=${kept}; kept=${kept}; kind=source-records; text=`);
    const fromXyz = await loadXyz(bytesOf(xyz), 'crop.xyz');
    expect(csvCounts(toCsv(fromXyz))).toEqual(want);
  });

  it('writes LAS 1.4 that reads back with the source records, counts, bounds, ranges and credit', async () => {
    const box = BOX();
    const out = await read(box) as StreamCrop;
    const want = expectedInside(fixture, box.box, cloud.renderOrigin);
    expect(sourceCreditsOf(out.cloud)).toEqual([CREDIT]);
    const { file, report } = convertCloud(out.cloud, { format: 'las14', scopeNote: out.scopeNote, pointBasis: out.pointBasis });
    expect(file, report.log.map((l) => l.message).join('\n')).not.toBeNull();
    const bytes = file!.bytes;
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const header = parseLasHeaderFields(buf);
    expect(header.pointFormat).toBe(8);
    expect(Number(header.pointCount)).toBe(want.length);
    const span = (axis: number, f: (a: number, b: number) => number): number =>
      want.map((r) => [r.x, r.y, r.z][axis] * SCALE + OFFSET[axis]).reduce((p, q) => f(p, q));
    for (let a = 0; a < 3; a++) {
      expect(header.min[a]).toBeCloseTo(span(a, Math.min), 6);
      expect(header.max[a]).toBeCloseTo(span(a, Math.max), 6);
    }
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain(out.scopeNote);
    expect(text).toContain('Source credit: Test survey data');

    const back = await loadLas(buf, 'las', 'crop.las', 1, undefined, true);
    expect(back.pointCount).toBe(want.length);
    const a = want.map((r) => attrs(r.i));
    expect([...back.intensity!]).toEqual(a.map((v) => v.intensity));
    expect([...back.classification!]).toEqual(a.map((v) => v.cls));
    expect([...back.classificationFlags!]).toEqual(a.map((v) => v.flags));
    expect([...back.returnNumber!]).toEqual(a.map((v) => v.returnNumber));
    expect([...back.returnCount!]).toEqual(a.map((v) => v.returnCount));
    expect([...back.scannerChannel!]).toEqual(a.map((v) => v.channel));
    expect([...back.scanDirection!]).toEqual(a.map((v) => v.direction));
    expect([...back.edgeOfFlightLine!]).toEqual(a.map((v) => v.edge));
    expect([...back.userData!]).toEqual(a.map((v) => v.user));
    expect([...back.scanAngle!]).toEqual(a.map((v) => Math.fround(v.angle * 0.006)));
    expect([...back.pointSourceId!]).toEqual(a.map((v) => v.psid));
    expect([...back.gpsTime!]).toEqual(a.map((v) => v.gps));
    expect([...back.rgb16!]).toEqual(a.flatMap((v) => v.rgb));
    expect([...back.nir!]).toEqual(a.map((v) => v.nir));
    const extra = new DataView(back.extraBytes!.buffer, back.extraBytes!.byteOffset);
    expect(want.map((_, k) => extra.getUint16(k * 2, true))).toEqual(a.map((v) => v.extra));
    // The declared range covers the written records, not the whole file.
    const rec = new DataView(back.extraBytesRecord!.buffer, back.extraBytesRecord!.byteOffset);
    expect(Number(rec.getBigUint64(64, true))).toBe(Math.min(...a.map((v) => v.extra)));
    expect(Number(rec.getBigUint64(88, true))).toBe(Math.max(...a.map((v) => v.extra)));
    // Positions to the stored step.
    want.forEach((r, k) => {
      expect(Math.round((back.positions[k * 3] + back.origin[0] - OFFSET[0]) / SCALE)).toBe(r.x);
      expect(Math.round((back.positions[k * 3 + 1] + back.origin[1] - OFFSET[1]) / SCALE)).toBe(r.y);
      expect(Math.round((back.positions[k * 3 + 2] + back.origin[2] - OFFSET[2]) / SCALE)).toBe(r.z);
    });
  });

  it('refuses with no clip box, a dormant one, or one that keeps the outside', async () => {
    expect(await read(null)).toEqual({ refusal: STREAM_CROP_NEEDS_CLIP });
    expect(await read({ ...BOX(), enabled: false })).toEqual({ refusal: STREAM_CROP_NEEDS_CLIP });
    expect(await read({ ...BOX(), mode: 'keep-outside' })).toEqual({ refusal: STREAM_CROP_NEEDS_INSIDE });
    expect(STREAM_CROP_NEEDS_INSIDE).toContain('Keep inside');
  });

  it('refuses a box that keeps no points of the file', async () => {
    const o = cloud.renderOrigin;
    // Between grid columns (9 to 11 m), so no record is inside.
    const at = (m: number, axis: number): number => m + OFFSET[axis] - o[axis];
    expect(await read(clip([at(9, 0), at(0, 1), at(0, 2)], [at(11, 0), at(99, 1), at(99, 2)]))).toEqual({ refusal: EMPTY_CLIP_EXPORT_REFUSAL });
  });

  it('refuses over the memory ceiling, stating the number, before writing anything', async () => {
    expect(streamCropCeiling(REC)).toBe(Math.floor(1024 ** 3 / REC));
    expect(streamCropCeiling(30)).toBe(35_791_394);
    const box = BOX();
    const err = await readCopcBox({
      source: cloud.source, decoder: rawChunkDecoder, box: box.box, renderOrigin: cloud.renderOrigin, maxKept: 10,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AreaRefusedError);
    expect((err as Error).message).toBe(
      'The clip box keeps more than 10 points of this scan, the most one export reads from a streamed file. Nothing was written. Make the box smaller and export again.',
    );
  });

  it('refuses a stream that is not COPC, or with another scan open, and a stream replaced during the read', async () => {
    expect(await read(BOX(), { ...viewer(), streamingCloud: { kind: 'ept' } })).toEqual({ refusal: STREAM_CROP_COPC_ONLY });
    expect(await read(BOX(), { ...viewer(), clouds: () => ['a'] })).toEqual({ refusal: STREAM_CROP_COPC_ONLY });
    const v = viewer();
    const changing = { get streamingCloud() { return changing.calls++ === 0 ? cloud : null; }, calls: 0, streamingDecoder: v.streamingDecoder, clouds: v.clouds };
    expect(await readStreamCrop(changing, BOX(), new AbortController().signal, () => {})).toEqual({ refusal: STREAM_CROP_SCAN_CHANGED });
  });

  it('stops when cancelled', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(read(BOX(), viewer(), ac.signal)).rejects.toBeDefined();
  });

  it('reports an unreadable part of the file instead of writing a short crop', async () => {
    const failing = { decode: () => Promise.reject(new Error('malformed COPC node chunk')) };
    const out = await readStreamCrop({ ...viewer(), streamingDecoder: failing }, BOX(), new AbortController().signal, () => {});
    expect(out).toEqual({ refusal: expect.stringMatching(/^Part of the file inside the clip box could not be read, so nothing was written: node .* could not be read: malformed COPC node chunk\.$/) });
  });
});
