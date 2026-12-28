/**
 * convertBatch.test.ts — store-only ZIP writer + batch runner.
 */

import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { buildZip } from '../src/convert/zipStore';
import {
  runBatch,
  dedupeName,
  summariseBatch,
  guardedBatchInput,
  type BatchLossRun,
  type DecodeFn,
} from '../src/convert/convertRunner';
import { crsFromGeoTiff, crsFromWkt, type CrsInfo } from '../src/io/crs';
import { PointCloud } from '../src/model/PointCloud';
import { geoKeyPayload } from './helpers/crsTestKit';

/** A grid with a name and no EPSG code. */
const SITE_GRID_WKT = 'PROJCS["Site grid 7",GEOGCS["NAD83(2011)",DATUM["NAD83_National_Spatial_Reference_System_2011",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-93],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1]]';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const u32 = (b: Uint8Array, o: number): number =>
  (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);

describe('buildZip', () => {
  it('writes a valid store-only archive that round-trips an entry', () => {
    const zip = buildZip([
      { name: 'a.txt', bytes: utf8('hello') },
      { name: 'b.txt', bytes: utf8('world!') },
    ]);

    // First local file header signature "PK\x03\x04".
    expect(u32(zip, 0)).toBe(0x04034b50);
    // CRC-32 of "hello" is a fixed, well-known value.
    expect(u32(zip, 14)).toBe(0x3610a686);
    expect(u32(zip, 22)).toBe(5); // uncompressed size of "hello"

    // Extract the first entry's data and compare.
    const nameLen = u16(zip, 26);
    const dataStart = 30 + nameLen;
    const data = zip.slice(dataStart, dataStart + 5);
    expect(new TextDecoder().decode(data)).toBe('hello');

    // End-of-central-directory says 2 entries.
    const eocd = zip.length - 22;
    expect(u32(zip, eocd)).toBe(0x06054b50);
    expect(u16(zip, eocd + 10)).toBe(2);
  });

  it('handles an empty archive', () => {
    const zip = buildZip([]);
    expect(u32(zip, 0)).toBe(0x06054b50); // EOCD only
    expect(zip).toHaveLength(22);
  });
});

describe('dedupeName', () => {
  it('appends an index before the extension on collision', () => {
    const seen = new Set<string>();
    expect(dedupeName('scan.las', seen)).toBe('scan.las');
    expect(dedupeName('scan.las', seen)).toBe('scan (2).las');
    expect(dedupeName('scan.las', seen)).toBe('scan (3).las');
    expect(dedupeName('noext', seen)).toBe('noext');
    expect(dedupeName('noext', seen)).toBe('noext (2)');
  });
});

function tinyCloud(name: string): PointCloud {
  return new PointCloud({
    positions: Float32Array.from([0, 0, 0, 1, 1, 1]),
    origin: [0, 0, 0],
    sourceFormat: 'xyz',
    name,
  });
}

