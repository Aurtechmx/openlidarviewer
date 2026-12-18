/**
 * gltfDracoCancel.test.ts: a Draco-compressed GLB decodes inside the parse
 * worker, so Cancel stops it the way it stops every other format. The page
 * terminates the worker mid-decode, the load settles as cancelled with no
 * cloud, and the next open runs on a fresh worker and decodes the same
 * vertices as the loader called directly.
 *
 * The worker here is the real parse worker module behind a stand-in for the
 * Worker object: each request runs the real pipeline (loadGltf and the
 * bundled Draco decoder). The decoder start is held at a gate so the cancel
 * lands while the Draco step is in flight.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadFile, LoadCancelledError, __setParseWorkerFactoryForTests } from '../src/io/loadFile';
import { loadGltf } from '../src/io/loadGltf';

const hooks = vi.hoisted(() => {
  let open: () => void = () => {};
  const state = {
    requested: 0,
    gate: Promise.resolve(),
    close(): void {
      state.gate = new Promise<void>((resolve) => { open = resolve; });
    },
    open(): void { open(); },
  };
  return state;
});

vi.mock('../src/io/draco/dracoDecoderModule', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/io/draco/dracoDecoderModule')>();
  return {
    ...real,
    getDracoDecoder: async () => {
      hooks.requested++;
      await hooks.gate;
      return real.getDracoDecoder();
    },
  };
});

const fixture = (): ArrayBuffer => {
  const b = readFileSync(new URL('./fixtures/tiny-draco.glb', import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

/** A Worker stand-in that runs the real parse worker module in this thread. */
class ParseWorkerHost {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  readonly replies: { type: string }[] = [];
  private scope = { postMessage: (m: unknown) => this.reply(m), onmessage: null as ((e: MessageEvent) => void) | null };

  async start(): Promise<this> {
    vi.stubGlobal('self', this.scope);
    vi.resetModules();
    await import('../src/io/parseWorker');
    vi.unstubAllGlobals();
    return this;
  }

  postMessage(message: unknown): void {
    this.scope.onmessage!({ data: message } as MessageEvent);
  }

  terminate(): void {
    this.terminated = true;
  }

  /** Every reply is passed on, even after terminate: the page must ignore what a cancelled decode sends. */
  private reply(m: unknown): void {
    this.replies.push(m as { type: string });
    this.onmessage?.({ data: m } as MessageEvent);
  }

  get finished(): boolean {
    return this.replies.some((r) => r.type === 'done' || r.type === 'error');
  }
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !check(); i++) await new Promise((r) => setTimeout(r, 2));
  expect(check()).toBe(true);
}

afterEach(() => {
  hooks.open();
  hooks.gate = Promise.resolve();
  hooks.requested = 0;
  __setParseWorkerFactoryForTests(undefined);
  vi.unstubAllGlobals();
});

describe('Cancel stops a Draco decode', () => {
  test('cancelling mid-decode terminates the worker and settles as cancelled with no cloud', async () => {
    const host = await new ParseWorkerHost().start();
    __setParseWorkerFactoryForTests(() => host as unknown as Worker);
    hooks.close();
    const controller = new AbortController();
    const settled = loadFile(new File([fixture()], 'tiny-draco.glb'), {}, { signal: controller.signal })
      .then((r) => r, (e: unknown) => e);

    // The worker has reached the Draco step and is waiting on the decoder.
    await until(() => hooks.requested === 1);
    controller.abort();
    const outcome = await settled;
    expect(outcome).toBeInstanceOf(LoadCancelledError);
    expect(host.terminated).toBe(true);

    // The abandoned decode runs on here; what it sends reaches no handler.
    hooks.open();
    await until(() => host.finished);
    expect(host.replies.at(-1)?.type).toBe('done');
    expect(await settled).toBeInstanceOf(LoadCancelledError);
  });

  test('the next open after a cancel runs on a fresh worker and decodes the same vertices', async () => {
    const hosts: ParseWorkerHost[] = [];
    const first = await new ParseWorkerHost().start();
    const second = await new ParseWorkerHost().start();
    const queue = [first, second];
    __setParseWorkerFactoryForTests(() => {
      const next = queue.shift()!;
      hosts.push(next);
      return next as unknown as Worker;
    });

    hooks.close();
    const controller = new AbortController();
    const cancelled = loadFile(new File([fixture()], 'tiny-draco.glb'), {}, { signal: controller.signal })
      .catch((e: unknown) => e);
    await until(() => hooks.requested === 1);
    controller.abort();
    expect(await cancelled).toBeInstanceOf(LoadCancelledError);
    hooks.open();

    const result = await loadFile(new File([fixture()], 'tiny-draco.glb'));
    expect(hosts).toEqual([first, second]);
    expect(first.terminated).toBe(true);
    expect(second.terminated).toBe(false);

    const direct = await loadGltf(fixture(), 'glb', 'tiny-draco.glb');
    expect(direct.pointCount).toBeGreaterThan(0);
    expect(result.cloud.pointCount).toBe(direct.pointCount);
    expect(Array.from(result.cloud.positions)).toEqual(Array.from(direct.positions));
    expect(result.cloud.origin).toEqual(direct.origin);
    expect(result.cloud.normals ? Array.from(result.cloud.normals) : null).toEqual(direct.normals ? Array.from(direct.normals) : null);
    expect(result.cloud.colors ? Array.from(result.cloud.colors) : null).toEqual(direct.colors ? Array.from(direct.colors) : null);
    expect(direct.metadata?.dracoPositionStep).toBeDefined();
    expect(result.cloud.metadata?.dracoPositionStep).toEqual(direct.metadata?.dracoPositionStep);
  });
});
