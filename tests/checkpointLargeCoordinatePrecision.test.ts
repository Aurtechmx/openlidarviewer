/**
 * checkpointLargeCoordinatePrecision.test.ts — a deterministic, CI-safe proof
 * that the independent-checkpoint harness MUST recentre a tile onto a local
 * origin before its coordinates enter the Float32 geometry buffers.
 *
 * The defect this guards against: USGS 3DEP tiles carry world UTM coordinates
 * (northings ~3.19M m over Houston, ~4.65M m over Rogue). Float32 ULP at those
 * magnitudes is ~0.25–0.5 m, so storing a raw world coordinate into the
 * Float32-backed decode buffer snaps it to a sub-metre grid and destroys the
 * centimetric/decimetric residual signal a 0.10 m vertical-accuracy study is
 * built to measure. The production loader (`src/io/loadLas.ts`) never lets that
 * happen: it derives a per-cloud integer origin with `computeOrigin(header.min)`
 * and subtracts it in Float64 before the f32 downcast.
 *
 * Method. A dense synthetic Class-2 ground plane is built at realistic world
 * magnitudes and pushed through two decode variants of the SAME DTM builder:
 *   - 'ideal'     — recentred, stored in Float64 (the numerical ground truth).
 *   - 'recentred' — recentred, stored in Float32 (production).
 * Reference checkpoint elevations are defined as the ideal sample minus a known
 * injected Δz, so any rasteriser sampling bias is shared by both variants and
 * cancels out of the residual, leaving only the Float32 quantisation on view.
 * A separate storage-invariant test proves the [0,0,0] naive path is prohibited:
 * a realistic fractional coordinate cannot survive Float32 at these magnitudes
 * unless it is recentred onto the integer origin first.
 *
 * No external files, no env gate: the point set is constructed in the test.
 */
import { describe, it, expect } from 'vitest';
import { computeOrigin } from '../src/io/coordinateBridge';
import { DtmSurfaceModel } from '../src/terrain/validate/dtmSurfaceModel';
import { compareCheckpoints } from '../src/validation/checkpointTerrain';
import { buildCheckpointMarkers } from '../src/render/checkpointMarkerGeometry';

// A sloped ground plane at real world UTM magnitudes. The slope is what turns a
// horizontal (XY) Float32 snap into a vertical height error — exactly how the
// naive path corrupts a residual study.
const Z0 = 800; // base elevation, m (NAVD88-scale)
const SLOPE_X = 0.1; // 10 % cross-slope
const SLOPE_Y = 0.15; // 15 % down-slope
const CELL_SIZE_M = 1;
const PATCH_M = 40; // 40 m × 40 m patch
const STEP_M = 0.5; // dense ground returns, 0.5 m spacing

const trueHeight = (worldX: number, worldY: number, x0: number, y0: number): number =>
  Z0 + SLOPE_X * (worldX - x0) + SLOPE_Y * (worldY - y0);

// Known vertical differences injected at four interior checkpoints.
const INJECTED_DZ = [0.01, 0.03, 0.05, 0.1] as const;

type Mode = 'ideal' | 'recentred';

interface Site {
  readonly name: string;
  readonly e0: number; // world easting origin of the patch
  readonly n0: number; // world northing origin of the patch
}

const SITES: readonly Site[] = [
  { name: 'Houston', e0: 260_000, n0: 3_195_000 },
  { name: 'Rogue', e0: 460_000, n0: 4_650_000 },
];

const checkpointXY = (site: Site, k: number): [number, number] => [
  site.e0 + 8 + k * 6, // 8, 14, 20, 26 m into the patch
  site.n0 + 8 + k * 6,
];

/**
 * Build the DTM for one site under one decode mode and return the sampled DTM
 * height at each of the four checkpoint locations, expressed in the common
 * WORLD vertical frame (the model's local sample plus its vertical origin), so
 * the three modes are directly comparable and only the horizontal Float32 snap
 * — the documented defect — separates them.
 */
