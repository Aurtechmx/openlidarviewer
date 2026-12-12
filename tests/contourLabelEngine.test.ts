/**
 * contourLabelEngine.test.ts
 *
 * Print-aware label placement (spec §17): priority order, the audit, upright
 * text, and the honesty rule that an unsupported span is never labelled.
 */

import { describe, it, expect } from 'vitest';
import {
  placeContourLabels,
  type LabelEngineParams,
} from '../src/terrain/contourStudio/contourLabelEngine';
import type { ContourFeature } from '../src/terrain/contour/contourFeatureModel';

function feature(coords: Array<[number, number]>, over: Partial<ContourFeature> = {}): ContourFeature {
  return {
    value: 10, isIndex: false, grade: 'solid', meanConfidence: 90, closed: false, coordinates: coords, ...over,
  } as ContourFeature;
}

const params: LabelEngineParams = {
  page: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  minStraightLen: 5,
  maxCurvature: 0.4,
  edgeMargin: 2,
  labelHeight: 2,
  charWidth: 1,
  minFeatureLenForScale: 4,
};

const straightLong = (y: number, over: Partial<ContourFeature> = {}) =>
  feature([[10, y], [30, y], [50, y]], over); // length 40, dead straight, central

describe('placeContourLabels', () => {
  it('places a label on a long straight measured contour, upright and on-line', () => {
    const { labels, audit } = placeContourLabels([straightLong(50)], params);
    expect(labels).toHaveLength(1);
    expect(audit.placed).toBe(1);
    expect(labels[0].support).toBe('measured');
    expect(Math.abs(labels[0].angle)).toBeLessThanOrEqual(Math.PI / 2); // upright
    // Placed on the line (y == 50) near its centre.
    expect(labels[0].y).toBeCloseTo(50, 6);
  });

  it('keeps off a box that is already taken, in both modes', () => {
    const taken = [{ minX: 29, minY: 49, maxX: 31, maxY: 51 }];
    for (const repeatEveryLen of [undefined, 100]) {
      const free = placeContourLabels([straightLong(50)], { ...params, repeatEveryLen });
      const kept = placeContourLabels([straightLong(50)], { ...params, repeatEveryLen, taken });
      expect(free.labels).toHaveLength(1);
      expect(kept.labels).toHaveLength(0);
      expect(kept.audit.suppressedByCollision).toBe(1);
    }
  });

  it('keeps a clear gap between labels and drops a label that cannot keep it', () => {
    // Two parallel contours 4 units apart; labels 2 units high centred on them leave 2 units clear.
    const near = [straightLong(50, { value: 10 }), straightLong(54, { value: 15 })];
    for (const repeatEveryLen of [undefined, 100]) {
      expect(placeContourLabels(near, { ...params, repeatEveryLen }).labels).toHaveLength(2);
      const spaced = placeContourLabels(near, { ...params, repeatEveryLen, minGap: 1.5 * params.labelHeight });
      expect(spaced.labels).toHaveLength(1);
      expect(spaced.audit.suppressedByCollision).toBe(1);
    }
    // Far enough apart, both stay.
    expect(placeContourLabels([straightLong(50), straightLong(60, { value: 15 })], { ...params, minGap: 3 }).labels).toHaveLength(2);
  });

  it('never labels an unsupported (gap) span; records a support suppression', () => {
    const { labels, audit } = placeContourLabels([straightLong(50, { grade: 'gap' })], params);
    expect(labels).toHaveLength(0);
    expect(audit.suppressedBySupport).toBe(1);
  });

  it('labels an interpolated span but marks it interpolated', () => {
    const { labels } = placeContourLabels([straightLong(50, { grade: 'dashed' })], params);
    expect(labels).toHaveLength(1);
    expect(labels[0].support).toBe('interpolated');
  });

  it('suppresses a feature too short for the scale', () => {
    const tiny = feature([[10, 10], [11, 10]]); // length 1 < minFeatureLenForScale
    const { labels, audit } = placeContourLabels([tiny], params);
    expect(labels).toHaveLength(0);
    expect(audit.suppressedByScale).toBe(1);
  });

  it('suppresses a jagged feature with no straight run long enough to host a label', () => {
    // Sharp turns AND short segments (~2.2 units each < minStraightLen 5), so no
    // low-curvature run clears the minimum straight length.
    const zig = feature([[10, 10], [11, 12], [12, 10], [13, 12], [14, 10], [15, 12], [16, 10]]);
    const { labels, audit } = placeContourLabels([zig], params);
    expect(labels).toHaveLength(0);
    expect(audit.suppressedByCurvature).toBe(1);
  });

  it('suppresses a second label that would collide with the first', () => {
    // Two parallel lines one unit apart — label boxes (height 2) overlap.
    const { labels, audit } = placeContourLabels([straightLong(50), straightLong(50.5)], params);
    expect(labels).toHaveLength(1);
    expect(audit.suppressedByCollision).toBe(1);
  });

  it('tests a steep label on the space it covers once rotated', () => {
    // Two upright (vertical) lines half a label height apart, their midpoints
    // offset along the line by less than a label's length. Unrotated boxes
    // would sit one above the other; the drawn labels overlap.
    const a = feature([[50, 20], [50, 50], [50, 80]], { value: 10000 });
    const b = feature([[51, 23], [51, 53], [51, 83]], { value: 10001 });
    const { labels, audit } = placeContourLabels([a, b], params);
    expect(labels).toHaveLength(1);
    expect(audit.suppressedByCollision).toBe(1);
  });

  it('prioritises index contours first', () => {
    const intermediate = straightLong(30, { value: 3 });
    const index = straightLong(70, { value: 5, isIndex: true });
    // Tight cap of 1 → the index contour must win.
    const { labels } = placeContourLabels([intermediate, index], { ...params, maxLabels: 1 });
    expect(labels).toHaveLength(1);
    expect(labels[0].isIndex).toBe(true);
    expect(labels[0].value).toBe(5);
  });

  it('honours indexOnly by not labelling intermediate contours', () => {
    const { labels } = placeContourLabels([straightLong(50, { isIndex: false })], { ...params, indexOnly: true });
    expect(labels).toHaveLength(0);
  });

  it('uses the injected locale formatter for the label text', () => {
    const { labels } = placeContourLabels([straightLong(50, { value: 1234.5 })], {
      ...params,
      formatValue: (v) => `${v.toFixed(1)} m`,
    });
    expect(labels[0].text).toBe('1234.5 m');
  });

  it('labels a dense contour in linear time', () => {
    // A 32,768-vertex serpentine: resampling once measured the whole line per sample.
    const extent = 255;
    const coordinates: [number, number][] = [];
    for (let y = 0; y < 128; y++) for (let i = 0; i <= extent; i++) coordinates.push([y % 2 ? extent - i : i, y]);
    const dense = feature(coordinates, { value: 100, isIndex: true });
    const t0 = performance.now();
    const { labels } = placeContourLabels([dense], {
      ...params,
      page: { minX: 0, minY: 0, maxX: extent, maxY: 127 },
      minStraightLen: extent * 0.03, maxCurvature: 0.5, edgeMargin: extent * 0.015,
      labelHeight: 3, charWidth: 1.5, minFeatureLenForScale: extent * 0.04,
      repeatEveryLen: extent * 0.28, maxLabels: 60, indexOnly: true,
    });
    expect(labels).toHaveLength(60);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
