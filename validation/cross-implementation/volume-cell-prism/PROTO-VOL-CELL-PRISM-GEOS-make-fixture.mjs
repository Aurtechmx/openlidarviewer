/**
 * Writes the input of PROTO-VOL-CELL-PRISM-GEOS beside this file:
 *   -cases.json and -points.csv
 *
 *   node validation/cross-implementation/volume-cell-prism/PROTO-VOL-CELL-PRISM-GEOS-make-fixture.mjs [outDir] [--small]
 *
 * It imports nothing from src and computes no volume. Footprints are searched
 * for at random and kept only when they meet the conditions of the study:
 * every grid cell that the footprint touches holds a point, no point sits
 * within float32 rounding of a cell or footprint edge, and the curvature term
 * of the product is zero by construction (see `curvature` in each case).
 * --small writes one throwaway case, for trying the reference script.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const args = process.argv.slice(2);
const SMALL = args.includes('--small');
const OUT = resolve(args.find((a) => !a.startsWith('--')) ?? HERE);
const ID = 'PROTO-VOL-CELL-PRISM-GEOS';
const TOLERANCE_M3 = 0.01;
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

const area = (p) => Math.abs(p.reduce((s, [x, y], i) => {
  const [u, v] = p[(i + 1) % p.length];
  return s + (x - p[0][0]) * (v - p[0][1]) - (u - p[0][0]) * (y - p[0][1]);
}, 0)) / 2;
function inside(p, x, y) {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  }
  return c;
}
function edgeDistance(p, x, y) {
  let best = Infinity;
  for (let i = 0; i < p.length; i++) {
    const [ax, ay] = p[i], [bx, by] = p[(i + 1) % p.length];
    const ex = bx - ax, ey = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)));
    best = Math.min(best, Math.hypot(x - ax - t * ex, y - ay - t * ey));
  }
  return best;
}
/** Area of the footprint inside one square. */
function clipArea(p, x0, y0, c) {
  for (const [k, lim, sign] of [[0, x0, 1], [0, x0 + c, -1], [1, y0, 1], [1, y0 + c, -1]]) {
    const out = [];
    p.forEach((b, i) => {
      const a = p[(i + p.length - 1) % p.length];
      const da = sign * (a[k] - lim), db = sign * (b[k] - lim);
      if ((da < 0) !== (db < 0)) { const t = da / (da - db); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
      if (db >= 0) out.push(b);
    });
    p = out;
    if (p.length < 3) return 0;
  }
  return area(p);
}

/**
 * The grid the volume method lays over a footprint, or null when the case does
 * not meet the conditions. `plan` holds [x, y] of every point of the case.
 */
function admit(poly, plan, origin, wide) {
  const pts = plan.filter(([x, y]) => inside(poly, x, y));
  const A = area(poly);
  if (pts.length < 40) return null;
  const cell = 2.5 * Math.sqrt(A / pts.length);
  const x0 = Math.min(...poly.map((v) => v[0])), y0 = Math.min(...poly.map((v) => v[1]));
  const nx = Math.ceil((Math.max(...poly.map((v) => v[0])) - x0) / cell), ny = Math.ceil((Math.max(...poly.map((v) => v[1])) - y0) / cell);
  const held = new Uint8Array(nx * ny);
  for (const [x, y] of pts) held[Math.floor((y - y0) / cell) * nx + Math.floor((x - x0) / cell)] = 1;
  const whole = new Uint8Array(nx * ny);
  let cells = 0, cut = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = clipArea(poly, x0 + i * cell, y0 + j * cell, cell);
    if (a <= 0) continue;
    if (!held[j * nx + i]) return null;
    cells++;
    if (a > cell * cell * (1 - 1e-6)) whole[j * nx + i] = 1; else cut++;
  }
  if (!wide) {
    for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      let all = true;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) all &&= whole[(j + dj) * nx + i + di] === 1;
      if (all) return null;
    }
  }
  for (const [x, y] of plan) {
    const room = 1e-7 + 4 * HALF_ULP * Math.max(Math.abs(x - origin[0]), Math.abs(y - origin[1]));
    if (edgeDistance(poly, x, y) < room) return null;
    if (!inside(poly, x, y)) continue;
    for (const q of [(x - x0) / cell, (y - y0) / cell]) if (Math.abs(q - Math.round(q)) * cell < room) return null;
  }
  return { n: pts.length, area: A, cell, x0, y0, nx, cells, cutCells: cut };
}

