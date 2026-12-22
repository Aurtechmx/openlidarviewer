import { describe, it, expect } from 'vitest';
import {
  distance,
  bearingDegrees,
  segmentLengths,
  polylineLength,
  newellNormal,
  polygonAreaPlanar,
  polygonAreaHorizontal,
  polygonPerimeter,
  angleAtVertex,
  slopeBetween,
  verticalDelta,
  profileMetrics,
  elevationDatumOffset,
} from '../src/render/measure/geometry';
import type { Vec3 } from '../src/render/navMath';

const v = (x: number, y: number, z: number): Vec3 => [x, y, z];
const UP_Z: Vec3 = [0, 0, 1];
const UP_Y: Vec3 = [0, 1, 0];

describe('distance', () => {
  it('measures a 3-4-5 triangle', () => {
    expect(distance(v(0, 0, 0), v(3, 4, 0))).toBeCloseTo(5, 9);
  });

  it('is zero for a coincident point', () => {
    expect(distance(v(2, 2, 2), v(2, 2, 2))).toBe(0);
  });
});

describe('polyline', () => {
  it('returns empty segments for fewer than two points', () => {
    expect(segmentLengths([])).toEqual([]);
    expect(segmentLengths([v(1, 1, 1)])).toEqual([]);
    expect(polylineLength([]).total).toBe(0);
  });

  it('sums segments with running cumulative totals', () => {
    const r = polylineLength([v(0, 0, 0), v(3, 0, 0), v(3, 4, 0)]);
    expect(r.segments).toEqual([3, 4]);
    expect(r.cumulative).toEqual([3, 7]);
    expect(r.total).toBe(7);
  });
});

describe('polygon area', () => {
  const square: Vec3[] = [v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0)];

  it('Newell normal of a unit XY square points up with magnitude 2', () => {
    const n = newellNormal(square);
    expect(n[0]).toBeCloseTo(0, 9);
    expect(n[1]).toBeCloseTo(0, 9);
    expect(n[2]).toBeCloseTo(2, 9);
  });

  it('planar area of a unit square is 1', () => {
    expect(polygonAreaPlanar(square)).toBeCloseTo(1, 9);
  });

  it('planar area of a right triangle is 0.5', () => {
    expect(polygonAreaPlanar([v(0, 0, 0), v(1, 0, 0), v(0, 1, 0)])).toBeCloseTo(0.5, 9);
  });

  it('is zero for fewer than three vertices', () => {
    expect(polygonAreaPlanar([v(0, 0, 0), v(1, 0, 0)])).toBe(0);
    expect(polygonAreaHorizontal([v(0, 0, 0), v(1, 0, 0)], UP_Z)).toBe(0);
  });

  it('horizontal area equals planar area for a flat polygon', () => {
    expect(polygonAreaHorizontal(square, UP_Z)).toBeCloseTo(1, 9);
  });

  it('horizontal area of a vertical wall polygon is zero', () => {
    const wall: Vec3[] = [v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)];
    expect(polygonAreaPlanar(wall)).toBeCloseTo(1, 9);
    expect(polygonAreaHorizontal(wall, UP_Z)).toBeCloseTo(0, 9);
  });

  it('horizontal area of a 45°-tilted unit square is planar·cos45°', () => {
    const c = Math.SQRT1_2;
    const tilted: Vec3[] = [v(0, 0, 0), v(1, 0, 0), v(1, c, c), v(0, c, c)];
    expect(polygonAreaPlanar(tilted)).toBeCloseTo(1, 6);
    expect(polygonAreaHorizontal(tilted, UP_Z)).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('perimeter of a unit square is 4', () => {
    expect(polygonPerimeter(square)).toBeCloseTo(4, 9);
  });
});

describe('angleAtVertex', () => {
  it('measures a right angle', () => {
    expect(angleAtVertex(v(1, 0, 0), v(0, 0, 0), v(0, 1, 0))).toBeCloseTo(90, 6);
  });

  it('measures a straight line', () => {
    expect(angleAtVertex(v(1, 0, 0), v(0, 0, 0), v(-1, 0, 0))).toBeCloseTo(180, 6);
  });

  it('measures 45 degrees', () => {
    expect(angleAtVertex(v(1, 0, 0), v(0, 0, 0), v(1, 1, 0))).toBeCloseTo(45, 6);
  });

  it('is undefined (NaN) for a zero-length arm, not 0°', () => {
    expect(angleAtVertex(v(0, 0, 0), v(0, 0, 0), v(1, 0, 0))).toBeNaN();
    expect(angleAtVertex(v(1, 0, 0), v(0, 0, 0), v(0, 0, 0))).toBeNaN();
  });

  it('measures arms 1e-8 rad apart, and 1e-8 rad short of a straight line', () => {
    const small = (1e-8 * 180) / Math.PI;
    expect(angleAtVertex(v(1, 0, 0), v(0, 0, 0), v(1, 1e-8, 0))).toBeCloseTo(small, 18);
    const nearStraight = angleAtVertex(v(-1, 0, 0), v(0, 0, 0), v(1, 1e-8, 0));
    expect(nearStraight).toBeLessThan(180);
    expect(180 - nearStraight).toBeCloseTo(small, 13);
  });

  it('gives 0 and 180 degrees for collinear arms along an axis', () => {
    expect(angleAtVertex(v(1, 0, 0), v(0, 0, 0), v(3, 0, 0))).toBe(0);
    expect(angleAtVertex(v(0, 2, 0), v(0, 0, 0), v(0, -5, 0))).toBe(180);
  });
});

