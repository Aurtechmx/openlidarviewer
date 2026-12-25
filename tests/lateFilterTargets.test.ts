/**
 * lateFilterTargets.test.ts: a hidden class or a filter window restored before
 * a streamed scan has reported its classes or its ranges stays on when they
 * arrive.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { Inspector } from '../src/ui/Inspector';
import { ClassVisibility } from '../src/render/class/classVisibility';
import { seedStreamLegend } from '../src/app/classLegendRefresh';
import { createInspectorVisualCoordinator } from '../src/app/inspectorVisualCoordinator';
import { fakeCallbacks, installInspectorFakeDom } from './helpers/inspectorLazyHarness';

vi.mock('../src/lazyChunks', () => ({
  loadLayerHealthCard: vi.fn(() => new Promise(() => {})),
  loadLayerGroupsPanel: vi.fn(() => new Promise(() => {})),
  loadRenderProvenance: vi.fn(() => new Promise(() => {})),
  loadRenderReport: vi.fn(() => new Promise(() => {})),
  loadRenderCrs: vi.fn(() => new Promise(() => {})),
}));

beforeAll(installInspectorFakeDom);

function inspector() {
  const live = { elevation: null as [number, number] | null, intensity: null as [number, number] | null };
  const ins = new Inspector({ ...fakeCallbacks(), onElevationFilter: (w: [number, number] | null) => { live.elevation = w; }, onIntensityFilter: (w: [number, number] | null) => { live.intensity = w; } } as never);
  return { ins, live };
}

describe('a filter window restored before the range arrives', () => {
  it('stays on when the range arrives', () => {
    const { ins, live } = inspector();
    ins.restoreElevationFilter([10, 20]);
    ins.restoreIntensityFilter([100, 200]);
    ins.setElevationExtent({ min: 0, max: 100 });
    ins.setIntensityExtent({ min: 0, max: 1000 });
    expect(live).toEqual({ elevation: [10, 20], intensity: [100, 200] });
  });

  it('is off when it was cleared before the range arrived, or the scan closed', () => {
    const { ins, live } = inspector();
    ins.restoreElevationFilter([10, 20]);
    ins.restoreElevationFilter(null);
    ins.setElevationExtent({ min: 0, max: 100 });
    expect(live.elevation).toBeNull();
    const b = inspector();
    b.ins.restoreElevationFilter([10, 20]);
    b.ins.setElevationExtent(null);
    b.ins.setElevationExtent({ min: 0, max: 100 });
    expect(b.live.elevation).toBeNull();
  });

  it('goes with its scan when another range replaces the one it was set on', () => {
    const { ins, live } = inspector();
    ins.setElevationExtent({ min: 0, max: 100 });
    ins.restoreElevationFilter([10, 20]);
    ins.setElevationExtent({ min: 500, max: 600 });
    expect(live.elevation).toBeNull();
  });
});

describe('a filter window set before the first range report of a stream', () => {
  /** The first range report of a stream, as the coordinator hands it over. */
  function report(ins: Inspector, elevation: { min: number; max: number }, intensity: { min: number; max: number } | null) {
    createInspectorVisualCoordinator({
      source: { hasStreamingCloud: () => true, elevationExtent: () => elevation, intensityExtent: () => intensity, streamingRangesSeeded: () => ({ elevation: true, intensity: intensity !== null, gpsTime: false, returnNumber: false }) } as never,
      view: { setElevationExtent: (e: never, k: never) => ins.setElevationExtent(e, k), setIntensityExtent: (e: never, k: never) => ins.setIntensityExtent(e, k) } as never,
      sink: {} as never, activeScanId: () => null, colorMode: {} as never, afterColorModeChange: () => {}, onPreferenceChanged: () => {},
    }).seedStreamingFilterExtents();
  }

  it('stays on when a static layer gave another range before', () => {
    const { ins, live } = inspector();
    ins.setElevationExtent({ min: 0, max: 100 });
    ins.setIntensityExtent({ min: 0, max: 255 });
    ins.restoreElevationFilter([10, 20]);
    ins.restoreIntensityFilter([100, 200]);
    report(ins, { min: -5, max: 140 }, { min: 0, max: 1000 });
    expect(live).toEqual({ elevation: [10, 20], intensity: [100, 200] });
  });

  it('stays on when it covered the whole range of the static layer', () => {
    const { ins, live } = inspector();
    ins.setElevationExtent({ min: 0, max: 100 });
    ins.setIntensityExtent({ min: 0, max: 255 });
    ins.restoreElevationFilter([-1, 120]);
    ins.restoreIntensityFilter([0, 300]);
    report(ins, { min: -5, max: 140 }, { min: 0, max: 1000 });
    expect(live).toEqual({ elevation: [-1, 120], intensity: [0, 300] });
  });

  it('stays on when the first node has no measured intensity', () => {
    const { ins, live } = inspector();
    ins.restoreIntensityFilter([100, 200]);
    report(ins, { min: 0, max: 100 }, null);
    expect(live.intensity).toEqual([100, 200]);
    ins.setIntensityExtent({ min: 0, max: 1000 }, true);
    expect(live.intensity).toEqual([100, 200]);
  });

  it('is none when none was set, or it was cleared', () => {
    const { ins, live } = inspector();
    ins.setElevationExtent({ min: 0, max: 100 });
    report(ins, { min: -5, max: 140 }, null);
    expect(live.elevation).toBeNull();
    ins.restoreElevationFilter([10, 20]);
    ins.restoreElevationFilter(null);
    report(ins, { min: -5, max: 150 }, null);
    expect(live.elevation).toBeNull();
  });
});

describe('classes hidden before the first class of a stream arrives', () => {
  function legend(hidden: number[]) {
    const l = {
      visibility: new ClassVisibility(), counts: new Map<number, number>(), applied: [] as number[][],
      getVisibility: () => l.visibility, hasClasses: () => l.counts.size > 0,
      setClasses: (c: Map<number, number>) => { l.counts = new Map(c); l.visibility = new ClassVisibility(); },
      setStreamingMode: () => {}, show: () => {},
      applyFilter: (codes: readonly number[]) => { l.visibility.setHidden(codes); l.applied.push([...codes]); },
    };
    l.visibility.setHidden(hidden);
    return l;
  }

  it('stay hidden', () => {
    const l = legend([0, 7]);
    seedStreamLegend(l, new Map([[2, 5]]), 6);
    expect(l.getVisibility().hiddenCodes()).toEqual([0, 7]);
  });

  it('are none when none was hidden, and no filter is applied', () => {
    const l = legend([]);
    seedStreamLegend(l, new Map([[2, 5]]), 6);
    expect(l.applied).toEqual([]);
  });

  it('are kept by the app when the first node reports its classes', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    expect(main).toContain('if (!classLegendPanel.hasClasses()) seedStreamLegend(classLegendPanel, fresh, viewer.streamingCloud?.pointFormat);');
  });
});
