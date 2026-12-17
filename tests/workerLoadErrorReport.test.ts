/**
 * workerLoadErrorReport.test.ts
 *
 * A LoadError that carries a report wrote its message for the user (a glTF that
 * requires meshopt compression says the viewer does not decode it). The parse
 * worker sends the report with the category across the thread boundary, in
 * both directions, so the page shows the reason, not the category's generic
 * line, "This file type isn't supported yet."
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { loadFile, decodeFullViaWorker, __setParseWorkerFactoryForTests } from '../src/io/loadFile';
import { LoadError, describeLoadError } from '../src/io/loadErrors';

const REASON = 'This glTF requires meshopt compression, which this viewer does not decode, so its points cannot be read.';

class FakeParseWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly posted: unknown[] = [];
  postMessage(message: unknown): void { this.posted.push(message); }
  terminate(): void { /* no-op */ }
  deliver(reply: unknown): void { this.onmessage?.({ data: reply } as MessageEvent); }
}

const bytes = new TextEncoder().encode('0 0 0\n1 1 1\n');
const file = {
  name: 'scan.xyz', size: bytes.byteLength,
  slice: () => ({ arrayBuffer: async () => bytes.buffer.slice(0) }),
  arrayBuffer: async () => bytes.buffer.slice(0),
} as unknown as File;

async function waitForPost(worker: FakeParseWorker): Promise<void> {
  for (let i = 0; i < 200 && worker.posted.length < 1; i++) await new Promise((r) => setTimeout(r, 1));
  expect(worker.posted).toHaveLength(1);
}

afterEach(() => __setParseWorkerFactoryForTests(undefined));

describe('the page rebuilds a worker LoadError with its report', () => {
  const reply = { type: 'error', error: REASON, category: 'unsupported-format', report: REASON };

  it('loadFile: the user-facing message is the reason, not the category line', async () => {
    const worker = new FakeParseWorker();
    __setParseWorkerFactoryForTests(() => worker as unknown as Worker);
    const settled = loadFile(file).catch((e: unknown) => e);
    await waitForPost(worker);
    worker.deliver(reply);
    const err = await settled;
    expect(err).toBeInstanceOf(LoadError);
    expect((err as LoadError).report).toBe(REASON);
    expect(describeLoadError(err)).toBe(REASON);
  });

  it('decodeFullViaWorker: the same', async () => {
    const worker = new FakeParseWorker();
    __setParseWorkerFactoryForTests(() => worker as unknown as Worker);
    const settled = decodeFullViaWorker(bytes.buffer.slice(0) as ArrayBuffer, 'scan.xyz').catch((e: unknown) => e);
    await waitForPost(worker);
    worker.deliver(reply);
    const err = await settled;
    expect(describeLoadError(err)).toBe(REASON);
  });

  it('an error with a category and no report still shows the category line', async () => {
    const worker = new FakeParseWorker();
    __setParseWorkerFactoryForTests(() => worker as unknown as Worker);
    const settled = loadFile(file).catch((e: unknown) => e);
    await waitForPost(worker);
    worker.deliver({ type: 'error', error: 'detail', category: 'malformed-file' });
    expect(describeLoadError(await settled)).toBe("This file could not be read: it may be malformed or incomplete.");
  });
});

describe('the worker sends the report with the category', () => {
  it('a meshopt GLB posts an error reply that carries both', async () => {
    const posted: unknown[] = [];
    const scope = { postMessage: (m: unknown) => posted.push(m), onmessage: null as ((e: MessageEvent) => void) | null };
    vi.stubGlobal('self', scope);
    vi.resetModules();
    await import('../src/io/parseWorker');
    const doc = { asset: { version: '2.0' }, extensionsRequired: ['EXT_meshopt_compression'] };
    const json = new TextEncoder().encode(JSON.stringify(doc).padEnd(Math.ceil(JSON.stringify(doc).length / 4) * 4, ' '));
    const glb = new Uint8Array(20 + json.length);
    const v = new DataView(glb.buffer);
    v.setUint32(0, 0x46546c67, true); v.setUint32(4, 2, true); v.setUint32(8, glb.length, true);
    v.setUint32(12, json.length, true); v.setUint32(16, 0x4e4f534a, true);
    glb.set(json, 20);
    scope.onmessage!({ data: { buffer: glb.buffer, format: 'glb', name: 'meshopt.glb' } } as MessageEvent);
    const isFinal = (m: unknown): boolean => ['error', 'done'].includes((m as { type: string }).type);
    for (let i = 0; i < 500 && !posted.some(isFinal); i++) await new Promise((r) => setTimeout(r, 2));
    vi.unstubAllGlobals();
    const last = posted.find(isFinal) as { type: string; category?: string; report?: string; error: string };
    expect(last.type).toBe('error');
    expect(last.category).toBe('unsupported-format');
    expect(last.report).toContain('meshopt compression');
    expect(last.error).toBe(last.report);
  });
});

describe('a user-facing LoadError keeps its message across the worker', () => {
  const REFUSAL = 'The header names x and y but no height column (found: id, x, y, altitude_ft). altitude_ft has a unit and x and y do not. A unit in a column name is read only when x, y and z all name the same unit, metres (m) or US survey feet (usft). Name all three with one unit, or none.';

  it('loadFile: a userFacing reply shows its own message', async () => {
    const worker = new FakeParseWorker();
    __setParseWorkerFactoryForTests(() => worker as unknown as Worker);
    const settled = loadFile(file).catch((e: unknown) => e);
    await waitForPost(worker);
    worker.deliver({ type: 'error', error: REFUSAL, category: 'malformed-file', userFacing: true });
    const err = await settled;
    expect(err).toBeInstanceOf(LoadError);
    expect(describeLoadError(err)).toBe(REFUSAL);
  });

  it('decodeFullViaWorker: the same', async () => {
    const worker = new FakeParseWorker();
    __setParseWorkerFactoryForTests(() => worker as unknown as Worker);
    const settled = decodeFullViaWorker(bytes.buffer.slice(0) as ArrayBuffer, 'scan.xyz').catch((e: unknown) => e);
    await waitForPost(worker);
    worker.deliver({ type: 'error', error: REFUSAL, category: 'malformed-file', userFacing: true });
    expect(describeLoadError(await settled)).toBe(REFUSAL);
  });

  it('an XYZ header without a height column posts a userFacing error reply', async () => {
    const posted: unknown[] = [];
    const scope = { postMessage: (m: unknown) => posted.push(m), onmessage: null as ((e: MessageEvent) => void) | null };
    vi.stubGlobal('self', scope);
    vi.resetModules();
    await import('../src/io/parseWorker');
    const text = new TextEncoder().encode('id,x,y,altitude_ft\n1,500000,3200000,410\n2,500004,3200003,430\n');
    scope.onmessage!({ data: { buffer: text.buffer, format: 'xyz', name: 'survey.xyz' } } as MessageEvent);
    const isFinal = (m: unknown): boolean => ['error', 'done'].includes((m as { type: string }).type);
    for (let i = 0; i < 500 && !posted.some(isFinal); i++) await new Promise((r) => setTimeout(r, 2));
    vi.unstubAllGlobals();
    const last = posted.find(isFinal) as { type: string; userFacing?: boolean; error: string };
    expect(last.type).toBe('error');
    expect(last.userFacing).toBe(true);
    expect(last.error).toBe(REFUSAL);
  });
});
