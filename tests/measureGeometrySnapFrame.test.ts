/**
 * measureGeometrySnapFrame.test.ts
 *
 * Geometry snap crosses segments in the horizontal plane of the scan's own up
 * axis, so a Y-up scan is crossed in X/Z, not in its vertical X/Y plane. Its
 * segments are the edges the overlay draws: an Area's closing side, a box's
 * twelve edges and a height's two legs, not the stored point pairs.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import type { Vec3 } from '../src/render/navMath';
import { snapToIntersections, type Segments } from '../src/render/measure/snap';
import type { Measurement } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

describe('intersections on a Y-up scan', () => {
  // Two floor lines (Y = height) that cross in plan at x=0, z=0.
  const floor: Segments = [
    [[-1, 0, 0], [1, 0, 0]],
    [[0, 4, -1], [0, 4, 1]],
  ];

  it('cross in X/Z and average the height along Y', () => {
    const r = snapToIntersections(floor, [0, 2, 0], 1, [0, 1, 0]);
    expect(r?.kind).toBe('intersection');
    expect(r!.position[0]).toBeCloseTo(0, 9);
    expect(r!.position[1]).toBeCloseTo(2, 9);
    expect(r!.position[2]).toBeCloseTo(0, 9);
  });

  it('do not cross lines that meet only in the side elevation', () => {
    // In X/Y these cross at (0, 0); in plan one is at z=-5 and one at z=5.
    const side: Segments = [
      [[-1, 0, -5], [1, 0, -5]],
      [[0, -1, 5], [0, 1, 5]],
    ];
    expect(snapToIntersections(side, [0, 0, 0], 10, [0, 1, 0])).toBeNull();
  });
});

describe('the segments geometry snap uses', () => {
  async function segmentsFor(m: Partial<Measurement>): Promise<Vec3[][]> {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    measure.loadMeasurements([{ id: 'm', name: 'm', closed: false, ...m } as Measurement]);
    return (measure as unknown as { _snapSegments(): Vec3[][] })._snapSegments();
  }

  it('include the closing side of an Area', async () => {
    const segs = await segmentsFor({ kind: 'area', closed: true, points: [[0, 0, 0], [4, 0, 0], [4, 4, 0]] });
    const ring = segs[0];
    expect(ring[ring.length - 1]).toEqual([0, 0, 0]);
  });

  it('are the twelve drawn edges of a box, not its stored diagonal', async () => {
    const segs = await segmentsFor({ kind: 'box', points: [[0, 0, 0], [2, 2, 2]] });
    expect(segs).toHaveLength(12);
    for (const s of segs) {
      expect(s).toHaveLength(2);
      const d = Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1], s[1][2] - s[0][2]);
      expect(d).toBeCloseTo(2, 9);
    }
  });

  it('are the two legs of a height', async () => {
    const segs = await segmentsFor({ kind: 'height', points: [[0, 0, 0], [3, 0, 4]] });
    expect(segs[0]).toEqual([[0, 0, 0], [3, 0, 0], [3, 0, 4]]);
  });
});
