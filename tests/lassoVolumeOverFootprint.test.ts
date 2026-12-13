/**
 * lassoVolumeOverFootprint.test.ts: a lasso volume measures each part of its
 * footprint from the points that stand over it in plan.
 *
 * The footprint is the drawn shape laid on the base plane. In a perspective
 * view a camera ray leans away from the point below the camera, so ground that
 * rises above the base near the edge of the footprint projects outside the
 * drawn shape. Points picked by their screen position leave that strip out:
 * the volume comes out low, and the strip reads as outside the scan on a
 * footprint that lies wholly inside it.
 *
 * The scene is the tilted plane z = 0.10 x + 0.05 y over a 40 m square at
 * 0.25 m spacing, seen from about one degree off straight down, where Top view
 * leaves the camera.
 */

import { describe, it, expect } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import {
  computeLassoVolume,
  makeLassoProjector,
  makeLassoUnprojector,
  type LassoVolumeHost,
  type StreamingLassoPart,
} from '../src/render/measure/lassoVolumeCompute';
import type { LassoSelectionBasis } from '../src/render/measure/lassoOcclusion';
import { PointCloud } from '../src/model/PointCloud';
import { deriveVolumeRecord } from '../src/render/measure/measureDerivations';
import { CUT_FILL_VOLUME_METHOD, pointInPolygon2D } from '../src/render/measure/volume';
import { lassoStockpileResult } from '../src/render/measure/stockpilePresenter';
import { stockpileAreaGrid } from '../src/render/measure/stockpileAreaGrid';
import { volumeCaveatClauses } from '../src/render/measure/format';
import type { Vec3 } from '../src/render/navMath';

const W = 1200;
const H = 800;
const SPACING = 0.25;
const plane = (x: number, y: number): number => 0.1 * x + 0.05 * y;

/** The plane sampled on a regular grid over [0, 40] x [0, 40]. */
function tiltedPlane(): Float32Array {
  const pts: number[] = [];
  for (let i = 0; i <= 160; i++) {
    for (let j = 0; j <= 160; j++) pts.push(i * SPACING, j * SPACING, plane(i * SPACING, j * SPACING));
  }
  return new Float32Array(pts);
}

/** About one degree off straight down over the middle of the scan. */
function topView(): PerspectiveCamera {
  const cam = new PerspectiveCamera(60, W / H, 0.1, 2000);
  cam.up.set(0, 1, 0);
  cam.position.set(20, 20.69, 42.71);
  cam.lookAt(20, 20, 3);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}

/** A lasso drawn on screen through the given plan corners, on the plane's surface. */
function lassoThrough(cam: PerspectiveCamera, corners: ReadonlyArray<readonly [number, number]>) {
  return corners.map(([x, y]) => {
    const p = new Vector3(x, y, plane(x, y)).project(cam);
    return { x: (p.x * 0.5 + 0.5) * W, y: (1 - (p.y * 0.5 + 0.5)) * H };
  });
}

function measure(
  corners: ReadonlyArray<readonly [number, number]>,
  source: { readonly cloud?: Float32Array; readonly stream?: Float32Array; readonly extra?: Float32Array },
  basis?: LassoSelectionBasis,
) {
  const cam = topView();
  const integrable: Array<[string, { cloud: PointCloud }]> = [];
  if (source.cloud) integrable.push(['scan', { cloud: new PointCloud({ positions: source.cloud, origin: [0, 0, 0], sourceFormat: 'las', name: 'scan.las' }) }]);
  if (source.extra) integrable.push(['roof', { cloud: new PointCloud({ positions: source.extra, origin: [0, 0, 0], sourceFormat: 'las', name: 'roof.las' }) }]);
  const streamingParts: StreamingLassoPart[] = source.stream ? [{ positions: source.stream, filters: () => null }] : [];
  const host: LassoVolumeHost = {
    project: makeLassoProjector(cam.matrixWorldInverse.elements, cam.projectionMatrix.elements, W, H),
    unprojectToHeight: makeLassoUnprojector(cam.matrixWorld.elements, cam.projectionMatrixInverse.elements, W, H, [0, 0, 1]),
    integrable,
    streamingParts,
    wasReduced: () => false,
    visibilityFor: () => null,
    worldUp: [0, 0, 1],
  };
  const out = computeLassoVolume({ host, lasso: lassoThrough(cam, corners), referencePercentile: 0.05, basis })!;
  expect(out).not.toBeNull();
  const ps = deriveVolumeRecord(out.result, out.referenceZ, CUT_FILL_VOLUME_METHOD);
  const stock = lassoStockpileResult(ps, {
    polygon: out.polygon3D,
    positions: out.selectedPositions,
    lin: 1,
    withheld: out.withheld,
    options: {
      densityUnitKnown: true,
      vert: 1,
      up: [0, 0, 1],
      viewOffNadirDeg: out.viewOffNadirDeg,
      walkSampled: out.budget.downsample,
      streamingContributed: out.streamingContributed,
    },
  }, 1);
  return { out, stock };
}

