/**
 * lazCompressionLimits.test.ts
 *
 * A LAZ file of a regular surface compresses hundreds of times, so its bytes
 * per point say nothing about whether its header is true. These tests open such
 * files on every path that decodes LASzip chunks, and check that a header or a
 * chunk table that cannot be true is refused before the output arrays exist.
 */
import { describe, expect, it } from 'vitest';
import { encodeChunkTable } from 'las-laz-js/src/laz/chunkTable.js';
import { createChunkCompressor } from 'las-laz-js/src/laz/compressChunk.js';
import { lazVlrFor } from 'las-laz-js/src/laz/LazVlr.js';
import { lasToLaz, LAZ_CHUNK_SIZE } from '../src/convert/lazWrite';
import { loadLas, loadLazFromFile } from '../src/io/loadLas';
import { decodeLaz, getLazPerf } from '../src/io/lazDecode';
import { parseLasHeader } from '../src/io/lasHeader';
import { LoadError } from '../src/io/loadErrors';
import { minLazChunkBytes } from '../src/io/validateCount';
import { assertLazOutputFits, LAZ_OUTPUT_LIMIT_RATIO, MAX_LAZ_OUTPUT_BYTES } from '../src/io/heavy/lazOutputLimit';
import { MAX_CHUNK_POINTS } from '../src/io/heavy/heavyByteBudget';
import { readLazChunkTable } from '../src/io/heavy/lazChunkTable';
import { decodeLazChunkedSequential } from '../src/io/heavy/decodeLazChunked';
import { decompressChunk } from '../src/io/copc/copcChunkDecompress';
import { decodeEptLaszipTile } from '../src/io/ept/eptLaszipDecode';
import { walkLasRecords } from '../src/io/lasRecordWalk';
import { executeHeavyLasBuild } from '../src/app/heavyLasExecutor';
import type { HeavyLasBridgeDeps, LasHeaderFacts } from '../src/app/heavyLasTypes';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { readDevFlags } from '../src/perf/devFlags';
import { multiNodeCopc } from './helpers/multiNodeCopc';

const RECORD_LENGTH: Readonly<Record<number, number>> = { 0: 20, 1: 28, 2: 26, 3: 34, 6: 30, 7: 36, 8: 38 };
type Cell = readonly [x: number, y: number, z: number];

/** A LAS file of `n` ground points at `at(i)`, in steps of 0.01 m. */
function las(format: number, n: number, at: (i: number) => Cell): Uint8Array {
  const v14 = format >= 6;
  const start = v14 ? 375 : 227;
  const length = RECORD_LENGTH[format]!;
  const out = new Uint8Array(start + n * length);
  const v = new DataView(out.buffer);
  out.set([0x4c, 0x41, 0x53, 0x46]);
  out[24] = 1;
  out[25] = v14 ? 4 : 2;
  v.setUint16(94, start, true);
  v.setUint32(96, start, true);
  out[104] = format;
  v.setUint16(105, length, true);
  if (v14) v.setBigUint64(247, BigInt(n), true);
  else v.setUint32(107, n, true);
  const most = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const o = start + i * length;
    at(i).forEach((c, k) => {
      v.setInt32(o + k * 4, c, true);
      most[k] = Math.max(most[k]!, c);
    });
    out[o + 14] = v14 ? 0x11 : 0x09;
    out[o + (v14 ? 16 : 15)] = 2;
  }
  for (let k = 0; k < 3; k++) {
    v.setFloat64(131 + k * 8, 0.01, true);
    v.setFloat64(179 + k * 16, most[k]! * 0.01, true);
  }
  return out;
}

const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const flatGrid = (i: number): Cell => [(i % 201) * 100, Math.floor(i / 201) * 100, 500];
const GRID_POINTS = 201 * 151;
/** Bytes of points per byte of LAZ. */
const ratio = (points: Uint8Array, laz: Uint8Array): number => points.length / laz.length;

