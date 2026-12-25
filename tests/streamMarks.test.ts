/**
 * streamMarks.test.ts
 *
 * The marks of a streamed tile's stages: off by default with nothing recorded,
 * numbered jobs with no name or address in them, one end per job, and a bounded
 * buffer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_STREAM_MARKS, StreamMarks, installStreamMarks } from '../src/perf/streamMarks';
import { STREAM_MARKS_SLOT, streamMarks } from '../src/perf/streamMarksHook';
import { StreamingRenderer } from '../src/render/streaming/StreamingRenderer';
import { EPT_BINARY_DISPATCH } from '../src/io/ept/eptBinaryDispatch';
import { EptBinaryRoute, EptBinaryWorkerHolder } from '../src/io/ept/eptBinaryRoute';
import { EptBinaryWorkerClient } from '../src/io/ept/worker/eptBinaryWorkerClient';
import { EptChunkDecoder } from '../src/io/ept/EptChunkDecoder';
import type { StreamingSource } from '../src/render/streaming/StreamingSource';
import { buildSchedulerCallbacks } from '../src/render/streaming/streamingAttach';
import { GpuUploadQueue } from '../src/render/gpuUploadQueue';
import { AWAY, TILE, drive, openMany, openTile, settle } from './helpers/eptDrive';
import { eptBinaryFakeWorker } from './helpers/eptBinaryFakeWorker';

afterEach(() => {
  delete (globalThis as Record<string, unknown>)[STREAM_MARKS_SLOT];
  vi.unstubAllGlobals();
});

/** A renderer over a host with no graphics. `draw` renders every mesh once; `clock` drives its fades. */
function rendererFor(cloud: StreamingSource, fadeIn = false) {
  const clock = { ms: 0 };
  const scene = new Set<{ onBeforeRender: () => void }>();
  const host = {
    buildPointMesh: () => ({
      mesh: { material: {}, visible: true, onBeforeRender: () => {} }, material: {},
      colorAttr: { array: new Float32Array(3 * TILE.points) }, classAttr: null,
    }),
    addStreamingMesh: (mesh: never) => { scene.add(mesh); },
    removeStreamingMesh: (mesh: never) => { scene.delete(mesh); },
    beginNodeDissolve: () => 1, endNodeDissolve: () => {}, setNodeDissolveProgress: () => {}, requestFrame: () => {},
  };
  const renderer = new StreamingRenderer(host as never, cloud, 'rgb', { fadeIn, now: () => clock.ms });
  return { renderer, scene, clock, draw: () => { for (const mesh of scene) mesh.onBeforeRender(); } };
}

const stages = (marks: StreamMarks, job?: number): string[] =>
  marks.marks().filter((m) => job === undefined || m.job === job).map((m) => m.stage);

/** Every job's stages, in the order the jobs were opened. */
const byJob = (marks: StreamMarks): string[][] => {
  const jobs: string[][] = [];
  for (const m of marks.marks()) (jobs[m.job - 1] ??= []).push(m.stage);
  return jobs;
};
/** One decode slot, so the other tiles wait in the queue. */
const ONE_AT_A_TIME = { maxConcurrentDecodes: 1 } as const;
const LOADED = ['demand', 'queue', 'read', 'decode', 'decode-request'];

describe('with no recorder installed', () => {
  it('a tile streams, draws and leaves with nothing recorded', async () => {
    const measure = vi.spyOn(performance, 'measure');
    const mark = vi.spyOn(performance, 'mark');
    const t = await openTile();
    const r = rendererFor(t.cloud as StreamingSource);
    await drive(t.cloud, t.decoder, { onNodeReady: (n, c) => r.renderer.onNodeReady(n, c) }).run(500);
    r.draw();
    r.renderer.dispose();
    expect(streamMarks()).toBeUndefined();
    expect(STREAM_MARKS_SLOT in globalThis).toBe(false);
    expect(measure).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
  });
});

