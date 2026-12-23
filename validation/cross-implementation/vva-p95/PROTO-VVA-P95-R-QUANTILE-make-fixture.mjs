/**
 * Writes the input of PROTO-VVA-P95-R-QUANTILE beside this file:
 *   -cases.json, -holdout-points.csv, -checkpoint-terrain.csv, -checkpoints.csv
 *
 *   node validation/cross-implementation/vva-p95/PROTO-VVA-P95-R-QUANTILE-make-fixture.mjs [outDir] [--small]
 *
 * It imports nothing from src and computes no P95 of a hold-out case. It
 * refuses to write a fixture in which float32 storage could move a point to
 * another cell, or whose worst rounding error reaches the frozen tolerance.
 * --small keeps only two short generated cases, for trying the R script.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const args = process.argv.slice(2);
const SMALL = args.includes('--small');
const OUT = resolve(args.find((a) => !a.startsWith('--')) ?? HERE);
const ID = 'PROTO-VVA-P95-R-QUANTILE';
const TOLERANCE_M = 1e-4;
const HALF_ULP = 2 ** -24;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const fail = (m) => { throw new Error(m); };
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;

/** X, Y, Z of every record of an uncompressed LAS file, at the stored scale. */
function readLas(path) {
  const b = readFileSync(path);
  const at = b.readUInt32LE(96), len = b.readUInt16LE(105);
  const n = b.readUInt32LE(107) || Number(b.readBigUInt64LE(247));
  const f = (o) => b.readDoubleLE(o);
  const s = [f(131), f(139), f(147)], o = [f(155), f(163), f(171)];
  return Array.from({ length: n }, (_, i) =>
    [0, 1, 2].map((k) => Number((b.readInt32LE(at + i * len + 4 * k) * s[k] + o[k]).toFixed(4))));
}

const holdout = [];
const holdoutRows = ['case,role,x,y,z'];

/**
 * Add a hold-out case. `pts` are [h1, h2, v] with a wish `test` flag. A wished
 * test point stays a test point only when the four cells around it, whose
 * centres its height is interpolated from, all hold a training point.
 */
function addHoldout(c, pts) {
  const { cell, cols, rows, gridOrigin: [g1, g2], origin } = c;
  const cellOf = (p) => [Math.floor((p[0] - g1) / cell), Math.floor((p[1] - g2) / cell)];
  let lo = Infinity, hi = -Infinity, span = 0;
  for (const p of pts) {
    for (const [v, g, n, o] of [[p[0], g1, cols, origin[0]], [p[1], g2, rows, origin[1]]]) {
      const q = (v - g) / cell;
      if (q < 0 || q >= n) fail(`${c.id}: a point is outside the grid`);
      const edge = Math.abs(q - Math.round(q)) * cell;
      if (edge <= 4 * HALF_ULP * Math.abs(v - o)) fail(`${c.id}: a point is within float32 rounding of a cell edge`);
      span = Math.max(span, Math.abs(v - o));
    }
    lo = Math.min(lo, p[2]); hi = Math.max(hi, p[2]);
  }
  const trained = new Set(pts.filter((p) => !p.test).map((p) => cellOf(p).join()));
  let tests = 0;
  for (const p of pts) {
    if (p.test) {
      const a = Math.floor((p[0] - g1) / cell - 0.5), b = Math.floor((p[1] - g2) / cell - 0.5);
      const ok = a >= 0 && b >= 0 && a + 1 < cols && b + 1 < rows
        && [[a, b], [a + 1, b], [a, b + 1], [a + 1, b + 1]].every((k) => trained.has(k.join()));
      if (!ok) { if (c.fixedTests) fail(`${c.id}: a test point has no training point in a cell around it`); p.test = false; }
    }
    if (p.test) tests++;
    const [x, y, z] = c.upAxis === 'y' ? [p[0], p[2], p[1]] : p;
    holdoutRows.push([c.id, p.test ? 'test' : 'train', x, y, z].join(','));
  }
  // Worst error of one residual: three float32 heights (two stored, one cell
  // value) and the float32 plan position times the steepest slope the heights allow.
  const zMax = Math.max(Math.abs(lo - origin[2]), Math.abs(hi - origin[2]));
  const bound = c.verticalUnitToMetres * (3 * HALF_ULP * zMax + 2 * HALF_ULP * span * (hi - lo) / cell);
  if (!(bound < TOLERANCE_M)) fail(`${c.id}: rounding bound ${bound} reaches the tolerance`);
  const { fixedTests: _drop, ...rest } = c;
  holdout.push({ ...rest, tests, roundingBoundM: Number(bound.toPrecision(3)) });
}

/** Magnitudes that rise fast at the top, with ties at the bottom, and a mixed sign. */
const skewed = (n) => Array.from({ length: n }, (_, i) => (i % 3 === 1 ? 1 : -1) * r2(0.02 * Math.exp((4 * (i + 1)) / n)));

