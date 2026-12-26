/**
 * A ready view states the nodes in view that the point target or a low frame
 * rate left out. The count comes from the scheduler's own selection.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { StreamingScheduler, type SchedulerView } from '../src/render/streaming/StreamingScheduler';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { streamingBudgets } from '../src/render/streaming/streamingBudget';
import { deferredNodesLine, streamingViewStatus } from '../src/ui/streamingViewStatus';
import type { StreamingDiagnostics } from '../src/render/streaming/streamingDiagnostics';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { byClass, installFakeDom, type FakeEl } from './support/measurePanelDom';

const at = (s: number): number[] => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
const WIDE: SchedulerView = { viewProjection: at(1 / 256), cameraPosition: [0, 0, 0] };

/** Five nodes in view: 1000, 800, 600, 400 and 300 points. */
async function rig(pointBudget: number, over: { fail?: number; now?: () => number } = {}) {
  const { buffer } = buildSyntheticCopc({
    center: [0, 0, 0], halfsize: 128,
    nodes: [
      { key: [0, 0, 0, 0], pointCount: 1000 }, { key: [1, 0, 0, 0], pointCount: 800 }, { key: [1, 1, 0, 0], pointCount: 600 },
      { key: [2, 0, 0, 0], pointCount: 400 }, { key: [2, 1, 0, 0], pointCount: 300 },
    ],
  });
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer), 'five.copc.laz');
  const scheduler = new StreamingScheduler(cloud, {
    decode: (_c, meta) => {
      const n = (meta as { pointCount: number }).pointCount;
      return n === over.fail ? Promise.reject(new Error('unreadable')) : Promise.resolve({ pointCount: n, positions: new Float32Array(n * 3) });
    },
  }, { onNodeReady: () => undefined, onNodeEvicted: () => undefined }, { ...streamingBudgets('balanced', false), pointBudget }, over.now ? { now: over.now } : {});
  const run = async (view: SchedulerView = WIDE, ticks = 6): Promise<StreamingDiagnostics> => {
    for (let i = 0; i < ticks; i++) { scheduler.update(view); await new Promise((r) => setTimeout(r, 0)); }
    return scheduler.diagnostics();
  };
  return { cloud, scheduler, run };
}

describe('the scheduler reports what its selection left out', () => {
  it('has no figure before the first selection, or after a budget change until the next one', async () => {
    const { scheduler, run } = await rig(2000);
    expect(scheduler.diagnostics()).toMatchObject({ deferredNodes: null, deferralReason: null });
    expect(await run()).toMatchObject({ deferredNodes: 3 });
    scheduler.setBudgets({ pointBudget: 5000, maxConcurrentDecodes: 4 });
    expect(scheduler.diagnostics().deferredNodes).toBeNull();
    expect(await run()).toMatchObject({ readinessPhase: 'settled', wantedNodes: 5, deferredNodes: 0, deferralReason: 'none' });
  });

  it('counts each eligible node once and keeps the figure over cached ticks', async () => {
    const { cloud, scheduler, run } = await rig(2000);
    const first = await run();
    expect(first).toMatchObject({ readinessPhase: 'settled', visibleNodes: 5, wantedNodes: 2, deferredNodes: 3, deferralReason: 'point-target' });
    let walks = 0;
    const iterate = cloud.octree.store.iterate.bind(cloud.octree.store);
    cloud.octree.store.iterate = () => { walks++; return iterate(); };
    const rescores = scheduler.stats().fullRescoreCount;
    scheduler.update(WIDE);
    expect(scheduler.diagnostics()).toMatchObject({ deferredNodes: 3, deferralReason: 'point-target' });
    expect([walks, scheduler.stats().fullRescoreCount - rescores]).toEqual([0, 0]);
  });

  it('leaves out nodes outside the view', async () => {
    // Clip space spans x, y, z of -1 to 1 about a corner away from most nodes.
    const near: SchedulerView = { viewProjection: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 100, 100, 1], cameraPosition: [-100, -100, -100] };
    const { run } = await rig(1500);
    const d = await run(near);
    expect(d.visibleNodes).toBeLessThan(5);
    expect(d.deferredNodes).toBe(d.visibleNodes - d.wantedNodes);
  });

  it('names a low frame rate, and a refinement step, as the limit when they reduce the target', async () => {
    const slow = await rig(5000);
    (slow.scheduler as unknown as { _fpsBudgetFactor: number })._fpsBudgetFactor = 0.5;
    expect(await slow.run(WIDE, 1)).toMatchObject({ deferredNodes: 2, deferralReason: 'frame-rate' });
    const early = await rig(2500);
    expect(await early.run({ ...WIDE, refinementPhase: 'coverage' })).toMatchObject({ deferredNodes: 3, deferralReason: 'refinement' });
    expect(await early.run({ ...WIDE, refinementPhase: 'full-refine' })).toMatchObject({ deferredNodes: 2, deferralReason: 'point-target' });
  });
});

