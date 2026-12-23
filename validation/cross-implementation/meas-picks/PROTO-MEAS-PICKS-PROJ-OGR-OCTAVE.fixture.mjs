#!/usr/bin/env node
/**
 * Writes the picked-point fixture of PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE.
 *
 *   node validation/cross-implementation/meas-picks/PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE.fixture.mjs [outDir]
 *
 * Two files: `.frames.json` (unit, up axis and CRS of each frame) and
 * `.cases.csv` (one measurement a row, vertices as source coordinates in the
 * frame's own units). No clock and no random source, so a rerun is identical.
 *
 * Every case is checked against the bounds the protocol derives its tolerances
 * from. A source coordinate is within 256 units of the floored minimum of its
 * frame, or exactly representable in 32 bits once that minimum is subtracted.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ID = 'PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE';
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const OUT = process.argv[2] ?? HERE;
const SURVEY = 'tests/fixtures/zenodo-15421291/OLV-DS-054-la03-sample.las';

const UTM12 = 'PROJCS["WGS 84 / UTM zone 12N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4326"]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-111],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","32612"]]';
const COLORADO = 'PROJCS["NAD83 / Colorado Central (ftUS)",GEOGCS["NAD83",DATUM["North_American_Datum_1983",SPHEROID["GRS 1980",6378137,298.257222101,AUTHORITY["EPSG","7019"]],AUTHORITY["EPSG","6269"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AUTHORITY["EPSG","4269"]],PROJECTION["Lambert_Conformal_Conic_2SP"],PARAMETER["latitude_of_origin",37.8333333333333],PARAMETER["central_meridian",-105.5],PARAMETER["standard_parallel_1",39.75],PARAMETER["standard_parallel_2",38.45],PARAMETER["false_easting",3000000],PARAMETER["false_northing",1000000],UNIT["US survey foot",0.304800609601219,AUTHORITY["EPSG","9003"]],AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","2232"]]';
const NAVD88_M = 'VERT_CS["NAVD88 height",VERT_DATUM["North American Vertical Datum 1988",2005,AUTHORITY["EPSG","5103"]],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Gravity-related height",UP],AUTHORITY["EPSG","5703"]]';
const NAVD88_FT = 'VERT_CS["NAVD88 height (ftUS)",VERT_DATUM["North American Vertical Datum 1988",2005,AUTHORITY["EPSG","5103"]],UNIT["US survey foot",0.304800609601219,AUTHORITY["EPSG","9003"]],AXIS["Gravity-related height",UP],AUTHORITY["EPSG","6360"]]';
const compound = (name, h, v) => `COMPD_CS["${name}",${h},${v}]`;

/** Units are named, never given as a factor: each side supplies its own factor. */
const FRAMES = [
  { id: 'UTM-M', horizontalUnit: 'metre', verticalUnit: 'metre', up: 'z', wkt: compound('WGS 84 / UTM zone 12N + NAVD88 height', UTM12, NAVD88_M), base: [431200, 4512800, 1650] },
  { id: 'SPCS-USFT', horizontalUnit: 'us-survey-foot', verticalUnit: 'us-survey-foot', up: 'z', wkt: compound('NAD83 / Colorado Central (ftUS) + NAVD88 height (ftUS)', COLORADO, NAVD88_FT), base: [3120400, 1692300, 5280] },
  { id: 'UTM-M-USFT', horizontalUnit: 'metre', verticalUnit: 'us-survey-foot', up: 'z', wkt: compound('WGS 84 / UTM zone 12N + NAVD88 height (ftUS)', UTM12, NAVD88_FT), base: [431900, 4513600, 5410] },
  { id: 'MESH-YUP-FT-M', horizontalUnit: 'foot', verticalUnit: 'metre', up: 'y', wkt: null, base: [-350, 12, 875] },
  { id: 'LA03-M', horizontalUnit: 'metre', verticalUnit: 'metre', up: 'z', wkt: null, sourceFile: SURVEY },
];

