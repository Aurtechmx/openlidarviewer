/**
 * clipBoxKeepsItsScan.test.ts: a clip box that is resized stays on its scan
 * while that scan is open. A box that is drawn, adopted or fitted goes on the
 * current scan. The real Clip panel drives the real scene follow.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createSceneFollow } from '../src/app/sceneFollow';
import { fingerprintKey } from '../src/model/layerFingerprintKey';
import type { Viewer } from '../src/render/Viewer';
import type { ClipBox } from '../src/render/clip/clipBox';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

type V3 = [number, number, number];

beforeAll(() => {
  installFakeDom();
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});

const SMALL: ClipBox = { box: { min: [5, 5, 5], max: [9, 9, 9] }, mode: 'keep-inside', enabled: true };

/** Two layers drawn apart, a.las active first, and the Clip panel over them. */
async function scene() {
  const { ClipPanel } = await import('../src/ui/ClipPanel');
  const at = new Map<string, V3>([['a', [100, 0, 0]], ['b', [200, 0, 0]]]);
  let active = 'a';
  let clip: ClipBox | null = null;
  const pose = { position: [0, 0, 0] as V3, target: [0, 0, 0] as V3 };
  const viewer = {
    clouds: () => [...at.keys()],
    getCloud: (id: string) => (at.has(id) ? { sourceOrigin: at.get(id), sourceFormat: 'las', sourceDigest: `digest of ${id}` } : undefined),
    layerProjectOffset: () => null, streamingCloud: null, cameraPlaced: 0,
    getClip: () => clip, setClip: (c: ClipBox | null) => { clip = c; },
    cameraGoal: () => pose, moveCameraBy: () => {},
  } as unknown as Viewer;
  const panel = new ClipPanel({
    onApply: (c) => { clip = c; },
    fitBounds: () => ({ min: [0, 0, 0], max: [10, 10, 10] }),
    keptCount: () => null,
  });
  const identity = { recordFor: (id: string) => ({ layerId: `layer_${id}`, fingerprint: fingerprintKey({ fileName: `${id}.las`, sourcePoints: 10 }), displayName: `${id}.las` }) };
  const f = createSceneFollow({ identity: identity as never, activeId: () => active, clipPanel: panel });
  const root = panel.element as unknown as FakeEl;
  const follow = (): void => f.follow(viewer);
  follow();
  return {
    panel, follow,
    activate: (id: string) => { active = id; follow(); },
    close: (id: string) => { at.delete(id); follow(); },
    /** The scan the clip box is on. */
    on: () => f.scans(viewer).clip?.map((r) => r.sourceName) ?? null,
    /** Draw `id` from an origin 10 lower in X. */
    redraw: (id: string) => { const o = at.get(id)!; at.set(id, [o[0] - 10, o[1], o[2]]); follow(); },
    fit: () => root.querySelectorAll('.olv-bc-pill').find((b) => b.textContent === 'Fit to scan')!.click(),
    type: (field: number, value: string) => { const i = root.querySelectorAll('.olv-clip-num')[field]!; i.value = value; i.dispatchEvent({ type: 'change' }); },
    turnOn: () => panel.toggleEnabled(),
  };
}
type Scene = Awaited<ReturnType<typeof scene>>;

const drag = (s: Scene): void => { s.panel.previewBounds({ min: [5, 5, 5], max: [8, 9, 9] }); s.panel.offerUndoResize(SMALL.box); };

describe('a clip box on a.las, resized while b.las is active', () => {
  it.each<[string, (s: Scene) => void]>([
    ['a face handle', drag],
    ['a bound typed under Advanced', (s) => s.type(1, '8')],
    ['a handle drag that is cancelled', (s) => { s.panel.previewBounds({ min: [5, 5, 5], max: [8, 9, 9] }); s.panel.cancelPreview(SMALL.box); }],
  ])('stays on a.las after %s', async (_what, resize) => {
    const s = await scene();
    s.panel.adoptBounds(SMALL);
    s.activate('b');
    resize(s);
    expect(s.on()).toEqual(['a.las']);
    s.redraw('b');
    expect(s.panel.box.min).toEqual([5, 5, 5]);
    s.redraw('a');
    expect(s.panel.box.min).toEqual([15, 5, 5]);
  });

  it('stays on a.las when it was fitted there', async () => {
    const s = await scene();
    s.fit();
    s.activate('b');
    drag(s);
    expect(s.on()).toEqual(['a.las']);
  });

  it('stays on a.las when it was fitted as the scan opened and turned on there', async () => {
    const s = await scene();
    s.panel.fitToScan();
    s.turnOn();
    s.activate('b');
    drag(s);
    expect(s.on()).toEqual(['a.las']);
  });

  it('goes on b.las when a.las is closed', async () => {
    const s = await scene();
    s.panel.adoptBounds(SMALL);
    s.activate('b');
    s.close('a');
    drag(s);
    expect(s.on()).toEqual(['b.las']);
  });
});

describe('a clip box set anew while b.las is active', () => {
  it.each<[string, (s: Scene) => void]>([
    ['adopted from a box', (s) => s.panel.adoptBounds({ ...SMALL, box: { min: [1, 1, 1], max: [2, 2, 2] } })],
    ['adopted with the same bounds', (s) => s.panel.adoptBounds(SMALL)],
    ['fitted', (s) => s.fit()],
    ['adopted and then resized', (s) => { s.panel.adoptBounds(SMALL); drag(s); }],
  ])('goes on b.las when it is %s', async (_what, set) => {
    const s = await scene();
    s.panel.adoptBounds(SMALL);
    s.activate('b');
    set(s);
    expect(s.on()).toEqual(['b.las']);
  });

  it('goes on b.las at the first resize of the box fitted as a scan opened, off until then', async () => {
    const s = await scene();
    s.panel.fitToScan();
    s.activate('b');
    drag(s);
    expect(s.on()).toEqual(['b.las']);
    s.activate('a');
    drag(s);
    expect(s.on()).toEqual(['b.las']);
  });

  it('is still the box fitted at the open after its first drag is cancelled', async () => {
    const s = await scene();
    s.panel.fitToScan();
    const { box } = s.panel;
    s.activate('b');
    s.panel.previewBounds(SMALL.box);
    s.panel.cancelPreview(box);
    s.activate('a');
    drag(s);
    expect(s.on()).toEqual(['a.las']);
  });
});
