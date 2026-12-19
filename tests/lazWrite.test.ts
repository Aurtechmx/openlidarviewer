/**
 * LAZ export against laz-perf. Each case writes points with the LAS writers
 * the export uses (`writeLas`: point formats 0 to 3; `writeLas14`: 6 to 8,
 * with and without Extra Bytes), compresses that LAS file through the export's
 * LAZ step (`lazConvertedFile`, which runs on this thread where no Worker
 * exists), and decodes the LAZ with laz-perf from node_modules, the LASzip
 * decoder the viewer ships. Every decoded record must equal the LAS record
 * byte for byte, and the header and VLRs must be the LAS file's own apart
 * from the fields compression changes, with the LASzip VLR after them.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { createLazPerf } from 'laz-perf';
import { writeLas, writeLas14 } from '../src/convert/writeLas';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { lazConvertedFile } from '../src/convert/lazWriteWorkerClient';
import { LAZ_CHUNK_SIZE, LazWriteError, lasToLaz, lazFileName } from '../src/convert/lazWrite';
import { wktForEpsg } from '../src/io/epsgWkt';
import { convertCloud } from '../src/convert/convertCloud';
import { PointCloud } from '../src/model/PointCloud';

type LazPerf = Awaited<ReturnType<typeof createLazPerf>>;
let lazPerf: LazPerf;
beforeAll(async () => { lazPerf = await createLazPerf(); });

/** A small deterministic generator, so a failure names the same point every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Two Extra Bytes fields: `echo_width` u16 with min and max, `flag` u8. Width 3. */
function extraDescriptor(): Uint8Array {
  const rec = new Uint8Array(2 * 192);
  const put = (at: number, type: number, options: number, name: string): void => {
    rec[at + 2] = type;
    rec[at + 3] = options;
    for (let i = 0; i < name.length; i++) rec[at + 4 + i] = name.charCodeAt(i);
  };
  put(0, 3, 0b110, 'echo_width');
  put(192, 1, 0, 'flag');
  return rec;
}

interface Shape {
  readonly gps?: boolean;
  readonly rgb?: boolean;
  readonly nir?: boolean;
  readonly extra?: boolean;
  readonly extended?: boolean;
}

/** `n` points near UTM 11N with every attribute the writers store. */
function points(n: number, shape: Shape, seed: number): GlobalPoints {
  const r = rng(seed);
  const x = new Float64Array(n), y = new Float64Array(n), z = new Float64Array(n);
  const intensity = new Uint16Array(n), classification = new Uint8Array(n), classificationFlags = new Uint8Array(n);
  const returnNumber = new Uint8Array(n), returnCount = new Uint8Array(n), pointSourceId = new Uint16Array(n);
  const scanAngle = new Float32Array(n), userData = new Uint8Array(n), scannerChannel = new Uint8Array(n);
  const scanDirection = new Uint8Array(n), edgeOfFlightLine = new Uint8Array(n);
  const gpsTime = new Float64Array(n), rgb16 = new Uint16Array(n * 3), nir = new Uint16Array(n);
  const extraBytes = new Uint8Array(n * 3);
  let t = 3.1e8;
  for (let i = 0; i < n; i++) {
    const line = Math.floor(i / 500);
    x[i] = 500_000 + (i % 500) * 0.25 + r() * 0.1;
    y[i] = 4_000_000 + line * 0.3 + r() * 0.1;
    z[i] = 100 + Math.sin(i / 300) * 5 + r() * 0.2;
    intensity[i] = Math.floor(r() * 4096);
    classification[i] = shape.extended ? Math.floor(r() * 256) : Math.floor(r() * 32);
    classificationFlags[i] = Math.floor(r() * (shape.extended ? 16 : 8));
    returnCount[i] = 1 + Math.floor(r() * 5);
    returnNumber[i] = 1 + Math.floor(r() * returnCount[i]);
    pointSourceId[i] = 7 + (line % 3);
    scanAngle[i] = -30 + r() * 60;
    userData[i] = Math.floor(r() * 256);
    scannerChannel[i] = Math.floor(r() * 4);
    scanDirection[i] = r() < 0.5 ? 1 : 0;
    edgeOfFlightLine[i] = i % 500 === 499 ? 1 : 0;
    t += 1e-5 + r() * 1e-6;
    gpsTime[i] = t;
    rgb16[i * 3] = Math.floor(r() * 65536);
    rgb16[i * 3 + 1] = Math.floor(r() * 65536);
    rgb16[i * 3 + 2] = Math.floor(r() * 65536);
    nir[i] = Math.floor(r() * 65536);
    const w = 100 + Math.floor(r() * 3000);
    extraBytes[i * 3] = w & 0xff;
    extraBytes[i * 3 + 1] = w >> 8;
    extraBytes[i * 3 + 2] = Math.floor(r() * 4);
  }
  const colors = new Uint8Array(n * 3);
  for (let i = 0; i < n * 3; i++) colors[i] = rgb16[i] >> 8;
  return {
    count: n, x, y, z, intensity, classification, classificationFlags, returnNumber, returnCount, pointSourceId,
    scanAngle, userData, scanDirection, edgeOfFlightLine,
    ...(shape.extended ? { scannerChannel } : {}),
    ...(shape.gps ? { gpsTime } : {}),
    ...(shape.rgb ? { colors, rgb16 } : {}),
    ...(shape.nir ? { nir } : {}),
    ...(shape.extra ? { extraBytes, extraBytesRecord: extraDescriptor() } : {}),
  };
}

