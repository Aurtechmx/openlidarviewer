/**
 * measurePickWithheld.test.ts
 *
 * A measurement point never lands on a Withheld point. A click, the hover
 * preview and a handle drag start from the plain pick. Snap: Point and
 * Snap: Geom snap from it as they always have, and a snap target is never
 * Withheld. When no snap target is found and the picked point is Withheld,
 * the picker is asked again for the nearest point under the cursor that is
 * not, within the same footprint; when there is none, nothing is placed or
 * moved and the hint says so.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readablePickAccept } from '../src/science/withheldPolicy';
import { nearestPointAlongRay } from '../src/render/navMath';
import { pickAcceptFor, selectStreamingPick } from '../src/render/streaming/streamingPickSelection';
import type { Vec3 } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';

const WITHHELD = 0b0100; // the normalised flag nibble's Withheld bit

const listeners = new Map<string, Set<(e: unknown) => void>>();

beforeAll(() => {
  installFakeDom({ ns: true });
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = {
    addEventListener: (t: string, fn: (e: unknown) => void) => { (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(fn); },
    removeEventListener: (t: string, fn: (e: unknown) => void) => { listeners.get(t)?.delete(fn); },
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (h: ReturnType<typeof setTimeout>) => clearTimeout(h),
  };
});

// A ray straight down from above the origin. Point 0 sits on the ray, point 1
// a little to the side, inside the pick's angular tolerance.
const positions = new Float32Array([0, 0, 0, 0.1, 0, 0]);
const origin: Vec3 = [0, 0, 10];
const down: Vec3 = [0, 0, -1];

describe('the pick predicate that leaves Withheld points out', () => {
  it('passes over a Withheld point on the ray to the nearest one that is not', () => {
    const hit = nearestPointAlongRay(positions, origin, down, readablePickAccept(new Uint8Array([WITHHELD, 0])));
    expect(hit?.index).toBe(1);
  });

  it('finds nothing when every point under the cursor is Withheld', () => {
    expect(nearestPointAlongRay(positions, origin, down, readablePickAccept(new Uint8Array([WITHHELD, WITHHELD])))).toBeNull();
  });

  it('keeps the caller\'s own filter', () => {
    const hidden = (i: number) => i !== 1;
    expect(nearestPointAlongRay(positions, origin, down, readablePickAccept(new Uint8Array([WITHHELD, 0]), hidden))).toBeNull();
    expect(readablePickAccept(new Uint8Array([0, 0]), hidden)?.(0)).toBe(true);
  });

  it('changes nothing for a cloud with no flags channel', () => {
    const accept = (i: number) => i === 0;
    expect(readablePickAccept(undefined, accept)).toBe(accept);
    expect(readablePickAccept(null)).toBeUndefined();
  });

  it('is applied by the static pick only when asked', () => {
    const flags = new Uint8Array([WITHHELD, 0]);
    expect(nearestPointAlongRay(positions, origin, down, pickAcceptFor(flags, undefined, true))?.index).toBe(1);
    expect(pickAcceptFor(flags, undefined, false)).toBeUndefined();
  });

  it('applies to resident streaming nodes through their flags when asked', () => {
    const nodes = [{ positions, depth: 0, classificationFlags: new Uint8Array([WITHHELD, 0]) }];
    expect(selectStreamingPick(nodes, origin, down, undefined, true)?.pointIndex).toBe(1);
    expect(selectStreamingPick(nodes, origin, down)?.pointIndex).toBe(0);
    const allWithheld = [{ positions, depth: 0, classificationFlags: new Uint8Array([WITHHELD, WITHHELD]) }];
    expect(selectStreamingPick(allWithheld, origin, down, undefined, true)).toBeNull();
  });
});

interface Inner {
  _handlePointerDown(e: unknown): void;
  _draft: { id: string; points: Vec3[] } | null;
  _lastCanvas: unknown;
}

type PickOptions = { readonly skipWithheld?: boolean } | undefined;

const ON_WITHHELD: Vec3 = [0, 0, 0];
const READABLE: Vec3 = [0.1, 0, 0];

async function measuring(onlyWithheld = false, skipTo: Vec3 = READABLE) {
  const mod = await import('../src/render/measure/MeasureController');
  const m = new mod.MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof mod.MeasureController>[0]);
  m.setContext({ worldUp: [0, 0, 1], origin: null });
  m.setCrsKnown(true);
  m.setUnitToMetres(1);
  const asked: PickOptions[] = [];
  // The host's pick: the point on the ray is Withheld; the readable one is beside it.
  const pick = (_x: number, _y: number, options?: PickOptions) => {
    asked.push(options);
    if (options?.skipWithheld) return onlyWithheld ? null : { point: skipTo };
    return { point: ON_WITHHELD, withheld: true };
  };
  (m as unknown as { setPicker(...a: unknown[]): void }).setPicker(pick, () => false);
  const inner = m as unknown as Inner;
  inner._lastCanvas = { clientWidth: 200, clientHeight: 100, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }) };
  (m.overlay as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
  m.setActive(true);
  m.setKind('distance');
  return { m, inner, asked, hintText: (mod as unknown as { MEASURE_WITHHELD_HINT?: string }).MEASURE_WITHHELD_HINT };
}

const fire = (t: string, e: unknown) => { for (const fn of [...(listeners.get(t) ?? [])]) fn(e); };

/** Offer one snap layer and a camera 10 m above the origin, so the snap radius is about a metre. */
function withSnapLayer(m: unknown, layer: Float32Array, flags: Uint8Array): void {
  const cloud = { positions: layer, classificationFlags: flags };
  (m as { setSnapLayers(e: () => Iterable<readonly [string, unknown]>, s: () => boolean): void })
    .setSnapLayers(() => [['scan', { cloud, mesh: { visible: true } }]], () => false);
  (m as { _lastCamera: unknown })._lastCamera = { isPerspectiveCamera: true, position: { x: 0, y: 0, z: 10 }, fov: 50 };
}