const cases = [];
const lines = ['case,x,y,z'];
/** `pts` and `poly` are in plan [e, n, height]; Y-up scans store (e, height, -n). */
function add(c, pts, poly, grid) {
  const store = ([e, n, h]) => (c.upAxis === 'y' ? [e, h, 0 - n] : [e, n, h]);
  for (const p of pts) lines.push([c.id, ...store(p)].join(','));
  const vol = c.horizontalUnitToMetres ** 2 * c.verticalUnitToMetres;
  const zMax = Math.max(...pts.map((p) => Math.abs(p[2] - c.origin[2])));
  // One float32 cell height, one float32 base height, and the export's three decimals.
  const bound = grid.area * vol * 2 * HALF_ULP * zMax + 5e-4;
  if (!(bound < TOLERANCE_M3)) fail(`${c.id}: rounding bound ${bound} reaches the tolerance`);
  cases.push({
    ...c, origin: store(c.origin), polygon: poly.map(([e, n]) => store([e, n, c.base])),
    points: grid.n, cells: grid.cells, cutCells: grid.cutCells, roundingBoundM3: Number(bound.toPrecision(3)),
  });
}

/** A four-sided strip with uneven ends at a random place and heading. */
function strip(rnd, [cx, cy], reach, [w0, w1], [l0, l1]) {
  const a = Math.PI * rnd(), w = w0 + (w1 - w0) * rnd(), l = l0 + (l1 - l0) * rnd();
  const x = cx + reach * (2 * rnd() - 1), y = cy + reach * (2 * rnd() - 1);
  return [[-l, -w], [l, -w * (0.8 + 0.2 * rnd())], [l, w * (0.8 + 0.2 * rnd())], [-l, w]]
    .map(([u, v]) => [r3(x + (u * Math.cos(a) - v * Math.sin(a)) / 2), r3(y + (u * Math.sin(a) + v * Math.cos(a)) / 2)]);
}
function search(id, tries, propose, pts, origin, wide = false) {
  for (let i = 0; i < tries; i++) {
    const poly = propose();
    const g = admit(poly, pts, origin, wide);
    if (g) return [poly, g];
  }
  return fail(`${id}: no footprint met the conditions`);
}
/** Points of a jittered square lattice, `extra` more in the left half. */
function lattice(rnd, [x0, y0], nx, ny, step, extra) {
  const at = (i, j) => [r3(x0 + step * (i + 0.2 + 0.6 * rnd())), r3(y0 + step * (j + 0.2 + 0.6 * rnd()))];
  const out = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out.push(at(i, j));
  for (let k = 0; k < extra; k++) out.push(at((nx * rnd()) / 2, ny * rnd()));
  return out;
}
const near = (pts, poly, d) => pts.filter(([x, y]) => inside(poly, x, y) || edgeDistance(poly, x, y) < d);

