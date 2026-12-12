/**
 * derivedClassFrameStaleVisible.test.ts
 *
 * A coordinate system change marks Auto-classify's derived classes stale, and
 * Analyse leaves them out. The user is told where they look: the frame notice
 * goes to the app toast as well as the Analyse caveat (which shows only over a
 * held result), and the Classes legend and the Data tab say the derived
 * classes are out of date until Classify runs again.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { CLASS_FRAME_STALE_NOTICE, wireFrameChange } from '../src/app/classLegendRefresh';
import { FRAME_STALE_CLASSES_LINE } from '../src/render/class/classifyCopy';
import { ClassLegendPanel } from '../src/ui/ClassLegendPanel';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

beforeAll(installLiveFakeDom);

function service(revisions: number[]) {
  let fn: ((r: null) => void) | null = null;
  let i = 0;
  return {
    subscribe: (f: (r: null) => void) => { fn = f; },
    crsRevision: () => revisions[Math.min(i, revisions.length - 1)],
    fire: () => { i++; fn?.(null); },
  };
}

describe('frame change on derived classes', () => {
  it('toasts the stale notice and repaints the class captions', () => {
    const svc = service([1, 2]);
    const announce = vi.fn();
    const refreshClasses = vi.fn();
    wireFrameChange({
      crsService: svc, onResolved: () => {}, cancelFullCloudGrade: () => {}, invalidate: () => ['a'],
      clearTerrainCache: () => {}, noteStale: () => {}, announce, refreshClasses,
    } as never);
    svc.fire();
    expect(announce).toHaveBeenCalledWith(CLASS_FRAME_STALE_NOTICE);
    expect(refreshClasses).toHaveBeenCalledTimes(1);
  });

  it('says nothing when no derived classes went stale', () => {
    const svc = service([1, 2]);
    const announce = vi.fn();
    wireFrameChange({
      crsService: svc, onResolved: () => {}, cancelFullCloudGrade: () => {}, invalidate: () => [],
      clearTerrainCache: () => {}, noteStale: () => {}, announce,
    } as never);
    svc.fire();
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('Classes legend over stale derived classes', () => {
  const text = (p: ClassLegendPanel): string => (p.element as unknown as FakeEl).textContent;

  it('states the classes are out of date until Classify runs again, then clears', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[2, 900], [5, 100]]));
    panel.syncProvenance('derived');
    let stale = true;
    (panel as unknown as { setFrameStaleQuery(fn: () => boolean): void }).setFrameStaleQuery(() => stale);
    expect(text(panel)).toContain(FRAME_STALE_CLASSES_LINE);
    expect(panel.classesFrameStale()).toBe(true);
    stale = false; // a new Auto-classify run derived them under the frame now in force
    panel.refreshFrameStale();
    expect(text(panel)).not.toContain(FRAME_STALE_CLASSES_LINE);
    expect(panel.classesFrameStale()).toBe(false);
  });

  it('says nothing over the file\'s own classes', () => {
    const panel = new ClassLegendPanel();
    panel.setClasses(new Map([[2, 900]]));
    panel.setFrameStaleQuery(() => true);
    expect(panel.classesFrameStale()).toBe(false);
    expect(text(panel)).not.toContain(FRAME_STALE_CLASSES_LINE);
  });
});

describe('Data tab over stale derived classes', () => {
  const rows = [{ code: 2, name: 'Ground', share: 91, color: [1, 1, 1] as const }];
  async function home(stale: boolean) {
    const { createDataHome } = await import('../src/app/workspace/dataHome');
    const h = createDataHome({
      hasScan: () => true, classRows: () => rows, sourceSummary: () => '', inspectorCollapsed: () => false,
      openClasses: () => {}, openSource: () => {}, openLayerHealth: () => {}, openFile: () => {},
      classesProvenance: () => 'derived', classesFrameStale: () => stale,
    } as never);
    h.refresh();
    return h.element as unknown as FakeEl;
  }

  it('marks the count and the caption out of date', async () => {
    const root = await home(true);
    const toggle = root.find((e) => e.hasClass('olv-data-class-toggle'))!;
    expect(toggle.textContent).toContain('1 derived, out of date');
    expect(root.find((e) => e.hasClass('olv-data-class-prov'))!.textContent).toContain(FRAME_STALE_CLASSES_LINE);
  });

  it('reads as before once Classify ran again', async () => {
    const root = await home(false);
    expect(root.find((e) => e.hasClass('olv-data-class-toggle'))!.textContent).not.toContain('out of date');
    expect(root.find((e) => e.hasClass('olv-data-class-prov'))!.textContent).not.toContain(FRAME_STALE_CLASSES_LINE);
  });
});
