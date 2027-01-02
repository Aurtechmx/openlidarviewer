/**
 * Point-cloud export of a LAS or LAZ file streamed from disk. The file is read
 * again in parts (`io/lasFileCrop.ts`), and the cloud it builds must export to
 * the same points and attributes as the same file loaded in memory and
 * exported with the same clip box, CRS and options.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { convertCloud } from '../src/convert/convertCloud';
import type { ConvertOptions } from '../src/convert/types';
import { loadLas } from '../src/io/loadLas';
import { readLasFileCrop, LasCropTooLargeError } from '../src/io/lasFileCrop';
import { makeClipBox, clipKeepsPoint, type ClipBox } from '../src/render/clip/clipBox';
import { prepareExportScope } from '../src/render/clip/clipExportScope';
import { evaluateFullResClassExport } from '../src/export/fullResClassGuard';
import { pointExportRefusalOf, STREAMED_FROM_DISK_NO_EXPORT, streamedFileHeld } from '../src/ui/ExportPanel';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { readStreamFileCrop } from '../src/app/streamCropExport';
import { lasToLaz } from '../src/convert/lazWrite';

const N = 5000;

/** A synthetic LAS 1.4 with every attribute varying, written by the app's own LAS writer. */
function syntheticLas(): Uint8Array {
  const positions = new Float32Array(N * 3);
  const colors = new Uint8Array(N * 3);
  const rgb16 = new Uint16Array(N * 3);
  for (let i = 0; i < N; i++) {
    positions[i * 3] = (i % 100) * 0.37;
    positions[i * 3 + 1] = Math.floor(i / 100) * 0.53;
    positions[i * 3 + 2] = 5 + Math.sin(i / 50) * 3;
    for (let k = 0; k < 3; k++) {
      rgb16[i * 3 + k] = (i * 131 + k * 977) % 65536;
      colors[i * 3 + k] = rgb16[i * 3 + k] >> 8;
    }
  }
  const cloud = new PointCloud({
    positions,
    colors,
    rgb16,
    intensity: Uint16Array.from({ length: N }, (_, i) => (i * 37) % 65536),
    classification: Uint8Array.from({ length: N }, (_, i) => [1, 2, 5, 6][i % 4]),
    classificationFlags: Uint8Array.from({ length: N }, (_, i) => i % 7 === 0 ? 4 : i % 11 === 0 ? 8 : 0),
    returnNumber: Uint8Array.from({ length: N }, (_, i) => 1 + (i % 2)),
    returnCount: Uint8Array.from({ length: N }, () => 2),
    scanAngle: Float32Array.from({ length: N }, (_, i) => ((i % 60) - 30) * 0.006 * 100),
    userData: Uint8Array.from({ length: N }, (_, i) => i % 256),
    scannerChannel: Uint8Array.from({ length: N }, (_, i) => i % 4),
    scanDirection: Uint8Array.from({ length: N }, (_, i) => i % 2),
    edgeOfFlightLine: Uint8Array.from({ length: N }, (_, i) => (i % 13 === 0 ? 1 : 0)),
    pointSourceId: Uint16Array.from({ length: N }, (_, i) => 100 + (i % 5)),
    gpsTime: Float64Array.from({ length: N }, (_, i) => 1.5e8 + i * 0.001),
    origin: [500000, 4000000, 0],
    sourceFormat: 'las',
    name: 'synthetic.las',
    declaredPointCount: N,
    decodedPointCount: N,
    metadata: { sourceQuantisation: { scale: [0.001, 0.001, 0.001], offset: [500000, 4000000, 0] } },
  });
  const { file } = convertCloud(cloud, { format: 'las14', resolvedSourceCrs: { epsg: 32615, wkt: null, source: 'test' } as never });
  if (!file) throw new Error('could not write the synthetic LAS');
  return file.bytes;
}

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(__dirname, 'fixtures', name)));
const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

