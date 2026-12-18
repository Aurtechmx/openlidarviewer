#!/usr/bin/env node
/**
 * run-oracle.mjs: capture PROJ's answers for the datum transformation to
 * WGS 84 (EPSG:4326) that the KML and GeoJSON exports apply.
 *
 * Oracle generation, not a repository gate. It runs PROJ and writes
 * references/datum-to-wgs84.json; tests/datumToWgs84Oracle.test.ts reads that
 * committed file, so CI needs no PROJ. OLV never enters this file.
 *
 * Recorded, with network access off (PROJ_NETWORK=OFF) and no grids installed:
 *
 *   - For each source geographic CRS, the operations PROJ lists to EPSG:4326
 *     that it can use, in its order:
 *       projinfo -s EPSG:<src> -t EPSG:4326 --spatial-test intersects --summary
 *     and for each, its PROJ pipeline, accuracy and area of use:
 *       projinfo -k operation EPSG:<op> -o PROJ -q --single-line
 *       projinfo -k operation EPSG:<op> -o PROJJSON -q
 *   - For each geographic test point, cs2cs's answer and the operation it
 *     used, from its own trace (PROJ_DEBUG=3 prints "Using coordinate
 *     operation <name>"; no line, or a ballpark offset, means none):
 *       echo "<lat> <lon>" | PROJ_DEBUG=3 cs2cs -d 12 EPSG:<src> EPSG:4326
 *   - For each projected test point, the same, and the candidates PROJ lists
 *     for the pair (a pair with one candidate prints no trace line):
 *       echo "<first axis> <second axis>" | PROJ_DEBUG=3 cs2cs -d 12 EPSG:<code> EPSG:4326
 *       projinfo -s EPSG:<code> -t EPSG:4326 --spatial-test intersects --summary
 *   - For each projected or compound code OLV resolves, its base geographic CRS
 *     from `projinfo EPSG:<code> -o PROJJSON -q` (the horizontal part of a
 *     compound CRS through `projinfo --identify`).
 *
 * Usage: PATH=<proj-9.8.1>/bin:$PATH node validation/external-oracles/datum-wgs84/run-oracle.mjs
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)));
const OUT = resolve(HERE, 'references/datum-to-wgs84.json');
const ENV = { ...process.env, PROJ_NETWORK: 'OFF' };

const which = (name) => execFileSync('/usr/bin/which', [name], { encoding: 'utf8' }).trim();
const CS2CS = which('cs2cs');
const PROJINFO = which('projinfo');
const run = (exe, args, input) => execFileSync(exe, args, { input, encoding: 'utf8', env: ENV }).trim();
const banner = `${spawnSync(CS2CS, ['-h'], { encoding: 'utf8' }).stderr ?? ''}`.split('\n')[0].trim();
if (!/9\.8\.1/.test(banner)) throw new Error(`PROJ 9.8.1 expected, cs2cs says ${JSON.stringify(banner)}`);

/** Source geographic CRSs with an EPSG transformation to WGS 84. */
const SOURCES = [4269, 6318, 4258, 4765, 4283, 7844, 4167, 4171];

/** Geographic test points [src, lon, lat]. Some lie outside every area of use. */
const GEOGRAPHIC = [
  [4269, -100, 40], [4269, -157.86, 21.31], [4269, -155.5, 19.6], [4269, -176.6, 51.9], [4269, 178, 52],
  [4269, -160, 24.5], [4269, -170, 53], [4269, -66.1, 18.4],
  [6318, -100, 40], [6318, -149.9, 61.2], [6318, -66.1, 18.4], [6318, 174, 52], [6318, 10, 50],
  [4258, 10, 50], [4258, -3.7, 40.4], [4258, 25, 60], [4258, -30, 20],
  [4765, 14.5, 46.05], [4765, 15.6, 46.5], [4765, 12, 46],
  [4283, 151.2, -33.87], [4283, 115.86, -31.95], [4283, 140, -37], [4283, 172, -43], [4283, 175, -41],
  [7844, 151.2, -33.87], [7844, 115.86, -31.95], [7844, 140, -37], [7844, 175, -41],
  [4167, 174.78, -41.29], [4167, -176.5, -44], [4167, 150, -35],
  [4171, 2.35, 48.85], [4171, 9.15, 42.7], [4171, -20, 45],
];

/** Projected test points [code, easting, northing]. */
const PROJECTED = [
  [26915, 500000, 4427757], [26904, 618000, 2357000], [26905, 240000, 2170000], [26912, 500000, 4428236.064],
  [6339, 500000, 4400000], [5070, 0, 2000000], [6350, 0, 2000000],
  [25832, 500000, 5540000], [3035, 4321000, 3210000], [3794, 462000, 101000],
  [28355, 320000, 5900000], [3577, 1100000, -4200000], [7855, 320000, 5900000], [7856, 334368, 6250948],
  [2193, 1750000, 5430000], [2154, 652000, 6862000],
];

/** Every projected or compound code OLV resolves on these datums (see geographicBaseEpsg). */
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const BASE_CODES = [
  5070, ...range(26901, 26923), 6349, 6350, ...range(6330, 6348), 3035, ...range(25828, 25838), 3794,
  3577, ...range(28348, 28358), ...range(7846, 7859), 2193, 2154,
];

const summaryLines = (args) =>
  run(PROJINFO, args).split('\n').filter((l) => /^\s*(EPSG:|unknown id|DERIVED_FROM|INVERSE)/.test(l)).map((l) => l.trim());