/** The footprint in plan and the scene points that stand over it. */
function overFootprint(positions: Float32Array, polygon: ReadonlyArray<Vec3>) {
  const ring = polygon.map(([x, y]) => ({ x, y }));
  const inside: Array<{ x: number; y: number; z: number }> = [];
  for (let i = 0; i < positions.length; i += 3) {
    if (pointInPolygon2D(positions[i], positions[i + 1], ring)) {
      inside.push({ x: positions[i], y: positions[i + 1], z: positions[i + 2] });
    }
  }
  return { ring, inside };
}

/** Midpoint sums of f over the ring on a fine lattice: the area and the integral. */
function integrate(ring: ReadonlyArray<{ x: number; y: number }>, f: (x: number, y: number) => number) {
  const xs = ring.map((p) => p.x);
  const ys = ring.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const n = 1200;
  const dx = (x1 - x0) / n, dy = (y1 - y0) / n;
  let area = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = x0 + (i + 0.5) * dx, y = y0 + (j + 0.5) * dy;
      if (!pointInPolygon2D(x, y, ring)) continue;
      area += dx * dy;
      sum += f(x, y) * dx * dy;
    }
  }
  return { area, sum };
}

describe('a lasso volume on ground that rises above its base, drawn in Top view', () => {
  const scene = tiltedPlane();
  const square = [[10, 10], [30, 10], [30, 30], [10, 30]] as const;
  const run = measure(square, { cloud: scene });

  it('measures every point that stands over the footprint in plan', () => {
    const { inside } = overFootprint(scene, run.out.polygon3D);
    expect(run.out.footprintBasis).toBe('drawn-lasso');
    // The footprint is the drawn shape laid at the base of the points measured.
    for (const [, , z] of run.out.polygon3D) expect(z).toBeCloseTo(run.out.referenceZ, 9);
    expect(run.out.selectedCount).toBe(inside.length);
    expect(run.stock.record.pointsInPolygon).toBe(inside.length);
  });

  it('reports the grid figure of those points, within grid discretisation of the plane volume', () => {
    const { ring, inside } = overFootprint(scene, run.out.polygon3D);
    const rec = run.stock.record;
    const grid = stockpileAreaGrid({
      points: inside,
      polygon: ring,
      base: { kind: 'constant', zM: rec.referenceZ },
      interpolateGaps: true,
      maxInterpolatedFraction: 0.5,
    });
    expect(rec.fill!).toBeCloseTo(grid.fillM3, 6);
    expect(rec.cut!).toBeCloseTo(grid.cutM3, 6);
    const analytic = integrate(ring, (x, y) => Math.max(0, plane(x, y) - rec.referenceZ)).sum;
    // The grid takes a cell's median height. Its derived cell here is 0.625 m,
    // which holds two or three columns of the 0.25 m lattice, so a cell's
    // median sits off the cell's centre: grid discretisation, under 1% on this
    // plane (0.5 m and 1 m cells land within 0.3%).
    expect(Math.abs(rec.fill! - analytic) / analytic).toBeLessThan(0.01);
  });

  it('reports no share outside the scan for a footprint inside it', () => {
    const rec = run.stock.record;
    expect(rec.excludedFraction).toBe(0);
    expect(volumeCaveatClauses(rec).join(' · ')).not.toMatch(/outside scan/);
    expect(`${run.stock.brief}${run.stock.suffix}`).not.toMatch(/outside/);
  });

  it('measures a streamed scan from its resident points over the footprint and says it streams', () => {
    const streamed = measure(square, { stream: scene });
    expect(streamed.out.streamingContributed).toBe(true);
    expect(streamed.out.selectedCount).toBe(run.out.selectedCount);
    expect(streamed.stock.record.fill!).toBeCloseTo(run.stock.record.fill!, 6);
    expect(streamed.stock.record.gridAuthority).toBe('preview');
    expect(streamed.stock.record.gridAuthorityReason).toBe('source is streaming and not fully resident');
  });

  it('keeps only the nearer surface over the footprint on the visible-surfaces basis', () => {
    // A roof plate 8 m above the plane over the whole footprint: every point
    // of the plane under it is hidden from the camera.
    const roof: number[] = [];
    for (let i = 0; i <= 160; i++) {
      for (let j = 0; j <= 160; j++) roof.push(i * SPACING, j * SPACING, plane(i * SPACING, j * SPACING) + 8);
    }
    const plate = new Float32Array(roof);
    const visible = measure(square, { cloud: scene, extra: plate }, 'occluded-excluded');
    expect(visible.out.selectionBasis.effective).toBe('occluded-excluded');
    expect(visible.out.selectionByCloudId.has('scan')).toBe(false);
    expect(visible.out.selectedCount).toBe(overFootprint(plate, visible.out.polygon3D).inside.length);
    const all = measure(square, { cloud: scene, extra: plate }, 'through-surfaces');
    expect(all.out.selectionByCloudId.has('scan')).toBe(true);
    expect(all.out.selectedCount).toBeGreaterThan(visible.out.selectedCount);
  });
});