/** Every attribute of a written file, read back, with world coordinates rounded to the grid. */
async function readBack(bytes: Uint8Array): Promise<Record<string, unknown>> {
  const c = await loadLas(ab(bytes), 'las', 'out.las', 1, undefined, true);
  const world: number[] = [];
  for (let i = 0; i < c.pointCount; i++) {
    for (let k = 0; k < 3; k++) world.push(Math.round((c.positions[i * 3 + k] + c.origin[k]) * 1000));
  }
  const arr = (a: ArrayLike<number> | undefined | null): number[] | null => (a ? Array.from(a) : null);
  return {
    count: c.pointCount, world,
    intensity: arr(c.intensity), classification: arr(c.classification), flags: arr(c.classificationFlags),
    returnNumber: arr(c.returnNumber), returnCount: arr(c.returnCount), scanAngle: arr(c.scanAngle),
    userData: arr(c.userData), scannerChannel: arr(c.scannerChannel), scanDirection: arr(c.scanDirection),
    edge: arr(c.edgeOfFlightLine), source: arr(c.pointSourceId), gps: arr(c.gpsTime), colors: arr(c.colors),
    rgb16: arr(c.rgb16), crs: c.metadata?.crs?.epsg ?? null,
  };
}

const OPTS: ConvertOptions = { format: 'las14', createdAt: new Date(Date.UTC(2026, 0, 1)) };

/** In memory: load the whole file, clip, export. Streamed: read the file in parts with the same clip, export. */
async function both(bytes: Uint8Array, format: 'las' | 'laz', clip: ClipBox | null, opts: ConvertOptions = OPTS) {
  const full = await loadLas(ab(bytes), format, `s.${format}`, 1, undefined, true);
  const scoped = prepareExportScope(full, { clip, clipOffset: null, displayOrigin: null }).cloud;
  const crop = await readLasFileCrop({
    file: new File([ab(bytes)], `s.${format}`), name: `s.${format}`, origin: full.origin,
    keep: clip ? (x, y, z) => clipKeepsPoint(clip, [x, y, z]) : () => true,
    maxKept: Number.MAX_SAFE_INTEGER, partBytes: 4096,
  });
  const a = convertCloud(scoped, opts).file;
  const b = convertCloud(crop.cloud, opts).file;
  if (!a || !b) throw new Error('export failed');
  return { memory: await readBack(a.bytes), streamed: await readBack(b.bytes), crop, scopedCount: scoped.pointCount };
}