/** Flat ground at 100 with one training point per cell and `res` as the test residuals. */
function flatCase(id, res, seed) {
  const rnd = mulberry32(seed);
  const pts = [];
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) pts.push([r3(500 + 2 * i + 0.3 + 1.3 * rnd()), r3(800 + 2 * j + 0.3 + 1.3 * rnd()), 100]);
  for (const r of res) pts.push(Object.assign([r3(501.1 + 2 * Math.floor(6 * rnd()) + 0.1 + 1.6 * rnd()), r3(801.1 + 2 * Math.floor(6 * rnd()) + 0.1 + 1.6 * rnd()), r2(100 + r)], { test: true }));
  // A coordinate on a whole even metre is a cell edge; move it 1 mm.
  for (const p of pts) for (const k of [0, 1]) if (Math.abs(p[k] % 2) < 5e-4) p[k] = r3(p[k] + 0.001);
  addHoldout({ id, source: 'generated', upAxis: 'z', cell: 2, cols: 8, rows: 8, gridOrigin: [500, 800], origin: [500, 800, 100], horizontalUnitToMetres: 1, verticalUnitToMetres: 1, fixedTests: true }, pts);
}

if (SMALL) {
  flatCase('T-FLAT-N7', [0.1, -0.1, 0.2, -0.7, 0.3, 0.3, 0.05], 5);
} else {
  const la03 = readLas(resolve(ROOT, 'tests/fixtures/zenodo-15421291/OLV-DS-054-la03-sample.las'));
  la03.forEach((p, i) => { p.test = i % 4 === 0; });
  addHoldout({
    id: 'H-LA03', source: 'OLV-DS-054-SCANCMP-LA03', upAxis: 'z', cell: 10, cols: 11, rows: 15,
    gridOrigin: [-744320.00005, -1036320.00005], origin: [-744270, -1036245, 310], horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
  }, la03);

  // Last returns of a 28 m window of the Estonian crop.
  const est = readFileSync(resolve(ROOT, 'validation/cross-implementation/pdal-pipeline/fixtures/pc-16-estonia-boreal.csv'), 'utf8')
    .trim().split('\n').slice(1).map((l) => l.split(',').map(Number))
    .filter(([x, y, , r, n]) => r === n && x > 60 && x < 88 && y > 60 && y < 88).map((p) => p.slice(0, 3));
  est.forEach((p, i) => { p.test = i % 5 === 0; });
  addHoldout({
    id: 'H-ESTONIA', source: 'EST-ELB-TAVA-2020', upAxis: 'z', cell: 4, cols: 8, rows: 8,
    gridOrigin: [59.995, 59.995], origin: [74, 74, 10], horizontalUnitToMetres: 1, verticalUnitToMetres: 1,
  }, est);

  // Rough ground in feet, Y up.
  const rnd = mulberry32(20261222);
  const surf = (a, b) => 40 + 0.08 * a - 0.05 * b + 3 * Math.sin(a / 17) * Math.cos(b / 13);
  const foot = [];
  for (let k = 0; k < 480; k++) {
    const i = k % 120;
    const a = 7000 + 10 * (i % 12) + 0.2 + 9.6 * rnd(), b = 9000 + 10 * Math.floor(i / 12) + 0.2 + 9.6 * rnd();
    const noise = (rnd() - 0.5) * (k >= 360 && k % 7 === 0 ? 9 : 1.2);
    foot.push(Object.assign([r2(a) + 0.005, r2(b) + 0.005, r2(surf(a - 7000, b - 9000) + noise)].map(r3), { test: k >= 360 }));
  }
  addHoldout({
    id: 'H-FOOT-YUP', source: 'generated', upAxis: 'y', cell: 10, cols: 12, rows: 10,
    gridOrigin: [7000, 9000], origin: [7000, 9000, 40], horizontalUnitToMetres: 0.3048, verticalUnitToMetres: 0.3048,
  }, foot);

  flatCase('H-N1', [-0.13], 11);
  flatCase('H-N2', [0.05, -0.31], 12);
  flatCase('H-N3', [0.1, -0.1, 0.42], 13);
  flatCase('H-N5-TIES', [0.2, -0.2, 0.2, -0.9, 0.9], 14);
  flatCase('H-N19', skewed(19), 15);
  flatCase('H-N20', skewed(20), 16);
  flatCase('H-N21', skewed(21), 17);
  flatCase('H-N41', skewed(41), 18);
}

const checkpoint = [];
const terrainRows = ['case,col,row,z'];
const pointRows = ['case,id,x,y,z,usage,stratum'];

/**
 * Add a checkpoint case: one checkpoint per grid cell. `items` hold the
 * terrain height (null for a cell with none), the surveyed height, usage and
 * stratum.
 */
