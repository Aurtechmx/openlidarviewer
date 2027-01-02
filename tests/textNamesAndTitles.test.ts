/**
 * Text point files whose column names stand in a comment, behind an empty first
 * name or under lines of title. The names are used, the load is refused, or a
 * load warning says that they were not used.
 */
import { describe, expect, it } from 'vitest';
import { decodeFullViaWorker } from '../src/io/loadFile';
import type { PointCloud } from '../src/model/PointCloud';

const open = (name: string, text: string): Promise<PointCloud> => decodeFullViaWorker(new TextEncoder().encode(text).buffer, name);
const points = (cloud: PointCloud): number[][] => Array.from({ length: cloud.pointCount }, (_, i) => {
  const at: [number, number, number] = [0, 0, 0];
  cloud.worldXYZ(i, at);
  return at;
});
const warnings = (cloud: PointCloud): string => cloud.metadata?.loadWarnings?.join(' | ') ?? '';
/** x 300 and y 5000, written with y first. */
const NORTH_FIRST = '5000 300 12\n5001 301 13\n';
const EAST_FIRST = [[300, 5000, 12], [301, 5001, 13]];
const SKIPPED = '1 record was skipped for an empty or unreadable x, y or z';

describe('a comment of names over records with another number of fields', () => {
  it.each([
    ['a delimiter at the end of each record', 'a.csv', '# y x z\n5000;300;12;\n5001;301;13;\n'],
    ['a point number the names leave out', 'a.xyz', '# y x z\n1 5000 300 12\n2 5001 301 13\n3 5002 302 14\n'],
  ])('is used with %s', async (_, name, text) => {
    expect(points(await open(name, text)).slice(0, 2)).toEqual(EAST_FIRST);
  });

  it.each([
    ['an unnamed last column', 'a.xyz', '# northing easting elevation\n5000 300 12 45\n5001 301 13 46\n', '(northing, easting, elevation) has 3 names but the first record has 4 fields'],
    ['tabs', 'a.txt', '# y\tx\tz\n5000\t300\t12\t45\n5001\t301\t13\t46\n', '(y, x, z) has 3 names but the first record has 4 fields'],
    ['a point number it names', 'a.xyz', '# id x y z\n101 300 5000 12 45\n107 301 5001 13 46\n', '(id, x, y, z) has 4 names but the first record has 5 fields'],
    ['X Y Z over an unnamed column', 'a.xyz', '// X Y Z\n300 5000 12 45\n301 5001 13 46\n', '(X, Y, Z) has 3 names but the first record has 4 fields'],
  ])('is reported with %s', async (_, name, text, said) => {
    expect(warnings(await open(name, text))).toContain(`${said}, so it was not used. Columns 1 to 3 were read as x, y and z.`);
  });

  it('does not move names that hold the point number one column on', async () => {
    const named = await open('a.csv', '# id,x,y,z\n1,300,5000,12,45\n2,301,5001,13,46\n3,302,5002,14,47\n');
    expect(points(named)).toEqual([...EAST_FIRST, [302, 5002, 14]]);
    const swapped = await open('a.csv', '# Point,Northing,Easting,Elevation\n1,5000,300,12,KERB\n2,5001,301,13,KERB\n3,5002,302,14,KERB\n');
    expect(points(swapped)).toEqual([...EAST_FIRST, [302, 5002, 14]]);
  });

  it.each([
    '# X Y Z coordinates in metres\n300 5000 12 45\n301 5001 13 46\n',
    '# x marks spot\n300 5000 12\n301 5001 13\n',
    '# Scan elevation survey\n300 5000 12\n301 5001 13\n',
    '//X Y Z\n300 5000 12 10 20 30\n301 5001 13 11 21 31\n',
  ])('says nothing for prose, or when every field is read: %j', async (text) => {
    const cloud = await open('a.xyz', text);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toBe('');
  });

  it('reads a list of columns with semicolons', async () => {
    expect(points(await open('a.csv', '# columns: y;x;z\n5000;300;12\n5001;301;13\n'))).toEqual(EAST_FIRST);
  });
});

