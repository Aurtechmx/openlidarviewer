/**
 * Comments above the rows of a text point file that list columns under axis
 * names this reader does not map, that head a table in the comments, that have
 * a label before the names, that are one row of a key of the columns, or that
 * are prose. Names that are not mapped give a load warning and refuse nothing;
 * prose changes nothing.
 */
import { describe, expect, it } from 'vitest';
import { decodeFullViaWorker } from '../src/io/loadFile';
import type { PointCloud } from '../src/model/PointCloud';

const open = (name: string, text: string): Promise<PointCloud> => decodeFullViaWorker(new TextEncoder().encode(text).buffer, name);
const warnings = (cloud: PointCloud): string[] => [...(cloud.metadata?.loadWarnings ?? [])];
const points = (cloud: PointCloud): number[][] => Array.from({ length: cloud.pointCount }, (_, i) => {
  const at: [number, number, number] = [0, 0, 0];
  cloud.worldXYZ(i, at);
  return at;
});
const ROWS = '300 5000 12\n301 5001 13\n';
const EAST_FIRST = [[300, 5000, 12], [301, 5001, 13]];
/** Point numbers that do not count up from 0 or 1. */
const NUMBERED = '101 300 5000 12\n205 301 5001 13\n99 302 5002 14\n';
const csv = (text: string): string => text.replace(/ /g, ',');
const NAME_AXES = 'Name the columns x, y and z (or easting, northing, elevation)';
const BY_POSITION = `Columns 1 to 3 were read as x, y and z. If that is wrong, n${NAME_AXES.slice(1)}.`;
const OR_REORDER = `${NAME_AXES}, or put x, y and z first with no column before them.`;
/** The end of the warning about a comment with another number of names. */
const COUNTED = 'so it was not used. Columns 1 to 3 were read as x, y and z. If that is wrong, write one name for each column.';
const TIMED = '400000.25 300 5000 12\n400000.5 301 5001 13\n400000.9 302 5002 14\n';
const first = (cloud: PointCloud): number[] => points(cloud)[0]!;

describe('a comment with two coordinate words that is not the last one', () => {
  it.each([
    ['a key of the columns', 'a.xyz', '# X = Easting\n# Y = Northing\n# Z = Elevation\n#\n', ROWS],
    ['a coordinate system before the names', 'a.xyz', '# UTM Easting Northing\n# exported 2023-01-05\n', ROWS],
    ['a height word that is not read', 'a.xyz', '# Easting Northing Depth\n# surveyed 2023-01-05\n', ROWS],
    ['degrees', 'a.xyz', '# WGS84 lat long\n# exported 2023-01-05\n', ROWS],
    ['a key of the columns with commas', 'a.csv', '# x,easting,m\n# y,northing,m\n# z,height,m\n# end\n', csv(ROWS)],
  ])('opens with a load warning: %s', async (_, name, head, rows) => {
    const cloud = await open(name, head + rows);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud).join(' | ')).toMatch(/^The comment \(.*\) names .* column\. .* Columns 1 to 3 were read as x, y and z\./);
  });

  it('is refused when it names three coordinates, or column words only', async () => {
    for (const head of ['# y_ft x_ft z_ft\n# exported by hand\n', '# Northing Easting Station\n# exported by hand\n']) {
      await expect(open('a.xyz', head + ROWS), head).rejects.toThrow(/^The comment \(/);
    }
  });

  it('opens with a load warning when they stand right behind a time or a point number', async () => {
    const rows = ROWS.trim().split('\n').map((row) => `${row} 7.5 8.5`).join('\n');
    for (const [name, list] of [['a.csv', 'timestamp, Easting, Northing, Depth, intensity'], ['a.csv', 'time,x,y,depth,i'], ['a.xyz', 'gpstime Easting Northing Depth intensity'], ['a.xyz', 'id x y depth code']] as const) {
      const cloud = await open(name, `# ${list}\n# exported by hand\n${name === 'a.csv' ? csv(rows) : rows}`);
      expect(points(cloud), list).toEqual(EAST_FIRST);
      expect(warnings(cloud).join(' | '), list).toMatch(/^The comment \(.*\) names (Easting and Northing|x and y) but no height column\. .* Columns 1 to 3 were read as x, y and z\.$/);
    }
    // Words of prose before two axes are no time and no point number.
    for (const prose of ['point x y marked twice', 'timber x beam here now']) {
      const cloud = await open('a.xyz', `# ${prose}\n# exported by hand\n${rows}`);
      expect(points(cloud), prose).toEqual(EAST_FIRST);
    }
  });

  it('opens with a load warning when all its names stand for one axis', async () => {
    for (const row of ['Z Elevation Height', 'X x_coord Easting']) {
      const cloud = await open('a.xyz', `# ${row}\n# exported by hand\n${ROWS}`);
      expect(points(cloud), row).toEqual(EAST_FIRST);
      expect(warnings(cloud).join(' | '), row).toMatch(/^The comment \(.*\) names [XZ] but no /);
    }
  });

  it('is not refused for a word that is not read', async () => {
    for (const list of ['id east north up', 'North East Elevation station']) {
      const cloud = await open('a.xyz', `# ${list}\n# exported by hand\n${NUMBERED}`);
      expect(warnings(cloud), list).toHaveLength(1);
      expect(warnings(cloud)[0], list).toContain(`The comment (${list.split(' ').join(', ')}) names`);
    }
    await expect(open('a.xyz', `# id east north up\n${NUMBERED}`)).rejects.toThrow('The comment (id, east, north, up) names no x, y or z column, and id is not a coordinate.');
  });

  it('opens with a load warning when its names stand in place and column 1 counts up', async () => {
    const cloud = await open('a.xyz', '# x_ft y_ft z_ft code\n# exported by hand\n0 5000.5 12.5 7\n1 5001.5 13.5 7\n2 5002.5 14.5 8\n');
    expect(first(cloud)).toEqual([0, 5000.5, 12.5]);
    expect(warnings(cloud)).toHaveLength(1);
  });

  it('is refused as the last comment', async () => {
    await expect(open('a.xyz', `# exported by hand\n# UTM Easting Northing\n${ROWS}`)).rejects.toThrow('The comment (UTM, Easting, Northing) names Easting and Northing but no height column. Name the height column z or elevation. If the comment does not list the columns, remove it.');
  });
});

