/**
 * utmRing.test.ts
 *
 * A longitude and latitude outline on a UTM grid: every position in the scan's
 * own zone, edges split until the polyline follows the true edge, and the same
 * points either way round. `verifyBoundaryProj.test.ts` compares them with PROJ.
 */
import { describe, it, expect } from 'vitest';
import { BOUNDARY_TRANSFORM, projectRingToUtm, type BoundaryTransform, type ProjectedRing } from '../src/geo/utmRing';
import type { LonLat } from '../src/io/analysisBoundary';

const N12 = { zone: 12, hemisphere: 'N' } as const;
const project = (ring: readonly LonLat[], to: { zone: number; hemisphere: 'N' | 'S' } = N12, settings?: BoundaryTransform): ProjectedRing => {
  const r = projectRingToUtm(ring, to, settings);
  if ('refusal' in r) throw new Error(r.refusal);
  return r;
};
const why = (ring: readonly LonLat[], to: { zone: number; hemisphere: 'N' | 'S' } = N12, settings?: BoundaryTransform): { code: string; refusal: string } => {
  const r = projectRingToUtm(ring, to, settings);
  if (!('refusal' in r)) throw new Error('was projected');
  return r;
};
const box = (lon: number, lat: number, w: number, h = w): LonLat[] => [[lon, lat], [lon + w, lat], [lon + w, lat + h], [lon, lat + h]];

describe('positions', () => {
  it('puts 0 N, 111 W at 500,000 m east and 0 m north in zone 12N', () => {
    const { ring } = project([[-111, 0], [-110.999, 0], [-110.999, 0.001]]);
    expect(ring[0]![0]).toBeCloseTo(500_000, 6);
    expect(ring[0]![1]).toBeCloseTo(0, 6);
    expect(ring).toHaveLength(3);
  });

  it('refuses a vertex in another zone or hemisphere, and an edge that only passes through one', () => {
    expect(why(box(-108.001, 40, 0.002))).toMatchObject({ code: 'frame.unsupported', refusal: expect.stringMatching(/Vertex 2 is in UTM zone 13N.*zone 12N/) });
    expect(why(box(-111, -0.001, 0.0005))).toMatchObject({ code: 'frame.unsupported', refusal: expect.stringMatching(/Vertex 1 is in UTM zone 12S/) });
    // Zone 32 is widened to the west between 56 and 64 N, and the edge's ends are south and north of that.
    expect(why([[5.9, 55.9], [5.9, 64.1], [5.5, 64.1], [5.5, 55.9]], { zone: 31, hemisphere: 'N' }).refusal).toMatch(/The edge from vertex 1 to vertex 2 passes through UTM zone 32N/);
    expect(why([[-111, 83.9], [-110, 84.1], [-110, 83.9]])).toMatchObject({ code: 'frame.unsupported', refusal: expect.stringMatching(/Vertex 2.*84/) });
  });

  it('accepts a boundary that reaches the zone edge from inside', () => {
    expect(project([[-114, 40], [-113.999, 40], [-113.999, 40.001]]).ring[0]![0]).toBeGreaterThan(200_000);
    expect(why([[-108, 40], [-108.001, 40], [-108.001, 40.001]]).refusal).toMatch(/Vertex 1 is in UTM zone 13N/);
  });
});

describe('subdivision', () => {
  it('records its settings', () => {
    expect(BOUNDARY_TRANSFORM).toEqual({ version: 1, maxDeviation: 0.01, maxChord: 1000, maxDepth: 16, maxVertices: 1024 });
    expect(project(box(-111, 10, 0.01)).transform).toBe(BOUNDARY_TRANSFORM);
  });

  it('splits an edge longer than 1 km and leaves a short one whole', () => {
    // On the central meridian the edges are straight, so only the length splits them.
    const north = (metres: number): LonLat => [-111, 10 + metres / 110_608];
    expect(project([north(0), north(990), [-111.0001, 10]]).ring).toHaveLength(3);
    expect(project([north(0), north(1010), [-111.0001, 10]]).ring).toHaveLength(5);
  });

  it('splits an edge under 1 km that bows by more than 1 cm', () => {
    // Along a parallel at 60 N the sagitta is near c² tan(lat) / 8R: 1 cm at about 540 m.
    const along = (metres: number): LonLat => [-111 + metres / 55_800, 60];
    expect(project([along(0), along(500), [-111, 60.001]]).ring).toHaveLength(3);
    expect(project([along(0), along(620), [-111, 60.001]]).ring.length).toBeGreaterThan(3);
  });

  it('gives the same points for the ring read backwards', () => {
    const ring: LonLat[] = [[-113.9, 40], [-113.85, 40.013], [-113.87, 40.05], [-113.93, 40.02]];
    const key = (r: ProjectedRing): string[] => r.ring.map((p) => p.join()).sort();
    expect(key(project([...ring].reverse()))).toEqual(key(project(ring)));
  });

  it('shares the points of an edge between two neighbours', () => {
    const left = project(box(-111.05, 45, 0.05)).ring.map((p) => p.join());
    const right = project(box(-111, 45, 0.05)).ring.map((p) => p.join());
    const shared = left.filter((p) => right.includes(p));
    expect(shared.length).toBeGreaterThan(5);
  });

  it('stops at the depth and vertex limits', () => {
    expect(why(box(-111, 45, 0.05), N12, { ...BOUNDARY_TRANSFORM, maxDepth: 2 })).toMatchObject({ code: 'budget.exceeded', refusal: expect.stringMatching(/The edge from vertex 1 to vertex 2 .*2 times/) });
    const wide = box(-113.5, 40, 5);
    expect(why(wide)).toMatchObject({ code: 'budget.exceeded', refusal: expect.stringMatching(/more than 1,024 vertices/) });
    const n = project(box(-111, 45, 0.05)).ring.length;
    expect(project(box(-111, 45, 0.05), N12, { ...BOUNDARY_TRANSFORM, maxVertices: n }).ring).toHaveLength(n);
    expect(why(box(-111, 45, 0.05), N12, { ...BOUNDARY_TRANSFORM, maxVertices: n - 1 }).code).toBe('budget.exceeded');
  });
});