const q = 1 / 1024;
/** [case suffix, kind, vertices as offsets from the frame base]. */
const CASES = {
  'UTM-M': [
    ['D1', 'distance', [0.137, 0.254, 0.311], [121.873, 88.412, 15.027]],
    ['D2', 'distance', [33.415, 71.208, 2.106], [33.415, 71.208, 25.523]],
    ['D3', 'distance', [5.001, 6.002, 1.0], [5.002, 6.003, 1.001]],
    ['D4', 'distance', [0.5, 0.25, 0.5], [6000.5 + q, 2400.25, 128.125]],
    ['D5', 'distance', [40.204, 10.117, 0.408], [44.931, 12.655, 98.713]],
    ['H1', 'height', [12.345, 20.118, 3.207], [98.764, 41.902, 47.915]],
    ['H2', 'height', [98.764, 41.902, 151.338], [12.345, 20.118, 3.207]],
    ['H3', 'height', [2.106, 3.317, 10.501], [198.442, 160.735, 10.504]],
    ['A1', 'angle', [80.114, 12.302, 4.871], [21.508, 33.746, 9.225], [45.673, 120.918, 60.102]],
    ['A2', 'angle', [112.33, 40.271, 71.65], [60.414, 60.862, 20.307], [10.226, 95.118, 38.944]],
    ['A3', 'angle', [80, 16, 8], [16, 16, 8], [80, 16 + q, 8]],
    ['A4', 'angle', [16, 32, 8], [80, 32, 8], [144, 32 + q, 8]],
    ['A5', 'angle', [16, 32, 8], [48, 48, 24], [80, 64, 40]],
    ['A6', 'angle', [48, 48, 24], [48, 48, 24], [80, 64, 40]],
    ['B1', 'box', [10.213, 8.407, 1.115], [57.902, 91.336, 13.248]],
    ['B2', 'box', [57.902, 8.407, 13.248], [10.213, 91.336, 1.115]],
    ['B3', 'box', [20.5, 30.25, 6.001], [140.744, 72.118, 6.022]],
  ],
  'SPCS-USFT': [
    ['D1', 'distance', [0.112, 0.348, 0.271], [201.664, 143.208, 38.419]],
    ['D2', 'distance', [0.5, 0.25, 0.5], [7800.5, 3900.25 + q, 212.375]],
    ['D3', 'distance', [150.227, 88.614, 12.205], [31.418, 190.553, 240.116]],
    ['H1', 'height', [10.118, 14.206, 0.915], [60.447, 91.35, 233.602]],
    ['H2', 'height', [60.447, 91.35, 188.214], [10.118, 14.206, 20.609]],
    ['A1', 'angle', [201.33, 48.119, 10.226], [90.418, 60.733, 44.908], [120.552, 230.817, 90.341]],
    ['A2', 'angle', [16, 16, 8], [144, 80, 40], [240, 16 + q, 104]],
    ['B1', 'box', [30.118, 40.226, 5.337], [198.402, 171.905, 88.614]],
    ['B2', 'box', [198.402, 40.226, 61.09], [110.337, 171.905, 5.337]],
  ],
  'UTM-M-USFT': [
    ['D1', 'distance', [0.208, 0.417, 0.119], [70.332, 51.804, 211.906]],
    ['D2', 'distance', [44.902, 30.118, 200.337], [101.225, 88.473, 3.418]],
    ['H1', 'height', [8.116, 9.227, 1.338], [130.449, 77.551, 240.662]],
    ['H2', 'height', [130.449, 77.551, 199.773], [8.116, 9.227, 40.884]],
    ['A1', 'angle', [90.225, 18.336, 6.447], [30.114, 18.336, 6.447], [90.225, 18.336, 203.663]],
    ['A2', 'angle', [15.337, 120.448, 190.559], [70.661, 60.772, 90.883], [140.994, 30.105, 220.216]],
    ['A3', 'angle', [80, 16, 8], [16, 16, 8], [80, 16, 8 + 4 * q]],
    ['B1', 'box', [12.327, 22.438, 30.549], [101.65, 90.761, 152.872]],
    ['B2', 'box', [101.65, 22.438, 240.113], [40.983, 61.094, 239.905]],
  ],
  'MESH-YUP-FT-M': [
    ['D1', 'distance', [0.331, 0.442, 0.553], [160.664, 38.775, 91.886]],
    ['D2', 'distance', [120.997, 88.108, 14.219], [60.32, 2.431, 200.542]],
    ['H1', 'height', [10.653, 5.764, 20.875], [190.986, 104.097, 61.208]],
    ['H2', 'height', [190.986, 73.319, 61.208], [10.653, 5.764, 220.875]],
    ['A1', 'angle', [180.43, 6.541, 30.652], [60.763, 6.541, 30.652], [180.43, 61.874, 30.652]],
    ['A2', 'angle', [30.985, 70.096, 210.107], [90.218, 20.329, 100.43], [220.541, 44.652, 20.763]],
    ['A3', 'angle', [32, 16, 48], [32, 16, 48], [96, 24, 80]],
    ['B1', 'box', [40.874, 3.985, 50.096], [171.207, 49.318, 131.429]],
    ['B2', 'box', [171.207, 91.54, 50.096], [90.651, 12.762, 220.873]],
  ],
};

/** Plain decimal text of base + offset: exact for a multiple of 1/1024, else the four decimals written. */
function coordinate(base, offset) {
  return Number.isInteger(offset * 1024) ? String(base + offset) : String(Number((base + offset).toFixed(4)));
}