const TARGET = '3 more nodes in view are not requested: the point target is reached.';
const LOW_RATE = 'nodes in view are not requested: the point target is lowered for a low frame rate.';
const HINT = ' A higher quality loads more.';

describe('the streaming panel states it', () => {
  beforeAll(() => installFakeDom());

  it('only for a ready view, with the higher quality hint only when the point target alone is the limit', async () => {
    const d = await (await rig(2000)).run();
    expect(streamingViewStatus(d, false)).toMatchObject({ state: 'settled', headline: 'Current view ready', detail: '2 / 2 requested nodes resident', note: TARGET });
    expect(deferredNodesLine(d, true)).toBe(TARGET + HINT);
    expect(deferredNodesLine({ ...d, deferredNodes: 1 }, false)).toBe('1 more node in view is not requested: the point target is reached.');
    expect(deferredNodesLine({ ...d, deferralReason: 'frame-rate' }, true)).toBe(`3 more ${LOW_RATE}`);
    for (const none of [{ deferralReason: 'refinement' as const }, { deferredNodes: 0, deferralReason: 'none' as const }, { deferredNodes: null, deferralReason: null }]) {
      expect(deferredNodesLine({ ...d, ...none }, true)).toBe('');
    }
  });

  it('keeps the hint on a full target, whose depth step follows from the target itself', async () => {
    let clock = 0;
    const d = await (await rig(1850, { now: () => (clock += 200) })).run(WIDE, 30);
    expect(d).toMatchObject({ readinessPhase: 'settled', wantedNodes: 2, deferredNodes: 3, pressureDepthReduction: 1 });
    expect(streamingViewStatus(d, false, undefined, 0, true).note).toBe(TARGET + HINT);
  });

  it('does not call a node that is still drawn unloaded', async () => {
    const { scheduler, run } = await rig(5000);
    await run();
    (scheduler as unknown as { _fpsBudgetFactor: number })._fpsBudgetFactor = 0.5;
    const d = await run();
    expect(d).toMatchObject({ readinessPhase: 'settled', residentNodes: 3, residentPoints: 3100, deferredNodes: 2, deferralReason: 'frame-rate' });
    expect(streamingViewStatus(d, false, undefined, 0, true).note).toBe(`2 more ${LOW_RATE}`);
  });

  it('leaves failed, paused, loading, empty and missing-page states as they are', async () => {
    const d = await (await rig(2000)).run();
    const gaps = { missing: 1, retrying: 0 };
    expect(streamingViewStatus(d, true)).toMatchObject({ state: 'paused' });
    expect(streamingViewStatus(d, false, gaps)).toMatchObject({ state: 'incomplete' });
    expect(streamingViewStatus({ ...d, readinessPhase: 'loading' }, false)).toMatchObject({ state: 'loading' });
    expect(streamingViewStatus({ ...d, wantedNodes: 0 }, false)).toMatchObject({ state: 'unknown' });
    const failed = await (await rig(2000, { fail: 800 })).run(WIDE, 3);
    for (const v of [
      streamingViewStatus(d, true), streamingViewStatus(d, false, gaps), streamingViewStatus({ ...d, readinessPhase: 'loading' }, false),
      streamingViewStatus({ ...d, wantedNodes: 0 }, false), streamingViewStatus({ ...failed, failedNodes: Math.max(1, failed.failedNodes) }, false),
    ]) expect(v.note ?? '').toBe('');
  });

  it('shows the line outside any live region, writes it once, and clears it', async () => {
    const { StreamingPanel } = await import('../src/ui/StreamingPanel');
    const panel = new StreamingPanel({
      onColorMode() {}, onQuality() {}, onPauseToggle() {}, onClearCache() {}, onRetryMissing() {}, onGradeFullCloud() {}, onCancelGrade() {},
    });
    const line = byClass(panel.element as unknown as FakeEl, 'olv-stream-deferred')!;
    let writes = 0;
    let text = '';
    Object.defineProperty(line, 'textContent', { get: () => text, set: (v: string) => { writes++; text = v; } });
    const d = await (await rig(2000)).run();
    panel.setQuality('balanced');
    for (let i = 0; i < 4; i++) panel.setViewDiagnostics(d);
    expect([text, writes]).toEqual([TARGET + HINT, 1]);
    expect(line.getAttribute('role')).toBeNull();
    expect(line.getAttribute('aria-live')).toBeNull();
    // The highest quality is already on, so there is nothing to suggest.
    panel.setQuality('high');
    panel.setViewDiagnostics(d);
    expect(text).toBe(TARGET);
    panel.setViewDiagnostics({ ...d, readinessPhase: 'loading' });
    expect(text).toBe('');
  });
});
