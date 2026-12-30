/**
 * renderBackendChoice.test.ts
 *
 * `chooseRenderBackend` gives WebGL 2 whenever WebGPU cannot produce an adapter,
 * as in WebKit on iOS, where `navigator.gpu` can be present while
 * `requestAdapter()` resolves to null.
 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  ADAPTER_WAIT_MS,
  chooseRenderBackend,
  chooseRenderBackendForPage,
  type RenderAdapterProbe,
} from '../src/render/renderBackendChoice';

describe('chooseRenderBackend', () => {
  it('falls back to WebGL 2 when requestAdapter resolves null (the WebKit/iOS case)', async () => {
    const gpu: RenderAdapterProbe = { requestAdapter: async () => null };
    await expect(chooseRenderBackend(gpu)).resolves.toBe('webgl2');
  });

  it('falls back to WebGL 2 when requestAdapter resolves undefined', async () => {
    const gpu: RenderAdapterProbe = { requestAdapter: async () => undefined };
    await expect(chooseRenderBackend(gpu)).resolves.toBe('webgl2');
  });

  it('uses WebGPU when a real adapter comes back (desktop Chromium stays on WebGPU)', async () => {
    const gpu: RenderAdapterProbe = { requestAdapter: async () => ({ features: new Set() }) };
    await expect(chooseRenderBackend(gpu)).resolves.toBe('webgpu');
  });

  it('falls back to WebGL 2 when requestAdapter throws', async () => {
    const gpu: RenderAdapterProbe = {
      requestAdapter: async () => {
        throw new Error('blocked by privacy shield');
      },
    };
    await expect(chooseRenderBackend(gpu)).resolves.toBe('webgl2');
  });

  it('falls back to WebGL 2 when navigator.gpu is absent', async () => {
    await expect(chooseRenderBackend(undefined)).resolves.toBe('webgl2');
    await expect(chooseRenderBackend(null)).resolves.toBe('webgl2');
  });

  it('falls back to WebGL 2 when gpu is present but lacks requestAdapter', async () => {
    await expect(
      chooseRenderBackend({} as unknown as RenderAdapterProbe),
    ).resolves.toBe('webgl2');
  });

  it('never throws — every failure mode resolves to a usable choice', async () => {
    const rejecting: RenderAdapterProbe = { requestAdapter: () => Promise.reject(new Error('x')) };
    await expect(chooseRenderBackend(rejecting)).resolves.toBe('webgl2');
  });
});

describe('chooseRenderBackendForPage', () => {
  const real: RenderAdapterProbe = { requestAdapter: async () => ({}) };
  it('pins WebGL 2 on ?backend=webgl2 even with a real adapter', async () => {
    await expect(chooseRenderBackendForPage(real, '?test=1&backend=webgl2')).resolves.toBe('webgl2');
  });
  it('defers to the adapter probe without the flag or with another value', async () => {
    await expect(chooseRenderBackendForPage(real, '')).resolves.toBe('webgpu');
    await expect(chooseRenderBackendForPage(real, '?backend=webgpu')).resolves.toBe('webgpu');
  });
});

describe('an adapter request that is not answered', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('falls back to WebGL 2 after the wait', async () => {
    vi.useFakeTimers();
    let choice: string | null = null;
    void chooseRenderBackend({ requestAdapter: () => new Promise(() => {}) }).then((c) => { choice = c; });
    await vi.advanceTimersByTimeAsync(ADAPTER_WAIT_MS - 1);
    expect(choice).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(choice).toBe('webgl2');
  });

  it('uses an adapter that comes within the wait and leaves no timer behind', async () => {
    vi.useFakeTimers();
    const slow = () => new Promise((resolve) => { setTimeout(() => resolve({ features: new Set() }), ADAPTER_WAIT_MS - 1); });
    const choice = chooseRenderBackend({ requestAdapter: slow });
    await vi.advanceTimersByTimeAsync(ADAPTER_WAIT_MS - 1);
    await expect(choice).resolves.toBe('webgpu');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer behind when the request fails', async () => {
    vi.useFakeTimers();
    await expect(chooseRenderBackend({ requestAdapter: () => Promise.reject(new Error('blocked')) })).resolves.toBe('webgl2');
    expect(vi.getTimerCount()).toBe(0);
  });
});