describe('with a recorder installed', () => {
  it('marks each stage of a tile once, in order, under one number', async () => {
    const marks = installStreamMarks();
    expect(installStreamMarks()).toBe(marks);
    const t = await openTile();
    const r = rendererFor(t.cloud as StreamingSource);
    const d = drive(t.cloud, t.decoder, { onNodeReady: (n, c) => r.renderer.onNodeReady(n, c) });
    await d.run(500);
    expect(stages(marks)).toEqual(LOADED);
    r.draw();
    r.draw();
    r.renderer.dispose();
    r.renderer.dispose();
    expect(stages(marks)).toEqual([...LOADED, 'first-draw', 'disposal']);
    expect(new Set(marks.marks().map((m) => m.job))).toEqual(new Set([1]));
    for (const m of marks.marks()) {
      expect(m.durationMs).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(m.startMs)).toBe(true);
    }
  });

  it('holds no address, file name or node id', async () => {
    const marks = installStreamMarks();
    const t = await openTile();
    await drive(t.cloud, t.decoder).run(500);
    for (const m of marks.marks()) expect(Object.keys(m).sort()).toEqual(['durationMs', 'job', 'stage', 'startMs']);
    const text = JSON.stringify(marks.marks());
    for (const secret of ['h.example', 'https', TILE.id, 'ept']) expect(text).not.toContain(secret);
  });

  it('sends nothing and stores nothing outside the page', async () => {
    const fetchSpy = vi.fn();
    const beacon = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('navigator', { sendBeacon: beacon });
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { setItem, getItem: () => null });
    installStreamMarks();
    const t = await openTile();
    await drive(t.cloud, t.decoder).run(500);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  it('marks the transfer back from the decode worker', async () => {
    const marks = installStreamMarks();
    const t = await openTile();
    // Loaded first: its import can outlast the driver's ticks on a busy machine.
    const worker = await eptBinaryFakeWorker();
    const holder = new EptBinaryWorkerHolder(3, async () => new EptBinaryWorkerClient(() => worker));
    const route = new EptBinaryRoute(t.cloud, { ...EPT_BINARY_DISPATCH, worker: true, pageMaxPoints: 1 }, holder);
    await drive(t.cloud, new EptChunkDecoder(t.cloud, null, route)).run(500);
    expect(stages(marks)).toEqual(['demand', 'queue', 'read', 'decode', 'transfer', 'decode-request']);
  });

  it('marks a cancelled request once, and gives the next one a new number', async () => {
    const marks = installStreamMarks();
    const t = await openTile();
    let calls = 0;
    const d = drive(t.cloud, {
      decode: (c: ArrayBuffer, m: never, s: AbortSignal) => (++calls === 1
        ? new Promise((_r, reject) => s.addEventListener('abort', () => reject(new Error('cancelled'))))
        : t.decoder.decode(c, m, s)),
    });
    await d.run(250);
    await d.run(5_000, AWAY);
    expect(stages(marks)).toEqual(['demand', 'queue', 'read', 'cancellation']);
    await d.run(500);
    expect(stages(marks, 2)).toEqual(LOADED);
  });

  it('marks requests a stop cancelled', async () => {
    const marks = installStreamMarks();
    const t = await openTile((_n, body) => new Promise<Uint8Array>((r) => setTimeout(() => r(body), 60)));
    const d = drive(t.cloud, t.decoder);
    d.scheduler.update({ viewProjection: [1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1], cameraPosition: [0, 0, 0] });
    d.scheduler.stop();
    expect(stages(marks)).toEqual(['demand', 'queue', 'cancellation']);
  });

  it('marks a tile that could not be drawn as a failure, with a new number per try', async () => {
    const marks = installStreamMarks();
    const t = await openTile();
    let calls = 0;
    await drive(t.cloud, t.decoder, { onNodeReady: () => { if (++calls === 1) throw new Error('x'); } }).run(1_500);
    expect(stages(marks, 1)).toEqual([...LOADED, 'failure']);
    expect(stages(marks, 2)).toEqual(LOADED);
  });
});