describe('a lasso volume on the visible-surfaces basis, drawn about 15 degrees off straight down', () => {
  it('leaves out the footprint points a wall outside the footprint hides from the camera', () => {
    // Flat ground at z = 0, and a 6 m wall along y = 14.8, just outside the
    // footprint's near edge (y = 15) on the camera's side. Seen from the
    // camera, the wall hides the ground strip 15 <= y < 15.79.
    const ground: number[] = [];
    for (let i = 0; i <= 160; i++) for (let j = 0; j <= 160; j++) ground.push(i * SPACING, j * SPACING, 0);
    const wall: number[] = [];
    for (let i = 0; i <= 240; i++) for (let k = 0; k <= 60; k++) wall.push(8 + i * 0.1, 14.8, k * 0.1);
    const groundCount = ground.length / 3;
    const scene = new Float32Array([...ground, ...wall]);
    const cam = new PerspectiveCamera(60, W / H, 0.1, 2000);
    cam.up.set(0, 1, 0);
    cam.position.set(20, 9, 41);
    cam.lookAt(20, 20, 0);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    const lasso = [[10, 15], [30, 15], [30, 30], [10, 30]].map(([x, y]) => {
      const p = new Vector3(x, y, 0).project(cam);
      return { x: (p.x * 0.5 + 0.5) * W, y: (1 - (p.y * 0.5 + 0.5)) * H };
    });
    const strip = (basis: LassoSelectionBasis) => {
      const out = computeLassoVolume({
        host: {
          project: makeLassoProjector(cam.matrixWorldInverse.elements, cam.projectionMatrix.elements, W, H),
          unprojectToHeight: makeLassoUnprojector(cam.matrixWorld.elements, cam.projectionMatrixInverse.elements, W, H, [0, 0, 1]),
          integrable: [['scan', { cloud: new PointCloud({ positions: scene, origin: [0, 0, 0], sourceFormat: 'las', name: 'scan.las' }) }]],
          streamingParts: [],
          wasReduced: () => false,
          visibilityFor: () => null,
          worldUp: [0, 0, 1],
        },
        lasso,
        referencePercentile: 0.05,
        basis,
      })!;
      const picked = out.selectionByCloudId.get('scan') ?? [];
      const wallPicked = picked.filter((i) => i >= groundCount).length;
      const hidden = picked.filter((i) => i < groundCount && scene[i * 3 + 1] < 15.79).length;
      return { out, wallPicked, hidden };
    };
    const all = strip('through-surfaces');
    expect(all.out.footprintBasis).toBe('drawn-lasso');
    expect(all.wallPicked).toBe(0);
    expect(all.hidden).toBeGreaterThan(300);
    const visible = strip('occluded-excluded');
    expect(visible.out.selectionBasis.effective).toBe('occluded-excluded');
    expect(visible.wallPicked).toBe(0);
    expect(visible.hidden).toBe(0);
    expect(visible.out.selectedCount).toBe(all.out.selectedCount - all.hidden);
  });
});

describe('a lasso footprint that runs off the scan', () => {
  it('still reports the share of the footprint outside the scan', () => {
    const scene = tiltedPlane();
    const run = measure([[25, 10], [45, 10], [45, 30], [25, 30]], { cloud: scene });
    const { ring } = overFootprint(scene, run.out.polygon3D);
    const whole = integrate(ring, () => 1).area;
    const beyond = integrate(ring, (x) => (x > 40 ? 1 : 0)).sum / whole;
    expect(beyond).toBeGreaterThan(0.2);
    const rec = run.stock.record;
    // The grid leaves out the cells past the last covered one, so the share
    // can fall short of the plan share by at most a cell's strip.
    expect(Math.abs(rec.excludedFraction! - beyond)).toBeLessThan(0.05);
    expect(volumeCaveatClauses(rec).join(' · ')).toMatch(/outside scan, left out/);
  });
});