function sampleAt(site: Site, mode: Mode): number[] {
  const { e0, n0 } = site;

  const worldX: number[] = [];
  const worldY: number[] = [];
  const worldZ: number[] = [];
  for (let dx = 0; dx <= PATCH_M; dx += STEP_M) {
    for (let dy = 0; dy <= PATCH_M; dy += STEP_M) {
      const X = e0 + dx;
      const Y = n0 + dy;
      worldX.push(X);
      worldY.push(Y);
      worldZ.push(trueHeight(X, Y, e0, n0));
    }
  }

  const minX = Math.min(...worldX);
  const minY = Math.min(...worldY);
  const minZ = Math.min(...worldZ);
  const origin: [number, number, number] = computeOrigin([minX, minY, minZ]);

  // The decode buffer: Float32 for the two decode variants, Float64 for the
  // ideal reference. The world→local subtraction is always done in Float64
  // first (as `recenter()` does), narrowing to the buffer's type on assignment.
  const store: Float32Array | Float64Array =
    mode === 'ideal'
      ? new Float64Array(worldX.length * 3)
      : new Float32Array(worldX.length * 3);
  for (let i = 0; i < worldX.length; i++) {
    store[i * 3 + 0] = worldX[i] - origin[0];
    store[i * 3 + 1] = worldY[i] - origin[1];
    store[i * 3 + 2] = worldZ[i] - origin[2];
  }

  const trainPts: Array<{ x: number; y: number; z: number }> = [];
  let gMinX = Infinity;
  let gMaxX = -Infinity;
  let gMinY = Infinity;
  let gMaxY = -Infinity;
  for (let i = 0; i < worldX.length; i++) {
    const x = store[i * 3 + 0];
    const y = store[i * 3 + 1];
    const z = store[i * 3 + 2];
    trainPts.push({ x, y, z });
    if (x < gMinX) gMinX = x;
    if (x > gMaxX) gMaxX = x;
    if (y < gMinY) gMinY = y;
    if (y > gMaxY) gMaxY = y;
  }

  const grid = {
    originH1: gMinX,
    originH2: gMinY,
    cols: Math.max(1, Math.ceil((gMaxX - gMinX) / CELL_SIZE_M) + 1),
    rows: Math.max(1, Math.ceil((gMaxY - gMinY) / CELL_SIZE_M) + 1),
    cellSizeM: CELL_SIZE_M,
  };
  const model = new DtmSurfaceModel({
    grid,
    aggregation: 'median',
    despike: false,
    verticalUnitToMetres: 1,
  });
  model.fit(trainPts);

  const sampled: number[] = [];
  for (let k = 0; k < INJECTED_DZ.length; k++) {
    const [cx, cy] = checkpointXY(site, k);
    const z = model.predict(cx - origin[0], cy - origin[1]);
    expect(z).not.toBeNull();
    sampled.push((z as number) + origin[2]); // back to the world vertical frame
  }
  return sampled;
}

