/**
 * The quick point export (Output panel, "Points on screen") writes the points
 * the viewer draws: the clip box, the class, elevation and intensity filters
 * and the layer's visibility are captured together at the click
 * (`src/app/pointExportRequest.ts`). The fake view builds its filter test the
 * way `Viewer.pointFilterFor` does, through `buildPointFilterAccept` with the
 * cloud's own elevation origin, and every file is read back from its bytes.
 */
import { describe, it, expect, vi } from 'vitest';
import { loadPcd } from '../src/io/loadPcd';
import { PointCloud } from '../src/model/PointCloud';
import { makeClipBox, type ClipBox } from '../src/render/clip/clipBox';
import { buildPointFilterAccept, elevWindowFieldsFor, type PointFilterWindow } from '../src/render/pointFilterAccept';
import {
  capturePointExportRequest,
  writePointExport,
  HIDDEN_SCAN_EXPORT_REFUSAL,
  type PointExportRequestDeps,
  type PointExportView,
} from '../src/app/pointExportRequest';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { runPointExport } from '../src/app/exportImageAction';
import type { ExportFormat } from '../src/io/exporters';
import { pcdBytes, type PcdField } from './helpers/pcdBytes';

const FORMATS: readonly ExportFormat[] = ['xyz', 'csv', 'ply', 'obj'];
const F4 = { type: 'F', size: 4 } as const;
const FIELDS: readonly PcdField[] = [{ name: 'x', ...F4 }, { name: 'y', ...F4 }, { name: 'z', ...F4 }, { name: 'intensity', type: 'U', size: 2 }];

/** The four-point PCD: x = 0..3, z = 10, 20, 30, 40, intensity 100, 200, 300, 400. */
async function fourPoints(): Promise<PointCloud> {
  return loadPcd(pcdBytes(FIELDS, [[0, 0, 10, 100], [1, 0, 20, 200], [2, 0, 30, 300], [3, 0, 40, 400]], 'ascii'), 'four.pcd');
}

interface Filters {
  readonly hiddenClasses?: readonly number[];
  readonly elevation?: readonly [number, number];
  readonly intensity?: readonly [number, number];
  readonly shown?: boolean;
}

/** A viewer stand-in: the clip, the layer's visibility and the filter test built as `Viewer.pointFilterFor` builds it (Z up). */
function viewOf(clip: ClipBox | null, f: Filters): PointExportView {
  return {
    getClip: () => clip,
    pointFilterFor(cloud: PointCloud) {
      const mask = new Uint8Array(256).fill(1);
      for (const c of f.hiddenClasses ?? []) mask[c] = 0;
      const e = elevWindowFieldsFor(f.elevation ? [f.elevation[0], f.elevation[1]] : undefined, cloud.origin[2], 2);
      const window: PointFilterWindow = {
        classActive: (f.hiddenClasses?.length ?? 0) > 0,
        classMask: mask,
        elevActive: f.elevation !== undefined,
        ...e,
        intenActive: f.intensity !== undefined,
        intenMin: f.intensity?.[0] ?? 0,
        intenMax: f.intensity?.[1] ?? 65535,
      };
      return {
        shown: f.shown ?? true,
        accept: buildPointFilterAccept(cloud.positions, cloud.classification, cloud.intensity, window),
        window,
        elevWorld: f.elevation,
      };
    },
  };
}

function depsFor(cloud: PointCloud, view: PointExportView | null): PointExportRequestDeps {
  return {
    activeCloud: () => cloud,
    clipOffset: () => null,
    crs: () => null,
    isGeographic: () => false,
    baseName: (n) => n.replace(/\.[^.]+$/, ''),
    ...(view ? { view: () => view } : { clip: () => null }),
  };
}

function clipX(lo: number, hi: number): ClipBox {
  return { ...makeClipBox({ min: [lo, -1e9, -1e9], max: [hi, 1e9, 1e9] }), enabled: true };
}

/** Write the captured request and return the file's name and bytes. */
async function write(deps: PointExportRequestDeps, format: ExportFormat): Promise<{ name: string; bytes: Uint8Array }> {
  const captured = capturePointExportRequest(format, deps);
  if (!captured || !('request' in captured)) throw new Error(`no request: ${JSON.stringify(captured)}`);
  let out: { name: string; bytes: Uint8Array } | null = null;
  await writePointExport(captured.request, { loadExporters: () => import('../src/io/exporters'), download: (name, bytes) => { out ??= { name, bytes }; } });
  return out!;
}

/** The point records in a file's bytes, as [x, z] pairs, read per format. */
function records(bytes: Uint8Array, format: ExportFormat): number[][] {
  const lines = new TextDecoder().decode(bytes).split('\n').filter((l) => l.trim());
  let body: string[];
  if (format === 'ply') {
    const declared = Number(/element vertex (\d+)/.exec(lines.join('\n'))![1]);
    body = lines.slice(lines.indexOf('end_header') + 1);
    expect(body).toHaveLength(declared);
  } else if (format === 'obj') body = lines.filter((l) => l.startsWith('v ')).map((l) => l.slice(2));
  else if (format === 'csv') body = lines.filter((l) => !l.startsWith('#')).slice(1);
  else body = lines.filter((l) => !l.startsWith('#'));
  return body.map((l) => { const v = l.trim().split(/[\s,]+/).map(Number); return [v[0]!, v[2]!]; });
}