const u16 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset).getUint32(at, true);
const u64 = (b: Uint8Array, at: number): number => Number(new DataView(b.buffer, b.byteOffset).getBigUint64(at, true));
const text = (b: Uint8Array, at: number, len: number): string =>
  String.fromCharCode(...b.subarray(at, at + len)).replace(/\0+$/, '');

interface LasFacts { headerSize: number; offset: number; vlrs: number; format: number; recLen: number; count: number }
function facts(b: Uint8Array): LasFacts {
  const headerSize = u16(b, 94);
  return {
    headerSize, offset: u32(b, 96), vlrs: u32(b, 100), format: b[104], recLen: u16(b, 105),
    count: b[25] >= 4 ? u64(b, 247) : u32(b, 107),
  };
}

/** Decode `laz` with laz-perf: the point format it reports and every record. */
function decode(laz: Uint8Array): { count: number; format: number; recLen: number; records: Uint8Array } {
  const L = lazPerf;
  const filePtr = L._malloc(laz.length);
  L.HEAPU8.set(laz, filePtr);
  const z = new L.LASZip();
  try {
    z.open(filePtr, laz.length);
    const count = z.getCount();
    const recLen = z.getPointLength();
    const format = z.getPointFormat();
    const pt = L._malloc(recLen);
    const records = new Uint8Array(count * recLen);
    for (let i = 0; i < count; i++) {
      z.getPoint(pt);
      records.set(L.HEAPU8.subarray(pt, pt + recLen), i * recLen);
    }
    L._free(pt);
    return { count, format, recLen, records };
  } finally {
    z.delete();
    L._free(filePtr);
  }
}

/** The index of the first record that differs, or -1. */
function firstMismatch(a: Uint8Array, b: Uint8Array, recLen: number): number {
  const n = Math.min(a.length, b.length) / recLen;
  for (let i = 0; i < n; i++) {
    for (let k = i * recLen; k < (i + 1) * recLen; k++) if (a[k] !== b[k]) return i;
  }
  return a.length === b.length ? -1 : n;
}

async function toLaz(las: Uint8Array): Promise<Uint8Array> {
  // The export transfers the LAS bytes; compress a copy so the test keeps the original.
  const out = await lazConvertedFile({ filename: 'survey.las', mime: 'application/octet-stream', bytes: las.slice() });
  expect(out.filename).toBe('survey.laz');
  return out.bytes;
}

