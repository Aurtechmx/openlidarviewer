/**
 * referenceCompare.mjs: numerical comparison of a rerun reference with
 * the committed one, for a host whose processor differs from the recorded one.
 *
 * On the recorded platform a reference must reproduce byte for byte. On another
 * one GDAL's own arithmetic differs in the last digits: GDAL 3.13.1 on Linux
 * x86-64 differed from macOS arm64 by at most 0.00003052 degrees of aspect and
 * 0.00000191 degrees of slope, with the same NoData cells. The tolerances are
 * about three and five times those, and far below the differences the claims
 * that use these references allow. The grid, the NoData cells and the vector
 * structure are checked exactly and separately, never by tolerance.
 */

/**
 * Per reference: the largest difference accepted on another platform.
 * `period` wraps angles. `domain` is the range a cell may hold, checked first.
 */
export const REFERENCE_TOLERANCES = {
  aspect: { value: 1e-4, period: 360, domain: [0, 360] },
  slope: { value: 1e-5, domain: [0, 90] },
  // Whole grey levels: no difference is accepted.
  hillshade: { value: 0, domain: [0, 255] },
  contour: { coordinate: 1e-6 },
};

/** Every reference the check has to find and run, with its tool and its committed output. */
export const EXPECTED_REFERENCES = {
  aspect: { tool: 'gdaldem', output: 'aspect-gdal.asc' },
  contour: { tool: 'gdal_contour', output: 'contour-gdal.geojson' },
  hillshade: { tool: 'gdaldem', output: 'hillshade-gdal.asc' },
  slope: { tool: 'gdal', output: 'slope-gdal.asc' },
};

const SIZE = ['ncols', 'nrows'];
const PLACE = ['xllcorner', 'yllcorner', 'xllcenter', 'yllcenter', 'cellsize', 'dx', 'dy'];
const HEADER = new Set([...SIZE, ...PLACE, 'nodata_value']);

function parseAsciiGrid(text) {
  const head = {}, values = [];
  // These reference grids contain decimal values, possibly in scientific notation.
  const numeric = (token) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)
    ? Number(token) : NaN;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_]+)\s+(\S+)\s*$/.exec(line);
    if (m && !values.length && HEADER.has(m[1].toLowerCase())) {
      const key = m[1].toLowerCase();
      if (Object.hasOwn(head, key)) return { error: `duplicate grid field ${key}` };
      head[key] = numeric(m[2]);
      continue;
    }
    for (const t of line.trim().split(/\s+/)) if (t !== '') values.push(numeric(t));
  }
  return { head, values };
}

/** Why a grid on its own is not a valid result, or null. */
function gridProblem({ head, values }, gone, domain) {
  for (const k of SIZE) if (!Number.isInteger(head[k]) || head[k] < 1) return `${k} is not a positive whole number`;
  for (const k of PLACE) if (k in head && !Number.isFinite(head[k])) return `${k} is not a finite number`;
  const corner = 'xllcorner' in head && 'yllcorner' in head;
  const center = 'xllcenter' in head && 'yllcenter' in head;
  if (!(corner || center) || (corner && ('xllcenter' in head || 'yllcenter' in head))
      || (center && ('xllcorner' in head || 'yllcorner' in head))) return 'expected one complete origin';
  if ('cellsize' in head) {
    if (!(head.cellsize > 0) || 'dx' in head || 'dy' in head) return 'invalid or conflicting cell size';
  } else if (!(head.dx > 0 && head.dy > 0)) return 'expected positive dx and dy';
  if ('nodata_value' in head && !Number.isFinite(head.nodata_value)) return 'invalid NoData marker';
  if (values.length !== head.ncols * head.nrows) return `${values.length} cells, ${head.ncols * head.nrows} expected`;
  for (let i = 0; i < values.length; i++) {
    if (gone(values[i])) continue;
    if (!Number.isFinite(values[i])) return `cell ${i} is not a finite number`;
    if (domain && (values[i] < domain[0] || values[i] > domain[1])) return `cell ${i} holds ${values[i]}, outside ${domain[0]} to ${domain[1]}`;
  }
  return null;
}