describe('LAZ files of regular surfaces open', () => {
  for (const format of [0, 1, 2, 3, 6, 7, 8]) {
    it(`a flat 201 by 151 grid in point format ${format}`, async () => {
      const source = las(format, GRID_POINTS, flatGrid);
      const laz = lasToLaz(source);
      expect(ratio(source, laz)).toBeGreaterThan(100);
      const want = await loadLas(buf(source), 'las');
      const got = await loadLas(buf(laz), 'laz');
      expect(got.pointCount).toBe(GRID_POINTS);
      expect(got.positions).toEqual(want.positions);
      expect(got.classification).toEqual(want.classification);
      expect(got.returnNumber).toEqual(want.returnNumber);
    });
  }

  for (const format of [0, 6]) {
    it(`200,000 equal points over four chunks in point format ${format}`, async () => {
      const source = las(format, 200_000, () => [1234, 5678, 910]);
      const laz = lasToLaz(source);
      expect(ratio(source, laz)).toBeGreaterThan(500);
      const want = await loadLas(buf(source), 'las');
      expect((await loadLas(buf(laz), 'laz')).positions).toEqual(want.positions);
      // The chunk by chunk decode the worker pool runs.
      const header = parseLasHeader(buf(laz));
      const origin: [number, number, number] = [0, 0, 0];
      const pooled = await decodeLazChunkedSequential(buf(laz), header, origin);
      expect(pooled?.positions).toEqual((await decodeLaz(buf(laz), header, origin, 1)).positions);
    });
  }

  it('an EPT laszip tile', async () => {
    const source = las(6, GRID_POINTS, flatGrid);
    const tile = await decodeEptLaszipTile(buf(lasToLaz(source)), [0, 0, 0]);
    expect(tile.pointCount).toBe(GRID_POINTS);
    expect(tile.positions).toEqual((await loadLas(buf(source), 'las')).positions);
  });

  it('the nodes of a COPC file', async () => {
    const records = Array.from({ length: 40_000 }, (_, i) => ({
      x: 850_000 + (i % 200) * 50, y: 850_000 + Math.floor(i / 200) * 50, z: 20_000, cls: 2, withheld: false,
    }));
    const { buffer } = await multiNodeCopc(undefined, records);
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer), 'grid.copc.laz');
    const lazPerf = await getLazPerf();
    let read = 0;
    let best = 0;
    for (const { record: node } of cloud.octree.nodes()) {
      const raw = decompressChunk(lazPerf, await cloud.readNodeChunk(node), cloud.decodeMeta(node));
      read += raw.length / 30;
      best = Math.max(best, raw.length / node.byteSize);
    }
    expect(read).toBe(records.length);
    expect(best).toBeGreaterThan(50);
  });
});

describe('the smallest chunk', () => {
  for (const format of [0, 1, 2, 3, 6, 7, 8]) {
    it(`a one-point chunk of format ${format} is no shorter than the bound`, () => {
      for (const extra of [0, 3]) {
        const length = RECORD_LENGTH[format]! + extra;
        const chunk = createChunkCompressor(lazVlrFor(format, length, 50_000).vlr, length)(new Uint8Array(length), 0, 1);
        expect(chunk.length).toBeGreaterThanOrEqual(minLazChunkBytes(format, length));
      }
    });
  }

  it('a COPC node shorter than that is refused before the decoder starts', async () => {
    const lazPerf = await getLazPerf();
    const meta = {
      pointDataRecordFormat: 6, pointRecordLength: 30, pointCount: 50_000,
      scale: [1, 1, 1] as [number, number, number], offset: [0, 0, 0] as [number, number, number], renderOrigin: [0, 0, 0] as [number, number, number],
    };
    expect(minLazChunkBytes(6, 30)).toBe(70);
    expect(() => decompressChunk(lazPerf, new ArrayBuffer(69), meta)).toThrow(/malformed COPC node: 50,000 points .* 69 bytes, .* at least 70/);
  });
});

// ── Files whose header or chunk table cannot be true ─────────────────────────

