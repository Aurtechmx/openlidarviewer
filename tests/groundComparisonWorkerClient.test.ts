import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareGroundInWorker, COMPARISON_TIMEOUT_MS } from '../src/app/groundComparisonWorkerClient';

class FakeWorker {
  static last: FakeWorker | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  constructor() { FakeWorker.last = this; }
  postMessage(): void {}
  terminate(): void { this.terminated = true; }
}
const request = () => ({ xyz: new Float32Array(3), publisherGround: new Uint8Array(1), lineLength: 1, cellSize: 1, horizontalUnitToMetres: 1, verticalUnitToMetres: 1 });

describe('compareGroundInWorker', () => {
  beforeEach(() => { vi.useFakeTimers(); FakeWorker.last = null; vi.stubGlobal('Worker', FakeWorker); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('answers with the traces and ends the worker', async () => {
    const p = compareGroundInWorker(request(), new AbortController().signal);
    FakeWorker.last!.onmessage!({ data: { ok: true, traces: 'T' } });
    expect(await p).toBe('T');
    expect(FakeWorker.last!.terminated).toBe(true);
  });

  it('a cancel terminates the worker', async () => {
    const stop = new AbortController();
    const p = compareGroundInWorker(request(), stop.signal);
    stop.abort();
    expect(await p).toBeNull();
    expect(FakeWorker.last!.terminated).toBe(true);
  });

  it('a failure, an error or no answer rejects and ends the worker', async () => {
    for (const end of [
      () => FakeWorker.last!.onmessage!({ data: { ok: false, error: 'x' } }),
      () => FakeWorker.last!.onerror!(),
      () => vi.advanceTimersByTime(COMPARISON_TIMEOUT_MS),
    ]) {
      const p = compareGroundInWorker(request(), new AbortController().signal);
      const settled = expect(p).rejects.toThrow();
      end();
      await settled;
      expect(FakeWorker.last!.terminated).toBe(true);
    }
  });

  it('does not run on the main thread without a worker', async () => {
    vi.stubGlobal('Worker', undefined);
    await expect(compareGroundInWorker(request(), new AbortController().signal)).rejects.toThrow('no background worker');
  });
});