describe('a comment that lists columns under axis names that are not read', () => {
  const after = ['', '# exported 2023-01-05\n', '# exported by hand\n#\n', 'Scan start\n'];

  it.each([
    ['a.csv', '# time,x_coord,y_coord,z_coord,intensity', '400000.25,300,5000,12,40\n400000.5,301,5001,13,41\n', 'time is not a coordinate'],
    ['a.csv', '# Time, X Coordinate, Y Coordinate, Z Coordinate', '400000.25, 300, 5000, 12\n400000.5, 301, 5001, 13\n', 'Time is not a coordinate'],
    ['a.xyz', '# timestamp x_local y_local z_local', '400000.25 300 5000 12\n400000.5 301 5001 13\n', 'timestamp is not a coordinate'],
    ['a.csv', '# gps_time,X_UTM,Y_UTM,Z_UTM', '400000.25,300,5000,12\n400000.5,301,5001,13\n', 'gps_time is not a coordinate'],
    ['a.xyz', '# id x_coord y_coord z_coord', NUMBERED, 'id is not a coordinate'],
    ['a.xyz', '// PointID posX posY posZ', NUMBERED, 'PointID is not a coordinate'],
    ['a.csv', '# time,Rechtswert,Hochwert,Hoehe', '400000.25,300,5000,12\n400000.5,301,5001,13\n', 'time is not a coordinate'],
    ['a.txt', '# Time\tX Coordinate\tY Coordinate\tZ Coordinate', '400000.25\t300\t5000\t12\n400000.5\t301\t5001\t13\n', 'Time is not a coordinate'],
  ])('is named when a time or a point number stands first: %s %s', async (name, list, rows, said) => {
    const shown = list.replace(/^\S+ /, '').split(name === 'a.xyz' ? ' ' : name === 'a.csv' ? /, ?/ : '\t').join(', ');
    for (const line of after) {
      const cloud = await open(name, `${list}\n${line}${rows}`);
      expect(first(cloud), line).toEqual(rows.split('\n')[0]!.split(/[\s,]+/).slice(0, 3).map(Number));
      expect(warnings(cloud), line).toEqual([`The comment (${shown}) names no x, y or z column, and ${said}. ${OR_REORDER} Columns 1 to 3 were read as x, y and z.`]);
    }
  });

  it('is named with a separator at its end, and with a figure about an axis behind the coordinates', async () => {
    const timed = '400000.25,300,5000,12\n400000.5,301,5001,13\n';
    for (const text of [`# time,x_coord,y_coord,z_coord,\n${timed}`, `# time,Rechtswert,Hochwert,Hoehe,x_offset\n${timed.replaceAll('\n', ',1\n')}`]) {
      expect(warnings(await open('a.csv', text)).join(' | '), text).toContain('time is not a coordinate');
    }
    for (const [list, end] of [['Rechtswert,Hochwert,Hoehe,', ''], ['Rechtswert,Hochwert,Hoehe,', ','], ['Rechtswert,Hochwert,Hoehe,x_offset', ',7']] as const) {
      const cloud = await open('a.csv', `# ${list}\n${csv(ROWS).replaceAll('\n', `${end}\n`)}`);
      expect(points(cloud), list).toEqual(EAST_FIRST);
      expect(warnings(cloud), list).toEqual([`The comment (${list.split(',').filter((n) => n !== '').join(', ')}) names no x, y or z column, so it was not used. ${BY_POSITION}`]);
    }
  });

  it('is refused or named under any number of comments that only may be lists', async () => {
    const others = Array.from({ length: 20 }, (_, i) => `# crew${String.fromCharCode(97 + i)},lead,team,hall\n`).join('');
    await expect(open('a.csv', `# id,x_ft,y_ft,z_ft\n${others}${csv(NUMBERED)}`)).rejects.toThrow('The comment (id, x_ft, y_ft, z_ft) names');
    expect(warnings(await open('a.csv', `# id,x_coord,y_coord,z_coord\n${others}${csv(NUMBERED)}`)).join(' | ')).toContain('The comment (id, x_coord, y_coord, z_coord) names');
  });

  it('is named when it leaves fewer than three names for x, y and z', async () => {
    const cloud = await open('a.csv', `# project,date,operator\n# Hall,2023-01-05,Smith\n${csv(ROWS)}`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toEqual([`The comment (project, date, operator) names no x, y or z column, and date is not a coordinate. ${OR_REORDER} Columns 1 to 3 were read as x, y and z.`]);
    expect(warnings(await open('a.csv', `# time,Rechtswert,Hochwert\n${csv(ROWS)}`)).join(' | ')).toContain('time is not a coordinate');
  });

  it('is named when it starts with a time or a point number, whatever its separator', async () => {
    const cloud = await open('a.txt', `# time, Rechtswert, Hochwert, Hoehe\n${TIMED}`);
    expect(first(cloud)).toEqual([400000.25, 300, 5000]);
    expect(warnings(cloud)).toEqual([`The comment (time, Rechtswert, Hochwert, Hoehe) names no x, y or z column, and time is not a coordinate. ${OR_REORDER} Columns 1 to 3 were read as x, y and z.`]);
    const track = TIMED.replaceAll('\n', ' 0 0 0 1\n');
    for (const list of ['timestamp tx ty tz qx qy qz qw', 'PointID tx ty tz qx qy qz qw', 'gps_time tx ty tz qx qy qz qw']) {
      for (const line of after) expect(warnings(await open('a.txt', `# ${list}\n${line}${track}`)).join(' | '), list).toContain(`The comment (${list.split(' ').join(', ')}) names no x, y or z column`);
      expect(warnings(await open('a.txt', `${track}# ${list}\n${track}`)).join(' | '), list).toContain('Line 4 lists columns');
    }
    for (const prose of ['time is in seconds', 'times are in UTC', 'point north of hall', 'index of all points']) {
      expect(warnings(await open('a.txt', `# ${prose}\n${TIMED}`)), prose).toEqual([]);
    }
  });

  it('is named when a time stands before x, y and z in brackets', async () => {
    expect(warnings(await open('a.xyz', `# time (x y z)\n${TIMED}`))).toEqual([`The comment (time, (x, y, z)) names y but no x or height column. ${NAME_AXES}. Columns 1 to 3 were read as x, y and z.`]);
  });

  it.each([
    ['a.csv', '# Y_UTM,X_UTM,Z_UTM', 'Y_UTM, X_UTM and Z_UTM'],
    ['a.xyz', '# Y_UTM X_UTM Z_UTM', 'Y_UTM, X_UTM and Z_UTM'],
    ['a.csv', '# Northing (Y),Easting (X),Elevation (Z)', 'Northing (Y), Easting (X) and Elevation (Z)'],
    ['a.csv', '# Northing (Y), Easting (X), Elevation (Z)', 'Northing (Y), Easting (X) and Elevation (Z)'],
    ['a.xyz', '% pos_y pos_x pos_z', 'pos_y, pos_x and pos_z'],
    ['a.xyz', '# utm_north utm_east height_msl', 'utm_north, utm_east and height_msl'],
    ['a.csv', '# lat_wgs84,lon_wgs84,ellipsoidal_height', 'lat_wgs84, lon_wgs84 and ellipsoidal_height'],
  ])('is named when its names show another order: %s %s', async (name, list, shown) => {
    const rows = '5000 300 12\n5001 301 13\n';
    for (const line of after) {
      const cloud = await open(name, `${list}\n${line}${name === 'a.csv' ? csv(rows) : rows}`);
      expect(first(cloud), line).toEqual([5000, 300, 12]);
      expect(warnings(cloud), line).toEqual([`The comment (${shown.replace(' and ', ', ')}) names no x, y or z column, so it was not used. ${BY_POSITION}`]);
    }
  });

  it.each([
    ['a.csv', '# x_coord,y_coord,z_coord'],
    ['a.xyz', '# X_UTM Y_UTM Z_UTM'],
    ['a.csv', '# Easting (X),Northing (Y),Elevation (Z)'],
    ['a.csv', '# Rechtswert,Hochwert,Hoehe'],
    ['a.xyz', '// posX posY posZ'],
  ])('is named in a load warning when x, y and z may stand first: %s %s', async (name, list) => {
    for (const line of after) {
      const cloud = await open(name, `${list}\n${line}${name === 'a.csv' ? csv(ROWS) : ROWS}`);
      expect(points(cloud)).toEqual(EAST_FIRST);
      const shown = list.replace(/^\S+ /, '').split(name === 'a.csv' ? ',' : ' ').join(', ');
      expect(warnings(cloud), line).toEqual([`The comment (${shown}) names no x, y or z column, so it was not used. ${BY_POSITION}`]);
    }
  });

  it('opens when x, y and z stand in place under a name that is read', async () => {
    const cloud = await open('a.csv', `# X_UTM,Y_UTM,Height\n${csv(ROWS)}`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toEqual([`The comment (X_UTM, Y_UTM, Height) names Height but no x or y column. ${NAME_AXES}. Columns 1 to 3 were read as x, y and z.`]);
    const last = await open('a.csv', `# exported by hand\n# Easting,Y_UTM,Z\n${csv(ROWS)}`);
    expect(points(last)).toEqual(EAST_FIRST);
    expect(warnings(last)).toEqual([`The comment (Easting, Y_UTM, Z) names Easting and Z but no y column. ${NAME_AXES}. Columns 1 to 3 were read as x, y and z.`]);
    await expect(open('a.csv', `# Easting,Z,Y_UTM\n${csv(ROWS)}`)).rejects.toThrow('The comment (Easting, Z, Y_UTM) names Easting and Z but no y column.');
  });

  it('keeps a file whose first column counts up', async () => {
    const counted = '1 300 5000 12\n2 301 5001 13\n3 302 5002 14\n';
    for (const list of ['id x_coord y_coord z_coord', 'Punkt X_UTM Y_UTM Z_UTM']) {
      const cloud = await open('a.xyz', `# ${list}\n${counted}`);
      expect(points(cloud), list).toEqual([...EAST_FIRST, [302, 5002, 14]]);
      expect(warnings(cloud).join(' | '), list).toContain(`The comment (${list.split(' ').join(', ')}) names `);
    }
    const swapped = await open('a.xyz', `# id Y_UTM X_UTM Z_UTM\n${counted}`);
    expect(points(swapped)).toEqual([...EAST_FIRST, [302, 5002, 14]]);
    expect(warnings(swapped).join(' | ')).toContain('The comment (id, Y_UTM, X_UTM, Z_UTM) names no x, y or z column, and id is not a coordinate.');
    // A unit that cannot be read is refused in the last comment as in a header row.
    await expect(open('a.xyz', `# id x_ft y_ft z_ft\n${counted}`)).rejects.toThrow('with a unit (ft)');
    await expect(open('a.xyz', `# id x_m y_m z_ft\n${counted}`)).rejects.toThrow('with different units (m, ft)');
  });

  it.each([
    ['a comment', '# x_coord y_coord z_coord intensity'], ['a comment with one name that is read', '# X_UTM Y_UTM Height code'],
    ['a header row', 'x_coord y_coord z_coord intensity'], ['a header row with a word that is not read', 'X_UTM Y_UTM Z_UTM value'], ['a header row with one name that is read', 'pos_x pos_y elevation quality'],
    ['a name for two axes', '# Y(East) X(North) Height code'],
  ])('keeps x in a column that counts up when the names put it there: %s', async (_, list) => {
    for (const [name, sep] of [['a.xyz', ' '], ['a.csv', ',']] as const) {
      for (const start of [0, 1]) {
        const rows = [0, 1, 2, 3].map((i) => [start + i, 5000.5 + i, 12.5 + i, 740 + i].join(sep)).join('\n');
        const cloud = await open(name, `${list.replace('# ', '#').replaceAll(' ', sep).replace('#', '# ')}\n${rows}\n`);
        expect(first(cloud), name).toEqual([start, 5000.5, 12.5]);
        expect(warnings(cloud), name).toHaveLength(1);
        expect(warnings(cloud)[0], name).toContain(list.replace('# ', '').split(' ').join(', ').slice(0, 12).split(',')[0]);
        expect(warnings(cloud)[0], name).not.toContain('point id');
      }
    }
  });

  it('is named beside a comment that names the columns when it names three axes', async () => {
    const cloud = await open('a.xyz', `# x y z\n# Y_UTM X_UTM Z_UTM\n${ROWS}`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toEqual(['The comment (Y_UTM, X_UTM, Z_UTM) names no x, y or z column, so it was not used. The columns were read as the comment (x, y, z) names them.']);
  });

  it('opens beside a comment that names the columns in the same order', async () => {
    const lists: [string, string, string][] = [
      ['PtNo Y_UTM X_UTM Height', '101 5000 300 12\n205 5001 301 13\n', 'pointid Y(m) X(m) Z(m)'],
      ['y_coord x_coord z_coord quality', '5000 300 12 7\n5001 301 13 8\n', 'y x z intensity'],
      ['X_UTM Northing Hoehe dist echo', '300 5000 12 7 1\n301 5001 13 8 1\n', 'x y z in metres'],
    ];
    for (const [list, rows, named] of lists) {
      for (const head of [`# ${list}\n# ${named}\n`, `# ${named}\n# ${list}\n`]) {
        const cloud = await open('a.xyz', head + rows);
        expect(points(cloud), head).toEqual(EAST_FIRST);
        expect(warnings(cloud).join(' | '), head).toContain(`The columns were read as the comment (${named.split(' ').join(', ')}) names them.`);
      }
    }
  });

  it('opens when a name holds the letter of its column and the word of another axis', async () => {
    for (const list of ['Northing(X),Easting(Y),H', 'Y (East),X (North),Height', 'Y (East), X (North), Height', 'East (Y),North (X),Height']) {
      const shown = list.split(/, ?/).join(', ');
      for (const line of after) {
        const cloud = await open('a.csv', `# ${list}\n${line}${csv(ROWS)}`);
        expect(points(cloud), list).toEqual(EAST_FIRST);
        expect(warnings(cloud), list).toEqual([`The comment (${shown}) names ${shown.split(', ')[2]} but no x or y column. ${NAME_AXES}. Columns 1 to 3 were read as x, y and z.`]);
      }
      const row = await open('a.csv', `${list}\n${csv(ROWS)}`);
      expect(points(row), list).toEqual(EAST_FIRST);
      expect(warnings(row), list).toHaveLength(1);
    }
    for (const [name, list] of [['a.xyz', '# Y(E) X(N) Z(H)'], ['a.xyz', '# Y_East X_North Z_Height'], ['a.csv', 'Y(East);X(North);Z(Height)'], ['a.csv', '# East (Y);North (X);Height (Z)'], ['a.csv', 'Y_Rechtswert;X_Hochwert;Z_Hoehe']] as const) {
      const cloud = await open(name, `${list}\n${list.includes(';') ? ROWS.replaceAll(' ', ';') : ROWS}`);
      expect(points(cloud), list).toEqual(EAST_FIRST);
      expect(warnings(cloud), list).toHaveLength(1);
      expect(warnings(cloud)[0], list).toContain(`names no x, y or z column`);
    }
  });

  it('keeps a header row of such names under a comment that names the columns', async () => {
    const cloud = await open('a.xyz', `# x y z\nX_UTM Y_UTM Z_UTM\n${ROWS}`);
    expect(points(cloud)).toEqual(EAST_FIRST);
  });

  it('is named as a header row that contradicts the comment the columns were read from', async () => {
    const rows = '101 300 5000 12 2\n205 301 5001 13 4\n';
    expect(warnings(await open('a.xyz', `# x y z in metres\nid X_UTM Y_UTM Z_UTM class\n${rows}`))).toEqual(['The line (id, X_UTM, Y_UTM, Z_UTM, class) names no x, y or z column, so it was not used. The columns were read as the comment (x, y, z, in, metres) names them.']);
    expect(warnings(await open('a.xyz', `id X_UTM Y_UTM Z_UTM class\n# x y z in metres\n${rows}`))).toEqual(['The line (id, X_UTM, Y_UTM, Z_UTM, class) names no x, y or z column, so it was not used. The columns were read as the comment (x, y, z, in, metres) names them.']);
    expect(warnings(await open('a.xyz', `# y x z in metres\nY_UTM X_UTM Z_UTM red class\n5000 300 12 10 2\n5001 301 13 11 4\n`))).toEqual([]);
  });

  it('is named in a load warning after rows of data', async () => {
    const cloud = await open('a.xyz', `300 5000 12\n# Y_UTM X_UTM Z_UTM\n301 5001 13\n`);
    expect(warnings(cloud).join(' | ')).toContain('Line 2 lists columns (Y_UTM, X_UTM, Z_UTM) that are not read as x, y and z.');
    expect(warnings(await open('a.csv', `${csv(NUMBERED)}# time,Rechtswert,Hochwert,Hoehe\n205,301,5001,13\n`)).join(' | ')).toContain('Line 4 lists columns (time, Rechtswert, Hochwert, Hoehe) that are not read as x, y and z.');
    for (const prose of ['merged scan_x with scan_y', 'merged scan_x scan_y again', 'points (x y z)', 'checked by hand']) expect(warnings(await open('a.xyz', `300 5000 12\n# ${prose}\n301 5001 13\n`)), prose).toEqual([]);
  });

  it('is named as a header row after rows of data', async () => {
    expect(warnings(await open('a.xyz', `300 5000 12\nY_UTM X_UTM Z_UTM\n301 5001 13\n`)).join(' | ')).toContain('Line 2 lists columns (Y_UTM, X_UTM, Z_UTM) that are not read as x, y and z.');
  });

  it('leaves the rule of the last comment as it is', async () => {
    for (const above of ['X_UTM Y_UTM Z_UTM echo dist', 'crew,lead,team,hall,day']) {
      await expect(open('a.xyz', `# ${above}\n# Punkt Easting Northing Depth Echo\n300 5000 12 7 1\n`), above).rejects.toThrow('The comment (Punkt, Easting, Northing, Depth, Echo) names Easting and Northing but no height column.');
    }
  });

  it('is named as a header row too, and a header row keeps the refusals it had', async () => {
    const swapped = `The header (Y_UTM, X_UTM, Z_UTM) names no x, y or z column. ${BY_POSITION}`;
    expect(warnings(await open('a.csv', `Y_UTM,X_UTM,Z_UTM\n${csv(ROWS)}`))).toEqual([swapped]);
    expect(warnings(await open('a.xyz', `Y_UTM X_UTM Z_UTM\n${ROWS}`))).toEqual([`The first line (Y_UTM X_UTM Z_UTM) names no x, y or z column and was read as a title. ${BY_POSITION}`]);
    expect(warnings(await open('a.xyz', `time x_coord y_coord z_coord\n${TIMED}`))).toEqual([`The first line (time x_coord y_coord z_coord) names no x, y or z column and was read as a title. ${BY_POSITION}`]);
    expect(warnings(await open('a.csv', `X_UTM,Y_UTM,Z_UTM\n${csv(ROWS)}`))).toEqual([`The header (X_UTM, Y_UTM, Z_UTM) names no x, y or z column. ${BY_POSITION}`]);
    await expect(open('a.csv', `time,x_coord,y_coord,z_coord\n${csv(TIMED)}`)).rejects.toThrow('time is not a coordinate');
    await expect(open('a.xyz', `id x_ft y_ft z_ft\n${NUMBERED}`)).rejects.toThrow('with a unit (ft)');
  });
});

describe('a comment whose parts hold values', () => {
  const VALUES: [string, string][] = [
    ['a.xyz', '# ref_lat=52.5163 ref_lon=13.3777 ref_alt=34.0'], ['a.csv', '# ref_lat = 52.5163, ref_lon = 13.3777, ref_alt = 34.0'],
    ['a.xyz', '// ref_lat:52.5163 ref_lon:13.3777 ref_alt:34.0'], ['a.xyz', '# base_lat=35.1 base_lon=139.1 base_height=12.3'],
    ['a.csv', "# {'ref_lat': 35.1, 'ref_lon': 139.1, 'ref_alt': 12.3}"], ['a.csv', '# scanner=A4,operator=Smith,date=2023-01-05'],
    ['a.csv', '# crs=EPSG:25833,units=m,count=120000'], ['a.csv', '# lat=35.1,lon=139.1,alt=12.3'], ['a.csv', '# float,float,float'],
    ['a.csv', '# GEOGCS["WGS 84",AXIS["Easting",EAST],AXIS["Northing",NORTH]]'], ['a.csv', '# PROJCS["local",UNIT["metre"]],AXIS["x",EAST],AXIS["y",NORTH],AXIS["z",UP]'],
  ];
  it.each(VALUES)('opens without a word: %s %s', async (name, line) => {
    const rows = name === 'a.csv' ? csv(ROWS) : ROWS;
    for (const text of [`${line}\n${rows}`, `${line}\n# exported by hand\n${rows}`, `${rows}${line.replace('//', '#')}\n${rows}`]) {
      const cloud = await open(name, text);
      expect(points(cloud).slice(0, 2), text).toEqual(EAST_FIRST);
      expect(warnings(cloud), text).toEqual([]);
    }
  });

  it('opens as a first line with no marker', async () => {
    const cloud = await open('a.xyz', `ref_lat=52.5163 ref_lon=13.3777 ref_alt=34.0\n${ROWS}`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toHaveLength(1);
  });
});

describe('a comment of words that are no axes', () => {
  it.each([
    ['project,client,date,operator,scanner,site', '300,5000,12,1,2,3\n301,5001,13,1,2,3\n'], ['Projekt;Name;Datum;Ort', '300;5000;12;40\n301;5001;13;41\n'],
    ['time,operator,site', csv(ROWS)], ['class,ground,building,tree', '300,5000,12,2\n301,5001,13,2\n'], ['scan_name,scanner_x,scanner_y,scanner_z', '300,5000,12,2\n301,5001,13,2\n'],
    ['date,crew,hall', csv(ROWS)],
  ])('opens by position with one load warning: %s', async (list, rows) => {
    for (const line of ['', '# exported by hand\n', '# Hall,Smith,2023-01-05,Madrid\n']) {
      const cloud = await open('a.csv', `# ${list}\n${line}${rows}`);
      expect(points(cloud), line).toEqual(EAST_FIRST);
      expect(warnings(cloud), line).toHaveLength(1);
      expect(warnings(cloud)[0], line).toContain(`The comment (${list.split(/[,;]/).join(', ')}) names no x, y or z column`);
    }
  });
});

describe('a comment that heads a table in the comments', () => {
  const heads = (names: string): string => `The comment (${names}) heads a table in the comments, so it was not used. ${BY_POSITION}`;
  const FOUR = '300 5000 12 40\n301 5001 13 40\n303 5002 14 40\n';

  it.each([
    ['classes', 'class,description,count,percent', ['2,ground,1000,66.7', '6,building,500,33.3'], csv(FOUR)],
    ['project data', 'project,operator,count,site', ['Hall,Smith,3,Madrid'], csv(FOUR)],
    ['semicolons', 'Projekt;Name;Nummer;Ort', ['Halle;Meier;12;Bonn'], FOUR.replaceAll(' ', ';')],
    ['scanner positions', 'scan_name,scanner_x,scanner_y,scanner_z', ['S1,300.1,5000.2,12.3'], csv(FOUR)],
    ['stations with x, y and z', 'station,x,y,z', ['S1,300.1,5000.2,12.3', 'S2,310.1,5010.2,12.3'], csv(FOUR)],
    ['one station', 'name,x,y,z', ['Base,300.1,5000.2,12.3'], csv(FOUR)],
    ['a unit that is not read', 'station,x_ft,y_ft,z_ft', ['S1,984.3,16404.2,39.4'], csv(FOUR)],
    ['spaces after the commas', 'station, x, y, z', ['S1, 300.1, 5000.2, 12.3'], csv(FOUR)],
  ])('declares nothing: %s', async (_, names, rows, data) => {
    for (const between of ['', '# end of the table\n']) {
      const cloud = await open('a.csv', `# ${names}\n${rows.map((row) => `# ${row}\n`).join('')}${between}${data}`);
      expect(first(cloud)).toEqual([300, 5000, 12]);
      expect(warnings(cloud)).toEqual([heads(names.split(/[,;] ?/).join(', '))]);
    }
  });

  it('declares nothing between spaces when a label has a number in it or the table has two rows', async () => {
    for (const rows of ['# S1 300.1 5000.2 12.3\n', '# S1: 300.1 5000.2 12.3\n', '# north 300.1 5000.2 12.3\n# south 310.1 5010.2 12.3\n']) {
      const cloud = await open('a.xyz', `# station x y z\n${rows}${FOUR}`);
      expect(first(cloud), rows).toEqual([300, 5000, 12]);
      expect(warnings(cloud), rows).toEqual([heads('station, x, y, z')]);
    }
    const labelled = await open('a.xyz', `# x y z label\n# 300.1 5000.2 12.3 north\n${FOUR}`);
    expect(first(labelled)).toEqual([300, 5000, 12]);
    expect(warnings(labelled)).toEqual([heads('x, y, z, label')]);
  });

  it('is told from the records by the number of its values', async () => {
    const six = '300,5000,12,1,2,3\n301,5001,13,1,2,3\n303,5002,14,1,2,3\n';
    const cloud = await open('a.csv', `# Control points\n# id,x,y,z\n# 1,300.1,5000.2,12.3\n${six}`);
    expect(first(cloud)).toEqual([300, 5000, 12]);
    expect([...cloud.colors!.slice(0, 3)]).toEqual([1, 2, 3]);
    expect(warnings(cloud)).toEqual([heads('id, x, y, z')]);
  });

  it('leaves another comment of names in force, with a label or without', async () => {
    for (const [head, heading] of [
      ['# Header: see below\n# target, x, y, z\n# S1, 455.6, 121.3, 120.7\n# Fields: x,y,z,intensity\n', 'target, x, y, z'],
      ['# x,y,z,intensity\n# id,x,y,z\n# 1,455.6,121.3,120.7\n', 'id, x, y, z'],
      ['# name,easting,northing,height,r,g,b\n# hall,682.6,533.8,918.5,77,27,71\n# Header: x,y,z,intensity\n', 'name, easting, northing, height, r, g, b'],
    ] as const) {
      const cloud = await open('a.csv', head + csv(FOUR));
      expect(first(cloud), head).toEqual([300, 5000, 12]);
      expect([...cloud.intensity!], head).toEqual([40, 40, 40]);
      expect(warnings(cloud), head).toEqual([`The comment (${heading}) heads a table in the comments, so it was not used. The columns were read as the comment (x, y, z, intensity) names them.`]);
    }
    for (const line of ['x,y,z,intensity', '# columns: x y z intensity']) {
      expect(warnings(await open('a.csv', `# id,x,y,z\n# S1,455.6,121.3,120.7\n${line}\n${csv(FOUR)}`)), line).toEqual([]);
    }
    const data = '101,300,5000,12\n105,301,5001,13\n';
    for (const head of ['# id,x,y,z\n# station,x,y,z\n# S1,300.1,5000.2,12.3\n', '# station,x,y,z\n# S1,300.1,5000.2,12.3\n# id,x,y,z\n', '# id,x,y,z\n# class,name,count,percent\n# 2,ground,1000,66.7\n']) {
      const cloud = await open('a.csv', head + data);
      expect(points(cloud), head).toEqual(EAST_FIRST);
    }
  });

  it('is followed when a value below it can be a record, with a load warning', async () => {
    const followed = (names: string): string => `The columns were read as the comment (${names}) names them, and a comment under it holds a value for each name. If the two are a table of their own, add a header row that names the columns.`;
    const data = '101,300,5000,12\n105,301,5001,13\n';
    const cloud = await open('a.csv', `# id,x,y,z\n# 99,299,4999,11\n${data}`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toEqual([followed('id, x, y, z')]);
    for (const line of ['exported 2023 01 05', 'offset 300000.0 5000000.0 0.0']) {
      const spaced = await open('a.xyz', `# id x y z\n# ${line}\n${data.replaceAll(',', ' ')}`);
      expect(points(spaced), line).toEqual(EAST_FIRST);
      expect(warnings(spaced), line).toEqual([followed('id, x, y, z')]);
    }
    const offset = await open('a.csv', `# id,x,y,z\n# offset,300000.0,5000000.0,0.0\n${data}`);
    expect(points(offset)).toEqual(EAST_FIRST);
  });

  it('is followed without a word when nothing under it is a value of x, y and z', async () => {
    for (const line of ['Scan 12 of 40', 'surveyed on 5 May', 'seconds m m m']) {
      const cloud = await open('a.xyz', `# id x y z\n# ${line}\n101 300 5000 12\n105 301 5001 13\n`);
      expect(points(cloud), line).toEqual(EAST_FIRST);
      expect(warnings(cloud), line).toEqual([]);
    }
    const label = await open('a.csv', '# name,x,y,z\n# P0,299,4999,11\nP1,300,5000,12\nP2,301,5001,13\n');
    expect(points(label)).toEqual(EAST_FIRST);
  });

  it('is not used above a header row with a name for each field', async () => {
    for (const row of ['pos_x pos_y pos_z value', 'X_UTM Y_UTM Height value', 'east north up value', '_e _n _h _v']) {
      for (const [name, sep] of [['a.xyz', ' '], ['a.csv', ',']] as const) {
        const cloud = await open(name, `# id x y z\n# 767.1 709 90 943\n${row}\n${FOUR}`.replaceAll(/(?<!#) /g, sep));
        expect(first(cloud), row).toEqual([300, 5000, 12]);
        expect(warnings(cloud)[0], row).toBe(heads('id, x, y, z'));
        expect(warnings(cloud), row).toHaveLength(2);
      }
    }
  });

  it('is not used with more names than the first record has fields', async () => {
    for (const row of ['# 1,300.1,5000.2,12.3\n', '']) {
      const cloud = await open('a.csv', `# id,x,y,z\n${row}${csv(ROWS)}`);
      expect(points(cloud), row).toEqual(EAST_FIRST);
      expect(warnings(cloud), row).toEqual([row ? heads('id, x, y, z') : `The comment (id, x, y, z) has 4 names but the first record has 3 fields, ${COUNTED}`]);
    }
  });
});

describe('a label before the names in a comment', () => {
  const LABELS = ['# Fields: ', '# Format: ', '# Header: ', '# Names: ', '# Column names: ', '# Data format: ', '// Columns: ', '% Format: ', '; Fields: ', '# Columns ', '# Coordinates ', '# Fields are ', '# Format is ', '# Order is '];

  it.each(LABELS)('is taken off: %s', async (label) => {
    const timed = await open('a.xyz', `${label}time x y z\n${TIMED}`);
    expect(points(timed)).toEqual([...EAST_FIRST, [302, 5002, 14]]);
    expect(warnings(timed)).toEqual([]);
    const short = await open('a.xyz', `${label}X Y Z\n300 5000 12 40\n301 5001 13 40\n303 5002 14 40\n`);
    expect(first(short)).toEqual([300, 5000, 12]);
    expect(warnings(short)).toEqual([`The comment (X, Y, Z) has 3 names but the first record has 4 fields, ${COUNTED}`]);
    const colour = await open('a.xyz', `${label}X Y Z Intensity R G B\n300 5000 12 90 10 20 30\n301 5001 13 91 11 21 31\n`);
    expect([...colour.colors!.slice(0, 3)]).toEqual([10, 20, 30]);
    expect([...colour.intensity!]).toEqual([90, 91]);
    const swapped = await open('a.csv', `${label}northing, easting, elevation\n# exported by hand\n5000,300,12\n5001,301,13\n`);
    expect(points(swapped)).toEqual(EAST_FIRST);
  });

  it('leaves names that are not mapped to the rules of any other comment', async () => {
    expect(warnings(await open('a.csv', `# Fields: time,x_coord,y_coord,z_coord\n${csv(TIMED)}`)).join(' | ')).toContain('The comment (time, x_coord, y_coord, z_coord) names no x, y or z column, and time is not a coordinate.');
    await expect(open('a.xyz', `# Fields: id x_ft y_ft z_ft\n${NUMBERED}`)).rejects.toThrow('The comment (id, x_ft, y_ft, z_ft) names x_ft, y_ft and z_ft with a unit (ft).');
    const inPlace = await open('a.xyz', `# Format: x_ft y_ft z_ft\n${ROWS}`);
    expect(points(inPlace)).toEqual(EAST_FIRST);
    expect(warnings(inPlace)).toHaveLength(1);
  });

  it('is left alone when no list of columns follows it', async () => {
    for (const line of ['# Format: binary little endian', '# Header: three lines long', '# Coordinates: WGS 84', '# Coordinates are in metres', '# Coordinates given by hand', '# Order of the points', '# Names: see below', '# Coordinates: x y z in metres', '# Coordinate system: x y', '# Name: x y']) {
      for (const rows of [ROWS, '300 5000 12 10 20 30\n301 5001 13 11 21 31\n']) {
        const cloud = await open('a.xyz', `${line}\n${rows}`);
        expect(points(cloud), line).toEqual(EAST_FIRST);
        expect(warnings(cloud), line).toEqual([]);
        expect(cloud.colors !== undefined, line).toBe(rows !== ROWS);
      }
    }
  });

  it('does not refuse a file for a shorter list beside one with a name for each field', async () => {
    const numbered = '101,300,5000,12\n105,301,5001,13\n';
    for (const head of ['# Coordinates: x,y,z\n# id,x,y,z\n', '# id,x,y,z\n# Header: x,y,z\n', '# id,x,y,z\n# x,y,z\n']) {
      const cloud = await open('a.csv', head + numbered);
      expect(points(cloud), head).toEqual(EAST_FIRST);
      expect(warnings(cloud), head).toEqual(['The comment (x, y, z) has 3 names but the first record has 4 fields, so it was not used. The columns were read as the comment (id, x, y, z) names them.']);
    }
    await expect(open('a.csv', `# x,y,z\n# y,x,z\n${numbered}`)).rejects.toThrow('Lines 1 and 2 name the columns in two different ways ("x,y,z" and "y,x,z")');
    await expect(open('a.csv', `# columns: id x y z\n# x,y,z,code\n${numbered}`)).rejects.toThrow('Lines 1 and 2 name the columns in two different ways');
    await expect(open('a.csv', `# columns: id x y z\n# columns: x y z id\n${numbered}`)).rejects.toThrow('Lines 1 and 2 name the columns in two different ways');
    // A first record with no x leaves the rule as it is.
    await expect(open('a.csv', `# id,x,y,z\n# x,y,z,id\n100,nan,5000,12\n${numbered}`)).rejects.toThrow('Lines 1 and 2 name the columns in two different ways');
    await expect(open('a.xyz', `# y x z\n# x y z\n${numbered.replaceAll(',', ' ')}`)).rejects.toThrow('Lines 1 and 2 name the columns in two different ways');
    const header = await open('a.csv', `# x,y,z,id\n# id,x,y,z\nid,x,y,z\n${numbered}`);
    expect(points(header)).toEqual(EAST_FIRST);
    expect(warnings(header)).toEqual([]);
  });

  it('does not refuse a file for a list that leaves columns of another comment out', async () => {
    const rows = '300 5000 12 40\n301 5001 13 41\n';
    for (const head of ['# Coordinates: x y z\n# x y z intensity\n', '# x y z intensity\n# Coordinates: x y z\n', '# Coordinates: x y z\n# Fields: x y z intensity\n', '# Fields: x y z\n# columns: x y z intensity\n']) {
      const cloud = await open('a.xyz', head + rows);
      expect(points(cloud), head).toEqual(EAST_FIRST);
      expect([...cloud.intensity!], head).toEqual([40, 41]);
    }
    await expect(open('a.xyz', `# Order: y x z i\n# x y z intensity\n${rows}`)).rejects.toThrow('name the columns in two different ways');
  });

  it('is taken off after rows of data too', async () => {
    await expect(open('a.xyz', `${ROWS}# Fields: y x z\n5002 302 14\n`)).rejects.toThrow('Line 3 names the columns in a different order');
    expect(warnings(await open('a.xyz', `${ROWS}# Format: Y_UTM X_UTM Z_UTM\n302 5002 14\n`)).join(' | ')).toContain('Line 3 lists columns (Y_UTM, X_UTM, Z_UTM)');
  });
});

describe('a comment of prose with one word or one part for each column', () => {
  const WORDS = [
    'exported by hand', 'Scanned on Monday morning', 'surveyed 5 January 2023', 'created 2023-01-05 12:30', 'Jan 5 2023 morning',
    'WGS 84 / UTM zone 33N', 'ETRS89 / UTM zone 33N', 'NAD83(2011) State Plane', 'EPSG:25833 DHHN2016 metres', 'local site grid', 'Gauss-Krueger zone three',
    'terrestrial scanner P40', 'Riverside project phase two', 'Hall_A north wing', 'long-range mobile scan', 'X-ray survey lab', 'Z-up right-handed system', 'Y-up system metres', 'X-right Y-forward Z-up',
    'units in metres', 'heights in US feet', 'all values are metres', 'angles in degrees', 'ellipsoidal heights in metres',
    'total 120000 points', 'point count unknown', 'decimated to 5 cm', 'every tenth point',
    'scan_x.las scan_y.las merged', 'source file site_scan_x.laz', 'tile x_512 y_1024', 'tile_x12 tile_y34 merged', 'x_min x_max y_min y_max z_min z_max',
    'points (x y z)', '(x y z) in metres', '(x y z)', 'UTM (Easting Northing Height)', 'swap x_local with y_local', 'rotated about x_axis y_axis',
    'x_offset y_offset z_offset', 'min_x min_y min_z', 'xmin ymin xmax ymax', 'sigma_y sigma_x sigma_z', 'normal_x normal_y normal_z', 'Station setup seven', 'cleaned with statistical filter', 'copyright survey office', 'do not edit this file', 'vertical datum is unknown',
  ];
  const PARTS = [
    'Scanned by A. Smith, Madrid, Spain', 'Madrid, Spain, Europe', 'metres, degrees, local grid', 'hall B, level 2, north wing', 'North wing, East wing, Hall',
    'scan1.laz, scan2.laz, scan3.laz', 'scan_x.las,scan_y.las,scan_z.las', 'WGS 84, UTM zone 33N, metres', 'Height of tripod, height of target, hall', '5 January 2023, morning, sunny', 'Site Alpha,,',
    'points (x, y, z)', '(x, y, z) in metres', '(x,y,z)', 'Latitude of base, longitude of base, height of base', 'Y axis north, X axis east, Z axis up', 'xmin,ymin,zmin', 'indoor, colour, tripod',
  ];

  it.each(WORDS)('opens without a word: %s', async (prose) => {
    const count = Math.max(3, prose.split(' ').length);
    const rows = ROWS.trim().split('\n').map((row) => [...row.split(' '), ...Array.from({ length: count - 3 }, () => '7.5')].join(' ')).join('\n');
    for (const head of [`# ${prose}\n`, `# ${prose}\n# checked\n`, `// ${prose}\n`]) {
      const cloud = await open('a.xyz', `${head}${rows}\n`);
      expect(points(cloud), head).toEqual(EAST_FIRST);
      expect(warnings(cloud), head).toEqual([]);
    }
  });

  it.each(['metres, cm, mm, feet', 'hall B, level 2, north wing, roof', 'Scanned by A. Smith, Madrid, Spain, Europe'])('opens without a word over records with a space behind the comma: %s', async (prose) => {
    const cloud = await open('a.csv', `# ${prose}\n300, 5000, 12, 7.5\n301, 5001, 13, 7.5\n`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toEqual([]);
  });

  it.each(PARTS)('opens without a word between commas: %s', async (prose) => {
    for (const head of [`# ${prose}\n`, `# ${prose}\n# checked\n`]) {
      const cloud = await open('a.csv', `${head}${csv(ROWS)}`);
      expect(points(cloud), head).toEqual(EAST_FIRST);
      expect(warnings(cloud), head).toEqual([]);
    }
  });
});

describe('a key of the columns beside the line that names them', () => {
  const KEY = '# X = Easting\n# Y = Northing\n# Z = Elevation\n';

  it('is left out without a word', async () => {
    const oneAxis = '# X x_coord Easting\n# Y y_coord Northing\n# Z z_coord Elevation\n';
    for (const head of [`${KEY}# X Y Z\n`, `# X Y Z\n${KEY}`, `${KEY}X Y Z\n`, `${oneAxis}# X Y Z\n`]) {
      const cloud = await open('a.xyz', head + ROWS);
      expect(points(cloud), head).toEqual(EAST_FIRST);
      expect(warnings(cloud), head).toEqual([]);
    }
  });

  it('gives one load warning over records with another number of fields', async () => {
    const cloud = await open('a.xyz', `${KEY}300 5000 12 7.5\n301 5001 13 7.5\n`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect(warnings(cloud)).toHaveLength(1);
    expect(warnings(cloud)[0]).toMatch(/^The comment \((X|Y|Z), =, (Easting|Northing|Elevation)\) has 3 names but the first record has 4 fields, so it was not used\. Columns 1 to 3 were read as x, y and z\. If that is wrong, write one name for each column\.$/);
  });

  it('does not take the place of a list of every column in that warning', async () => {
    for (const head of [`# id x_ft y_ft z_ft\n${KEY}`, `${KEY}# id x_ft y_ft z_ft\n`]) {
      const said = warnings(await open('a.xyz', `${head}101 300 5000 12 7.5\n205 301 5001 13 7.5\n`));
      expect(said, head).toEqual([`The comment (id, x_ft, y_ft, z_ft) has 4 names but the first record has 5 fields, ${COUNTED}`]);
    }
  });
});

describe('a list that is not used because another line names the columns', () => {
  const list = '# id x_ft y_ft z_ft\n';
  it('is left out without a word when that line has one name for each column', async () => {
    for (const head of [`# x y z\n${list}`, `${list}# x y z\n`, `${list}x y z\n`]) expect(warnings(await open('a.xyz', head + ROWS)), head).toEqual([]);
    for (const head of [`${list}x y z intensity\n`, `${list}# columns: x y z intensity\n`]) expect(warnings(await open('a.xyz', `${head}300 5000 12 7\n301 5001 13 8\n`)), head).toEqual([]);
  });

  it('is named when that line leaves columns without a name and the list does not', async () => {
    for (const head of [`${list}x y z\n`, `${list}# columns: x y z\n`, '# time x_coord y_coord z_coord\nx y z\n']) {
      expect(warnings(await open('a.xyz', head + NUMBERED)).join(' | '), head).toMatch(/The comment \((id|time), x_(ft|coord), .* names them\./);
    }
  });
});

describe('reflectance, reflectivity and amplitude in a text list', () => {
  const ROW = '300 5000 12 10 20 30 7\n301 5001 13 11 21 31 8\n';
  it.each(['Reflectance', 'reflectivity', 'AMPLITUDE'])('%s is read as intensity', async (word) => {
    for (const head of [`X Y Z R G B ${word}\n`, `# X Y Z R G B ${word}\n`, `# columns: x y z r g b ${word}\n`]) {
      const cloud = await open('room.xyz', head + ROW);
      expect(points(cloud), head).toEqual(EAST_FIRST);
      expect([...cloud.intensity!], head).toEqual([7, 8]);
      expect([...cloud.colors!.slice(0, 3)], head).toEqual([10, 20, 30]);
      expect(warnings(cloud), head).toEqual([]);
    }
  });

  it('gives way to a column named intensity', async () => {
    for (const names of ['reflectance,x,y,z,intensity', 'amplitude,x,y,z,intensity_display']) {
      const cloud = await open('a.csv', `${names}\n90,300,5000,12,7\n91,301,5001,13,8\n`);
      expect([...cloud.intensity!], names).toEqual([7, 8]);
    }
  });

  it('leaves a lone I as it was read', async () => {
    const rows = '300 5000 12 7 90\n301 5001 13 8 91\n';
    expect([...(await open('a.xyzi', `X Y Z I Reflectance\n${rows}`)).intensity!]).toEqual([7, 8]);
    const cloud = await open('a.xyz', `X Y Z I Reflectance\n${rows}`);
    expect([...cloud.intensity!]).toEqual([90, 91]);
    expect(warnings(cloud)).toEqual(['Column 4 (I) was not read. If it holds intensity, name it intensity.']);
  });

  it('makes no second declaration of a comment that names the same columns', async () => {
    const cloud = await open('a.csv', `# x y z in metres\n# x,y,z,Reflectance,Amplitude\n300,5000,12,7,90\n301,5001,13,8,91\n`);
    expect(points(cloud)).toEqual(EAST_FIRST);
    expect([...cloud.intensity!]).toEqual([7, 8]);
  });

  it.each(['Reflectance', 'reflectivity', 'Amplitude'])('%s with negative values is shifted to start at 0', async (word) => {
    const rows = '300 5000 12 -3.5\n301 5001 13 -14.5\n303 5002 14 -8.5\n';
    for (const head of [`X Y Z ${word}\n`, `# X Y Z ${word}\n`, `# columns: x y z ${word}\n`]) {
      const cloud = await open('a.xyz', head + rows);
      expect([...cloud.intensity!], head).toEqual([11, 0, 6]);
      expect([...cloud.sourceIntensity!], head).toEqual([-3.5, -14.5, -8.5]);
      expect(cloud.metadata?.spectral?.intensity, head).toMatchObject({ offset: 14.5, clamped: 0 });
      expect(warnings(cloud), head).toEqual(['Some intensity values are not whole numbers from 0 to 65535 (shifted by +14.5). The display uses the 16-bit values; ASC and LAS 1.4 exports write the measured values.']);
    }
    const named = await open('a.xyz', `X Y Z intensity\n${rows}`);
    expect([...named.intensity!]).toEqual([0, 0, 0]);
    expect(warnings(named).join(' | ')).toContain('3 clamped to 0 to 65535');
  });

  it('reads a PTS list that was refused and saved as .xyz', async () => {
    const text = `X Y Z R G B Reflectance\n${ROW}`;
    await expect(open('room.pts', text)).rejects.toThrow('Save it with the .xyz extension');
    expect([...(await open('room.xyz', text)).intensity!]).toEqual([7, 8]);
  });
});

describe('whole files with names in a comment', () => {
  const over = (head: string, rows: readonly string[], sep = ','): string => `${head}\n${rows.map((r) => r.replaceAll(' ', sep)).join('\n')}\n`;
  const PLAIN = ['300 5000 12', '301 5001 13', '303 5002 14'];
  const FOURTH = ['300 5000 12 2', '301 5001 13 2', '303 5002 14 6'];
  const SIX = ['300 5000 12 1 2 3', '301 5001 13 1 2 3', '303 5002 14 1 2 3'];
  const IDS = ['101 300 5000 12', '102 301 5001 13', '103 303 5002 14'];
  const COUNTS = ['0 5000.5 12.5 740', '1 5001.5 13.5 760', '2 5002.5 14.5 770', '3 5003 15 700'];

  // The name of the file, its text, the first point and the number of load warnings.
  const cases: ReadonlyArray<readonly [string, string, readonly number[], number]> = [
    // Parts that hold a value.
    ['a.xyz', '# Local ENU coordinates in metres\n# ref_lat=52.5163 ref_lon=13.3777 ref_alt=34.0\n1.25 2.5 0.75\n3.5 4.5 0.8\n', [1.25, 2.5, 0.75], 0],
    ['a.csv', '# ref_lat = 52.5163, ref_lon = 13.3777, ref_alt = 34.0\n1.25,2.5,0.75\n3.5,4.5,0.8\n', [1.25, 2.5, 0.75], 0],
    ['a.xyz', "# {'ref_lat': 35.1, 'ref_lon': 139.1, 'ref_alt': 12.3}\n1.25 2.5 0.75\n3.5 4.5 0.8\n", [1.25, 2.5, 0.75], 0],
    // The heading of a table in the comments.
    ['a.csv', over('# class,description,count,percent\n# 2,ground,1000,66.7\n# 6,building,500,33.3', FOURTH), [300, 5000, 12], 1],
    ['a.csv', over('# project,operator,date,site\n# Hall,Smith,2023-01-05,Madrid', FOURTH), [300, 5000, 12], 1],
    ['a.csv', over('# scan_name,scanner_x,scanner_y,scanner_z\n# S1,300.1,5000.2,12.3', FOURTH), [300, 5000, 12], 1],
    ['a.csv', over('# station,x,y,z\n# S1,300.1,5000.2,12.3\n# S2,310.1,5010.2,12.3', FOURTH), [300, 5000, 12], 1],
    ['a.xyz', over('# station x y z\n# S1 300.1 5000.2 12.3\n# S2 310.1 5010.2 12.3', FOURTH, ' '), [300, 5000, 12], 1],
    ['a.csv', over('# id,x,y,z\n# 1,300.1,5000.2,12.3', PLAIN), [300, 5000, 12], 1],
    ['a.csv', over('# id;x;y;z\n# 1;300.1;5000.2;12.3', PLAIN, ';'), [300, 5000, 12], 1],
    ['a.csv', over('# Control points\n# id,x,y,z\n# 1,300.1,5000.2,12.3', SIX), [300, 5000, 12], 1],
    // East and north in names that hold the other axis.
    ['a.csv', '# Y (East), X (North), Height\n4468200.5,5333100.25,512.1\n4468201.5,5333101.25,512.2\n', [4468200.5, 5333100.25, 512.1], 1],
    ['a.xyz', over('# Y(E) X(N) Z(H)', PLAIN, ' '), [300, 5000, 12], 1],
    ['a.xyz', over('# Y_East X_North Z_Height', PLAIN, ' '), [300, 5000, 12], 1],
    ['a.csv', over('Y_Rechtswert;X_Hochwert;Z_Hoehe', PLAIN, ';'), [300, 5000, 12], 1],
    // A first column that counts up under a name for x.
    ['a.xyz', over('# x_coord y_coord z_coord intensity', COUNTS, ' '), [0, 5000.5, 12.5], 1],
    ['a.csv', over('pos_x,pos_y,pos_z,intensity', COUNTS), [0, 5000.5, 12.5], 1],
    ['a.xyz', over('X_UTM Y_UTM Z_UTM value', COUNTS, ' '), [0, 5000.5, 12.5], 1],
    // A label before the names.
    ['a.xyz', '# Fields: time x y z\n400000.25 300 5000 12\n400000.5 301 5001 13\n', [300, 5000, 12], 0],
    ['a.csv', over('# Fields: id,x,y,z', IDS), [300, 5000, 12], 0],
    ['a.csv', over('# Fields: northing,easting,elevation', ['5000 300 12', '5001 301 13']), [300, 5000, 12], 0],
    ['a.xyz', over('// Columns: x y z', FOURTH, ' '), [300, 5000, 12], 1],
    ['a.xyz', over('% Format: X Y Z', FOURTH, ' '), [300, 5000, 12], 1],
    ['a.xyz', over('# Coordinates X Y Z', FOURTH, ' '), [300, 5000, 12], 1],
    // Three names between spaces over four fields are not used.
    ['a.xyz', over('# Columns Northing Easting Elevation', ['5000 300 12 40', '5001 301 13 41'], ' '), [5000, 300, 12], 1],
    ['a.xyz', over('# Format is X Y Z R G B', SIX.map((r) => `${r} 7 8`), ' '), [300, 5000, 12], 1],
    ['a.xyz', over('// Fields: x y z r g b', SIX.map((r) => `${r} 7`), ' '), [300, 5000, 12], 1],
  ];

  it.each(cases)('%s: %j', async (name, text, point, count) => {
    const cloud = await open(name, text);
    point.forEach((value, i) => expect(first(cloud)[i]).toBeCloseTo(value, 6));
    expect(warnings(cloud)).toHaveLength(count);
  });

  it('keeps intensity and colour behind a label', async () => {
    const cloud = await open('a.xyz', '# Format: X Y Z Intensity R G B\n300 5000 12 90 10 20 30\n301 5001 13 91 11 21 31\n');
    expect(Array.from(cloud.intensity!)).toEqual([90, 91]);
    expect(Array.from(cloud.colors!.slice(0, 3))).toEqual([10, 20, 30]);
  });
});

const unused = (names: string): string => `The names (${names}) in the comments were not used. ${BY_POSITION}`;
const followed = (names: string): string => `The columns were read as the comment (${names}) names them, and a comment under it holds a value for each name. If the two are a table of their own, add a header row that names the columns.`;
const FOURTH = '300 5000 12 40\n301 5001 13 41\n303 5002 14 42\n';
/** Each row: the name of the file, its text, the first point and the load warnings in full. */
type Case = readonly [string, string, readonly number[], readonly string[]];
const opens = (cases: readonly Case[]): void => {
  it.each(cases)('%s: %j', async (name, text, point, said) => {
    const cloud = await open(name, text);
    expect(first(cloud)).toEqual(point);
    expect(warnings(cloud)).toEqual(said);
  });
};

describe('a label that may be about something else', () => {
  const AT = [300, 5000, 12];
  opens([
    ...['rotation order', 'Original order', 'sort order', 'Euler angle order', 'quaternion format', 'dimension order', 'source columns', 'Target names', 'scanner coordinates']
      .map((label): Case => ['a.xyz', `# ${label}: z y x\n${ROWS}`, AT, [unused('z, y, x')]]),
    ['a.csv', `# Base station coordinates: lat, lon, h\n${csv(ROWS)}`, AT, [unused('lat, lon, h')]],
    ['a.csv', `# GCP file format: id, x, y, z\n${csv(FOURTH)}`, AT, [unused('id, x, y, z')]],
    ['a.txt', `# station coordinates: station x y z\n${FOURTH}`, AT, [unused('station, x, y, z')]],
    // In any other language or form the names are left out with a load warning.
    ...['Spalten: Nr X Y Z', 'Attributes: id x y z', 'Columnas: id x y z', 'Colonnes : id x y z', 'Schema: id x y z']
      .map((line): Case => ['a.txt', `# ${line}\n101 300 5000 12\n205 301 5001 13\n`, [101, 300, 5000], [unused(line.replace(/^.*: /, '').replaceAll(' ', ', '))]]),
    ...['# Column 1: time\n# Column 2: x\n# Column 3: y\n# Column 4: z\n', '# 1=time 2=x 3=y 4=z\n', '# Fields:\n# time\n# x\n# y\n# z\n']
      .map((head): Case => ['a.txt', `${head}${TIMED}`, [400000.25, 300, 5000], [unused('time, x, y, z')]]),
    // A statement is no list of names.
    ...['OpenLiDARViewer XYZ export\n# Conversion event ascii-fields-dropped: XYZ holds x, y, z and colour only. Not written for 2 points: class, intensity. Use LAS 1.4 to keep them.',
      'OpenLiDARViewer XYZ export\n# Point selection: x, y, z', 'Note: the file holds x, y, z and colour only', 'Remark: x, y, z. No colour, no class']
      .map((text): Case => ['a.xyz', `# ${text}\n${ROWS}`, AT, []]),
    // Names that change nothing are left out without a word, and so is a label beside another comment or after the records.
    ['a.xyz', `# colour order: r g b\n300 5000 12 10 60 90\n301 5001 13 10 60 90\n`, AT, []],
    ['a.xyz', `# axis order: x y z\n${ROWS}`, AT, []],
    ['a.csv', '# axis order: x y z\n# y,x,z\n5000,300,12\n5001,301,13\n', AT, []],
    ['a.txt', '# timestamp x y z qw qx qy qz\n# quaternion order: w x y z\n400000.25 300 5000 12 1 0 0 0\n', AT, []],
    ['a.xyz', `# x y z\n${ROWS}# rotation order: z y x\n${ROWS}`, AT, []],
  ]);
});

describe('a label that is taken off', () => {
  const AT = [300, 5000, 12];
  const short = `The comment (x, y, z) has 3 names but the first record has 4 fields, ${COUNTED}`;
  opens([
    ...['Headers', 'Data', 'CSV', 'Header line', 'Columns (4)', 'Column order', 'Point format', 'CSV header', 'Data 3']
      .map((label): Case => ['a.txt', `# ${label}: id x y z\n${NUMBERED}`, AT, []]),
    ...['Fields (3): x y z', 'Columns (3): x y z', 'Order - x y z', 'Columns x, y, z', 'Fields (x y z)', 'Fields (3): x y z (m)'].map((line): Case => ['a.xyz', `# ${line}\n${FOURTH}`, AT, [short]]),
    ...['Fields 3, x,y,z', 'Fields 3, x,y,z (m)', 'Order (3), x,y,z'].map((line): Case => ['a.csv', `# ${line}\n${csv(FOURTH)}`, AT, [short]]),
    ['a.xyz', `# Format ascii: x y z\n${FOURTH}`, AT, []],
    ['a.xyz', `# Names of x y z\n${FOURTH}`, AT, [`The comment (Names, of, x, y, z) has 5 names but the first record has 4 fields, ${COUNTED}`]],
    // The word can be the name of the first column.
    ['a.txt', `# order x y z\n${NUMBERED}`, AT, []],
    ['a.txt', '# format x y z intensity\n101 300 5000 12 40\n205 301 5001 13 41\n', AT, []],
    ['a.txt', '# names x y z\nwall 300 5000 12\nwall 301 5001 13\n', AT, []],
    // A type behind a name is no part of it.
    ...['# columns: id (int), x (m), y (m), z (m)', '# id (int), x (m), y (m), z (m)', '# id:int,x:float,y:float,z:float'].map((line): Case => ['a.csv', `${line}\n${csv(NUMBERED)}`, AT, []]),
  ]);

  it('leaves the colour of a file under a sentence about its coordinates', async () => {
    for (const line of ['coordinates x y z of the scan', 'coordinates x y z and the rest', 'format x y z rgb colour bytes']) {
      const cloud = await open('a.xyz', `# ${line}\n300 5000 12 20 80 140\n301 5001 13 21 81 141\n`);
      expect(points(cloud), line).toEqual(EAST_FIRST);
      expect([...cloud.colors!.slice(0, 3)], line).toEqual([20, 80, 140]);
    }
  });
});

describe('a row of values under names in the comments', () => {
  const AT = [300, 5000, 12];
  const heads = (names: string): string => `The comment (${names}) heads a table in the comments, so it was not used. ${BY_POSITION}`;
  const six = '300,5000,12,10,60,90\n301,5001,13,10,60,90\n';
  opens([
    // A word or a label under a name of numbers can stand for a figure or for a record that was left out.
    ...['mean,302.1,5001.5,13.2', 'decimals,2,2,1', 'S1,300.1,5000.2,12.3'].map((row): Case => ['a.csv', `# id,x,y,z\n# ${row}\n${csv(NUMBERED)}`, AT, [followed('id, x, y, z')]]),
    ['a.csv', '# y,x,z,class\n# 5000.2,300.1,99.9,noise\n5000,300,12,2\n5001,301,13,2\n', AT, [followed('y, x, z, class')]],
    ['a.csv', `# time,x,y,z\n# S1,300.1,5000.2,12.3\n${csv(TIMED)}`, AT, [followed('time, x, y, z')]],
    // Another comment between the two, or a row of units, leaves the names in force.
    ['a.xyz', `# id x y z\n# control points\n# C1 310 5010 14\n${NUMBERED}`, AT, [followed('id, x, y, z')]],
    ['a.csv', `# id,x,y,z\n# control points\n# C1,310,5010,14\n${csv(NUMBERED)}`, AT, [followed('id, x, y, z')]],
    ['a.csv', `# id,x,y,z\n# scanner positions: name, east, north, height\n# C1,310,5010,14\n${csv(NUMBERED)}`, AT, []],
    ['a.csv', `# station,x,y,z\n# -,m,m,m\n# S1,300.1,5000.2,12.3\n${csv(FOURTH)}`, [5000, 12, 40], [followed('station, x, y, z')]],
    ['a.txt', `# station x y z\n# Hall A 300.1 5000.2 12.3\n${FOURTH}`, [5000, 12, 40], [followed('station, x, y, z')]],
    // A table of another width, with decimal commas, a missing value or a unit behind each value.
    ['a.csv', `# stat,x,y,z\n# min,300,5000,12\n# max,304,5003,15\n${six}`, AT, [heads('stat, x, y, z')]],
    ['a.csv', `# Nr;X;Y;Z\n# P1;300,10;5000,20;12,30\n${six.replaceAll(',', ';')}`, AT, [heads('Nr, X, Y, Z')]],
    ['a.csv', '# Nr;X;Y;Z\n# P1;300,10;5000,20;12,30\n300.5;5000.5;12.5;740\n301.5;5001.5;13.5;741\n', [300.5, 5000.5, 12.5], [heads('Nr, X, Y, Z')]],
    ['a.csv', `# station,x,y,z\n# S1,300.1,5000.2,\n${csv(FOURTH)}`, AT, [heads('station, x, y, z')]],
    ['a.csv', `# station,x,y,z\n# S1,300.1m,5000.2m,12.3m\n${csv(FOURTH)}`, AT, [heads('station, x, y, z')]],
  ]);

  it('keeps the colour that the order by position finds', async () => {
    const cloud = await open('a.csv', `# stat,x,y,z\n# min,300,5000,12\n# max,304,5003,15\n${six}`);
    expect([...cloud.colors!.slice(0, 3)]).toEqual([10, 60, 90]);
  });
});

describe('a comment after rows of data', () => {
  const AT = [300, 5000, 12];
  const notUsed = (line: number, names: string): string => `Line ${line} (${names}) was not used. The rows under it were read with the columns of the rows above it.`;
  opens([
    // With no record under it there is nothing it could name.
    ...['sorted by x y z', 'sorted by z y x', 'x right y forward z up', 'date,operator,site', 'time x_coord y_coord z_coord'].map((line): Case => ['a.xyz', `${ROWS}# ${line}\n`, AT, []]),
    ...['id x y z', 'station lat lon height', 'min x y z\n# 300 5000 12'].map((line): Case => ['a.xyz', `${FOURTH}# ${line}\n`, AT, []]),
    ['a.csv', `${csv(FOURTH)}# station,x,y,z\n# S1,300.1,5000.2,12.3\n`, AT, []],
    ['a.xyz', '# id x y z\n101 300 5000 12\n# x y z in metres\n', AT, []],
    // Over records it is named, and refuses the load only with a name for each field.
    ['a.xyz', `${ROWS}# sorted by z y x\n${ROWS}`, AT, [notUsed(3, 'sorted, by, z, y, x')]],
    ['a.xyz', '# id x y z\n101 300 5000 12\n# x y z in metres\n102 301 5001 13\n', AT, [notUsed(3, 'x, y, z, in, metres')]],
    ['a.csv', `300,5000,12,4\n# station,x,y,z\n# S1,310.5,5010.5,14.5\n301,5001,13,4\n`, AT, [notUsed(2, 'station, x, y, z')]],
  ]);

  it('is no record when it starts with another marker', async () => {
    for (const line of ['// 299 4999 11', '% 299 4999 11', '/ 299 4999 11', '; end of the scan']) {
      const cloud = await open('a.xyz', `${ROWS}${line}\n`);
      expect(points(cloud), line).toEqual(EAST_FIRST);
      expect(warnings(cloud), line).toEqual([]);
    }
  });
});

describe('a marker at the start of a comment', () => {
  const AT = [300, 5000, 12];
  opens([
    ['a.xyz', `/ XYZ EXPORT\n/ X Y Z MAG\n${FOURTH}`, AT, []],
    ['a.xyz', `/ Survey lines\n/ X Y Z\n${ROWS}`, AT, []],
    // A semicolon with a space behind it starts a comment, also above values.
    ['a.csv', '; id;x;y;z\n; 1;2;3;4\nx;y;z\n300;5000;12\n', AT, []],
    ['a.csv', `; 299;4999;11\n${ROWS.replaceAll(' ', ';')}`, AT, []],
  ]);
});

describe('a first column that counts up', () => {
  const counts = '0 5000.5 12.5 7.5\n1 5001.5 13.5 7.5\n2 5002.5 14.5 7.5\n';
  const numbered = '1,300,5000,12,40\n2,301,5001,14,41\n3,302,5002,15,42\n';
  const LEFT = ' The names were matched to the columns from the left. If the numbers have a comma inside (100,75 or 1,250.5), each one is split in two and read in the wrong columns. Write them without one.';
  opens([
    ...['x y z', 'Fields: x y z'].map((line): Case => ['a.txt', `# ${line}\n${counts}`, [0, 5000.5, 12.5], [`The comment (x, y, z) has 3 names but the first record has 4 fields, ${COUNTED}`]]),
    ['a.txt', `# points (x y z)\n${counts}`, [0, 5000.5, 12.5], ['The first column starts at 0 or 1 and counts up by 1 on every row, but a comment puts x first, so the file was read as x, y, z. If the first column is a point id, add a first line that names the columns, such as "id x y z", and open the file again.']],
    // Names of x, y and z in place under any word before or behind the axis.
    ...['pt_east,pt_north,pt_height', 'site_east,site_north,site_height', 'east_mean,north_mean,height_mean', 'point_e,point_n,point_h', 'Ostwert,Nordwert,Höhe', 'corrected_Lng,corrected_Lat,corrected_Alt'].flatMap((names): Case[] => {
      const shown = `${names.replaceAll(',', ', ')}, code`;
      return [
        ['a.csv', `${names},code\n${csv(counts)}`, [0, 5000.5, 12.5], [`The header (${shown}) names no x, y or z column. ${BY_POSITION}`]],
        ['a.csv', `# ${names},code\n${csv(counts)}`, [0, 5000.5, 12.5], [`The comment (${shown}) names no x, y or z column, so it was not used. ${BY_POSITION}`]],
      ];
    }),
    // Names that put x in column 2 hold on their own.
    ['a.csv', `# echo,x,y,z\n${numbered}`, [300, 5000, 12], [`The line that names the columns has 4 names (echo, x, y, z) but the first record has 5 fields.${LEFT}`]],
    ['a.csv', `# scanner,Y,X,Z\n${numbered}`, [5000, 300, 12], [`The line that names the columns has 4 names (scanner, Y, X, Z) but the first record has 5 fields.${LEFT}`]],
  ]);
});

describe('the words of a load warning about names', () => {
  const AT = [300, 5000, 12];
  const inPlace = `names no x, y or z column, so it was not used. ${BY_POSITION}`;
  opens([
    // What an axis stands for is no name of a column.
    ['a.csv', `# X = East, Y = North, Z = Up\n${csv(ROWS)}`, AT, []],
    // Names in place under words of prose open the file.
    ['a.xyz', `# height time long\n# coordX coordY coordZ\n${ROWS}`, AT, [`The comment (height, time, long) names long and height but no y column. ${NAME_AXES}. Columns 1 to 3 were read as x, y and z.`, `The comment (coordX, coordY, coordZ) ${inPlace}`]],
    // Two comments contradict each other only when they hold a name for each field.
    ['a.xyz', '# Coordinates: Easting Northing Elevation\n# Fields Easting Northing Elevation quality\n300 5000 12 0.5\n301 5001 13 0.6\n', AT, [`The comment (Easting, Northing, Elevation) has 3 names but the first record has 4 fields, ${COUNTED}`]],
    ['a.xyz', `# x y z\n# Fields are x y z quality\n${FOURTH}`, AT, [`The comment (x, y, z) has 3 names but the first record has 4 fields, ${COUNTED}`]],
    // A list that gives the columns is not said to be unused.
    ...['7500\nRed hall\n', 'Red hall\n', '# head\n7500\nSite north\n'].map((head): Case => ['a.xyz', `${head}# y x z\n5000 300 12\n5001 301 13\n`, AT, []]),
    // A separator at the end is no name.
    ['a.csv', `# id,x,y,z,\n${csv(NUMBERED)}`, AT, []],
    ['a.csv', `# a,x,y,z,\n${csv(NUMBERED)}`, AT, []],
  ]);

  it('takes no more time for many lists above many lines with no point', async () => {
    const lists = Array.from({ length: 20 }, (_, i) => `# a${i} x_coord y_coord z_coord\n`).join('');
    const cloud = await open('a.xyz', `${lists}${'7\n'.repeat(200_000)}${FOURTH}`);
    expect(first(cloud)).toEqual(AT);
  }, 4000);
});