describe('a tile that stops being wanted while it waits', () => {
  /** Five tiles whose reads hang, so one waits in a decode slot and four in the queue. */
  async function waiting() {
    const clock = { ms: 0 };
    const marks = new StreamMarks(() => clock.ms);
    (globalThis as Record<string, unknown>)[STREAM_MARKS_SLOT] = marks;
    const held: (() => void)[] = [];
    const t = await openMany(1, 200, (_name, body) => new Promise((resolve) => held.push(() => resolve(body))));
    const d = drive(t.cloud, new EptChunkDecoder(t.cloud), {}, { ...ONE_AT_A_TIME });
    await d.run(250);
    expect(byJob(marks)).toEqual([['demand', 'queue'], ['demand'], ['demand'], ['demand'], ['demand']]);
    return { ...t, d, marks, clock, release: () => { for (const go of held.splice(0)) go(); } };
  }

  it('ends as cancelled, and the time it was not wanted is in no queue mark', async () => {
    const w = await waiting();
    await w.d.run(250, AWAY);
    expect(byJob(w.marks).slice(1)).toEqual(Array.from({ length: 4 }, () => ['demand', 'cancellation']));
    w.clock.ms = 600_000;
    for (let i = 0; i < 8; i++) { w.release(); await settle(); await w.d.run(250); }
    expect(w.cloud.counts().resident).toBe(5);
    const queued = w.marks.marks().filter((m) => m.stage === 'queue');
    expect(queued).toHaveLength(5);
    for (const m of queued) expect(m.durationMs).toBe(0);
    expect(byJob(w.marks).slice(5)).toEqual(Array.from({ length: 4 }, () => LOADED));
  });

  it('keeps its number and its first demand while it stays wanted', async () => {
    const w = await waiting();
    w.clock.ms = 40;
    await w.d.run(500);
    w.release();
    await settle();
    expect(w.marks.marks().filter((m) => m.stage === 'demand')).toHaveLength(5);
    expect(w.marks.marks().filter((m) => m.stage === 'queue').map((m) => m.durationMs)).toEqual([0, 40]);
  });

  it('ends as cancelled when the scheduler stops', async () => {
    const w = await waiting();
    w.d.scheduler.stop();
    expect(byJob(w.marks)).toEqual([['demand', 'queue', 'cancellation'], ...Array.from({ length: 4 }, () => ['demand', 'cancellation'])]);
  });
});

it('ends a tile refused for its size as a failure', async () => {
  const marks = installStreamMarks();
  const t = await openTile();
  await drive(t.cloud, t.decoder, {}, { firstAdmissionMaxPoints: 10 }).run(500);
  expect(byJob(marks)).toEqual([['demand', 'failure']]);
});

it('ends a decoded tile dropped from the upload queue for its colour depth', async () => {
  const marks = installStreamMarks();
  const t = await openMany(1, 200);
  const uploadQueue = new GpuUploadQueue();
  let n = 0;
  const decoder = { decode: async (...args: Parameters<EptChunkDecoder['decode']>) => {
    const chunk = await new EptChunkDecoder(t.cloud).decode(...args);
    return Object.assign(chunk, { rgbEightBit: ++n === 1 });
  } };
  const d = drive(t.cloud, decoder, {}, { ...ONE_AT_A_TIME, uploadQueue, datasetId: 'd' });
  await d.run(250);
  expect(byJob(marks)[0]).toEqual(LOADED);
  // The 8-bit tile is withdrawn by the tick after the one that showed the file is 16-bit.
  await d.run(250);
  expect(byJob(marks)[0]).toEqual([...LOADED, 'cancellation']);
});

describe('with fades on, through the attach wiring', () => {
  function attached(cloud: StreamingSource, geometryChanged = (): void => {}) {
    const r = rendererFor(cloud, true);
    const callbacks = buildSchedulerCallbacks({
      renderer: r.renderer, benchmark: null, nodeClassesHook: () => undefined, nodeReadyHook: () => undefined, geometryChanged,
    });
    return { ...r, callbacks };
  }

  it('a tile wanted again during its fade-out is a new job, and each mesh ends its own', async () => {
    const marks = installStreamMarks();
    const t = await openTile();
    const r = attached(t.cloud as StreamingSource);
    const d = drive(t.cloud, t.decoder, r.callbacks);
    await d.run(500);
    r.draw();
    d.scheduler.setBudgets({ pointBudget: 10, maxConcurrentDecodes: 2 });
    await d.run(6_000, AWAY);
    expect(t.cloud.counts().resident).toBe(0);
    expect(r.scene.size).toBe(1);
    expect(byJob(marks)).toEqual([[...LOADED, 'first-draw']]);
    d.scheduler.setBudgets({ pointBudget: 1e7, maxConcurrentDecodes: 2 });
    await d.run(500);
    r.draw();
    expect(byJob(marks)).toEqual([[...LOADED, 'first-draw', 'disposal'], [...LOADED, 'first-draw']]);
    r.renderer.dispose();
    expect(byJob(marks)[1]).toEqual([...LOADED, 'first-draw', 'disposal']);
  });

  it('a tile that fades out completely is disposed once', async () => {
    const marks = installStreamMarks();
    const t = await openTile();
    const r = attached(t.cloud as StreamingSource);
    const d = drive(t.cloud, t.decoder, r.callbacks);
    await d.run(500);
    r.draw();
    d.scheduler.setBudgets({ pointBudget: 10, maxConcurrentDecodes: 2 });
    await d.run(6_000, AWAY);
    r.clock.ms = 10_000;
    r.renderer.stepFades();
    r.renderer.dispose();
    expect(byJob(marks)).toEqual([[...LOADED, 'first-draw', 'disposal']]);
  });

  it('a handoff that fails after the mesh is mounted is a failure, not a disposal', async () => {
    const marks = installStreamMarks();
    const t = await openTile();
    let calls = 0;
    const r = attached(t.cloud as StreamingSource, () => { if (++calls <= 2) throw new Error('frame'); });
    await drive(t.cloud, t.decoder, r.callbacks).run(10_000);
    r.draw();
    expect(byJob(marks)).toEqual([[...LOADED, 'failure'], [...LOADED, 'failure'], [...LOADED, 'first-draw']]);
    expect(t.reads()).toBe(1);
    expect(r.scene.size).toBe(1);
  });
});

