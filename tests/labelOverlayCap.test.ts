/**
 * The measurement overlay's per-frame label budget is a setting:
 * `labelOverlayCap()` / `setLabelOverlayCap()` in
 * `src/render/measure/labelOverlayCap.ts`, read by `MeasureOverlay`.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import * as THREE from 'three/webgpu';
import { selectLabelsToDraw } from '../src/render/measure/labelLayout';
import {
  LABEL_OVERLAY_CAP_DEFAULT,
  LABEL_OVERLAY_CAP_MIN,
  LABEL_OVERLAY_CAP_MAX,
  clampLabelOverlayCap,
  labelOverlayCap,
  setLabelOverlayCap,
  resetLabelOverlayCap,
} from '../src/render/measure/labelOverlayCap';
import { installFakeDom } from './support/measurePanelDom';

afterEach(() => resetLabelOverlayCap());

describe('selectLabelsToDraw against a custom cap', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ x: i, y: 0, priority: false }));

  it('keeps the 50 nearest the screen centre with a cap of 50', () => {
    const list = items(500);
    const kept = selectLabelsToDraw(list, 50, 499, 0);
    expect(kept).toHaveLength(50);
    expect(kept).toEqual(Array.from({ length: 50 }, (_, i) => 450 + i));
  });

  it('keeps everything under a cap of 1000', () => {
    const list = items(500);
    expect(selectLabelsToDraw(list, 1000, 0, 0)).toEqual(list.map((_, i) => i));
  });
});

describe('labelOverlayCap setting', () => {
  it('defaults to 400', () => {
    expect(labelOverlayCap()).toBe(LABEL_OVERLAY_CAP_DEFAULT);
    expect(LABEL_OVERLAY_CAP_DEFAULT).toBe(400);
  });

  it('reads back a value set within range', () => {
    setLabelOverlayCap(900);
    expect(labelOverlayCap()).toBe(900);
  });

  it('clamps a value below the minimum up to the minimum', () => {
    expect(clampLabelOverlayCap(1)).toBe(LABEL_OVERLAY_CAP_MIN);
    setLabelOverlayCap(1);
    expect(labelOverlayCap()).toBe(LABEL_OVERLAY_CAP_MIN);
  });

  it('clamps a value above the maximum down to the maximum', () => {
    expect(clampLabelOverlayCap(50_000)).toBe(LABEL_OVERLAY_CAP_MAX);
    setLabelOverlayCap(50_000);
    expect(labelOverlayCap()).toBe(LABEL_OVERLAY_CAP_MAX);
  });

  it('falls back to the default for a non-finite value', () => {
    expect(clampLabelOverlayCap(NaN)).toBe(LABEL_OVERLAY_CAP_DEFAULT);
    expect(clampLabelOverlayCap(Infinity)).toBe(LABEL_OVERLAY_CAP_DEFAULT);
  });

  it('resetLabelOverlayCap restores the default', () => {
    setLabelOverlayCap(1200);
    resetLabelOverlayCap();
    expect(labelOverlayCap()).toBe(LABEL_OVERLAY_CAP_DEFAULT);
  });
});

describe('MeasureOverlay draws against the live labelOverlayCap setting', () => {
  beforeAll(() => installFakeDom({ ns: true }));

  /** Deterministic pseudo-random numbers so a failure reproduces. */
  function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  async function draw(n: number): Promise<number> {
    const { MeasureOverlay } = await import('../src/render/measure/MeasureOverlay');
    const overlay = new MeasureOverlay();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    camera.position.set(0, 0, 10);
    camera.updateMatrixWorld(true);
    const r = rng(11);
    const labels = Array.from({ length: n }, (_, i) => ({
      anchor: [(r() - 0.5) * 8, (r() - 0.5) * 8, 0] as [number, number, number],
      text: `${i} m`,
      primary: i % 2 === 0,
    }));
    overlay.render(
      { polygons: [], edges: [], vertices: [], labels },
      camera,
      { clientWidth: 800, clientHeight: 600 } as HTMLCanvasElement,
    );
    const kids = (overlay.element as unknown as { children: Array<{ tagName: string; getAttribute(n: string): string | null }> }).children;
    return kids.filter((k) => k.tagName === 'text' && !(k.getAttribute('class') ?? '').includes('olv-m-label-note')).length;
  }

  it('draws only up to a lowered cap', async () => {
    setLabelOverlayCap(LABEL_OVERLAY_CAP_MIN);
    expect(await draw(500)).toBe(LABEL_OVERLAY_CAP_MIN);
  });

  it('draws past the old 400 ceiling once the cap is raised', async () => {
    setLabelOverlayCap(1000);
    expect(await draw(500)).toBe(500);
  });

  it('draws against the default cap when nothing has been set', async () => {
    expect(await draw(500)).toBe(LABEL_OVERLAY_CAP_DEFAULT);
  });
});