describe('runBatch', () => {
  const decodeOk: DecodeFn = async (_buf, name) => tinyCloud(name);

  it('converts every input, de-duplicates colliding output names, and reports phases', async () => {
    const phases: string[] = [];
    const results = await runBatch(
      [
        { name: 'a.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) },
        { name: 'a.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) }, // same output stem
      ],
      { format: 'xyz' },
      decodeOk,
      (p) => phases.push(`${p.index}:${p.phase}`),
    );
    expect(results).toHaveLength(2);
    expect(results[0].file?.filename).toBe('a.xyz');
    expect(results[1].file?.filename).toBe('a (2).xyz');
    expect(summariseBatch(results)).toEqual({ ok: 2, failed: 0, points: 4 });
    expect(phases).toContain('0:decoding');
    expect(phases).toContain('0:converting');
    expect(phases).toContain('1:done');
  });

  it('isolates a decode failure and continues the batch', async () => {
    const decode: DecodeFn = async (_buf, name) => {
      if (name === 'bad.las') throw new Error('corrupt header');
      return tinyCloud(name);
    };
    const results = await runBatch(
      [
        { name: 'bad.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) },
        { name: 'good.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) },
      ],
      { format: 'las' },
      decode,
    );
    expect(results[0].report.ok).toBe(false);
    expect(results[0].report.log[0].message).toMatch(/corrupt header/);
    expect(results[1].report.ok).toBe(true);
    expect(summariseBatch(results)).toEqual({ ok: 1, failed: 1, points: 2 });
  });

  it('reads each input lazily — one bytes() call per file, in order (bounded memory)', async () => {
    const reads: string[] = [];
    const input = (name: string) => ({
      name,
      sizeBytes: 8,
      bytes: async () => {
        reads.push(name);
        return new ArrayBuffer(8);
      },
    });
    await runBatch([input('a.las'), input('b.las'), input('c.las')], { format: 'las' }, decodeOk);
    // Each file's bytes are materialised exactly once, in order — never all up
    // front. This is what keeps a big multi-file batch from holding every buffer.
    expect(reads).toEqual(['a.las', 'b.las', 'c.las']);
  });

  it('converts the files it was given when the caller changes its array during the run', async () => {
    const input = (name: string) => ({ name, sizeBytes: 8, bytes: async () => new ArrayBuffer(8) });
    const inputs = [input('a.las'), input('b.las'), input('c.las')];
    const decode: DecodeFn = async (_buf, name) => {
      if (name === 'a.las') inputs.splice(0, 3, input('d.las'));
      return tinyCloud(name);
    };
    const results = await runBatch(inputs, { format: 'xyz' }, decode);
    expect(results.map((r) => r.file?.filename)).toEqual(['a.xyz', 'b.xyz', 'c.xyz']);
  });

  it('keeps every converted file when the progress callback throws', async () => {
    const input = (name: string) => ({ name, sizeBytes: 8, bytes: async () => new ArrayBuffer(8) });
    const results = await runBatch([input('a.las'), input('b.las')], { format: 'xyz' }, decodeOk, (p) => {
      if (p.phase !== 'decoding') throw new Error('display failed');
    });
    expect(results.map((r) => r.file?.filename)).toEqual(['a.xyz', 'b.xyz']);
  });

  it('does not record the file a cancel interrupted as a failure', async () => {
    const ctrl = new AbortController();
    const decode: DecodeFn = async () => { ctrl.abort(); throw new Error('Load cancelled'); };
    const results = await runBatch(
      [{ name: 'a.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) }],
      { format: 'las' }, decode, undefined, ctrl.signal,
    );
    expect(results).toEqual([]);
  });

  it('stops before the next file when its AbortSignal fires', async () => {
    const decoded: string[] = [];
    const ctrl = new AbortController();
    const decode: DecodeFn = async (_buf, name) => {
      decoded.push(name);
      // Abort right after the first file decodes — the batch must not start the
      // second file.
      ctrl.abort();
      return tinyCloud(name);
    };
    const results = await runBatch(
      [
        { name: 'a.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) },
        { name: 'b.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) },
      ],
      { format: 'las' },
      decode,
      undefined,
      ctrl.signal,
    );
    expect(decoded).toEqual(['a.las']);
    expect(results).toHaveLength(1);
    expect(results[0].source).toBe('a.las');
  });

  it('isolates a file whose bytes() read fails', async () => {
    const results = await runBatch(
      [
        { name: 'unreadable.las', sizeBytes: 8, bytes: async () => { throw new Error('read error'); } },
        { name: 'ok.las', sizeBytes: 8, bytes: async () => new ArrayBuffer(8) },
      ],
      { format: 'las' },
      decodeOk,
    );
    expect(results[0].report.ok).toBe(false);
    expect(results[0].report.log[0].message).toMatch(/read error/);
    expect(results[1].report.ok).toBe(true);
  });
});

describe('the coordinate system in the row of a batch file', () => {
  const run = (crs: Record<string, CrsInfo>, options: Parameters<typeof runBatch>[1]) => runBatch(
    Object.keys(crs).map((name) => ({ name, sizeBytes: 8, bytes: async () => new ArrayBuffer(8) })), options,
    async (_buf, name) => new PointCloud({ positions: Float32Array.from([0, 0, 0, 1, 1, 1]), origin: [500000, 4000000, 100], sourceFormat: 'las', name, metadata: { crs: crs[name] } }),
  );
  const keys = (...list: [number, number][]): CrsInfo => crsFromGeoTiff(geoKeyPayload(list), null, null);

  it('refuses a reprojection of the file whose stated unit is not the unit of its code, and moves the others', async () => {
    const [feet, metres] = await run({
      'feet.las': keys([1024, 1], [3072, 32615], [3076, 9003], [4099, 9003]), 'metres.las': keys([1024, 1], [3072, 32615], [3076, 9001], [4099, 9001]),
    }, { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326 });
    expect(feet.file).toBeNull();
    expect(feet.report.ok).toBe(false);
    expect(feet.report.log.at(-1)).toMatchObject({ level: 'error', message: expect.stringContaining('EPSG:32615 is defined in metres, but the source gives its coordinates in US survey feet.') });
    expect(metres.report).toMatchObject({ ok: true, crsNote: 'reprojected EPSG:32615 \u2192 EPSG:4326' });
  });

  it('keeps the source code field as a fallback: the code of the file is the one used', async () => {
    const [own, none] = await run({ 'own.las': keys([1024, 1], [3072, 32610], [3076, 9001], [4099, 9001]), 'none.las': keys([1024, 1], [3076, 9001], [4099, 9001]) }, { format: 'xyz', crsMode: 'reproject', sourceEpsg: 32611, targetEpsg: 4326 });
    expect(own.report.crsNote).toBe('reprojected EPSG:32610 \u2192 EPSG:4326');
    expect(none.report.crsNote).toBe('reprojected EPSG:32611 \u2192 EPSG:4326');
  });

  it('names a system known by name', async () => {
    const [row] = await run({ 'site.las': crsFromWkt(SITE_GRID_WKT) }, { format: 'xyz' });
    expect(row.report).toMatchObject({ ok: true, crsNote: 'kept Site grid 7, no EPSG code (coordinates unchanged)' });
    expect(new TextDecoder().decode(row.file!.bytes)).toContain('# crs: Site grid 7\n');
  });
});

describe('guardedBatchInput — per-file memory preflight', () => {
  const CEILING = 100;
  const decodeOk: DecodeFn = async (_buf, name) => tinyCloud(name);

  function fakeFile(name: string, size: number, onRead: () => void) {
    return {
      name,
      size,
      arrayBuffer: async (): Promise<ArrayBuffer> => {
        onRead();
        return new ArrayBuffer(size);
      },
    };
  }

  it('refuses an over-ceiling file BEFORE arrayBuffer() is called', async () => {
    let read = false;
    const input = guardedBatchInput(fakeFile('huge.ply', CEILING + 1, () => { read = true; }), CEILING);
    expect(input.sizeBytes).toBe(CEILING + 1);
    await expect(input.bytes()).rejects.toThrow(/larger than/);
    expect(read).toBe(false); // the bytes were never materialised
  });

  it('reads a file that fits under the ceiling', async () => {
    let read = false;
    const input = guardedBatchInput(fakeFile('ok.las', CEILING, () => { read = true; }), CEILING);
    const buf = await input.bytes();
    expect(buf.byteLength).toBe(CEILING);
    expect(read).toBe(true);
  });

  it('through runBatch, an over-ceiling file is a per-file error and the batch continues', async () => {
    const results = await runBatch(
      [
        guardedBatchInput(fakeFile('huge.ply', CEILING + 1, () => {}), CEILING),
        guardedBatchInput(fakeFile('ok.las', 8, () => {}), CEILING),
      ],
      { format: 'las' },
      decodeOk,
    );
    expect(results[0].report.ok).toBe(false);
    expect(results[0].report.log[0].message).toMatch(/larger than/);
    expect(results[1].report.ok).toBe(true);
  });
});

describe('the information-loss checks of a batch', () => {
  const rounded = (name: string, k = 1): PointCloud => new PointCloud({
    positions: Float32Array.from([0, 0, 0.0004, 1, 1, 1, 2, 2, k > 1 ? 0.0004 : 2]), origin: [0, 0, 0], sourceFormat: 'xyz', name,
  });
  const input = (name: string, fill = 0) => ({ name, sizeBytes: 8, bytes: async () => new Uint8Array(8).fill(fill).buffer as ArrayBuffer });
  const decode: DecodeFn = async (_b, name) => (name.startsWith('round') ? rounded(name) : tinyCloud(name));
  const run = (inputs: ReturnType<typeof input>[], losses?: BatchLossRun, d: DecodeFn = decode, signal?: AbortSignal, phases: string[] = []) =>
    runBatch(inputs, { format: 'xyz' }, d, (p) => phases.push(`${p.index}:${p.phase}`), signal, undefined, losses);

  it('withholds a file in strict mode, writes the valid file after it and keeps the one before', async () => {
    const phases: string[] = [];
    const [a, b, c] = await run([input('a.xyz'), input('round.xyz'), input('c.xyz')], { strict: true }, decode, undefined, phases);
    expect(a.file).not.toBeNull();
    expect(b.file).toBeNull();
    expect(b.report.withheld).toEqual([{ code: 'loss.strict', fieldCode: 'coordinates.rounded', after: 1 }]);
    expect(c.file?.filename).toBe('c.xyz');
    expect(phases.filter((p) => /done|review|error/.test(p))).toEqual(['0:done', '1:review', '2:done']);
  });

  it('lists losses without writing, then writes when the same file is converted', async () => {
    const phases: string[] = [];
    const [checked] = await run([input('round.xyz')], { assessOnly: true }, decode, undefined, phases);
    expect(checked.file).toBeNull();
    expect(checked.report.checked).toBe(true);
    expect(phases.at(-1)).toBe('0:checked');
    const baseline = { details: checked.report.losses!, basis: 'full' as const, sha256: checked.sha256 };
    const [done] = await run([input('round.xyz')], { baselines: [baseline] });
    expect(done.file).not.toBeNull();
    expect(done.report.losses).toEqual(checked.report.losses);
  });

  it('withholds a file that loses more than its list showed, and one whose bytes changed', async () => {
    const [checked] = await run([input('round.xyz')], { assessOnly: true });
    const baseline = { details: checked.report.losses!, basis: 'full' as const, sha256: checked.sha256 };
    const [more, other] = await run([input('round.xyz'), input('round.xyz', 1)], { baselines: [baseline, baseline] }, async (_b, name) => rounded(name, 2));
    expect(more.file).toBeNull();
    expect(more.report.withheld).toEqual([{ code: 'loss.changed', fieldCode: 'coordinates.rounded', before: 1, after: 2 }]);
    expect(more.report.log.at(-1)!.message).toContain('(1 before, 2 in the file)');
    expect(other.report.withheld).toEqual([{ code: 'source.changed', fieldCode: null }]);
  });

  it('keeps finished files and starts none after a cancel', async () => {
    const ctrl = new AbortController();
    const results = await run([input('a.xyz'), input('b.xyz'), input('c.xyz')], { strict: true }, async (_b, name) => {
      if (name === 'b.xyz') { ctrl.abort(); throw new Error('Load cancelled'); }
      return tinyCloud(name);
    }, ctrl.signal);
    expect(results.map((r) => [r.source, r.file !== null])).toEqual([['a.xyz', true]]);
  });

  it('writes the same bytes and log whether or not the losses are listed', async () => {
    const [plain] = await run([input('round.xyz')]);
    const [listed] = await run([input('round.xyz')], {});
    expect(listed.file!.bytes).toEqual(plain.file!.bytes);
    expect(listed.report.log).toEqual(plain.report.log);
    expect(plain.report.losses).toBeUndefined();
  });

  it('names the source of a file that was read and not written, by its digest and point count', async () => {
    const digest = createHash('sha256').update(new Uint8Array(8)).digest('hex');
    const one = (d: DecodeFn, post?: () => Promise<never>) => runBatch([input('a.xyz')], { format: 'xyz' }, d, undefined, undefined, post, {});
    const [failed] = await one(decode, () => Promise.reject(new Error('writer failed')));
    expect(failed).toMatchObject({ file: null, sha256: digest, sourcePoints: tinyCloud('a.xyz').pointCount });
    expect(failed.report.losses).toBeDefined();
    const [cut] = await one(async (_b, name) => new PointCloud({ positions: new Float32Array(6), origin: [0, 0, 0], sourceFormat: 'xyz', name, metadata: { truncation: { read: 2, declared: 9 } } }));
    expect(cut).toMatchObject({ file: null, sha256: digest, sourcePoints: tinyCloud('a.xyz').pointCount });
    const [unread] = await one(async () => { throw new Error('bad record'); });
    expect(unread).toMatchObject({ file: null, sha256: digest });
    expect(unread.sourcePoints).toBeUndefined();
  });

  it('reads only the head of a file through the guarded input', async () => {
    const read: string[] = [];
    const src = {
      name: 'a.las', size: 1000,
      arrayBuffer: async () => { read.push('whole'); return new ArrayBuffer(1000); },
      slice: (a: number, b: number) => ({ arrayBuffer: async () => { read.push(`${a}-${b}`); return new ArrayBuffer(b - a); } }),
    };
    expect((await guardedBatchInput(src, 10).head!(375))!.byteLength).toBe(375);
    expect(read).toEqual(['0-375']);
    expect(await guardedBatchInput({ ...src, slice: undefined }, 10).head!(375)).toBeNull();
  });
});