describe('checkpoint harness large-coordinate precision', () => {
  for (const site of SITES) {
    // The ideal (Float64) sample is the numerical ground truth; the injected
    // reference elevations hang off it, so the rasteriser's own slope-sampling
    // bias is common to every mode and drops out of the recovered Δz.
    const ideal = sampleAt(site, 'ideal');
    const references = INJECTED_DZ.map((dz, k) => ideal[k] - dz);

    it(`recentred (Float32) decode recovers injected Δz at ${site.name} magnitudes`, () => {
      const sampled = sampleAt(site, 'recentred');
      for (let k = 0; k < INJECTED_DZ.length; k++) {
        const recovered = sampled[k] - references[k];
        const err = Math.abs(recovered - INJECTED_DZ[k]);
        // eslint-disable-next-line no-console
        console.log(
          `[recentred ${site.name}] injected ${INJECTED_DZ[k]} m -> recovered ${recovered.toFixed(6)} m (err ${err.toExponential(2)} m)`,
        );
        expect(err).toBeLessThan(1e-3); // well under the 0.01 m signal floor
      }
    });

    it(`naive [0,0,0] storage cannot hold ${site.name} coordinates to the study's tolerance`, () => {
      // The invariant that PROHIBITS the naive path, proven at its root: a
      // realistic fractional survey coordinate (checkpoints and returns are not
      // on integer metres) cannot survive a Float32 round-trip at these world
      // magnitudes, but survives losslessly once recentred onto the integer
      // origin first — exactly what `computeOrigin` + Float64 subtraction do.
      const originN = computeOrigin([site.e0, site.n0, 0])[1];
      let worstNaive = 0;
      let worstRecentred = 0;
      for (let k = 0; k < INJECTED_DZ.length; k++) {
        const [, cy] = checkpointXY(site, k);
        const northing = cy + 0.37; // realistic sub-metre fractional part

        const naive = Math.fround(northing);
        const naiveErr = Math.abs(naive - northing);
        worstNaive = Math.max(worstNaive, naiveErr);

        const recentred = Math.fround(northing - originN) + originN;
        const recentredErr = Math.abs(recentred - northing);
        worstRecentred = Math.max(worstRecentred, recentredErr);

        // eslint-disable-next-line no-console
        console.log(
          `[storage ${site.name}] N=${northing.toFixed(2)}  naive f32 err ${naiveErr.toExponential(2)} m  recentred f32 err ${recentredErr.toExponential(2)} m`,
        );
      }
      // Naive storage loses more than the 0.01 m signal floor; recentred keeps
      // it to sub-millimetre. This is why the harness MUST recentre and why the
      // [0,0,0] origin is prohibited for a decimetric checkpoint study.
      expect(worstNaive).toBeGreaterThan(0.01);
      expect(worstRecentred).toBeLessThan(1e-3);
    });
  }
});

describe('checkpoint markers at world coordinates', () => {
  /** A 0.1 m grid at 0 to 4 m from its corner, on a scan whose origin is not the corner. */
  const grid = { z: new Float32Array(1600).fill(12.25), coverage: new Uint8Array(1600).fill(2), cols: 40, rows: 40, cellSizeM: 0.1, originH1: 30.5, originH2: -7.25 };
  const checkpoint = (x: number, y: number, z: number) => ({ line: 2, id: 'c', x, y, z, usage: 'independent' as const, usageText: 'independent', stratum: null, sigma: null, problem: null });

  it.each([
    ['a projected coordinate system', { x: 500_000, y: 4_650_000, z: 800 }],
    ['ten million metres', { x: 9_999_000, y: 9_998_000, z: -40 }],
  ])('places the survey point, the terrain point and the cell within 5 µm in %s', (_, origin) => {
    const at = checkpoint(origin.x + 31.873, origin.y - 5.139, origin.z + 12.118);
    const { samples } = compareCheckpoints(grid, origin, [at], null, 'unknown');
    const b = buildCheckpointMarkers(samples, [0], { worldOrigin: origin, ...grid });
    const near = (got: number, want: number): void => { expect(Math.abs(got - want)).toBeLessThan(5e-6); };
    [31.873, -5.139, 12.25, 31.873, -5.139, 12.118].forEach((want, i) => near(b.points[i]!, want));
    // 31.873 is 1.373 m along the grid: cell 13. -5.139 is 2.111 m: cell 21.
    [30.5 + 1.3, -7.25 + 2.1, 12.25, 30.5 + 1.4, -7.25 + 2.1, 12.25].forEach((want, i) => near(b.lineVerts[i]!, want));
    // The segment is the difference, terrain minus survey.
    near(b.points[2]! - b.points[5]!, samples[0]!.difference!);
  });

  it('outlines the cell the comparison took for a position on an edge that rounding moves', () => {
    const origin = { x: 500_000, y: 4_650_000, z: 0 };
    const flush = { ...grid, originH1: 0, originH2: 0 };
    const { samples } = compareCheckpoints(flush, origin, [checkpoint(500_000.3, 4_650_000.7, 12)], null, 'unknown');
    expect([samples[0]!.col, samples[0]!.gridRow]).toEqual([3, 7]);
    const b = buildCheckpointMarkers(samples, [0], { worldOrigin: origin, ...flush });
    expect(b.lineVerts[0]).toBeCloseTo(0.3, 6);
    expect(b.lineVerts[1]).toBeCloseTo(0.7, 6);
  });
});