/** The chunk size field of the LASzip VLR, the first VLR of the files made here. */
const chunkSizeAt = (laz: Uint8Array): number => (laz[25]! >= 4 ? 375 : 227) + 54 + 12;
const VARIABLE = 0xffffffff;

/** `laz` with the header count `count`, and with the chunk table rows and chunk size given. */
function forged(
  laz: Uint8Array,
  f: {
    count?: number;
    rows?: readonly { pointCount: number; byteCount: number }[];
    chunkSize?: number;
    noTable?: boolean;
    bodyBytes?: number;
  },
): ArrayBuffer {
  const v = new DataView(laz.buffer, laz.byteOffset, laz.byteLength);
  const points = v.getUint32(96, true);
  const tableAt = Number(v.getBigInt64(points, true));
  const body = new Uint8Array(points + 8 + (f.bodyBytes ?? tableAt - points - 8));
  body.set(laz.subarray(0, Math.min(tableAt, body.length)));
  const table = f.rows ? encodeChunkTable(f.rows, f.chunkSize === VARIABLE) : laz.subarray(tableAt);
  const out = new Uint8Array(body.length + table.length);
  out.set(body);
  out.set(table, body.length);
  const o = new DataView(out.buffer);
  if (f.count !== undefined) {
    if (laz[25]! >= 4) o.setBigUint64(247, BigInt(f.count), true);
    else o.setUint32(107, f.count, true);
  }
  if (f.chunkSize !== undefined) o.setUint32(chunkSizeAt(laz), f.chunkSize, true);
  o.setBigInt64(points, f.noTable ? -1n : BigInt(body.length), true);
  return out.buffer;
}

/** The refusal of `run`, which must come before any float array for points is made. */
async function refusal(run: () => Promise<unknown>): Promise<LoadError> {
  const Original = globalThis.Float32Array;
  let largest = 0;
  globalThis.Float32Array = new Proxy(Original, {
    construct(target, args, newTarget) {
      if (typeof args[0] === 'number') largest = Math.max(largest, args[0]);
      return Reflect.construct(target, args, newTarget) as object;
    },
  });
  let error: unknown;
  try {
    await run();
  } catch (e) {
    error = e;
  } finally {
    globalThis.Float32Array = Original;
  }
  expect(error).toBeInstanceOf(LoadError);
  expect(largest).toBeLessThan(1000);
  return error as LoadError;
}

const noPool = { flags: { ...readDevFlags(), decodePool: false, decodePoolOff: true }, isMobile: false };

type Run = [name: string, run: () => Promise<unknown>];

/** The refusal of `file` on the page and in the file worker's loader. */
const refusedWhole = (file: ArrayBuffer, why: RegExp, more: Run[] = []): Promise<void> => refusedIn([
  ['loadLas', () => loadLas(file, 'laz')],
  ['loadLazFromFile', () => loadLazFromFile(new File([file], 'x.laz'), 'x.laz', 1, undefined, undefined, undefined, noPool)],
  ...more,
], why);

/** The refusal of `file` on the page, in the file worker's loader and as an EPT tile. */
const refusedEverywhere = (file: ArrayBuffer, why: RegExp): Promise<void> =>
  refusedWhole(file, why, [['EPT', () => decodeEptLaszipTile(file, [0, 0, 0])]]);

async function refusedIn(runs: Run[], why: RegExp): Promise<void> {
  for (const [name, run] of runs) {
    const error = await refusal(run);
    expect(error.category, name).toBe('malformed-file');
    expect(error.message, name).toMatch(why);
    expect(error.message, name).toMatch(/^malformed (LAZ|EPT laszip tile): /);
  }
}

