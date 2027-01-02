/**
 * An image export records the checksum of its source file, so a picture taken
 * before that checksum is computed waits for it. The class filter and the
 * active scan are compared with what the image says when its pixels are taken:
 * a change during the wait keeps the file, and a change before the pixels
 * refuses it. The export runs through the real viewer and the real Studio; the
 * GPU and the checksum worker are stand-ins.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { saved } = vi.hoisted(() => ({ saved: [] as string[] }));
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<typeof import('../src/io/download')>()),
  triggerDownload: (_blob: Blob, name: string) => { saved.push(name); },
}));

import { exportImageAction } from '../src/app/exportImageAction';
import { runStudioExport } from '../src/export/BaseExportMode';
import { EXPORT_SCAN_CHANGED_REFUSAL } from '../src/export/exportScanIdentity';
import { orthographicRgbExporter } from '../src/export/OrthographicRgbExporter';
import { readPngTextChunks } from '../src/export/pngTextChunks';
import type { ExportContext, ExportMode, ExportSceneAdapter } from '../src/export/types';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { loadExportStudio } from '../src/lazyChunks';
import { gridTile, installPage, openMixedScene, UTM33 } from './support/mixedScene';

const BUILDINGS = 'Building · 1 of 2 classes';
const FILTER_REFUSAL = 'Image export failed: The class filter changed while the image was being made, so nothing was saved. Export it again.';
/** A 1 x 1 PNG. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

/** The checksum workers that run; each answers when `answer` is called. */
const workers: { answer: () => void }[] = [];
class ChecksumWorker {
  onmessage: ((e: { data: object }) => void) | null = null;
  terminate(): void {}
  postMessage(): void { workers.push({ answer: () => this.onmessage?.({ data: { type: 'digest', digest: 'a'.repeat(64) } }) }); }
}

