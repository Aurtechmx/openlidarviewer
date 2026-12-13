/**
 * lassoEmptyReason.test.ts
 *
 * A lasso that finds fewer than three points says why, not only "draw around
 * a denser region": a clip box or a hidden class held the points back, only
 * Withheld or noise points were inside, or the visible-surface basis dropped
 * the rest. The volume walk still returns null; the reason comes with it.
 */
import { describe, it, expect, vi } from 'vitest';
import { computeLassoVolume, drawnLockedEntries, type LassoVolumeHost } from '../src/render/measure/lassoVolumeCompute';
import { lassoEmptyReasonText } from '../src/ui/LassoVolumeTool';
import { PointCloud } from '../src/model/PointCloud';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';

const topDown = (x: number, y: number): { x: number; y: number } => ({ x, y });

function flat(n = 10): Float32Array {
  const p: number[] = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) p.push(c, r, 1);
  return new Float32Array(p);
}

function host(cloud: PointCloud, over: Partial<LassoVolumeHost> = {}): LassoVolumeHost {
  return {
    project: topDown as never, integrable: [['a', { cloud }]], streamingParts: [],
    wasReduced: () => false, visibilityFor: () => null, worldUp: [0, 0, 1], ...over,
  };
}

const box = [{ x: -1, y: -1 }, { x: 10, y: -1 }, { x: 10, y: 10 }, { x: -1, y: 10 }];
const tiny = [{ x: 20, y: 20 }, { x: 21, y: 20 }, { x: 21, y: 21 }];

function run(h: LassoVolumeHost, lasso = box) {
  const onEmpty = vi.fn();
  const out = computeLassoVolume({ host: h, lasso, referencePercentile: 0.05, onEmpty });
  return { out, onEmpty };
}

describe('why a lasso found nothing', () => {
  const cloud = new PointCloud({ positions: flat(), origin: [0, 0, 0], sourceFormat: 'las', name: 'a.las' });

  it('nothing inside the shape', () => {
    const { out, onEmpty } = run(host(cloud), tiny);
    expect(out).toBeNull();
    expect(onEmpty).toHaveBeenCalledWith('too-few');
  });

  it('a filter or the clip box hid every point', () => {
    const { out, onEmpty } = run(host(cloud, { visibilityFor: () => ({ keepPoint: () => false }) }));
    expect(out).toBeNull();
    expect(onEmpty).toHaveBeenCalledWith('hidden');
  });

  it('only Withheld points were inside', () => {
    const n = 100;
    const flags = new Uint8Array(n).fill(encodeExtendedClassificationFlags({ withheld: true }));
    const w = new PointCloud({ positions: flat(), origin: [0, 0, 0], sourceFormat: 'las', name: 'w.las', classificationFlags: flags });
    const { out, onEmpty } = run(host(w));
    expect(out).toBeNull();
    expect(onEmpty).toHaveBeenCalledWith('withheld-or-noise');
  });

  it('a found selection reports nothing', () => {
    const { out, onEmpty } = run(host(cloud));
    expect(out).not.toBeNull();
    expect(onEmpty).not.toHaveBeenCalled();
  });

  it('the points inside are on a locked scan', () => {
    const { out, onEmpty } = run(host(cloud, { integrable: [], locked: [['a', { cloud }]] }));
    expect(out).toBeNull();
    expect(onEmpty).toHaveBeenCalledWith('locked');
    expect(lassoEmptyReasonText('locked')).toMatch(/locked scan.*Unlock it with the lock button on its row in Data/);
  });

  it('a locked scan outside the shape, or hidden by a filter, is not the reason', () => {
    expect(run(host(cloud, { integrable: [], locked: [['a', { cloud }]] }), tiny).onEmpty).toHaveBeenCalledWith('too-few');
    const filtered = host(cloud, { integrable: [], locked: [['a', { cloud }]], visibilityFor: () => ({ keepPoint: () => false }) });
    expect(run(filtered).onEmpty).toHaveBeenCalledWith('too-few');
  });

  it('only drawn, locked layers are read for the reason', () => {
    const e = (visible: boolean, locked?: boolean) => ({ mesh: { visible }, locked });
    const clouds = new Map([['shownLocked', e(true, true)], ['hiddenLocked', e(false, true)], ['shown', e(true)]]);
    expect(drawnLockedEntries(clouds).map(([id]) => id)).toEqual(['shownLocked']);
  });

  it('each reason reads as a next step', () => {
    expect(lassoEmptyReasonText('hidden')).toBe('No visible points inside the shape. A clip box or hidden classes are hiding them.');
    expect(lassoEmptyReasonText('withheld-or-noise')).toBe('Only Withheld or noise points were inside the shape, and a volume leaves those out.');
    expect(lassoEmptyReasonText('occluded')).toBe('Points behind nearer surfaces were left out. Set the lasso selection basis to all depths to include them.');
    expect(lassoEmptyReasonText('too-few')).toBe('Fewer than 3 points inside the shape. Draw a larger shape around the points.');
  });
});
