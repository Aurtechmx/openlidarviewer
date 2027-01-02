/**
 * loadXyzHeaderMapping.test.ts
 *
 * One table: each row is a point list as text, with the points it must load
 * or the refusal it must give. A header row, a `# columns:` comment or a
 * comment line of names declares the columns; a declaration is mapped by name
 * or refused, never read by position, which would put an id column into x.
 * A file that declares nothing is read by position, and a line of names the
 * reader cannot use is named in a load warning.
 *
 * `v071` marks a file v0.7.1 read to the same points: none of those may be
 * refused or read differently.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { PointCloud } from '../src/model/PointCloud';
import { cloudToGlobal } from '../src/convert/globalPoints';
import { writeAsc, writeXyz } from '../src/convert/writeAscii';
import { toCsv, toXyz } from '../src/io/exporters';

function xyzBuffer(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

interface Loaded {
  points: number[][];
  warnings: readonly string[];
  rgb: number[] | null;
  intensity: number | null;
}

/** The first two points in source coordinates, with the first colour and intensity. */
async function load(text: string): Promise<Loaded> {
  const cloud = await loadXyz(xyzBuffer(text));
  const pt = (i: number) => [0, 1, 2].map((a) => cloud.origin[a]! + cloud.positions[i * 3 + a]!);
  return {
    points: Array.from({ length: Math.min(2, cloud.pointCount) }, (_, i) => pt(i)),
    warnings: cloud.metadata?.loadWarnings ?? [],
    rgb: cloud.colors ? Array.from(cloud.colors.slice(0, 3)) : null,
    intensity: cloud.intensity ? cloud.intensity[0]! : null,
  };
}

async function refusal(text: string): Promise<string> {
  const err = await loadXyz(xyzBuffer(text)).then(
    (c) => { throw new Error(`loaded ${c.pointCount} points, first x ${c.origin[0]! + c.positions[0]!}`); },
    (e: Error) => e,
  );
  return err.message;
}

const NAME_THEM = 'Name the columns x, y and z (or easting, northing, elevation).';
const NAME_FIX = 'Name the columns x, y and z (or easting, northing, elevation), or put x, y and z first with no column before them.';
const UNIT_RULE = 'A unit in a column name is read only when x, y and z all name the same unit, metres (m) or US survey feet (usft).';
const UNIT_FIX = (col: string): string => `${col} has a unit and x and y do not. ${UNIT_RULE} Name all three with one unit, or none.`;
const FT_NOT_READ = (x: string): string =>
  `ft can be the international foot or the US survey foot, so the unit is not read. Name US survey feet usft (${x}_usft), or convert the values to metres and name them with m.`;
const ONE = `${UNIT_RULE} No value is converted. Convert the values to one unit, then name x, y and z with it.`;
const BY_POSITION = 'Columns 1 to 3 were read as x, y and z.';

// Two points with an id in front (comma and whitespace), and without.
const P = [[500000, 3200000, 125], [500004, 3200003, 131]];
const ID_CSV = '1,500000,3200000,125\n2,500004,3200003,131\n';
const ID_WS = '1 500000 3200000 125\n2 500004 3200003 131\n';
const ID_TAB = ID_WS.replace(/ /g, '\t');
const WS = '500000 3200000 125\n500004 3200003 131\n';
const CSV = WS.replace(/ /g, ',');
const RGB_WS = '500000 3200000 125 10 20 30\n500004 3200003 131 40 50 60\n';
/** The id column read as x: what reading `ID_*` rows by position gives. */
const ID_AS_X = [[1, 500000, 3200000], [2, 500004, 3200003]];
const FT_WS = '1 500000 3200000 410\n2 500004 3200003 430\n';
const FT_CSV = FT_WS.replace(/ /g, ',');
const FT = [[500000, 3200000, 410], [500004, 3200003, 430]];
const NUMBERED = (header: string): string => `${header.split(',').map((_, i) => String(i + 1)).join(',')}\n`;

interface Row {
  /** What the row shows. */
  readonly name: string;
  readonly text: string;
  /** The first points it loads to. */
  readonly points?: number[][];
  /** The whole refusal message. */
  readonly refused?: string;
  /** A part of the refusal message. */
  readonly refusedWith?: string;
  /** Load warnings: `[]` for none, or a part of each expected warning. */
  readonly warnings?: readonly string[];
  readonly rgb?: number[];
  readonly intensity?: number;
  /** v0.7.1 loaded this file to the same points. */
  readonly v071?: true;
}