describe('streamed LAS export matches the in-memory export', () => {
  const las = syntheticLas();
  const box = { ...makeClipBox({ min: [5, 5, -100], max: [20, 15, 100] }), enabled: true };

  it('with no clip, every point and attribute', async () => {
    const r = await both(las, 'las', null);
    expect(r.crop.kept).toBe(N);
    expect(r.streamed).toEqual(r.memory);
  });

  it('with a clip box', async () => {
    const r = await both(las, 'las', box);
    expect(r.crop.kept).toBe(r.scopedCount);
    expect(r.crop.kept).toBeGreaterThan(0);
    expect(r.crop.kept).toBeLessThan(N);
    expect(r.streamed).toEqual(r.memory);
  });

  it('with a keep-outside clip box', async () => {
    const r = await both(las, 'las', { ...makeClipBox(box.box, "keep-outside"), enabled: true });
    expect(r.crop.kept).toBe(r.scopedCount);
    expect(r.streamed).toEqual(r.memory);
  });

  it('with a CRS correction applied to both', async () => {
    const opts = { ...OPTS, resolvedSourceCrs: { epsg: 32616, wkt: null, source: 'override' } as never };
    const r = await both(las, 'las', box, opts);
    expect(r.memory.crs).toBe(32616);
    expect(r.streamed).toEqual(r.memory);
  });

  it('refuses a full read with class edits, as the in-memory full-resolution export does', () => {
    expect(evaluateFullResClassExport({ fullRes: true, includeClassification: true, hasClassEdits: true }).allowed).toBe(false);
    expect(evaluateFullResClassExport({ fullRes: true, includeClassification: false, hasClassEdits: true }).allowed).toBe(true);
  });

  it('stops when cancelled part way, and writes nothing', async () => {
    const ctl = new AbortController();
    let parts = 0;
    await expect(readLasFileCrop({
      file: new File([ab(las)], 's.las'), name: 's.las', origin: [500000, 4000000, 0], keep: () => true,
      maxKept: Number.MAX_SAFE_INTEGER, partBytes: 4096, signal: ctl.signal,
      onProgress: () => { if (++parts === 3) ctl.abort(); },
    })).rejects.toThrow();
    expect(parts).toBe(3);
  });

  it('writes nothing when the second pass keeps a different number of records', async () => {
    // The first full pass counts; a selection that grows on the second read must not
    // leave zero-filled records at the end of the export.
    let calls = 0;
    const growing = (): boolean => ++calls > N || calls % 2 === 0;
    await expect(readLasFileCrop({
      file: new File([ab(las)], 's.las'), name: 's.las', origin: [500000, 4000000, 0], keep: growing,
      maxKept: Number.MAX_SAFE_INTEGER, partBytes: 4096,
    })).rejects.toThrow(/second pass/);
  });

  it('refuses a streamed export of a file shorter than its header declares', async () => {
    // A copy that stopped part way: the header says N points, the body holds fewer.
    const short = las.slice(0, las.length - 100 * (las.length - new DataView(las.buffer, las.byteOffset).getUint32(96, true)) / N);
    const stream = { kind: 'tiles', name: 'short.las', renderOrigin: [500000, 4000000, 0] };
    rememberCloudFile(stream, new File([ab(short)], 'short.las'));
    const out = await readStreamFileCrop({ streamingCloud: stream, clouds: () => [] } as never, null, new AbortController().signal, () => {});
    expect('refusal' in out && out.refusal).toMatch(/of the 5,000 points its header declares/);
    const whole = { kind: 'tiles', name: 'whole.las', renderOrigin: [500000, 4000000, 0] };
    rememberCloudFile(whole, new File([ab(las)], 'whole.las'));
    const ok = await readStreamFileCrop({ streamingCloud: whole, clouds: () => [] } as never, null, new AbortController().signal, () => {});
    expect('refusal' in ok).toBe(false);
  });

  describe('of a file that holds more points than its header declares', () => {
    /** The LAS 1.4 point count, at byte 247. */
    const declaring = (u: Uint8Array, count: number): Uint8Array => {
      const out = u.slice();
      new DataView(out.buffer).setBigUint64(247, BigInt(count), true);
      return out;
    };
    const streamed = (bytes: Uint8Array, name: string, clip: ClipBox | null = null, said: string[] = []) => {
      const stream = { kind: 'tiles', name, renderOrigin: [500000, 4000000, 0] };
      rememberCloudFile(stream, new File([ab(bytes)], name));
      return readStreamFileCrop({ streamingCloud: stream, clouds: () => [] } as never, clip, new AbortController().signal, (text) => said.push(text));
    };
    const step = 'Correct the point count in the header to open them. Nothing was written.';

    it.each([
      ['a LAS', 'low.las', las, 2000],
      ['a LAZ with a part of its last chunk past the count', 'low.laz', lasToLaz(las, 2000), 4500],
      ['a LAZ with whole chunks past the count', 'chunks.laz', lasToLaz(las, 1000), 2000],
    ] as const)('is refused with both counts, with and without a clip box: %s', async (_what, name, bytes, count) => {
      const n = (v: number): string => v.toLocaleString('en-US');
      const why = `The ${name.slice(-3).toUpperCase()} header declares ${n(count)} points, but the file holds 5,000. The last ${n(5000 - count)} were not read. ${step}`;
      for (const clip of [null, box]) {
        const said: string[] = [];
        expect(await streamed(declaring(bytes, count), name, clip, said)).toEqual({ refusal: why });
        // The header says it, so no point is read for it.
        expect(said).toEqual([]);
      }
    });

    it('goes on as before with other data behind the points, or with a right count', async () => {
      const other = new Uint8Array(333).map((_, i) => (i * 37) % 251);
      const followed = new Uint8Array(las.length + other.length);
      followed.set(las);
      followed.set(other, las.length);
      for (const [bytes, name] of [[followed, 'followed.las'], [las, 'whole.las'], [lasToLaz(las, 1000), 'whole.laz']] as const) {
        expect(await streamed(bytes, name)).toMatchObject({ pointBasis: 'Point basis: full file (5,000 points)' });
      }
    });
  });

  it('refuses past the ceiling', async () => {
    await expect(readLasFileCrop({
      file: new File([ab(las)], 's.las'), name: 's.las', origin: [500000, 4000000, 0], keep: () => true, maxKept: 100,
    })).rejects.toBeInstanceOf(LasCropTooLargeError);
  });
});

