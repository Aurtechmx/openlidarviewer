/**
 * Measurement snapping reads the same point set as terrain, volumes and
 * profiles: a point the producer marked Withheld is never a snap target, and
 * never counts as a supporting return under a vertex. Overlap points stay
 * snappable. A cloud without a flags channel snaps exactly as before.
 */
import { describe, expect, it } from 'vitest';
import { buildPointSnapIndex, isOnMeasuredReturn, snapToNearestPoint, countPointsWithinRadius } from '../src/render/measure/snap';
import { ProjectSnapIndex, eligibleSnapLayers, type SnapLayerEntry } from '../src/render/measure/projectSnap';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';
import { PointCloud } from '../src/model/PointCloud';

const WITHHELD = encodeExtendedClassificationFlags({ synthetic: false, keyPoint: false, withheld: true, overlap: false });
const OVERLAP = encodeExtendedClassificationFlags({ synthetic: false, keyPoint: false, withheld: false, overlap: true });

/** Three returns on a line: the Withheld one at 1.0 sits nearest the query at 1.1. */
const LINE = new Float32Array([0, 0, 0, 1, 0, 0, 1.5, 0, 0]);
const LINE_FLAGS = new Uint8Array([0, WITHHELD, 0]);
const QUERY: [number, number, number] = [1.1, 0, 0];

function entry(flags?: Uint8Array): SnapLayerEntry {
  const cloud = new PointCloud({
    positions: LINE, origin: [0, 0, 0], sourceFormat: 'las', name: 'line',
    ...(flags ? { classificationFlags: flags } : {}),
  });
  return { cloud, mesh: { visible: true } };
}

function project(flags?: Uint8Array): ProjectSnapIndex {
  const s = new ProjectSnapIndex();
  s.setProvider(() => eligibleSnapLayers([['a', entry(flags)]], false));
  return s;
}

describe('snapping leaves Withheld points out', () => {
  it('takes the next kept point when the nearest point is Withheld', () => {
    const every = snapToNearestPoint(buildPointSnapIndex(LINE), QUERY, 1);
    expect(every?.pointIndex).toBe(1);
    const kept = snapToNearestPoint(buildPointSnapIndex(LINE, LINE_FLAGS), QUERY, 1);
    expect(kept?.pointIndex).toBe(2);
    expect(kept?.position).toEqual([1.5, 0, 0]);
    expect(kept?.distance).toBeCloseTo(0.4, 6);
  });

  it('finds no snap target when only Withheld points are in range', () => {
    expect(snapToNearestPoint(buildPointSnapIndex(LINE, LINE_FLAGS), QUERY, 0.2)).toBeNull();
    const all = buildPointSnapIndex(LINE, new Uint8Array(3).fill(WITHHELD));
    expect(all.count).toBe(0);
    expect(snapToNearestPoint(all, QUERY, 10)).toBeNull();
  });

  it('counts the Withheld points the index left out', () => {
    expect(buildPointSnapIndex(LINE, LINE_FLAGS).withheld).toBe(1);
    expect(buildPointSnapIndex(LINE).withheld).toBe(0);
  });

  it('keeps Overlap points as snap targets', () => {
    const hit = snapToNearestPoint(buildPointSnapIndex(LINE, new Uint8Array([0, OVERLAP, 0])), QUERY, 1);
    expect(hit?.pointIndex).toBe(1);
  });

  it('does not count a Withheld point as a supporting return', () => {
    const idx = buildPointSnapIndex(LINE, LINE_FLAGS);
    expect(isOnMeasuredReturn(idx, [1, 0, 0])).toBe(false);
    expect(isOnMeasuredReturn(idx, [1.5, 0, 0])).toBe(true);
    expect(countPointsWithinRadius(idx, [1, 0, 0], 0.6)).toBe(1);
    expect(countPointsWithinRadius(buildPointSnapIndex(LINE), [1, 0, 0], 0.6)).toBe(2);
  });

  it('carries the cloud flags through the project snap index', () => {
    const [layer] = eligibleSnapLayers([['a', entry(LINE_FLAGS)]], false);
    expect(layer.flags).toBe(LINE_FLAGS);
    const s = project(LINE_FLAGS);
    expect(s.nearest(QUERY, 1)?.pointIndex).toBe(2);
    expect(s.best([], QUERY, 1)?.position).toEqual([1.5, 0, 0]);
    expect(s.nearest(QUERY, 0.2)).toBeNull();
    expect(s.support([1, 0, 0]).snappedToPoint).toBe(false);
  });

  it('snaps exactly as before on a cloud with no flags channel or no Withheld point', () => {
    for (const s of [project(), project(new Uint8Array(3))]) {
      expect(s.nearest(QUERY, 1)?.pointIndex).toBe(1);
      expect(s.support([1, 0, 0]).snappedToPoint).toBe(true);
    }
  });
});