describe('slopeBetween', () => {
  it('reads a 45° / 100% grade', () => {
    const s = slopeBetween(v(0, 0, 0), v(1, 0, 1), UP_Z);
    expect(s.rise).toBeCloseTo(1, 9);
    expect(s.run).toBeCloseTo(1, 9);
    expect(s.gradePercent).toBeCloseTo(100, 6);
    expect(s.angleDeg).toBeCloseTo(45, 6);
  });

  it('reads a 3-run / 4-rise slope', () => {
    const s = slopeBetween(v(0, 0, 0), v(3, 0, 4), UP_Z);
    expect(s.rise).toBeCloseTo(4, 9);
    expect(s.run).toBeCloseTo(3, 9);
    expect(s.gradePercent).toBeCloseTo(133.333, 3);
    expect(s.angleDeg).toBeCloseTo(53.13, 2);
  });

  it('is flat for a horizontal pair', () => {
    const s = slopeBetween(v(0, 0, 0), v(5, 0, 0), UP_Z);
    expect(s.rise).toBeCloseTo(0, 9);
    expect(s.gradePercent).toBe(0);
    expect(s.angleDeg).toBeCloseTo(0, 9);
  });

  it('reports an infinite grade for a vertical pair', () => {
    const s = slopeBetween(v(0, 0, 0), v(0, 0, 5), UP_Z);
    expect(s.run).toBeCloseTo(0, 9);
    expect(s.gradePercent).toBe(Infinity);
    expect(s.angleDeg).toBeCloseTo(90, 6);
  });

  it('signs the infinite grade for a straight-DOWN pair (−∞, matching angle −90°)', () => {
    // v0.4.3 audit: the unsigned Infinity read a vertical descent as an
    // infinite CLIMB. The grade's sign must agree with the rise's.
    const s = slopeBetween(v(0, 0, 5), v(0, 0, 0), UP_Z);
    expect(s.rise).toBeCloseTo(-5, 9);
    expect(s.run).toBeCloseTo(0, 9);
    expect(s.gradePercent).toBe(-Infinity);
    expect(s.angleDeg).toBeCloseTo(-90, 6);
  });
});

describe('verticalDelta', () => {
  it('splits a Z-up offset into vertical and horizontal', () => {
    const d = verticalDelta(v(0, 0, 0), v(3, 0, 4), UP_Z);
    expect(d.vertical).toBeCloseTo(4, 9);
    expect(d.horizontal).toBeCloseTo(3, 9);
  });

  it('works with a Y-up axis', () => {
    const d = verticalDelta(v(0, 0, 0), v(2, 5, 0), UP_Y);
    expect(d.vertical).toBeCloseTo(5, 9);
    expect(d.horizontal).toBeCloseTo(2, 9);
  });
});