if (SMALL) {
  const rnd = mulberry32(3);
  const pts = lattice(rnd, [100, 200], 40, 14, 1, 60).map(([x, y]) => [x, y, r3(5 + Math.sin(x) + 0.3 * rnd())]);
  const c = { id: 'T-STRIP', source: 'generated', upAxis: 'y', origin: [120, 207, 5], base: 5, horizontalUnitToMetres: 0.3048, verticalUnitToMetres: 0.3048, curvature: 'no three-by-three block of whole cells' };
  const [poly, g] = search(c.id, 1e5, () => strip(rnd, [120, 207], 3, [3, 6], [15, 25]), pts, c.origin);
  add(c, pts, poly, g);
} else {
  const none = 'no three-by-three block of whole cells, so no curvature model exists';
  {
    const rnd = mulberry32(101);
    const pts = readLas(resolve(ROOT, 'tests/fixtures/zenodo-15421291/OLV-DS-054-la03-sample.las'));
    const c = { id: 'V-LA03', source: 'OLV-DS-054-SCANCMP-LA03', upAxis: 'z', origin: [-744270, -1036245, 310], base: 310, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, curvature: none };
    const [poly, g] = search(c.id, 3e5, () => strip(rnd, [-744270, -1036245], 35, [8, 18], [25, 60]), pts, c.origin);
    add(c, near(pts, poly, 5), poly, g);
  }
  {
    const rnd = mulberry32(102);
    const pts = readFileSync(resolve(ROOT, 'validation/cross-implementation/pdal-pipeline/fixtures/pc-16-estonia-boreal.csv'), 'utf8')
      .trim().split('\n').slice(1).map((l) => l.split(',').slice(0, 3).map(Number)).filter(([x, y]) => x > 40 && x < 100 && y > 40 && y < 100);
    const c = { id: 'V-ESTONIA', source: 'EST-ELB-TAVA-2020', upAxis: 'z', origin: [70, 70, 8], base: 6, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, curvature: none };
    const [poly, g] = search(c.id, 1e5, () => strip(rnd, [70, 70], 12, [3, 5], [25, 40]), pts, c.origin);
    add(c, near(pts, poly, 2), poly, g);
  }
  {
    // An L-shaped corridor, denser at one end, plan in US survey feet and heights in metres.
    const rnd = mulberry32(103);
    const plan = lattice(rnd, [600000, 1500000], 50, 40, 2, 700);
    const pts = plan.map(([x, y]) => [x, y, r3(250 + 1.6 * Math.sin((x - 600000) / 9) - 0.02 * (y - 1500000) + 1.5 * (rnd() - 0.4) ** 3)]);
    const c = { id: 'V-CONCAVE-USFT', source: 'generated', upAxis: 'z', origin: [600050, 1500040, 250], base: 249.6, horizontalUnitToMetres: 1200 / 3937, verticalUnitToMetres: 1, curvature: none };
    const j = (v) => r3(v + 3 * (rnd() - 0.5));
    const X = 600000, Y = 1500000;
    const [poly, g] = search(c.id, 1e5, () => [[X + 8, Y + 8], [X + 90, Y + 12], [X + 89, Y + 21], [X + 18, Y + 18], [X + 16, Y + 70], [X + 6, Y + 69]].map(([x, y]) => [j(x), j(y)]), pts, c.origin);
    add(c, near(pts, poly, 3), poly, g);
  }
  {
    // A strip on a Y-up scan in feet.
    const rnd = mulberry32(104);
    const pts = lattice(rnd, [-60, -30], 60, 30, 2, 500).map(([x, y]) => [x, y, r3(12 + 2.5 * Math.cos(x / 11) + 0.03 * y + 0.8 * (rnd() - 0.5))]);
    const c = { id: 'V-YUP-FT', source: 'generated', upAxis: 'y', origin: [0, 0, 12], base: 12.25, horizontalUnitToMetres: 0.3048, verticalUnitToMetres: 0.3048, curvature: none };
    const [poly, g] = search(c.id, 1e5, () => strip(rnd, [0, 0], 8, [5, 9], [50, 80]), pts, c.origin);
    add(c, near(pts, poly, 3), poly, g);
  }
  {
    // A wide stepped pile: all points of a cell share one height.
    const rnd = mulberry32(105);
    const plan = lattice(rnd, [1000, 2000], 40, 36, 1, 250);
    const origin = [1020, 2018, 50];
    const [poly, g] = search('V-TERRACE', 1e5, () => [[1004, 2003], [1034, 2005], [1036, 2030], [1008, 2032]].map(([x, y]) => [r3(x + 3 * (rnd() - 0.5)), r3(y + 3 * (rnd() - 0.5))]), plan, origin, true);
    const pts = plan.filter(([x, y]) => inside(poly, x, y)).map(([x, y]) => {
      const i = Math.floor((x - g.x0) / g.cell), k = Math.floor((y - g.y0) / g.cell);
      return [x, y, 50 + 0.25 * Math.round(4 * (4 * Math.exp(-((i - 5) ** 2 + (k - 5) ** 2) / 9) - 0.8))];
    });
    add({ id: 'V-TERRACE', source: 'generated', upAxis: 'z', origin, base: 50, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, curvature: 'the points of a cell share one height, and the product holds a cell to the range of its own heights' }, pts, poly, g);
  }
  {
    // A wide inclined plane through the base, 8.5 by 6.4 cells of 2 m. The
    // points of a cell are symmetric about the centre of its part inside the
    // footprint, so each median is the plane at that centre.
    const rnd = mulberry32(106);
    const X = 3000, Y = 4000, W = 17, H = 12.8;
    const poly = [[X, Y], [X + W, Y], [X + W, Y + H], [X, Y + H]];
    const pts = [];
    for (let j = 0; j < 7; j++) for (let i = 0; i < 9; i++) {
      const w = Math.min(2, W - 2 * i), h = Math.min(2, H - 2 * j);
      const cx = X + 2 * i + w / 2, cy = Y + 2 * j + h / 2;
      const m = 5 + (j * 9 + i < 25 ? 1 : 0);
      if (m % 2) pts.push([cx, cy]);
      for (let k = 0; k < Math.floor(m / 2); k++) {
        const u = w * 0.45 * (2 * rnd() - 1), v = h * 0.45 * (2 * rnd() - 1);
        pts.push([cx + u, cy + v], [cx - u, cy - v]);
      }
    }
    const xyz = pts.map(([x, y]) => [Number(x.toFixed(6)), Number(y.toFixed(6)), Number((20 + 0.3 * (x - X - 7) - 0.2 * (y - Y - 6)).toFixed(6))]);
    const origin = [3008, 4006, 20];
    const g = admit(poly, xyz, origin, true) ?? fail('V-PLANE: conditions not met');
    add({ id: 'V-PLANE', source: 'generated', upAxis: 'z', origin, base: 20.1, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, curvature: 'the cell medians lie on a plane, whose second differences are zero' }, xyz, poly, g);
  }
}

writeFileSync(resolve(OUT, `${ID}-points.csv`), `${lines.join('\n')}\n`);
writeFileSync(resolve(OUT, `${ID}-cases.json`), `${JSON.stringify({ protocolId: ID, basePercentile: 0.05, cases }, null, 1)}\n`);
for (const c of cases) console.log(c.id, 'points', c.points, 'cells', c.cells, 'cut by the footprint', c.cutCells, 'bound', c.roundingBoundM3);
