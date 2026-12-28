/**
 * imageExportBesideStream.test.ts
 *
 * The image exports of the Export tab while a large LAS or LAZ is streamed
 * beside loaded scans. Each scan is drawn from its own origin, so one world
 * file can place the picture only when all that is drawn shares an origin and
 * a coordinate system. The scans are open in the shipped viewer; the GPU is a
 * stand-in that keeps the camera of the framed render.
 */
import * as THREE from 'three/webgpu';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { saved } = vi.hoisted(() => ({ saved: [] as { blob: Blob; name: string }[] }));
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
vi.mock('../src/io/download', async (orig) => ({
  ...(await orig<typeof import('../src/io/download')>()),
  triggerDownload: (blob: Blob, name: string) => { saved.push({ blob, name }); },
}));

import { exportImageAction } from '../src/app/exportImageAction';
import { buildScanReport } from '../src/export/BaseExportMode';
import { localizeScanReport } from '../src/export/localizeCard';
import type { ExportSceneAdapter } from '../src/export/types';
import { textOf } from './helpers/zipReader';
import { at, gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';

const NOT_ONE_FRAME = 'Saved the view on screen, not a placed map image: the visible layers do not share one map origin and coordinate system.';
const A = [500_000, 4_500_000, 100] as const, BIG = [400_000, 4_600_000, 80] as const;

beforeAll(() => { installPage(); });
beforeEach(() => { saved.length = 0; });

const adapterOf = (s: MixedScene): ExportSceneAdapter => (s.viewer as unknown as { _buildExportAdapter(): ExportSceneAdapter })._buildExportAdapter();

/** Press View capture. */
async function capture(s: MixedScene): Promise<{ name: string; said: string[]; blob: Blob; camera: THREE.OrthographicCamera | null }> {
  let camera: THREE.OrthographicCamera | null = null;
  const parts: Record<string, unknown> = {
    ready: Promise.resolve(), _lens: { without: (f: () => unknown) => f() }, _clipOutline: null, _canvas: { clientWidth: 400, clientHeight: 400, width: 400, height: 400 },
    _captures: (f: () => unknown) => f(), _renderer: { render: (_: unknown, c: THREE.OrthographicCamera) => { camera = c; } },
    _renderAtSize: async (widthPx: number, heightPx: number, frame: () => void) => { frame(); return { blob: new Blob(['png']), widthPx, heightPx }; },
    snapshot: async () => new Blob(['view']),
  };
  for (const [k, value] of Object.entries(parts)) Object.defineProperty(s.viewer, k, { value, writable: true, configurable: true });
  const said: string[] = [], errors: string[] = [];
  await exportImageAction('orthographic-rgb', {
    getViewer: () => s.viewer, getProgress: () => ({ setProgress: () => {}, setError: (t) => { errors.push(t); } }),
    scans: { activeId: s.scans.activeId, activeExportTargetId: () => s.scans.activeId ?? s.viewer.streamingCloud?.id ?? null },
    baseName: (n) => n.replace(/\.[^.]+$/, ''), currentClassScopeStamp: () => '', notify: (t) => { said.push(t); },
  });
  expect(errors).toEqual([]);
  expect(saved).toHaveLength(1);
  return { name: saved[0]!.name, said, blob: saved[0]!.blob, camera };
}

/** Where the world file of a placed picture puts return `i` of a scan, and where its file has it; null when the picture does not show it. */
async function placed(s: MixedScene, id: string, i: number, shot: Awaited<ReturnType<typeof capture>>): Promise<{ read: number[]; own: number[] } | null> {
  const pgw = textOf(new Uint8Array(await shot.blob.arrayBuffer()), shot.name.replace(/zip$/, 'pgw')).trim().split('\n').map(Number);
  const cam = shot.camera!, w = (cam.right - cam.left) / pgw[0]!, h = (cam.top - cam.bottom) / -pgw[3]!;
  const p = new THREE.Vector3(...s.drawn(id, i)).project(cam);
  if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1) return null;
  const c = s.viewer.getCloud(id)!;
  return {
    read: [pgw[4]! + (((p.x + 1) / 2) * w - 0.5) * pgw[0]!, pgw[5]! + (((1 - p.y) / 2) * h - 0.5) * pgw[3]!],
    own: [0, 1].map((k) => c.sourceOrigin[k]! + c.positions[i * 3 + k]!),
  };
}
const near = (r: { read: number[]; own: number[] } | null): void => {
  expect(r).not.toBeNull();
  for (const k of [0, 1]) expect(r!.read[k]).toBeCloseTo(r!.own[k]!, 6);
};

