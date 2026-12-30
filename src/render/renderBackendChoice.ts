/**
 * renderBackendChoice.ts
 *
 * Chooses the renderer backend, WebGPU or WebGL 2, for a given `navigator.gpu`.
 *
 * `THREE.WebGPURenderer` picks its backend when it is constructed. Without
 * `forceWebGL` it builds the WebGPU one and changes to WebGL 2 only if the
 * WebGPU `init()` throws. In WebKit on iOS `navigator.gpu` can be present while
 * `requestAdapter()` resolves to null, and using that null adapter throws. So
 * the adapter is requested here, before construction, and WebGL 2 is chosen
 * when none comes back.
 *
 * DOM-free: the probe is an argument, so each case is tested in Node.
 * `defaultGpuBackendFactory` makes the same check for terrain compute.
 */

import { adapterIsFallback, noteSoftwareRenderer } from './softwareRenderer';

/** The two renderer backends the app can target. */
export type RenderBackendChoice = 'webgpu' | 'webgl2';

/** The one member of `navigator.gpu` this decision needs. */
export interface RenderAdapterProbe {
  requestAdapter(): Promise<unknown>;
}

/** How long an adapter request may stay unanswered. Opening a scan waits for it. */
export const ADAPTER_WAIT_MS = 10_000;

/** The adapter, or null when the browser does not answer within the wait. */
async function adapterInTime(gpu: RenderAdapterProbe): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      gpu.requestAdapter(),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ADAPTER_WAIT_MS); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Choose the renderer backend by requesting an adapter.
 *
 * Returns `'webgpu'` only when an adapter comes back. Returns `'webgl2'` when
 * `gpu` is absent, the request gives null or undefined, it throws, or it is not
 * answered within `ADAPTER_WAIT_MS`. Never throws. A fallback adapter is
 * recorded as a software renderer (softwareRenderer.ts).
 */
export async function chooseRenderBackend(
  gpu: RenderAdapterProbe | null | undefined,
): Promise<RenderBackendChoice> {
  if (!gpu || typeof gpu.requestAdapter !== 'function') return 'webgl2';
  try {
    const adapter = await adapterInTime(gpu);
    if (adapterIsFallback(adapter)) noteSoftwareRenderer();
    return adapter == null ? 'webgl2' : 'webgpu';
  } catch {
    // Some WebKit builds and privacy settings make `requestAdapter` throw.
    return 'webgl2';
  }
}

/**
 * The page-level choice: `?backend=webgl2` pins the WebGL 2 backend even where
 * WebGPU is usable, so the fallback path can be exercised on any machine;
 * without it this is `chooseRenderBackend`. Lives in the lazy Viewer chunk.
 */
export async function chooseRenderBackendForPage(
  gpu: RenderAdapterProbe | null | undefined,
  search: string,
): Promise<RenderBackendChoice> {
  return new URLSearchParams(search).get('backend') === 'webgl2' ? 'webgl2' : chooseRenderBackend(gpu);
}