describe('a semicolon table whose first name or first value is empty', () => {
  it.each([
    ['with gaps in the numbers', ['0', '5', '9']],
    ['with numbers in a row', ['1', '2', '3']],
  ])('reads x, y and z under ;x;y;z %s', async (_, index) => {
    const rows = index.map((n, i) => `${n};${300 + i};${5000 + i};${12 + i}`).join('\n');
    const cloud = await open('a.csv', `;x;y;z\n${rows}\n`);
    expect(points(cloud)).toEqual([...EAST_FIRST, [302, 5002, 14]]);
    expect(warnings(cloud)).toContain('starts with a semicolon. Its names were matched from column 2 on.');
  });

  it('takes the semicolon for a comment marker when the records have a field for each name', async () => {
    expect(points(await open('a.csv', ';y;x;z\n5000;300;12\n5001;301;13\n'))).toEqual(EAST_FIRST);
  });

  it.each([['under a header', 'x;y;z\n;2;3\n4;5;6\n', 2], ['with no header', ';2;3\n4;5;6\n', 1]])('counts a first record with an empty x %s', async (_, text, line) => {
    const cloud = await open('a.csv', text);
    expect(points(cloud)).toEqual([[4, 5, 6]]);
    expect(warnings(cloud)).toContain(`${SKIPPED} (line ${line}).`);
  });

  it('leaves a remark such as "; 12" alone', async () => {
    const cloud = await open('a.csv', '; 12\n1;2;3\n4;5;6\n');
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6]]);
    expect(warnings(cloud)).toBe('');
  });
});

describe('a comment of names that map no x, y and z', () => {
  const between = ['', '# exported by hand\n', 'Scan start\n', 'nan nan nan\n'];
  it.each(['# y_ft x_ft z_ft', '# lon northing z'])('%s is refused whatever line follows it', async (names) => {
    for (const line of between) await expect(open('a.xyz', `${names}\n${line}${NORTH_FIRST}`)).rejects.toThrow(/^The comment \([^)]*\) (names|pairs)/);
  });

  it('North, East, Elevation is refused in a header row and named in a comment', async () => {
    const rows = '5000,300,12\n5001,301,13\n';
    await expect(open('a.csv', `North,East,Elevation\n${rows}`)).rejects.toThrow('names Elevation but no x or y column');
    expect(warnings(await open('a.csv', `# North,East,Elevation\n${rows}`))).toMatch(/^The comment \(North, East, Elevation\) names Elevation but no x or y column\. .* Columns 1 to 3 were read as x, y and z\.$/);
  });

  it('north east up is reported', async () => {
    for (const line of between.slice(0, 2)) {
      expect(warnings(await open('a.xyz', `# north east up\n${line}${NORTH_FIRST}`))).toContain('(north, east, up) names no x, y or z column, so it was not used. Columns 1 to 3 were read as x, y and z. If that is wrong, name the columns x, y and z (or easting, northing, elevation).');
    }
  });

  it('names in place before another comment open with a warning', async () => {
    const cloud = await open('a.xyz', '# East North Elevation\n# exported by hand\n300 5000 12\n301 5001 13\n');
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toContain('names Elevation but no x or y column');
  });

  it('a list after rows of data is reported', async () => {
    for (const marker of ['', '# ', '% ']) {
      const cloud = await open('a.xyz', `300 5000 12\n${marker}north east up\n301 5001 13\n`);
      expect(points(cloud)).toEqual(EAST_FIRST);
      expect(warnings(cloud)).toContain('Line 2 lists columns (north, east, up) that are not read as x, y and z.');
    }
  });
});

