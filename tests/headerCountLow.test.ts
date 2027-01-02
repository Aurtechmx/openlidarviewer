/**
 * A header that declares fewer points than the file holds. The declared points
 * open, and the load, Layer Health and the full-file exports say that more are
 * there. Data of another kind after the points gives no such statement.
 */
import { describe, expect, it } from 'vitest';
import { loadLas, loadLasFromFile, loadLazFromFile } from '../src/io/loadLas';
import { loadPly } from '../src/io/loadPly';
import { loadObj } from '../src/io/loadObj';
import { lasToLaz } from '../src/convert/lazWrite';
import { openSlicedLas } from '../src/io/heavy/slicedLasReader';
import { openChunkedLazSource } from '../src/io/heavy/chunkedLazSource';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { walkLasRecords } from '../src/io/lasRecordWalk';
import { healthCheck } from '../src/analysis/modules/healthCheck';
import { fullDecodeRefusal } from '../src/export/fullDecodeRefusal';
import { truncatedBasisLine, truncationText } from '../src/io/truncation';
import type { PointCloud } from '../src/model/PointCloud';
import { buildLas } from './helpers/rawLas';

const POINT_COUNT_12 = 107;
const POINT_COUNT_14 = 247;
const EVLR_START = 235;

const points = (n: number): { cls: number }[] => Array.from({ length: n }, () => ({ cls: 2 }));
const las12 = (held: number, declared: number): Uint8Array => {
  const u = buildLas({ version: '1.2', pdrf: 0, points: points(held) });
  new DataView(u.buffer).setUint32(POINT_COUNT_12, declared, true);
  return u;
};
const bufferOf = (u: Uint8Array): ArrayBuffer => u.slice().buffer as ArrayBuffer;
const fileOf = (u: Uint8Array, name: string): File => new File([bufferOf(u)], name);
const followedBy = (u: Uint8Array, more: Uint8Array): Uint8Array => {
  const out = new Uint8Array(u.length + more.length);
  out.set(u);
  out.set(more, u.length);
  return out;
};
const warnings = (c: PointCloud): string => (c.metadata?.loadWarnings ?? []).join(' ');
const healthCount = async (c: PointCloud): Promise<{ value: string; status?: string }> => {
  const result = await healthCheck.run(c);
  return result.rows.find((r) => r.label === 'Declared vs Decoded Count')!;
};

describe('a LAS header that declares too few points', () => {
  const said = 'The LAS header declares 5 points, but the file holds 10. The last 5 were not read. Correct the point count in the header to open them.';

  it('opens the declared points and says how many are left, read whole, in parts and for the tile index', async () => {
    const u = las12(10, 5);
    for (const c of [await loadLas(bufferOf(u), 'las'), await loadLasFromFile(fileOf(u, 'a.las'))]) {
      expect(c.pointCount).toBe(5);
      expect(c.metadata?.truncation).toEqual({ read: 5, declared: 10, lowCount: true });
      expect(warnings(c)).toContain(said);
      expect(await healthCount(c)).toMatchObject({ value: 'The header declares fewer points than the file holds: 5 of 10 read', status: 'warn' });
      expect(fullDecodeRefusal(c)).toBe("The file's header declares fewer points than the file holds, and only 5 were read, so nothing was exported as the full file.");
    }
    const sliced = await openSlicedLas(new ArrayBufferRangeSource(bufferOf(u)));
    expect(sliced.readablePointCount).toBe(5);
    expect(sliced.headerWarning).toContain(said);
  });

  it('refuses a count of 0 over points, which is not an empty file', async () => {
    const why = /the header declares 0 points, but data with room for 10 records follows it/;
    await expect(loadLas(bufferOf(las12(10, 0)), 'las')).rejects.toThrow(why);
    await expect(loadLasFromFile(fileOf(las12(10, 0), 'a.las'))).rejects.toThrow(why);
    await expect(openSlicedLas(new ArrayBufferRangeSource(bufferOf(las12(10, 0))))).rejects.toThrow(why);
  });

  it('says nothing for zeros or for other data after the points', async () => {
    const other = new Uint8Array(333).map((_, i) => (i * 37) % 251);
    for (const more of [new Uint8Array(400), other]) {
      const c = await loadLas(bufferOf(followedBy(las12(10, 10), more)), 'las');
      expect(c.pointCount).toBe(10);
      expect(c.metadata?.truncation).toBeUndefined();
      expect(warnings(c)).toBe('');
      expect((await healthCount(c)).status).toBe('pass');
    }
  });
});