/** Candidates PROJ can use: no missing grid. A ballpark entry is kept and marked. */
const usable = (lines) => lines.filter((l) => !/grid missing/.test(l)).map((l) => {
  const [id, name, accuracy] = l.split(',').map((s) => s.trim());
  return { id, name, accuracy, ballpark: /ballpark/i.test(l) };
});

const json = (args) => JSON.parse(run(PROJINFO, [...args, '-o', 'PROJJSON', '-q']));

const sources = SOURCES.map((src) => {
  const candidates = usable(summaryLines(['-s', `EPSG:${src}`, '-t', 'EPSG:4326', '--spatial-test', 'intersects', '--summary']));
  const operations = candidates.filter((c) => !c.ballpark).map((c) => {
    // `INVERSE(EPSG):9690` is EPSG:9690 run backwards; its area and accuracy are those of EPSG:9690.
    const code = Number(/(\d+)$/.exec(c.id)[1]);
    const inverse = c.id.startsWith('INVERSE');
    const j = json(['-k', 'operation', `EPSG:${code}`]);
    return {
      id: c.id,
      epsg: code,
      inverse,
      name: c.name,
      sourceEpsg: Number((inverse ? j.target_crs : j.source_crs).id.code),
      targetEpsg: Number((inverse ? j.source_crs : j.target_crs).id.code),
      accuracyMetres: Number(j.accuracy),
      area: { south: j.bbox.south_latitude, west: j.bbox.west_longitude, north: j.bbox.north_latitude, east: j.bbox.east_longitude },
      pipeline: run(PROJINFO, ['-k', 'operation', `EPSG:${code}`, '-o', 'PROJ', '-q', '--single-line']),
      pipelineDirection: inverse ? 'run in reverse' : 'forward',
    };
  });
  return { sourceEpsg: src, operations };
});

/** cs2cs's answer (first axis, second axis) and the name of the operation its trace says it used, or null. */
const cs2cs = (src, a, b) => {
  const r = spawnSync(CS2CS, ['-d', '12', `EPSG:${src}`, 'EPSG:4326'], {
    input: `${a} ${b}\n`, encoding: 'utf8', env: { ...ENV, PROJ_DEBUG: '3' },
  });
  if (r.status !== 0) throw new Error(`cs2cs failed: ${r.stderr}`);
  const used = /Using coordinate operation (.+)$/m.exec(r.stderr ?? '')?.[1]?.trim() ?? null;
  const numbers = r.stdout.trim().split(/\s+/).map(Number);
  return { first: numbers[0], second: numbers[1], operationUsed: used && !/ballpark/i.test(used) ? used : null, trace: used };
};

const geographic = GEOGRAPHIC.map(([src, lon, lat]) => {
  const r = cs2cs(src, lat, lon);
  return { sourceEpsg: src, lon, lat, operationUsed: r.operationUsed, trace: r.trace, wgs84: { lon: r.second, lat: r.first } };
});

const projected = PROJECTED.map(([code, e, n]) => {
  const j = json([`EPSG:${code}`]);
  const northFirst = /north/i.test(j.coordinate_system.axis[0].direction);
  const r = northFirst ? cs2cs(code, n, e) : cs2cs(code, e, n);
  // With one candidate cs2cs prints no trace line and applies that one.
  const candidates = usable(summaryLines(['-s', `EPSG:${code}`, '-t', 'EPSG:4326', '--spatial-test', 'intersects', '--summary']))
    .filter((c) => !c.ballpark).map((c) => c.name);
  return {
    epsg: code, easting: e, northing: n, inputOrder: northFirst ? 'northing easting' : 'easting northing',
    candidates, operationUsed: r.operationUsed, trace: r.trace, wgs84: { lon: r.second, lat: r.first },
  };
});

const bases = BASE_CODES.map((code) => {
  const j = json([`EPSG:${code}`]);
  const crs = j.type === 'CompoundCRS' ? j.components[0] : j;
  // A compound CRS's horizontal part may itself be the geographic CRS, with no
  // id in the JSON; `projinfo --identify` names it (100 % match required).
  const base = crs.base_crs ?? crs;
  if (base.id) return { epsg: code, baseEpsg: Number(base.id.code), baseName: base.name };
  const ident = run(PROJINFO, ['--identify', JSON.stringify(base)]);
  const m = /^EPSG:(\d+): 100 %$/m.exec(ident);
  if (!m) throw new Error(`EPSG:${code}: horizontal CRS not identified: ${ident}`);
  return { epsg: code, baseEpsg: Number(m[1]), baseName: base.name, identifiedBy: 'projinfo --identify' };
});

const record = {
  schemaVersion: 1,
  generatedBy: 'validation/external-oracles/datum-wgs84/run-oracle.mjs',
  proj: { versionOutput: banner, network: 'PROJ_NETWORK=OFF', grids: 'none installed' },
  commands: {
    operations: 'projinfo -s EPSG:<src> -t EPSG:4326 --spatial-test intersects --summary',
    pipeline: 'projinfo -k operation EPSG:<op> -o PROJ -q --single-line',
    geographic: 'echo "<lat> <lon>" | PROJ_DEBUG=3 cs2cs -d 12 EPSG:<src> EPSG:4326',
    projected: 'echo "<first axis> <second axis>" | PROJ_DEBUG=3 cs2cs -d 12 EPSG:<code> EPSG:4326',
    base: 'projinfo EPSG:<code> -o PROJJSON -q',
  },
  sources,
  geographic,
  projected,
  bases,
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${OUT}: ${sources.length} sources, ${geographic.length} geographic points, ${projected.length} projected points, ${bases.length} base codes`);
