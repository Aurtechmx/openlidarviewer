/**
 * The Observatory runner's cancel(): the worker job is dropped, a late result
 * is not committed, and the result held before the run comes back.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ObservatoryCloudInput, ObservatoryRunOutcome } from '../src/app/observatoryFromCloud';

let settle: ((o: ObservatoryRunOutcome) => void) | null = null;
const cancelJob = vi.fn();
vi.mock('../src/app/observatoryWorkerClient', () => ({
  computeObservatoryInWorker: () => new Promise<ObservatoryRunOutcome>((resolve) => { settle = resolve; }),
  cancelObservatoryJob: () => cancelJob(),
}));

const { createObservatoryRunner } = await import('../src/app/observatoryRunner');

const CLOUD: ObservatoryCloudInput = { positions: new Float32Array(0), sourceOrigin: [0, 0, 0], bounds: () => ({ min: [0, 0, 0], max: [1, 1, 1] }) };
const OUTCOME: ObservatoryRunOutcome = { status: 'ineligible', reason: 'no-stations' };
const deps = { getActiveCloud: () => CLOUD, getDatasetId: () => 'scan-1', getCrsRevision: () => 0, buildOptions: () => ({ filename: null, metresPerUnit: null, buildTag: 'test' }) };

beforeEach(() => { settle = null; cancelJob.mockClear(); });

describe('Observatory cancel', () => {
  it('stops a first run, returns to idle and drops the late result', async () => {
    const runner = createObservatoryRunner(deps);
    runner.run();
    expect(runner.getState().phase).toBe('running');
    runner.cancel();
    expect(cancelJob).toHaveBeenCalled();
    expect(runner.getState()).toEqual({ phase: 'idle' });
    settle!(OUTCOME);
    await Promise.resolve();
    expect(runner.getState()).toEqual({ phase: 'idle' });
  });

  it('puts back the result held before the run', async () => {
    const runner = createObservatoryRunner(deps);
    runner.run();
    settle!(OUTCOME);
    await Promise.resolve();
    const held = runner.getState();
    expect(held.phase).toBe('committed');
    runner.run();
    expect(runner.getState().phase).toBe('running');
    runner.cancel();
    expect(runner.getState()).toBe(held);
  });

  it.each([['closed', null], ['moved', [5, 0, 0]]] as const)('does not put back a result whose layer was %s during the run', async (_what, after) => {
    let at: readonly [number, number, number] | null = [0, 0, 0];
    const runner = createObservatoryRunner({ ...deps, sceneOriginOf: () => at });
    runner.run();
    settle!(OUTCOME);
    await Promise.resolve();
    expect(runner.getState().phase).toBe('committed');
    runner.run();
    at = after;
    runner.releaseMoved();
    runner.cancel();
    expect(runner.getState()).toEqual({ phase: 'idle' });
  });

  it('does nothing when no run is in flight', () => {
    const runner = createObservatoryRunner(deps);
    const seen = vi.fn();
    runner.subscribe(seen);
    runner.cancel();
    expect(seen).not.toHaveBeenCalled();
    expect(cancelJob).not.toHaveBeenCalled();
  });
});
