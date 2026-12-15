/**
 * loadXyzColumnsAfterData.test.ts
 *
 * A `# columns:` line or a header row of names after rows of data is read
 * with the columns in force. One that maps the columns in another order or
 * with another meaning is refused, naming the line: the rows after it would
 * be read with the wrong columns. One that repeats the columns in force is
 * skipped as before.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

function buf(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

const open = (text: string, name = 'parts.xyz') => loadXyz(buf(text), name);

function points(cloud: Awaited<ReturnType<typeof loadXyz>>): number[][] {
  return Array.from({ length: cloud.pointCount }, (_, i) => [0, 1, 2].map((a) => cloud.origin[a]! + cloud.positions[i * 3 + a]!));
}

describe('a column layout that changes after rows of data', () => {
  it('refuses a later "# columns: y x z" line', async () => {
    const text = '# columns: x y z\n1 2 3\n# columns: y x z\n5 4 6\n';
    await expect(open(text)).rejects.toThrow(/Line 3 /);
  });

  it('refuses a later "# columns: y x z" line in a file that declared no columns', async () => {
    const text = '1 2 3\n4 5 6\n# columns: y x z\n8 7 9\n';
    await expect(open(text)).rejects.toThrow(/Line 3 /);
  });

  it('refuses a reordered bare CSV header row', async () => {
    const text = 'x,y,z\n1,2,3\ny,x,z\n5,4,6\n';
    await expect(open(text, 'parts.csv')).rejects.toThrow(/Line 3 .*y,x,z|Line 3 .*y, x, z/);
  });

  it('refuses a lon/lat header row after an x/y header row', async () => {
    const text = 'x,y,z\n500000,4100000,10\nlon,lat,z\n-105.1,40.5,11\n';
    await expect(open(text, 'parts.csv')).rejects.toThrow(/Line 3 /);
  });

  it('refuses a normalised intensity header after a measured intensity header', async () => {
    const text = 'x,y,z,intensity\n1,2,3,100\nx,y,z,intensity_normalised\n4,5,6,0.5\n';
    await expect(open(text, 'parts.csv')).rejects.toThrow(/Line 3 /);
  });

  it('skips a repeated identical CSV header row as before', async () => {
    const text = 'x,y,z\n1,2,3\nx,y,z\n4,5,6\n';
    const cloud = await open(text, 'parts.csv');
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6]]);
    expect(cloud.metadata?.loadWarnings ?? []).toContain('1 record was skipped for an empty or unreadable x, y or z (line 3).');
  });

  it('keeps reading a repeated identical "# columns:" line', async () => {
    const text = '# columns: x y z intensity\n1 2 3 10\n# columns: x y z intensity\n4 5 6 20\n';
    const cloud = await open(text);
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6]]);
    expect((cloud.metadata?.loadWarnings ?? []).join(' ')).not.toMatch(/skipped/);
  });
});