function addCheckpoint(id, source, items, seed, { tied = false, originZ = 2100 } = {}) {
  const rnd = mulberry32(seed);
  const cell = 5, cols = 12, rows = Math.ceil(items.length / cols), origin = [431000, 3891000, originZ];
  items.forEach((it, k) => {
    const col = k % cols, row = Math.floor(k / cols);
    if (it.terrain !== null) {
      // One float32 height is the whole rounding error of a residual here.
      if (HALF_ULP * Math.abs(it.terrain - origin[2]) >= TOLERANCE_M / 2) fail(`${id}: terrain height is too far from the origin for the stated bound`);
      terrainRows.push([id, col, row, it.terrain].join(','));
    }
    const at = (o, i) => r3(o + cell * i + 0.5 + 4 * rnd());
    pointRows.push([id, it.id, at(origin[0], it.outside ? -2 : col), at(origin[1], row), it.survey, it.usage ?? 'independent', it.stratum ?? ''].join(','));
  });
  // The design needs the two values next to the 95 % rank to differ, so that a
  // rank one place off, or an interpolated value, leaves the tolerance.
  const groups = [['pooled', () => true], ...[...new Set(items.map((i) => i.stratum).filter(Boolean))].map((s) => [s, (i) => i.stratum === s])];
  const figures = [];
  for (const [name, take] of groups) {
    const mags = items.filter((i) => take(i) && i.terrain !== null && !i.outside && (i.usage ?? 'independent') === 'independent')
      .map((i) => Math.abs(i.terrain - i.survey)).sort((a, b) => a - b);
    if (mags.length < 20) continue;
    const k = Math.ceil((19 * mags.length) / 20);
    if (!tied && !(mags[k] - mags[k - 1] > 20 * TOLERANCE_M && mags[k - 1] - mags[k - 2] > 20 * TOLERANCE_M)) fail(`${id} ${name}: neighbours of the 95 % rank are too close`);
    figures.push({ group: name, n: mags.length });
  }
  checkpoint.push({ id, source, cell, cols, rows, origin, figures });
}

/** `n` checkpoints on rolling terrain near 2120 with the given residuals (terrain minus survey). */
function generated(res, seed) {
  const rnd = mulberry32(seed);
  return res.map((r, i) => {
    const terrain = r3(2090 + 60 * rnd());
    return { id: `c${i + 1}`, terrain, survey: r3(terrain - r) };
  });
}

if (SMALL) {
  addCheckpoint('T-N23', 'generated', generated(skewed(23), 6), 7);
} else {
  const coco = readFileSync(resolve(ROOT, 'validation/terrain-field/coconino/coconino-checkpoint-results.csv'), 'utf8')
    .trim().split('\n').slice(1).map((l) => l.split(',')).filter((f) => f[7] === 'measured')
    .map((f) => ({ id: f[0], stratum: f[1], survey: Number(f[4]), terrain: Number(f[5]) }));
  addCheckpoint('C-COCONINO', 'USGS AZ_CoconinoUSFS_2019_B19 checkpoints', coco, 30, { tied: true, originZ: 2000 });
  for (const n of [20, 21, 39, 41, 137]) addCheckpoint(`C-N${n}`, 'generated', generated(skewed(n), 40 + n), 60 + n);
  // Four equal magnitudes around rank 38 of 40.
  const tied = skewed(40).map((v, i) => (i >= 35 && i <= 38 ? (i % 2 ? 0.77 : -0.77) : v));
  addCheckpoint('C-N40-TIES', 'generated', generated(tied, 80), 81, { tied: true });
  // 100 that count, and six gross ones that do not: control, no terrain, outside.
  const hundred = generated(skewed(100), 90);
  const gross = generated([9, -9, 8, -8, 7, -7], 91).map((g, i) => ({ ...g, id: `x${i + 1}`, ...(i < 2 ? { usage: 'control' } : i < 4 ? { terrain: null } : { outside: true }) }));
  addCheckpoint('C-N100-EXCLUDED', 'generated', [...hundred, ...gross], 92);
}

const put = (name, text) => writeFileSync(resolve(OUT, `${ID}-${name}`), text);
put('holdout-points.csv', `${holdoutRows.join('\n')}\n`);
put('checkpoint-terrain.csv', `${terrainRows.join('\n')}\n`);
put('checkpoints.csv', `${pointRows.join('\n')}\n`);
put('cases.json', `${JSON.stringify({ protocolId: ID, probability: 0.95, holdout, checkpoint }, null, 1)}\n`);
console.log(`${holdout.length} hold-out cases, ${checkpoint.length} checkpoint cases, ${holdout.length + checkpoint.reduce((s, c) => s + c.figures.length, 0)} figures`);