/** Every check that holds for any LAS file and its LAZ. */
function expectLazOf(las: Uint8Array, laz: Uint8Array): void {
  const a = facts(las);
  const b = facts(laz);
  // Header: only the format, the point-data offset, the VLR count (and a LAS 1.4 EVLR offset) differ.
  expect(b.format).toBe(a.format | 0x80);
  expect(b.vlrs).toBe(a.vlrs + 1);
  expect(b.recLen).toBe(a.recLen);
  expect(b.count).toBe(a.count);
  const changed = new Set([96, 97, 98, 99, 100, 101, 102, 103, 104]);
  if (las[25] >= 4) for (let i = 235; i < 243; i++) changed.add(i);
  for (let i = 0; i < a.headerSize; i++) {
    if (!changed.has(i) && las[i] !== laz[i]) throw new Error(`header byte ${i} differs: LAS ${las[i]}, LAZ ${laz[i]}`);
  }
  // The LAS file's VLRs, copied as written (CRS, Extra Bytes, class lookup, text area).
  expect(Buffer.compare(laz.subarray(a.headerSize, a.offset), las.subarray(a.headerSize, a.offset))).toBe(0);
  // Then the LASzip VLR, and the point data right after it.
  const v = a.offset;
  expect(text(laz, v + 2, 16)).toBe('laszip encoded');
  expect(u16(laz, v + 18)).toBe(22204);
  const payload = u16(laz, v + 20);
  expect(b.offset).toBe(v + 54 + payload);
  const p = v + 54;
  const base = a.format & 0x3f;
  expect(u16(laz, p)).toBe(base >= 6 ? 3 : 2); // layered chunked / point-wise chunked
  expect(u32(laz, p + 12)).toBe(LAZ_CHUNK_SIZE);
  const items = u16(laz, p + 32);
  expect(payload).toBe(34 + 6 * items);
  const sizes = Array.from({ length: items }, (_, i) => u16(laz, p + 36 + i * 6));
  expect(sizes.reduce((s, n) => s + n, 0)).toBe(a.recLen);
  // The chunk table offset points inside the file, after the point data starts.
  const table = u64(laz, b.offset);
  expect(table).toBeGreaterThan(b.offset);
  expect(table).toBeLessThan(laz.length);
  expect(u32(laz, table + 4)).toBe(Math.ceil(a.count / LAZ_CHUNK_SIZE));

  // Every record, as laz-perf decodes it, equals the LAS record.
  const d = decode(laz);
  expect(d.count).toBe(a.count);
  expect(d.recLen).toBe(a.recLen);
  expect(d.format).toBe(base);
  const lasRecords = las.subarray(a.offset, a.offset + a.count * a.recLen);
  expect(firstMismatch(d.records, lasRecords, a.recLen)).toBe(-1);
}

const UTM = { epsg: 32611, linearUnitCode: 9001 };
const N = LAZ_CHUNK_SIZE + 10_001; // two chunks, the second partial