/** The survey sample's records as decimal text, from the stored integers. */
function surveyPoints() {
  const b = readFileSync(join(ROOT, SURVEY));
  const at = b.readUInt32LE(96);
  const length = b.readUInt16LE(105);
  const count = b.readUInt32LE(107);
  const scale = [131, 139, 147].map((o) => b.readDoubleLE(o));
  const offset = [155, 163, 171].map((o) => b.readDoubleLE(o));
  if (!scale.every((s) => s === 0.0001) || !offset.every(Number.isInteger)) throw new Error('the sample is not stored at 0.0001 m on whole offsets');
  const min = [187, 203, 219].map((o) => Math.floor(b.readDoubleLE(o)));
  const text = (units) => {
    const a = Math.abs(units);
    return `${units < 0 ? '-' : ''}${Math.floor(a / 10000)}.${String(a % 10000).padStart(4, '0')}`;
  };
  const points = Array.from({ length: count }, (_, i) => [0, 1, 2].map((k) => text(offset[k] * 10000 + b.readInt32LE(at + i * length + 4 * k))));
  return { points, min };
}

/** A fixed linear congruential sequence over the sample's record numbers. */
function indexSequence(count) {
  let s = 20261222;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return (s >>> 8) % count;
  };
}

function surveyCases() {
  const { points, min } = surveyPoints();
  const next = indexSequence(points.length);
  const num = (i) => points[i].map(Number);
  const sides = (i, j) => { const a = num(i), b = num(j); return a.map((v, k) => Math.abs(v - b[k])); };
  const apart = (i, j) => Math.max(...sides(i, j));
  const take = (n, kind, letter, vertices, admit) => {
    const out = [];
    while (out.length < n) {
      const ids = Array.from({ length: vertices }, next);
      if (admit(ids)) out.push([`${letter}${out.length + 1}`, kind, ids]);
    }
    return out;
  };
  const rows = [
    ...take(8, 'distance', 'D', 2, ([i, j]) => apart(i, j) >= 0.05),
    ...take(6, 'height', 'H', 2, ([i, j]) => sides(i, j)[2] >= 0.01),
    ...take(6, 'angle', 'A', 3, ([i, j, k]) => apart(i, j) >= 10 && apart(k, j) >= 10),
    ...take(5, 'box', 'B', 2, ([i, j]) => { const [w, d, h] = sides(i, j); return Math.min(w, d, h) >= 0.05 && w * d + d * h + w * h >= 1; }),
  ];
  return { rows: rows.map(([s, kind, ids]) => ({ caseId: `LA03-M-${s}`, kind, frame: 'LA03-M', ids, vertices: ids.map((i) => points[i]) })), min };
}

const survey = surveyCases();
const rows = [
  ...Object.entries(CASES).flatMap(([frame, list]) => {
    const { base } = FRAMES.find((f) => f.id === frame);
    return list.map(([s, kind, ...pts]) => ({
      caseId: `${frame}-${s}`, kind, frame, ids: [], vertices: pts.map((p) => p.map((v, k) => coordinate(base[k], v))),
    }));
  }),
  ...survey.rows,
];

for (const f of FRAMES) {
  const vertices = rows.filter((r) => r.frame === f.id).flatMap((r) => r.vertices.map((p) => p.map(Number)));
  const min = f.id === 'LA03-M' ? survey.min : [0, 1, 2].map((k) => Math.floor(Math.min(...vertices.map((p) => p[k]))));
  for (const p of vertices) {
    p.forEach((v, k) => {
      const held = v - min[k];
      if (Math.abs(held) >= 256 && Math.fround(held) !== held) throw new Error(`${f.id}: ${v} is outside the position bound`);
    });
  }
}

// The angle and volume tolerances assume an arm of 10 m and a box of 1 m2 half
// surface wherever a coordinate is not exact in 32 bits. A foot counts as 0.3 m.
for (const r of rows) {
  const f = FRAMES.find((x) => x.id === r.frame);
  const p = r.vertices.map((v) => v.map((c, k) => Number(c) * ((k === (f.up === 'y' ? 1 : 2) ? f.verticalUnit : f.horizontalUnit) === 'metre' ? 1 : 0.3)));
  if (r.vertices.flat().every((c) => Number.isInteger(Number(c) * 1024))) continue;
  if (r.kind === 'angle' && [0, 2].some((i) => Math.hypot(...p[i].map((c, k) => c - p[1][k])) < 10)) throw new Error(`${r.caseId}: an arm is under 10 m`);
  if (r.kind === 'box') {
    const [w, d, h] = p[0].map((c, k) => Math.abs(c - p[1][k]));
    if (w * d + d * h + w * h < 1) throw new Error(`${r.caseId}: half the box surface is under 1 m2`);
  }
}

const header = ['caseId', 'kind', 'frame', 'recordA', 'recordB', 'recordC', 'ax', 'ay', 'az', 'bx', 'by', 'bz', 'cx', 'cy', 'cz'];
const pad = (list, n) => [...list, ...Array.from({ length: n - list.length }, () => '')];
const csv = [header, ...rows.map((r) => [r.caseId, r.kind, r.frame, ...pad(r.ids, 3), ...pad(r.vertices.flat(), 9)])].map((r) => r.join(',')).join('\n');
writeFileSync(join(OUT, `${ID}.cases.csv`), `${csv}\n`);
writeFileSync(join(OUT, `${ID}.frames.json`), `${JSON.stringify({ frames: FRAMES.map(({ base: _base, ...f }) => f) }, null, 2)}\n`);