/** Drag the draft's second vertex of a three-point area to (60, 60). */
async function dragSecondVertex(mode: 'point' | 'geometry', onlyWithheld: boolean) {
  const set = await measuring(onlyWithheld);
  const { m, inner } = set;
  m.setSnapMode(mode);
  m.setKind('area');
  m.addPoint([5, 5, 0]); m.addPoint([9, 5, 0]); m.addPoint([9, 9, 0]);
  inner._handlePointerDown({ target: { dataset: { mid: inner._draft!.id, vi: '1' } }, preventDefault: () => {}, clientX: 10, clientY: 10 });
  fire('pointermove', { clientX: 60, clientY: 60, pointerType: 'mouse' });
  (m as unknown as { _applyDrag(): void })._applyDrag();
  const hintDuringDrag = m.hint.textContent ?? '';
  fire('pointerup', { clientX: 60, clientY: 60, pointerType: 'mouse' });
  return { ...set, hintDuringDrag };
}

describe('a measurement point placed with Snap off', () => {
  it('lands on the nearest point under the cursor that is not Withheld', async () => {
    const { m, inner, asked } = await measuring();
    expect(m.snapMode).toBe('off');
    m.clickAt(20, 20);
    expect(asked.map((o) => o?.skipWithheld === true)).toEqual([false, true]); // the plain pick, then past its Withheld point
    expect(inner._draft?.points).toEqual([READABLE]);
  });

  it('is not placed when every point under the cursor is Withheld, and the hint says why', async () => {
    const { m, inner, hintText } = await measuring(true);
    m.clickAt(20, 20);
    expect(inner._draft?.points ?? []).toHaveLength(0);
    expect(hintText).toMatch(/Withheld/);
    expect(m.hint.textContent).toContain(hintText);
    expect(m.hint.textContent).not.toMatch(/No scan point there/);
  });

  it('previews on hover where a click would place it', async () => {
    const { m } = await measuring();
    const hover = (m as unknown as { pickAt(x: number, y: number): { point: Vec3 } | null }).pickAt(0, 0);
    expect(hover?.point).toEqual(READABLE);
    const none = await measuring(true);
    expect((none.m as unknown as { pickAt(x: number, y: number): unknown }).pickAt(0, 0)).toBeNull();
  });

  it('moves a dragged handle onto the nearest point that is not Withheld', async () => {
    const { m, inner } = await measuring();
    m.setKind('area');
    m.addPoint([5, 5, 0]); m.addPoint([9, 5, 0]); m.addPoint([9, 9, 0]);
    inner._handlePointerDown({ target: { dataset: { mid: inner._draft!.id, vi: '1' } }, preventDefault: () => {}, clientX: 10, clientY: 10 });
    fire('pointermove', { clientX: 60, clientY: 60, pointerType: 'mouse' });
    fire('pointerup', { clientX: 60, clientY: 60, pointerType: 'mouse' });
    expect(inner._draft?.points[1]).toEqual(READABLE);
  });

  it('keeps a dragged handle where it was over Withheld points only, and the hint says why', async () => {
    const { m, inner, hintText } = await measuring(true);
    m.setKind('area');
    m.addPoint([5, 5, 0]); m.addPoint([9, 5, 0]); m.addPoint([9, 9, 0]);
    inner._handlePointerDown({ target: { dataset: { mid: inner._draft!.id, vi: '1' } }, preventDefault: () => {}, clientX: 10, clientY: 10 });
    fire('pointermove', { clientX: 60, clientY: 60, pointerType: 'mouse' });
    (m as unknown as { _applyDrag(): void })._applyDrag();
    expect(m.hint.textContent).toContain(hintText);
    fire('pointerup', { clientX: 60, clientY: 60, pointerType: 'mouse' });
    expect(inner._draft?.points[1]).toEqual([9, 5, 0]);
  });
});