describe('profileMetrics', () => {
  it('captures every dimension of a 3-4-5 sloped profile', () => {
    // (0,0,0) → (3,0,4): horizontal=3, vertical=4, 3D=5, 80% grade-ish
    const p = profileMetrics(v(0, 0, 0), v(3, 0, 4), UP_Z);
    expect(p.length3d).toBeCloseTo(5, 9);
    expect(p.lengthHorizontal).toBeCloseTo(3, 9);
    expect(p.verticalDrop).toBeCloseTo(4, 9);
    expect(p.gradePercent).toBeCloseTo(133.333, 3);
    expect(p.gradeAngleDeg).toBeCloseTo(53.13, 2);
  });

  it('reads a flat horizontal profile as zero-grade', () => {
    const p = profileMetrics(v(0, 0, 0), v(10, 0, 0), UP_Z);
    expect(p.length3d).toBeCloseTo(10, 9);
    expect(p.lengthHorizontal).toBeCloseTo(10, 9);
    expect(p.verticalDrop).toBeCloseTo(0, 9);
    expect(p.gradePercent).toBe(0);
    expect(p.gradeAngleDeg).toBeCloseTo(0, 9);
  });

  it('reports infinite grade for a vertical profile', () => {
    const p = profileMetrics(v(0, 0, 0), v(0, 0, 7), UP_Z);
    expect(p.length3d).toBeCloseTo(7, 9);
    expect(p.lengthHorizontal).toBeCloseTo(0, 9);
    expect(p.verticalDrop).toBeCloseTo(7, 9);
    expect(p.gradePercent).toBe(Infinity);
    expect(p.gradeAngleDeg).toBeCloseTo(90, 6);
  });

  it('signs the infinite grade for a straight-down profile (−∞)', () => {
    const p = profileMetrics(v(0, 0, 7), v(0, 0, 0), UP_Z);
    expect(p.verticalDrop).toBeCloseTo(-7, 9);
    expect(p.gradePercent).toBe(-Infinity);
    expect(p.gradeAngleDeg).toBeCloseTo(-90, 6);
  });

  it('signs the vertical drop — descending profile is negative', () => {
    const p = profileMetrics(v(0, 0, 10), v(5, 0, 0), UP_Z);
    expect(p.verticalDrop).toBeCloseTo(-10, 9);
    expect(p.gradePercent).toBeCloseTo(-200, 6);
    expect(p.gradeAngleDeg).toBeCloseTo(-63.435, 2);
  });

  it('handles a coincident pair without throwing', () => {
    const p = profileMetrics(v(2, 2, 2), v(2, 2, 2), UP_Z);
    expect(p.length3d).toBeCloseTo(0, 9);
    expect(p.lengthHorizontal).toBeCloseTo(0, 9);
    expect(p.verticalDrop).toBeCloseTo(0, 9);
    expect(p.gradePercent).toBe(0);
  });

  it('works with a Y-up axis (legacy GLTF coordinate convention)', () => {
    const p = profileMetrics(v(0, 0, 0), v(3, 4, 0), UP_Y);
    expect(p.length3d).toBeCloseTo(5, 9);
    expect(p.lengthHorizontal).toBeCloseTo(3, 9);
    expect(p.verticalDrop).toBeCloseTo(4, 9);
  });
});

describe('bearingDegrees (compass azimuth, Z-up)', () => {
  it('reads cardinal directions as 0 / 90 / 180 / 270', () => {
    expect(bearingDegrees(v(0, 0, 0), v(0, 1, 0), UP_Z)).toBeCloseTo(0, 6); // north (+Y)
    expect(bearingDegrees(v(0, 0, 0), v(1, 0, 0), UP_Z)).toBeCloseTo(90, 6); // east (+X)
    expect(bearingDegrees(v(0, 0, 0), v(0, -1, 0), UP_Z)).toBeCloseTo(180, 6); // south
    expect(bearingDegrees(v(0, 0, 0), v(-1, 0, 0), UP_Z)).toBeCloseTo(270, 6); // west
  });

  it('reads a NE diagonal as 45°', () => {
    expect(bearingDegrees(v(0, 0, 0), v(1, 1, 0), UP_Z)).toBeCloseTo(45, 6);
  });

  it('ignores the vertical component (bearing is map-plane only)', () => {
    expect(bearingDegrees(v(0, 0, 0), v(1, 0, 99), UP_Z)).toBeCloseTo(90, 6);
  });

  it('returns NaN for a purely vertical segment', () => {
    expect(Number.isNaN(bearingDegrees(v(0, 0, 0), v(0, 0, 5), UP_Z))).toBe(true);
  });

  it('uses a well-defined north reference for a Y-up scan', () => {
    // With up = +Y the basis falls back to north = +Z, so a +Z step reads as
    // due north (0°) and a horizontal step stays finite (bearing is defined).
    expect(bearingDegrees(v(0, 0, 0), v(0, 0, 1), UP_Y)).toBeCloseTo(0, 6);
    expect(Number.isFinite(bearingDegrees(v(0, 0, 0), v(1, 0, 0), UP_Y))).toBe(true);
  });
});

describe('elevationDatumOffset', () => {
  // The render origin of the user's streaming COPC: the octree cube centre,
  // ~830 m up the Z axis. Its up-axis component is what a local height must
  // regain to become the elevation the LAS header describes.
  const ORIGIN: Vec3 = [514_233.5, 2_105_887.25, 830.03];

  it('takes the origin z for a Z-up scan and the origin y for a Y-up scan', () => {
    expect(elevationDatumOffset(ORIGIN, UP_Z)).toBeCloseTo(830.03, 9);
    expect(elevationDatumOffset(ORIGIN, UP_Y)).toBeCloseTo(2_105_887.25, 9);
  });

  it('a cloud rendered at the world origin needs no datum restore', () => {
    expect(elevationDatumOffset(v(0, 0, 0), UP_Z)).toBe(0);
  });

  it('normalises the up axis rather than trusting its length', () => {
    expect(elevationDatumOffset(ORIGIN, v(0, 0, 3))).toBeCloseTo(830.03, 9);
  });

  it('a degenerate or non-finite input shifts nothing instead of poisoning the series', () => {
    expect(elevationDatumOffset(ORIGIN, v(0, 0, 0))).toBe(0);
    expect(elevationDatumOffset(v(0, 0, NaN), UP_Z)).toBe(0);
  });
});