describe('a LAZ whose header or chunk table cannot be true is refused before it is decoded', () => {
  const grid = lasToLaz(las(6, GRID_POINTS, flatGrid));
  const two = lasToLaz(las(0, 60_000, flatGrid));
  const twoBody = Number(new DataView(two.buffer).getBigInt64(new DataView(two.buffer).getUint32(96, true), true))
    - new DataView(two.buffer).getUint32(96, true) - 8;

  it('a count above what the listed chunks can hold', async () => {
    await refusedEverywhere(forged(grid, { count: 1e12 }), /declares 1,000,000,000,000 points, but the chunk table lists 1 chunk of 50,000 points at most/);
    await refusedEverywhere(forged(grid, { count: LAZ_CHUNK_SIZE + 1 }), /declares 50,001 points, but the chunk table lists 1 chunk /);
    await refusedEverywhere(forged(two, { count: 0xffffffff }), /lists 2 chunks/);
  });

  it('a count above the sum of the per-chunk point counts', async () => {
    const rows = [{ pointCount: 50_000, byteCount: twoBody - 100 }, { pointCount: 10_000, byteCount: 100 }];
    await refusedEverywhere(forged(two, { count: 60_001, rows, chunkSize: VARIABLE }), /declares 60,001 points, but its chunks hold 60,000/);
  });

  it('more chunks than the bytes have room for', async () => {
    const rows = Array.from({ length: 100_000 }, () => ({ pointCount: LAZ_CHUNK_SIZE, byteCount: 20 }));
    await refusedEverywhere(forged(two, { count: 4e9, rows }), /the 4,000,000,000 declared points need 80,000 chunks, but the point data has room for [\d,]+ at most/);
    await refusedEverywhere(forged(two, { rows, chunkSize: VARIABLE }), /the chunk table lists 100,000 chunks, but the point data has room for [\d,]+ at most/);
  });

  it('a chunk that runs past the point data', async () => {
    const rows = [{ pointCount: 50_000, byteCount: twoBody + 1 }, { pointCount: 10_000, byteCount: 100 }];
    await refusedEverywhere(forged(two, { rows }), /chunk 1 runs past the end of the point data/);
    await refusedEverywhere(forged(two, { rows: [rows[1]!, { pointCount: 0, byteCount: 2 ** 30 }] }), /chunk 2 runs past/);
  });

  it('a chunk of no bytes, or of fewer than one record needs', async () => {
    const pair = (first: number) => [{ pointCount: 50_000, byteCount: first }, { pointCount: 10_000, byteCount: twoBody - first }];
    await refusedEverywhere(forged(two, { rows: pair(0) }), /chunk 1 has 0 bytes, .* at least 20/);
    await refusedEverywhere(forged(two, { rows: pair(19) }), /chunk 1 has 19 bytes, .* at least 20/);
    const table = await readLazChunkTable(new ArrayBufferRangeSource(forged(two, { rows: pair(19) })));
    expect(table).toMatchObject({ supported: false, reason: expect.stringMatching(/chunk 0 is 19 bytes/) });
  });

  it('a chunk over the point limit', async () => {
    const count = MAX_CHUNK_POINTS + 1;
    await refusedEverywhere(forged(grid, { count, chunkSize: count }), /chunk 1 declares 50,000,001 points \(limit 50,000,000\)/);
  });

  it('a LASzip record with no chunk size, behind more points than one chunk may hold or more than one chunk', async () => {
    await refusedEverywhere(forged(grid, { count: 100_000_000, chunkSize: 0 }), /chunk 1 declares 100,000,000 points \(limit 50,000,000\)/);
    await refusedEverywhere(forged(two, { chunkSize: 0 }), /gives no chunk size, and the chunk table lists 2 chunks/);
    // A single chunk needs no chunk size.
    expect((await loadLas(forged(grid, { chunkSize: 0 }), 'laz')).positions).toEqual((await loadLas(buf(grid), 'laz')).positions);
  });

  it('variable chunks with a table marked unwritten', async () => {
    const file = forged(grid, { count: 1e12, chunkSize: VARIABLE, noTable: true });
    const error = await refusal(() => loadLazFromFile(new File([file], 'x.laz'), 'x.laz', 1, undefined, undefined, undefined, noPool));
    expect(error.category).toBe('malformed-file');
  });

  it('a table marked unwritten, behind a count the bytes have no room for', async () => {
    await refusedEverywhere(forged(grid, { count: 1e12, noTable: true }), /room for \d+ chunks? of 50,000 points at most/);
  });

  it('a file with no LASzip record', async () => {
    const plain = las(0, 10, flatGrid);
    plain[104] = 0x80;
    await refusedEverywhere(buf(plain), /no LASzip record/);
  });

  it('an empty chunk that is first or holds bytes, with points after it', async () => {
    for (const format of [0, 6]) {
      const laz = lasToLaz(las(format, 60_000, flatGrid));
      const table = await readLazChunkTable(new ArrayBufferRangeSource(buf(laz)));
      if (!table.supported) throw new Error(table.reason);
      const [first, second] = table.chunks.map((c) => ({ pointCount: c.pointCount, byteCount: c.byteLength }));
      const none = { pointCount: 0, byteCount: 0 };
      const file = (...rows: { pointCount: number; byteCount: number }[]): ArrayBuffer => forged(laz, { rows, chunkSize: VARIABLE });
      await refusedEverywhere(file(none, first!, second!), /chunk 1 holds no points, and chunk 2 does/);
      await refusedEverywhere(file({ ...none, byteCount: 80 }, { ...first!, byteCount: first!.byteCount - 80 }, second!), /chunk 1 holds no points/);
      await refusedEverywhere(file(first!, { ...none, byteCount: 80 }, { ...second!, byteCount: second!.byteCount - 80 }), /chunk 2 holds no points, and chunk 3 does/);
      // One with no bytes between two others, or one at the end, changes nothing.
      const { positions } = await loadLas(buf(laz), 'laz');
      for (const rows of [[first!, none, second!], [first!, second!, none]]) expect((await loadLas(file(...rows), 'laz')).positions).toEqual(positions);
    }
  });

  it('chunks that add up to more points than any device may hold', async () => {
    const rows = Array.from({ length: 10 }, () => ({ pointCount: 40_000_000, byteCount: 100 }));
    const file = forged(two, { count: 400_000_000, rows, chunkSize: VARIABLE, bodyBytes: 1000 });
    const error = await refusal(() => loadLazFromFile(new File([file], 'x.laz'), 'x.laz', 1, undefined, undefined, undefined, noPool));
    expect(error.category).toBe('memory-constraint');
    expect(error.message).toMatch(/400,000,000 points would fill/);
  });

  it('holds only a file far smaller than its points to the memory limit', () => {
    const most = Math.floor(MAX_LAZ_OUTPUT_BYTES / 20);
    const header = (pointCount: number) => ({ pointCount, pointFormat: 0, pointDataRecordLength: 20 });
    const fifty = (pointCount: number): number => (pointCount * 20) / LAZ_OUTPUT_LIMIT_RATIO;
    expect(() => assertLazOutputFits(most, header(most), 1000)).not.toThrow();
    expect(() => assertLazOutputFits(most + 1, header(most + 1), 1000)).toThrow(LoadError);
    // 300 million points in 120 MB, a ratio of 50, and in one byte less.
    const count = 300_000_000;
    expect(() => assertLazOutputFits(count, header(count), fifty(count))).not.toThrow();
    expect(() => assertLazOutputFits(count, header(count), fifty(count) - 1)).toThrow(/300,000,000 points would fill/);
    // A sample is measured by what it keeps, the ratio by the whole file.
    expect(() => assertLazOutputFits(count / 10, header(count), 1000)).not.toThrow();
  });
});