describe('streamed LAZ export matches the in-memory export', () => {
  for (const name of ['multichunk-pdrf3.laz', 'withheld-flags.laz']) {
    it(`${name}, whole and clipped`, async () => {
      const laz = fixture(name);
      const whole = await both(laz, 'laz', null);
      expect(whole.streamed).toEqual(whole.memory);
      const full = await loadLas(ab(laz), 'laz', name, 1, undefined, true);
      const p = full.positions;
      let minX = Infinity, maxX = -Infinity;
      for (let i = 0; i < full.pointCount; i++) { minX = Math.min(minX, p[i * 3]); maxX = Math.max(maxX, p[i * 3]); }
      const clip = { ...makeClipBox({ min: [minX, -1e9, -1e9], max: [(minX + maxX) / 2, 1e9, 1e9] }), enabled: true };
      const half = await both(laz, 'laz', clip);
      expect(half.crop.kept).toBe(half.scopedCount);
      expect(half.streamed).toEqual(half.memory);
    });
  }

  it('refuses by name a LAZ whose chunk table it cannot use, and writes nothing', async () => {
    const laz = fixture('multichunk-pdrf3.laz').slice();
    const view = new DataView(laz.buffer, laz.byteOffset, laz.byteLength);
    // The chunk-table offset is the first 8 bytes of the point data; point it past the end of the file.
    view.setBigInt64(view.getUint32(96, true), BigInt(laz.byteLength * 4), true);
    await expect(readLasFileCrop({
      file: new File([ab(laz)], 'bad.laz'), name: 'bad.laz', origin: [0, 0, 0], keep: () => true, maxKept: Number.MAX_SAFE_INTEGER,
    })).rejects.toThrow('bad.laz has no chunk table this reader can use, so it cannot be read in parts for export.');
  });

  it('stops when cancelled part way', async () => {
    const ctl = new AbortController();
    ctl.abort();
    await expect(readLasFileCrop({
      file: new File([ab(fixture('multichunk-pdrf3.laz'))], 'm.laz'), name: 'm.laz', origin: [0, 0, 0], keep: () => true,
      maxKept: Number.MAX_SAFE_INTEGER, signal: ctl.signal,
    })).rejects.toThrow();
  });
});

describe('streamed-from-disk export refusal', () => {
  it('refuses only a stream that no longer holds its file', () => {
    const held = { kind: 'tiles' };
    rememberCloudFile(held, new File([new Uint8Array(1)], 'a.las'));
    expect(streamedFileHeld(held)).toBe(true);
    expect(pointExportRefusalOf(held, null)).toBeNull();
    expect(pointExportRefusalOf({ kind: 'tiles' }, null)).toBe(STREAMED_FROM_DISK_NO_EXPORT);
  });
});