describe('View capture with a scan streamed beside a loaded one', () => {
  it('is not placed while it shows scans of two origins and systems', async () => {
    const s = openMixedScene();
    s.open(gridTile('a.las', [...A], UTM33));
    s.stream(UTM31, [...BIG], { name: 'big.las' });
    const shot = await capture(s);
    expect(shot.name).toBe('big-view-capture.png');
    expect(shot.said).toEqual([NOT_ONE_FRAME]);
  });

  it('is not placed while it shows scans of one system from two origins', async () => {
    const s = openMixedScene();
    s.open(gridTile('a.las', [...A], UTM33));
    s.stream(UTM33, [500_200, 4_500_300, 80], { name: 'big.las' });
    expect((await capture(s)).said).toEqual([NOT_ONE_FRAME]);
  });

  it('is not placed while it shows a scan with no coordinate system on the same origin', async () => {
    const s = openMixedScene();
    s.open(gridTile('a.las', [...A], undefined));
    s.stream(UTM33, [...A], { name: 'big.las' });
    expect((await capture(s)).said).toEqual([NOT_ONE_FRAME]);
  });

  it('is placed over all that is drawn when the scans share one origin and one system', async () => {
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [...A], UTM33, { step: 10 })); // 200 units wide beside the 100 of the stream
    s.stream(UTM33, [...s.viewer.getCloud(a)!.sourceOrigin] as [number, number, number], { name: 'big.las' });
    const shot = await capture(s);
    expect(shot.name).toBe('big-orthographic-rgb.zip');
    expect(shot.said).toEqual([]);
    for (const i of [at(0, 0), at(20, 20), at(20, 0)]) near(await placed(s, a, i, shot));
  });

  it('is placed for the streamed scan, and named after it, while the loaded one is hidden', async () => {
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [...A], UTM33));
    s.stream(UTM31, [...BIG], { name: 'big.las' });
    s.hide(a);
    const shot = await capture(s);
    expect(shot.name).toBe('big-orthographic-rgb.zip');
    expect(textOf(new Uint8Array(await shot.blob.arrayBuffer()), 'big-orthographic-rgb.prj')).toMatch(/UTM zone 31N/);
  });

  it('is placed for the loaded scan again once the stream is closed', async () => {
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [...A], UTM33));
    s.stream(UTM31, [...BIG], { name: 'big.las' });
    s.closeStream();
    const shot = await capture(s);
    expect(shot.name).toBe('a-orthographic-rgb.zip');
    near(await placed(s, a, at(10, 10), shot));
  });
});

describe('View capture of loaded scans', () => {
  it('is named after a scan it shows', async () => {
    const s = openMixedScene();
    s.open(gridTile('a.las', [...A], UTM33));
    const b = s.open(gridTile('b.las', [500_100, 4_500_000, 100], UTM33));
    s.hide(b); // b.las is the active scan
    expect((await capture(s)).name).toBe('a-orthographic-rgb.zip');
    saved.length = 0;
    s.show(b);
    expect((await capture(s)).name).toBe('b-orthographic-rgb.zip');
  });
});

describe('what a picture records while it shows a loaded scan and the streamed one', () => {
  const both = (): { s: MixedScene; a: string } => {
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [...A], UTM33, { classes: [2, 6] }));
    s.stream(UTM31, [...BIG], { name: 'big.las' });
    return { s, a };
  };
  const rows = (s: MixedScene) => buildScanReport('Height Map', adapterOf(s)).rows.filter((r) => r.label === 'Also shown').map((r) => r.value);

  it('names the loaded scan on the card, whose figures are of the streamed one', () => {
    const { s, a } = both();
    expect(buildScanReport('Height Map', adapterOf(s)).scanName).toBe('big.las');
    expect(rows(s)).toEqual(['a.las']);
    s.open(gridTile('b.las', [500_100, 4_500_000, 100], UTM33));
    expect(rows(s)).toEqual(['a.las + 1 more']);
    s.hide(a);
    expect(rows(s)).toEqual(['b.las']);
    s.closeStream();
    expect(rows(s)).toEqual([]);
  });

  it.each([['es', 'También se muestra'], ['pt', 'Também exibido'], ['fr', 'Également affiché'], ['de', 'Ebenfalls gezeigt']] as const)('names it in the export language (%s)', (lang, label) => {
    const card = localizeScanReport(buildScanReport('Height Map', adapterOf(both().s)), { lang, numberStyle: 'point' } as never);
    expect(card.rows.find((r) => r.value === 'a.las')?.label).toBe(label);
  });

  it('gives no digest and no class record of one scan', () => {
    const { s, a } = both();
    expect(adapterOf(s).provenanceSource!()).toBeNull();
    expect(adapterOf(s).classificationProvenance!()).toBeNull();
    s.hide(a);
    expect(adapterOf(s).provenanceSource!()?.source.streamed).toBe(true);
    expect(adapterOf(s).classificationProvenance!()).not.toBeNull();
  });

  it('leaves out a loaded scan that lacks the channel of the picture, for the time of the export', () => {
    const { s, a } = both();
    const shown = (): boolean => s.viewer.isCloudVisible(a);
    s.viewer.setCloudVisible = ((id: string, on: boolean) => { if (on) s.show(id); else s.hide(id); }) as never;
    const adapter = adapterOf(s);
    expect(adapter.excludeUnsupported!('classification')).toEqual([]);
    const hidden = adapter.excludeUnsupported!('intensity');
    expect(hidden).toEqual([a]);
    expect(shown()).toBe(false);
    adapter.restoreVisibility!(hidden);
    expect(shown()).toBe(true);
  });
});
