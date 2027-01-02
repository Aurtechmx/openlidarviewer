/**
 * exportImageQueue.test.ts
 *
 * Every image export forces the scene's colour mode and puts back the mode it
 * read first. Two at once read each other's mode, so the second waits for the
 * first and a notice says so. A view capture that has no map placement is named as a view, and a
 * notice gives the reason. An image saved without its world file says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const downloads: string[] = [];
vi.mock('../src/io/download', () => ({ triggerDownload: (_blob: Blob, name: string) => { downloads.push(name); } }));

const packager = vi.hoisted(() => ({ build: (): unknown => null }));
vi.mock('../src/lazyChunks', async (importActual) => ({
  ...(await importActual<object>()),
  loadPngWorldFile: async () => ({ buildStudioPngPackage: () => packager.build() }),
}));

import { exportImageAction } from '../src/app/exportImageAction';

beforeEach(() => { downloads.length = 0; });
afterEach(() => { vi.restoreAllMocks(); });

/** A viewer whose export forces a colour mode across an await and then restores the one it read. */
function scene(result: { notPlaced?: string; worldFile?: object } = {}) {
  const state = { mode: 'rgb', seen: [] as string[] };
  const notices: string[] = [];
  const errors: string[] = [];
  const viewer = {
    getCloud: () => ({ name: 'site.las', classification: new Uint8Array(1), normals: new Float32Array(3) }),
    isCloudVisible: () => true,
    streamingCloud: null,
    exportImage: async (mode: string) => {
      const prior = state.mode;
      if (mode !== 'orthographic-rgb') state.mode = mode;
      state.seen.push(`${mode} in ${state.mode}`);
      await new Promise((r) => setTimeout(r, 5));
      state.mode = prior;
      if (mode === 'normal') throw new Error('no normals');
      return { blob: new Blob(['png']), ...result };
    },
  };
  const deps = {
    getViewer: () => viewer,
    getProgress: () => ({ setProgress: () => {}, setError: (t: string) => { errors.push(t); } }),
    scans: { activeId: 'a', activeExportTargetId: () => 'a' },
    baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
    currentClassScopeStamp: () => '',
    notify: (t: string) => { notices.push(t); },
  };
  return { state, notices, errors, press: (mode: string) => exportImageAction(mode as never, deps as never) };
}

describe('image exports pressed one after the other', () => {
  it('run in turn, and the colour mode returns to the one on screen', async () => {
    const s = scene();
    await Promise.all([s.press('classification'), s.press('height-map'), s.press('orthographic-rgb')]);
    expect(s.state.seen).toEqual(['classification in classification', 'height-map in height-map', 'orthographic-rgb in rgb']);
    expect(s.state.mode).toBe('rgb');
    expect(downloads).toEqual(['site-classification.png', 'site-height-map.png', 'site-orthographic-rgb.png']);
  });

  it('say that they wait, with the image named, and only while one runs', async () => {
    const s = scene();
    const first = s.press('height-map');
    expect(s.notices).toEqual([]);
    const second = s.press('orthographic-rgb');
    expect(s.notices).toEqual(['Waiting to export the view capture: it starts when the image export under way ends.']);
    await Promise.all([first, second]);
    await s.press('height-map');
    expect(s.notices).toHaveLength(1);
  });

  it('go on after one fails', async () => {
    const s = scene();
    await Promise.all([s.press('normal'), s.press('height-map')]);
    expect(s.errors).toHaveLength(1);
    expect(downloads).toEqual(['site-height-map.png']);
  });
});

describe('a view capture with no map placement', () => {
  it('is named as a view and says why', async () => {
    const s = scene({ notPlaced: 'no projection definition is available for EPSG:99999' });
    await s.press('orthographic-rgb');
    expect(downloads).toEqual(['site-view-capture.png']);
    expect(s.notices).toEqual(['Saved the view on screen, not a placed map image: no projection definition is available for EPSG:99999.']);
  });

  it('gives no notice for the other images', async () => {
    const s = scene();
    await s.press('height-map');
    expect(s.notices).toEqual([]);
  });
});

describe('a placed image whose world file cannot be packaged', () => {
  const MISSING = 'Saved the image without its world file: the placement could not be packaged.';

  it.each([
    ['returns nothing', () => null],
    ['fails', () => { throw new Error('no extent'); }],
  ])('is saved under its own name with a notice when the packager %s', async (_n, build) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    packager.build = build;
    const s = scene({ worldFile: {} });
    await s.press('orthographic-rgb');
    expect(downloads).toEqual(['site-orthographic-rgb.png']);
    expect(s.notices).toEqual([MISSING]);
    expect(s.errors).toEqual([]);
  });

  it('gives no notice when the package is written', async () => {
    packager.build = () => ({ zip: new Uint8Array(1), filename: 'site-orthographic-rgb.zip' });
    const s = scene({ worldFile: {} });
    await s.press('orthographic-rgb');
    expect(downloads).toEqual(['site-orthographic-rgb.zip']);
    expect(s.notices).toEqual([]);
  });
});
