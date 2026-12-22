#!/usr/bin/env node
/**
 * gen-epsg-crs-tables.mjs: regenerates the EPSG tables the LAS and ASCII
 * writers read to decide what kind of CRS a code names and which OGC WKT
 * describes it.
 *
 *   src/convert/geographicEpsgCodes.ts  geographic 2D and 3D codes, and the
 *                                       ones whose angular unit is the grad
 *   src/convert/epsgCrsKindTable.ts     projected, geocentric, compound,
 *                                       vertical and engineering codes, and
 *                                       the projected codes not in metres
 *   src/geo/epsgVerticalNameTable.ts    the names of each vertical CRS, the
 *                                       numbers, geoid models and qualifying
 *                                       words in them, and the depth codes
 *   src/io/epsgWktTable.ts              WKT1 for the geographic, geocentric
 *                                       and vertical codes stored whole
 *   src/io/epsgProjectedWktTable.ts     WKT1 for the projected codes, packed
 *                                       (unpacked by src/io/epsgProjectedWkt.ts)
 *
 * Inputs: PROJ's proj.db (read with the sqlite3 CLI) and `projinfo`. The
 * database is the first proj.db on `projinfo --searchpaths`, or PROJ_DB when
 * set. Every WKT the tables can produce is rebuilt here with the app's own
 * module and compared with `projinfo EPSG:<code> -o WKT1_GDAL`, for every code;
 * the script stops on the first difference, so a committed table only holds
 * strings PROJ produced.
 *
 * Run: node scripts/gen-epsg-crs-tables.mjs          rewrite the tables
 *      node scripts/gen-epsg-crs-tables.mjs --check  compare the committed
 *                                                    tables, write nothing
 * Needs Node 22.18 or later, which loads the .ts module directly.
 */

import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { nameQualifiers, verticalNameKey } from '../src/geo/verticalNames.ts';
import { readProjectedWkt } from '../src/io/epsgProjectedWkt.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CHECK = process.argv.includes('--check');
const stale = [];
/** Write a generated file, or with --check compare it with the committed one. */
function emit(path, text) {
  if (!CHECK) writeFileSync(path, text);
  else if (!existsSync(path) || readFileSync(path, 'utf8') !== text) stale.push(path);
}

