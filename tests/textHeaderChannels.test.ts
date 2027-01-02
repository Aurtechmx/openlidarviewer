/** Text point files: the names a header or a comment gives, a first record that cannot be read, and the order an extension promises. */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFullViaWorker } from '../src/io/loadFile';
import { loadLas } from '../src/io/loadLas';
import type { PointCloud } from '../src/model/PointCloud';

const open = (name: string, text: string): Promise<PointCloud> => decodeFullViaWorker(new TextEncoder().encode(text).buffer, name);
const points = (cloud: PointCloud): number[][] => Array.from({ length: cloud.pointCount }, (_, i) => {
  const at: [number, number, number] = [0, 0, 0];
  cloud.worldXYZ(i, at);
  return at;
});
const warnings = (cloud: PointCloud): string => cloud.metadata?.loadWarnings?.join(' | ') ?? '';
const ROWS = '94 4 5 6\n95 7 8 9\n';

describe('a comment of names over a first record that cannot be read', () => {
  const firsts: readonly (readonly [string, string, string])[] = [
    ['a nan height', '99 1 2 nan\n', '1 record was skipped'],
    ['nan in every field', 'nan nan nan nan\n', '1 record was skipped'],
    ['an infinite coordinate', '99 inf 2 3\n', '1 record was skipped'],
    ['another comment, then a nan height', '# exported by hand\n99 1 2 nan\n', '1 record was skipped'],
    ['a point count', '2\n', ''],
    ['a title', 'Scan start\n', ''],
    ['a title as long as a record', 'Scan of hall two\n', ''],
    ['a title with numbers', 'Scan 12 of 40\n', ''],
  ];
  for (const extension of ['xyz', 'txt', 'csv', 'asc', 'xyzi']) {
    it.each(firsts)(`keeps the names in .${extension} after %s`, async (_, first, warning) => {
      const cloud = await open(`room.${extension}`, `# intensity x y z\n${first}${ROWS}`);
      expect(points(cloud)).toEqual([[4, 5, 6], [7, 8, 9]]);
      expect(Array.from(cloud.intensity!)).toEqual([94, 95]);
      if (warning) expect(warnings(cloud)).toContain(warning);
      else expect(warnings(cloud)).toBe('');
    });
  }

  it('does not read the time of a trajectory-style log as x', async () => {
    const cloud = await open('log.txt', '# time x y z qx qy qz qw\n1.5 nan nan nan 0 0 0 1\n2.5 4 5 6 0 0 0 1\n3.5 7 8 9 0 0 0 1\n');
    expect(points(cloud)).toEqual([[4, 5, 6], [7, 8, 9]]);
    expect(cloud.colors).toBeUndefined();
  });

  it('says when the names do not fit the first record', async () => {
    const cloud = await open('walls.xyz', '# name x y z\n1 2 3 wall\n4 5 6 floor\n');
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6]]);
    expect(warnings(cloud)).toContain('(name, x, y, z) does not fit the first record (line 2), so it was not used. Columns 1 to 3 were read as x, y and z.');
  });

  it('a header row after the comment wins', async () => {
    const cloud = await open('room.xyz', `# intensity x y z\nx y z intensity\n${ROWS}`);
    expect(points(cloud)).toEqual([[94, 4, 5], [95, 7, 8]]);
    expect(Array.from(cloud.intensity!)).toEqual([6, 9]);
  });
});