beforeAll(async () => { installPage(); await loadExportStudio(); });
beforeEach(() => { saved.length = 0; workers.length = 0; vi.stubGlobal('Worker', ChecksumWorker); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** An open scan whose file is not hashed yet, and an image export of it. `onPixels` runs as the pixels are taken. */
function scene(filter: string, onPixels: () => void = () => {}) {
  const s = openMixedScene();
  const cloud = gridTile('site.las', [500_000, 4_500_000, 100], UTM33, { classes: [2, 6] });
  rememberCloudFile(cloud, new File([new Uint8Array(4096)], 'site.las'));
  s.open(cloud);
  const state = { filter, target: 'site' as string | null };
  const taken: string[] = [];
  const pixels = async (): Promise<Blob> => { onPixels(); taken.push(state.filter); return new Blob([PNG]); };
  const parts: Record<string, unknown> = {
    ready: Promise.resolve(), _lens: { without: (f: () => unknown) => f() }, _clipOutline: null, _canvas: { clientWidth: 400, clientHeight: 400, width: 400, height: 400 },
    _captures: (f: () => unknown) => f(), _renderer: { render: () => {} }, snapshot: pixels,
    _renderAtSize: async (widthPx: number, heightPx: number) => ({ blob: await pixels(), widthPx, heightPx }),
  };
  for (const [k, value] of Object.entries(parts)) Object.defineProperty(s.viewer, k, { value, writable: true, configurable: true });
  const errors: string[] = [];
  return {
    state, errors, taken,
    press: (mode: ExportMode) => exportImageAction(mode, {
      getViewer: () => s.viewer, getProgress: () => ({ setProgress: () => {}, setError: (t) => { errors.push(t); } }),
      scans: { activeId: s.scans.activeId, activeExportTargetId: () => state.target },
      baseName: (n) => n.replace(/\.[^.]+$/, ''), currentClassScopeStamp: () => state.filter,
    }),
  };
}

describe('an image export that waits for the checksum of its source', () => {
  it.each<[ExportMode, string, string]>([
    ['height-map', '', BUILDINGS],
    ['height-map', BUILDINGS, ''],
    ['orthographic-rgb', BUILDINGS, ''],
  ])('saves the %s taken under the filter %j when the filter goes to %j during the wait', async (mode, before, after) => {
    const p = scene(before);
    const done = p.press(mode);
    await vi.waitFor(() => { expect(workers).toHaveLength(1); });
    expect([p.taken, saved]).toEqual([[before], []]);
    p.state.filter = after;
    workers[0]!.answer();
    await done;
    expect(p.errors).toEqual([]);
    expect(saved).toEqual([mode === 'height-map' ? 'site-height-map.png' : 'site-view-capture.png']);
  });

  it('saves the image of the scan it was asked for when another scan is opened during the wait', async () => {
    const p = scene('');
    const done = p.press('height-map');
    await vi.waitFor(() => { expect(workers).toHaveLength(1); });
    p.state.target = 'another';
    workers[0]!.answer();
    await done;
    expect(p.errors).toEqual([]);
    expect(saved).toEqual(['site-height-map.png']);
  });
});

describe('a change before the pixels of an image export are taken', () => {
  it.each<[ExportMode, string, string]>([
    ['height-map', '', BUILDINGS],
    ['height-map', BUILDINGS, ''],
    ['orthographic-rgb', BUILDINGS, ''],
    // With no filter on, this one is the placed top-down image.
    ['orthographic-rgb', '', BUILDINGS],
  ])('refuses the %s whose filter went from %j to %j, and does not wait for the checksum', async (mode, before, after) => {
    const p = scene(before, () => { p.state.filter = after; });
    await p.press(mode);
    expect(p.taken).toEqual([after]);
    expect(p.errors).toEqual([FILTER_REFUSAL]);
    expect([saved, workers]).toEqual([[], []]);
  });

  it('refuses the image of another scan, and does not wait for the checksum', async () => {
    const p = scene('', () => { p.state.target = 'another'; });
    await p.press('height-map');
    expect(p.errors).toEqual([`Image export failed: ${EXPORT_SCAN_CHANGED_REFUSAL}`]);
    expect([saved, workers]).toEqual([[], []]);
  });
});

describe('what the Studio reads of the scene', () => {
  /** An adapter that describes the scene as `now` names it. */
  function adapterOf(now: () => string, over: Partial<ExportSceneAdapter> = {}): ExportSceneAdapter {
    return {
      setExportColorMode: () => {}, currentColorMode: () => 'rgb', snapshotColorModes: () => ({ staticModes: new Map(), streamingMode: null }), restoreColorModes: () => {},
      excludeUnsupported: () => [], restoreVisibility: () => {}, hasRgb: () => true, hasIntensity: () => true, hasClassification: () => true, hasNormals: () => false,
      worldUpAxis: () => 2, localBoundsAabb: () => [0, 0, 0, 10, 10, 5], dataBoundsAabb: () => [0, 0, 0, 10, 10, 5], snapshot: async () => new Blob([PNG]),
      sourceName: now, sourcePointCount: () => 10, residentPointCount: () => 10, crsLabel: () => ({ name: now(), unit: 'm' }),
      sourceInterpretation: () => ({ interpretationLevel: now(), dataBasis: now() }),
      provenanceSource: () => ({ source: { key: {}, streamed: now() === 'after' }, crs: null }),
      classificationProvenance: () => ({ provenance: now() === 'after' ? 'derived' : 'source', edited: false }),
      ...over,
    };
  }
  const contextOf = (adapter: ExportSceneAdapter, onCapture: () => void): ExportContext => ({ adapter, canvas: { width: 1, height: 1 }, onCapture }) as unknown as ExportContext;

  it('comes from the moment of the pixels, although the scene changes right after', async () => {
    let scan = 'before';
    const adapter = adapterOf(() => scan);
    const result = await runStudioExport(contextOf(adapter, () => { queueMicrotask(() => { scan = 'after'; }); }), 'classification', 'Classes', 'classification', {});
    expect(scan).toBe('after');
    const text = readPngTextChunks(new Uint8Array(await result.blob.arrayBuffer())).map((c) => `${c.keyword}=${c.text}`).join('\n');
    expect(text).toContain('before');
    expect(text).not.toMatch(/after|derived|streamed/);
  });

  it.each([
    ['a placed image', async () => ({ blob: new Blob([PNG]), widthPx: 1, heightPx: 1, extent: { minX: 0, minY: 0, maxX: 1, maxY: 1 } })],
    ['a view, when the top-down render gives none', async () => null],
  ])('is announced once for %s', async (_name, framedTopDownSnapshot) => {
    const onCapture = vi.fn();
    const adapter = adapterOf(() => 'site', { framedTopDownSnapshot, georefContext: () => ({ worldOrigin: { x: 0, y: 0 }, wkt: 'PROJCS["x"]' }) as never, provenanceSource: () => null });
    await orthographicRgbExporter.render(contextOf(adapter, onCapture), {});
    expect(onCapture).toHaveBeenCalledTimes(1);
  });
});