function findDb() {
  if (process.env.PROJ_DB) return process.env.PROJ_DB;
  const paths = execFileSync('projinfo', ['--searchpaths'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const p of paths) if (existsSync(join(p, 'proj.db'))) return join(p, 'proj.db');
  throw new Error('proj.db not found; set PROJ_DB');
}

const DB = findDb();
const sql = (q) => execFileSync('sqlite3', [DB, q], { encoding: 'utf8' }).split('\n').filter(Boolean);
const meta = Object.fromEntries(sql("select key, value from metadata").map((l) => l.split('|')));
const EPSG_VERSION = meta['EPSG.VERSION'];
const EPSG_DATE = meta['EPSG.DATE'];
const PROJ_VERSION = meta['PROJ.VERSION'];

const codes = (q) => sql(q).map(Number).sort((a, b) => a - b);

/** Fold sorted integers into flattened inclusive ranges. */
function ranges(list) {
  const out = [];
  for (const c of list) {
    if (out.length > 0 && out[out.length - 1] === c - 1) out[out.length - 1] = c;
    else out.push(c, c);
  }
  return out;
}

function formatRanges(name, doc, list) {
  const r = ranges(list);
  const pairs = [];
  for (let i = 0; i < r.length; i += 2) pairs.push(`${r[i]},${r[i + 1]}`);
  const lines = [];
  for (let i = 0; i < pairs.length; i += 8) lines.push(`  ${pairs.slice(i, i + 8).join(', ')},`);
  return `/** ${doc} ${list.length} codes in ${r.length / 2} ranges. */\nexport const ${name}: readonly number[] = [\n${lines.join('\n')}\n];\n`;
}

const AXIS_UNIT = (table, where) =>
  `select cast(c.code as int), a.uom_code from ${table} c join axis a
     on a.coordinate_system_auth_name = c.coordinate_system_auth_name
    and a.coordinate_system_code = c.coordinate_system_code
    and a.coordinate_system_order = 1
  where c.auth_name = 'EPSG' ${where} order by 1`;

const geographic = codes("select cast(code as int) from geodetic_crs where auth_name='EPSG' and type in ('geographic 2D','geographic 3D')");
const geographicGrad = sql(AXIS_UNIT('geodetic_crs', "and c.type in ('geographic 2D','geographic 3D')"))
  .map((l) => l.split('|'))
  .filter(([, u]) => u === '9105')
  .map(([c]) => Number(c));
const projected = codes("select cast(code as int) from projected_crs where auth_name='EPSG'");
const geocentric = codes("select cast(code as int) from geodetic_crs where auth_name='EPSG' and type='geocentric'");
const compound = codes("select cast(code as int) from compound_crs where auth_name='EPSG'");
const vertical = codes("select cast(code as int) from vertical_crs where auth_name='EPSG'");
const engineering = codes("select cast(code as int) from engineering_crs where auth_name='EPSG'");
const projectedUnits = sql(AXIS_UNIT('projected_crs', '')).map((l) => l.split('|').map(Number));
const byUnit = (u) => projectedUnits.filter(([, unit]) => unit === u).map(([c]) => c);
const otherUnit = projectedUnits.filter(([, unit]) => ![9001, 9002, 9003].includes(unit)).map(([c]) => c);

const source = `the EPSG dataset ${EPSG_VERSION} (${EPSG_DATE}) as shipped in PROJ ${PROJ_VERSION}'s proj.db`;
const banner = (what) =>
  `/**\n * ${what}\n *\n * Source: the EPSG dataset ${EPSG_VERSION} (${EPSG_DATE}) as shipped in PROJ\n * ${PROJ_VERSION}'s proj.db, deprecated codes included (files written before a\n * code was deprecated still carry it). Generated by\n * scripts/gen-epsg-crs-tables.mjs; do not edit by hand.\n */\n`;

emit(
  join(ROOT, 'src/convert/geographicEpsgCodes.ts'),
  banner('geographicEpsgCodes.ts: the EPSG codes whose CRS is geographic (2D or 3D,\n * longitude/latitude in angular units).') +
    `\n/** The EPSG dataset version these tables were generated from. */\nexport const EPSG_DATASET_VERSION = '${EPSG_VERSION}';\n\n` +
    formatRanges('GEOGRAPHIC_EPSG_RANGES', 'Geographic 2D and 3D CRS codes, flattened inclusive [first, last] pairs.', geographic) +
    '\n' +
    formatRanges('GEOGRAPHIC_GRAD_EPSG_RANGES', 'Geographic CRS codes whose angular unit is the grad rather than the degree.', geographicGrad),
);

emit(
  join(ROOT, 'src/convert/epsgCrsKindTable.ts'),
  banner('epsgCrsKindTable.ts: the EPSG codes of every CRS kind other than geographic,\n * and the projected codes whose linear unit is not the metre.') +
    '\n' +
    [
      formatRanges('PROJECTED_EPSG_RANGES', 'Projected CRS codes.', projected),
      formatRanges('GEOCENTRIC_EPSG_RANGES', 'Geocentric (ECEF) CRS codes.', geocentric),
      formatRanges('COMPOUND_EPSG_RANGES', 'Compound (horizontal + vertical) CRS codes.', compound),
      formatRanges('VERTICAL_EPSG_RANGES', 'Vertical CRS codes.', vertical),
      formatRanges('ENGINEERING_EPSG_RANGES', 'Engineering CRS codes.', engineering),
      formatRanges('PROJECTED_FOOT_EPSG_RANGES', 'Projected CRS codes in the international foot (EPSG 9002).', byUnit(9002)),
      formatRanges('PROJECTED_US_FOOT_EPSG_RANGES', 'Projected CRS codes in the US survey foot (EPSG 9003).', byUnit(9003)),
      formatRanges('PROJECTED_OTHER_UNIT_EPSG_RANGES', 'Projected CRS codes in a linear unit other than the metre or either foot.', otherUnit),
    ].join('\n'),
);

// ── Vertical CRS names ────────────────────────────────────────────────────

/**
 * Names the EPSG dataset gives a code in another version than this one: v13.102
 * (PROJ 9.9.0) for 5941, 9287, 9288 and 9651, and v10.028 (PROJ 8.1.1) for the
 * others.
 */
const OTHER_VERSION_NAMES = {
  5193: ['Incheon height', 'Incheon'],
  5774: ['NG-L height', 'Nivellement General du Luxembourg'],
  5941: ['NN2000:2018 height', 'Norway Normal Null 2000:2018'],
  9245: ['CGVD2013(CGG2013a) height', 'Canadian Geodetic Vertical Datum of 2013 (CGG2013a)'],
  9287: ['LAT-NLD depth'],
  9288: ['MSL-NLD depth'],
  9471: ['INAGeoid2020 height', 'Indonesian Geoid 2020'],
  9651: ['PL-EVRF2007 height'],
};

const verticalRows = sql(`select v.code, v.name, d.name from vertical_crs v
    join vertical_datum d on d.auth_name = v.datum_auth_name and d.code = v.datum_code
  where v.auth_name = 'EPSG' order by cast(v.code as int)`)
  .map((l) => l.split('|'))
  .map(([code, ...names]) => ({ code: Number(code), names: [...names, ...(OTHER_VERSION_NAMES[code] ?? [])] }));
// The Esri name of a code is one of its names too. One that begins the EPSG
// name of another code ("Baltic", "Dunedin", "IGN_1988") does not say which of
// them it is, so it is listed for all of them.
const epsgKeys = verticalRows.flatMap(({ code, names }) => names.map((n) => [code, verticalNameKey(n)]));
for (const [code, esri] of sql(`select code, alt_name from alias_name
  where table_name = 'vertical_crs' and auth_name = 'EPSG' and source = 'ESRI' order by alt_name`).map((l) => l.split('|'))) {
  const key = verticalNameKey(esri);
  // A name the EPSG dataset has in full is that one code's or datum's.
  const others = epsgKeys.some(([, k]) => k === key) ? [] : epsgKeys.filter(([, k]) => k.startsWith(key)).map(([c]) => c);
  for (const row of verticalRows.filter((r) => r.code === Number(code) || others.includes(r.code))) row.names.push(esri);
}

/** Per code, the keys src/geo/verticalNames.ts gives its names, to compare with the key of a file's label. */
const verticalKeys = verticalRows.map(({ code, names }) => `${code}:${[...new Set(names.map(verticalNameKey))].join(',')}`);

/** Per code, what its names state, as src/geo/verticalNames.ts reads a file's label. */
const verticalNames = verticalRows
  .map(({ code, names }) => {
    const stated = names.map(nameQualifiers).flatMap((n) => [...n.models, ...n.numbers, ...n.words]);
    return [code, [...new Set(stated)].sort()];
  })
  .filter(([, stated]) => stated.length > 0)
  .map(([code, stated]) => `${code}:${stated.join(',')}`);

const depthCodes = codes(`select cast(c.code as int) from vertical_crs c join axis a
     on a.coordinate_system_auth_name = c.coordinate_system_auth_name and a.coordinate_system_code = c.coordinate_system_code
  where c.auth_name = 'EPSG' and a.orientation = 'down'`);
const wrapEntries = (entries) => entries.join(' ').replace(/(.{1,120}) /g, '$1\n');

emit(
  join(ROOT, 'src/geo/epsgVerticalNameTable.ts'),
  banner('epsgVerticalNameTable.ts: the names of the vertical CRSs, what those names\n * state beside the datum, and the codes whose axis is a depth.') +
    `\n/**
 * ${verticalKeys.length} codes, each as code:key,key from the EPSG name of the CRS, the name of its
 * datum, its Esri name and its name in another EPSG version, as verticalNameKey
 * in verticalNames.ts writes them.
 */
export const EPSG_VERTICAL_NAMES = \`${wrapEntries(verticalKeys)}\`;

/**
 * ${verticalNames.length} codes, each as code:qualifier,qualifier from the same names, as
 * nameQualifiers in verticalNames.ts reads them. A vertical code not listed has
 * none.
 */
export const EPSG_VERTICAL_NAME_QUALIFIERS = \`${wrapEntries(verticalNames)}\`;

/** The ${depthCodes.length} vertical CRSs whose axis points down. */
export const EPSG_DEPTH_CODES: readonly number[] = [
${wrapList(depthCodes)}
];
`,
);

// ── WKT ───────────────────────────────────────────────────────────────────

const wktCache = new Map();
function projWkt(id) {
  if (!wktCache.has(id)) {
    const out = execFileSync('projinfo', [id, '-o', 'WKT1_GDAL', '--single-line', '-q'], { encoding: 'utf8' }).trim();
    wktCache.set(id, out);
  }
  return wktCache.get(id);
}

/**
 * Codes stored whole: the geographic and geocentric CRS of the built-in
 * registry (src/convert/epsg.ts), and ETRS89 / UTM zone 38N, a deprecated code
 * that the projected set below leaves out and existing files carry.
 */
const STATIC_CODES = [4326, 4269, 4267, 4258, 4283, 7844, 4167, 4490, 6318, 4978, 25838];

const demSrc = readFileSync(join(ROOT, 'src/terrain/export/demGeoTiff.ts'), 'utf8');
// indexOf returns -1 for a marker that is gone, and slice(-1) would then read the
// last character of the file and yield no codes. Fail loudly instead of
// generating a table with no vertical CRS.
const VERTICAL_MARKER = 'export const VERTICAL_CRS_UNITS';
const verticalStart = demSrc.indexOf(VERTICAL_MARKER);
if (verticalStart === -1) {
  throw new Error(`src/terrain/export/demGeoTiff.ts no longer contains "${VERTICAL_MARKER}"; update the vertical code scan.`);
}
const vtable = demSrc.slice(verticalStart);
const verticalEnd = vtable.indexOf('};');
if (verticalEnd === -1) {
  throw new Error(`The ${VERTICAL_MARKER} table in src/terrain/export/demGeoTiff.ts has no closing "};".`);
}
const verticalCodes = [...vtable.slice(0, verticalEnd).matchAll(/^\s+(\d+): \{/gm)].map((m) => Number(m[1]));
if (verticalCodes.length === 0) {
  throw new Error(`No vertical CRS codes were read from ${VERTICAL_MARKER}; the table layout changed.`);
}

const staticWkt = Object.fromEntries(STATIC_CODES.map((c) => [c, projWkt(`EPSG:${c}`)]));
const vertWkt = Object.fromEntries(verticalCodes.map((c) => [c, projWkt(`EPSG:${c}`)]));
for (const [c, w] of Object.entries(vertWkt)) {
  if (!w.startsWith('VERT_CS[')) throw new Error(`EPSG:${c} is not a VERT_CS: ${w.slice(0, 40)}`);
}

// ── Projected CRS ─────────────────────────────────────────────────────────

/**
 * The projected codes held as WKT. The rule, applied to every projected CRS in
 * the EPSG dataset:
 *
 *   1. the code is not deprecated;
 *   2. its axes are in metres, international feet or US survey feet, the units
 *      a LAS file's horizontal unit can be checked against;
 *   3. projinfo writes it as WKT1_GDAL;
 *   4. PROJ reads that WKT1 back as the same projection: the PROJ string of the
 *      WKT equals the PROJ string of the code. A WKT1 that loses a false
 *      origin, a parameter or the projection method fails here. The +towgs84
 *      term is left out of the comparison: projinfo adds it from the
 *      transformations it finds over the area of use, which a WKT string does
 *      not carry, and the datum is held by its EPSG code in the WKT;
 *   5. PROJ reads that WKT1 back with the axes of the code. The PROJ string
 *      does not state them for every projection, and a WKT1 with no AXIS clause
 *      reads as an easting and a northing, so a grid counted south and west
 *      (EPSG:8044) would be placed elsewhere. Order is not compared between an
 *      easting and a northing: LAS and .prj readers take x as the easting and y
 *      as the northing whichever the code lists first.
 */
const withoutShift = (proj) => proj.replace(/ \+towgs84=\S+/, '');
/** Two axes as compared: a northing before an easting is the same pair. */
const axisPair = (first, second) => (first === 'north' && second === 'east' ? 'east,north' : `${first},${second}`);
/** What each projected code counts along its axes, from EPSG's axis names (Easting, Northing, Southing, Westing). */
const axesOf = new Map(
  sql(`select cast(p.code as int), a.name, b.name from projected_crs p
     join axis a on a.coordinate_system_auth_name = p.coordinate_system_auth_name
      and a.coordinate_system_code = p.coordinate_system_code and a.coordinate_system_order = 1
     join axis b on b.coordinate_system_auth_name = p.coordinate_system_auth_name
      and b.coordinate_system_code = p.coordinate_system_code and b.coordinate_system_order = 2
   where p.auth_name = 'EPSG'`).map((l) => {
    const [code, first, second] = l.split('|');
    return [Number(code), axisPair(...[first, second].map((n) => n.toLowerCase().replace(/ing$/, '')))];
  }),
);
const run = promisify(execFile);
async function projinfo(id, form) {
  return (await run('projinfo', [id, '-o', form, '--single-line', '-q'], { encoding: 'utf8' })).stdout.trim();
}
/**
 * What PROJ counts along the two projected axes of a WKT2 string; the base CRS
 * states none. An axis with a MERIDIAN is a polar one, whose direction is north
 * or south for both, so its (E) or (N) says which it is.
 */
const readAxes = (wkt2) =>
  axisPair(...[...wkt2.matchAll(/AXIS\["([^"]*)",(\w+)(,MERIDIAN)?/g)].slice(0, 2)
    .map(([, name, direction, polar]) => (polar ? { '(E)': 'east', '(N)': 'north' }[name] : direction)));

const named = new Set([...byUnit(9001), ...byUnit(9002), ...byUnit(9003)]);
const current = codes("select cast(code as int) from projected_crs where auth_name='EPSG' and deprecated=0").filter((c) => named.has(c));
const answers = new Array(current.length);
let nextIndex = 0;
async function worker() {
  while (nextIndex < current.length) {
    const i = nextIndex++;
    const id = `EPSG:${current[i]}`;
    const wkt = await projinfo(id, 'WKT1_GDAL');
    if (!wkt.startsWith('PROJCS[')) {
      answers[i] = { fault: 'noWkt' };
      continue;
    }
    const direct = await projinfo(id, 'PROJ');
    const same = direct.startsWith('+proj=') && withoutShift(await projinfo(wkt, 'PROJ')) === withoutShift(direct)
      && readAxes(await projinfo(wkt, 'WKT2:2019')) === axesOf.get(current[i]);
    answers[i] = same ? { wkt } : { fault: 'changed' };
  }
}
await Promise.all(Array.from({ length: Math.max(1, availableParallelism() >> 1) }, worker));

const projectedWkt = new Map();
const refused = { noWkt: [], changed: [] };
current.forEach((c, i) => {
  if (answers[i].wkt) projectedWkt.set(c, answers[i].wkt);
  else refused[answers[i].fault].push(c);
});

// Every State Plane zone of the four NAD83 realisations must be held.
const statePlane = codes(
  `select cast(p.code as int) from projected_crs p
     join conversion_table c on c.auth_name = p.conversion_auth_name and c.code = p.conversion_code
     join geodetic_crs g on g.auth_name = p.geodetic_crs_auth_name and g.code = p.geodetic_crs_code
   where p.auth_name = 'EPSG' and p.deprecated = 0 and c.name like 'SPCS83%'
     and g.name in ('NAD83', 'NAD83(HARN)', 'NAD83(NSRS2007)', 'NAD83(2011)')`,
);
const missingZones = statePlane.filter((c) => !projectedWkt.has(c));
if (statePlane.length === 0 || missingZones.length > 0) {
  throw new Error(`State Plane codes with no WKT: ${missingZones.join(', ') || 'none were read from proj.db'}`);
}

const PROJCS =
  /^PROJCS\["([^"]*)",GEOGCS\["([^"]*)",DATUM\["([^"]*)",(SPHEROID\[.*?\](?:,TOWGS84\[[^\]]*\])?),AUTHORITY\["EPSG","(\d+)"\]\],(PRIMEM\[.*?\]\],UNIT\[.*?\]\]),AUTHORITY\["EPSG","(\d+)"\]\],(PROJECTION\[.*),AUTHORITY\["EPSG","(\d+)"\]\]$/;

/** Split the WKT strings into the shared parts src/io/epsgProjectedWkt.ts joins. */
function packProjected(wkts) {
  const pool = () => {
    const seen = new Map();
    return { at: (k) => (seen.has(k) ? seen.get(k) : (seen.set(k, seen.size), seen.size - 1)), list: () => [...seen.keys()] };
  };
  const [spheroids, frames, bases, shapes, grids] = [pool(), pool(), pool(), pool(), pool()];
  const runs = [];
  for (const [code, wkt] of wkts) {
    const m = PROJCS.exec(wkt);
    if (!m || Number(m[9]) !== code) throw new Error(`EPSG:${code} does not have the expected WKT1 layout: ${wkt}`);
    const [, name, base, datum, spheroid, datumCode, frame, baseCode, projection] = m;
    if (/[|*#`\\$\n]/.test(name + base + datum) || /[|#`\\$\n]/.test(spheroid + frame + projection)) {
      throw new Error(`EPSG:${code} holds a character the packed table uses as a separator: ${wkt}`);
    }
    const values = [];
    const shape = projection.replace(/(PARAMETER\["[^"]*",)([^\]]*)/g, (_, head, value) => {
      values.push(value);
      return `${head}#`;
    });
    const b = bases.at([baseCode, base, datum === base.replaceAll(' ', '_') ? '' : datum, datumCode, spheroids.at(spheroid), frames.at(frame)].join('|'));
    const g = grids.at([name.startsWith(base) ? `*${name.slice(base.length)}` : name, shapes.at(shape), values.join(',')].join('|'));
    const r = runs.at(-1);
    if (r && r.code + r.n === code && r.b === b && r.g + r.n === g) r.n++;
    else runs.push({ code, b, g, n: 1 });
  }

  const last = new Map();
  let shape = null;
  const gridLines = grids.list().map((key) => {
    const [name, s, joined] = key.split('|');
    const values = joined.split(',');
    const before = last.get(s) ?? [];
    last.set(s, values);
    const packed = values.map((v, i) => (v === before[i] ? '' : v)).join(',').replace(/,+$/, '');
    const line = `${name}|${s === shape ? '' : s}|${packed}`;
    shape = s;
    return line;
  });

  let at = 0;
  let nextGrid = 0;
  let onBase = 0;
  const runText = runs.map(({ code, b, g, n }) => {
    const fields = [code - at, b === onBase ? '' : b, g === nextGrid ? '' : g, n === 1 ? '' : n];
    at = code + n - 1;
    nextGrid = g + n;
    onBase = b;
    return fields.map((f) => (f === '' ? '' : f.toString(36))).join(',').replace(/,+$/, '');
  });
  return {
    spheroids: spheroids.list().join('\n'),
    frames: frames.list().join('\n'),
    bases: bases.list().join('\n'),
    shapes: shapes.list().join('\n'),
    grids: gridLines.join('\n'),
    runs: runText.join(';'),
  };
}

const packed = packProjected(projectedWkt);

/** SHA-256 over `<code>\t<WKT>\n` for every projected code, ascending. */
const digestOf = (pairs) => {
  const h = createHash('sha256');
  for (const [c, w] of pairs) h.update(`${c}\t${w}\n`);
  return h.digest('hex');
};

// Rebuild every code with the module the app runs and compare with projinfo.
function verifyProjected(table) {
  const built = readProjectedWkt(table);
  const held = built.codes();
  if (held.length !== projectedWkt.size) throw new Error(`The table holds ${held.length} projected codes; projinfo gave ${projectedWkt.size}.`);
  for (const [c, want] of projectedWkt) {
    if (built.get(c) !== want) throw new Error(`EPSG:${c} is rebuilt as\n${built.get(c)}\nbut projinfo writes\n${want}`);
  }
  return held.length;
}
const checked = verifyProjected(packed);

/** Number lists in the generated file, twelve to a line. */
function wrapList(list) {
  const lines = [];
  for (let i = 0; i < list.length; i += 12) lines.push(`  ${list.slice(i, i + 12).join(', ')},`);
  return lines.join('\n');
}

/** Break the run list at `;` into lines, for the generated file only. */
const wrapRuns = (text) => text.replace(/(.{1,150});/g, '$1;\\\n');

const q = (s) => JSON.stringify(s);
const recordLines = (obj) =>
  Object.entries(obj)
    .map(([c, w]) => `  ${c}:\n    ${q(w)},`)
    .join('\n');

emit(
  join(ROOT, 'src/io/epsgWktTable.ts'),
  `/**
 * epsgWktTable.ts: OGC WKT1 (GDAL flavour) for the EPSG codes OLV can write
 * as a LAS 1.4 coordinate-system record.
 *
 * Every string here is \`projinfo EPSG:<code> -o WKT1_GDAL --single-line\` from
 * PROJ ${PROJ_VERSION} with ${source.replace(/ as shipped.*/, '')}. Projected
 * codes are in epsgProjectedWktTable.ts. Generated by
 * scripts/gen-epsg-crs-tables.mjs; do not edit by hand.
 */

/** The EPSG dataset version the WKT came from. */
export const EPSG_WKT_DATASET_VERSION = '${EPSG_VERSION}';

/** Geographic and geocentric CRS, and one deprecated UTM zone, stored whole by EPSG code. */
export const STATIC_WKT: Readonly<Record<number, string>> = {
${recordLines(staticWkt)}
};

/** VERT_CS for the vertical codes the LAS vertical GeoKeys can carry (VERTICAL_CRS_UNITS). */
export const VERT_CS_WKT: Readonly<Record<number, string>> = {
${recordLines(vertWkt)}
};
`,
);

const literal = (name, doc, text) => `/** ${doc} */\nconst ${name} = \`${text}\`;\n`;
emit(
  join(ROOT, 'src/io/epsgProjectedWktTable.ts'),
  `/**
 * epsgProjectedWktTable.ts: OGC WKT1 (GDAL flavour) for ${checked} projected EPSG
 * codes, packed. src/io/epsgProjectedWkt.ts describes the layout and unpacks it.
 *
 * The codes are every projected CRS in the EPSG dataset that is not deprecated,
 * has axes in metres, international feet or US survey feet, and that PROJ
 * writes as WKT1 and reads back as the same projection on the same axes. Each
 * string is
 * \`projinfo EPSG:<code> -o WKT1_GDAL --single-line\` from PROJ ${PROJ_VERSION} with the EPSG
 * dataset ${EPSG_VERSION} (${EPSG_DATE}); the generator rebuilt all ${checked} and compared
 * each with projinfo before writing this file. Generated by
 * scripts/gen-epsg-crs-tables.mjs; do not edit by hand.
 */

import type { ProjectedWktTable } from './epsgProjectedWkt';

/** SHA-256 over \`<code>\\t<WKT>\\n\` as projinfo writes it, for every code ascending. */
export const PROJECTED_WKT_SHA256 = '${digestOf(projectedWkt)}';

/** The PROJ release that wrote the strings. */
export const PROJECTED_WKT_PROJ = '${PROJ_VERSION}';

/** State Plane codes on NAD83, NAD83(HARN), NAD83(NSRS2007) and NAD83(2011); all are held. */
export const STATE_PLANE_COUNT = ${statePlane.length};

/** Codes with no WKT1 form in PROJ. */
export const NO_WKT1_EPSG: readonly number[] = [
${wrapList(refused.noWkt)}
];

/** Codes whose WKT1 PROJ does not read back as the same projection on the same axes. */
export const WKT1_CHANGED_EPSG: readonly number[] = [
${wrapList(refused.changed)}
];

${literal('SPHEROIDS', 'Ellipsoid clauses.', packed.spheroids)}
${literal('FRAMES', 'Prime meridian and angular unit clauses.', packed.frames)}
${literal('BASES', 'Base geographic CRS: code|name|datum|datum code|spheroid|frame.', packed.bases)}
${literal('SHAPES', 'Projection, parameter names, unit and axes; # marks a parameter value.', packed.shapes)}
${literal('GRIDS', 'Named grids: name|shape|parameter values.', packed.grids)}
${literal('RUNS', 'Code runs in base 36: step,base,grid,count.', wrapRuns(packed.runs))}
export const PROJECTED_WKT_TABLE: ProjectedWktTable = {
  spheroids: SPHEROIDS,
  frames: FRAMES,
  bases: BASES,
  shapes: SHAPES,
  grids: GRIDS,
  runs: RUNS,
};
`,
);

if (stale.length > 0) {
  console.error(`Out of date:\n${stale.join('\n')}\nRun node scripts/gen-epsg-crs-tables.mjs.`);
  process.exit(1);
}

console.log(`EPSG ${EPSG_VERSION} (${EPSG_DATE}), PROJ ${PROJ_VERSION}`);
console.log(`geographic ${geographic.length} (grad ${geographicGrad.length}), projected ${projected.length}, geocentric ${geocentric.length}, compound ${compound.length}, vertical ${vertical.length}, engineering ${engineering.length}`);
console.log(`WKT: ${STATIC_CODES.length} stored whole, ${verticalCodes.length} vertical, ${checked} projected codes rebuilt and equal to projinfo`);
console.log(`State Plane codes held: ${statePlane.length}`);
console.log(`refused: ${refused.noWkt.length} with no WKT1, ${refused.changed.length} whose WKT1 reads back differently`);