describe('Snap: Point and Snap: Geom', () => {
  it.each(['point', 'geometry'] as const)('ask the picker for points that are not Withheld (Snap: %s)', async (mode) => {
    const { m, asked } = await measuring();
    m.setSnapMode(mode);
    m.clickAt(20, 20);
    expect(asked.map((o) => o?.skipWithheld === true)).toEqual([false, true]); // the plain pick, then past its Withheld point
  });

  it.each(['point', 'geometry'] as const)('place nothing over a Withheld point when no snap target is in the radius, and the hint says why (Snap: %s)', async (mode) => {
    const { m, inner, hintText } = await measuring(true);
    // The only point that is not Withheld is 50 m away; no measurement geometry is near.
    withSnapLayer(m, new Float32Array([0, 0, 0, 50, 0, 0]), new Uint8Array([WITHHELD, 0]));
    m.setSnapMode(mode);
    m.clickAt(20, 20);
    expect(inner._draft?.points ?? []).toHaveLength(0);
    expect(m.hint.textContent).toContain(hintText);
  });

  it.each(['point', 'geometry'] as const)('still snap to the point that is not Withheld when one is under the cursor (Snap: %s)', async (mode) => {
    const { m, inner } = await measuring();
    withSnapLayer(m, new Float32Array([0, 0, 0, 0.1, 0, 0]), new Uint8Array([WITHHELD, 0]));
    m.setSnapMode(mode);
    m.clickAt(20, 20);
    const placed = inner._draft?.points ?? [];
    expect(placed).toHaveLength(1);
    placed[0].forEach((c, i) => expect(c).toBeCloseTo(READABLE[i], 6)); // the snap index holds float32 positions
  });

  it.each(['point', 'geometry'] as const)('move a dragged handle onto the nearest point that is not Withheld (Snap: %s)', async (mode) => {
    const { inner } = await dragSecondVertex(mode, false);
    expect(inner._draft?.points[1]).toEqual(READABLE);
  });

  it.each(['point', 'geometry'] as const)('keep a dragged handle where it was over Withheld points only, and the hint says why (Snap: %s)', async (mode) => {
    const { inner, hintText, hintDuringDrag } = await dragSecondVertex(mode, true);
    expect(hintDuringDrag).toContain(hintText);
    expect(inner._draft?.points[1]).toEqual([9, 5, 0]);
  });

  it('snap to measurement geometry inside the radius over Withheld points only (Snap: geometry)', async () => {
    const { m, inner } = await measuring(true);
    m.setKind('distance');
    m.addPoint([-0.5, 0.2, 0]); m.addPoint([0.5, 0.2, 0]); // a saved line whose midpoint is 0.2 m from the cursor's point
    withSnapLayer(m, new Float32Array([0, 0, 0, 50, 0, 0]), new Uint8Array([WITHHELD, 0]));
    m.setSnapMode('geometry');
    m.clickAt(20, 20);
    const placed = inner._draft?.points ?? [];
    expect(placed).toHaveLength(1);
    expect(placed[0][1]).toBeCloseTo(0.2, 6);
    expect(placed[0]).not.toEqual(ON_WITHHELD);
  });

  it('snap to a point outside the pick footprint but inside the radius over a Withheld point (Snap: point)', async () => {
    const { m, inner } = await measuring(true);
    withSnapLayer(m, new Float32Array([0, 0, 0, 0.5, 0, 0]), new Uint8Array([WITHHELD, 0]));
    m.setSnapMode('point');
    m.clickAt(20, 20);
    const placed = inner._draft?.points ?? [];
    expect(placed).toHaveLength(1);
    placed[0].forEach((c, i) => expect(c).toBeCloseTo([0.5, 0, 0][i], 6));
  });

  it('snap from the plain pick, not from a point farther along the ray (Snap: point)', async () => {
    const deeper: Vec3 = [0, 0, -5];
    const { m, inner } = await measuring(false, deeper);
    withSnapLayer(m, new Float32Array([0, 0, 0, 0.3, 0, 0, 0, 0, -5]), new Uint8Array([WITHHELD, 0, 0]));
    m.setSnapMode('point');
    m.clickAt(20, 20);
    const placed = inner._draft?.points ?? [];
    expect(placed).toHaveLength(1);
    placed[0].forEach((c, i) => expect(c).toBeCloseTo([0.3, 0, 0][i], 6));
  });
});
