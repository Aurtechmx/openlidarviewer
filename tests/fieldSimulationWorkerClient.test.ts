/**
 * fieldSimulationWorkerClient.test.ts: one job at a time, a cancel or a newer
 * job ends the one in flight, a failure rejects, and with no worker the job
 * runs on the page with the same result.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFieldSimulationRunner, type FieldSimulationPhase } from '../src/app/fieldSimulation/fieldSimulationWorkerClient';
import {
  runFlowPulseJob, type FlowPulseJob,
} from '../src/app/fieldSimulation/fieldSimulationJobs';
import { FLOW_PULSE_DEFAULTS } from '../src/simulation/flowPulse/flowPulseRunner';
import { TERRAIN_ACCESS_DEFAULTS } from '../src/simulation/terrainAccess/terrainAccessRunner';
import type { TerrainAccessProfile } from '../src/simulation/terrainAccess/terrainAccessTypes';
import { FLOW_PROJECTED_SCALE, flowDtmOfCounted } from './helpers/flowFixtures';
import { FakeFieldWorker } from './helpers/fieldSimulationFakeWorker';

const FakeWorker = FakeFieldWorker;
const last = (): FakeFieldWorker => FakeFieldWorker.last();

const FACTS = { layerId: 'a', filename: 'site.laz', build: 'b', id: 'run-1', generatedAt: '2026-01-01T00:00:00.000Z' };
const dtm = () => flowDtmOfCounted([[5, 5, 3, 5, 5], [5, 4, 4, 4, 5], [5, 4, 0, 4, 5], [5, 4, 4, 4, 5], [5, 5, 5, 5, 5]]);
const flowJob = (): FlowPulseJob => ({
  kind: 'flow-pulse', dtm: dtm(), scale: FLOW_PROJECTED_SCALE, params: { ...FLOW_PULSE_DEFAULTS },
  identity: { ...FACTS, terrainCoreDigest: 'core' }, verticalUnitLabel: 'm', verticalToMetres: 1,
});
const PROFILE = {
  name: 'test', maxLongitudinalGrade: 10, maxCrossSlope: 10, maxStepHeight: 10, maxRuggedness: null,
  vehicleWidth: 0, vehicleLength: null, minimumTerrainConfidence: 0, unknownPolicy: 'block', obstacleHeightThreshold: null,
} as TerrainAccessProfile;

describe('the field simulation runner', () => {
  beforeEach(() => { FakeWorker.all = []; vi.stubGlobal('Worker', FakeWorker); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('answers with the kernel result and copies the surface, never gives it away', async () => {
    const runner = createFieldSimulationRunner();
    const job = flowJob();
    const phases: FieldSimulationPhase[] = [];
    const p = runner.flowPulse(job, (ph) => phases.push(ph));
    expect(last().posted[0].transfer).toBeUndefined();
    last().answer();
    expect(await p).toStrictEqual(runFlowPulseJob(flowJob()));
    expect(phases).toEqual(['sent', 'computing']);
    expect(job.dtm.z.byteLength).toBeGreaterThan(0);
    expect(last().terminated).toBe(false);
    runner.dispose();
    expect(last().terminated).toBe(true);
  });

  it('a cancel ends the worker and the job answers null', async () => {
    const runner = createFieldSimulationRunner();
    const p = runner.flowPulse(flowJob());
    expect(runner.cancel()).toBe(true);
    expect(await p).toBeNull();
    expect(last().terminated).toBe(true);
    expect(runner.cancel()).toBe(false);
  });

  it('a newer job replaces the one in flight on a fresh worker', async () => {
    const runner = createFieldSimulationRunner();
    const first = runner.flowPulse(flowJob());
    const firstWorker = last();
    const second = runner.flowPulse(flowJob());
    expect(await first).toBeNull();
    expect(firstWorker.terminated).toBe(true);
    expect(last()).not.toBe(firstWorker);
    last().answer();
    expect((await second)?.ok).toBe(true);
  });

  it('a late answer to a replaced job is ignored', async () => {
    const runner = createFieldSimulationRunner();
    const first = runner.flowPulse(flowJob());
    last().answer();
    await first;
    const w = last();
    const second = runner.flowPulse(flowJob());
    // The same worker: the stale id is dropped, the new one settles.
    w.onmessage!({ data: { jobId: 1, type: 'done', reply: { kind: 'flow-pulse', outcome: { ok: false, code: 'NO_DTM', reason: 'stale' } } } });
    w.answer();
    expect((await second)?.ok).toBe(true);
  });

  it('a kernel failure rejects with its message', async () => {
    const runner = createFieldSimulationRunner();
    const p = runner.flowPulse(flowJob());
    last().onmessage!({ data: { jobId: 1, type: 'failed', error: 'z does not match' } });
    await expect(p).rejects.toThrow('z does not match');
  });

  it('a worker that stops after it started rejects', async () => {
    const runner = createFieldSimulationRunner();
    const p = runner.flowPulse(flowJob());
    last().onmessage!({ data: { jobId: 1, type: 'started' } });
    last().onerror!();
    await expect(p).rejects.toThrow('stopped before it finished');
    expect(last().terminated).toBe(true);
  });

  it('a worker that never loads hands the job to the page, and so does every later job', async () => {
    const runner = createFieldSimulationRunner();
    const phases: FieldSimulationPhase[] = [];
    const p = runner.flowPulse(flowJob(), (ph) => phases.push(ph));
    last().onerror!();
    expect(await p).toStrictEqual(runFlowPulseJob(flowJob()));
    expect(phases).toEqual(['sent', 'on-page']);
    const made = FakeWorker.all.length;
    expect((await runner.flowPulse(flowJob()))?.ok).toBe(true);
    expect(FakeWorker.all.length).toBe(made);
  });

  it('with no Worker the job runs on the page; a cancel before it starts answers null', async () => {
    vi.stubGlobal('Worker', undefined);
    const runner = createFieldSimulationRunner();
    const phases: FieldSimulationPhase[] = [];
    expect(await runner.flowPulse(flowJob(), (ph) => phases.push(ph))).toStrictEqual(runFlowPulseJob(flowJob()));
    expect(phases).toEqual(['on-page']);
    const p = runner.flowPulse(flowJob());
    runner.cancel();
    expect(await p).toBeNull();
  });

  it('a route after a preview comes back whole, and again after a cancel restarted the worker', async () => {
    const runner = createFieldSimulationRunner();
    const base = { dtm: { ...dtm(), verticalUnitToMetres: 1, confidence: new Float32Array(25).fill(100) }, scale: FLOW_PROJECTED_SCALE, profile: PROFILE, params: { ...TERRAIN_ACCESS_DEFAULTS, dsm: null } };
    const previewing = runner.terrainAccessPreview({ kind: 'terrain-access-preview', ...base });
    last().answer();
    const preview = await previewing;
    if (!preview?.ok) throw new Error('no preview');
    const routeJob = { kind: 'terrain-access-route' as const, ...base, startIndex: 0, endIndex: 24, identity: FACTS, previewDigest: preview.preparationDigest };
    const routing = runner.terrainAccessRoute(routeJob, preview);
    last().answer();
    const route = await routing;
    if (!route?.ok) throw new Error('no route');
    expect(route.grid).toBe(preview.grid);
    expect(route.map).toBe(preview.map);

    const stopped = runner.terrainAccessRoute(routeJob, preview);
    runner.cancel();
    expect(await stopped).toBeNull();
    const again = runner.terrainAccessRoute(routeJob, preview);
    last().answer();
    expect(await again).toStrictEqual(route);
  });
});