describe('uncompressed records under a .laz name', () => {
  it('open, and a count above the records in the file is refused', async () => {
    const plain = las(0, 10, flatGrid);
    expect((await loadLas(buf(plain), 'laz')).pointCount).toBe(10);
    new DataView(plain.buffer).setUint32(107, 11, true);
    await refusedEverywhere(buf(plain), /declares 11 points, but the file holds 10 records/);
  });
});

/** The refusal of `file` by the decoder that reads chunk by chunk, and by the out-of-core build before it starts. */
async function refusedChunkByChunk(file: ArrayBuffer, why: RegExp): Promise<void> {
  const header = parseLasHeader(file);
  const facts = { format: 'laz', offsetToPointData: header.offsetToPointData } as unknown as LasHeaderFacts;
  const env = {
    openRange: () => new ArrayBufferRangeSource(file),
    getOpfsRoot: () => Promise.reject(new Error('the build started')),
  };
  const build = () => executeHeavyLasBuild(new File([], 'x.laz'), new AbortController().signal, facts, {} as HeavyLasBridgeDeps, env);
  const runs: [string, () => Promise<unknown>][] = [
    ['chunk by chunk', () => decodeLazChunkedSequential(file, header, [0, 0, 0])],
    ['out-of-core build', build],
  ];
  for (const [name, run] of runs) {
    const error = await run().then(() => undefined, (e: unknown) => e);
    expect(error, name).toBeInstanceOf(LoadError);
    expect((error as LoadError).category, name).toBe('malformed-file');
    expect((error as LoadError).message, name).toMatch(why);
  }
}