const HEIGHT_NAMES = ['Elevation', 'ELEVATION', 'height', 'Height', 'altitude', 'Altitude', 'elev', 'alt', 'h', 'H'];
/** x, y and z that all name metres or US survey feet: read, no value converted. */
const READ_UNIT_HEADERS: readonly string[] = [
  'x_m,y_m,z_m', 'x_usft,y_usft,z_usft', 'X(m),Y(m),Z(m)', 'x [m],y [m],z [m]', 'easting_m,northing_m,height_m', 'x_metres,y_metres,z_metres',
];
/** x, y and z in bare feet: refused, with the stem of x for the advice. */
const FT_HEADERS: ReadonlyArray<[string, string]> = [['x_ft,y_ft,z_ft', 'x'], ['x_ft,y_ft,alt_ft', 'x'], ['X (ft),Y (ft),Elevation (ft)', 'x']];
const NOT_COORDINATE_HEADERS: ReadonlyArray<[string, string]> = [
  ['id,p,q,s', 'id'], ['point_id,east,north,up', 'point_id'], ['p,index,q,s', 'index'], ['p,q,intensity,s', 'intensity'],
  ['name,p,q,s', 'name'], ['class,p,q,s', 'class'], ['gps_time,p,q,s', 'gps_time'], ['r,g,b,p,q,s', 'r, g and b'],
  ['Point ID,East,North,Up', 'Point ID'], ['station,p,q,s', 'station'], ['code,p,q,s', 'code'], ['pt,p,q,s', 'pt'],
];