describe('LAZ export: every record equals the LAS record (laz-perf)', () => {
  const legacy: [number, Shape][] = [[0, {}], [1, { gps: true }], [2, { rgb: true }], [3, { gps: true, rgb: true }]];
  it.each(legacy)('LAS 1.2 point format %i', async (fmt, shape) => {
    const las = writeLas(points(N, shape, fmt + 1), UTM);
    expect(las[104]).toBe(fmt);
    expectLazOf(las, await toLaz(las));
  });

  const extended: [string, number, Shape][] = [
    ['6', 6, { gps: true }],
    ['7', 7, { gps: true, rgb: true }],
    ['8', 8, { gps: true, rgb: true, nir: true }],
    ['6 with Extra Bytes', 6, { gps: true, extra: true }],
    ['7 with Extra Bytes', 7, { gps: true, rgb: true, extra: true }],
    ['8 with Extra Bytes', 8, { gps: true, rgb: true, nir: true, extra: true }],
  ];
  it.each(extended)('LAS 1.4 point format %s', async (_label, fmt, shape) => {
    const las = writeLas14(points(N, { ...shape, extended: true }, fmt + 11), UTM);
    expect(las[104]).toBe(fmt);
    if (shape.extra) expect(u16(las, 105)).toBe({ 6: 30, 7: 36, 8: 38 }[fmt]! + 3);
    expectLazOf(las, await toLaz(las));
  });

  it.each([0, 1, 2])('writes a file of %i points', async (n) => {
    const las14 = writeLas14(points(n, { gps: true, rgb: true, extended: true }, 41 + n), UTM);
    expectLazOf(las14, await toLaz(las14));
    const las12 = writeLas(points(n, { gps: true, rgb: true }, 51 + n), UTM);
    expectLazOf(las12, await toLaz(las12));
  });

  it('keeps the WKT VLR, and moves a WKT too long for a VLR to an EVLR after the chunk table', async () => {
    const wkt = wktForEpsg(32611)!;
    expect(wkt).toBeTruthy();
    // A name long enough that the WKT exceeds the 65,535-byte VLR payload.
    const longWkt = wkt.replace(/^PROJCS\["[^"]*"/, `PROJCS["${'WGS 84 / UTM zone 11N '.repeat(3200)}"`);
    for (const opts of [{ ...UTM, wkt }, { ...UTM, wkt: longWkt }]) {
      const las = writeLas14(points(1_000, { gps: true, extended: true }, 61), opts);
      const evlrs = u32(las, 243);
      expect(evlrs).toBe(opts.wkt === longWkt ? 1 : 0);
      const laz = await toLaz(las);
      expectLazOf(las, laz);
      expect(u32(laz, 243)).toBe(evlrs);
      if (evlrs === 0) {
        expect(u64(laz, 235)).toBe(0);
        continue;
      }
      const lasEvlr = las.subarray(u64(las, 235));
      const lazEvlr = laz.subarray(u64(laz, 235));
      expect(Buffer.compare(lazEvlr, lasEvlr)).toBe(0);
      expect(text(lazEvlr, 2, 16)).toBe('LASF_Projection');
      expect(u16(lazEvlr, 18)).toBe(2112);
      // The EVLR starts right after the chunk table.
      const table = u64(laz, facts(laz).offset);
      expect(u64(laz, 235)).toBeGreaterThan(table);
    }
  });

  it.each(['las14', 'las'] as const)('keeps the CRS records of a %s export from convertCloud', async (format) => {
    const cloud = new PointCloud({
      positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
      origin: [500000, 4000000, 100],
      sourceFormat: 'las',
      name: 'survey.las',
      metadata: { crs: { source: 'wkt', name: 'UTM 11N', epsg: 32611, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } },
    });
    const { file } = convertCloud(cloud, { format });
    expect(file).not.toBeNull();
    const las = file!.bytes;
    const laz = await toLaz(las);
    expectLazOf(las, laz);
    // The CRS record itself: WKT (2112) for LAS 1.4, GeoKeys (34735) for LAS 1.2.
    const first = u16(las, 94);
    expect(text(laz, first + 2, 16)).toBe('LASF_Projection');
    expect(u16(laz, first + 18)).toBe(format === 'las14' ? 2112 : 34735);
  });
});

describe('LAZ export refusals and names', () => {
  it('refuses bytes that are not a LAS file, a compressed file, and a short file', () => {
    expect(() => lasToLaz(new Uint8Array(400))).toThrow(LazWriteError);
    const las = writeLas14(points(10, { gps: true, extended: true }, 71), UTM);
    expect(() => lasToLaz(lasToLaz(las))).toThrow(/point formats 0 to 3 and 6 to 8/);
    expect(() => lasToLaz(las.subarray(0, las.length - 1))).toThrow(/shorter than its header declares/);
  });

  it('names the file .laz', () => {
    expect(lazFileName('survey.las')).toBe('survey.laz');
    expect(lazFileName('SURVEY.LAS')).toBe('SURVEY.laz');
    expect(lazFileName('survey')).toBe('survey.laz');
  });
});
