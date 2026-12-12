/**
 * frameChangeWiring.test.ts — the destructive frame-change cascade runs on a
 * frame CHANGE, not on every CRS broadcast.
 *
 * CrsService broadcasts on every resolution. The cascade (cancel the grade,
 * invalidate every derived classification, drop the terrain cache) used to be
 * the subscriber body, so an additive second-layer open re-resolving the same
 * CRS ran it against the first layer. The per-broadcast work still runs every
 * time; the cascade is gated on the revision.
 */

import { describe, it, expect, vi } from 'vitest';
import { wireFrameChange } from '../src/app/classLegendRefresh';

function service(revisions: number[]) {
  let fn: ((r: null) => void) | null = null;
  let i = 0;
  return {
    subscribe: (f: (r: null) => void) => { fn = f; },
    crsRevision: () => revisions[Math.min(i, revisions.length - 1)],
    /** Simulate one broadcast at the next scripted revision. */
    fire: () => { i++; fn?.(null); },
  };
}

describe('wireFrameChange', () => {
  it('runs the per-broadcast work every time and the cascade only on a new revision', () => {
    const svc = service([1, 1, 1, 2, 2]); // initial 1; broadcasts at 1, 1, 2, 2
    const onResolved = vi.fn();
    const cancel = vi.fn();
    const invalidate = vi.fn(() => []);
    const clear = vi.fn();
    wireFrameChange({
      crsService: svc, onResolved, cancelFullCloudGrade: cancel, invalidate,
      clearTerrainCache: clear, noteStale: () => {},
    });
    svc.fire(); // rev 1 == seen: same frame re-resolved (second tile of one survey)
    svc.fire(); // rev 1 again
    expect(onResolved).toHaveBeenCalledTimes(2);
    expect(cancel, 'the cascade ran for a frame that had not moved').not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();

    svc.fire(); // rev 2: the frame changed
    expect(cancel).toHaveBeenCalledTimes(1);
    // invalidate/clear are noteDerivedClassesFrameChanged's decision (it acts
    // only when a derived cloud exists); that helper has its own tests. The
    // unit here is the GATE, which `cancel` witnesses.

    svc.fire(); // rev 2 again: the SAME new frame, no second cascade
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('reads the frame after the change, so the notice names no run that would refuse in it', () => {
    const svc = service([1, 2]);
    const noteStale = vi.fn();
    wireFrameChange({
      crsService: svc, onResolved: () => {}, cancelFullCloudGrade: () => {}, invalidate: () => ['f'],
      clearTerrainCache: () => {}, noteStale, filled: () => true,
      frame: () => ({ isGeographic: true, verticalScaleState: 'valid' }),
    });
    svc.fire();
    expect(String(noteStale.mock.calls[0]![0])).toMatch(/Fill unclassified points cannot run here: this scan\u2019s coordinates are in degrees/);
    expect(String(noteStale.mock.calls[0]![0])).not.toMatch(/Restore earlier classes/);
  });

  it('restates the held result\'s caveat on a frame change, with or without derived classes', () => {
    const svc = service([1, 1, 2]);
    const restate = vi.fn();
    wireFrameChange({
      crsService: svc, onResolved: () => {}, cancelFullCloudGrade: () => {}, invalidate: () => [],
      clearTerrainCache: () => {}, noteStale: () => {}, restate,
    });
    svc.fire();
    expect(restate).not.toHaveBeenCalled();
    svc.fire();
    expect(restate).toHaveBeenCalledTimes(1);
  });

  it('a frame change with no derived classes caveats the held result', async () => {
    const { installAnalysePanelDom } = await import('./helpers/analysePanelDom');
    installAnalysePanelDom({ ns: true });
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const { analyseContours } = await import('../src/terrain/contour/analyseContours');
    const { FRESHNESS_STANDING } = await import('../src/science/analysisFreshness');
    const svc = service([0, 1]);
    const panel = new AnalysePanel({ getActiveScanId: () => 'a', crsRevision: () => svc.crsRevision() });
    const pts = [];
    for (let x = 0; x <= 20; x++) for (let y = 0; y <= 20; y++) pts.push({ x, y, z: Math.sin(x / 4) + Math.cos(y / 5) });
    panel.update(analyseContours(pts, { cellSizeM: 2, intervalM: 0.5 }), { targetId: 'a', crsRevision: 0 });
    wireFrameChange({
      crsService: svc, onResolved: () => {}, cancelFullCloudGrade: () => {}, invalidate: () => [],
      clearTerrainCache: () => {}, noteStale: () => {}, restate: () => panel.restateStaleNotice(),
    });
    svc.fire();
    const notice = (panel.element as unknown as { findByClass(c: string): Array<{ textContent: string }> }).findByClass('olv-analyse-stale-notice')[0]!;
    expect(notice.textContent).toBe(FRESHNESS_STANDING.frame);
  });
});