describe('a list of columns that cannot be mapped, beside another comment', () => {
  const NUMBERED = '101 300 5000 12\n205 301 5001 13\n99 302 5002 14\n';
  const PROSE = [
    'x y z in feet', 'x y z coordinates', 'x y z coordinates in US survey feet', 'easting northing height in feet', 'Exported as x y z with point numbers',
    'z y x coordinates', 'North East corner', 'Station elevation', 'XYZ export', 'surveyed in the morning',
  ];
  const beside = (list: string, prose: string): string[] => [`# ${list}\n# ${prose}\n`, `# ${prose}\n# ${list}\n`, `# ${list}\n\n// ${prose}\n`, `# ${prose}\n# surveyed 2019\n# ${list}\n`];

  it.each(PROSE)('is refused as it is alone: %s', async (prose) => {
    for (const head of ['# id x_ft y_ft z_ft\n', ...beside('id x_ft y_ft z_ft', prose)]) await expect(open('a.xyz', `${head}${NUMBERED}`), head).rejects.toThrow(/^The comment \([^)]*\) names /);
    // East, north and up are not read, so they refuse the load in the last comment only, and not under one that names x, y and z.
    const named = /(x y z|easting northing height|z y x)/.test(prose);
    for (const list of ['point north east up', 'id east north up']) {
      for (const head of [`# ${list}\n`, ...beside(list, prose)]) {
        const said = open('a.xyz', `${head}${NUMBERED}`).then(warnings, (e: Error) => `refused: ${e.message}`);
        expect(await said, head).toContain(`The comment (${list.split(' ').join(', ')}) names no x, y or z column, and ${list.split(' ')[0]} is not a coordinate.`);
        if (head.endsWith(`# ${list}\n`) && (!named || head.startsWith(`# ${list}`))) expect(await said, head).toMatch(/^refused: /);
        if (named && !head.startsWith(`# ${list}`)) expect(await said, head).not.toMatch(/^refused: /);
      }
    }
    for (const head of beside('northing_ft easting_ft elevation_ft', prose)) await expect(open('a.xyz', `${head}${NORTH_FIRST}`), head).rejects.toThrow('with a unit (ft)');
    for (const head of beside('code x_ft y_ft z_ft quality', prose)) await expect(open('a.xyz', `${head}101 300 5000 12 4\n205 301 5001 13 4\n`), head).rejects.toThrow('with a unit (ft)');
  });

  it.each(PROSE)('is named in a warning when its names do not match the record: %s', async (prose) => {
    for (const head of beside('id x_ft y_ft z_ft', prose)) {
      const cloud = await open('a.xyz', `${head}${NUMBERED.replaceAll('\n', ' 7\n')}`);
      expect(warnings(cloud), head).toContain('The comment (id, x_ft, y_ft, z_ft) has 4 names but the first record has 5 fields, so it was not used. ');
    }
    for (const head of beside('north east up', prose)) {
      expect(warnings(await open('a.xyz', `${head}${NORTH_FIRST}`)), head).toContain('(north, east, up) names no x, y or z column, so it was not used. ');
    }
  });

  it('is refused over point numbers that count up when the prose has a word for each field', async () => {
    const counted = '1 300 5000 12\n2 301 5001 13\n3 302 5002 14\n';
    for (const head of beside('id x_ft y_ft z_ft', 'x y z coordinates')) await expect(open('a.xyz', `${head}${counted}`), head).rejects.toThrow('with a unit (ft)');
    const cloud = await open('a.xyz', `# id x_ft y_ft z_ft\n# x y z in feet\n${counted}`);
    expect(points(cloud)).toEqual([...EAST_FIRST, [302, 5002, 14]]);
    expect(warnings(cloud)).toContain('x_ft, y_ft and z_ft with a unit (ft)');
  });

  it('is refused under a line of title that names x and y', async () => {
    await expect(open('a.xyz', `# id x_ft y_ft z_ft\nProfile x y\n${NUMBERED}`)).rejects.toThrow('with a unit (ft)');
  });

  it('is named in a warning beside a line of title with a word for each field', async () => {
    for (const head of ['# id x_ft y_ft z_ft\nx y z coordinates\n', 'x y z coordinates\n# id x_ft y_ft z_ft\n']) {
      expect(warnings(await open('a.xyz', `${head}${NUMBERED}`)), head).toMatch(/^The comment \(id, x_ft, y_ft, z_ft\) names x_ft, y_ft and z_ft with a unit \(ft\).* The columns were read as the line \(x, y, z, coordinates\) names them\.$/);
    }
  });

  it('says nothing under a header row or a "# columns:" line', async () => {
    for (const head of ['# x_ft, y_ft, z_ft\nx,y,z\n', '# x_ft y_ft z_ft\n# columns: x y z\n', '# columns: x y z\n# x_ft y_ft z_ft\n', '# x_ft y_ft z_ft\nx y z\n']) {
      const cloud = await open('a.xyz', `${head}300,5000,12\n301,5001,13\n`);
      expect(points(cloud), head).toEqual(EAST_FIRST);
      expect(warnings(cloud), head).toBe('');
    }
  });

  it('says which comment the columns were read from', async () => {
    const cloud = await open('a.xyz', `# y x z coordinates\n# north east up\n5000 300 12 7\n5001 301 13 7\n`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toBe('The comment (north, east, up) has 3 names but the first record has 4 fields, so it was not used. The columns were read as the comment (y, x, z, coordinates) names them.');
  });

  it('is refused when its order is not the one the columns were read in', async () => {
    await expect(open('a.xyz', '# x_ft y_ft z_ft code\n# y x z coordinates\n300 5000 12 7\n301 5001 13 7\n')).rejects.toThrow('with a unit (ft)');
  });

  it('opens beside prose with names in place, as before any other comment', async () => {
    for (const text of ['# x_ft y_ft z_ft code\n# x y z coordinates\n300 5000 12 7\n301 5001 13 7\n', '# y_ft x_ft z_ft code\n# y x z quality\n5000 300 12 7\n5001 301 13 7\n']) {
      const cloud = await open('a.xyz', text);
      expect(points(cloud)).toEqual(EAST_FIRST);
      expect(warnings(cloud)).toMatch(/with a unit \(ft\).* names them\.$/);
    }
  });

  it('is refused alone although its names are in place, and named under a comment that names x, y and z', async () => {
    const rows = '300 5000 12 7\n301 5001 13 7\n';
    await expect(open('a.xyz', `# x_ft y_ft z_ft code\n${rows}`)).rejects.toThrow('with a unit (ft)');
    const cloud = await open('a.xyz', `# x y z in feet or so\n# x_ft y_ft z_ft code\n${rows}`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toContain('with a unit (ft)');
  });

  it.each([
    ['# x y z quality\n# x_ft y_ft z_ft quality\n'],
    ['# x_ft y_ft z_ft quality\n# x y z quality\n'],
  ])('is named in a warning when it agrees with the comment that gave the columns: %j', async (head) => {
    const cloud = await open('a.xyz', `${head}300 5000 12 7\n301 5001 13 8\n`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toContain('x_ft');
  });

  it('is named in one warning only', async () => {
    for (const head of ['# north east up\n', '# x y z in feet\n# north east up\n', '# north east up\n# x y z in feet\n# north east up\n']) {
      expect(warnings(await open('a.xyz', `${head}300 5000 12\n301 5001 13\n`)).match(/north, east, up/g), head).toHaveLength(1);
    }
  });

  it('is named in a warning beside a comment of names that gives the columns', async () => {
    for (const head of beside('x_ft y_ft z_ft', 'x y z')) {
      const cloud = await open('a.xyz', `${head}300 5000 12\n301 5001 13\n`);
      expect(points(cloud)).toEqual(EAST_FIRST);
      expect(warnings(cloud), head).toMatch(/^The comment \(x_ft, y_ft, z_ft\) names x_ft, y_ft and z_ft with a unit \(ft\).* The columns were read as the comment \(x, y, z\) names them\.$/);
    }
    for (const head of beside('id x_ft y_ft z_ft', 'x y z')) await expect(open('a.xyz', `${head}${NUMBERED}`), head).rejects.toThrow('with a unit (ft)');
  });

  it('does not hide or change a comment that names every column', async () => {
    for (const head of ['# y x z\n# Station elevation\n', '# Station elevation\n# y x z\n']) {
      const cloud = await open('a.xyz', `${head}${NORTH_FIRST}`);
      expect(points(cloud)).toEqual(EAST_FIRST);
      expect(warnings(cloud)).toBe('');
    }
  });
});

describe('a first record under a comment of names', () => {
  const rows = '4 5 6 floor\n7 8 9 roof\n';
  it('is read when a comma stands in its remark', async () => {
    const cloud = await open('a.xyz', `# x y z name\n1 2 3 wall,left\n${rows}`);
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
    expect(points(await open('a.xyz', `1 2 3 wall,left\n${rows}`))).toHaveLength(3);
  });

  it.each([
    ['# name x y z', 'Red Rock 1 2 3'], ['# name x y z', 'wall,left 1 2 3'], ['# name x y z', 'P1 1 2 nan'],
    ['# columns: name x y z', 'Red Rock 1 2 3'], ['# columns: name x y z', 'P1 1 2 nan'],
  ])('is counted when it cannot be read: %s, then %s', async (names, first) => {
    const cloud = await open('a.xyz', `${names}\n${first}\nfloor 4 5 6\nroof 7 8 9\n`);
    expect(points(cloud)).toEqual([[4, 5, 6], [7, 8, 9]]);
    expect(warnings(cloud)).toContain(`${SKIPPED} (line 2).`);
  });

  it('is not confused with a title that holds numbers', async () => {
    const cloud = await open('a.xyz', '# name x y z\nScan 12 of 40\nfloor 4 5 6\nroof 7 8 9\n');
    expect(points(cloud)).toHaveLength(2);
    expect(warnings(cloud)).toBe('');
  });
});

describe('a header row under lines of title', () => {
  it.each(['Site Alpha\n', 'Site Alpha\nSurvey\n', 'Site\nAlpha\nSurvey\n', 'Site Alpha\nSurvey of hall\n', 'Site Alpha,,\nSurvey,,\n'])('is read under %j', async (title) => {
    const cloud = await open('a.csv', `${title}northing,easting,elevation\n5000,300,12\n5001,301,13\n`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toBe('');
  });

  it('keeps a point number out of x', async () => {
    expect(points(await open('a.txt', 'Site Alpha\nSurvey\nid x y z\n101 300 5000 12\n102 301 5001 13\n'))).toEqual(EAST_FIRST);
  });

  it('is refused when it names x, y and z out of place and cannot be mapped', async () => {
    await expect(open('a.xyz', `Site Alpha\nSurvey\ny_ft x_ft z_ft\n${NORTH_FIRST}`)).rejects.toThrow('names y_ft, x_ft and z_ft with a unit');
  });

  it('says so when a first line of names has another number of fields', async () => {
    expect(warnings(await open('a.xyz', 'East North Up intensity\n300 5000 12 45 7\n'))).toContain('(East, North, Up, intensity) has 4 names but the first record has 5 fields, so it was not read as column names.');
  });
});

it.each(['txt', 'xyz', 'csv', 'pts'])('a .%s file whose lines end in a carriage return alone opens with every point', async (extension) => {
  for (const sep of [' ', '\t']) {
    const cloud = await open(`a.${extension}`, [[1, 2, 3], [4, 5, 6], [7, 8, 9]].map((row) => `${row.join(sep)}\r`).join(''));
    expect(points(cloud)).toEqual([[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
    expect(cloud.colors).toBeUndefined();
    expect(cloud.intensity).toBeUndefined();
  }
});
