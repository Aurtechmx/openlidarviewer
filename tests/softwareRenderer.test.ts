/**
 * softwareRenderer.test.ts
 *
 * Software renderer detection: the renderer-name matcher on real strings, the
 * WebGL and WebGPU readers, the one-time notice (skipped under automation),
 * the device-notice binder that shows it, and the Copy diagnostics line.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SOFTWARE_RENDERER_NOTICE, adapterIsFallback, isSoftwareRendererName, noteSoftwareRenderer, resetSoftwareRendererForTests,
  showSoftwareRendererNotice, softwareRendererDetected, webglRendererName, type RendererNameGl,
} from '../src/render/softwareRenderer';
import { bindDeviceNotices } from '../src/render/deviceNotice';
import { chooseRenderBackend } from '../src/render/renderBackendChoice';
import { buildDiagnosticsReport, type DiagnosticsEnvironment } from '../src/app/diagnostics/copyDiagnostics';
import type { BuildIdentity } from '../src/build/buildIdentity';

beforeEach(() => resetSoftwareRendererForTests());

describe('isSoftwareRendererName', () => {
  it.each([
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'Google SwiftShader',
    'llvmpipe (LLVM 15.0.7, 256 bits)',
    'Mesa/X.org, llvmpipe (LLVM 17.0.6, 256 bits)',
    'softpipe',
    'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)',
  ])('reads %s as software', (name) => {
    expect(isSoftwareRendererName(name)).toBe(true);
  });

  it.each([
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'Mali-G78',
    'WebKit WebGL',
    '',
    null,
    undefined,
  ])('reads %s as not software', (name) => {
    expect(isSoftwareRendererName(name)).toBe(false);
  });
});

function fakeGl(params: Record<number, unknown>, debugExt: boolean): RendererNameGl {
  return {
    RENDERER: 0x1f01,
    getParameter: (p: number) => params[p],
    getExtension: (n: string) => (debugExt && n === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 0x9246 } : null),
  };
}

describe('webglRendererName', () => {
  it('reads the unmasked renderer when the debug extension is offered', () => {
    const gl = fakeGl({ 0x1f01: 'WebKit WebGL', 0x9246: 'llvmpipe (LLVM 15.0.7, 256 bits)' }, true);
    expect(webglRendererName(gl)).toBe('llvmpipe (LLVM 15.0.7, 256 bits)');
  });

  it('reads RENDERER when the extension is absent', () => {
    expect(webglRendererName(fakeGl({ 0x1f01: 'Google SwiftShader' }, false))).toBe('Google SwiftShader');
  });

  it('gives null for no context, a non-string, or a throwing read', () => {
    expect(webglRendererName(null)).toBeNull();
    expect(webglRendererName(fakeGl({ 0x1f01: 42 }, false))).toBeNull();
    expect(webglRendererName({ RENDERER: 1, getParameter: () => { throw new Error('x'); }, getExtension: () => null })).toBeNull();
  });
});

describe('adapterIsFallback', () => {
  it('is true only when the adapter says it is a fallback adapter', () => {
    expect(adapterIsFallback({ info: { isFallbackAdapter: true } })).toBe(true);
    expect(adapterIsFallback({ isFallbackAdapter: true })).toBe(true);
    expect(adapterIsFallback({ info: { isFallbackAdapter: false } })).toBe(false);
    expect(adapterIsFallback({ info: {} })).toBe(false);
    expect(adapterIsFallback({})).toBe(false);
    expect(adapterIsFallback(null)).toBe(false);
  });

  it('the backend choice records a fallback adapter and leaves a hardware one alone', async () => {
    await chooseRenderBackend({ requestAdapter: async () => ({ info: { isFallbackAdapter: false } }) });
    expect(softwareRendererDetected()).toBe(false);
    await expect(chooseRenderBackend({ requestAdapter: async () => ({ info: { isFallbackAdapter: true } }) })).resolves.toBe('webgpu');
    expect(softwareRendererDetected()).toBe(true);
  });
});

describe('software renderer notice', () => {
  it('shows nothing when no software renderer was found', () => {
    const notice = vi.fn();
    expect(showSoftwareRendererNotice(notice, false)).toBe(false);
    expect(notice).not.toHaveBeenCalled();
  });

  it('shows the notice once per page', () => {
    noteSoftwareRenderer();
    const notice = vi.fn();
    expect(showSoftwareRendererNotice(notice, false)).toBe(true);
    expect(showSoftwareRendererNotice(notice, false)).toBe(false);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledWith(SOFTWARE_RENDERER_NOTICE);
  });

  it('stays quiet under browser automation', () => {
    noteSoftwareRenderer();
    const notice = vi.fn();
    expect(showSoftwareRendererNotice(notice, true)).toBe(false);
    expect(notice).not.toHaveBeenCalled();
  });

  it('the device-notice binder shows it on the passed notice line, not the error toast', () => {
    noteSoftwareRenderer();
    vi.stubGlobal('navigator', { webdriver: false });
    const toast = { setError: vi.fn() };
    const notice = vi.fn();
    bindDeviceNotices(new EventTarget(), toast, notice)();
    expect(notice).toHaveBeenCalledWith(SOFTWARE_RENDERER_NOTICE);
    expect(toast.setError).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('the text says what is wrong and how to fix it, in plain words', () => {
    expect(SOFTWARE_RENDERER_NOTICE).toMatch(/without the graphics card/);
    expect(SOFTWARE_RENDERER_NOTICE).toMatch(/hardware acceleration/);
    expect(SOFTWARE_RENDERER_NOTICE).not.toMatch(/—/);
  });
});

describe('Copy diagnostics renderer line', () => {
  const build: BuildIdentity = {
    version: '0.7.3', commit: 'd41e9f0', dirty: false, builtAt: '2026-12-16T00:00:00.000Z', node: 'v22', channel: 'live',
  };
  const env: DiagnosticsEnvironment = { userAgent: '', isMobile: false, devicePixelRatio: 1 };

  it('names the renderer as software when one was found', () => {
    const report = buildDiagnosticsReport(null, { ...env, softwareRenderer: true }, [], build);
    expect(report.render.renderer).toBe('software');
    expect(JSON.stringify(report, null, 2)).toContain('"renderer": "software"');
  });

  it('adds no renderer line otherwise', () => {
    const report = buildDiagnosticsReport(null, env, [], build);
    expect('renderer' in report.render).toBe(false);
  });
});
