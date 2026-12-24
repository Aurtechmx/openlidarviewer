/**
 * verifyBoundaryProj.test.ts
 *
 * Projected boundary outlines against PROJ (pyproj): each vertex, and 256
 * points along each true longitude and latitude edge against the polyline that
 * stands for it. Both hemispheres, zone edges, the equator, the widened zones
 * and the latitude limits.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { projectRingToUtm, type ProjectedRing, type UtmGrid } from '../src/geo/utmRing';
import type { LonLat } from '../src/io/analysisBoundary';
import { requireGdalTools, GDAL_PYTHON, gdalPythonEnv } from './helpers/requireGdal';

const project = (ring: readonly LonLat[], to: UtmGrid): ProjectedRing => {
  const r = projectRingToUtm(ring, to);
  if ('refusal' in r) throw new Error(r.refusal);
  return r;
};

/** Edges in both hemispheres, on zone edges, at the equator and near the limits of UTM, 100 m to 40 km long. */
const PLACES: ReadonlyArray<{ readonly at: LonLat; readonly to: UtmGrid }> = [
  { at: [-111, 0], to: { zone: 12, hemisphere: 'N' } }, { at: [-114, 0], to: { zone: 12, hemisphere: 'N' } },
  { at: [-108.301, 5], to: { zone: 12, hemisphere: 'N' } }, { at: [-111.1, 45], to: { zone: 12, hemisphere: 'N' } },
  { at: [-114, 60], to: { zone: 12, hemisphere: 'N' } }, { at: [9, 78], to: { zone: 33, hemisphere: 'N' } },
  { at: [20.6, 83.6], to: { zone: 33, hemisphere: 'N' } }, { at: [3, 58], to: { zone: 32, hemisphere: 'N' } },
  { at: [-180, 20], to: { zone: 1, hemisphere: 'N' } }, { at: [179.6, -17], to: { zone: 60, hemisphere: 'S' } },
  { at: [150, -34], to: { zone: 56, hemisphere: 'S' } }, { at: [155.6, -34], to: { zone: 56, hemisphere: 'S' } },
  { at: [-60, -79.9], to: { zone: 21, hemisphere: 'S' } }, { at: [153, -0.31], to: { zone: 56, hemisphere: 'S' } },
];

const PROJ_CHECK = `
import json, sys, math
from pyproj import Transformer
cases = json.load(sys.stdin)
out = []
for c in cases:
    t = Transformer.from_crs("OGC:CRS84", "EPSG:%d" % c["epsg"], always_xy=True)
    own = [t.transform(x, y) for x, y in c["ring"]]
    poly = c["poly"]
    vertex = max(min(math.hypot(e - p[0], n - p[1]) for p in poly) for e, n in own)
    worst = 0.0
    k = len(c["ring"])
    edges = list(zip(poly, poly[1:] + poly[:1]))
    for i in range(k):
        (x0, y0), (x1, y1) = c["ring"][i], c["ring"][(i + 1) % k]
        s = 257
        e, n = t.transform([x0 + (x1 - x0) * j / s for j in range(s + 1)], [y0 + (y1 - y0) * j / s for j in range(s + 1)])
        for px, py in zip(e, n):
            best = 1e99
            for (ax, ay), (bx, by) in edges:
                dx, dy = bx - ax, by - ay
                u = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
                best = min(best, math.hypot(px - ax - u * dx, py - ay - u * dy))
            worst = max(worst, best)
    out.append([vertex, worst])
json.dump(out, sys.stdout)
`;

const HAVE_PROJ = requireGdalTools(['python3 pyproj']);

describe.runIf(HAVE_PROJ)('against PROJ', () => {
  it('every vertex to under 1 mm and every edge to within the 1 cm setting', () => {
    const cases = PLACES.flatMap(({ at, to }) => [0.001, 0.02, 0.3].map((size) => {
      const ring: LonLat[] = [at, [at[0] + size, at[1] + size * 0.13], [at[0] + size * 0.8, at[1] + size]];
      return { epsg: (to.hemisphere === 'N' ? 32600 : 32700) + to.zone, ring, poly: project(ring, to).ring };
    }));
    const r = spawnSync(GDAL_PYTHON, ['-I', '-c', PROJ_CHECK], { input: JSON.stringify(cases), env: gdalPythonEnv(), encoding: 'utf8', maxBuffer: 1 << 26 });
    expect(r.stderr).toBe('');
    const got = JSON.parse(r.stdout) as Array<[number, number]>;
    expect(got).toHaveLength(PLACES.length * 3);
    expect(Math.max(...got.map((g) => g[0]))).toBeLessThan(0.001);
    // The setting bounds the midpoint; a quarter point can lie a little farther out.
    expect(Math.max(...got.map((g) => g[1]))).toBeLessThan(0.0105);
    expect(Math.max(...cases.map((c) => c.poly.length))).toBeGreaterThan(60);
  }, 60_000);
});