export function compareAsciiGrids(expected, actual, tol) {
  const a = parseAsciiGrid(expected), b = parseAsciiGrid(actual);
  if (a.error || b.error) return { ok: false, reason: a.error ?? b.error };
  for (const k of HEADER) if (!Object.is(a.head[k], b.head[k])) return { ok: false, reason: `grid differs: ${k} ${a.head[k]} and ${b.head[k]}` };
  const gone = (v) => Object.is(v, a.head.nodata_value);
  for (const [which, g] of [['committed', a], ['rerun', b]]) {
    const p = gridProblem(g, gone, tol.domain);
    if (p) return { ok: false, reason: `${which} grid: ${p}` };
  }
  let max = 0;
  for (let i = 0; i < a.values.length; i++) {
    const x = a.values[i], y = b.values[i];
    if (gone(x) !== gone(y)) return { ok: false, reason: `NoData differs at cell ${i}` };
    if (gone(x)) continue;
    let d = Math.abs(x - y);
    if (tol.period) d = Math.min(d, tol.period - d);
    if (!(d <= max)) max = d;
  }
  return max <= tol.value
    ? { ok: true, max }
    : { ok: false, reason: `largest difference ${max} is over the tolerance ${tol.value}` };
}

/** Nesting depth of a GeoJSON geometry's coordinates: 1 is a single position. */
const GEOMETRY_DEPTH = { Point: 1, MultiPoint: 2, LineString: 2, MultiLineString: 3, Polygon: 3, MultiPolygon: 4 };

/** Walk two coordinate arrays together: same parts, rings and dimensions, finite numbers. */
function walkCoordinates(p, q, depth, at, visit) {
  if (!Array.isArray(p) || !Array.isArray(q)) return `coordinates nest differently at ${at}`;
  if (p.length !== q.length) return depth === 1 ? `dimension differs at ${at}` : `part or vertex count differs at ${at}`;
  if (depth === 1 && p.length < 2) return `a position at ${at} has ${p.length} number(s)`;
  for (let i = 0; i < p.length; i++) {
    if (depth > 1) {
      const r = walkCoordinates(p[i], q[i], depth - 1, `${at}/${i}`, visit);
      if (r) return r;
    } else if (!Number.isFinite(p[i]) || !Number.isFinite(q[i])) return `a coordinate at ${at} is not a finite number`;
    else visit(Math.abs(p[i] - q[i]));
  }
  return null;
}

/** The members around a list, which carry the name and the CRS. */
const without = (o, key) => JSON.stringify(Object.entries(o).filter(([k]) => k !== key).sort(([x], [y]) => (x < y ? -1 : 1)));

export function compareContours(expected, actual, tol) {
  let A, B;
  try { A = JSON.parse(expected); B = JSON.parse(actual); } catch { return { ok: false, reason: 'the file is not JSON' }; }
  const a = A?.features, b = B?.features;
  if (!Array.isArray(a) || !Array.isArray(b)) return { ok: false, reason: 'the file is not a feature collection' };
  if (a.length === 0) return { ok: false, reason: 'the reference holds no features' };
  if (JSON.stringify(A.crs ?? null) !== JSON.stringify(B.crs ?? null)) return { ok: false, reason: 'the CRS differs' };
  if (without(A, 'features') !== without(B, 'features')) return { ok: false, reason: 'the collection members differ' };
  if (a.length !== b.length) return { ok: false, reason: `${a.length} and ${b.length} features` };
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    if (without(a[i], 'geometry') !== without(b[i], 'geometry')) return { ok: false, reason: `properties differ at feature ${i}` };
    const g = a[i].geometry, h = b[i].geometry;
    if (!g || !h || g.type !== h.type) return { ok: false, reason: `geometry type differs at feature ${i}` };
    if (!(g.type in GEOMETRY_DEPTH)) return { ok: false, reason: `feature ${i} has geometry ${g.type}, which is not compared` };
    if (without(g, 'coordinates') !== without(h, 'coordinates')) return { ok: false, reason: `geometry members differ at feature ${i}` };
    const r = walkCoordinates(g.coordinates, h.coordinates, GEOMETRY_DEPTH[g.type], `feature ${i}`, (d) => { if (!(d <= max)) max = d; });
    if (r) return { ok: false, reason: r };
  }
  return max <= tol.coordinate
    ? { ok: true, max }
    : { ok: false, reason: `largest coordinate difference ${max} is over the tolerance ${tol.coordinate}` };
}

/** Compare by the rule for `name`, or refuse when it has none. */
export function compareReference(name, expected, actual) {
  const tol = REFERENCE_TOLERANCES[name];
  if (!tol) return { ok: false, reason: 'no tolerance is documented for this reference' };
  return 'coordinate' in tol ? compareContours(expected, actual, tol) : compareAsciiGrids(expected, actual, tol);
}
