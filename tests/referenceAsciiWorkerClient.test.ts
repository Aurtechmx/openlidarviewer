/** An ASCII grid read through its worker client: the answer, a refusal, a failure and an abort each end the worker. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { importReferenceGrid, probeReferenceGrid } from '../src/io/referenceGrid';
import { readAsciiGrid, type AsciiGridRequest } from '../src/io/asciiGridRead';
import { asciiGrid, fileOf } from './helpers/elevationTiff';

const made: FakeWorker[] = [];
let behave: (w: FakeWorker, m: AsciiGridRequest) => void;
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  constructor() { made.push(this); }
  postMessage(m: AsciiGridRequest): void { queueMicrotask(() => { if (!this.terminated) behave(this, m); }); }
  terminate(): void { this.terminated = true; }
}
vi.stubGlobal('Worker', FakeWorker);

const real = (w: FakeWorker, m: AsciiGridRequest): void => {
  void readAsciiGrid(m).then((grid) => w.onmessage?.({ data: { ok: true, grid } }), (e: Error) => w.onmessage?.({ data: { ok: false, error: e.message } }));
};
const probe = (text: string) => probeReferenceGrid([fileOf('dem.asc', text)]);
const ended = (): boolean[] => made.map((w) => w.terminated);

beforeEach(() => { made.length = 0; behave = real; });

describe('reading an ASCII grid in a worker', () => {
  it('gives the heights and ends the worker', async () => {
    const g = await importReferenceGrid(await probe(asciiGrid([[3, 4], [1, -9999]])));
    expect([[...g.heights], [...g.valid], ended()]).toEqual([[1, NaN, 3, 4], [1, 0, 1, 1], [true]]);
  });
  it('gives the reason of a refused file', async () => {
    await expect(importReferenceGrid(await probe(asciiGrid([[3, 4], [1, 'x']])))).rejects.toMatchObject({ code: 'schema.unsupported', message: expect.stringContaining('Line 8: value 2 is "x"') });
    expect(ended()).toEqual([true]);
  });
  it('fails when the worker fails', async () => {
    behave = (w) => w.onerror?.();
    await expect(importReferenceGrid(await probe(asciiGrid([[3]])))).rejects.toThrow('The background worker failed.');
    expect(ended()).toEqual([true]);
  });
  it('an abort ends the worker at once', async () => {
    behave = () => {};
    const stop = new AbortController();
    const read = importReferenceGrid(await probe(asciiGrid([[3]])), { signal: stop.signal });
    await vi.waitFor(() => expect(made).toHaveLength(1));
    stop.abort();
    await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    expect(ended()).toEqual([true]);
  });
});