describe('a header in a file whose extension gives the order', () => {
  it.each(['X Y Z I', '# X Y Z I', '# columns: x y z i', 'X Y Z', '# X Y Z'])('keeps intensity under %s, also in a strict LAS 1.4', async (header) => {
    const cloud = await open('room.xyzi', `${header}\n1.125 2 3 45\n4.125 5 6 67`);
    expect(Array.from(cloud.intensity!)).toEqual([45, 67]);
    const result = convertCloud(cloud, { format: 'las14', lossPolicy: { strict: true } });
    expect(result.report.ok).toBe(true);
    const again = await loadLas(new Uint8Array(result.file!.bytes).buffer, 'las', 'room.las', 1, undefined, true);
    expect(Array.from(again.intensity!)).toEqual([45, 67]);
  });

  it.each([
    ['xyzirgb', 'X Y Z', '45 10 20 30'],
    ['xyzirgb', 'X Y Z I R G B', '45 10 20 30'],
    ['xyzrgbi', 'X Y Z', '10 20 30 45'],
    ['xyzrgbi', 'X Y Z R G B I', '10 20 30 45'],
    ['xyzirgb', 'X Y Z R G B I', '10 20 30 45'],
  ])('keeps colour and intensity apart in .%s under %s', async (extension, header, values) => {
    const cloud = await open(`room.${extension}`, `${header}\n1 2 3 ${values}`);
    expect(Array.from(cloud.intensity!)).toEqual([45]);
    expect(Array.from(cloud.colors!)).toEqual([10, 20, 30]);
  });

  it.each([
    ['xyzi', 'X Y Z time', '1 2 3 45', 'names no intensity column, so none was read'],
    ['xyzrgb', 'X Y Z nx ny nz', '1 2 3 0 0 1', 'names no red, green and blue column, so none was read'],
  ])('opens .%s by its header %s and says what it does not name', async (extension, header, row, said) => {
    const cloud = await open(`room.${extension}`, `${header}\n${row}`);
    expect(points(cloud)).toEqual([[1, 2, 3]]);
    expect(cloud.intensity).toBeUndefined();
    expect(cloud.colors).toBeUndefined();
    expect(warnings(cloud)).toContain(said);
  });

  it.each([['xyzi', 'X Y Z'], ['xyzi', '# X Y Z'], ['xyzi', '# columns: x y z'], ['xyzrgb', 'X Y Z'], ['xyzirgb', 'X Y Z']])('opens .%s with three columns under %s', async (extension, header) => {
    const cloud = await open(`room.${extension}`, `${header}\n1 2 3\n4 5 6\n`);
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6]]);
    expect(cloud.intensity).toBeUndefined();
    expect(cloud.colors).toBeUndefined();
  });

  it('reads the colour of a .xyzrgb row with one column more, and does not say it was left out', async () => {
    const cloud = await open('room.xyzrgb', 'X Y Z\n1 2 3 10 20 30 45\n4 5 6 11 21 31 46\n');
    expect(Array.from(cloud.colors!)).toEqual([10, 20, 30, 11, 21, 31]);
    expect(warnings(cloud)).toBe('The header has 3 names (X, Y, Z) but the first record has 7 fields. Columns 4 to 6 were read as red, green and blue.');
  });

  it('accepts a later plain X Y Z under a header with an order of its own', async () => {
    const cloud = await open('room.xyzirgb', 'X Y Z R G B I\n1 2 3 10 20 30 45\n# X Y Z\n4 5 6 11 21 31 46\n');
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6]]);
    expect(Array.from(cloud.colors!)).toEqual([10, 20, 30, 11, 21, 31]);
    expect(Array.from(cloud.intensity!)).toEqual([45, 46]);
  });

  it('marks an empty last value as missing and refuses a longer row', async () => {
    const cloud = await open('room.xyzi', '1,2,3,45\n4,5,6,');
    expect(warnings(cloud)).toContain('empty or nan intensity');
    await expect(open('room.xyzi', '1 2 3 45\n4 5 6 67 2')).rejects.toThrow(/expects 4/);
  });

  it.each(['I X Y Z', '# I X Y Z', '# columns: i x y z'])('refuses a later %s in another order', async (header) => {
    await expect(open('room.xyzi', `X Y Z I\n1 2 3 45\n${header}\n67 4 5 6`)).rejects.toThrow(/different order/);
  });

  it('accepts the same names again, other comments and a later plain X Y Z', async () => {
    const cloud = await open('room.xyzi', '# Start of run\nX Y Z I\n1 2 3 45\n# scanner moved\nX Y Z\n4 5 6 98');
    expect(Array.from(cloud.intensity!)).toEqual([45, 98]);
  });
});

it.each(['csv', 'xyz', 'txt'])('a lone I column in .%s is not taken for intensity, and the load says so', async (extension) => {
  const cloud = await open(`sample.${extension}`, 'x,y,z,i\n1,2,3,45\n4,5,6,67');
  expect(cloud.intensity).toBeUndefined();
  expect(warnings(cloud)).toContain('Column 4 (i) was not read. If it holds intensity, name it intensity.');
});