const ROWS: readonly Row[] = [
  // ── Headers mapped by name ────────────────────────────────────────────────
  { name: 'elevation as z behind an id column', text: `point_id,x,y,elevation\n${ID_CSV}`, points: P, warnings: [] },
  ...HEIGHT_NAMES.map((h): Row => ({ name: `${h} as z`, text: `point_id,x,y,${h}\n${ID_CSV}`, points: P })),
  { name: 'easting and northing as x and y', text: `point_id,easting,northing,elevation\n${ID_CSV}`, points: P },
  { name: 'lat,lon,z with longitude as x', text: 'lat,lon,z\n39.7,-105.1,1600\n39.8,-105.0,1610\n', points: [[-105.1, 39.7, 1600], [-105.0, 39.8, 1610]] },
  { name: 'lon,lat,z with longitude as x', text: 'lon,lat,z\n-105.1,39.7,1600\n-105.0,39.8,1610\n', points: [[-105.1, 39.7, 1600], [-105.0, 39.8, 1610]], v071: true },
  { name: 'lon lat h', text: 'lon lat h\n-99.1 19.4 2240\n', points: [[-99.1, 19.4, 2240]], warnings: [], v071: true },
  { name: 'lng lat alt', text: 'lng lat alt\n-99.1 19.4 2240\n', points: [[-99.1, 19.4, 2240]], v071: true },
  { name: 'Name,Lat,Long,Alt with a text column', text: 'Name,Lat,Long,Alt\nA,19.4,-99.1,2240\n', points: [[-99.1, 19.4, 2240]] },
  { name: 'point_id,x,y,z', text: `point_id,x,y,z\n${ID_CSV}`, points: P, warnings: [] },
  { name: 'x,y,elevation', text: `x,y,elevation\n${CSV}`, points: P, warnings: [], v071: true },
  { name: 'easting and northing over lat and lon', text: 'id,lat,lon,easting,northing,elevation\n1,28.9,-104.1,500000,3200000,125\n2,28.9,-104.1,500004,3200003,131\n', points: P, warnings: ['x and y were read from easting and northing. lon and lat were not read.'] },
  { name: 'an exact z over a height alias', text: 'x,y,elevation,z\n500000,3200000,99,125\n500004,3200003,99,131\n', points: P },
  { name: 'an exact x and y over easting and northing', text: 'easting,northing,x,y,z\n1,2,500000,3200000,125\n1,2,500004,3200003,131\n', points: P },
  { name: 'an exact z over h', text: 'x,y,h,z\n500000,3200000,99,125\n500004,3200003,99,131\n', points: P },
  { name: 'E N H over whitespace', text: `E N H\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'E,N,H over commas', text: `E,N,H\n${CSV}`, points: P, warnings: [], v071: true },
  { name: 'e,n,h,id', text: 'e,n,h,id\n500000,3200000,125,1\n500004,3200003,131,2\n', points: P, v071: true },
  { name: 'name,e,n,h behind a name column', text: `name,e,n,h\n${ID_CSV}`, points: P },
  { name: 'Point ID,E,N,H', text: `Point ID,E,N,H\n${ID_CSV}`, points: P },
  { name: 'PointNo E N H', text: `PointNo E N H\n${ID_WS}`, points: P, warnings: [] },
  { name: 'r,g,b,e,n,h with colour first', text: 'r,g,b,e,n,h\n10,20,30,500000,3200000,125\n40,50,60,500004,3200003,131\n', points: P, rgb: [10, 20, 30] },
  { name: 'Easting Northing Elevation', text: `Easting Northing Elevation\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'X Y Z', text: `X Y Z\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'X,Y,Z,Classification', text: 'X,Y,Z,Classification\n500000,3200000,125,2\n500004,3200003,131,2\n', points: P, warnings: [], v071: true },
  { name: 'x,y,z,intensity,r,g,b', text: 'x,y,z,intensity,r,g,b\n500000,3200000,125,99,10,20,30\n', points: [P[0]!], rgb: [10, 20, 30], intensity: 99 },
  { name: 'a header with a byte order mark', text: `﻿x,y,z\n${CSV}`, points: P, warnings: [], v071: true },
  { name: 'CRLF line ends and tabs', text: `X\tY\tZ\r\n${WS.replace(/ /g, '\t').replace(/\n/g, '\r\n')}`, points: P, warnings: [], v071: true },
  { name: 'tabs with two tabs between aligned columns', text: 'X\tY\tZ\n500000\t\t3200000\t125\n500004\t\t3200003\t131\n', points: P, v071: true },
  { name: 'tabs and spaces mixed in a record', text: 'X Y Z\n500000 3200000\t125\n500004 3200003\t131\n', points: P, v071: true },
  { name: 'semicolons: x;y;z', text: `x;y;z\n${WS.replace(/ /g, ';')}`, points: P, warnings: [] },
  { name: 'semicolons: id;x;y;z', text: `id;x;y;z\n${ID_WS.replace(/ /g, ';')}`, points: P, warnings: [] },
  { name: 'semicolons with no header', text: WS.replace(/ /g, ';'), points: P, warnings: [] },
  { name: 'a whitespace record whose last column holds semicolons', text: '500000 3200000 125 a;b;c\n500004 3200003 131 a;b;c\n', points: P, v071: true },
  { name: 'quoted names over commas', text: `"X","Y","Z"\n${CSV}`, points: P, v071: true },
  { name: 'quoted names over whitespace, id first', text: `"id" "x" "y" "z"\n${ID_WS}`, points: P, warnings: [] },
  { name: 'single-quoted names over whitespace', text: `'id' 'x' 'y' 'z'\n${ID_WS}`, points: P },
  { name: 'x, y and z beside a column with a unit', text: 'x,y,z,height_ft\n500000,3200000,125,410\n500004,3200003,131,430\n', points: P },
  { name: 'a header with a trailing comma on every line', text: 'point_id,x,y,elevation,\n1,500000,3200000,410,\n2,500004,3200003,430,\n', points: FT, warnings: [] },

  // ── Tab-separated names with a space in them ──────────────────────────────
  { name: 'tabs: Point ID, X, Y, Z, Intensity', text: 'Point ID\tX\tY\tZ\tIntensity\n1\t500000\t3200000\t125\t99\n2\t500004\t3200003\t131\t98\n', points: P, intensity: 99, warnings: [] },
  { name: 'tabs: Point ID, X, Y, Z', text: `Point ID\tX\tY\tZ\n${ID_TAB}`, points: P, warnings: [] },
  { name: 'tabs: Point ID, Easting, Northing, Elev', text: `Point ID\tEasting\tNorthing\tElev\n${ID_TAB}`, points: P },
  {
    name: 'tabs: Point ID, East, North, Elev is refused, not read with the id in x',
    text: `Point ID\tEast\tNorth\tElev\n${ID_TAB}`,
    refused: `The header names Elev but no x or y column (found: Point ID, East, North, Elev). ${NAME_THEM}`,
  },
  { name: 'tabs: a text column with a space in it under a mapped header', text: 'Point ID\tX\tY\tZ\nBM 1\t500000\t3200000\t125\nBM 2\t500004\t3200003\t131\n', points: P },

  // ── Comment lines of names ────────────────────────────────────────────────
  { name: '//X Y Z R G B, as CloudCompare writes it', text: `//X Y Z R G B\n${RGB_WS}`, points: P, rgb: [10, 20, 30], warnings: [], v071: true },
  { name: '//X Y Z', text: `//X Y Z\n${WS}`, points: P, warnings: [], v071: true },
  { name: '// X Y Z R G B with a space after the slashes', text: `// X Y Z R G B\n${RGB_WS}`, points: P, rgb: [10, 20, 30], warnings: [], v071: true },
  { name: '// X Y Z', text: `// X Y Z\n${WS}`, points: P, warnings: [], v071: true },
  { name: '% x y z', text: `% x y z\n${WS}`, points: P, warnings: [], v071: true },
  { name: '; x y z', text: `; x y z\n${WS}`, points: P, warnings: [], v071: true },
  { name: '// id x y z maps the id away from x', text: `// id x y z\n${ID_WS}`, points: P },
  { name: '//X Y Z over records with more fields is left alone', text: `//X Y Z\n${RGB_WS}`, points: P, rgb: [10, 20, 30], v071: true },
  { name: '# x y z', text: `# x y z\n${WS}`, points: P, warnings: [], v071: true },
  { name: '# id x y z, as numpy.savetxt writes it', text: `# id x y z\n${ID_WS}`, points: P, warnings: [] },
  { name: '# z y x is read in the order it names', text: '# z y x\n125 3200000 500000\n131 3200003 500004\n', points: P, warnings: [] },
  { name: '# id,x,y,z over comma records', text: `# id,x,y,z\n${ID_CSV}`, points: P },
  { name: 'the last comment counts: prose, then names', text: `# written by a tool\n# id x y z\n${ID_WS}`, points: P },
  { name: 'a prose comment of three words over three columns', text: `# exported by Tool\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'a prose comment that holds an axis letter', text: `# x marks spot\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'a prose comment that holds one column word', text: `# Name of site\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'a // prose comment', text: `// some prose here\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'a key: value comment is not a line of names', text: `# source: x y\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'names in a comment that is not the last one', text: `# id x y z\n# then prose follows here\n${ID_WS}`, points: P },
  // A comment of names keeps its mapping until the first record: metadata comments after it do not clear it.
  ...([
    ['the names alone', '# point_id x y z\n'],
    ['names, then a metadata comment', '# point_id x y z\n# instrument: total station\n'],
    ['a metadata comment, then names', '# instrument: total station\n# point_id x y z\n'],
    ['# columns:, then a metadata comment', '# columns: point_id x y z\n# instrument: total station\n'],
    ['names, then a prose comment and a // comment', '# point_id x y z\n# surveyed in the morning\n// crew two\n'],
    ['// names, then a metadata comment', '// point_id x y z\n# instrument: total station\n'],
    ['names, then the same names again', '# point_id x y z\n# instrument: total station\n# Point_ID X Y Z\n'],
  ] as const).map(([how, head]): Row => ({ name: `survey ids: ${how}`, text: `${head}17 500000 3200000 125\n18 500004 3200003 131\n`, points: P })),
  {
    name: 'two comments of names that map the columns differently are refused',
    text: `# point_id x y z\n# instrument: total station\n# x y z point_id\n${ID_WS}`,
    refused: 'Lines 1 and 3 name the columns in two different ways ("point_id x y z" and "x y z point_id"). Keep the one that matches the data.',
  },
  {
    name: 'a # columns: line and a comment of names that differ are refused',
    text: `# columns: x y z id\n# id x y z\n${ID_WS}`,
    refused: 'Lines 1 and 2 name the columns in two different ways ("x y z id" and "id x y z"). Keep the one that matches the data.',
  },
  {
    name: 'a comment of names and a later # columns: line that differ are refused',
    text: `// id x y z\n# columns: x y z id\n${ID_WS}`,
    refusedWith: 'Lines 1 and 2 name the columns in two different ways',
  },
  {
    name: '# Time x y over three columns is a header with no height',
    text: `# Time x y\n${WS}`,
    refused: 'The comment (Time, x, y) names x and y but no height column. Name the height column z or elevation. If the comment does not list the columns, remove it.',
  },
  {
    name: '# id x_ft y_ft z_ft',
    text: `# id x_ft y_ft z_ft\n${FT_WS}`,
    refusedWith: 'The comment (id, x_ft, y_ft, z_ft) names x_ft, y_ft and z_ft with a unit (ft)',
  },
  { name: '# id east north up', text: `# id east north up\n${FT_WS}`, refusedWith: 'and id is not a coordinate' },

  // ── # columns: declarations ───────────────────────────────────────────────
  { name: '# columns: point_id x y elevation over whitespace', text: `# columns: point_id x y elevation\n${FT_WS}`, points: FT, warnings: [] },
  { name: '# columns: point_id x y elevation over commas', text: `# columns: point_id x y elevation\n${FT_CSV}`, points: FT, warnings: [] },
  { name: '# columns: with commas between the names', text: `# columns: point_id,x,y,elevation\n${FT_CSV}`, points: FT },
  { name: '# Columns: id x y z', text: `# Columns: id x y z\n${ID_WS}`, points: P },
  { name: '# columns: 3 (x y z), a count and brackets', text: `# columns: 3 (x y z)\n${WS}`, points: P, warnings: [], v071: true },
  { name: '# columns: 4: id x y z, a count and a colon', text: `# columns: 4: id x y z\n${ID_WS}`, points: P },
  { name: '# columns: 3, a count and no names', text: `# columns: 3\n${WS}`, points: P, v071: true },
  { name: '# columns: x y z intensity', text: '# columns: x y z intensity\n500000 3200000 125 99\n', points: [P[0]!], intensity: 99 },
  ...['whitespace', 'comma'].map((kind): Row => ({
    name: `# columns: with altitude_ft over ${kind} records`,
    text: `# columns: point_id x y altitude_ft\n${kind === 'comma' ? FT_CSV : FT_WS}`,
    refused: `The header names x and y but no height column (found: point_id, x, y, altitude_ft). ${UNIT_FIX('altitude_ft')}`,
  })),
  ...['whitespace', 'comma'].map((kind): Row => ({
    name: `# columns: of unknown names over ${kind} records`,
    text: `# columns: p q s t\n${kind === 'comma' ? FT_CSV : FT_WS}`,
    refused: 'The "# columns:" line does not name x, y and z (found: p, q, s, t). Name the columns x, y and z (or easting, northing, elevation) in that line.',
  })),
  { name: '# columns: with an id and no coordinate', text: `# columns: id p q s\n${FT_WS}`, refused: `The header names no x, y or z column, and id is not a coordinate (found: id, p, q, s). ${NAME_FIX}` },
  { name: '# columns: id east north up', text: `# columns: id east north up\n${FT_WS}`, refusedWith: 'and id is not a coordinate (found: id, east, north, up)' },
  {
    name: '# columns: with unit suffixes',
    text: `# columns: point_id x_ft y_ft z_ft\n${FT_WS}`,
    refused: `The header names x_ft, y_ft and z_ft with a unit (ft) (found: point_id, x_ft, y_ft, z_ft). ${FT_NOT_READ('x')}`,
  },
  {
    name: '# columns: with two height names',
    text: '# columns: id elevation height x y\n7 125 126 500000 3200000\n',
    refusedWith: 'The header has more than one z column: elevation in column 2 and height in column 3 (found: id, elevation, height, x, y).',
  },

  // ── Headers that name some of x, y and z ──────────────────────────────────
  { name: 'id,x,y,altitude_ft', text: `id,x,y,altitude_ft\n${FT_CSV}`, refused: `The header names x and y but no height column (found: id, x, y, altitude_ft). ${UNIT_FIX('altitude_ft')}` },
  { name: 'point_id,x,y,altitude_ft', text: `point_id,x,y,altitude_ft\n${FT_CSV}`, refusedWith: 'The header names x and y but no height column (found: point_id, x, y, altitude_ft).' },
  { name: 'point_id,x,y,altitude_ft with a trailing comma on each record', text: 'point_id,x,y,altitude_ft\n1,500000,3200000,410,\n2,500004,3200003,430,\n', refusedWith: 'The header names x and y but no height column (found: point_id, x, y, altitude_ft).' },
  { name: 'a comma header naming x and y over records with more fields', text: 'id,x,y\n1,500000,3200000,410\n', refusedWith: 'The header names x and y but no height column (found: id, x, y).' },
  { name: 'a whitespace line naming two axes over as many fields', text: 'Profile x y\n500000 3200000 125\n', refused: 'The header names x and y but no height column (found: Profile, x, y). Name the height column z or elevation.' },
  { name: 'a whitespace header that names x and z but no y', text: 'id x north_ft z\n1 500000 3200000 125\n', refused: `The header names x and z but no y column (found: id, x, north_ft, z). ${NAME_THEM}` },
  { name: 'a header with only a height alias', text: 'id,elevation,note\n1,125,7\n', refusedWith: 'The header names elevation but no x or y column (found: id, elevation, note).' },
  { name: 'a header naming z twice', text: 'x,y,z,z\n500000,3200000,125,126\n', refused: 'The header has more than one z column: z in column 3 and z in column 4 (found: x, y, z, z). Rename or remove one of them.' },
  { name: 'a header with two height aliases and no z', text: 'x,y,elevation,height\n500000,3200000,125,126\n', refusedWith: 'The header has more than one z column: elevation in column 3 and height in column 4 (found: x, y, elevation, height).' },
  { name: 'a whitespace header naming lon and longitude', text: 'lon longitude lat z\n-105.1 -105.1 39.7 1600\n', refusedWith: 'The header has more than one x column: lon in column 1 and longitude in column 2 (found: lon, longitude, lat, z).' },
  { name: 'a suffixed height beside plain x and y', text: 'x,y,height_m\n500000,3200000,410\n', refused: `The header names x and y but no height column (found: x, y, height_m). ${UNIT_FIX('height_m')}` },
  {
    name: 'lat_deg,lon_deg,elevation is told to rename, not to convert',
    text: 'lat_deg,lon_deg,elevation\n19.4,-99.1,2240\n',
    refused: 'The header names elevation but no x or y column (found: lat_deg, lon_deg, elevation). lat_deg and lon_deg have a unit, which is not read. Rename lat_deg and lon_deg to lat and lon.',
  },
  {
    name: 'lon_deg,lat_deg,note',
    text: 'lon_deg,lat_deg,note\n-99.1,19.4,2240\n',
    refused: 'The header names lon_deg and lat_deg with a unit (deg) (found: lon_deg, lat_deg, note). Degrees in a column name are not read. Rename lon_deg and lat_deg to lon and lat. Name the height column z or elevation.',
  },
  { name: 'a mapped header over records with fewer fields than its names', text: `id x y z\n${WS}`, refused: 'The header has 4 names (id, x, y, z) but the first record (line 2) has 3 fields. Give every column a name, or remove the names that have no column.' },
  { name: 'X Y Z over six fields keeps the colour', text: `X Y Z\n${RGB_WS}`, points: P, rgb: [10, 20, 30], warnings: ['The header has 3 names (X, Y, Z) but the first record has 6 fields. Columns 4 to 6 were read as red, green and blue.'], v071: true },
  { name: 'a mapped header over records with more fields', text: `id x y z\n1 500000 3200000 125 7\n2 500004 3200003 131 7\n`, points: P, warnings: ['The header has 4 names (id, x, y, z) but the first record has 5 fields. The names were matched to the columns from the left.'] },

  // ── Names with a unit ─────────────────────────────────────────────────────
  { name: 'point_id,easting_m,northing_m,elevation_m', text: `point_id,easting_m,northing_m,elevation_m\n${FT_CSV}`, points: FT, warnings: [] },
  { name: 'point_id,x_ft,y_ft,z_ft', text: `point_id,x_ft,y_ft,z_ft\n${FT_CSV}`, refused: `The header names x_ft, y_ft and z_ft with a unit (ft) (found: point_id, x_ft, y_ft, z_ft). ${FT_NOT_READ('x')}` },
  { name: 'point_id x_ft y_ft z_ft over whitespace', text: `point_id x_ft y_ft z_ft\n${FT_WS}`, refusedWith: 'The header names x_ft, y_ft and z_ft with a unit (ft)' },
  { name: 'x_ft,y_ft,z_ft with no id, where position would have matched', text: 'x_ft,y_ft,z_ft\n500000,3200000,410\n', refusedWith: 'with a unit (ft) (found: x_ft, y_ft, z_ft)' },
  { name: 'x_ft y_ft z_ft over whitespace', text: `x_ft y_ft z_ft\n${WS}`, refusedWith: 'with a unit (ft) (found: x_ft, y_ft, z_ft)' },
  ...READ_UNIT_HEADERS.map((header): Row => ({ name: `id,${header}`, text: `id,${header}\n${FT_CSV}`, points: FT, warnings: [] })),
  ...FT_HEADERS.map(([header, x]): Row => {
    const n = header.split(',');
    return {
      name: `id,${header}`,
      text: `id,${header}\n${FT_CSV}`,
      refused: `The header names ${n[0]}, ${n[1]} and ${n[2]} with a unit (ft) (found: id, ${n.join(', ')}). ${FT_NOT_READ(x)}`,
    };
  }),
  { name: 'id,lon_deg,lat_deg,z_deg', text: `id,lon_deg,lat_deg,z_deg\n${FT_CSV}`, refused: `The header names lon_deg, lat_deg and z_deg with a unit (deg) (found: id, lon_deg, lat_deg, z_deg). Degrees in a column name are not read. ${NAME_THEM}` },
  { name: 'units as separate bracketed fields', text: 'x [m] y [m] z [m]\n500000 3200000 125\n', points: [P[0]!], warnings: [] },
  { name: 'a bracketed unit field is not a column of its own', text: `x [m] y [m] z [m]\n${RGB_WS}`, points: P, v071: true },
  { name: 'metres across with feet up', text: `point_id,easting_m,northing_m,elevation_ft\n${FT_CSV}`, refused: `The header names easting_m, northing_m and elevation_ft with different units (m, ft) (found: point_id, easting_m, northing_m, elevation_ft). ${ONE}` },
  { name: 'feet and US survey feet', text: 'x_ft,y_ft,z_usft\n500000,3200000,410\n', refusedWith: 'with different units (ft, usft)' },
  { name: 'the suffixed header with a trailing comma on each record', text: 'point_id,x_ft,y_ft,z_ft\n1,500000,3200000,410,\n2,500004,3200003,430,\n', refusedWith: 'with a unit (ft)' },
  { name: 'the suffixed header below a title line', text: `Site Alpha\npoint_id,x_ft,y_ft,z_ft\n${FT_CSV}`, refusedWith: 'with a unit (ft)' },

  // ── No axis named, and a column that is not a coordinate in the first three ─
  ...NOT_COORDINATE_HEADERS.map(([header, which]): Row => ({
    name: header,
    text: `${header}\n${NUMBERED(header)}`,
    refused: `The header names no x, y or z column, and ${which} ${which.includes(' and ') ? 'are not coordinates' : 'is not a coordinate'} (found: ${header.split(',').join(', ')}). ${NAME_FIX}`,
  })),
  { name: 'point_id east north up over whitespace', text: `point_id east north up\n${FT_WS}`, refusedWith: 'and point_id is not a coordinate' },
  { name: 'id east north up over whitespace', text: `id east north up\n${FT_WS}`, refusedWith: 'and id is not a coordinate' },
  { name: 'id,p,q,s below a title line', text: `Site Alpha\nid,p,q,s\n${FT_CSV}`, refusedWith: 'and id is not a coordinate' },
  { name: 'a title, then a header with units: the title does not hide it', text: `Red Rock Canyon\nid x_ft y_ft z_ft\n${FT_WS}`, refusedWith: 'The header names x_ft, y_ft and z_ft with a unit (ft)' },
  { name: 'a title naming two axes, then a header with units', text: `Profile x y\nid x_ft y_ft z_ft\n${FT_WS}`, refusedWith: 'The header names x_ft, y_ft and z_ft with a unit (ft)' },

  // ── Titles ────────────────────────────────────────────────────────────────
  { name: 'a title of three words, one a colour', text: `Red Rock Canyon\n${WS}`, points: P, warnings: [`The first line (Red Rock Canyon) names no x, y or z column and was read as a title. ${BY_POSITION}`], v071: true },
  { name: 'a title of three words, one of them name', text: `Name of site\n${WS}`, points: P, warnings: ['The first line (Name of site)'], v071: true },
  { name: 'a title of three words with point and index', text: `Point cloud index\n${WS}`, points: P, warnings: ['was read as a title'], v071: true },
  { name: 'a title with an axis letter over as many fields', text: `x marks spot\n${WS}`, points: P, warnings: ['was read as a title'], v071: true },
  { name: 'a title with an axis letter and more words than fields', text: `x marks the spot\n${WS}`, points: P, warnings: [], v071: true },
  ...['Site elevation survey', 'Height above ground', 'Ground elevation points', 'Elevation height survey', 'Station elevation survey'].map((title): Row => ({
    name: `a title that holds a height word: ${title}`, text: `${title}\n${WS}`, points: P, v071: true,
  })),
  { name: 'Site A 2023', text: `Site A 2023\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'a one-word title', text: `Survey\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'a title whose word count differs from the data', text: `Point cloud index file\n${WS}`, points: P, warnings: [], v071: true },
  { name: 'a title naming two axes over records with more fields', text: 'Profile x y\n500000 3200000 125 7\n500004 3200003 131 7\n', points: P, v071: true },
  { name: 'a full header after a title that names one axis', text: `Profile y\npoint_id,x,y,z\n${ID_CSV}`, points: P, warnings: [] },
  { name: 'a valid header below a title line', text: `Site Alpha\npoint_id,x,y,elevation\n${FT_CSV}`, points: FT, warnings: [] },

  // ── Names the reader does not know: read by position, and said ────────────
  { name: 'a header of unknown column names', text: `_e _n _h\n${WS}`, points: P, warnings: [`The header (_e, _n, _h) names no x, y or z column. ${BY_POSITION}`], v071: true },
  { name: 'unknown names over commas', text: `p,q,s\n${CSV}`, points: P, warnings: ['The header (p, q, s) names no x, y or z column.'], v071: true },
  { name: 'unknown names with another field count', text: `_p _q _s _t\n${WS}`, points: P, warnings: [`The header (_p, _q, _s, _t) names no x, y or z column and has 4 names where the first record has 3 fields. ${BY_POSITION}`], v071: true },
  { name: 'three names with an id over four whitespace fields', text: `id east north\n${ID_WS}`, points: ID_AS_X, warnings: [`The line of names (id, east, north) has 3 names but the first record has 4 fields, so it was not read as column names. ${BY_POSITION}`], v071: true },
  { name: 'a later line of unknown names replaces a refusal held from a title', text: `Profile x y\n_p _q _s\n${WS}`, points: P, warnings: ['The header (_p, _q, _s)'] },

  // ── Files that declare nothing ────────────────────────────────────────────
  { name: 'headerless commas', text: CSV, points: P, warnings: [], v071: true },
  { name: 'headerless whitespace', text: WS, points: P, warnings: [], v071: true },
  { name: 'headerless, id column included', text: ID_WS, points: ID_AS_X, warnings: [], v071: true },
  { name: 'a numeric first line cannot be told from data', text: `0,1,2\n${CSV}`, points: [[0, 1, 2], P[0]!], warnings: [], v071: true },
  { name: 'a point count on the first line', text: `2\n${WS}`, points: P, warnings: [], v071: true },
];

describe('point list headers', () => {
  it('has a name for every row, once', () => {
    const names = ROWS.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
    for (const r of ROWS) expect((r.points ? 1 : 0) + (r.refused ? 1 : 0) + (r.refusedWith ? 1 : 0), r.name).toBe(1);
  });

  it.each(ROWS.map((r) => [r.name, r] as const))('%s', async (_name, row) => {
    if (row.refused !== undefined) {
      expect(await refusal(row.text)).toBe(row.refused);
      return;
    }
    if (row.refusedWith !== undefined) {
      expect(await refusal(row.text)).toContain(row.refusedWith);
      return;
    }
    const got = await load(row.text);
    expect(got.points.length).toBe(row.points!.length);
    got.points.forEach((p, i) => p.forEach((v, a) => expect(v, `point ${i} axis ${a}`).toBeCloseTo(row.points![i]![a]!, 3)));
    if (row.rgb) expect(got.rgb).toEqual(row.rgb);
    if (row.intensity !== undefined) expect(got.intensity).toBe(row.intensity);
    if (row.warnings) {
      expect(got.warnings.length, got.warnings.join(' | ')).toBe(row.warnings.length);
      row.warnings.forEach((w, i) => expect(got.warnings[i]).toContain(w));
    }
  });

  it('never advises removing the header line', async () => {
    for (const row of ROWS) {
      if (row.points) continue;
      expect(await refusal(row.text), row.name).not.toMatch(/remove the header/i);
    }
  });

  it('advises putting x, y and z first only when the header names no axis', async () => {
    for (const row of ROWS) {
      if (row.points) continue;
      const msg = await refusal(row.text);
      if (msg.includes('put x, y and z first')) expect(msg, row.name).toContain('names no x, y or z column');
    }
  });

  it('reads the # columns comments OLV writes', async () => {
    for (const cols of ['x y z', 'x y z intensity', 'x y z intensity classification', 'x y z r g b intensity']) {
      const extra = cols.split(' ').slice(3).map(() => '7').join(' ');
      const got = await load(`# OpenLiDARViewer XYZ export\n# columns: ${cols}\n500000 3200000 125 ${extra}\n500004 3200003 131 ${extra}\n`);
      expect(got.points, cols).toEqual(P);
      expect(got.warnings, cols).toEqual([]);
    }
  });

  it('reads back the point lists OLV writes with their own coordinates', async () => {
    // Colour, intensity and class; then position only, where the last comment
    // line before the data must not be taken for a line of names.
    const full = new PointCloud({
      positions: Float32Array.from([0, 0, 410, 4, 3, 430]),
      origin: [500000, 3200000, 0],
      colors: Uint8Array.from([255, 0, 0, 0, 255, 0]),
      intensity: Uint16Array.from([100, 200]),
      classification: Uint8Array.from([2, 6]),
      sourceFormat: 'las',
      name: 'rt.las',
    });
    const bare = new PointCloud({ positions: Float32Array.from([0, 0, 410, 4, 3, 430]), origin: [500000, 3200000, 0], sourceFormat: 'las', name: 'bare.las' });
    for (const src of [full, bare]) {
      const g = cloudToGlobal(src);
      const texts: Record<string, string> = {
        'converter XYZ': writeXyz(g, 3),
        'converter ASC': writeAsc(g, { precision: 3, epsg: 32613 }),
        'quick XYZ': toXyz(src),
        'quick CSV': toCsv(src),
      };
      if (src === full) {
        expect(texts['converter ASC']).toContain('# columns: x y z intensity');
        expect(texts['quick XYZ']).toContain('# columns: x y z r g b intensity classification');
      }
      for (const [label, text] of Object.entries(texts)) {
        const got = await load(text);
        expect(got.points, `${src.name} ${label}`).toEqual(FT);
        expect(got.warnings, `${src.name} ${label}`).toEqual([]);
      }
    }
  });
});
