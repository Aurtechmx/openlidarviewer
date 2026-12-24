/** The line-of-sight worker and its client: one job per worker, cancel, failure and no fallback. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIGHTLINE_TIMEOUT_MS, traceVisibilityInWorker } from '../src/app/profileSightlineWorkerClient';
import { SUPPORT_MEASURED, traceVisibility, type VisibilityRequest } from '../src/terrain/profileVisibility';

class FakeWorker {
  static made: FakeWorker[] = [];
  static get last(): FakeWorker { return FakeWorker.made.at(-1)!; }
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  sent: unknown[] = [];
  constructor() { FakeWorker.made.push(this); }
  postMessage(...args: unknown[]): void { this.sent = args; }
  terminate(): void { this.terminated = true; }
}

const request = (): VisibilityRequest => ({
  surface: {
    cols: 4, rows: 1, cellSize: 1, originX: 0, originY: 0, horizontalToMetres: 1, verticalToMetres: 1,
    heights: new Float32Array(4).fill(100), support: new Uint8Array(4).fill(SUPPORT_MEASURED),
  },
  start: { x: 0.5, y: 0.5, baseM: 100, offsetM: 2 },
  end: { x: 3.5, y: 0.5, baseM: 100, offsetM: 2 },
});

describe('traceVisibilityInWorker', () => {
  beforeEach(() => { vi.useFakeTimers(); FakeWorker.made = []; vi.stubGlobal('Worker', FakeWorker); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('hands over the grid, answers with the trace and ends the worker', async () => {
    const r = request();
    const p = traceVisibilityInWorker(r, new AbortController().signal);
    expect(FakeWorker.last.sent).toEqual([r, [r.surface.heights.buffer, r.surface.support.buffer]]);
    FakeWorker.last.onmessage!({ data: { ok: true, trace: 'T' } });
    expect(await p).toBe('T');
    expect(FakeWorker.last.terminated).toBe(true);
  });

  it('a cancel terminates the worker and gives no result', async () => {
    const stop = new AbortController();
    const p = traceVisibilityInWorker(request(), stop.signal);
    stop.abort();
    expect(await p).toBeNull();
    expect(FakeWorker.last.terminated).toBe(true);
  });

  it('a cancelled job starts no worker', async () => {
    const stop = new AbortController();
    stop.abort();
    expect(await traceVisibilityInWorker(request(), stop.signal)).toBeNull();
    expect(FakeWorker.made).toHaveLength(0);
  });

  it('a failure, an error, an unreadable answer or no answer rejects and ends the worker', async () => {
    const ends: [() => void, string][] = [
      [() => FakeWorker.last.onmessage!({ data: { ok: false, error: 'x' } }), 'x'],
      [() => FakeWorker.last.onerror!(), 'failed'],
      [() => FakeWorker.last.onmessageerror!(), 'unreadable'],
      [() => vi.advanceTimersByTime(SIGHTLINE_TIMEOUT_MS), 'did not finish'],
    ];
    for (const [end, text] of ends) {
      const settled = expect(traceVisibilityInWorker(request(), new AbortController().signal)).rejects.toThrow(text);
      end();
      await settled;
      expect(FakeWorker.last.terminated).toBe(true);
    }
  });

  it('does not run on the main thread without a worker', async () => {
    vi.stubGlobal('Worker', undefined);
    await expect(traceVisibilityInWorker(request(), new AbortController().signal)).rejects.toThrow('no background worker');
  });
});

describe('the worker', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  async function start(): Promise<{ post: ReturnType<typeof vi.fn>; send: (data: unknown, origin?: string) => void }> {
    const post = vi.fn();
    const scope = { postMessage: post, location: { origin: 'https://here' }, onmessage: null as ((e: unknown) => void) | null };
    vi.stubGlobal('self', scope);
    await import('../src/app/profileSightlineWorker');
    return { post, send: (data, origin = '') => scope.onmessage!({ data, origin }) };
  }

  it('answers with the same trace the module gives, buffers handed over', async () => {
    const { post, send } = await start();
    send(request());
    const [reply, transfer] = post.mock.calls[0]! as [{ ok: boolean; trace: unknown }, ArrayBuffer[]];
    expect(reply).toEqual({ ok: true, trace: traceVisibility(request()) });
    expect(transfer).toHaveLength(7);
  });

  it('answers a refused request with its reason, and another origin not at all', async () => {
    const { post, send } = await start();
    send(request(), 'https://elsewhere');
    expect(post).not.toHaveBeenCalled();
    send({ ...request(), end: request().start });
    expect(post).toHaveBeenCalledWith({ ok: false, error: 'The two ends must be different points.' });
  });
});