/** Points with no pattern for the compressor to follow. */
const scattered = (i: number): Cell => [(i * 7_919) % 10_007, (i * 104_729) % 9_973, (i * 31) % 997];

describe('a header that declares more points than the last chunk holds', () => {
  const SCATTERED = 60_000;

  for (const format of [6, 7, 8]) {
    it(`is refused with both counts in point format ${format}`, async () => {
      const laz = lasToLaz(las(format, SCATTERED, scattered));
      for (const [count, left, all] of [[60_001, '10,001', '60,001'], [60_010, '10,010', '60,010'], [100_000, '50,000', '100,000']] as const) {
        const file = forged(laz, { count });
        await refusedEverywhere(file, new RegExp(`: chunk 2 should hold ${left} of the ${all} declared points, but it stores 10,000\\.$`));
        await refusedChunkByChunk(file, new RegExp(`^malformed COPC node or LAZ chunk: ${left} points are declared for it, but it stores 10,000\\.$`));
      }
    });
  }

  it('is refused when the chunk table gives a chunk more points than it stores', async () => {
    const laz = lasToLaz(las(6, 30_000, scattered));
    const o = new DataView(laz.buffer);
    const points = o.getUint32(96, true);
    const rows = [{ pointCount: 30_001, byteCount: Number(o.getBigInt64(points, true)) - points - 8 }];
    const file = forged(laz, { count: 30_001, rows, chunkSize: VARIABLE });
    await refusedEverywhere(file, /chunk 1 should hold 30,001 of the 30,001 declared points, but it stores 30,000/);
    await refusedChunkByChunk(file, /30,001 points are declared for it, but it stores 30,000/);
  });

  for (const format of [0, 1, 2, 3]) {
    // These chunks store no count, so the last one is decoded to find where it ends.
    it(`is refused in point format ${format}`, async () => {
      const laz = lasToLaz(las(format, SCATTERED, scattered));
      for (const [count, left, all] of [[60_010, '10,010', '60,010'], [100_000, '50,000', '100,000']] as const) {
        const file = forged(laz, { count });
        const why = new RegExp(`^malformed LAZ: the last chunk should hold ${left} of the ${all} declared points, but it ends sooner: the header count is too high, or the chunk is damaged\\.$`);
        await refusedChunkByChunk(file, why);
        await refusedWhole(file, why);
        // laz-perf takes what follows the chunk table for points.
        const longer = Uint8Array.from({ length: file.byteLength + 200_000 }, (_, i) => (i * 37 + (i >> 3)) & 0x7f);
        longer.set(new Uint8Array(file));
        await refusedWhole(longer.buffer, why);
      }
    });
  }

  for (const format of [1, 6]) {
    it(`opens when the chunk table gives a wrong place for the last chunk in point format ${format}`, async () => {
      const source = las(format, SCATTERED, scattered);
      const laz = lasToLaz(source);
      const table = await readLazChunkTable(new ArrayBufferRangeSource(buf(laz)));
      if (!table.supported) throw new Error(table.reason);
      const [first, second] = table.chunks.map((c) => c.byteLength) as [number, number];
      // A layer size of chunk 2 stands where its count would be, four bytes to a step.
      const v = new DataView(laz.buffer);
      const at = table.chunks[1]!.byteOffset + 30;
      const shift = [4, 8, 12, 16, 20, 24, 28, 32, 36].find((d) => v.getUint32(at + d, true) > 0 && v.getUint32(at + d, true) < 10_000) ?? 0;
      if (format === 6) expect(shift).toBeGreaterThan(0);
      const rows = [first + shift, second - shift - (format === 6 ? 0 : 100)].map((byteCount) => ({ pointCount: 0, byteCount }));
      const got = await loadLas(forged(laz, { rows }), 'laz');
      expect(got.positions).toEqual((await loadLas(buf(source), 'las')).positions);
    });
  }

  for (const format of [0, 1, 2, 3, 6, 7, 8]) {
    it(`opens when the count is right or lower than the file holds in point format ${format}`, async () => {
      const source = las(format, SCATTERED, scattered);
      const want = (await loadLas(buf(source), 'las')).positions;
      for (const count of [SCATTERED, SCATTERED - 1, 50_001, 50_000]) {
        const file = forged(lasToLaz(source), { count });
        const got = await loadLas(file, 'laz');
        expect(got.positions).toEqual(want.subarray(0, count * 3));
        // The table lists the chunks of the header count, so a lower count can leave this path to the other decoder.
        const chunked = await decodeLazChunkedSequential(file, parseLasHeader(file), [0, 0, 0]);
        if (count > 50_000) expect(chunked?.positions).toEqual(want.subarray(0, count * 3));
        else expect(chunked).toBeNull();
      }
    });
  }

  it('opens when a chunk stores no count, or more points than are declared', async () => {
    const source = las(7, SCATTERED, scattered);
    const want = (await loadLas(buf(source), 'las')).positions;
    for (const stored of [0, SCATTERED, 0xffffffff]) {
      const file = buf(lasToLaz(source));
      const table = await readLazChunkTable(new ArrayBufferRangeSource(file));
      if (!table.supported) throw new Error(table.reason);
      for (const c of table.chunks) new DataView(file).setUint32(c.byteOffset + 36, stored, true);
      expect((await loadLas(file, 'laz')).positions).toEqual(want);
      expect((await decodeLazChunkedSequential(file, parseLasHeader(file), [0, 0, 0]))?.positions).toEqual(want);
    }
  });

  it('is refused in a COPC node, whose count the hierarchy gives', async () => {
    const { buffer } = await multiNodeCopc();
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer), 'stockpile.copc.laz');
    const lazPerf = await getLazPerf();
    const node = cloud.octree.nodes()[0]!.record;
    const chunk = await cloud.readNodeChunk(node);
    const meta = cloud.decodeMeta(node);
    const records = decompressChunk(lazPerf, chunk, meta);
    const more = { ...meta, pointCount: node.pointCount + 1 };
    const n = (v: number): string => v.toLocaleString('en-US');
    expect(() => decompressChunk(lazPerf, chunk, more)).toThrow(
      `malformed COPC node or LAZ chunk: ${n(node.pointCount + 1)} points are declared for it, but it stores ${n(node.pointCount)}.`,
    );
    // A count of 0 is one the writer did not set.
    const unset = new Uint8Array(chunk.slice(0));
    new DataView(unset.buffer).setUint32(30, 0, true);
    expect(decompressChunk(lazPerf, unset, meta)).toEqual(records);
  });
});

