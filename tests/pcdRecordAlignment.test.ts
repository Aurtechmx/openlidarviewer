/** PCD: the record count, field lists and compressed chunk must agree before points are read from them. */
import { describe, expect, it } from 'vitest';
import { loadPcd } from '../src/io/loadPcd';
import { walkPcdLzf } from '../src/io/pcdColumns';
import type { PointCloud } from '../src/model/PointCloud';
import { F4, F8, U4, pcdBytes } from './helpers/pcdBytes';

const rows = [[1, 11, 21, 1], [2, 12, 22, 2], [3, 13, 23, 3]];
const fields = [F4('x'), F4('y'), F4('z'), U4('ring')];
const point = (cloud: PointCloud, i: number): number[] => {
  const at: [number, number, number] = [0, 0, 0];
  cloud.worldXYZ(i, at);
  return at;
};

describe('PCD record alignment', () => {
  it('reads the declared points of a longer binary body and says how many it left out', async () => {
    const cloud = await loadPcd(pcdBytes(fields, rows, 'binary', { points: 2 }));
    expect([point(cloud, 0), point(cloud, 1)]).toEqual([[1, 11, 21], [2, 12, 22]]);
    expect(cloud.metadata?.loadWarnings?.join(' ')).toContain('declares 2 points, but the file holds 3 records. The last 1 was not read.');
    expect(cloud.metadata?.truncation).toEqual({ read: 2, declared: 3, lowCount: true });
  });

  it('refuses a compressed chunk of another size, whose fields would start in the wrong place', async () => {
    await expect(loadPcd(pcdBytes(fields, rows, 'binary_compressed', { points: 2 }))).rejects.toThrow(/POINTS 2 .* do not match/);
  });

  it('takes padding for padding, a missing COUNT for one value per field, and refuses a short COUNT', async () => {
    const body = new Uint8Array(pcdBytes(fields, rows, 'binary'));
    const count = new TextDecoder().decode(body).indexOf('COUNT ');
    const withCount = (line: string) => Uint8Array.from([...body.subarray(0, count),
      ...new TextEncoder().encode(line), ...body.subarray(count + 'COUNT 1 1 1 1\n'.length), ...new Uint8Array(24)]).buffer;
    const cloud = await loadPcd(withCount(''));
    expect(cloud.pointCount).toBe(3);
    expect(point(cloud, 2)).toEqual([3, 13, 23]);
    expect(cloud.metadata?.loadWarnings ?? []).toEqual([]);
    await expect(loadPcd(withCount('COUNT 1 1 1\n'))).rejects.toThrow(/COUNT/);
  });

  it.each([F4, F8])('refuses a chunk that ends before the declared coordinates', async (make) => {
    const body = new Uint8Array(pcdBytes([make('x'), make('y'), make('z')], rows.map((r) => r.slice(0, 3)), 'binary_compressed'));
    const tag = 'DATA binary_compressed\n';
    const start = new TextDecoder().decode(body).indexOf(tag) + tag.length;
    const cut = body.slice(0, start + 8 + 1 + 24);
    new DataView(cut.buffer).setUint32(start, 25, true);
    cut[start + 8] = 23;
    await expect(loadPcd(cut.buffer)).rejects.toThrow(/LZF/);
  });

  it('checks a chunk with and without writing it, overlapping copies included', () => {
    const run = Uint8Array.of(0, 65, 32, 0);
    const out = new Uint8Array(4);
    expect(walkPcdLzf(run, 4)).toBe(true);
    expect(walkPcdLzf(run, 4, out)).toBe(true);
    expect(Array.from(out)).toEqual([65, 65, 65, 65]);
    expect(walkPcdLzf(run, 5)).toBe(false);
    expect(walkPcdLzf(run, 3)).toBe(false);
    expect(walkPcdLzf(Uint8Array.of(32, 0), 3)).toBe(false);
  });
});