describe('extended records after the points', () => {
  const evlrs = [{ userId: 'me', recordId: 1, description: 'note', data: new Uint8Array(200).fill(65) }];
  const las14 = (declared: number): Uint8Array => {
    const u = buildLas({ version: '1.4', pdrf: 6, points: points(10), evlrs });
    new DataView(u.buffer).setBigUint64(POINT_COUNT_14, BigInt(declared), true);
    return u;
  };

  it('are not read as points when the count reaches past their start', async () => {
    const u = las14(14);
    for (const c of [await loadLas(bufferOf(u), 'las'), await loadLasFromFile(fileOf(u, 'a.las'))]) {
      expect(c.pointCount).toBe(10);
      expect(c.metadata?.truncation).toEqual({ read: 10, declared: 14 });
    }
    expect((await openSlicedLas(new ArrayBufferRangeSource(bufferOf(u)))).readablePointCount).toBe(10);
    const walked = await walkLasRecords(fileOf(u, 'a.las'), () => undefined);
    expect([walked.declared, walked.read]).toEqual([14, 10]);
  });

  it('are not counted as points the header left out', async () => {
    const c = await loadLas(bufferOf(las14(10)), 'las');
    expect(c.metadata?.truncation).toBeUndefined();
    expect(warnings(c)).toBe('');
  });

  it('do not cut points off when their stated start is wrong', async () => {
    const u = las14(10);
    const v = new DataView(u.buffer);
    v.setBigUint64(EVLR_START, BigInt(v.getUint32(96, true) + 3 * v.getUint16(105, true)), true);
    const c = await loadLas(bufferOf(u), 'las');
    expect(c.pointCount).toBe(10);
    expect(c.metadata?.truncation).toBeUndefined();
  });
});

describe('a LAZ header that declares too few points', () => {
  const laz = (version: '1.2' | '1.4', held: number, declared: number, chunk?: number): Uint8Array => {
    const u = lasToLaz(buildLas({ version, pdrf: version === '1.4' ? 6 : 0, points: points(held) }), chunk).slice();
    const v = new DataView(u.buffer);
    if (version === '1.4') v.setBigUint64(POINT_COUNT_14, BigInt(declared), true);
    else v.setUint32(POINT_COUNT_12, declared, true);
    return u;
  };

  it.each([
    ['1.4' as const, { read: 40, declared: 100, lowCount: true }, 'but the file holds 100. The last 60 were not read.'],
    ['1.2' as const, { read: 40, declared: 80, lowCount: true, atLeast: true }, 'but the file holds at least 80. The points past the declared count were not read.'],
  ])('is found from the chunks the table lists (LAS %s)', async (version, truncation, said) => {
    const u = laz(version, 100, 40, 20);
    for (const c of [await loadLas(bufferOf(u), 'laz'), await loadLazFromFile(fileOf(u, 'a.laz'))]) {
      expect(c.pointCount).toBe(40);
      expect(c.metadata?.truncation).toEqual(truncation);
      expect(warnings(c)).toContain(`The LAZ header declares 40 points, ${said}`);
      expect((await healthCount(c)).status).toBe('warn');
    }
  });

  it('is found from the count the last chunk stores', async () => {
    const u = laz('1.4', 10, 5);
    expect((await loadLas(bufferOf(u), 'laz')).metadata?.truncation).toEqual({ read: 5, declared: 10, lowCount: true });
    expect((await openChunkedLazSource(new ArrayBufferRangeSource(bufferOf(u)))).headerWarning).toContain('The LAZ header declares 5 points, but the file holds 10.');
  });

  it('is refused at 0, and a right count gives no statement', async () => {
    await expect(loadLas(bufferOf(laz('1.4', 10, 0)), 'laz')).rejects.toThrow('the header declares 0 points, but its chunks hold 10');
    for (const version of ['1.2', '1.4'] as const) {
      const c = await loadLas(bufferOf(laz(version, 100, 100, 20)), 'laz');
      expect(c.metadata?.truncation).toBeUndefined();
      expect(warnings(c)).toBe('');
    }
  });
});

