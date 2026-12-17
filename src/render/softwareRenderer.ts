/**
 * softwareRenderer.ts
 *
 * Detects a browser that draws on the CPU (SwiftShader, llvmpipe, softpipe,
 * Microsoft Basic Render Driver) from standard browser APIs: the WebGL
 * renderer name, unmasked when the browser offers WEBGL_debug_renderer_info,
 * and the WebGPU adapter's `isFallbackAdapter`. A masked or absent renderer
 * name detects nothing. The finding is held for the page: the device-notice
 * binder shows a one-time notice and Copy diagnostics reports it.
 */

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|microsoft basic render/i;

export const SOFTWARE_RENDERER_NOTICE =
  'The browser is drawing without the graphics card, so large scans are slow. Turn on hardware acceleration in the browser settings (Chrome and Edge: System; Firefox: General, Performance) and restart the browser.';

/** Whether a renderer name belongs to a software renderer. */
export function isSoftwareRendererName(name: string | null | undefined): boolean {
  return typeof name === 'string' && SOFTWARE_RENDERER.test(name);
}

/** The WebGL surface the renderer-name read needs. */
export interface RendererNameGl {
  readonly RENDERER: number;
  getParameter(p: number): unknown;
  getExtension(name: string): unknown;
}

/** The renderer name, unmasked when the browser allows it; null when absent. */
export function webglRendererName(gl: RendererNameGl | null | undefined): string | null {
  if (!gl) return null;
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL?: number } | null;
    const name = gl.getParameter(typeof ext?.UNMASKED_RENDERER_WEBGL === 'number' ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

/** Whether a WebGPU adapter says it is a fallback (software) adapter. */
export function adapterIsFallback(adapter: unknown): boolean {
  if (adapter == null || typeof adapter !== 'object') return false;
  const a = adapter as { info?: { isFallbackAdapter?: unknown }; isFallbackAdapter?: unknown };
  return a.info?.isFallbackAdapter === true || a.isFallbackAdapter === true;
}

let detected = false;
let noticeShown = false;

/** Record that this page renders in software. */
export function noteSoftwareRenderer(): void {
  detected = true;
}

/** Whether a software renderer was found on this page. */
export function softwareRendererDetected(): boolean {
  return detected;
}

/**
 * Show the notice once per page when a software renderer was found. Skipped
 * under browser automation (`navigator.webdriver`).
 */
export function showSoftwareRendererNotice(notice: (text: string) => void, automated: boolean): boolean {
  if (!detected || noticeShown || automated) return false;
  noticeShown = true;
  notice(SOFTWARE_RENDERER_NOTICE);
  return true;
}

export function resetSoftwareRendererForTests(): void {
  detected = false;
  noticeShown = false;
}
