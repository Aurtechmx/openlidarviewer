/**
 * loadXyzLeadingId.test.ts
 *
 * A point list read by position (no header, or a header the reader cannot
 * map) with at least four columns, whose first column is a whole number that
 * starts at 0 or 1 and counts up by 1 on every row of the file, has that
 * column read as a point id:
 * x, y and z come from columns 2 to 4, with a load warning. Any row that
 * breaks the count leaves the whole file read from columns 1 to 3. So does a
 * colour in columns 4 to 6 on every row, unless columns 5 to 7 hold one too.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

function xyzBuffer(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

const ID_WARNING = 'The first column starts at 0 or 1 and counts up by 1 on every row, so it was read as a point id; x, y and z come from columns 2 to 4. If the first column is x, add a first line that names the columns, such as "x y z intensity", and open the file again.';
const COLOUR_WARNING = 'The first column starts at 0 or 1 and counts up by 1 on every row, but columns 4 to 6 hold colour values on every row, so the file was read as x, y, z, red, green, blue. If the first column is a point id, add a first line that names the columns, such as "id x y z", and open the file again.';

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

  it('reads the id in a CSV', async () => {
    const { points, warnings } = await load('1,10.5,20.5,3.5\n2,11.5,21.5,4.5\n3,12.5,22.5,5.5\n');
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
      '1 10.5 20.5 3.5 255 0 10',
      '2 11.5 21.5 4.5 0 255 20',
      '3 12.5 22.5 5.5 0 0 255',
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

  it('reads six columns of x y z and byte colour from columns 1 to 6 when x counts up by 1', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => `${i} 5 ${100 + i / 10} 10 20 ${30 + i}`);
    const { cloud, points, warnings } = await load(rows.join('\n'));
    expect(points[0]).toEqual([0, 5, 100]);
    expect(points[11]).toEqual([11, 5, 101.1]);
    expect(Array.from(cloud.colors!.slice(0, 6))).toEqual([10, 20, 30, 10, 20, 31]);
    expect(warnings).toEqual([COLOUR_WARNING]);
  });

  it('reads the same six columns in a CSV whose lines end with a comma', async () => {
    const { cloud, points } = await load('1,5,100.5,10,20,30,\n2,5,100.6,11,21,31,\n3,5,100.7,12,22,255,\n');
    expect(points).toEqual([[1, 5, 100.5], [2, 5, 100.6], [3, 5, 100.7]]);
    expect(Array.from(cloud.colors!)).toEqual([10, 20, 30, 11, 21, 31, 12, 22, 255]);
  });

  it('reads byte colour written with a decimal point the same way', async () => {
    const { cloud, points } = await load('0 5 100.5 10.0 20.0 30.0\n1 5 100.6 10.0 20.0 30.0\n2 5 100.7 10.0 20.0 30.0\n');
    expect(points[2]).toEqual([2, 5, 100.7]);
    expect(Array.from(cloud.colors!.slice(0, 3))).toEqual([10, 20, 30]);
  });

  it('reads six columns of x y z and 0 to 1 colour from columns 1 to 6', async () => {
    const { cloud, points } = await load('0 5 100.5 0.2 0.4 1.0\n1 5 100.6 0.2 0.4 0\n2 5 100.7 0 0.4 1\n');
    expect(points[2]).toEqual([2, 5, 100.7]);
    expect(Array.from(cloud.colors!)).toEqual([51, 102, 255, 51, 102, 0, 0, 102, 255]);
  });

  it.each([
    ['above 255 in one row', '1 10 20 3 4 5\n2 11 21 4 4 5\n3 12 22 256 4 5\n', [12, 22, 256]],
    ['below 0 in one row', '1 10 20 3 4 5\n2 11 21 -4 4 5\n3 12 22 5 4 5\n', [12, 22, 5]],
    ['with a fraction above 1 in one row', '1 10 20 3 4 5\n2 11 21 4.5 4 5\n3 12 22 5 4 5\n', [12, 22, 5]],
    ['with an empty column 6 in one row', '1,10,20,3,4,5\n2,11,21,4,4,\n3,12,22,5,4,5\n', [12, 22, 5]],
  ])('reads a point id when columns 4 to 6 hold a value %s', async (_name, text, last) => {
    const { cloud, points, warnings } = await load(text);
    expect(points[2]).toEqual(last);
    expect(cloud.colors).toBeUndefined();
    expect(warnings).toEqual([ID_WARNING]);
  });

  it('reads a point id from seven columns that all hold byte values', async () => {
    const { cloud, points, warnings } = await load('0 5 100 10 20 30 40\n1 5 100 11 20 30 40\n2 5 100 12 20 30 40\n');
    expect(points).toEqual([[5, 100, 10], [5, 100, 11], [5, 100, 12]]);
    expect(Array.from(cloud.colors!.slice(0, 3))).toEqual([20, 30, 40]);
    expect(warnings).toEqual([ID_WARNING]);
  });

  it('reads four columns either way when a first line names them, as the warnings say', async () => {
    const rows = '0 0 100 0\n1 0 100.1 3\n2 0 100.2 6\n';
    const bare = await load(rows);
    expect(bare.points[1]).toEqual([0, 100.1, 3]);
    expect(bare.warnings).toEqual([ID_WARNING]);
    const named = await load(`x y z intensity\n${rows}`);
    expect(named.points[1]).toEqual([1, 0, 100.1]);
    expect(Array.from(named.cloud.intensity!)).toEqual([0, 3, 6]);
    expect(named.warnings).toEqual([]);
    const id = await load('id x y z\n1 10 20 3 4 5\n2 11 21 4 4 5\n3 12 22 5 4 5\n');
    expect(id.points[2]).toEqual([12, 22, 5]);
    expect(id.cloud.colors).toBeUndefined();
  });
});
