/**
 * loadXyzLeadingId.test.ts
 *
 * A point list read by position (no header, or a header the reader cannot
 * map) with at least four columns, whose first column is a whole number that
 * counts up by 1 on every row of the file, has that column read as a point id:
 * x, y and z come from columns 2 to 4, with a load warning. Any row that
 * breaks the count leaves the whole file read from columns 1 to 3.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

function xyzBuffer(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

const ID_WARNING = 'The first column counts up by 1 on every row, so it was read as a point id; x, y and z come from columns 2 to 4.';

async function load(text: string) {
  const cloud = await loadXyz(xyzBuffer(text));
  const points = Array.from({ length: cloud.pointCount }, (_, i) =>
    [0, 1, 2].map((a) => Math.round((cloud.origin[a]! + cloud.positions[i * 3 + a]!) * 1000) / 1000));
  return { cloud, points, warnings: cloud.metadata?.loadWarnings ?? [] };
}

describe('leading point id column', () => {
  it('reads x, y and z from columns 2 to 4 when column 1 counts up by 1', async () => {
    const { points, warnings } = await load([
      '1 500000.5 4100000.25 12.5',
      '2 500001.5 4100001.25 13.5',
      '3 500002.5 4100002.25 14.5',
      '4 500003.5 4100003.25 15.5',
    ].join('\n'));
    expect(points).toEqual([
      [500000.5, 4100000.25, 12.5],
      [500001.5, 4100001.25, 13.5],
      [500002.5, 4100002.25, 14.5],
      [500003.5, 4100003.25, 15.5],
    ]);
    expect(warnings).toContain(ID_WARNING);
  });

  it('accepts a count that starts at any whole number, in a CSV', async () => {
    const { points, warnings } = await load('1500,10.5,20.5,3.5\n1501,11.5,21.5,4.5\n1502,12.5,22.5,5.5\n');
    expect(points).toEqual([[10.5, 20.5, 3.5], [11.5, 21.5, 4.5], [12.5, 22.5, 5.5]]);
    expect(warnings).toContain(ID_WARNING);
  });

  it('reads id, x, y, z, intensity with xyz from columns 2 to 4 and leaves column 5 unread', async () => {
    const { cloud, points, warnings } = await load([
      '0 10.5 20.5 3.5 120',
      '1 11.5 21.5 4.5 130',
      '2 12.5 22.5 5.5 140',
    ].join('\n'));
    expect(points).toEqual([[10.5, 20.5, 3.5], [11.5, 21.5, 4.5], [12.5, 22.5, 5.5]]);
    expect(cloud.intensity).toBeUndefined();
    expect(cloud.colors).toBeUndefined();
    expect(warnings).toContain(ID_WARNING);
  });

  it('reads colour from columns 5 to 7 after an id column', async () => {
    const { cloud, points, warnings } = await load([
      '7 10.5 20.5 3.5 255 0 10',
      '8 11.5 21.5 4.5 0 255 20',
      '9 12.5 22.5 5.5 0 0 255',
    ].join('\n'));
    expect(points[0]).toEqual([10.5, 20.5, 3.5]);
    expect(Array.from(cloud.colors!.slice(0, 9))).toEqual([255, 0, 10, 0, 255, 20, 0, 0, 255]);
    expect(warnings).toContain(ID_WARNING);
  });

  it('reads no colour from six columns after an id column', async () => {
    const { cloud, points } = await load([
      '1 10.5 20.5 3.5 4 5',
      '2 11.5 21.5 4.5 4 5',
      '3 12.5 22.5 5.5 4 5',
    ].join('\n'));
    expect(points[0]).toEqual([10.5, 20.5, 3.5]);
    expect(cloud.colors).toBeUndefined();
  });

  it('detects the id under a header of names the reader does not know', async () => {
    const { points, warnings } = await load('_i _e _n _h\n1 10.5 20.5 3.5\n2 11.5 21.5 4.5\n3 12.5 22.5 5.5\n');
    expect(points[0]).toEqual([10.5, 20.5, 3.5]);
    expect(warnings).toContain(ID_WARNING);
    expect(warnings.some((w) => w.includes('Columns 1 to 3 were read as x, y and z'))).toBe(false);
  });

  it('leaves real x values in column 1 as x', async () => {
    const { points, warnings } = await load([
      '500000.5 4100000.25 12.5 7',
      '500001.5 4100001.25 13.5 8',
      '500002.5 4100002.25 14.5 9',
    ].join('\n'));
    expect(points[0]).toEqual([500000.5, 4100000.25, 12.5]);
    expect(warnings).not.toContain(ID_WARNING);
  });

  it('leaves whole numbers with a gap in column 1 as x', async () => {
    const { points, warnings } = await load('1 10.5 20.5 3.5\n2 11.5 21.5 4.5\n4 12.5 22.5 5.5\n');
    expect(points).toEqual([[1, 10.5, 20.5], [2, 11.5, 21.5], [4, 12.5, 22.5]]);
    expect(warnings).not.toContain(ID_WARNING);
  });

  it('leaves values written with a decimal point in column 1 as x', async () => {
    const { points, warnings } = await load('1.0 10.5 20.5 3.5\n2.0 11.5 21.5 4.5\n3.0 12.5 22.5 5.5\n');
    expect(points[0]).toEqual([1, 10.5, 20.5]);
    expect(warnings).not.toContain(ID_WARNING);
  });

  it('leaves a file of three columns unchanged', async () => {
    const { points, warnings } = await load('1 10.5 20.5\n2 11.5 21.5\n3 12.5 22.5\n');
    expect(points).toEqual([[1, 10.5, 20.5], [2, 11.5, 21.5], [3, 12.5, 22.5]]);
    expect(warnings).not.toContain(ID_WARNING);
  });

  it('needs at least three rows', async () => {
    const { points, warnings } = await load('1 10.5 20.5 3.5\n2 11.5 21.5 4.5\n');
    expect(points[0]).toEqual([1, 10.5, 20.5]);
    expect(warnings).not.toContain(ID_WARNING);
  });

  it('reads the whole file from columns 1 to 3 when the count breaks partway', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => `${i + 1} ${10 + i}.5 ${20 + i}.5 ${3 + i}.5`);
    rows.push('9000 99.5 98.5 97.5');
    const { points, warnings } = await load(rows.join('\n'));
    expect(points[0]).toEqual([1, 10.5, 20.5]);
    expect(points[1999]).toEqual([2000, 2009.5, 2019.5]);
    expect(points[2000]).toEqual([9000, 99.5, 98.5]);
    expect(warnings).not.toContain(ID_WARNING);
  });

  it('reads the whole file from columns 1 to 3 when a record is skipped', async () => {
    const { points, warnings } = await load('1 10.5 20.5 3.5\n2 11.5 abc 4.5\n3 12.5 22.5 5.5\n4 13.5 23.5 6.5\n');
    expect(points[0]).toEqual([1, 10.5, 20.5]);
    expect(warnings).not.toContain(ID_WARNING);
  });

  it('reads the whole file from columns 1 to 3 when a row has only three columns', async () => {
    const { points, warnings } = await load('1 10.5 20.5 3.5\n2 11.5 21.5\n3 12.5 22.5 5.5\n');
    expect(points[0]).toEqual([1, 10.5, 20.5]);
    expect(warnings).not.toContain(ID_WARNING);
  });

  it('leaves a header that names x, y and z as declared', async () => {
    const { points, warnings } = await load('x y z i\n1 10.5 20.5 3\n2 11.5 21.5 4\n3 12.5 22.5 5\n');
    expect(points[0]).toEqual([1, 10.5, 20.5]);
    expect(warnings).not.toContain(ID_WARNING);
  });
});