it('times the decode alone on both paths, apart from the wait for the worker', async () => {
  const spans = async (viaWorker: boolean) => {
    delete (globalThis as Record<string, unknown>)[STREAM_MARKS_SLOT];
    const marks = installStreamMarks();
    const t = await openMany(1, 200);
    const holder = new EptBinaryWorkerHolder(3, async () => {
      const worker = await eptBinaryFakeWorker();
      // Forty ms on the way to the worker, one tile at a time.
      const post = worker.postMessage.bind(worker);
      worker.postMessage = (message, transfer) => {
        const copy = structuredClone(message, { transfer: transfer ?? [] });
        setTimeout(() => post(copy, []), 40);
      };
      return new EptBinaryWorkerClient(() => worker);
    });
    const route = new EptBinaryRoute(t.cloud, { ...EPT_BINARY_DISPATCH, worker: true, pageMaxPoints: 1 }, holder);
    const d = drive(t.cloud, new EptChunkDecoder(t.cloud, null, viaWorker ? route : null));
    await d.run(250);
    await vi.waitFor(async () => { await d.run(250); expect(t.cloud.counts().resident).toBe(5); }, { timeout: 5_000, interval: 20 });
    const of = (stage: string) => new Map(marks.marks().filter((m) => m.stage === stage).map((m) => [m.job, m]));
    return { decode: of('decode'), transfer: of('transfer'), request: of('decode-request') };
  };
  const inside = (inner: { startMs: number; durationMs: number }, outer: { startMs: number; durationMs: number }): void => {
    // Page and worker clocks are joined through two time origins, so allow a ms.
    expect(inner.startMs).toBeGreaterThanOrEqual(outer.startMs - 1);
    expect(inner.startMs + inner.durationMs).toBeLessThanOrEqual(outer.startMs + outer.durationMs + 1);
  };
  const worker = await spans(true);
  expect([worker.decode.size, worker.transfer.size, worker.request.size]).toEqual([5, 5, 5]);
  const decodes = [...worker.decode.values()].sort((a, b) => a.startMs - b.startMs);
  for (const [i, m] of decodes.entries()) {
    const request = worker.request.get(m.job)!;
    const transfer = worker.transfer.get(m.job)!;
    inside(m, request);
    inside(transfer, request);
    expect(transfer.startMs).toBeGreaterThanOrEqual(m.startMs + m.durationMs - 1e-3);
    // The way to the worker is in the request and not in the decode.
    expect(m.startMs - request.startMs).toBeGreaterThan(30);
    if (i > 0) expect(m.startMs).toBeGreaterThanOrEqual(decodes[i - 1].startMs + decodes[i - 1].durationMs - 1e-3);
  }
  const page = await spans(false);
  expect([page.decode.size, page.transfer.size, page.request.size]).toEqual([5, 0, 5]);
  for (const m of page.decode.values()) inside(m, page.request.get(m.job)!);
});

it('keeps a bounded number of marks and counts the rest', () => {
  let clock = 0;
  const marks = new StreamMarks(() => clock++);
  for (let i = 0; i < MAX_STREAM_MARKS + 5; i++) marks.demand({});
  expect(marks.marks()).toHaveLength(MAX_STREAM_MARKS);
  expect(marks.dropped).toBe(5);
  marks.clear();
  expect(marks.marks()).toEqual([]);
  expect(marks.dropped).toBe(0);
});

it('runs a mesh’s own draw hook, and marks no draw after the end', () => {
  const marks = new StreamMarks(() => 0);
  const node = {};
  const own = vi.fn();
  const mesh = { onBeforeRender: own as () => void };
  marks.demand(node);
  marks.drawable(node, mesh);
  marks.end(mesh, 'disposal');
  marks.end(node, 'failure');
  mesh.onBeforeRender();
  mesh.onBeforeRender();
  expect(own).toHaveBeenCalledTimes(2);
  expect(stages(marks)).toEqual(['demand', 'disposal']);
});