/** `laz` as a program writes it to a pipe: -1 for the offset of the chunk table, and `tail`, the offset itself, in the last 8 bytes. */
function piped(laz: Uint8Array, tail?: bigint): ArrayBuffer {
  const out = new Uint8Array(laz.length + 8);
  out.set(laz);
  const v = new DataView(out.buffer);
  const points = v.getUint32(96, true);
  v.setBigInt64(laz.length, tail ?? v.getBigInt64(points, true), true);
  v.setBigInt64(points, -1n, true);
  return out.buffer;
}

describe('a LAZ written to a pipe', () => {
  const NO_OFFSET = /it has no chunk table offset: its field holds -1, and the last 8 bytes of the file point to no chunk table\.$/;

  for (const format of [0, 1, 2, 3, 6, 7, 8]) {
    it(`opens on every path in point format ${format}`, async () => {
      const source = las(format, 60_000, scattered);
      const laz = lasToLaz(source);
      const file = piped(laz);
      const want = (await loadLas(buf(source), 'las')).positions;
      expect((await loadLas(file, 'laz')).positions).toEqual(want);
      const fromFile = await loadLazFromFile(new File([file], 'x.laz'), 'x.laz', 1, undefined, undefined, undefined, noPool);
      expect(fromFile.positions).toEqual(want);
      expect((await decodeEptLaszipTile(file, [0, 0, 0])).positions).toEqual(want);
      expect((await decodeLazChunkedSequential(file, parseLasHeader(file), [0, 0, 0]))?.positions).toEqual(want);
      expect(await readLazChunkTable(new ArrayBufferRangeSource(file))).toEqual(await readLazChunkTable(new ArrayBufferRangeSource(buf(laz))));
      let read = 0;
      await walkLasRecords(new File([file], 'x.laz'), (part) => { read += part.count; });
      expect(read).toBe(60_000);
    });
  }

  it('opens with no points when it holds none, as a file with the offset in front does', async () => {
    // One point stands in the bytes; the header count of 0 leaves it unread.
    const laz = new Uint8Array(forged(lasToLaz(las(1, 1, scattered)), { count: 0 }));
    for (const file of [buf(laz), piped(laz)]) {
      expect((await loadLas(file, 'laz')).pointCount).toBe(0);
      expect((await decodeEptLaszipTile(file, [0, 0, 0])).pointCount).toBe(0);
    }
  });

  it('is refused for its missing offset when the last 8 bytes give none', async () => {
    // The first point is not at 0, 0, which would read as an empty table.
    const laz = lasToLaz(las(1, 60_000, (i) => scattered(i + 1)));
    const v = new DataView(laz.buffer);
    const points = v.getUint32(96, true);
    const tableAt = v.getBigInt64(points, true);
    // -1 is what LASzip leaves in both places when it cannot tell its own position.
    // The bytes at 4 are zero, as are the last four of the file.
    for (const tail of [-1n, 0n, 4n, BigInt(points), BigInt(points + 8), tableAt + 4n, BigInt(laz.length), BigInt(laz.length + 4), 1n << 62n]) {
      await refusedEverywhere(piped(laz, tail), NO_OFFSET);
      const table = await readLazChunkTable(new ArrayBufferRangeSource(piped(laz, tail)));
      expect(table).toMatchObject({ supported: false, reason: expect.stringMatching(/^it has no chunk table offset/) });
    }
    for (const cut of [1, 8, 20, 1000]) await refusedEverywhere(piped(laz).slice(0, -cut), NO_OFFSET);
    await refusedEverywhere(piped(laz).slice(0, points + 4), /60,000 points, but its bytes have room for 0 chunks of 50,000 points at most/);
  });

  it('is refused for a header count above the points it stores', async () => {
    const file = piped(new Uint8Array(forged(lasToLaz(las(6, 60_000, scattered)), { count: 60_010 })));
    await refusedEverywhere(file, /chunk 2 should hold 10,010 of the 60,010 declared points, but it stores 10,000/);
    await refusedChunkByChunk(file, /10,010 points are declared for it, but it stores 10,000/);
  });
});

describe('uncompressed records under a .laz name that start like a piped file', () => {
  it('keep their first point', async () => {
    const plain = las(0, 10, (i) => (i === 0 ? [-1, -1, 0] : [i, i, i]));
    // The last record ends in the offset of four zero bytes, the z of record 0.
    new DataView(plain.buffer).setBigInt64(plain.length - 8, 235n, true);
    const got = await loadLas(buf(plain), 'laz');
    expect(got.positions).toEqual((await loadLas(buf(plain), 'las')).positions);
  });
});