const text = (b: Uint8Array): string => new TextDecoder().decode(b);

describe('points on screen export follows the filters', () => {
  it('writes all four points, byte for byte as before, when the filters hide none', async () => {
    const cloud = await fourPoints();
    for (const format of FORMATS) {
      const before = await write(depsFor(cloud, null), format);
      const none = await write(depsFor(cloud, viewOf(null, {})), format);
      const wide = await write(depsFor(cloud, viewOf(null, { intensity: [0, 1000], elevation: [0, 100] })), format);
      expect(records(before.bytes, format)).toHaveLength(4);
      for (const after of [none, wide]) {
        expect(after.name).toBe(before.name);
        expect(after.name).toBe(`four.${format}`);
        expect(Buffer.from(after.bytes).equals(Buffer.from(before.bytes))).toBe(true);
      }
    }
  });

  it('writes exactly the one point the intensity filter keeps, and says so in the header', async () => {
    const cloud = await fourPoints();
    const deps = depsFor(cloud, viewOf(null, { intensity: [100, 101] }));
    const captured = capturePointExportRequest('xyz', deps);
    expect(captured && 'request' in captured && captured.request.selection).toBe('1 of 4 points: intensity filter 100 to 101');
    for (const format of FORMATS) {
      const { name, bytes } = await write(deps, format);
      expect(name).toBe(`four-filtered.${format}`);
      expect(records(bytes, format)).toEqual([[0, 10]]);
      expect(text(bytes)).toContain('Filtered: 1 of 4 points: intensity filter 100 to 101');
    }
  });

  it('refuses when the intensity filter hides every point, and writes nothing', async () => {
    const cloud = await fourPoints();
    const deps = depsFor(cloud, viewOf(null, { intensity: [-10, -5] }));
    expect(capturePointExportRequest('xyz', deps)).toEqual({
      refusal: 'The intensity filter -10 to -5 hides every point of this scan, so there is nothing to export. Change or reset the filters and export again.',
    });
    for (const format of FORMATS) {
      const progress = { setProgress: vi.fn(), setError: vi.fn() };
      const io = { loadExporters: vi.fn(() => import('../src/io/exporters')), download: vi.fn(), progress };
      await runPointExport(format, deps, io);
      expect(progress.setError).toHaveBeenCalledWith(expect.stringContaining('intensity filter -10 to -5'));
      expect(io.loadExporters).not.toHaveBeenCalled();
      expect(io.download).not.toHaveBeenCalled();
    }
  });

  it('applies the clip box and the filters together, and names both', async () => {
    const cloud = await fourPoints();
    // The clip keeps x 1..3; the intensity filter keeps 100..300: points 1 and 2 remain.
    const deps = depsFor(cloud, viewOf(clipX(0.5, 3.5), { intensity: [100, 300] }));
    for (const format of FORMATS) {
      const { name, bytes } = await write(deps, format);
      expect(name).toBe(`four-clip-filtered.${format}`);
      expect(records(bytes, format)).toEqual([[1, 20], [2, 30]]);
      expect(text(bytes)).toContain('Clipped and filtered: 2 of 4 points: clip box, intensity filter 100 to 300');
    }
    // Together they keep nothing: the refusal names the clip box and the filter.
    const empty = capturePointExportRequest('ply', depsFor(cloud, viewOf(clipX(2.5, 3.5), { intensity: [100, 200] })));
    expect(empty).toEqual({ refusal: expect.stringMatching(/^Between them, the clip box and the intensity filter 100 to 200 keep no points/) });
  });

  it('leaves out the points of a hidden class', async () => {
    const base = await fourPoints();
    const cloud = new PointCloud({ positions: base.positions, intensity: base.intensity, classification: Uint8Array.from([2, 6, 2, 6]), origin: base.origin, sourceFormat: 'las', name: 'four.las' });
    const deps = depsFor(cloud, viewOf(null, { hiddenClasses: [6] }));
    for (const format of FORMATS) {
      const { bytes } = await write(deps, format);
      expect(records(bytes, format)).toEqual([[0, 10], [2, 30]]);
      expect(text(bytes)).toContain('Filtered: 2 of 4 points: class filter hiding class 6');
    }
    // Its only class hidden: nothing is drawn, nothing is written.
    const only = new PointCloud({ positions: base.positions, classification: new Uint8Array(4).fill(2), origin: base.origin, sourceFormat: 'las', name: 'only.las' });
    expect(capturePointExportRequest('obj', depsFor(only, viewOf(null, { hiddenClasses: [2] })))).toEqual({
      refusal: 'The class filter hiding class 2 hides every point of this scan, so there is nothing to export. Change or reset the filters and export again.',
    });
  });

  it('applies the elevation filter in world units with the cloud\'s own origin', async () => {
    const base = await fourPoints();
    // Positions are stored relative to the origin; the window is in world units.
    const shifted = new PointCloud({ positions: Float32Array.from([0, 0, 10, 1, 0, 20, 2, 0, 30, 3, 0, 40]), intensity: base.intensity, origin: [500000, 4000000, 100], sourceFormat: 'pcd', name: 'far.pcd' });
    const deps = depsFor(shifted, viewOf(null, { elevation: [115, 125] }));
    for (const format of FORMATS) {
      const { bytes } = await write(deps, format);
      expect(records(bytes, format)).toEqual([[500001, 120]]);
      expect(text(bytes)).toContain('Filtered: 1 of 4 points: elevation filter 115 to 125');
    }
    expect(capturePointExportRequest('xyz', depsFor(shifted, viewOf(null, { elevation: [0, 50] })))).toEqual({
      refusal: expect.stringMatching(/^The elevation filter 0 to 50 hides every point/),
    });
  });

  it('refuses a hidden scan whatever the filters', async () => {
    const cloud = await fourPoints();
    for (const f of [{ shown: false }, { shown: false, intensity: [0, 1000] as const }]) {
      const deps = depsFor(cloud, viewOf(null, f));
      expect(capturePointExportRequest('csv', deps)).toEqual({ refusal: HIDDEN_SCAN_EXPORT_REFUSAL });
      const io = { loadExporters: vi.fn(() => import('../src/io/exporters')), download: vi.fn(), progress: { setProgress: vi.fn(), setError: vi.fn() } };
      await runPointExport('csv', deps, io);
      expect(io.progress.setError).toHaveBeenCalledWith(HIDDEN_SCAN_EXPORT_REFUSAL);
      expect(io.download).not.toHaveBeenCalled();
    }
  });

  it('keeps every aligned channel in step with the kept points', async () => {
    const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0]);
    const cloud = new PointCloud({
      positions,
      origin: [0, 0, 0],
      sourceFormat: 'las',
      name: 'c.las',
      intensity: Uint16Array.from([10, 20, 30]),
      colors: Uint8Array.from([10, 10, 10, 20, 20, 20, 30, 30, 30]),
      attributeInvalid: Uint8Array.from([0, 1, 0]),
      classification: Uint8Array.from([1, 2, 3]),
      gpsTime: Float64Array.from([1000.5, 2000.5, 3000.5]),
      normals: Float32Array.from([0, 0, 1, 0, 1, 0, 1, 0, 0]),
    });
    const captured = capturePointExportRequest('ply', depsFor(cloud, viewOf(null, { intensity: [15, 25] })));
    const kept = (captured as { request: { cloud: PointCloud } }).request.cloud;
    expect(kept.pointCount).toBe(1);
    expect(Array.from(kept.positions)).toEqual([1, 0, 0]);
    expect(Array.from(kept.intensity!)).toEqual([20]);
    expect(Array.from(kept.colors!)).toEqual([20, 20, 20]);
    expect(Array.from(kept.attributeInvalid!)).toEqual([1]);
    expect(Array.from(kept.classification!)).toEqual([2]);
    expect(Array.from(kept.gpsTime!)).toEqual([2000.5]);
    expect(Array.from(kept.normals!)).toEqual([0, 1, 0]);
  });

  it('states the kept count and the filters while the file is written', async () => {
    const cloud = await fourPoints();
    const progress = { setProgress: vi.fn(), setError: vi.fn() };
    const io = { loadExporters: () => import('../src/io/exporters'), download: vi.fn(), progress };
    await runPointExport('xyz', depsFor(cloud, viewOf(null, { intensity: [100, 101] })), io);
    expect(progress.setProgress).toHaveBeenNthCalledWith(1, 'Exporting 1 of 4 points: intensity filter 100 to 101');
    expect(progress.setProgress).toHaveBeenLastCalledWith(null);
    expect(progress.setError).not.toHaveBeenCalled();
    expect(io.download).toHaveBeenCalledTimes(1);
    // With no filter, no status line, as before.
    const quiet = { setProgress: vi.fn(), setError: vi.fn() };
    await runPointExport('xyz', depsFor(cloud, viewOf(null, {})), { ...io, progress: quiet });
    expect(quiet.setProgress).not.toHaveBeenCalled();
  });

  it('states that the source file is being checked while the file waits for its checksum', async () => {
    const cloud = await fourPoints();
    rememberCloudFile(cloud, new File(['source bytes'], 'four.las'));
    const press = async () => {
      const progress = { setProgress: vi.fn(), setError: vi.fn() };
      const download = vi.fn();
      await runPointExport('xyz', depsFor(cloud, viewOf(null, {})), { loadExporters: () => import('../src/io/exporters'), download, progress });
      expect(download).toHaveBeenCalledTimes(1);
      return progress.setProgress.mock.calls.map(([text]) => text as string | null);
    };
    expect(await press()).toEqual(['Checking the source file…', null]);
    // The checksum is known by then.
    expect(await press()).toEqual([]);
  });
});