describe('a binary PLY header that declares too few records', () => {
  const ply = (declared: number, rows: number, more: { header?: string; body?: number[] } = {}): ArrayBuffer => {
    const head = new TextEncoder().encode(
      `ply\nformat binary_little_endian 1.0\nelement vertex ${declared}\nproperty float x\nproperty float y\nproperty float z\n${more.header ?? ''}end_header\n`,
    );
    const body = new Uint8Array(new Float32Array(Array.from({ length: rows * 3 }, (_, i) => i + 1)).buffer);
    return bufferOf(followedBy(followedBy(head, body), new Uint8Array(more.body ?? [])));
  };

  it('opens the declared vertices and says how many are left', async () => {
    const c = await loadPly(ply(5, 8));
    expect(c.pointCount).toBe(5);
    expect(c.metadata?.truncation).toEqual({ read: 5, declared: 8, lowCount: true });
    expect(warnings(c)).toContain('The PLY header declares 5 vertices, but the file holds 8. The last 3 were not read.');
    expect((await healthCount(c)).status).toBe('warn');
  });

  it('names bytes after the faces as bytes, and says nothing for padding', async () => {
    const face = [3, 0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0];
    const header = 'element face 1\nproperty list uchar int vertex_indices\n';
    const more = await loadPly(ply(3, 3, { header, body: [...face, ...new Array<number>(30).fill(7)] }));
    expect(more.metadata?.truncation).toBeUndefined();
    expect(warnings(more)).toContain('The PLY file goes on for 30 bytes after the records its header declares. They were not read.');
    for (const c of [await loadPly(ply(3, 3, { header, body: face })), await loadPly(ply(3, 3, { body: new Array<number>(40).fill(0) }))]) {
      expect(c.metadata?.truncation).toBeUndefined();
      expect(warnings(c)).not.toContain('not read');
    }
  });

  it('is refused when it names a coordinate twice', async () => {
    await expect(loadPly(ply(1, 2, { header: 'property float x\nproperty float y\nproperty float z\n' }))).rejects.toThrow('the vertex element names x more than once');
  });
});

describe('an OBJ with vertices outside its faces', () => {
  const v = Array.from({ length: 8 }, (_, i) => `v ${i} ${i * 2} 1`).join('\n');
  const open = (text: string): Promise<PointCloud> => loadObj(new TextEncoder().encode(text).buffer as ArrayBuffer);

  it('opens the vertices its records use and says how many it left out', async () => {
    const c = await open(`${v}\nf 1 2 3\nf 2 3 4\n`);
    expect(c.pointCount).toBe(6);
    expect(warnings(c)).toContain('4 of 8 vertices belong to no face, line or point record and were not read.');
  });

  it.each([
    ['f 1 2 3\nf 1 2 99\n', 5], ['f 1 2 3\nf 4 5 6\nf 7 1 99\n', 1], ['f 1 2 3\nf 2 3 40\nf 3 4 41\nl 0 -20\n', 4], ['p 1 2 99\n', 6],
  ])('does not count a reference to a vertex the file does not hold: %j', async (records, left) => {
    expect(warnings(await open(`${v}\n${records}`))).toContain(`${left} of 8 vertices belong to no face, line or point record and were not read.`);
  });

  it('says nothing when every vertex is used, or when there is no such record', async () => {
    for (const text of [v, `${v}\nf 1 2 3\nf 4 5 6\nl 7 8\n`]) expect(warnings(await open(text))).toBe('');
  });
});

describe('the texts for a partly read file', () => {
  it('say that a lower bound is one, and call only a declared count declared', () => {
    expect(truncationText({ read: 40, declared: 81, lowCount: true, atLeast: true })).toBe('Truncated: 40 of at least 81 points read');
    expect(truncatedBasisLine({ read: 5, declared: 10, lowCount: true }, 5, false)).toBe('Point basis: truncated file (5 of 10 points read)');
    expect(truncatedBasisLine({ read: 5, declared: 10 }, 5, false)).toBe('Point basis: truncated file (5 of 10 declared points read)');
  });
});
