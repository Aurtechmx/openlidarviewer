/** The client side of the terrain inspection worker: one job, one worker, copies only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { heldSensitivityRange, runDemSensitivity, terrainSensitivityBands } from '../src/terrain/export/demSensitivity';
import { recordDtmRebuild } from '../src/terrain/ground/cellConfidence';
import { INSPECTION_BYTES_PER_CELL, inspectionBudgetProblem, runInspectionJob, type InspectionRequest } from '../src/terrain/inspection/inspectTerrain';
import { findStepsInWorker, INSPECTION_TIMEOUT_MS, inspectInWorker, InspectionTooLargeError } from '../src/terrain/inspection/terrainInspectionWorkerClient';
import { flaggedTerrain } from './helpers/inspectedTerrain';
import { sourceOf } from './helpers/terrainInspection';

class FakeWorker {
  static all: FakeWorker[] = [];
  static get last(): FakeWorker { return FakeWorker.all.at(-1)!; }
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = 0;
  posted: { message: InspectionRequest; moved: ArrayBuffer[] } | null = null;
  constructor() { FakeWorker.all.push(this); }
  postMessage(message: InspectionRequest, moved: ArrayBuffer[]): void {
    // As a real worker: the moved buffers leave this thread.
    this.posted = { message: structuredClone(message, { transfer: moved }), moved };
  }
  terminate(): void { this.terminated++; }
}

const job = (jobId = 'a', signal = new AbortController().signal) => ({ jobId, signal });
const source = () => sourceOf(flaggedTerrain(), { worldOrigin: { x: 500_000, y: 4_000_000 }, linearUnit: 'metre' });

beforeEach(() => { vi.useFakeTimers(); FakeWorker.all = []; vi.stubGlobal('Worker', FakeWorker); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('inspectInWorker', () => {
  it('moves copies, leaves the terrain as it was, and answers with the job’s value', async () => {
    const s = source();
    const before = structuredClone(s.dtm);
    const p = inspectInWorker(s, job());
    const { message, moved } = FakeWorker.last.posted!;
    expect(moved.length).toBeGreaterThanOrEqual(5);
    expect(moved.every((b) => b.byteLength === 0)).toBe(true);
    expect(s.dtm).toEqual(before);
    const reply = runInspectionJob(message);
    FakeWorker.last.onmessage!({ data: reply });
    expect(await p).toBe((reply as { value: unknown }).value);
    expect(FakeWorker.last.terminated).toBe(1);
  });

  it('a cancel ends the worker, and an answer after it changes nothing', async () => {
    const stop = new AbortController();
    const p = inspectInWorker(source(), job('a', stop.signal));
    stop.abort();
    expect(await p).toBeNull();
    FakeWorker.last.onmessage!({ data: { jobId: 'a', ok: false, error: 'late' } });
    expect(FakeWorker.last.terminated).toBe(1);
  });

  it('starts no worker for a job cancelled before it began', async () => {
    const stop = new AbortController();
    stop.abort();
    expect(await inspectInWorker(source(), job('a', stop.signal))).toBeNull();
    expect(FakeWorker.all).toHaveLength(0);
  });

  it('ignores an answer that names another job', async () => {
    const p = inspectInWorker(source(), job('b'));
    const reply = runInspectionJob(FakeWorker.last.posted!.message);
    FakeWorker.last.onmessage!({ data: { ...reply, jobId: 'a' } });
    expect(FakeWorker.last.terminated).toBe(0);
    FakeWorker.last.onmessage!({ data: reply });
    expect(await p).not.toBeNull();
  });

  it('a failure, an error, an unreadable answer or no answer rejects and ends the worker', async () => {
    for (const end of [
      () => FakeWorker.last.onmessage!({ data: { jobId: 'a', ok: false, error: 'x' } }),
      () => FakeWorker.last.onerror!(),
      () => FakeWorker.last.onmessageerror!(),
      () => vi.advanceTimersByTime(INSPECTION_TIMEOUT_MS),
    ]) {
      const settled = expect(inspectInWorker(source(), job())).rejects.toThrow();
      end();
      await settled;
      expect(FakeWorker.last.terminated).toBe(1);
    }
  });

  it('refuses a grid over the memory budget before a copy or a worker is made', async () => {
    const s = source();
    const side = 6000;
    expect(side * side * INSPECTION_BYTES_PER_CELL).toBeGreaterThan(2 ** 30);
    const slice = vi.spyOn(s.dtm.z, 'slice');
    const big = { ...s, dtm: { ...s.dtm, cols: side, rows: side } };
    const problem = inspectionBudgetProblem(big.dtm);
    // Needed and allowed memory, and a cell width that fits.
    const [, needed, limit, most, wider] = /needs up to ([\d,]+) MB of memory\. The limit is ([\d,]+) MB, or ([\d,]+) cells\..*at least ([\d.]+) times as wide\.$/.exec(problem!)!;
    const num = (s: string): number => Number(s.replace(/,/g, ''));
    expect([num(needed!), num(limit!)]).toEqual([Math.round((big.dtm.cols * big.dtm.rows * INSPECTION_BYTES_PER_CELL) / 1024 ** 2), 512]);
    expect(inspectionBudgetProblem({ cols: num(most!), rows: 1 })).toBeNull();
    expect(inspectionBudgetProblem({ cols: num(most!) + 1, rows: 1 })).not.toBeNull();
    const at = (k: number) => ({ cols: Math.ceil(big.dtm.cols / k), rows: Math.ceil(big.dtm.rows / k) });
    expect(inspectionBudgetProblem(at(Number(wider)))).toBeNull();
    expect(inspectionBudgetProblem(at(Number(wider) - 0.2))).not.toBeNull();
    expect(problem).toMatch(/^This grid has 36,000,000 cells, .* Analyse a smaller area/);
    const refused = await inspectInWorker(big, job()).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(InspectionTooLargeError);
    expect(refused).toMatchObject({ code: 'budget.exceeded', message: problem });
    await expect(findStepsInWorker(big.dtm, 1, { floorM: 1, ratio: 3 }, job())).rejects.toBeInstanceOf(InspectionTooLargeError);
    expect(slice).not.toHaveBeenCalled();
    expect(FakeWorker.all).toHaveLength(0);
  });

  it('does not run on the page without a worker', async () => {
    vi.stubGlobal('Worker', undefined);
    await expect(inspectInWorker(source(), job())).rejects.toThrow('no background worker');
  });
});

describe('the sensitivity range kept for a grid', () => {
  it('is the exported range of that grid object, and nothing for another grid or a cancelled run', async () => {
    vi.useRealTimers();
    const { dtm } = flaggedTerrain();
    recordDtmRebuild(dtm, { params: { cellSizeM: 2 }, run: async () => ({ ...dtm, z: dtm.z.map((v, i) => (i === 7 ? v + 0.5 : v)) }) });
    const stop = new AbortController();
    stop.abort();
    await expect(runDemSensitivity(dtm, () => {}, stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(heldSensitivityRange(dtm)).toBeNull();
    const grids = await runDemSensitivity(dtm, () => {});
    expect(heldSensitivityRange(dtm)).toEqual(terrainSensitivityBands(grids).range);
    expect(heldSensitivityRange(dtm)![7]).toBeCloseTo(0.5, 5);
    expect(heldSensitivityRange({ ...dtm })).toBeNull();
  });
});