describe('a PTS file with a line of names', () => {
  it.each(['intensity x y z', '# y x z intensity', '//intensity x y z', '2\nintensity x y z'])('refuses %s, which is not the PTS order', async (names) => {
    await expect(open('room.pts', `${names}\n${ROWS}`)).rejects.toThrow(/names its columns .* but a PTS row of 4 values holds x, y, z, intensity/);
  });
  it('refuses intensity after colour', async () => {
    await expect(open('room.pts', 'x y z r g b intensity\n1 2 3 10 20 30 45\n')).rejects.toThrow(/holds x, y, z, intensity, r, g, b/);
  });
  it.each([['X Y Z Intensity R G B', '1 2 3 45 10 20 30'], ['X Y Z R G B', '1 2 3 10 20 30'], ['X Y Z', '1 2 3'], ['Plan x y z', '1 2 3 45 10 20 30']])('opens under %s', async (names, row) => {
    expect(points(await open('room.pts', `${names}\n${row}\n`))).toEqual([[1, 2, 3]]);
  });
  it.each(['# columns: y x z', '% y x z', 'Y[m] X[m] Z[m]', 'y_m x_m z_m', 'N E H', 'Latitude Longitude Height', '; north, east, up'])('refuses %s over three columns', async (names) => {
    await expect(open('room.pts', `${names}\n5000 300 12\n5001 301 13\n`)).rejects.toThrow(/names its columns .* but a PTS row of 3 values holds x, y, z\. Save it with the \.xyz extension/);
  });
  it.each(['y x z', 'Point x y z'])('refuses %s over four columns', async (names) => {
    await expect(open('room.pts', `${names}\n5000 300 12 45\n5001 301 13 46\n`)).rejects.toThrow(/but a PTS row of 4 values holds x, y, z, intensity/);
  });
  it('refuses names in another order after the first row', async () => {
    for (const marker of ['', '# ']) await expect(open('room.pts', `1 2 3\n${marker}y x z\n5 4 6\n`)).rejects.toThrow('names its columns y, x, z');
  });
  it.each(['# columns: x y z', '% x y z', 'Plan x y z', 'X[m] Y[m] Z[m]', 'E N H'])('reads four columns in the PTS order under %s', async (names) => {
    const cloud = await open('room.pts', `${names}\n300 5000 12 45\n301 5001 13 46\n`);
    expect(points(cloud)).toEqual([[300, 5000, 12], [301, 5001, 13]]);
    expect(Array.from(cloud.intensity!)).toEqual([45, 46]);
  });
  it('says so when the names do not match the row', async () => {
    const cloud = await open('room.pts', 'x y z time\n1 2 3 45\n4 5 6 46\n');
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6]]);
    expect(warnings(cloud)).toContain('The line of names (x, y, z, time) does not match a PTS row of 4 values. The columns were read as x, y, z, intensity.');
  });
  it('counts a record it cannot place', async () => {
    const cloud = await open('room.pts', 'nan 1 2 99\n4 5 6 94\n');
    expect(points(cloud)).toEqual([[4, 5, 6]]);
    expect(warnings(cloud)).toContain('1 record was skipped for an unreadable x, y or z.');
  });
  it.each([
    ['X Y Z Reflectance', '1 2 3 45'], ['# X Y Z Amplitude', '1 2 3 45'], ['x y z reflectivity', '1 2 3 45'], ['X Y Z Reflectance R G B', '1 2 3 45 10 20 30'],
  ])('reads %s as intensity and says nothing', async (names, row) => {
    const cloud = await open('room.pts', `${names}\n${row}\n`);
    expect(Array.from(cloud.intensity!)).toEqual([45]);
    expect(warnings(cloud)).toBe('');
  });
  it.each(['X Y Z R G B Reflectance', 'X Y Z R G B Amplitude'])('refuses %s, which puts intensity after colour', async (names) => {
    await expect(open('room.pts', `${names}\n1 2 3 10 20 30 45\n`)).rejects.toThrow(/holds x, y, z, intensity, r, g, b/);
  });
  it.each(['Site A 2023', 'Scan 1 of 3', 'Export 2023 of site', 'Building 12 2023', '12 Elm Street'])('takes the title %s for no record', async (title) => {
    const cloud = await open('room.pts', `${title}\n1 2 3 45\n4 5 6 46\n`);
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6]]);
    expect(warnings(cloud)).toBe('');
  });
  it.each(['1 bad 3 99', 'bad 2 3 99', '- 2 3 99', '1 bad bad 99', '1 bad 3', 'inf 2 3 99'])('counts the first record %s', async (record) => {
    for (const head of ['', 'Site A 2023\n', '# X Y Z Intensity\n']) {
      expect(warnings(await open('room.pts', `${head}${record}\n4 5 6 94\n7 8 9 95\n`)), head).toBe('1 record was skipped for an unreadable x, y or z.');
    }
  });
  it('counts a line of words with a number after the first record', async () => {
    expect(warnings(await open('room.pts', '1 2 3 45\nSite A 2023\n4 5 6 46\n'))).toBe('1 record was skipped for an unreadable x, y or z.');
  });
  it.each(['x y z in feet', 'Exported as x y z with no header'])('refuses names in another order when %s stands before or after them', async (prose) => {
    for (const head of [`# y x z\n# ${prose}\n`, `# ${prose}\n# y x z\n`, `${prose}\ny x z\n`]) {
      await expect(open('room.pts', `${head}5000 300 12\n5001 301 13\n`), head).rejects.toThrow('names its columns y, x, z');
    }
  });
  it('keeps to the last line of names when that is a full list in the PTS order', async () => {
    const cloud = await open('room.pts', '# y x z\n# x y z\n300 5000 12\n301 5001 13\n');
    expect(points(cloud)).toEqual([[300, 5000, 12], [301, 5001, 13]]);
    expect(warnings(cloud)).toBe('');
  });
});
