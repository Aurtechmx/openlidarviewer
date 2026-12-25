/**
 * fieldSimulationPageSlices.test.ts: with no worker, a Flow Pulse or Terrain
 * Access job runs on the page in bounded slices. It hands the page back
 * between them, gives the same result as one uninterrupted run, and a cancel
 * or a newer job stops it at the next pause with the null a worker run gives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFieldSimulationRunner } from '../src/app/fieldSimulation/fieldSimulationWorkerClient';
import {
  flowPulseJobSteps, runFlowPulseJob, runTerrainAccessPreviewJob, runTerrainAccessRouteJob, terrainAccessPreviewJobSteps, terrainAccessRouteJobSteps,
  type FlowPulseJob, type TerrainAccessPreviewJob, type TerrainAccessRouteJob,
} from '../src/app/fieldSimulation/fieldSimulationJobs';
import { FLOW_PULSE_DEFAULTS } from '../src/simulation/flowPulse/flowPulseRunner';
import { TERRAIN_ACCESS_DEFAULTS } from '../src/simulation/terrainAccess/terrainAccessRunner';
import type { TerrainAccessProfile } from '../src/simulation/terrainAccess/terrainAccessTypes';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import { FLOW_PROJECTED_SCALE } from './helpers/flowFixtures';
import type { Steps } from '../src/simulation/simulationSteps';

// Above one slice (65536 cells), so every kernel pauses inside its own loop.
const COLS = 400;
const ROWS = 300;

/** Rolling terrain with seeded noise: depressions, flats and slopes on one grid. */
function terrain(): DtmGrid {
  const n = COLS * ROWS;
  const z = new Float32Array(n);
  let seed = 12345;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      z[r * COLS + c] = 100 + 4 * Math.sin(c / 17) * Math.cos(r / 23) + 0.01 * r + (seed / 2 ** 32) * 0.3;
    }
  }
  return {
    z, coverage: new Uint8Array(n).fill(2), confidence: new Float32Array(n).fill(100),
    counts: new Uint32Array(n).fill(3), interpDistanceCells: new Float32Array(n),
    cols: COLS, rows: ROWS, cellSizeM: 1, originH1: 0, originH2: 0, crs: null, verticalDatum: null,
    verticalUnitToMetres: 1, coverageMode: 'full', sourcePointCount: n, analyzedPointCount: n,
    meanConfidence: 1, warnings: [],
  } as DtmGrid;
}

// Sealed record digests of these jobs, run whole in one call before the kernels ran in slices.
const FLOW_RECORD_DIGEST = '0a04e71c4384a2baeb816c3a8bd618ede8c57ddeda6ba1d4efea0b3a43055b18';
const ROUTE_RECORD_DIGEST = 'fbf53021208f7ef1e12f9c491754d8f1fbba0b330d07c4dda048d6a22b4ab752';

const FACTS = { layerId: 'a', filename: 'site.laz', build: 'b', id: 'run-1', generatedAt: '2026-01-01T00:00:00.000Z' };
const flowJob = (): FlowPulseJob => ({
  kind: 'flow-pulse', dtm: terrain(), scale: FLOW_PROJECTED_SCALE, params: { ...FLOW_PULSE_DEFAULTS },
  identity: { ...FACTS, terrainCoreDigest: 'core' }, verticalUnitLabel: 'm', verticalToMetres: 1,
});
const PROFILE = {
  name: 'test', maxLongitudinalGrade: 0.5, maxCrossSlope: 0.5, maxStepHeight: 1, maxRuggedness: null,
  vehicleWidth: 0, vehicleLength: null, minimumTerrainConfidence: 0, unknownPolicy: 'block', obstacleHeightThreshold: null,
} as TerrainAccessProfile;
const accessBase = () => ({ dtm: terrain(), scale: FLOW_PROJECTED_SCALE, profile: PROFILE, params: { ...TERRAIN_ACCESS_DEFAULTS, dsm: null } });
const previewJob = (): TerrainAccessPreviewJob => ({ kind: 'terrain-access-preview', ...accessBase() });
const routeJob = (previewDigest: string | null): TerrainAccessRouteJob => ({
  kind: 'terrain-access-route', ...accessBase(), startIndex: 2 * COLS + 2, endIndex: (ROWS - 3) * COLS + COLS - 3,
  identity: FACTS, previewDigest,
});

/** A pause the test lets go of: it counts each pause and holds it until `release`. */
function heldPause() {
  const waiting: (() => void)[] = [];
  const gate = {
    count: 0,
    pause: (): Promise<void> => { gate.count++; return new Promise<void>((r) => { waiting.push(r); }); },
    release: (): void => { for (const r of waiting.splice(0)) r(); },
  };
  return gate;
}
/** A pause that lets go at once and counts. */
function countedPause() {
  const gate = { count: 0, pause: (): Promise<void> => { gate.count++; return Promise.resolve(); } };
  return gate;
}
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 0));
  expect(done()).toBe(true);
}

describe('a field simulation run on the page', () => {
  beforeEach(() => { vi.stubGlobal('Worker', undefined); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('pauses inside every stage, and two runs taken in turns give one uninterrupted run each', () => {
    const expected = runFlowPulseJob(flowJob());
    const a = flowPulseJobSteps(flowJob());
    const b = flowPulseJobSteps(flowJob());
    let pauses = 0;
    for (;;) {
      const x = a.next();
      const y = b.next();
      expect(x.done).toBe(y.done);
      if (x.done && y.done) {
        expect(x.value).toStrictEqual(expected);
        expect(y.value).toStrictEqual(expected);
        break;
      }
      pauses++;
    }
    // Conditioning, routing (twice), accumulation and the depression labels
    // each take two slices on this grid, and the record two pauses of its own.
    expect(pauses).toBeGreaterThanOrEqual(12);
    if (!expected.ok) throw new Error(expected.reason);
    expect(expected.summary.cellsRaised).toBeGreaterThan(0);
  });

  it('hands the page back between slices and answers the one-shot result', async () => {
    const gate = countedPause();
    const runner = createFieldSimulationRunner({ pageSliceMs: 0, pause: gate.pause });
    const flow = await runner.flowPulse(flowJob());
    expect(flow).toStrictEqual(runFlowPulseJob(flowJob()));
    expect(flow?.ok && flow.record.digest).toBe(FLOW_RECORD_DIGEST);
    const flowPauses = gate.count;
    expect(flowPauses).toBeGreaterThanOrEqual(12);

    const preview = await runner.terrainAccessPreview(previewJob());
    expect(preview).toStrictEqual(runTerrainAccessPreviewJob(previewJob()));
    if (!preview?.ok) throw new Error('no preview');
    const route = await runner.terrainAccessRoute(routeJob(preview.preparationDigest), preview);
    const once = runTerrainAccessRouteJob(routeJob(preview.preparationDigest), preview);
    expect(route).toStrictEqual(once);
    expect(route?.ok && route.record.digest).toBe(ROUTE_RECORD_DIGEST);
    if (!once.ok) throw new Error(once.reason);
    expect(once.explored).toBeGreaterThan(65536);
    expect(gate.count).toBeGreaterThan(flowPauses + 10);
  });

  it('a cancel during the run stops it at the pause and answers null, as a worker run does', async () => {
    const gate = heldPause();
    const runner = createFieldSimulationRunner({ pageSliceMs: 0, pause: gate.pause });
    const p = runner.flowPulse(flowJob());
    await until(() => gate.count === 1);
    expect(runner.cancel()).toBe(true);
    gate.release();
    expect(await p).toBeNull();
    // Nothing ran after the cancel, and the runner is free for the next job.
    expect(gate.count).toBe(1);
    expect(runner.cancel()).toBe(false);
    const again = runner.flowPulse(flowJob());
    await until(() => gate.count === 2);
    gate.release();
    await until(() => gate.count === 3);
    runner.dispose();
    gate.release();
    expect(await again).toBeNull();
    expect(gate.count).toBe(3);
  });

  it('a newer job replaces the run in flight; the newer one finishes whole', async () => {
    const gate = heldPause();
    const runner = createFieldSimulationRunner({ pageSliceMs: 0, pause: gate.pause });
    const first = runner.terrainAccessPreview(previewJob());
    await until(() => gate.count === 1);
    const second = runner.flowPulse(flowJob());
    expect(await first).toBeNull();
    const expected = runFlowPulseJob(flowJob());
    let answer: unknown;
    void second.then((v) => { answer = v; });
    await until(() => { gate.release(); return answer !== undefined; });
    expect(answer).toStrictEqual(expected);
  });

  it('a kernel failure on the page rejects with its message', async () => {
    const runner = createFieldSimulationRunner({ pageSliceMs: 0, pause: countedPause().pause });
    const job = { ...flowJob(), params: { ...FLOW_PULSE_DEFAULTS, fillEpsilon: -1 } };
    await expect(runner.flowPulse(job)).rejects.toThrow('epsilon must be');
  });
});

describe('the work of one step', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  /** The most values one step writes for a digest, and the most cosines it takes (one per cell normal). */
  function heaviest<R>(steps: Steps<R>): { readonly digested: number; readonly cosines: number; readonly value: R } {
    let digested = 0;
    let cosines = 0;
    const write = DataView.prototype.setFloat32;
    vi.spyOn(DataView.prototype, 'setFloat32').mockImplementation(function (this: DataView, at, value, little) { digested++; write.call(this, at, value, little); });
    const cos = Math.cos;
    vi.spyOn(Math, 'cos').mockImplementation((x) => { cosines++; return cos(x); });
    const most = { digested: 0, cosines: 0 };
    for (;;) {
      digested = 0;
      cosines = 0;
      const step = steps.next();
      most.digested = Math.max(most.digested, digested);
      most.cosines = Math.max(most.cosines, cosines);
      if (step.done) { vi.restoreAllMocks(); return { ...most, value: step.value }; }
    }
  }
  // One slice, and one more row where a slice is whole rows.
  const SLICE = 65536;

  it('digests no more than one slice of the terrain when a flow run is recorded', () => {
    const { digested, value } = heaviest(flowPulseJobSteps(flowJob()));
    expect(value.ok && value.record.digest).toBe(FLOW_RECORD_DIGEST);
    expect(digested).toBeGreaterThan(0);
    expect(digested).toBeLessThanOrEqual(SLICE);
  });

  it('digests and takes the ruggedness of no more than one slice in a preview and a route', () => {
    const preview = heaviest(terrainAccessPreviewJobSteps(previewJob()));
    expect(preview.cosines).toBeGreaterThan(0);
    expect(preview.cosines).toBeLessThanOrEqual(SLICE + COLS);
    expect(preview.digested).toBeLessThanOrEqual(SLICE);
    if (!preview.value.ok) throw new Error('no preview');
    const route = heaviest(terrainAccessRouteJobSteps(routeJob(preview.value.preparationDigest), preview.value));
    expect(route.value.ok && route.value.record.digest).toBe(ROUTE_RECORD_DIGEST);
    expect(route.digested).toBeLessThanOrEqual(SLICE);
  });

  it('digests nothing for a refused run', () => {
    const { digested, value } = heaviest(flowPulseJobSteps({ ...flowJob(), params: { ...FLOW_PULSE_DEFAULTS, maxCells: 10 } }));
    expect(value.ok).toBe(false);
    expect(digested).toBe(0);
  });
});
